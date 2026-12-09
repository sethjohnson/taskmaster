import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskStore } from '../db/store.ts';
import { getOwnerName } from '../server/config.ts';
import type {
  CalendarEventDiscrepancy,
  CalendarEventRecord,
  UpsertCalendarEventInput,
} from '../shared/types.ts';

const DEFAULT_OAUTH_KEYS_PATH =
  process.env.TASKMASTER_GCAL_OAUTH_KEYS ??
  path.join(os.homedir(), '.config', 'gcal-mcp', 'gcp-oauth.keys.json');
const DEFAULT_TOKENS_PATH =
  process.env.TASKMASTER_GCAL_TOKENS ??
  path.join(os.homedir(), '.config', 'google-calendar-mcp', 'tokens.json');

export interface GoogleCalendarApiEvent {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

export interface CalendarClientDeps {
  listEvents: (opts: {
    calendarId: string;
    timeMin: string;
    timeMax: string;
  }) => Promise<GoogleCalendarApiEvent[]>;
}

export interface ExtractedEmailEvent {
  title: string;
  date: string; // YYYY-MM-DD
  start_time?: string | null; // HH:MM (24-hour local)
  location?: string | null;
  provider?: string | null;
  is_cancellation?: boolean;
  requires_action?: boolean;
}

export interface CalendarCrossCheckResult {
  outcome: 'matched_ok' | 'matched_needs_action' | 'matched_mismatch' | 'missing_event';
  event?: CalendarEventRecord;
  discrepancy?: CalendarEventDiscrepancy | null;
  locationNote?: string | null;
  reason: string;
}

interface OAuthKeysFile {
  installed?: {
    client_id: string;
    client_secret: string;
    token_uri?: string;
  };
  web?: {
    client_id: string;
    client_secret: string;
    token_uri?: string;
  };
}

interface OAuthTokenEntry {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
}

export function getConfiguredCalendarIds(): string[] {
  return (process.env.TASKMASTER_CALENDAR_IDS ?? 'primary')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createGoogleCalendarClient(options?: {
  oauthKeysPath?: string;
  tokensPath?: string;
  accountKey?: string;
}): CalendarClientDeps {
  const keysPath = options?.oauthKeysPath ?? DEFAULT_OAUTH_KEYS_PATH;
  const tokensPath = options?.tokensPath ?? DEFAULT_TOKENS_PATH;
  const accountKey = options?.accountKey ?? 'normal';

  let cachedAccessToken: string | null = null;
  let cachedExpiryMs = 0;

  async function getAccessToken(): Promise<string> {
    if (cachedAccessToken && Date.now() < cachedExpiryMs - 60_000) {
      return cachedAccessToken;
    }

    if (!fs.existsSync(keysPath)) {
      throw new Error(`Google Calendar OAuth keys not found at ${keysPath}`);
    }
    if (!fs.existsSync(tokensPath)) {
      throw new Error(`Google Calendar tokens not found at ${tokensPath}`);
    }

    const keysRaw = JSON.parse(fs.readFileSync(keysPath, 'utf8')) as OAuthKeysFile;
    const creds = keysRaw.installed ?? keysRaw.web;
    if (!creds?.client_id || !creds?.client_secret) {
      throw new Error(`Invalid Google Calendar OAuth keys file at ${keysPath}`);
    }

    const tokensRaw = JSON.parse(fs.readFileSync(tokensPath, 'utf8')) as Record<
      string,
      OAuthTokenEntry
    >;
    const tokenEntry =
      tokensRaw[accountKey] ??
      Object.values(tokensRaw).find((v) => v && typeof v === 'object' && v.refresh_token);
    if (!tokenEntry) {
      throw new Error(`No OAuth token entry found in ${tokensPath}`);
    }

    if (
      tokenEntry.access_token &&
      typeof tokenEntry.expiry_date === 'number' &&
      Date.now() < tokenEntry.expiry_date - 60_000
    ) {
      cachedAccessToken = tokenEntry.access_token;
      cachedExpiryMs = tokenEntry.expiry_date;
      return cachedAccessToken;
    }

    if (!tokenEntry.refresh_token) {
      throw new Error(`Google Calendar token in ${tokensPath} is expired and lacks refresh_token`);
    }

    const tokenUri = creds.token_uri ?? 'https://oauth2.googleapis.com/token';
    const body = new URLSearchParams({
      client_id: creds.client_id,
      client_secret: creds.client_secret,
      refresh_token: tokenEntry.refresh_token,
      grant_type: 'refresh_token',
    });

    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google OAuth token refresh failed (${res.status}): ${errText.slice(0, 200)}`);
    }

    const refreshed = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!refreshed.access_token) {
      throw new Error('Google OAuth token refresh returned no access_token');
    }

    cachedAccessToken = refreshed.access_token;
    cachedExpiryMs = Date.now() + (refreshed.expires_in ?? 3600) * 1000;
    return cachedAccessToken;
  }

  return {
    listEvents: async ({ calendarId, timeMin, timeMax }) => {
      const token = await getAccessToken();
      const params = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        timeMin,
        timeMax,
      });
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Google Calendar API error (${res.status}): ${errText.slice(0, 200)}`);
      }
      const data = (await res.json()) as { items?: GoogleCalendarApiEvent[] };
      return data.items ?? [];
    },
  };
}

