import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getGmailApiPath } from '../server/config.ts';

export interface GmailPreviewMessageMeta {
  id: string;
  thread_id: string;
  date: string | null;
  from: string | null;
  subject: string;
  snippet: string;
}

export interface GmailExtractedLink {
  label: string;
  url: string;
}

export interface GmailPreviewDetail extends GmailPreviewMessageMeta {
  body_text: string;
  body_html: string | null;
  extracted_links: GmailExtractedLink[];
}

export interface GmailPreviewResponse {
  query: string;
  messages: GmailPreviewMessageMeta[];
  active: GmailPreviewDetail | null;
}

export interface GmailReaderDeps {
  searchMessages: (opts: { query: string; max_results: number }) => Promise<{
    messages?: GmailPreviewMessageMeta[];
  }>;
  getMessage: (opts: {
    message_id: string;
    max_chars?: number;
    include_html?: boolean;
  }) => Promise<
    GmailPreviewMessageMeta & {
      body_text: string;
      body_html?: string;
    }
  >;
}

export function parseGmailUrlToQuery(urlOrQuery: string): string {
  const trimmed = urlOrQuery.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const hash = parsed.hash || '';
    const searchPrefix = '#search/';
    if (hash.startsWith(searchPrefix)) {
      return decodeURIComponent(hash.slice(searchPrefix.length));
    }
    const qParam = parsed.searchParams.get('q');
    if (qParam) return qParam;
  } catch {
    // Fall back to raw input
  }
  return trimmed;
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype\b|<html\b|<head\b|<body\b|<table\b|<div\b)/i.test(text);
}

export function htmlToCleanText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<!DOCTYPE[^>]*>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote|section|article|header|footer)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sanitizeEmailHtml(rawHtml: string): string {
  const stripped = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const injectHead =
    '<base target="_blank" rel="noreferrer"><style>html,body{margin:0!important;padding:0!important;max-width:100%!important;overflow-x:hidden!important;}table{max-width:100%!important;}</style>';
  if (/<head[^>]*>/i.test(stripped)) {
    return stripped.replace(/<head([^>]*)>/i, `<head$1>${injectHead}`);
  }
  return `${injectHead}${stripped}`;
}

export function extractLinksFromMessage(bodyText: string, bodyHtml?: string): GmailExtractedLink[] {
  const seen = new Set<string>();
  const links: GmailExtractedLink[] = [];

  const addLink = (rawUrl: string, rawLabel?: string) => {
    const cleanUrl = rawUrl.replace(/[),.;>]+$/, '').trim();
    if (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('http://')) return;
    if (seen.has(cleanUrl)) return;
    if (/\.(png|jpg|jpeg|gif|webp|svg)(\?|$)/i.test(cleanUrl)) return;
    if (/w3\.org\/TR\/xhtml/i.test(cleanUrl)) return;
    seen.add(cleanUrl);

    let label = (rawLabel ?? '').replace(/\s+/g, ' ').trim();
    if (!label || label.startsWith('http')) {
      try {
        label = new URL(cleanUrl).hostname.replace(/^www\./, '');
      } catch {
        label = cleanUrl.slice(0, 40);
      }
    }
    links.push({ label: label.slice(0, 60), url: cleanUrl });
  };

  if (bodyHtml) {
    const bodyOnly = bodyHtml.replace(/<head[\s\S]*?<\/head>/gi, ' ');
    const anchorRegex = /<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRegex.exec(bodyOnly)) !== null && links.length < 15) {
      let textOnly = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!textOnly) {
        const altMatch = /\balt\s*=\s*["']([^"']+)["']/i.exec(m[2]);
        if (altMatch?.[1]) textOnly = altMatch[1].trim();
      }
      addLink(m[1], textOnly);
    }
    if (links.length > 0) return links;
  }

  const cleanSource = looksLikeHtml(bodyText) ? htmlToCleanText(bodyText) : bodyText;
  const plainUrlRegex = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;
  let pm: RegExpExecArray | null;
  while ((pm = plainUrlRegex.exec(cleanSource)) !== null && links.length < 15) {
    addLink(pm[0]);
  }

  return links;
}

export async function loadDefaultGmailDeps(): Promise<GmailReaderDeps> {
  const apiPath = getGmailApiPath();
  if (!apiPath || !fs.existsSync(apiPath)) {
    throw new Error(
      apiPath
        ? `Gmail API module not found at ${apiPath}`
        : 'TASKMASTER_GMAIL_API_PATH is not configured',
    );
  }
  const mod = (await import(pathToFileURL(apiPath).href)) as GmailReaderDeps;
  return mod;
}

export async function fetchGmailPreview(
  options: { url?: string; query?: string; message_id?: string },
  deps?: GmailReaderDeps,
): Promise<GmailPreviewResponse> {
  const gmail = deps ?? (await loadDefaultGmailDeps());
  const query = options.query?.trim() || (options.url ? parseGmailUrlToQuery(options.url) : '');

  if (!query && !options.message_id) {
    throw new Error('Either url, q, or message_id is required');
  }

  let messages: GmailPreviewMessageMeta[] = [];
  if (query) {
    const searchRes = await gmail.searchMessages({ query, max_results: 5 });
    messages = searchRes.messages ?? [];
  }

  const targetId = options.message_id?.trim() || messages[0]?.id;
  if (!targetId) {
    return { query, messages: [], active: null };
  }

  const full = await gmail.getMessage({
    message_id: targetId,
    max_chars: 100000,
    include_html: true,
  });

  const rawHtml = full.body_html ?? (looksLikeHtml(full.body_text ?? '') ? full.body_text : undefined);
  const cleanText = looksLikeHtml(full.body_text ?? '')
    ? htmlToCleanText(full.body_text ?? '')
    : (full.body_text ?? '').trim() || (rawHtml ? htmlToCleanText(rawHtml) : '');

  const extracted_links = extractLinksFromMessage(cleanText, rawHtml);
  const active: GmailPreviewDetail = {
    id: full.id,
    thread_id: full.thread_id,
    date: full.date,
    from: full.from,
    subject: full.subject,
    snippet: full.snippet,
    body_text: cleanText.slice(0, 20000),
    body_html: rawHtml ? sanitizeEmailHtml(rawHtml) : null,
    extracted_links,
  };

  if (messages.length === 0) {
    messages = [
      {
        id: full.id,
        thread_id: full.thread_id,
        date: full.date,
        from: full.from,
        subject: full.subject,
        snippet: full.snippet,
      },
    ];
  }

  return { query, messages, active };
}
