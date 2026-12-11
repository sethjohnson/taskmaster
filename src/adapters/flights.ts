import type { TaskStore } from '../db/store.ts';
import { loadTaskmasterConfig } from '../server/config.ts';
import {
  computeFlightTimeline,
  computeHeuristicWave,
  getArrivalTerminalHint,
  getCarrierDisplayName,
  parseFlightTimestamp,
  scoreCongestionFromWave,
  toIsoInOffset,
  TRANSPORT_MODE_INFO,
} from '../shared/flightTimeline.ts';
import type {
  AirportCheckpointWait,
  FlightLiveArrival,
  FlightRecord,
  FlightTransportMode,
  FlightView,
  FlightWaveSummary,
} from '../shared/types.ts';

export interface FlightDataDeps {
  fetchFn?: typeof fetch;
  aerodataboxKey?: string;
  airlabsKey?: string;
}

interface SeaCheckpointRaw {
  CheckpointID?: number;
  Name?: string;
  IsOpen?: boolean;
  WaitTimeMinutes?: number | null;
  IsDataAvailable?: boolean;
  LastUpdated?: string;
  Options?: Array<{ Name?: string; Availability?: string }>;
}

const SEA_CACHE_TTL_MS = 120_000;
let seaCache: { fetchedAtMs: number; waits: AirportCheckpointWait[] } | null = null;

function parseDotNetDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = /\/Date\((\d+)\)\//.exec(raw);
  if (!m) return raw;
  const ms = Number(m[1]);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseSeaCheckpointPayload(rawList: SeaCheckpointRaw[]): AirportCheckpointWait[] {
  return rawList.map((item) => {
    const opts = new Map<string, boolean>();
    for (const o of item.Options ?? []) {
      if (o.Name) {
        opts.set(o.Name.trim().toLowerCase(), String(o.Availability ?? '').toLowerCase() === 'available');
      }
    }
    return {
      checkpoint: String(item.Name ?? item.CheckpointID ?? '?'),
      is_open: Boolean(item.IsOpen),
      wait_minutes:
        item.IsDataAvailable !== false && typeof item.WaitTimeMinutes === 'number'
          ? item.WaitTimeMinutes
          : null,
      general: opts.get('general') ?? false,
      precheck: opts.get('pre') ?? false,
      clear: opts.get('clear') ?? false,
      spot_saver: opts.get('spot saver') ?? false,
      premium: opts.get('premium') ?? false,
      updated_at: parseDotNetDate(item.LastUpdated),
    };
  });
}