export async function syncGoogleCalendar(
  store: TaskStore,
  options?: {
    calendarIds?: string[];
    daysBack?: number;
    daysForward?: number;
    nowIso?: string;
    client?: CalendarClientDeps;
  },
): Promise<{ synced: number; removed: number; calendarIds: string[] }> {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const daysBack = options?.daysBack ?? 1;
  const daysForward = options?.daysForward ?? 30;
  const calendarIds = options?.calendarIds ?? getConfiguredCalendarIds();
  const client = options?.client ?? createGoogleCalendarClient();

  const windowStart = new Date(nowMs - daysBack * 86400 * 1000).toISOString();
  const windowEnd = new Date(nowMs + daysForward * 86400 * 1000).toISOString();

  const mapped: UpsertCalendarEventInput[] = [];
  for (const calendarId of calendarIds) {
    const items = await client.listEvents({
      calendarId,
      timeMin: windowStart,
      timeMax: windowEnd,
    });
    for (const item of items) {
      if (!item.id) continue;
      const startAt = item.start?.dateTime ?? item.start?.date;
      const endAt = item.end?.dateTime ?? item.end?.date ?? startAt;
      if (!startAt || !endAt) continue;
      const allDay = Boolean(item.start?.date && !item.start?.dateTime);
      const status: UpsertCalendarEventInput['status'] =
        item.status === 'cancelled'
          ? 'cancelled'
          : item.status === 'tentative'
            ? 'tentative'
            : 'confirmed';

      mapped.push({
        calendar_id: calendarId,
        gcal_event_id: item.id,
        summary: (item.summary ?? '(No title)').trim(),
        description: (item.description ?? '').trim(),
        location: (item.location ?? '').trim(),
        start_at: startAt,
        end_at: endAt,
        all_day: allDay,
        status,
        html_link: item.htmlLink ?? null,
      });
    }
  }

  const { upserted, removed } = store.upsertCalendarEvents(mapped, {
    calendarIds,
    windowStart,
    windowEnd,
    nowIso,
  });

  return { synced: upserted, removed, calendarIds };
}

const EVENT_STOPWORDS = new Set([
  'appointment',
  'appointments',
  'reminder',
  'reminders',
  'session',
  'visit',
  'meeting',
  'call',
  'with',
  'from',
  'your',
  'event',
  'booking',
  'reservation',
  'flight',
  'check',
  'confirm',
  'attend',
  'schedule',
  'scheduled',
  'upcoming',
  'today',
  'tomorrow',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'therapy',
  'doctor',
  'clinic',
  'office',
]);

function extractEventTokens(text: string): string[] {
  const ownerTokens = new Set(
    getOwnerName()
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/);
  const out = new Set<string>();
  for (const w of raw) {
    if (w.length < 3) continue;
    if (EVENT_STOPWORDS.has(w) || ownerTokens.has(w)) continue;
    out.add(w);
  }
  return Array.from(out);
}

/**
 * Parse local HH:MM (24-hour) into minutes since midnight, or null if unparseable.
 */
export function parseTimeToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // Match ISO timestamp local time part: YYYY-MM-DDTHH:MM...
  const isoMatch = /T(\d{2}):(\d{2})/.exec(trimmed);
  if (isoMatch) {
    const h = Number.parseInt(isoMatch[1], 10);
    const m = Number.parseInt(isoMatch[2], 10);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  }
  // Match 12-hour "4:00 PM" / "4 PM"
  const ampm = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(trimmed);
  if (ampm) {
    let h = Number.parseInt(ampm[1], 10);
    const m = ampm[2] ? Number.parseInt(ampm[2], 10) : 0;
    const mer = ampm[3].toLowerCase();
    if (h === 12) h = mer === 'am' ? 0 : 12;
    else if (mer === 'pm') h += 12;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  }
  // Match 24-hour "16:00"
  const hhmm = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (hhmm) {
    const h = Number.parseInt(hhmm[1], 10);
    const m = Number.parseInt(hhmm[2], 10);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  }
  return null;
}

