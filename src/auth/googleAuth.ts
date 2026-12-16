import type { DriveUser } from '../types';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const TOKEN_EXPIRY_SAFETY_MS = 60_000;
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
  hasValidAccessToken: () => boolean;
  requestAccess: (emailAddress?: string) => Promise<void>;
  clearAccessToken: () => void;
  invalidateAccessToken: (rejectedToken: string) => void;
  revokeAccess: () => Promise<void>;
}

export const createGoogleAuthSession = (clientId: string): GoogleAuthSession => {
  let accessToken: string | null = null;
  let tokenExpiresAt = 0;
  try {
    const storedExpiry = Number(sessionStorage.getItem(TOKEN_EXPIRY_KEY));
    if (Number.isFinite(storedExpiry) && storedExpiry > Date.now()) {
      accessToken = sessionStorage.getItem(ACCESS_TOKEN_KEY);
      tokenExpiresAt = storedExpiry;
    }
  } catch {
    // Authorization still works in memory when sessionStorage is blocked.
  }

  const getOauth2Api = (): GoogleOauth2Api => {
    const googleWindow = window as GoogleWindow;
    const oauth2 = googleWindow.google?.accounts?.oauth2;

    if (!oauth2) {
      throw new Error('Google Identity Services is unavailable. Check the network and GIS script.');
    }

    return oauth2;
  };

  const hasValidAccessToken = (): boolean =>
    Boolean(accessToken) && Date.now() < tokenExpiresAt - TOKEN_EXPIRY_SAFETY_MS;

  const getAccessToken = (): string | null => (hasValidAccessToken() ? accessToken : null);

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
            sessionStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
            sessionStorage.setItem(TOKEN_EXPIRY_KEY, tokenExpiresAt.toString());
          } catch {
            // The token is usable in memory for the current page.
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

    try {
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_EXPIRY_KEY);
    } catch {
      // The in-memory session has already been cleared.
    }
  };

  const invalidateAccessToken = (rejectedToken: string) => {
    if (accessToken === rejectedToken) clearAccessToken();
  };

  const revokeAccess = async (): Promise<void> => {
    const tokenToRevoke = accessToken;
    clearAccessToken();

    if (!tokenToRevoke) return;

    const oauth2 = getOauth2Api();
    await new Promise<void>((resolve) => oauth2.revoke(tokenToRevoke, resolve));
  };

  return {
    getAccessToken,
    hasValidAccessToken,
    requestAccess,
    clearAccessToken,
    invalidateAccessToken,
    revokeAccess,
  };
};
