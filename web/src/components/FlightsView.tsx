import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computeFlightTimeline,
  DEPARTURE_ORIGIN_INFO,
  getCarrierDisplayName,
  TRANSPORT_MODE_INFO,
} from '../../../src/shared/flightTimeline.ts';
import type {
  AirportCheckpointWait,
  CreateFlightInput,
  FlightDepartureOrigin,
  FlightFastTrackProfile,
  FlightPace,
  FlightRouteType,
  FlightTransportMode,
  FlightView,
  UpdateFlightInput,
} from '../../../src/shared/types.ts';

interface FlightsViewProps {
  bearerToken: string;
}

interface FlightFormState {
  flight_number: string;
  carrier_name: string;
  origin_iata: string;
  origin_city: string;
  dest_iata: string;
  dest_city: string;
  route_type: FlightRouteType;
  departure_at: string;
  arrival_at: string;
  terminal: string;
  gate: string;
  bag_drop_area: string;
  boarding_zone: string;
  seat: string;
  cabin: string;
  confirmation_code: string;
  e_ticket: string;
  has_checked_bag: boolean;
  precheck: boolean;
  global_entry: boolean;
  clear: boolean;
  priority: boolean;
  pace: FlightPace;
  lounge_minutes: number;
  transit_minutes: number;
  departure_from: FlightDepartureOrigin;
  departure_from_label: string;
  transport_mode: FlightTransportMode;
  notes: string;
}

