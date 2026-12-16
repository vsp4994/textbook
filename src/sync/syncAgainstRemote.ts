import { GoogleApiError } from '../api/googleApiService';
import type { GoogleDriveSyncService } from '../googleDriveSync';
import type { AppDocument, DriveFileMetadata } from '../types';
import { isAppDocument, markDocumentSynced, migrateDocument } from '../utils/documentUtils';
import { documentsHaveSameContent, mergeDocuments } from './documentMerge';

const MAX_REMOTE_RETRIES = 3;

interface RemoteSyncResult {
  syncedDocument: AppDocument;
  remoteFileId: string;
  isSyncBaseCurrent: boolean;
}

const sameRemoteFile = (file: DriveFileMetadata, other: DriveFileMetadata | undefined): boolean =>
  file.id === other?.id && file.version === other.version;

export const syncAgainstRemote = async (
  driveService: GoogleDriveSyncService,
  localDocument: AppDocument,
  storedBase: AppDocument | null
): Promise<RemoteSyncResult> => {
  const syncBase = isAppDocument(storedBase) ? migrateDocument(storedBase) : null;
  const hasCanonicalBase =
    storedBase !== null && syncBase !== null &&
    storedBase.syncMetadata.isDirty === false &&
    documentsHaveSameContent(storedBase, syncBase);

  for (let attempt = 0; attempt < MAX_REMOTE_RETRIES; attempt += 1) {
    const remoteFiles = await driveService.findFiles();
    const remoteFile = remoteFiles[0];
    if (!remoteFile) {
      // Narrow the window in which two first-sync clients can both create a file.
      if ((await driveService.findFiles()).length > 0) continue;
      const uploaded = await driveService.uploadFile(markDocumentSynced(localDocument, ''), null);
      return {
        syncedDocument: markDocumentSynced(localDocument, uploaded.version),
        remoteFileId: uploaded.id,
        isSyncBaseCurrent: false,
      };
    }

    const hasCachedRemote =
      remoteFiles.length === 1 && hasCanonicalBase &&
      syncBase.syncMetadata.remoteFileId === remoteFile.id &&
      syncBase.syncMetadata.remoteRevision === remoteFile.version;

    if (hasCachedRemote && documentsHaveSameContent(localDocument, syncBase)) {
      return {
        syncedDocument: markDocumentSynced(localDocument, remoteFile.version),
        remoteFileId: remoteFile.id,
        isSyncBaseCurrent: true,
      };
    }

    try {
      const primaryRemote = hasCachedRemote ? syncBase : await driveService.downloadFile(remoteFile.id);
      let combinedRemote = migrateDocument(primaryRemote);
      // Preserve duplicate data without deleting any files.
      for (const duplicate of remoteFiles.slice(1)) {
        const duplicateDocument = migrateDocument(await driveService.downloadFile(duplicate.id));
        combinedRemote = mergeDocuments(null, duplicateDocument, combinedRemote);
      }

      // A replacement file with a different logical document may have no common
      // ancestor. Preserve data from both sides rather than inferring deletions.
      const mergeBase = remoteFiles.length === 1 && syncBase?.documentId !== primaryRemote.documentId
        ? null
        : syncBase;
      const merged = mergeDocuments(mergeBase, localDocument, combinedRemote);
      const needsUpload = !documentsHaveSameContent(merged, primaryRemote);

      // Bind downloaded content to a confirmed revision, and re-check immediately
      // before PATCH. Drive v3 doesn't document a conditional multipart update.
      if (remoteFiles.length === 1) {
        if (!sameRemoteFile(remoteFile, await driveService.getFileMetadata(remoteFile.id))) continue;
      } else {
        const latestFiles = await driveService.findFiles();
        if (latestFiles.length !== remoteFiles.length ||
            !remoteFiles.every((file, index) => sameRemoteFile(file, latestFiles[index]))) continue;
      }

      const confirmedFile = needsUpload
        ? await driveService.uploadFile(markDocumentSynced(merged, remoteFile.version), remoteFile.id)
        : remoteFile;
      if (confirmedFile.id !== remoteFile.id) throw new Error('Google Drive returned an unexpected file.');
      return {
        syncedDocument: markDocumentSynced(merged, confirmedFile.version),
        remoteFileId: confirmedFile.id,
        isSyncBaseCurrent: false,
      };
    } catch (error: unknown) {
      // A file can be deleted or replaced between listing and reading/updating it.
      if (!(error instanceof GoogleApiError) || error.status !== 404) throw error;
    }
  }

  throw new Error('Google Drive changed repeatedly during sync. Local data was kept; retry sync.');
};