export function formatMinutes12h(totalMins: number): string {
  const h24 = Math.floor(totalMins / 60) % 24;
  const m = totalMins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function dateDiffDays(aDate: string, bDate: string): number {
  const aMs = Date.parse(`${aDate.slice(0, 10)}T00:00:00Z`);
  const bMs = Date.parse(`${bDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return 999;
  return Math.round((aMs - bMs) / (86400 * 1000));
}

/**
 * Cross-check an extracted email event against cached Google Calendar events.
 * Flags missing events and time/date/cancellation mismatches; attaches missing
 * location as a soft note rather than an error.
 */
export function crossCheckEmailEventWithCalendar(
  extracted: ExtractedEmailEvent,
  calendarEvents: CalendarEventRecord[],
  options?: { emailUrl?: string; emailSubject?: string; nowIso?: string },
): CalendarCrossCheckResult {
  const targetDate = extracted.date.slice(0, 10);
  const emailMinutes = parseTimeToMinutes(extracted.start_time);
  const emailTokens = extractEventTokens(
    `${extracted.provider ?? ''} ${extracted.title} ${extracted.location ?? ''}`,
  );
  const nowIso = options?.nowIso ?? new Date().toISOString();

  // Score candidate events within +/- 1 day
  let best: { event: CalendarEventRecord; score: number; sameDate: boolean; timeDelta: number | null; tokenOverlap: number } | null =
    null;

  for (const ev of calendarEvents) {
    if (ev.status === 'cancelled') continue;
    const evDate = ev.start_at.slice(0, 10);
    const dayDelta = Math.abs(dateDiffDays(targetDate, evDate));
    if (dayDelta > 1) continue;

    const evHay = `${ev.summary} ${ev.location} ${ev.description}`.toLowerCase();
    const evTokens = new Set(extractEventTokens(evHay));
    let tokenOverlap = 0;
    for (const tok of emailTokens) {
      if (evTokens.has(tok) || (tok.length >= 4 && evHay.includes(tok))) {
        tokenOverlap++;
      }
    }

    const evMinutes = ev.all_day ? null : parseTimeToMinutes(ev.start_at);
    const timeDelta =
      emailMinutes !== null && evMinutes !== null ? Math.abs(emailMinutes - evMinutes) : null;

    let score = 0;
    if (tokenOverlap > 0) {
      score += Math.min(60, tokenOverlap * 30);
    }
    if (dayDelta === 0) {
      score += 15;
      if (timeDelta !== null && timeDelta <= 15) {
        score += 40;
      } else if (timeDelta !== null && timeDelta <= 60) {
        score += 15;
      }
    }

    // Require either a real token overlap OR (same day + exact time match when email has a time)
    const qualified =
      (tokenOverlap >= 1 && (dayDelta === 0 || tokenOverlap >= 2)) ||
      (dayDelta === 0 && timeDelta !== null && timeDelta <= 15 && !ev.all_day && tokenOverlap >= 1);

    if (qualified && (!best || score > best.score)) {
      best = { event: ev, score, sameDate: dayDelta === 0, timeDelta, tokenOverlap };
    }
  }

  if (!best) {
    return {
      outcome: 'missing_event',
      reason: `no_matching_calendar_event_on_${targetDate}`,
    };
  }

  const matched = best.event;
  const evDate = matched.start_at.slice(0, 10);
  const evMinutes = matched.all_day ? null : parseTimeToMinutes(matched.start_at);

  // 1. Cancellation mismatch
  if (extracted.is_cancellation && matched.status !== 'cancelled') {
    const discrepancy: CalendarEventDiscrepancy = {
      kind: 'cancelled',
      summary: `Email indicates "${extracted.title}" was canceled, but calendar event "${matched.summary}" is still on ${evDate}.`,
      email_url: options?.emailUrl ?? null,
      email_subject: options?.emailSubject ?? null,
      detected_at: nowIso,
    };
    return {
      outcome: 'matched_mismatch',
      event: matched,
      discrepancy,
      reason: 'calendar_cancellation_mismatch',
    };
  }

  // 2. Date mismatch
  if (!best.sameDate) {
    const discrepancy: CalendarEventDiscrepancy = {
      kind: 'date_mismatch',
      summary: `Email says ${targetDate}, but calendar event "${matched.summary}" is on ${evDate}.`,
      email_url: options?.emailUrl ?? null,
      email_subject: options?.emailSubject ?? null,
      detected_at: nowIso,
    };
    return {
      outcome: 'matched_mismatch',
      event: matched,
      discrepancy,
      reason: 'calendar_date_mismatch',
    };
  }

  // 3. Time mismatch (> 15 min delta when both have concrete start times)
  if (emailMinutes !== null && evMinutes !== null && Math.abs(emailMinutes - evMinutes) > 15) {
    const discrepancy: CalendarEventDiscrepancy = {
      kind: 'time_mismatch',
      summary: `Email says ${formatMinutes12h(emailMinutes)}, but calendar "${matched.summary}" is at ${formatMinutes12h(evMinutes)}.`,
      email_url: options?.emailUrl ?? null,
      email_subject: options?.emailSubject ?? null,
      detected_at: nowIso,
    };
    return {
      outcome: 'matched_mismatch',
      event: matched,
      discrepancy,
      reason: 'calendar_time_mismatch',
    };
  }

  // 4. Soft location note when calendar location is blank and email has one
  const cleanEmailLoc = extracted.location?.trim() || null;
  const locationNote =
    cleanEmailLoc && !matched.location.trim()
      ? `Email lists location: ${cleanEmailLoc}`
      : null;

  if (extracted.requires_action) {
    return {
      outcome: 'matched_needs_action',
      event: matched,
      locationNote,
      reason: 'matched_calendar_event_with_action',
    };
  }

  return {
    outcome: 'matched_ok',
    event: matched,
    locationNote,
    reason: 'matched_calendar_event',
  };
}