function defaultDepartureLocal(): string {
  const d = new Date(Date.now() + 24 * 3600_000);
  d.setHours(10, 10, 0, 0);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}T10:10`;
}

function emptyForm(): FlightFormState {
  return {
    flight_number: '',
    carrier_name: '',
    origin_iata: 'SEA',
    origin_city: 'Seattle',
    dest_iata: '',
    dest_city: '',
    route_type: 'domestic',
    departure_at: defaultDepartureLocal(),
    arrival_at: '',
    terminal: '',
    gate: '',
    bag_drop_area: '',
    boarding_zone: '',
    seat: '',
    cabin: '',
    confirmation_code: '',
    e_ticket: '',
    has_checked_bag: false,
    precheck: false,
    global_entry: false,
    clear: false,
    priority: false,
    pace: 'balanced',
    lounge_minutes: 0,
    transit_minutes: 30,
    departure_from: 'home',
    departure_from_label: '',
    transport_mode: 'rideshare',
    notes: '',
  };
}

function flightToForm(f: FlightView): FlightFormState {
  return {
    flight_number: f.flight_number,
    carrier_name: f.carrier_name,
    origin_iata: f.origin_iata,
    origin_city: f.origin_city,
    dest_iata: f.dest_iata,
    dest_city: f.dest_city,
    route_type: f.route_type,
    departure_at: f.departure_at.slice(0, 16),
    arrival_at: f.arrival_at ? f.arrival_at.slice(0, 16) : '',
    terminal: f.terminal ?? '',
    gate: f.gate ?? '',
    bag_drop_area: f.bag_drop_area ?? '',
    boarding_zone: f.boarding_zone ?? '',
    seat: f.seat ?? '',
    cabin: f.cabin ?? '',
    confirmation_code: f.confirmation_code ?? '',
    e_ticket: f.e_ticket ?? '',
    has_checked_bag: f.has_checked_bag,
    precheck: Boolean(f.fast_track.precheck),
    global_entry: Boolean(f.fast_track.global_entry),
    clear: Boolean(f.fast_track.clear),
    priority: Boolean(f.fast_track.priority),
    pace: f.pace,
    lounge_minutes: f.lounge_minutes,
    transit_minutes: f.transit_minutes,
    departure_from: f.departure_from,
    departure_from_label: f.departure_from_label ?? '',
    transport_mode: f.transport_mode,
    notes: f.notes,
  };
}

function formatDateHeading(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export function FlightsView({ bearerToken }: FlightsViewProps) {
  const [flights, setFlights] = useState<FlightView[]>([]);
  const [seaWaits, setSeaWaits] = useState<AirportCheckpointWait[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FlightFormState>(() => emptyForm());
  const [lookupStatus, setLookupStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [expandedFastTrack, setExpandedFastTrack] = useState<Record<string, boolean>>({});
  const [otherDrafts, setOtherDrafts] = useState<Record<string, string>>({});
  const [geoStatus, setGeoStatus] = useState<Record<string, string>>({});
  const dialogRef = useRef<HTMLDialogElement>(null);

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    return headers;
  }, [bearerToken]);

  const loadFlights = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch('/api/flights', { headers });
      if (!res.ok) throw new Error(`Failed to load flights (HTTP ${res.status})`);
      const data = (await res.json()) as {
        flights: FlightView[];
        sea_waits: AirportCheckpointWait[];
      };
      setFlights(data.flights ?? []);
      setSeaWaits(data.sea_waits ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [bearerToken]);

  useEffect(() => {
    void loadFlights();
  }, [loadFlights]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (modalOpen && !dlg.open) dlg.showModal();
    else if (!modalOpen && dlg.open) dlg.close();
  }, [modalOpen]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = '';
      setModalOpen(false);
    };
    dlg.addEventListener('close', onClose);
    return () => dlg.removeEventListener('close', onClose);
  }, []);

  function openNewModal() {
    setEditingId(null);
    setForm(emptyForm());
    setLookupStatus(null);
    setModalOpen(true);
  }

  function openEditModal(flight: FlightView) {
    setEditingId(flight.id);
    setForm(flightToForm(flight));
    setLookupStatus(null);
    setModalOpen(true);
  }

  async function handleLookup() {
    const num = form.flight_number.trim();
    if (!num) return;
    setLookupStatus('Looking up schedule…');
    try {
      const qs = new URLSearchParams({
        number: num,
        date: form.departure_at.slice(0, 10),
      });
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch(`/api/flights/lookup?${qs.toString()}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        carrier_name?: string;
        lookup_available?: boolean;
        provider?: string;
        origin_iata?: string;
        origin_city?: string;
        dest_iata?: string;
        dest_city?: string;
        departure_at?: string;
        arrival_at?: string;
        terminal?: string;
        gate?: string;
      };
      setForm((prev) => ({
        ...prev,
        carrier_name: data.carrier_name || prev.carrier_name,
        origin_iata: data.origin_iata || prev.origin_iata,
        origin_city: data.origin_city || prev.origin_city,
        dest_iata: data.dest_iata || prev.dest_iata,
        dest_city: data.dest_city || prev.dest_city,
        departure_at: data.departure_at ? data.departure_at.slice(0, 16) : prev.departure_at,
        arrival_at: data.arrival_at ? data.arrival_at.slice(0, 16) : prev.arrival_at,
        terminal: data.terminal || prev.terminal,
        gate: data.gate || prev.gate,
      }));
      if (data.lookup_available) {
        setLookupStatus(`Auto-filled via ${data.provider}.`);
      } else {
        setLookupStatus(
          `Matched carrier (${data.carrier_name || 'custom'}). Set TASKMASTER_AERODATABOX_KEY or TASKMASTER_AIRLABS_KEY for live schedule auto-fill.`,
        );
      }
    } catch (err) {
      setLookupStatus(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload: CreateFlightInput = {
      flight_number: form.flight_number.trim(),
      carrier_name: form.carrier_name.trim(),
      origin_iata: form.origin_iata.trim().toUpperCase(),
      origin_city: form.origin_city.trim(),
      dest_iata: form.dest_iata.trim().toUpperCase(),
      dest_city: form.dest_city.trim(),
      route_type: form.route_type,
      departure_at: form.departure_at.trim(),
      arrival_at: form.arrival_at.trim() || null,
      terminal: form.terminal.trim() || null,
      gate: form.gate.trim() || null,
      bag_drop_area: form.bag_drop_area.trim() || null,
      boarding_zone: form.boarding_zone.trim() || null,
      seat: form.seat.trim() || null,
      cabin: form.cabin.trim() || null,
      confirmation_code: form.confirmation_code.trim() || null,
      e_ticket: form.e_ticket.trim() || null,
      has_checked_bag: form.has_checked_bag,
      fast_track: {
        precheck: form.precheck,
        global_entry: form.global_entry,
        clear: form.clear,
        priority: form.priority,
      },
      pace: form.pace,
      lounge_minutes: Number(form.lounge_minutes) || 0,
      transit_minutes: Number(form.transit_minutes) || 0,
      departure_from: form.departure_from,
      departure_from_label: form.departure_from_label.trim() || null,
      transport_mode: form.transport_mode,
      notes: form.notes,
    };

    try {
      const url = editingId ? `/api/flights/${encodeURIComponent(editingId)}` : '/api/flights';
      const method = editingId ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const { flight } = (await res.json()) as { flight: FlightView };
      setFlights((prev) =>
        editingId
          ? prev.map((f) => (f.id === editingId ? flight : f))
          : [...prev, flight].sort((a, b) => a.departure_at.localeCompare(b.departure_at)),
      );
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function patchFlight(flight: FlightView, patch: UpdateFlightInput) {
    // Optimistically recompute timeline immediately on the client
    const optimistic: FlightView = {
      ...flight,
      ...patch,
      fast_track: patch.fast_track ? { ...flight.fast_track, ...patch.fast_track } : flight.fast_track,
    };
    optimistic.timeline = computeFlightTimeline(optimistic, {
      wave: flight.timeline.wave,
      liveWaits: flight.timeline.live_waits,
    });
    setFlights((prev) => prev.map((f) => (f.id === flight.id ? optimistic : f)));

    try {
      const res = await fetch(`/api/flights/${encodeURIComponent(flight.id)}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { flight: saved } = (await res.json()) as { flight: FlightView };
      setFlights((prev) => prev.map((f) => (f.id === saved.id ? saved : f)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadFlights();
    }
  }

  async function deleteFlight(id: string) {
    try {
      const res = await fetch(`/api/flights/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setFlights((prev) => prev.filter((f) => f.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function estimateTravelForFlight(
    flight: FlightView,
    params: { mode?: FlightTransportMode; lat?: number; lon?: number; address?: string },
  ) {
    const mode = params.mode ?? flight.transport_mode;
    const qs = new URLSearchParams({ airport: flight.origin_iata, mode });
    if (params.lat !== undefined && params.lon !== undefined) {
      qs.set('lat', String(params.lat));
      qs.set('lon', String(params.lon));
    } else if (params.address?.trim()) {
      qs.set('address', params.address.trim());
    } else {
      return;
    }
    setGeoStatus((prev) => ({ ...prev, [flight.id]: 'Estimating travel time…' }));
    try {
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch(`/api/flights/travel-time?${qs.toString()}`, { headers });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        travel_minutes: number;
        distance_miles: number;
        resolved_label?: string;
      };
      await patchFlight(flight, {
        transit_minutes: data.travel_minutes,
        ...(params.address?.trim()
          ? { departure_from: 'other', departure_from_label: params.address.trim() }
          : {}),
      });
      setGeoStatus((prev) => ({
        ...prev,
        [flight.id]: `Updated: ${data.travel_minutes}m (${data.distance_miles} mi to ${flight.origin_iata})`,
      }));
    } catch (err) {
      setGeoStatus((prev) => ({
        ...prev,
        [flight.id]: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  function handleSelectDepartureOrigin(flight: FlightView, origin: FlightDepartureOrigin) {
    if (origin === 'current') {
      void patchFlight(flight, { departure_from: 'current' });
      if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        setGeoStatus((prev) => ({ ...prev, [flight.id]: 'Getting current GPS location…' }));
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            void estimateTravelForFlight(flight, {
              lat: pos.coords.latitude,
              lon: pos.coords.longitude,
            });
          },
          () => {
            setGeoStatus((prev) => ({
              ...prev,
              [flight.id]: 'Location permission unavailable — adjust minutes in Edit.',
            }));
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 120_000 },
        );
      }
      return;
    }
    if (origin === 'other') {
      setOtherDrafts((prev) => ({
        ...prev,
        [flight.id]: prev[flight.id] ?? flight.departure_from_label ?? '',
      }));
    }
    setGeoStatus((prev) => {
      const next = { ...prev };
      delete next[flight.id];
      return next;
    });
    void patchFlight(flight, { departure_from: origin });
  }

  const openSeaCheckpoints = seaWaits.filter((w) => w.is_open && w.wait_minutes !== null);

  return (
    <div className="flights-view">
      <div className="flights-toolbar">
        <div className="flights-toolbar-left">
          <button type="button" className="btn btn-primary btn-sm" onClick={openNewModal}>
            + Add Flight
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void loadFlights()}>
            Refresh Waits
          </button>
        </div>
        {openSeaCheckpoints.length > 0 && (
          <div className="sea-waits-strip" aria-label="Live SEA-TAC checkpoint wait times">
            <span className="sea-waits-label">SEA Live TSA:</span>
            {openSeaCheckpoints.map((cp) => (
              <span key={cp.checkpoint} className="sea-wait-pill">
                CP {cp.checkpoint} <strong>{cp.wait_minutes}m</strong>
                {cp.precheck ? ' · Pre' : ''}
                {cp.clear ? ' · CLR' : ''}
              </span>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="banner danger" style={{ marginBlockEnd: '0.75rem' }}>
          <span>{error}</span>
        </div>
      )}

      {loading && flights.length === 0 ? (
        <div className="empty-state">Loading flights and live airport checkpoint waits…</div>
      ) : flights.length === 0 ? (
        <div className="empty-state flights-empty">
          <p>No flights tracked yet. Add a flight to calculate your airport arrival timeline.</p>
          <button type="button" className="btn btn-primary" onClick={openNewModal}>
            + Add Your First Flight
          </button>
        </div>
      ) : (
        <div className="flight-cards-grid">
          {flights.map((flight) => {
            const tl = flight.timeline;
            const carrierDisplay = getCarrierDisplayName(flight.carrier_code, flight.carrier_name);
            const activeFastTrackCount = Object.values(flight.fast_track).filter(Boolean).length;
            const showFt = Boolean(expandedFastTrack[flight.id]);

            return (
              <article key={flight.id} className="flight-card" data-flight-id={flight.id}>
                <header className="flight-card-head">
                  <div className="flight-head-top">
                    <div>
                      <div className="flight-num-line">
                        <span className="flight-num">{flight.flight_number}</span>
                        <span className="flight-carrier">{carrierDisplay}</span>
                        <span className="flight-route-badge">{flight.route_type}</span>
                      </div>
                      <div className="flight-date-line">
                        {formatDateHeading(flight.departure_at)} · Departs {tl.milestones.find((m) => m.key === 'departure')?.time}
                      </div>
                    </div>
                    <span className={`congestion-badge level-${tl.wave.congestion_level}`}>
                      {tl.wave.congestion_level.toUpperCase()} ({tl.wave.congestion_score})
                    </span>
                  </div>

                  <div className="flight-route-hero">
                    <div className="flight-airport">
                      <span className="flight-city">{flight.origin_city || flight.origin_iata}</span>
                      <span className="flight-iata">{flight.origin_iata}</span>
                    </div>
                    <span className="flight-plane" aria-hidden="true">
                      ✈
                    </span>
                    <div className="flight-airport flight-airport-dest">
                      <span className="flight-city">{flight.dest_city || flight.dest_iata}</span>
                      <span className="flight-iata">{flight.dest_iata}</span>
                    </div>
                  </div>

                  <div className="flight-wave-note">
                    {tl.wave.reason}
                    {tl.breakdown.live_tsa_used && tl.breakdown.recommended_checkpoint
                      ? ` · Using live ${tl.breakdown.recommended_checkpoint}`
                      : ''}
                  </div>
                </header>

                <div className="flight-toggles">
                  <button
                    type="button"
                    className={`chip${flight.has_checked_bag ? ' active' : ''}`}
                    onClick={() => void patchFlight(flight, { has_checked_bag: !flight.has_checked_bag })}
                  >
                    {flight.has_checked_bag ? 'Checked Bag' : 'Carry-on Only'}
                  </button>

                  <div className="segmented flight-pace-seg" role="group" aria-label="Arrival pace">
                    {(['tight', 'balanced', 'relaxed'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={`seg-btn${flight.pace === p ? ' active' : ''}`}
                        onClick={() => void patchFlight(flight, { pace: p })}
                      >
                        {p === 'tight' ? 'Tight' : p === 'balanced' ? 'Balanced' : 'Relaxed'}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    className={`chip${flight.lounge_minutes > 0 ? ' active' : ''}`}
                    onClick={() =>
                      void patchFlight(flight, {
                        lounge_minutes:
                          flight.lounge_minutes === 0 ? 30 : flight.lounge_minutes === 30 ? 60 : 0,
                      })
                    }
                  >
                    {flight.lounge_minutes > 0 ? `Lounge +${flight.lounge_minutes}m` : 'No Lounge'}
                  </button>

                  <button
                    type="button"
                    className={`chip${activeFastTrackCount > 0 ? ' active' : ''}`}
                    onClick={() =>
                      setExpandedFastTrack((prev) => ({ ...prev, [flight.id]: !prev[flight.id] }))
                    }
                  >
                    Fast-Track{activeFastTrackCount > 0 ? ` (${activeFastTrackCount})` : ''}
                  </button>
                </div>

                {showFt && (
                  <div className="flight-fasttrack-bar">
                    {(
                      [
                        ['precheck', 'TSA PreCheck'],
                        ['global_entry', 'Global Entry'],
                        ['clear', 'CLEAR'],
                        ['priority', 'Priority / Business'],
                      ] as const
                    ).map(([key, label]) => {
                      const active = Boolean(flight.fast_track[key]);
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`chip${active ? ' active' : ''}`}
                          onClick={() => {
                            const nextFt: FlightFastTrackProfile = {
                              ...flight.fast_track,
                              [key]: !active,
                            };
                            void patchFlight(flight, { fast_track: nextFt });
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flight-departure-controls">
                  <div className="flight-control-row">
                    <span className="flight-control-label">From</span>
                    <div className="segmented flight-seg-compact" role="group" aria-label="Departure location">
                      {(['current', 'home', 'work', 'other'] as const).map((orig) => (
                        <button
                          key={orig}
                          type="button"
                          className={`seg-btn${flight.departure_from === orig ? ' active' : ''}`}
                          onClick={() => handleSelectDepartureOrigin(flight, orig)}
                        >
                          {DEPARTURE_ORIGIN_INFO[orig].shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flight-control-row">
                    <span className="flight-control-label">Via</span>
                    <div className="segmented flight-seg-compact" role="group" aria-label="Transport mode">
                      {(['transit', 'dropoff', 'rideshare', 'park_and_ride'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`seg-btn${flight.transport_mode === mode ? ' active' : ''}`}
                          title={`${TRANSPORT_MODE_INFO[mode].label} (+${TRANSPORT_MODE_INFO[mode].overheadMin}m ${TRANSPORT_MODE_INFO[mode].overheadNote})`}
                          onClick={() => void patchFlight(flight, { transport_mode: mode })}
                        >
                          {TRANSPORT_MODE_INFO[mode].shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  {flight.departure_from === 'other' && (
                    <div className="flight-other-row">
                      <input
                        className="search-input flight-other-input"
                        placeholder="City or address (e.g. Bellevue, WA)"
                        value={otherDrafts[flight.id] ?? flight.departure_from_label ?? ''}
                        onChange={(e) =>
                          setOtherDrafts((prev) => ({ ...prev, [flight.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void estimateTravelForFlight(flight, {
                              address: otherDrafts[flight.id] ?? flight.departure_from_label ?? '',
                            });
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void estimateTravelForFlight(flight, {
                            address: otherDrafts[flight.id] ?? flight.departure_from_label ?? '',
                          })
                        }
                      >
                        Est. Time
                      </button>
                    </div>
                  )}

                  {geoStatus[flight.id] && (
                    <div className="flight-geo-status">{geoStatus[flight.id]}</div>
                  )}
                </div>

                <ol className="flight-timeline">
                  {tl.milestones.map((m) => (
                    <li
                      key={m.key}
                      className={`flight-step${m.highlight ? ` highlight-${m.highlight}` : ''}${m.is_next ? ' is-next' : ''}`}
                    >
                      <span className="flight-step-dot" aria-hidden="true" />
                      <span className="flight-step-label">
                        {m.label}
                        {m.highlight === 'danger' && <span className="flight-cutoff-dot" aria-hidden="true" />}
                      </span>
                      <span className="flight-step-time">{m.time}</span>
                      <span className="flight-step-detail">{m.detail}</span>
                    </li>
                  ))}
                </ol>

                <div className="flight-cutoff-legend">
                  <span className="flight-cutoff-dot" aria-hidden="true" />
                  After gate close, boarding is no longer allowed.
                </div>

                <footer className="flight-card-foot">
                  <div className="flight-math-summary">
                    <span>
                      Arrive <strong>T-{tl.lead_time_minutes}m</strong>:
                      {tl.breakdown.bag_drop_min > 0 ? ` Bag ${tl.breakdown.bag_drop_min}m +` : ''} Security{' '}
                      {tl.breakdown.security_min}m
                      {tl.breakdown.passport_min > 0 ? ` + Passport ${tl.breakdown.passport_min}m` : ''} + Walk{' '}
                      {tl.breakdown.walk_min}m + Buffer {tl.breakdown.buffer_min}m
                      {tl.breakdown.lounge_min > 0 ? ` + Lounge ${tl.breakdown.lounge_min}m` : ''}
                    </span>
                    {(flight.confirmation_code || flight.e_ticket) && (
                      <span className="flight-codes">
                        {flight.confirmation_code ? `PNR: ${flight.confirmation_code}` : ''}
                        {flight.confirmation_code && flight.e_ticket ? ' · ' : ''}
                        {flight.e_ticket ? `Ticket: ${flight.e_ticket}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flight-card-actions">
                    <button type="button" className="btn btn-sm" onClick={() => openEditModal(flight)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => void deleteFlight(flight.id)}
                    >
                      Delete
                    </button>
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <dialog ref={dialogRef} closedby="any" aria-labelledby="flight-modal-title">
        <form className="dialog-inner" onSubmit={handleSubmit}>
          <div className="dialog-header">
            <h1 id="flight-modal-title" className="dialog-title">
              {editingId ? 'Edit Flight' : 'Add Flight'}
            </h1>
            <button type="button" className="btn btn-sm" onClick={() => setModalOpen(false)}>
              Close
            </button>
          </div>

          <div className="field">
            <label htmlFor="fl-num">Flight Number</label>
            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <input
                id="fl-num"
                required
                placeholder="AS342 or AF0368"
                value={form.flight_number}
                onChange={(e) => setForm((p) => ({ ...p, flight_number: e.target.value }))}
              />
              <button type="button" className="btn btn-sm" onClick={() => void handleLookup()}>
                Lookup
              </button>
            </div>
            {lookupStatus && (
              <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{lookupStatus}</span>
            )}
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="fl-origin">Origin IATA</label>
              <input
                id="fl-origin"
                required
                maxLength={4}
                placeholder="SEA"
                value={form.origin_iata}
                onChange={(e) => setForm((p) => ({ ...p, origin_iata: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-origin-city">Origin City</label>
              <input
                id="fl-origin-city"
                placeholder="Seattle"
                value={form.origin_city}
                onChange={(e) => setForm((p) => ({ ...p, origin_city: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-dest">Dest IATA</label>
              <input
                id="fl-dest"
                required
                maxLength={4}
                placeholder="CDG"
                value={form.dest_iata}
                onChange={(e) => setForm((p) => ({ ...p, dest_iata: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-dest-city">Dest City</label>
              <input
                id="fl-dest-city"
                placeholder="Paris"
                value={form.dest_city}
                onChange={(e) => setForm((p) => ({ ...p, dest_city: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-dep">Departure (local)</label>
              <input
                id="fl-dep"
                type="datetime-local"
                required
                value={form.departure_at}
                onChange={(e) => setForm((p) => ({ ...p, departure_at: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-arr">Arrival (optional)</label>
              <input
                id="fl-arr"
                type="datetime-local"
                value={form.arrival_at}
                onChange={(e) => setForm((p) => ({ ...p, arrival_at: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-route">Route Type</label>
              <select
                id="fl-route"
                value={form.route_type}
                onChange={(e) => setForm((p) => ({ ...p, route_type: e.target.value as FlightRouteType }))}
              >
                <option value="domestic">Domestic</option>
                <option value="international">International</option>
                <option value="transborder">Transborder (US/CA)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="fl-from">Leaving From</label>
              <select
                id="fl-from"
                value={form.departure_from}
                onChange={(e) =>
                  setForm((p) => ({ ...p, departure_from: e.target.value as FlightDepartureOrigin }))
                }
              >
                <option value="current">Current location (GPS)</option>
                <option value="home">Home</option>
                <option value="work">Work</option>
                <option value="other">Other location</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="fl-mode">Getting to Airport</label>
              <select
                id="fl-mode"
                value={form.transport_mode}
                onChange={(e) =>
                  setForm((p) => ({ ...p, transport_mode: e.target.value as FlightTransportMode }))
                }
              >
                <option value="transit">Transit (+12m wait &amp; walk)</option>
                <option value="dropoff">Friend / Family Drop-off (+3m)</option>
                <option value="rideshare">Uber / Lyft (+10m pickup &amp; curb)</option>
                <option value="park_and_ride">Drive to Park &amp; Ride (+22m shuttle)</option>
              </select>
            </div>
            {form.departure_from === 'other' && (
              <div className="field">
                <label htmlFor="fl-from-label">Other Location Label / Address</label>
                <input
                  id="fl-from-label"
                  placeholder="Bellevue, WA"
                  value={form.departure_from_label}
                  onChange={(e) => setForm((p) => ({ ...p, departure_from_label: e.target.value }))}
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="fl-transit">Base Drive / Ride Time (min)</label>
              <input
                id="fl-transit"
                type="number"
                min={0}
                max={240}
                value={form.transit_minutes}
                onChange={(e) => setForm((p) => ({ ...p, transit_minutes: Number(e.target.value) || 0 }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-term">Terminal</label>
              <input
                id="fl-term"
                placeholder="Main / 2E"
                value={form.terminal}
                onChange={(e) => setForm((p) => ({ ...p, terminal: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-gate">Gate</label>
              <input
                id="fl-gate"
                placeholder="N12 / M41"
                value={form.gate}
                onChange={(e) => setForm((p) => ({ ...p, gate: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-bag-area">Bag Drop Area</label>
              <input
                id="fl-bag-area"
                placeholder="Area E06"
                value={form.bag_drop_area}
                onChange={(e) => setForm((p) => ({ ...p, bag_drop_area: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-zone">Boarding Zone</label>
              <input
                id="fl-zone"
                placeholder="Zone 1 / Group B"
                value={form.boarding_zone}
                onChange={(e) => setForm((p) => ({ ...p, boarding_zone: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-seat">Seat</label>
              <input
                id="fl-seat"
                placeholder="09J"
                value={form.seat}
                onChange={(e) => setForm((p) => ({ ...p, seat: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-cabin">Cabin</label>
              <input
                id="fl-cabin"
                placeholder="Economy / Business"
                value={form.cabin}
                onChange={(e) => setForm((p) => ({ ...p, cabin: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-pnr">Confirmation (PNR)</label>
              <input
                id="fl-pnr"
                placeholder="42U4SF"
                value={form.confirmation_code}
                onChange={(e) => setForm((p) => ({ ...p, confirmation_code: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="field">
              <label htmlFor="fl-pace">Arrival Pace</label>
              <select
                id="fl-pace"
                value={form.pace}
                onChange={(e) => setForm((p) => ({ ...p, pace: e.target.value as FlightPace }))}
              >
                <option value="tight">Tight (+5m)</option>
                <option value="balanced">Balanced (+15m)</option>
                <option value="relaxed">Relaxed (+30m)</option>
              </select>
            </div>
          </div>

          <div className="flight-form-checks">
            <label>
              <input
                type="checkbox"
                checked={form.has_checked_bag}
                onChange={(e) => setForm((p) => ({ ...p, has_checked_bag: e.target.checked }))}
              />
              Checking a bag
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.precheck}
                onChange={(e) => setForm((p) => ({ ...p, precheck: e.target.checked }))}
              />
              TSA PreCheck
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.global_entry}
                onChange={(e) => setForm((p) => ({ ...p, global_entry: e.target.checked }))}
              />
              Global Entry
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.clear}
                onChange={(e) => setForm((p) => ({ ...p, clear: e.target.checked }))}
              />
              CLEAR
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.priority}
                onChange={(e) => setForm((p) => ({ ...p, priority: e.target.checked }))}
              />
              Priority / Business
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button type="button" className="btn" onClick={() => setModalOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Save Flight' : 'Add Flight'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