export async function fetchLiveAirportWaits(
  airportIata: string,
  deps?: FlightDataDeps,
): Promise<AirportCheckpointWait[]> {
  const iata = airportIata.trim().toUpperCase();
  if (iata !== 'SEA') return [];

  const now = Date.now();
  if (!deps?.fetchFn && seaCache && now - seaCache.fetchedAtMs < SEA_CACHE_TTL_MS) {
    return seaCache.waits;
  }

  const fetchFn = deps?.fetchFn ?? globalThis.fetch;
  try {
    const res = await fetchFn('https://www.portseattle.org/api/cwt/wait-times', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return seaCache?.waits ?? [];
    const json = (await res.json()) as unknown;
    if (!Array.isArray(json)) return seaCache?.waits ?? [];
    const waits = parseSeaCheckpointPayload(json as SeaCheckpointRaw[]);
    if (!deps?.fetchFn) {
      seaCache = { fetchedAtMs: now, waits };
    }
    return waits;
  } catch {
    return seaCache?.waits ?? [];
  }
}

function estimateSeatsForAircraft(model: string | undefined): { seats: number; isWidebody: boolean } {
  const m = (model ?? '').toUpperCase();
  if (
    /777|787|747|767|A350|A330|A340|A380|B77|B78|B74|B76|A35|A33|A38/.test(m)
  ) {
    return { seats: 300, isWidebody: true };
  }
  if (/CRJ|ERJ|E175|E170|E190|DH8|Q400|AT7|ATR|SF3/.test(m)) {
    return { seats: 76, isWidebody: false };
  }
  return { seats: 175, isWidebody: false };
}

function getFlightApiKeys(deps?: FlightDataDeps): { aerodataboxKey?: string; airlabsKey?: string } {
  const cfg = loadTaskmasterConfig() as {
    flights?: { aerodataboxKey?: string; airlabsKey?: string };
  };
  return {
    aerodataboxKey:
      deps?.aerodataboxKey ??
      process.env.TASKMASTER_AERODATABOX_KEY?.trim() ??
      cfg.flights?.aerodataboxKey?.trim() ??
      undefined,
    airlabsKey:
      deps?.airlabsKey ??
      process.env.TASKMASTER_AIRLABS_KEY?.trim() ??
      cfg.flights?.airlabsKey?.trim() ??
      undefined,
  };
}

export async function fetchDepartureWave(
  store: TaskStore,
  originIata: string,
  departureAt: string,
  deps?: FlightDataDeps,
): Promise<FlightWaveSummary> {
  const iata = originIata.trim().toUpperCase();
  const { ms, offsetMinutes } = parseFlightTimestamp(departureAt);
  const windowStart = toIsoInOffset(ms - 60 * 60_000, offsetMinutes);
  const windowEnd = toIsoInOffset(ms + 90 * 60_000, offsetMinutes);
  const dateKey = windowStart.slice(0, 10);
  const hourKey = windowStart.slice(11, 13) || '00';
  const cacheKey = `${iata}:${dateKey}:${hourKey}`;

  const cached = store.getFlightWaveCache(cacheKey);
  if (cached) return cached;

  const { aerodataboxKey, airlabsKey } = getFlightApiKeys(deps);
  const fetchFn = deps?.fetchFn ?? globalThis.fetch;
  const hoursOut = (ms - Date.now()) / 3_600_000;
  const ttlSeconds = hoursOut <= 24 ? 2 * 3600 : 6 * 3600;

  if (aerodataboxKey) {
    try {
      const fromParam = windowStart.slice(0, 16);
      const toParam = windowEnd.slice(0, 16);
      const url = `https://aerodatabox.p.rapidapi.com/flights/airports/iata/${encodeURIComponent(iata)}/${encodeURIComponent(fromParam)}/${encodeURIComponent(toParam)}?direction=Departure&withLeg=false&withCancelled=false&withCodeshared=false&withCargo=false&withPrivate=false`;
      const res = await fetchFn(url, {
        headers: {
          'x-rapidapi-key': aerodataboxKey,
          'x-rapidapi-host': 'aerodatabox.p.rapidapi.com',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          departures?: Array<{
            aircraft?: { model?: string };
            arrival?: { airport?: { countryCode?: string } };
          }>;
        };
        const depsList = Array.isArray(data.departures) ? data.departures : [];
        let seats = 0;
        let widebodies = 0;
        let intl = 0;
        for (const dep of depsList) {
          const est = estimateSeatsForAircraft(dep.aircraft?.model);
          seats += est.seats;
          if (est.isWidebody) widebodies += 1;
          const destCountry = dep.arrival?.airport?.countryCode;
          if (destCountry && destCountry !== 'US') {
            intl += 1;
          }
        }
        const summary = scoreCongestionFromWave({
          airport_iata: iata,
          window_start: windowStart,
          window_end: windowEnd,
          provider: 'aerodatabox',
          departing_flights: depsList.length,
          estimated_seats: seats,
          widebody_flights: widebodies,
          international_flights: intl,
        });
        store.setFlightWaveCache(cacheKey, summary, ttlSeconds);
        return summary;
      }
    } catch {
      // Fall through to AirLabs or heuristic
    }
  }

  if (airlabsKey) {
    try {
      const url = `https://airlabs.co/api/v9/schedules?dep_iata=${encodeURIComponent(iata)}&api_key=${encodeURIComponent(airlabsKey)}`;
      const res = await fetchFn(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          response?: Array<{
            dep_time?: string;
            aircraft_icao?: string;
            arr_iata?: string;
          }>;
        };
        const rows = Array.isArray(data.response) ? data.response : [];
        const winStartMs = ms - 60 * 60_000;
        const winEndMs = ms + 90 * 60_000;
        const inWindow = rows.filter((r) => {
          if (!r.dep_time) return false;
          const t = Date.parse(r.dep_time.replace(' ', 'T'));
          return Number.isFinite(t) && t >= winStartMs && t <= winEndMs;
        });
        let seats = 0;
        let widebodies = 0;
        for (const r of inWindow) {
          const est = estimateSeatsForAircraft(r.aircraft_icao);
          seats += est.seats;
          if (est.isWidebody) widebodies += 1;
        }
        const summary = scoreCongestionFromWave({
          airport_iata: iata,
          window_start: windowStart,
          window_end: windowEnd,
          provider: 'airlabs',
          departing_flights: inWindow.length,
          estimated_seats: seats,
          widebody_flights: widebodies,
          international_flights: Math.round(inWindow.length * 0.15),
        });
        store.setFlightWaveCache(cacheKey, summary, ttlSeconds);
        return summary;
      }
    } catch {
      // Fall through to heuristic
    }
  }

  return computeHeuristicWave(iata, departureAt);
}

const LIVE_ARRIVAL_CACHE_TTL_MS = 10 * 60_000;
const liveArrivalCache = new Map<string, { fetchedAtMs: number; arrival: FlightLiveArrival }>();

export async function fetchLiveFlightArrival(
  flight: Pick<FlightRecord, 'flight_number' | 'carrier_code' | 'dest_iata' | 'departure_at' | 'arrival_at'>,
  deps?: FlightDataDeps,
): Promise<FlightLiveArrival | null> {
  const { aerodataboxKey } = getFlightApiKeys(deps);
  if (!aerodataboxKey) return null;

  const nowMs = Date.now();
  const depMs = parseFlightTimestamp(flight.departure_at).ms;
  const arrMs = flight.arrival_at ? parseFlightTimestamp(flight.arrival_at).ms : depMs + 4 * 3600_000;
  // Only query live arrival status from T-6h before departure through T+2h after arrival
  if (nowMs < depMs - 6 * 3600_000 || nowMs > arrMs + 2 * 3600_000) {
    return null;
  }

  const flightNum = flight.flight_number.trim().toUpperCase().replace(/\s+/g, '');
  const datePart = flight.departure_at.slice(0, 10);
  const cacheKey = `${flightNum}:${datePart}`;
  if (!deps?.fetchFn) {
    const cached = liveArrivalCache.get(cacheKey);
    if (cached && nowMs - cached.fetchedAtMs < LIVE_ARRIVAL_CACHE_TTL_MS) {
      return cached.arrival;
    }
  }

  const fetchFn = deps?.fetchFn ?? globalThis.fetch;
  try {
    const url = `https://aerodatabox.p.rapidapi.com/flights/number/${encodeURIComponent(flightNum)}/${encodeURIComponent(datePart)}`;
    const res = await fetchFn(url, {
      headers: {
        'x-rapidapi-key': aerodataboxKey,
        'x-rapidapi-host': 'aerodatabox.p.rapidapi.com',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return liveArrivalCache.get(cacheKey)?.arrival ?? null;
    const list = (await res.json()) as Array<{
      status?: string;
      arrival?: {
        terminal?: string;
        gate?: string;
        baggageBelt?: string;
        revisedTime?: { local?: string };
        predictedTime?: { local?: string };
        runwayTime?: { local?: string };
      };
    }>;
    const first = Array.isArray(list) ? list[0] : undefined;
    if (!first?.arrival) return null;

    const live: FlightLiveArrival = {
      terminal: first.arrival.terminal ?? null,
      gate: first.arrival.gate ?? null,
      baggage_belt: first.arrival.baggageBelt ?? null,
      revised_arrival_at: first.arrival.revisedTime?.local?.replace(' ', 'T') ?? null,
      runway_arrival_at: first.arrival.runwayTime?.local?.replace(' ', 'T') ?? null,
      status: first.status ?? null,
      concourse_hint: getArrivalTerminalHint(flight.carrier_code, flight.dest_iata),
      fetched_at: new Date(nowMs).toISOString(),
    };
    if (!deps?.fetchFn) {
      liveArrivalCache.set(cacheKey, { fetchedAtMs: nowMs, arrival: live });
    }
    return live;
  } catch {
    return liveArrivalCache.get(cacheKey)?.arrival ?? null;
  }
}

export async function buildFlightView(
  store: TaskStore,
  flight: FlightRecord,
  deps?: FlightDataDeps,
): Promise<FlightView> {
  const [wave, liveWaits, liveArrival] = await Promise.all([
    fetchDepartureWave(store, flight.origin_iata, flight.departure_at, deps),
    fetchLiveAirportWaits(flight.origin_iata, deps),
    fetchLiveFlightArrival(flight, deps),
  ]);
  const timeline = computeFlightTimeline(flight, { wave, liveWaits, liveArrival });
  return { ...flight, timeline };
}

export interface FlightScheduleLookupResult {
  flight_number: string;
  carrier_code: string;
  carrier_name: string;
  lookup_available: boolean;
  provider: 'aerodatabox' | 'airlabs' | 'none';
  origin_iata?: string;
  origin_city?: string;
  dest_iata?: string;
  dest_city?: string;
  departure_at?: string;
  arrival_at?: string;
  terminal?: string;
  gate?: string;
}

export async function lookupFlightSchedule(
  flightNumberRaw: string,
  dateIso: string,
  deps?: FlightDataDeps,
): Promise<FlightScheduleLookupResult> {
  const flightNumber = flightNumberRaw.trim().toUpperCase().replace(/\s+/g, '');
  const carrierCode = (/^([A-Z0-9]{2})/.exec(flightNumber)?.[1] ?? 'XX').toUpperCase();
  const carrierName = getCarrierDisplayName(carrierCode);
  const { aerodataboxKey, airlabsKey } = getFlightApiKeys(deps);
  const fetchFn = deps?.fetchFn ?? globalThis.fetch;

  if (aerodataboxKey && dateIso) {
    try {
      const url = `https://aerodatabox.p.rapidapi.com/flights/number/${encodeURIComponent(flightNumber)}/${encodeURIComponent(dateIso.slice(0, 10))}`;
      const res = await fetchFn(url, {
        headers: {
          'x-rapidapi-key': aerodataboxKey,
          'x-rapidapi-host': 'aerodatabox.p.rapidapi.com',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const list = (await res.json()) as Array<{
          airline?: { name?: string };
          departure?: {
            airport?: { iata?: string; municipalityName?: string };
            scheduledTime?: { local?: string };
            terminal?: string;
            gate?: string;
          };
          arrival?: {
            airport?: { iata?: string; municipalityName?: string };
            scheduledTime?: { local?: string };
          };
        }>;
        const first = Array.isArray(list) ? list[0] : undefined;
        if (first) {
          return {
            flight_number: flightNumber,
            carrier_code: carrierCode,
            carrier_name: first.airline?.name || carrierName,
            lookup_available: true,
            provider: 'aerodatabox',
            origin_iata: first.departure?.airport?.iata,
            origin_city: first.departure?.airport?.municipalityName,
            dest_iata: first.arrival?.airport?.iata,
            dest_city: first.arrival?.airport?.municipalityName,
            departure_at: first.departure?.scheduledTime?.local?.replace(' ', 'T'),
            arrival_at: first.arrival?.scheduledTime?.local?.replace(' ', 'T'),
            terminal: first.departure?.terminal,
            gate: first.departure?.gate,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  if (airlabsKey) {
    try {
      const url = `https://airlabs.co/api/v9/flight?flight_iata=${encodeURIComponent(flightNumber)}&api_key=${encodeURIComponent(airlabsKey)}`;
      const res = await fetchFn(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          response?: {
            airline_name?: string;
            dep_iata?: string;
            arr_iata?: string;
            dep_time?: string;
            arr_time?: string;
            dep_terminal?: string;
            dep_gate?: string;
          };
        };
        const f = data.response;
        if (f && f.dep_iata) {
          return {
            flight_number: flightNumber,
            carrier_code: carrierCode,
            carrier_name: f.airline_name || carrierName,
            lookup_available: true,
            provider: 'airlabs',
            origin_iata: f.dep_iata,
            dest_iata: f.arr_iata,
            departure_at: f.dep_time?.replace(' ', 'T'),
            arrival_at: f.arr_time?.replace(' ', 'T'),
            terminal: f.dep_terminal,
            gate: f.dep_gate,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  return {
    flight_number: flightNumber,
    carrier_code: carrierCode,
    carrier_name: carrierName,
    lookup_available: false,
    provider: 'none',
  };
}

const AIRPORT_COORDS: Record<string, [number, number]> = {
  SEA: [47.4502, -122.3088],
  PAE: [47.9063, -122.2816],
  PDX: [45.5898, -122.5951],
  SFO: [37.6213, -122.379],
  OAK: [37.7126, -122.2197],
  SJC: [37.3639, -121.9289],
  LAX: [33.9416, -118.4085],
  SAN: [32.7338, -117.1933],
  LAS: [36.084, -115.1537],
  PHX: [33.4373, -112.0078],
  DEN: [39.8561, -104.6737],
  SLC: [40.7899, -111.9791],
  MSP: [44.8848, -93.2223],
  ORD: [41.9742, -87.9073],
  DFW: [32.8998, -97.0403],
  ATL: [33.6407, -84.4277],
  JFK: [40.6413, -73.7781],
  LGA: [40.7769, -73.874],
  EWR: [40.6895, -74.1745],
  BOS: [42.3656, -71.0096],
  DCA: [38.8512, -77.0402],
  IAD: [38.9531, -77.4565],
  MIA: [25.7959, -80.287],
  YVR: [49.1967, -123.1815],
  CDG: [49.0097, 2.5479],
  LHR: [51.47, -0.4543],
  AMS: [52.3105, 4.7683],
  FRA: [50.0379, 8.5622],
  HND: [35.5494, 139.7798],
  NRT: [35.772, 140.3929],
  KIX: [34.4347, 135.2441],
  ICN: [37.4602, 126.4407],
};

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface TravelTimeEstimate {
  airport_iata: string;
  mode: FlightTransportMode;
  travel_minutes: number;
  overhead_minutes: number;
  distance_miles: number;
  source: 'osrm' | 'haversine';
  resolved_label?: string;
}

export async function estimateAirportTravelTime(
  input: {
    airportIata: string;
    mode: FlightTransportMode;
    lat?: number;
    lon?: number;
    address?: string;
  },
  deps?: FlightDataDeps,
): Promise<TravelTimeEstimate> {
  const iata = input.airportIata.trim().toUpperCase();
  const fetchFn = deps?.fetchFn ?? globalThis.fetch;
  const modeInfo = TRANSPORT_MODE_INFO[input.mode] ?? TRANSPORT_MODE_INFO.rideshare;

  let destCoords = AIRPORT_COORDS[iata];
  if (!destCoords) {
    try {
      const geoRes = await fetchFn(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(`${iata} airport`)}`,
        { headers: { 'User-Agent': 'Taskmaster-Flights/1.0' }, signal: AbortSignal.timeout(5000) },
      );
      if (geoRes.ok) {
        const arr = (await geoRes.json()) as Array<{ lat?: string; lon?: string }>;
        if (arr[0]?.lat && arr[0]?.lon) {
          destCoords = [Number(arr[0].lat), Number(arr[0].lon)];
        }
      }
    } catch {
      // ignore
    }
  }
  if (!destCoords) {
    throw new Error(`Unknown airport coordinates for ${iata}`);
  }

  let lat = input.lat;
  let lon = input.lon;
  let resolvedLabel: string | undefined;

  if ((lat === undefined || lon === undefined) && input.address?.trim()) {
    const geoRes = await fetchFn(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(input.address.trim())}`,
      { headers: { 'User-Agent': 'Taskmaster-Flights/1.0' }, signal: AbortSignal.timeout(5000) },
    );
    if (!geoRes.ok) {
      throw new Error(`Address lookup failed (HTTP ${geoRes.status})`);
    }
    const arr = (await geoRes.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>;
    if (!arr[0]?.lat || !arr[0]?.lon) {
      throw new Error(`Could not find location "${input.address.trim()}"`);
    }
    lat = Number(arr[0].lat);
    lon = Number(arr[0].lon);
    resolvedLabel = arr[0].display_name?.split(',').slice(0, 2).join(',').trim();
  }

  if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('Either lat/lon or address is required');
  }

  const [apLat, apLon] = destCoords;
  let driveMin: number;
  let distanceMiles: number;
  let source: 'osrm' | 'haversine' = 'haversine';

  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${lon},${lat};${apLon},${apLat}?overview=false`;
    const routeRes = await fetchFn(osrmUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (routeRes.ok) {
      const json = (await routeRes.json()) as {
        routes?: Array<{ duration?: number; distance?: number }>;
      };
      const first = json.routes?.[0];
      if (first && typeof first.duration === 'number' && typeof first.distance === 'number') {
        // Add a modest 15% urban traffic cushion to free-flow OSRM driving time
        driveMin = Math.max(8, Math.round((first.duration / 60) * 1.15));
        distanceMiles = Math.round((first.distance / 1609.34) * 10) / 10;
        source = 'osrm';
      } else {
        throw new Error('No OSRM route');
      }
    } else {
      throw new Error(`OSRM HTTP ${routeRes.status}`);
    }
  } catch {
    distanceMiles = Math.round(haversineMiles(lat, lon, apLat, apLon) * 10) / 10;
    driveMin = Math.max(10, Math.round((distanceMiles / 28) * 60));
    source = 'haversine';
  }

  const travelMinutes =
    input.mode === 'transit' ? Math.max(15, Math.round(driveMin * 1.45 + 6)) : driveMin;

  return {
    airport_iata: iata,
    mode: input.mode,
    travel_minutes: travelMinutes,
    overhead_minutes: modeInfo.overheadMin,
    distance_miles: distanceMiles,
    source,
    resolved_label: resolvedLabel,
  };
}
