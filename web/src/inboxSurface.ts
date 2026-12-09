import { useSyncExternalStore } from 'react';

const INBOX_STORAGE_KEY = 'tm_surface_inbox_in_views';
const REVIEW_STORAGE_KEY = 'tm_surface_review_in_views';
const listeners = new Set<() => void>();
let storageBound = false;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getStorage(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage;
  } catch {
    return undefined;
  }
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const win = (
    globalThis as {
      window?: { addEventListener?: (t: string, cb: (e: { key: string | null }) => void) => void };
    }
  ).window;
  if (!storageBound && typeof win?.addEventListener === 'function') {
    storageBound = true;
    win.addEventListener('storage', (e) => {
      if (e.key === INBOX_STORAGE_KEY || e.key === REVIEW_STORAGE_KEY || e.key === null) {
        notifyListeners();
      }
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Default-on preference to surface unapproved Inbox (`triage`) tasks across normal
 * task list surfaces (Today, Ready, Errands & Lists, Projects) with an annotation badge.
 */
export function getSurfaceInboxInViews(storage: StorageLike | undefined = getStorage()): boolean {
  try {
    const raw = storage?.getItem(INBOX_STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // Ignore storage access errors
  }
  return true;
}

export function setSurfaceInboxInViews(
  enabled: boolean,
  storage: StorageLike | undefined = getStorage(),
): void {
  try {
    storage?.setItem(INBOX_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors
  }
  notifyListeners();
}

export function useSurfaceInboxInViews(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore<boolean>(
    subscribe,
    () => getSurfaceInboxInViews(),
    () => true,
  );
  return [value, (next: boolean) => setSurfaceInboxInViews(next)];
}

/**
 * Default-on preference to surface tentatively completed (`in_review`) tasks inline across
 * normal task views with a "Tentatively done · Confirm?" badge and 1-tap Confirm/Keep Open controls.
 */
export function getSurfaceReviewInViews(storage: StorageLike | undefined = getStorage()): boolean {
  try {
    const raw = storage?.getItem(REVIEW_STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // Ignore storage access errors
  }
  return true;
}

export function setSurfaceReviewInViews(
  enabled: boolean,
  storage: StorageLike | undefined = getStorage(),
): void {
  try {
    storage?.setItem(REVIEW_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors
  }
  notifyListeners();
}

export function useSurfaceReviewInViews(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore<boolean>(
    subscribe,
    () => getSurfaceReviewInViews(),
    () => true,
  );
  return [value, (next: boolean) => setSurfaceReviewInViews(next)];
}
