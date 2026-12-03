import { getApiBaseUrl } from '../api/backendApi';

const LOGIN_PENDING_KEY = 'textbook_backend_login_pending';

export const startBackendLogin = (): void => {
  // A full-page redirect replaces the old Google popup. Persist local edits first
  // in the caller; this marker distinguishes a chosen account switch on return.
  const url = `${getApiBaseUrl()}/auth/login`;
  sessionStorage.setItem(LOGIN_PENDING_KEY, '1');
  window.location.assign(url);
};

export const hasPendingBackendLogin = (): boolean => sessionStorage.getItem(LOGIN_PENDING_KEY) === '1';
export const finishBackendLogin = (): void => {
  sessionStorage.removeItem(LOGIN_PENDING_KEY);
  // Remove credentials left by the previous browser-only implementation.
  sessionStorage.removeItem('textbook_google_access_token');
  sessionStorage.removeItem('textbook_google_token_expiry');
};
