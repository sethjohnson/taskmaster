import { useMemo, useState } from 'react';
import {
  computeFlightTimeline,
  formatCountdownMinutes,
} from '../../../src/shared/flightTimeline.ts';
import type { CalendarEventRecord, FlightView, TaskLink } from '../../../src/shared/types.ts';

interface CalendarStripProps {
  events: CalendarEventRecord[];
  flights?: FlightView[];
  todayKey: string;
  syncing: boolean;
  onSync: () => void;
  onOpenEmail: (link: TaskLink) => void;
  onOpenFlight?: (flightNumber: string) => void;
}

function getFlightBoolMap(key: string): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function extractFlightNumberFromEvent(ev: CalendarEventRecord): string | null {
  const summary = ev.summary ?? '';
  const parenMatch = /\(([A-Z]{2})\s?(\d{1,4})\)/.exec(summary);
  if (parenMatch) return `${parenMatch[1]}${parenMatch[2]}`;
  if (/\bflight\b/i.test(summary)) {
    const loose = /\b([A-Z]{2})\s?(\d{1,4})\b/.exec(summary);
    if (loose) return `${loose[1]}${loose[2]}`;
    return 'FLIGHT';
  }
  return null;
}

function formatEventWhen(ev: CalendarEventRecord, todayKey: string): string {
  const datePart = ev.start_at.slice(0, 10);
  let dayLabel: string;
  if (datePart === todayKey) {
    dayLabel = 'Today';
  } else {
    const d = new Date(`${datePart}T12:00:00`);
    dayLabel = Number.isNaN(d.getTime())
      ? datePart
      : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  if (ev.all_day) {
    return `${dayLabel} · All day`;
  }
  const timeMatch = /T(\d{2}):(\d{2})/.exec(ev.start_at);
  if (!timeMatch) return dayLabel;
  const h24 = Number.parseInt(timeMatch[1], 10);
  const m = timeMatch[2];
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${dayLabel} · ${h12}:${m} ${suffix}`;
}

export function CalendarStrip({
  events,
  flights = [],
  todayKey,
  syncing,
  onSync,
  onOpenEmail,
  onOpenFlight,
}: CalendarStripProps) {
  const todayEvents = useMemo(
    () => events.filter((e) => e.start_at.slice(0, 10) === todayKey),
    [events, todayKey],
  );
  const [range, setRange] = useState<'today' | 'week'>(() =>
    todayEvents.length > 0 ? 'today' : 'week',
  );
  const [expanded, setExpanded] = useState(false);

  if (events.length === 0) return null;

  const activeList = range === 'today' && todayEvents.length > 0 ? todayEvents : events;
  const effectiveRange = range === 'today' && todayEvents.length > 0 ? 'today' : 'week';
  const visible = expanded ? activeList : activeList.slice(0, 5);
  const hiddenCount = activeList.length - visible.length;

  return (
    <section className="calendar-strip" data-testid="calendar-strip">
      <div className="section-header calendar-strip-header">
        <h2 className="section-title">
          Upcoming Schedule ({activeList.length})
        </h2>
        <div className="calendar-strip-controls">
          {todayEvents.length > 0 && (
            <button
              type="button"
              className={`cal-range-btn${effectiveRange === 'today' ? ' active' : ''}`}
              onClick={() => {
                setRange('today');
                setExpanded(false);
              }}
            >
              Today ({todayEvents.length})
            </button>
          )}
          <button
            type="button"
            className={`cal-range-btn${effectiveRange === 'week' ? ' active' : ''}`}
            onClick={() => {
              setRange('week');
              setExpanded(false);
            }}
          >
            Next 7d ({events.length})
          </button>
          <button
            type="button"
            className="cal-sync-btn"
            onClick={onSync}
            disabled={syncing}
            title="Sync Google Calendar"
            aria-label="Sync Google Calendar"
          >
            {syncing ? '…' : '↻'}
          </button>
        </div>
      </div>

      <div className="calendar-event-list">
        {visible.map((ev) => {
          const flightNumber = onOpenFlight ? extractFlightNumberFromEvent(ev) : null;
          const matchedFlight = flightNumber
            ? flights.find(
                (f) => f.flight_number.replace(/\s+/g, '').toUpperCase() === flightNumber,
              )
            : undefined;
          const atAirportMap = matchedFlight ? getFlightBoolMap('tm_flights_at_airport') : {};
          const pastSecMap = matchedFlight ? getFlightBoolMap('tm_flights_past_security') : {};
          const matchedPastSec = matchedFlight ? Boolean(pastSecMap[matchedFlight.id]) : false;
          const matchedAtAirport = matchedFlight
            ? Boolean(atAirportMap[matchedFlight.id]) || matchedPastSec
            : false;
          const matchedTimeline = matchedFlight
            ? computeFlightTimeline(matchedFlight, {
                wave: matchedFlight.timeline.wave,
                liveWaits: matchedFlight.timeline.live_waits,
                liveArrival: matchedFlight.timeline.live_arrival,
                atAirport: matchedAtAirport,
                pastSecurity: matchedPastSec,
              })
            : null;
          const nextStep = matchedTimeline?.next_action ?? null;
          const hasMeta =
            Boolean(flightNumber) ||
            ev.attachments.length > 0 ||
            ev.notes.length > 0 ||
            Boolean(ev.discrepancy);
          return (
            <div
              key={ev.id}
              className={`calendar-event-row${ev.discrepancy ? ' has-discrepancy' : ''}`}
              data-cal-event-id={ev.id}
            >
              <div className="calendar-event-main">
                <span className="calendar-event-when">{formatEventWhen(ev, todayKey)}</span>
                {flightNumber && onOpenFlight ? (
                  <button
                    type="button"
                    className="calendar-event-title calendar-event-title-btn"
                    onClick={() => onOpenFlight(flightNumber)}
                  >
                    {ev.summary}
                  </button>
                ) : ev.html_link ? (
                  <a
                    className="calendar-event-title"
                    href={ev.html_link}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {ev.summary}
                  </a>
                ) : (
                  <span className="calendar-event-title">{ev.summary}</span>
                )}
                {ev.location && <span className="calendar-event-loc">{ev.location}</span>}
              </div>

              {nextStep && onOpenFlight && flightNumber && (
                <button
                  type="button"
                  className="cal-flight-next"
                  onClick={() => onOpenFlight(flightNumber)}
                >
                  <span className="cal-flight-next-tag">
                    {matchedPastSec
                      ? '✓ Past Security · Next'
                      : matchedAtAirport && matchedFlight
                        ? `✓ At ${matchedFlight.origin_iata} · Next`
                        : 'Next'}
                  </span>
                  <span className="cal-flight-next-main">
                    <strong>{nextStep.label}</strong> {nextStep.time}
                    {nextStep.minutes_until !== null
                      ? ` (${formatCountdownMinutes(nextStep.minutes_until)})`
                      : ''}
                  </span>
                  <span className="cal-flight-next-detail">{nextStep.detail}</span>
                </button>
              )}

              {hasMeta && (
                <div className="calendar-event-meta">
                  {flightNumber && onOpenFlight && (
                    <button
                      type="button"
                      className="cal-flight-chip"
                      onClick={() => onOpenFlight(flightNumber)}
                    >
                      ✈ Flight Timeline
                    </button>
                  )}
                  {ev.discrepancy && (
                    <span className="cal-discrepancy-badge" title={ev.discrepancy.summary}>
                      ! {ev.discrepancy.summary}
                    </span>
                  )}
                  {ev.attachments.map((att, idx) =>
                    att.kind === 'gmail' ? (
                      <button
                        key={`${att.url}-${idx}`}
                        type="button"
                        className="cal-email-chip"
                        onClick={() => onOpenEmail(att)}
                      >
                        ✉ {att.label || 'Email'}
                      </button>
                    ) : (
                      <a
                        key={`${att.url}-${idx}`}
                        className="cal-email-chip"
                        href={att.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {att.label || 'Link'}
                      </a>
                    ),
                  )}
                  {ev.notes.map((note, idx) => (
                    <span key={idx} className="cal-note-chip">
                      {note}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          className="cal-more-btn"
          onClick={() => setExpanded(true)}
        >
          Show {hiddenCount} more upcoming event{hiddenCount === 1 ? '' : 's'}
        </button>
      )}
    </section>
  );
}
