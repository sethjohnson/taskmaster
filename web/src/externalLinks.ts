import { useSyncExternalStore } from 'react';

export type ExternalBrowserTarget = 'chrome' | 'safari' | 'firefox' | 'brave' | 'in_app';

export const EXTERNAL_BROWSER_OPTIONS: ReadonlyArray<{
  value: ExternalBrowserTarget;
  label: string;
}> = [
  { value: 'chrome', label: 'Chrome (default)' },
  { value: 'safari', label: 'Safari' },
  { value: 'firefox', label: 'Firefox' },
  { value: 'brave', label: 'Brave' },
  { value: 'in_app', label: 'In-App Sheet (iOS default)' },
];

const STORAGE_KEY = 'tm_ios_external_browser';
const VALID_TARGETS = new Set<ExternalBrowserTarget>(['chrome', 'safari', 'firefox', 'brave', 'in_app']);
const listeners = new Set<() => void>();
let storageBound = false;

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageBound && typeof globalThis.window?.addEventListener === 'function') {
    storageBound = true;
    globalThis.window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY || e.key === null) notifyListeners();
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getExternalBrowserTarget(): ExternalBrowserTarget {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw && VALID_TARGETS.has(raw as ExternalBrowserTarget)) {
      return raw as ExternalBrowserTarget;
    }
  } catch {
    // Ignore storage access errors (private browsing / non-browser test env)
  }
  return 'chrome';
}

export function setExternalBrowserTarget(target: ExternalBrowserTarget): void {
  const next = VALID_TARGETS.has(target) ? target : 'chrome';
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage access errors
  }
  notifyListeners();
}

export function useExternalBrowserTarget(): [ExternalBrowserTarget, (next: ExternalBrowserTarget) => void] {
  const target = useSyncExternalStore<ExternalBrowserTarget>(
    subscribe,
    getExternalBrowserTarget,
    () => 'chrome',
  );
  return [target, setExternalBrowserTarget];
}

interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
}

interface WindowLike {
  matchMedia?: (query: string) => { matches: boolean };
}

export function isIosStandalone(
  nav: NavigatorLike | undefined = globalThis.navigator as NavigatorLike | undefined,
  win: WindowLike | undefined = globalThis.window as WindowLike | undefined,
): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1);
  if (!isIosDevice) return false;
  if (nav.standalone === true) return true;
  return Boolean(win?.matchMedia?.('(display-mode: standalone)').matches);
}

export function isDiscordChannelUrl(rawUrl: string): boolean {
  return /^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\//i.test(rawUrl.trim());
}

export function toDiscordAppUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\//i, 'discord://discord.com/');
}

export function isGoogleMapsUrl(rawUrl: string): boolean {
  return /^https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.google\.com)\b/i.test(rawUrl.trim());
}

export function toGoogleMapsAppUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const query = parsed.searchParams.get('query') ?? parsed.searchParams.get('q');
    if (query) {
      return `comgooglemaps://?q=${encodeURIComponent(query)}`;
    }
  } catch {
    // fall through
  }
  return trimmed.replace(/^https?:\/\//i, 'comgooglemaps://');
}

export interface ExternalBrowserOptions {
  target?: ExternalBrowserTarget;
  iosStandalone?: boolean;
}

export function toExternalBrowserUrl(rawUrl: string, opts: ExternalBrowserOptions = {}): string {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return rawUrl;

  const standalone = opts.iosStandalone ?? isIosStandalone();
  if (!standalone) return rawUrl;

  if (isDiscordChannelUrl(trimmed)) {
    return toDiscordAppUrl(trimmed);
  }

  if (isGoogleMapsUrl(trimmed)) {
    return toGoogleMapsAppUrl(trimmed);
  }

  const target = opts.target ?? getExternalBrowserTarget();
  switch (target) {
    case 'in_app':
      return rawUrl;
    case 'chrome':
      if (/^https:\/\//i.test(trimmed)) {
        return trimmed.replace(/^https:\/\//i, 'googlechromes://');
      }
      return trimmed.replace(/^http:\/\//i, 'googlechrome://');
    case 'safari':
      return `x-safari-${trimmed}`;
    case 'firefox':
      return `firefox://open-url?url=${encodeURIComponent(trimmed)}`;
    case 'brave':
      return `brave://open-url?url=${encodeURIComponent(trimmed)}`;
    default:
      return rawUrl;
  }
}

export function externalLinkProps(
  rawUrl: string,
  opts: ExternalBrowserOptions = {},
): { href: string; target?: '_blank'; rel?: 'noreferrer' } {
  const href = toExternalBrowserUrl(rawUrl, opts);
  if (href !== rawUrl || !/^https?:\/\//i.test(rawUrl.trim())) {
    return { href };
  }
  return { href: rawUrl, target: '_blank', rel: 'noreferrer' };
}

function decodeBasicHtmlEntities(value: string): string {
  return value.replace(/&amp;/gi, '&').replace(/&#38;/g, '&').replace(/&#x26;/gi, '&');
}

function encodeHtmlAttrAmp(value: string): string {
  return value.replace(/&/g, '&amp;');
}

export function rewriteHtmlLinksForExternalBrowser(
  html: string,
  opts: ExternalBrowserOptions = {},
): string {
  const standalone = opts.iosStandalone ?? isIosStandalone();
  const target = opts.target ?? getExternalBrowserTarget();
  if (!standalone) return html;

  return html.replace(/<a\b[^>]*>/gi, (tag) =>
    tag.replace(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i, (match, dbl?: string, sgl?: string) => {
      const quote = dbl !== undefined ? '"' : "'";
      const originalAttr = dbl !== undefined ? dbl : (sgl ?? '');
      const decoded = decodeBasicHtmlEntities(originalAttr);
      const rewritten = toExternalBrowserUrl(decoded, { ...opts, iosStandalone: standalone, target });
      if (rewritten === decoded) return match;
      return `href=${quote}${encodeHtmlAttrAmp(rewritten)}${quote}`;
    }),
  );
}
