import { BackendApiError, readDriveSnapshot, writeDriveSnapshot } from '../api/backendApi';
import type { AppDocument } from '../types';
import { markDocumentSynced } from '../utils/documentUtils';
import { documentsHaveSameContent, mergeDocuments } from './documentMerge';

const MAX_CONFLICT_ATTEMPTS = 3;

export const syncBackendDocument = async (
  userId: string,
  localDocument: AppDocument,
  syncBase: AppDocument | null,
  ensureCurrentOperation: () => void,
): Promise<AppDocument> => {
  // Keep the same merge base through conflict retries: it describes what this
  // local notebook last acknowledged, not whatever was most recently downloaded.
  for (let attempt = 0; attempt < MAX_CONFLICT_ATTEMPTS; attempt += 1) {
    ensureCurrentOperation();
    const snapshot = await readDriveSnapshot(userId);
    ensureCurrentOperation();
    const primary = snapshot.documents[0]?.document;
    const combined = primary && snapshot.documents.slice(1).reduce(
      (document, entry) => mergeDocuments(null, entry.document, document), primary,
    );
    const merged = combined ? mergeDocuments(syncBase, localDocument, combined) : localDocument;
    if (primary && !snapshot.needsWrite && documentsHaveSameContent(merged, primary)) {
      return markDocumentSynced(merged, snapshot.revision);
    }
    try {
      ensureCurrentOperation();
      const result = await writeDriveSnapshot(userId, snapshot.revision,
        markDocumentSynced(merged, snapshot.revision));
      ensureCurrentOperation();
      return markDocumentSynced(result.document, result.revision);
    } catch (error: unknown) {
      if (!(error instanceof BackendApiError) || error.code !== 'revision_conflict') throw error;
    }
  }
  throw new BackendApiError(409, 'revision_conflict');
};
