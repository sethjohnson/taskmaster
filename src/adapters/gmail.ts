import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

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

const GMAIL_API_PATH = '/path/to/gmail-api.js';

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

export function extractLinksFromMessage(bodyText: string, bodyHtml?: string): GmailExtractedLink[] {
  const seen = new Set<string>();
  const links: GmailExtractedLink[] = [];

  const addLink = (rawUrl: string, rawLabel?: string) => {
    const cleanUrl = rawUrl.replace(/[),.;>]+$/, '').trim();
    if (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('http://')) return;
    if (seen.has(cleanUrl)) return;
    if (/\.(png|jpg|jpeg|gif|webp|svg)(\?|$)/i.test(cleanUrl)) return;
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
    const anchorRegex = /<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRegex.exec(bodyHtml)) !== null && links.length < 15) {
      const textOnly = m[2].replace(/<[^>]+>/g, ' ').trim();
      addLink(m[1], textOnly);
    }
  }

  const plainUrlRegex = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;
  let pm: RegExpExecArray | null;
  while ((pm = plainUrlRegex.exec(bodyText)) !== null && links.length < 15) {
    addLink(pm[0]);
  }

  return links;
}

export async function loadDefaultGmailDeps(): Promise<GmailReaderDeps> {
  if (!fs.existsSync(GMAIL_API_PATH)) {
    throw new Error(`Gmail API module not found at ${GMAIL_API_PATH}`);
  }
  const mod = (await import(pathToFileURL(GMAIL_API_PATH).href)) as GmailReaderDeps;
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
    max_chars: 15000,
    include_html: true,
  });

  const extracted_links = extractLinksFromMessage(full.body_text ?? '', full.body_html);
  const active: GmailPreviewDetail = {
    id: full.id,
    thread_id: full.thread_id,
    date: full.date,
    from: full.from,
    subject: full.subject,
    snippet: full.snippet,
    body_text: full.body_text ?? '',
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
