import type { GoogleApiService } from './api/googleApiService';
import type { AppDocument, DriveFileMetadata, DriveUser } from './types';
import { isAppDocument } from './utils/documentUtils';

const DRIVE_FILE_NAME = 'textbook-data.json';
const DRIVE_API_BASE_URL = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE_URL = 'https://www.googleapis.com/upload/drive/v3';

interface DriveFileListResponse {
  files: DriveFileMetadata[];
  nextPageToken?: string;
}

interface DriveAboutResponse {
  user: {
    permissionId: string;
    displayName?: string;
    emailAddress?: string;
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isDriveFileMetadata = (value: unknown): value is DriveFileMetadata => {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' && value.id.length > 0 &&
    typeof value.version === 'string' && /^\d+$/.test(value.version) &&
    typeof value.modifiedTime === 'string'
  );
};

const isDriveFileListResponse = (value: unknown): value is DriveFileListResponse =>
  isRecord(value) && Array.isArray(value.files) && value.files.every(isDriveFileMetadata) &&
  (value.nextPageToken === undefined || typeof value.nextPageToken === 'string');

const isDriveAboutResponse = (value: unknown): value is DriveAboutResponse => {
  if (!isRecord(value) || !isRecord(value.user)) return false;
  return (
    typeof value.user.permissionId === 'string' && value.user.permissionId.trim().length > 0 &&
    (value.user.displayName === undefined || typeof value.user.displayName === 'string') &&
    (value.user.emailAddress === undefined || typeof value.user.emailAddress === 'string')
  );
};

export interface GoogleDriveSyncService {
  getCurrentUser: () => Promise<DriveUser>;
  findFiles: () => Promise<DriveFileMetadata[]>;
  getFileMetadata: (fileId: string) => Promise<DriveFileMetadata>;
  downloadFile: (fileId: string) => Promise<AppDocument>;
  uploadFile: (document: AppDocument, fileId: string | null) => Promise<DriveFileMetadata>;
}

export const createGoogleDriveSyncService = (apiService: GoogleApiService): GoogleDriveSyncService => {
  const getCurrentUser = async (): Promise<DriveUser> => {
    const params = new URLSearchParams({ fields: 'user(permissionId,displayName,emailAddress)' });
    const response = await apiService.requestJson(
      `${DRIVE_API_BASE_URL}/about?${params.toString()}`,
      undefined,
      isDriveAboutResponse
    );

    return {
      id: response.user.permissionId,
      displayName: response.user.displayName ?? '',
      emailAddress: response.user.emailAddress ?? '',
    };
  };

  const findFiles = async (): Promise<DriveFileMetadata[]> => {
    const params = new URLSearchParams({
      q: `name = '${DRIVE_FILE_NAME}' and 'appDataFolder' in parents and trashed = false`,
      spaces: 'appDataFolder',
      orderBy: 'modifiedTime desc',
      pageSize: '100',
      fields: 'nextPageToken,files(id,version,modifiedTime)',
    });

    const files: DriveFileMetadata[] = [];
    let nextPageToken: string | undefined;
    do {
      if (nextPageToken) params.set('pageToken', nextPageToken);
      const response = await apiService.requestJson(
        `${DRIVE_API_BASE_URL}/files?${params.toString()}`,
        undefined,
        isDriveFileListResponse
      );
      files.push(...response.files);
      nextPageToken = response.nextPageToken;
    } while (nextPageToken);
    return files;
  };

  const getFileMetadata = async (fileId: string): Promise<DriveFileMetadata> => {
    const params = new URLSearchParams({ fields: 'id,version,modifiedTime' });
    return apiService.requestJson(
      `${DRIVE_API_BASE_URL}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      undefined,
      isDriveFileMetadata
    );
  };

  const downloadFile = async (fileId: string): Promise<AppDocument> => {
    const response = await apiService.request(
      `${DRIVE_API_BASE_URL}/files/${encodeURIComponent(fileId)}?alt=media`
    );
    const value: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });

    if (!isAppDocument(value)) {
      throw new Error('The Google Drive data file is invalid or corrupted. Local data was not replaced.');
    }

    // Deliberately return the RAW stored document (do NOT migrate here). The sync
    // layer compares this against the canonical (migrated/merged) form to decide
    // whether to write back. If we pre-migrated here, the comparison would always
    // see "same content" and never rewrite Drive — leaving stale fields like
    // `text`/`depth` embedded in the file forever. Returning raw lets the sync
    // detect the difference and upload a clean copy that strips them.
    return value;
  };

  const uploadFile = async (
    document: AppDocument,
    fileId: string | null
  ): Promise<DriveFileMetadata> => {
    const boundary = `textbook_${crypto.randomUUID()}`;
    const metadata = fileId
      ? { name: DRIVE_FILE_NAME }
      : { name: DRIVE_FILE_NAME, parents: ['appDataFolder'] };

    const requestBody = new Blob([
      `--${boundary}\r\n`,
      'Content-Type: application/json; charset=UTF-8\r\n\r\n',
      JSON.stringify(metadata),
      `\r\n--${boundary}\r\n`,
      'Content-Type: application/json; charset=UTF-8\r\n\r\n',
      JSON.stringify(document),
      `\r\n--${boundary}--`,
    ]);

    const params = new URLSearchParams({
      uploadType: 'multipart',
      fields: 'id,version,modifiedTime',
    });

    const url = fileId
      ? `${DRIVE_UPLOAD_BASE_URL}/files/${encodeURIComponent(fileId)}?${params.toString()}`
      : `${DRIVE_UPLOAD_BASE_URL}/files?${params.toString()}`;

    return apiService.requestJson(
      url,
      {
        method: fileId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: requestBody,
      },
      isDriveFileMetadata
    );
  };

  return {
    getCurrentUser,
    findFiles,
    getFileMetadata,
    downloadFile,
    uploadFile,
  };
};
