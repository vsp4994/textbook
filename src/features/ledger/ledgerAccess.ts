import type { VerifiedDriveAuthorization } from '../../sync/DriveSyncContext';
import type { DriveUser, SyncStatus } from '../../types';

const LEDGER_EMAIL = 'vsp4994@gmail.com';
const DEVELOPMENT_OWNER = 'dev';

interface LedgerOwner {
  ownerUserId: string;
  key: string;
  isDevelopment: boolean;
  isGoogleUser: boolean;
}

export interface LedgerAccess extends LedgerOwner {
  authorization: VerifiedDriveAuthorization | null;
}

export const getLedgerOwner = (
  user: DriveUser | null,
  activeOwnerId: string | null,
  status: SyncStatus,
): LedgerOwner | null => {
  const isDevelopment = import.meta.env.DEV;
  if (user && user.id === activeOwnerId && user.emailAddress.toLowerCase() === LEDGER_EMAIL) {
    return {
      ownerUserId: user.id,
      key: `${isDevelopment ? 'development/google' : 'production'}/${user.id}`,
      isDevelopment,
      isGoogleUser: true,
    };
  }
  if (isDevelopment && status === 'local-only' && user === null && activeOwnerId === null) {
    return { ownerUserId: DEVELOPMENT_OWNER, key: 'development/dev', isDevelopment, isGoogleUser: false };
  }
  return null;
};
