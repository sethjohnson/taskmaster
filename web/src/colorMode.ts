import { useSyncExternalStore } from 'react';

export type ColorMode = 'system' | 'dark' | 'light';

export const COLOR_MODE_OPTIONS: ReadonlyArray<{ value: ColorMode; label: string }> = [
  { value: 'system', label: 'Auto (System)' },
  { value: 'dark', label: 'Dark (OLED)' },
  { value: 'light', label: 'Light' },
];

const COLOR_MODE_STORAGE_KEY = 'tm_color_mode';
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
      if (e.key === COLOR_MODE_STORAGE_KEY || e.key === null) {
        applyColorMode(getColorMode());
        notifyListeners();
      }
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getColorMode(storage: StorageLike | undefined = getStorage()): ColorMode {
  try {
    const raw = storage?.getItem(COLOR_MODE_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw;
  } catch {
    // Ignore storage access errors
  }
  return 'system';
}

export function applyColorMode(mode: ColorMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (mode === 'dark' || mode === 'light') {
    root.setAttribute('data-mode', mode);
  } else {
    root.removeAttribute('data-mode');
  }

  const head = document.head;
  if (!head) return;
  const overrideMeta = head.querySelector<HTMLMetaElement>('meta#tm-theme-color-override');
  if (mode === 'dark' || mode === 'light') {
    const color = mode === 'dark' ? '#000000' : '#f2f2f7';
    if (overrideMeta) {
      overrideMeta.content = color;
    } else {
      const meta = document.createElement('meta');
      meta.id = 'tm-theme-color-override';
      meta.name = 'theme-color';
      meta.content = color;
      head.appendChild(meta);
    }
  } else if (overrideMeta) {
    overrideMeta.remove();
  }
}

export function setColorMode(mode: ColorMode, storage: StorageLike | undefined = getStorage()): void {
  try {
    storage?.setItem(COLOR_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota errors
  }
  applyColorMode(mode);
  notifyListeners();
}

export function useColorMode(): readonly [ColorMode, (mode: ColorMode) => void] {
  const value = useSyncExternalStore<ColorMode>(
    subscribe,
    () => getColorMode(),
    () => 'system',
  );
  return [value, setColorMode] as const;
}
