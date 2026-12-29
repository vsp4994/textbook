import type { DriveUser } from '../types';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const TOKEN_EXPIRY_SAFETY_MS = 60_000;
export const GOOGLE_AUTH_STORAGE_KEY = 'textbook_google_authorization';
const ACCESS_TOKEN_KEY = 'textbook_google_access_token';
const TOKEN_EXPIRY_KEY = 'textbook_google_token_expiry';
const REMEMBERED_USER_KEY = 'textbook_google_user';

export const loadRememberedDriveUser = (ownerUserId: string): DriveUser | null => {
  try {
    const stored = localStorage.getItem(REMEMBERED_USER_KEY);
    if (!stored) return null;

    const user: unknown = JSON.parse(stored);
    if (
      typeof user !== 'object' || user === null ||
      !('id' in user) || user.id !== ownerUserId ||
      !('emailAddress' in user) || typeof user.emailAddress !== 'string' ||
      !/^[^\s@]+@[^\s@]+$/.test(user.emailAddress)
    ) return null;

    const displayName = 'displayName' in user && typeof user.displayName === 'string'
      ? user.displayName
      : '';
    return { id: ownerUserId, emailAddress: user.emailAddress, displayName };
  } catch {
    return null;
  }
};

export const saveRememberedDriveUser = (user: DriveUser | null): void => {
  try {
    if (user) {
      localStorage.setItem(REMEMBERED_USER_KEY, JSON.stringify(user));
      return;
    }

    localStorage.removeItem(REMEMBERED_USER_KEY);
  } catch {
    // Remembering an account is optional when browser storage is unavailable.
  }
};

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
  error_subtype?: string;
}

interface GoogleTokenClient {
  requestAccessToken: () => void;
}

interface GoogleOauth2Api {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    include_granted_scopes: boolean;
    prompt: '' | 'select_account';
    login_hint?: string;
    callback: (response: GoogleTokenResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => GoogleTokenClient;
  revoke: (token: string, callback?: () => void) => void;
}

interface GoogleWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: GoogleOauth2Api;
    };
  };
}

export interface GoogleAuthSession {
  getAccessToken: () => string | null;
  getAccessTokenDeadline: () => number | null;
  hasValidAccessToken: () => boolean;
  requestAccess: (emailAddress?: string) => Promise<void>;
  clearAccessToken: () => void;
  invalidateAccessToken: (rejectedToken: string) => void;
  revokeAccess: () => Promise<void>;
}

export const createGoogleAuthSession = (clientId: string): GoogleAuthSession => {
  let accessToken: string | null = null;
  let tokenExpiresAt = 0;
  let isMemoryOnly = false;

  // Read on every access: other same-origin PWA windows can replace or revoke a token.
  // Use one JSON record so a token and its expiry cannot come from different writes.
  const restoreAccessToken = (): void => {
    if (isMemoryOnly) return;

    let serialized: string | null;
    try {
      serialized = localStorage.getItem(GOOGLE_AUTH_STORAGE_KEY);
    } catch {
      // Storage may be blocked; retain a token already obtained in this instance.
      return;
    }

    if (!serialized) {
      accessToken = null;
      tokenExpiresAt = 0;
      return;
    }

    try {
      const stored: unknown = JSON.parse(serialized);
      if (
        typeof stored === 'object' && stored !== null &&
        'clientId' in stored && stored.clientId === clientId &&
        'accessToken' in stored && typeof stored.accessToken === 'string' &&
        stored.accessToken.length > 0 &&
        'expiresAt' in stored && typeof stored.expiresAt === 'number' &&
        Number.isFinite(stored.expiresAt) &&
        stored.expiresAt > Date.now() + TOKEN_EXPIRY_SAFETY_MS
      ) {
        accessToken = stored.accessToken;
        tokenExpiresAt = stored.expiresAt;
        return;
      }
    } catch {
      // Corrupt authorization data must not prevent local-only operation.
    }

    accessToken = null;
    tokenExpiresAt = 0;
    try {
      localStorage.removeItem(GOOGLE_AUTH_STORAGE_KEY);
    } catch {
      // Invalid data cannot be used even if removing it fails.
    }
  };

  restoreAccessToken();
  // Legacy session-scoped tokens are intentionally not migrated. A one-time
  // reconnect prevents old sessions from resurrecting an account after logout.
  try {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
  } catch {
    // Legacy storage cleanup is best effort.
  }

  const getOauth2Api = (): GoogleOauth2Api => {
    const googleWindow = window as GoogleWindow;
    const oauth2 = googleWindow.google?.accounts?.oauth2;

    if (!oauth2) {
      throw new Error('Google Identity Services is unavailable. Check the network and GIS script.');
    }

    return oauth2;
  };

  const hasValidAccessToken = (): boolean => {
    restoreAccessToken();
    return Boolean(accessToken) && Date.now() < tokenExpiresAt - TOKEN_EXPIRY_SAFETY_MS;
  };

  const getAccessToken = (): string | null => (hasValidAccessToken() ? accessToken : null);
  const getAccessTokenDeadline = (): number | null =>
    hasValidAccessToken() ? tokenExpiresAt - TOKEN_EXPIRY_SAFETY_MS : null;

  const requestAccess = async (emailAddress?: string): Promise<void> => {
    if (hasValidAccessToken()) return;

    if (!clientId) {
      throw new Error('VITE_GOOGLE_CLIENT_ID is missing.');
    }

    const oauth2 = getOauth2Api();

    await new Promise<void>((resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        include_granted_scopes: false,
        prompt: emailAddress ? '' : 'select_account',
        login_hint: emailAddress,
        callback: (response) => {
          if (!response.access_token) {
            reject(new Error(response.error_description || response.error || 'Google authorization failed.'));
            return;
          }

          accessToken = response.access_token;
          tokenExpiresAt = Date.now() + (response.expires_in ?? 3600) * 1000;

          try {
            localStorage.setItem(GOOGLE_AUTH_STORAGE_KEY, JSON.stringify({
              clientId,
              accessToken,
              expiresAt: tokenExpiresAt,
            }));
            isMemoryOnly = false;
          } catch {
            // Keep the new token usable in memory if persistence is unavailable.
            isMemoryOnly = true;
          }

          resolve();
        },
        error_callback: (error) => {
          reject(new Error(error.message || error.type || 'Google authorization was interrupted.'));
        },
      });

      client.requestAccessToken();
    });
  };

  const clearAccessToken = () => {
    accessToken = null;
    tokenExpiresAt = 0;
    isMemoryOnly = false;

    try {
      localStorage.removeItem(GOOGLE_AUTH_STORAGE_KEY);
    } catch {
      // The in-memory session has already been cleared.
    }
    try {
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
    } catch {
      // Legacy cleanup is best effort.
    }
  };

  const invalidateAccessToken = (rejectedToken: string) => {
    // Never let an old 401 response delete a newly authorized token.
    if (getAccessToken() === rejectedToken) clearAccessToken();
  };

  const revokeAccess = async (): Promise<void> => {
    const tokenToRevoke = getAccessToken();
    clearAccessToken();

    if (!tokenToRevoke) return;

    const oauth2 = getOauth2Api();
    await new Promise<void>((resolve) => oauth2.revoke(tokenToRevoke, resolve));
  };

  return {
    getAccessToken,
    getAccessTokenDeadline,
    hasValidAccessToken,
    requestAccess,
    clearAccessToken,
    invalidateAccessToken,
    revokeAccess,
  };
};
