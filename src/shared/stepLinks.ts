import { compactWebLinkLabel } from './linkLabels.ts';
import type { TaskLink } from './types.ts';

export type StepLabelSegment =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; link: TaskLink };

export interface ParsedStepLabel {
  segments: StepLabelSegment[];
  trailingLinks: TaskLink[];
}

const SAFE_WEB_TLDS =
  'com|org|net|gov|edu|io|app|co|us|uk|jp|dev|ai|me|bank|health|tax|ca|de|fr';

const SECONDARY_DISCLOSURE_URL =
  /\/(?:disclosures?|security|privacy|terms|legal|unsubscribe|optout|opt-out|hipaa|accessibility|help\/privacy)\b/i;

const SECONDARY_DISCLOSURE_LABEL =
  /\b(?:privacy|security center|terms of|disclosures?|hipaa|unsubscribe|opt out|legal notice|manage preferences)\b/i;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function overlapsAny(start: number, end: number, taken: Array<[number, number]>): boolean {
  return taken.some(([s, e]) => start < e && end > s);
}

function findBestPhraseMatch(
  haystack: string,
  needle: string,
  taken: Array<[number, number]>,
): [number, number] | null {
  const trimmed = needle.trim();
  if (!trimmed) return null;
  const rx = new RegExp(escapeRegExp(trimmed), 'gi');
  let m: RegExpExecArray | null;
  while ((m = rx.exec(haystack)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (overlapsAny(start, end, taken)) continue;
    // Avoid matching inside the middle of an alphanumeric word (e.g. "mail" inside "Gmail")
    const startsWord = isWordChar(trimmed[0]);
    const endsWord = isWordChar(trimmed[trimmed.length - 1]);
    if (startsWord && isWordChar(haystack[start - 1])) continue;
    if (endsWord && isWordChar(haystack[end])) continue;
    return [start, end];
  }
  return null;
}

function isSecondaryDisclosureLink(link: TaskLink): boolean {
  return (
    SECONDARY_DISCLOSURE_URL.test(link.url) ||
    SECONDARY_DISCLOSURE_LABEL.test(link.label)
  );
}

function normalizedHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * Deterministically derive inline step links from bare URLs, email addresses,
 * safe web domains, and matching task-level links.
 * Preserves existing links untouched when `existingLinks` is non-empty.
 */
export function enrichStepLinks(
  label: string,
  existingLinks?: TaskLink[],
  taskLinks?: TaskLink[],
): TaskLink[] {
  if (existingLinks && existingLinks.length > 0) {
    return existingLinks;
  }
  if (!label || !label.trim()) return [];

  const allTaskLinks = taskLinks ?? [];
  const gmailLink =
    allTaskLinks.find((l) => l.kind === 'gmail' || l.url.includes('mail.google.com')) ?? null;
  const primaryWebLinks = allTaskLinks.filter(
    (l) =>
      l.kind !== 'discord' &&
      l.kind !== 'gmail' &&
      l.kind !== 'file' &&
      !l.url.includes('discord.com/channels/') &&
      !l.url.includes('mail.google.com') &&
      /^https?:\/\//i.test(l.url) &&
      !isSecondaryDisclosureLink(l),
  );

  const taken: Array<[number, number]> = [];
  const derived: Array<{ start: number; link: TaskLink }> = [];
  const seenUrls = new Set<string>();

  const addDerived = (start: number, end: number, link: TaskLink) => {
    if (overlapsAny(start, end, taken)) return;
    if (seenUrls.has(link.url)) return;
    taken.push([start, end]);
    seenUrls.add(link.url);
    derived.push({ start, link });
  };

  // 1. Explicit http(s):// URLs inside step text (skip loopback/CLI-flag local addresses)
  const urlRx = /https?:\/\/[^\s<>"')\]}]+/gi;
  let um: RegExpExecArray | null;
  while ((um = urlRx.exec(label)) !== null) {
    const raw = um[0].replace(/[.,;:!?]+$/, '');
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i.test(raw)) continue;
    const start = um.index;
    const end = start + raw.length;
    addDerived(start, end, {
      label: raw,
      url: raw,
      kind: raw.includes('mail.google.com') ? 'gmail' : 'url',
    });
  }

  // 2. Email addresses inside step text -> mailto:
  const emailRx = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  let em: RegExpExecArray | null;
  while ((em = emailRx.exec(label)) !== null) {
    const addr = em[0];
    addDerived(em.index, em.index + addr.length, {
      label: addr,
      url: `mailto:${addr}`,
      kind: 'mailto',
    });
  }

  // 3. Bare web domains with allowlisted TLDs (never matches code files like foo.js / bar.ts)
  const domainRx = new RegExp(
    `(?:^|[^A-Za-z0-9@./_-])((?:[A-Za-z0-9-]+\\.)+(?:${SAFE_WEB_TLDS}))(?=$|[^A-Za-z0-9._-])`,
    'gi',
  );
  let dm: RegExpExecArray | null;
  while ((dm = domainRx.exec(label)) !== null) {
    const domain = dm[1];
    const start = dm.index + (dm[0].length - domain.length);
    const end = start + domain.length;
    const cleanDomain = domain.toLowerCase().replace(/^www\./, '');
    const matchingTaskLink = primaryWebLinks.find(
      (l) => normalizedHost(l.url) === cleanDomain,
    );
    addDerived(start, end, {
      label: domain,
      url: matchingTaskLink ? matchingTaskLink.url : `https://${domain}/`,
      kind: 'url',
    });
  }

  // 4. Match clean task-level web link labels / brands in step text
  for (const tl of primaryWebLinks) {
    const compact = compactWebLinkLabel(tl.label, tl.url);
    const candidates: string[] = [];
    if (compact && compact !== 'Open Link') {
      candidates.push(`${compact} Online`, `${compact} Portal`, compact);
    }
    const rawTrim = tl.label.trim();
    if (
      rawTrim &&
      rawTrim.length <= 32 &&
      !/^https?:\/\//i.test(rawTrim) &&
      !/^(?:source|reference|link|open link|url|start|view in browser|click here)$/i.test(rawTrim) &&
      !candidates.some((c) => c.toLowerCase() === rawTrim.toLowerCase())
    ) {
      candidates.push(rawTrim);
    }
    // Sort longest candidate first
    candidates.sort((a, b) => b.length - a.length);
    for (const phrase of candidates) {
      const m = findBestPhraseMatch(label, phrase, taken);
      if (m) {
        addDerived(m[0], m[1], {
          label: label.slice(m[0], m[1]),
          url: tl.url,
          kind: tl.kind ?? 'url',
        });
        break;
      }
    }
  }

  // 5. Gmail link match when step references Gmail or opening/checking email
  if (gmailLink && !derived.some((d) => d.link.kind === 'gmail' || d.link.kind === 'mailto')) {
    const gmailMatch = findBestPhraseMatch(label, 'Gmail', taken);
    if (gmailMatch) {
      addDerived(gmailMatch[0], gmailMatch[1], {
        label: label.slice(gmailMatch[0], gmailMatch[1]),
        url: gmailLink.url,
        kind: 'gmail',
      });
    } else {
      const actionEmailRx = /\b(?:log\s+into|open|check|review|view|in|via)\s+(the\s+email|email)\b/i;
      const aem = actionEmailRx.exec(label);
      if (aem) {
        const phrase = aem[1];
        const start = aem.index + aem[0].length - phrase.length;
        addDerived(start, start + phrase.length, {
          label: phrase,
          url: gmailLink.url,
          kind: 'gmail',
        });
      }
    }
  }

  // 6. Primary action-link fallback for explicit navigation phrases ("provided link", "Google Cloud Console", "Citi Online", "portal")
  if (primaryWebLinks.length > 0 && !derived.some((d) => d.link.kind === 'url')) {
    const primary = primaryWebLinks[0];
    const navPhraseRx =
      /\b(the provided link|provided link|Google Cloud Console|Citi Online|Donor Portal|Customer Portal|Member Portal|Online Portal|the portal|portal|the link)\b/i;
    const nm = navPhraseRx.exec(label);
    if (nm) {
      const phrase = nm[1];
      const start = nm.index;
      addDerived(start, start + phrase.length, {
        label: phrase,
        url: primary.url,
        kind: primary.kind ?? 'url',
      });
    }
  }

  derived.sort((a, b) => a.start - b.start);
  return derived.map((d) => d.link);
}

/**
 * Matches checklist item links to phrases inside the step label so chips render
 * inline in place of repeated words. Links whose labels do not appear in the
 * text are returned in `trailingLinks`.
 */
export function splitStepLabelWithLinks(
  label: string,
  links?: TaskLink[],
): ParsedStepLabel {
  if (!links || links.length === 0) {
    return {
      segments: label ? [{ type: 'text', text: label }] : [],
      trailingLinks: [],
    };
  }

  // Match longer link labels first so specific phrases win over shorter substrings
  const indexed = links.map((link, idx) => ({ link, idx }));
  indexed.sort((a, b) => b.link.label.trim().length - a.link.label.trim().length || a.idx - b.idx);

  const taken: Array<[number, number]> = [];
  const matches: Array<{ start: number; end: number; link: TaskLink }> = [];
  const unmatchedIndices = new Set<number>(links.map((_, idx) => idx));

  for (const { link, idx } of indexed) {
    const candidateLabels = [link.label.trim()];
    if ((link.kind === 'mailto' || /^mailto:/i.test(link.url)) && !candidateLabels[0].includes('@')) {
      const addr = link.url.replace(/^mailto:/i, '').split('?')[0].trim();
      if (addr) candidateLabels.push(addr);
    }
    let found: [number, number] | null = null;
    for (const phrase of candidateLabels) {
      found = findBestPhraseMatch(label, phrase, taken);
      if (found) break;
    }
    if (found) {
      taken.push(found);
      matches.push({ start: found[0], end: found[1], link });
      unmatchedIndices.delete(idx);
    }
  }

  matches.sort((a, b) => a.start - b.start);

  const segments: StepLabelSegment[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) {
      segments.push({ type: 'text', text: label.slice(cursor, match.start) });
    }
    segments.push({
      type: 'link',
      text: label.slice(match.start, match.end),
      link: match.link,
    });
    cursor = match.end;
  }
  if (cursor < label.length) {
    segments.push({ type: 'text', text: label.slice(cursor) });
  }

  const trailingLinks = links.filter((_, idx) => unmatchedIndices.has(idx));
  return { segments, trailingLinks };
}
