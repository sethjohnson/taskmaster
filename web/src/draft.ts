import { createDraftStorage } from '@seth/pwa-kit/draft';

export const {
  loadDraft,
  saveDraft,
  clearDraft,
  clearDraftsWithPrefix,
  useDraftState,
} = createDraftStorage('taskmaster:draft:');
