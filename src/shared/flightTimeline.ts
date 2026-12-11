import type {
  AirportCheckpointWait,
  AirportMealWindow,
  AirportSpotRecord,
  FlightCongestionLevel,
  FlightDepartureOrigin,
  FlightFastTrackProfile,
  FlightLiveArrival,
  FlightPace,
  FlightRecord,
  FlightRouteType,
  FlightTimelineComputed,
  FlightTimelineMilestone,
  FlightTransportMode,
  FlightWaveSummary,
  RecommendedAirportSpot,
} from './types.ts';

export const TRANSPORT_MODE_INFO: Record<
  FlightTransportMode,
  { label: string; shortLabel: string; overheadMin: number; overheadNote: string }
> = {
  transit: { label: 'Transit', shortLabel: 'Transit', overheadMin: 12, overheadNote: 'wait & walk' },
  dropoff: { label: 'Friend / Family', shortLabel: 'Ride', overheadMin: 3, overheadNote: 'curb drop-off' },
  rideshare: { label: 'Uber / Lyft', shortLabel: 'Uber/Lyft', overheadMin: 10, overheadNote: 'pickup & curb' },
  park_and_ride: { label: 'Park & Ride', shortLabel: 'Park+Ride', overheadMin: 22, overheadNote: 'park & shuttle' },
};

export const DEPARTURE_ORIGIN_INFO: Record<
  FlightDepartureOrigin,
  { label: string; shortLabel: string; leaveLabel: string }
> = {
  current: { label: 'Current location', shortLabel: 'Current', leaveLabel: 'Leave current location' },
  home: { label: 'Home', shortLabel: 'Home', leaveLabel: 'Leave home' },
  work: { label: 'Work', shortLabel: 'Work', leaveLabel: 'Leave work' },
  other: { label: 'Other location', shortLabel: 'Other', leaveLabel: 'Leave location' },
};

export interface CarrierCutoffRule {
  name: string;
  domestic: { bagDrop: number; boarding: number; gateClose: number };
  international: { bagDrop: number; boarding: number; gateClose: number };
  transborder: { bagDrop: number; boarding: number; gateClose: number };
}

export const CARRIER_RULES: Record<string, CarrierCutoffRule> = {
  AF: {
    name: 'Air France',
    domestic: { bagDrop: 40, boarding: 30, gateClose: 15 },
    international: { bagDrop: 60, boarding: 55, gateClose: 20 },
    transborder: { bagDrop: 50, boarding: 40, gateClose: 15 },
  },
  AS: {
    name: 'Alaska Airlines',
    domestic: { bagDrop: 40, boarding: 40, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 20 },
    transborder: { bagDrop: 60, boarding: 45, gateClose: 20 },
  },
  DL: {
    name: 'Delta Air Lines',
    domestic: { bagDrop: 45, boarding: 40, gateClose: 15 },
    international: { bagDrop: 60, boarding: 50, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 45, gateClose: 15 },
  },
  UA: {
    name: 'United Airlines',
    domestic: { bagDrop: 45, boarding: 35, gateClose: 15 },
    international: { bagDrop: 60, boarding: 50, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 45, gateClose: 15 },
  },
  AA: {
    name: 'American Airlines',
    domestic: { bagDrop: 45, boarding: 35, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 45, gateClose: 15 },
  },
  WN: {
    name: 'Southwest Airlines',
    domestic: { bagDrop: 45, boarding: 30, gateClose: 10 },
    international: { bagDrop: 60, boarding: 30, gateClose: 10 },
    transborder: { bagDrop: 60, boarding: 30, gateClose: 10 },
  },
  B6: {
    name: 'JetBlue',
    domestic: { bagDrop: 40, boarding: 35, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 20 },
    transborder: { bagDrop: 60, boarding: 40, gateClose: 15 },
  },
  AC: {
    name: 'Air Canada',
    domestic: { bagDrop: 45, boarding: 35, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 40, gateClose: 15 },
  },
  NH: {
    name: 'ANA',
    domestic: { bagDrop: 30, boarding: 25, gateClose: 10 },
    international: { bagDrop: 60, boarding: 40, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 40, gateClose: 15 },
  },
  JL: {
    name: 'Japan Airlines',
    domestic: { bagDrop: 30, boarding: 25, gateClose: 10 },
    international: { bagDrop: 60, boarding: 40, gateClose: 15 },
    transborder: { bagDrop: 60, boarding: 40, gateClose: 15 },
  },
  BA: {
    name: 'British Airways',
    domestic: { bagDrop: 45, boarding: 35, gateClose: 20 },
    international: { bagDrop: 60, boarding: 45, gateClose: 20 },
    transborder: { bagDrop: 60, boarding: 45, gateClose: 20 },
  },
  LH: {
    name: 'Lufthansa',
    domestic: { bagDrop: 40, boarding: 30, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 20 },
    transborder: { bagDrop: 50, boarding: 35, gateClose: 15 },
  },
  KL: {
    name: 'KLM',
    domestic: { bagDrop: 40, boarding: 30, gateClose: 15 },
    international: { bagDrop: 60, boarding: 45, gateClose: 20 },
    transborder: { bagDrop: 50, boarding: 40, gateClose: 15 },
  },
};

const DEFAULT_CARRIER_RULE: CarrierCutoffRule = {
  name: '',
  domestic: { bagDrop: 45, boarding: 35, gateClose: 15 },
  international: { bagDrop: 60, boarding: 45, gateClose: 20 },
  transborder: { bagDrop: 60, boarding: 40, gateClose: 15 },
};

const US_AIRPORTS = new Set([
  'SEA', 'PAE', 'PDX', 'SFO', 'OAK', 'SJC', 'LAX', 'SNA', 'SAN', 'LAS', 'PHX', 'DEN', 'SLC',
  'ORD', 'MDW', 'MSP', 'DTW', 'DFW', 'IAH', 'AUS', 'ATL', 'CLT', 'MIA', 'FLL', 'MCO', 'TPA',
  'JFK', 'LGA', 'EWR', 'BOS', 'PHL', 'DCA', 'IAD', 'BWI', 'HNL', 'OGG', 'ANC', 'BOI', 'GEG',
]);

export const AIRPORT_COORDS: Record<string, [number, number]> = {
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

export function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function distanceToAirportMiles(
  airportIata: string,
  lat: number,
  lon: number,
): number | null {
  const coords = AIRPORT_COORDS[airportIata.trim().toUpperCase()];
  if (!coords) return null;
  return Math.round(haversineMiles(lat, lon, coords[0], coords[1]) * 10) / 10;
}

export function isWithinAirportRadius(
  airportIata: string,
  lat: number,
  lon: number,
  radiusMiles = 1.5,
): boolean {
  const dist = distanceToAirportMiles(airportIata, lat, lon);
  return dist !== null && dist <= radiusMiles;
}

const EXIT_PASSPORT_AIRPORTS = new Set([
  'CDG', 'ORY', 'AMS', 'FRA', 'MUC', 'ZRH', 'MAD', 'BCN', 'FCO', 'MXP', 'LIS', 'VIE', 'CPH',
  'ARN', 'OSL', 'HEL', 'LHR', 'LGW', 'HND', 'NRT', 'KIX', 'ICN', 'TPE', 'SIN', 'HKG', 'SYD',
  'MEL', 'DXB', 'DOH', 'IST',
]);

export function getCarrierRule(carrierCode: string): CarrierCutoffRule {
  return CARRIER_RULES[carrierCode.trim().toUpperCase()] ?? DEFAULT_CARRIER_RULE;
}

export function getCarrierDisplayName(carrierCode: string, explicitName?: string): string {
  if (explicitName?.trim()) return explicitName.trim();
  return CARRIER_RULES[carrierCode.trim().toUpperCase()]?.name || carrierCode.trim().toUpperCase();
}

export function estimateWalkMinutes(
  originIata: string,
  terminal: string | null,
  gate: string | null,
  routeType: FlightRouteType,
): { minutes: number; note: string } {
  const iata = originIata.trim().toUpperCase();
  const term = (terminal ?? '').trim().toUpperCase();
  const g = (gate ?? '').trim().toUpperCase();

  if (iata === 'SEA') {
    if (/^[NS]\d*/.test(g)) {
      return { minutes: 18, note: `SEA underground train to ${g[0]} Satellite` };
    }
    if (/^[AD]\d*/.test(g)) {
      return { minutes: 13, note: `SEA walk to Concourse ${g[0]}` };
    }
    if (/^[BC]\d*/.test(g)) {
      return { minutes: 10, note: `SEA walk to Concourse ${g[0]}` };
    }
    return { minutes: 14, note: 'SEA concourse walk' };
  }

  if (iata === 'CDG') {
    if (g.startsWith('M') || term.includes('2E')) {
      return { minutes: 20, note: 'CDG 2E Hall shuttle & walk' };
    }
    return { minutes: 16, note: 'CDG terminal walk' };
  }

  if (iata === 'DEN' || iata === 'ATL' || iata === 'DFW' || iata === 'MCO') {
    return { minutes: 18, note: `${iata} concourse train & walk` };
  }

  if (iata === 'LHR' || iata === 'FRA' || iata === 'AMS' || iata === 'HND' || iata === 'NRT') {
    return { minutes: 16, note: `${iata} terminal walk` };
  }

  return {
    minutes: routeType === 'international' ? 15 : 11,
    note: `${iata} gate walk`,
  };
}

/**
 * Parse an ISO timestamp string while preserving its wall-clock offset when provided.
 * If no timezone offset is present (e.g. "2026-12-18T10:10"), treats it as local time.
 */
export function parseFlightTimestamp(iso: string): { ms: number; offsetMinutes: number | null } {
  const trimmed = iso.trim();
  const offsetMatch = /([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  let offsetMinutes: number | null = null;
  if (offsetMatch) {
    const sign = offsetMatch[1] === '-' ? -1 : 1;
    offsetMinutes = sign * (Number(offsetMatch[2]) * 60 + Number(offsetMatch[3]));
  } else if (trimmed.endsWith('Z') || trimmed.endsWith('z')) {
    offsetMinutes = 0;
  }
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    return { ms: Date.now(), offsetMinutes };
  }
  return { ms, offsetMinutes };
}

export function formatTimeInOffset(ms: number, offsetMinutes: number | null): string {
  if (offsetMinutes === null) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  const shifted = new Date(ms + offsetMinutes * 60_000);
  return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
}

export function toIsoInOffset(ms: number, offsetMinutes: number | null): string {
  if (offsetMinutes === null) {
    return new Date(ms).toISOString();
  }
  const shifted = new Date(ms + offsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  const s = String(shifted.getUTCSeconds()).padStart(2, '0');
  if (offsetMinutes === 0) return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${sign}${oh}:${om}`;
}

function getLocalWallClockParts(iso: string): {
  hour: number;
  minute: number;
  dayOfWeek: number;
  month: number;
  day: number;
} {
  const { ms, offsetMinutes } = parseFlightTimestamp(iso);
  if (offsetMinutes !== null) {
    const shifted = new Date(ms + offsetMinutes * 60_000);
    return {
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      dayOfWeek: shifted.getUTCDay(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
    };
  }
  const d = new Date(ms);
  return {
    hour: d.getHours(),
    minute: d.getMinutes(),
    dayOfWeek: d.getDay(),
    month: d.getMonth() + 1,
    day: d.getDate(),
  };
}

function isPeakHolidayDate(month: number, day: number): boolean {
  if (month === 11 && day >= 21 && day <= 30) return true; // Thanksgiving week
  if (month === 12 && day >= 18) return true; // Winter holiday rush
  if (month === 1 && day <= 4) return true; // New Year return rush
  if (month === 7 && day >= 2 && day <= 6) return true; // July 4th
  if (month === 5 && day >= 23 && day <= 27) return true; // Memorial Day
  if (month === 9 && day >= 1 && day <= 5) return true; // Labor Day
  return false;
}

export function scoreCongestionFromWave(input: {
  airport_iata: string;
  window_start: string;
  window_end: string;
  provider: 'aerodatabox' | 'airlabs' | 'heuristic';
  departing_flights: number;
  estimated_seats: number;
  widebody_flights: number;
  international_flights: number;
  reason?: string;
  fetched_at?: string;
  cached?: boolean;
}): FlightWaveSummary {
  const iata = input.airport_iata.trim().toUpperCase();
  // Normalize seats over a 2.5-hour window ([-60m, +90m]) against hub size
  const megaHubs = new Set(['ATL', 'DFW', 'DEN', 'ORD', 'LAX', 'JFK', 'LHR', 'CDG', 'DXB', 'HND']);
  const seatCapacityRef = megaHubs.has(iata) ? 14000 : 8500;
  const rawRatio = input.estimated_seats / seatCapacityRef;
  const intlBonus = Math.min(18, input.international_flights * 1.8);
  const score = Math.max(5, Math.min(100, Math.round(rawRatio * 82 + intlBonus)));

  let congestion_level: FlightCongestionLevel = 'low';
  let bag_drop_extra_min = 0;
  let security_extra_min = 0;

  if (score >= 78) {
    congestion_level = 'peak';
    bag_drop_extra_min = 20;
    security_extra_min = 25;
  } else if (score >= 56) {
    congestion_level = 'heavy';
    bag_drop_extra_min = 12;
    security_extra_min = 15;
  } else if (score >= 34) {
    congestion_level = 'moderate';
    bag_drop_extra_min = 5;
    security_extra_min = 7;
  }

  const reason =
    input.reason ||
    `${input.departing_flights} departures (~${Math.round(input.estimated_seats / 100) * 100} seats) in ±90m window`;

  return {
    airport_iata: iata,
    window_start: input.window_start,
    window_end: input.window_end,
    provider: input.provider,
    departing_flights: input.departing_flights,
    estimated_seats: Math.round(input.estimated_seats),
    widebody_flights: input.widebody_flights,
    international_flights: input.international_flights,
    congestion_level,
    congestion_score: score,
    bag_drop_extra_min,
    security_extra_min,
    reason,
    fetched_at: input.fetched_at ?? new Date().toISOString(),
    cached: Boolean(input.cached),
  };
}

export function computeHeuristicWave(originIata: string, departureAt: string): FlightWaveSummary {
  const { ms, offsetMinutes } = parseFlightTimestamp(departureAt);
  const windowStart = toIsoInOffset(ms - 60 * 60_000, offsetMinutes);
  const windowEnd = toIsoInOffset(ms + 90 * 60_000, offsetMinutes);
  const { hour, minute, dayOfWeek, month, day } = getLocalWallClockParts(departureAt);
  const tod = hour + minute / 60;

  // Typical airport bank curve
  let baseFlights = 22;
  let bankLabel = 'Midday flow';
  if (tod >= 5.5 && tod < 9.0) {
    baseFlights = 46;
    bankLabel = 'Morning departure bank';
  } else if (tod >= 9.0 && tod < 11.5) {
    baseFlights = 34;
    bankLabel = 'Late-morning bank';
  } else if (tod >= 11.5 && tod < 14.0) {
    baseFlights = 36;
    bankLabel = 'Midday hub wave';
  } else if (tod >= 14.0 && tod < 16.5) {
    baseFlights = 24;
    bankLabel = 'Afternoon lull';
  } else if (tod >= 16.5 && tod < 20.5) {
    baseFlights = 42;
    bankLabel = 'Evening departure bank';
  } else {
    baseFlights = 14;
    bankLabel = 'Off-peak / red-eye window';
  }

  // Day-of-week multiplier (Sun=0, Mon=1, ..., Fri=5, Sat=6)
  let dowFactor = 1.0;
  const reasons: string[] = [bankLabel];
  if (dayOfWeek === 0 && tod >= 12) {
    dowFactor = 1.18;
    reasons.push('Sunday return rush');
  } else if (dayOfWeek === 1 && tod < 11) {
    dowFactor = 1.16;
    reasons.push('Monday business rush');
  } else if ((dayOfWeek === 4 || dayOfWeek === 5) && tod >= 14) {
    dowFactor = 1.18;
    reasons.push(dayOfWeek === 5 ? 'Friday afternoon rush' : 'Thursday evening rush');
  } else if (dayOfWeek === 2 || dayOfWeek === 3) {
    dowFactor = 0.88;
    reasons.push('Midweek lighter load');
  }

  if (isPeakHolidayDate(month, day)) {
    dowFactor *= 1.25;
    reasons.push('Holiday travel period');
  }

  const estFlights = Math.round(baseFlights * dowFactor);
  const estSeats = Math.round(estFlights * 165);
  const widebodies = Math.round(estFlights * 0.14);
  const intl = Math.round(estFlights * 0.18);

  return scoreCongestionFromWave({
    airport_iata: originIata,
    window_start: windowStart,
    window_end: windowEnd,
    provider: 'heuristic',
    departing_flights: estFlights,
    estimated_seats: estSeats,
    widebody_flights: widebodies,
    international_flights: intl,
    reason: `${reasons.join(' · ')} (schedule estimate)`,
  });
}

const SEA_CHECKPOINT_DROPOFFS: Record<
  string,
  { carryOnCurb: string; checkedBagCurb: string; areaNote: string }
> = {
  '1': {
    carryOnCurb: 'Arrivals Drive (lower) · Doors 4–6',
    checkedBagCurb: 'Departures Drive (upper) · Doors 1–5, then down to Baggage Claim',
    areaNote: 'Baggage Claim level, south end',
  },
  '2': {
    carryOnCurb: 'Departures Drive (upper) · South end',
    checkedBagCurb: 'Departures Drive (upper) · South end',
    areaNote: 'Ticketing level, near A & S gates',
  },
  '3': {
    carryOnCurb: 'Departures Drive (upper) · South-central',
    checkedBagCurb: 'Departures Drive (upper) · South-central',
    areaNote: 'Ticketing level, near A & S gates',
  },
  '4': {
    carryOnCurb: 'Departures Drive (upper) · Central',
    checkedBagCurb: 'Departures Drive (upper) · Central',
    areaNote: 'Ticketing level, near B & C gates',
  },
  '5': {
    carryOnCurb: 'Departures Drive (upper) · North-central',
    checkedBagCurb: 'Departures Drive (upper) · North-central',
    areaNote: 'Ticketing level, near C, D & N gates',
  },
  '6': {
    carryOnCurb: 'Departures Drive (upper) · North end',
    checkedBagCurb: 'Departures Drive (upper) · North end',
    areaNote: 'Ticketing level, near C, D & N gates',
  },
};

export function getCheckpointDropoffHint(
  airportIata: string,
  checkpoint: string | null,
  opts: { hasCheckedBag: boolean; transportMode: FlightTransportMode },
): string | null {
  const iata = airportIata.trim().toUpperCase();
  if (iata !== 'SEA' || !checkpoint) return null;
  const key = checkpoint.trim().replace(/^checkpoint\s+/i, '').split(/\s+/)[0];
  const info = SEA_CHECKPOINT_DROPOFFS[key];
  if (!info) return null;
  if (opts.transportMode === 'transit') {
    return `Link Skybridge → Checkpoint ${key} (${info.areaNote})`;
  }
  if (opts.transportMode === 'park_and_ride') {
    return `Shuttle drop-off → Checkpoint ${key} (${info.areaNote})`;
  }
  return opts.hasCheckedBag ? info.checkedBagCurb : info.carryOnCurb;
}

function pickBestLiveCheckpoint(
  liveWaits: AirportCheckpointWait[],
  fastTrack: FlightFastTrackProfile,
): { waitMinutes: number; checkpoint: string; label: string } | null {
  const openWithData = liveWaits.filter((c) => c.is_open && typeof c.wait_minutes === 'number');
  if (openWithData.length === 0) return null;

  const wantsPrecheck = Boolean(fastTrack.precheck || fastTrack.global_entry);
  const wantsClear = Boolean(fastTrack.clear);

  let matching = openWithData;
  let laneTag = 'General';
  if (wantsPrecheck && wantsClear) {
    const both = openWithData.filter((c) => c.precheck && c.clear);
    if (both.length > 0) {
      matching = both;
      laneTag = 'PreCheck + CLEAR';
    }
  } else if (wantsPrecheck) {
    const pre = openWithData.filter((c) => c.precheck);
    if (pre.length > 0) {
      matching = pre;
      laneTag = 'PreCheck';
    }
  } else if (wantsClear) {
    const clr = openWithData.filter((c) => c.clear);
    if (clr.length > 0) {
      matching = clr;
      laneTag = 'CLEAR';
    }
  } else {
    const gen = openWithData.filter((c) => c.general);
    if (gen.length > 0) matching = gen;
  }

  matching.sort((a, b) => (a.wait_minutes ?? 999) - (b.wait_minutes ?? 999));
  const best = matching[0];
  let waitMinutes = best.wait_minutes ?? 15;
  // Port of Seattle reports overall checkpoint wait; apply conservative reduction for CLEAR/PreCheck when verified
  if (laneTag === 'PreCheck + CLEAR') waitMinutes = Math.max(3, Math.round(waitMinutes * 0.45));
  else if (laneTag === 'PreCheck') waitMinutes = Math.max(4, Math.round(waitMinutes * 0.55));
  else if (laneTag === 'CLEAR') waitMinutes = Math.max(4, Math.round(waitMinutes * 0.65));

  return {
    waitMinutes,
    checkpoint: best.checkpoint,
    label: `Checkpoint ${best.checkpoint} (${laneTag})`,
  };
}

const ARRIVAL_TERMINAL_HINTS: Record<string, Record<string, string>> = {
  MSP: {
    DL: 'Terminal 1 · Concourses C/D/F/G',
    AS: 'Terminal 1 · Concourse E',
    AA: 'Terminal 1 · Concourse E',
    UA: 'Terminal 1 · Concourse E',
    WN: 'Terminal 2 (Humphrey)',
    SY: 'Terminal 2 (Humphrey)',
    B6: 'Terminal 2 (Humphrey)',
  },
  SEA: {
    DL: 'Main · Concourses A/B/S',
    AS: 'Main · Concourses C/D/N',
    UA: 'Main · Concourse A/B',
    AA: 'Main · Concourse D',
    WN: 'Main · Concourse B',
    AF: 'S Satellite (Intl Arrivals)',
  },
  SFO: {
    DL: 'Terminal 1 (Harvey Milk)',
    AS: 'Terminal 1 (Harvey Milk)',
    AA: 'Terminal 1 (Harvey Milk)',
    UA: 'Terminal 3',
  },
  LAX: {
    DL: 'Terminal 3',
    AS: 'Terminal 6',
    UA: 'Terminal 7/8',
    AA: 'Terminal 4/5',
  },
  JFK: {
    DL: 'Terminal 4',
    B6: 'Terminal 5',
    AA: 'Terminal 8',
    AF: 'Terminal 1',
  },
  ORD: {
    UA: 'Terminal 1',
    AA: 'Terminal 3',
    DL: 'Terminal 5',
    AS: 'Terminal 2',
  },
  CDG: {
    AF: 'Terminal 2E / 2F',
    DL: 'Terminal 2E',
  },
};

export function getArrivalTerminalHint(carrierCode: string, destIata: string): string | null {
  const airport = ARRIVAL_TERMINAL_HINTS[destIata.trim().toUpperCase()];
  if (!airport) return null;
  return airport[carrierCode.trim().toUpperCase()] ?? null;
}

export function formatCountdownMinutes(mins: number | null | undefined): string {
  if (mins === null || mins === undefined) return '';
  if (mins <= 0) return 'now';
  if (mins < 60) return `in ${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `in ${h}h` : `in ${h}h ${m}m`;
}

export function estimateBoardingGroupOffsetMin(zone: string | null | undefined): number {
  if (!zone?.trim()) return 0;
  const z = zone.trim().toUpperCase();
  const numMatch = /(?:ZONE|GROUP|BOARDING)?\s*(\d+)/.exec(z);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (n <= 2) return 0;
    if (n <= 4) return 5;
    if (n <= 6) return 10;
    return 14;
  }
  const letterMatch = /(?:GROUP|ZONE)\s*([A-F])\b/.exec(z);
  if (letterMatch) {
    const idx = letterMatch[1].charCodeAt(0) - 65; // A=0, B=1, ...
    return Math.min(15, idx * 4);
  }
  return 0;
}

export function computeFlightTimeline(
  flight: Pick<
    FlightRecord,
    | 'carrier_code'
    | 'origin_iata'
    | 'dest_iata'
    | 'route_type'
    | 'departure_at'
    | 'arrival_at'
    | 'terminal'
    | 'gate'
    | 'bag_drop_area'
    | 'boarding_zone'
    | 'seat'
    | 'cabin'
    | 'has_checked_bag'
    | 'fast_track'
    | 'pace'
    | 'lounge_minutes'
    | 'transit_minutes'
  > & {
    departure_from?: FlightDepartureOrigin;
    departure_from_label?: string | null;
    transport_mode?: FlightTransportMode;
  },
  opts?: {
    wave?: FlightWaveSummary | null;
    liveWaits?: AirportCheckpointWait[];
    liveArrival?: FlightLiveArrival | null;
    nowIso?: string;
    atAirport?: boolean;
    pastSecurity?: boolean;
  },
): FlightTimelineComputed {
  const { ms: depMs, offsetMinutes } = parseFlightTimestamp(flight.departure_at);
  const nowMs = opts?.nowIso ? Date.parse(opts.nowIso) : Date.now();
  const wave = opts?.wave ?? computeHeuristicWave(flight.origin_iata, flight.departure_at);
  const liveWaits = opts?.liveWaits ?? [];
  const fastTrack = flight.fast_track ?? {};

  const rule = getCarrierRule(flight.carrier_code);
  const routeRule = rule[flight.route_type] ?? rule.domestic;

  const boardingMs = depMs - routeRule.boarding * 60_000;
  const gateClosedMs = depMs - routeRule.gateClose * 60_000;
  const bagDropLimitMs = flight.has_checked_bag ? depMs - routeRule.bagDrop * 60_000 : null;

  // 1. Bag drop queue time
  let bagDropMin = 0;
  if (flight.has_checked_bag) {
    const baseBag = flight.route_type === 'international' ? 18 : 13;
    bagDropMin = baseBag + wave.bag_drop_extra_min;
    if (fastTrack.priority) {
      bagDropMin = Math.max(6, Math.round(bagDropMin * 0.45));
    }
  }

  // 2. Security wait time (blend live checkpoint wait with wave estimate when >90m out, full live within 90m)
  const baseSec = flight.route_type === 'international' ? 22 : 17;
  let waveSecEst = baseSec + wave.security_extra_min;
  const hasPre = Boolean(fastTrack.precheck || fastTrack.global_entry);
  const hasClear = Boolean(fastTrack.clear);
  if (hasPre && hasClear) waveSecEst = Math.max(5, Math.round(waveSecEst * 0.35));
  else if (hasPre) waveSecEst = Math.max(6, Math.round(waveSecEst * 0.48));
  else if (hasClear) waveSecEst = Math.max(7, Math.round(waveSecEst * 0.6));
  else if (fastTrack.priority) waveSecEst = Math.max(8, Math.round(waveSecEst * 0.72));

  const hoursUntilDep = (depMs - nowMs) / 3_600_000;
  const useLiveWindow = liveWaits.length > 0 && hoursUntilDep >= -1 && hoursUntilDep <= 6;
  const bestLive = useLiveWindow ? pickBestLiveCheckpoint(liveWaits, fastTrack) : null;

  let securityMin: number;
  let liveTsaUsed = false;
  let recommendedCheckpoint: string | null = null;
  let recommendedCheckpointId: string | null = null;
  if (bestLive) {
    liveTsaUsed = true;
    recommendedCheckpoint = bestLive.label;
    recommendedCheckpointId = bestLive.checkpoint;
    if (hoursUntilDep <= 1.75) {
      securityMin = bestLive.waitMinutes;
    } else {
      // Smoothly ramp from 30% live / 70% wave at T-6h to 100% live at T-1.75h
      const t = Math.min(1, Math.max(0, (6 - hoursUntilDep) / 4.25));
      const liveWeight = 0.3 + 0.7 * t;
      securityMin = Math.max(
        bestLive.waitMinutes,
        Math.round(liveWeight * bestLive.waitMinutes + (1 - liveWeight) * waveSecEst),
      );
    }
  } else {
    securityMin = waveSecEst;
  }

  // 3. Outbound passport control (non-US international departures)
  const originUpper = flight.origin_iata.trim().toUpperCase();
  const hasExitPassport =
    flight.route_type === 'international' &&
    !US_AIRPORTS.has(originUpper) &&
    (EXIT_PASSPORT_AIRPORTS.has(originUpper) || !US_AIRPORTS.has(flight.dest_iata.trim().toUpperCase()));
  const passportMin = hasExitPassport ? (fastTrack.priority ? 8 : 16) : 0;

  // 4. Terminal / gate walk time
  const walkInfo = estimateWalkMinutes(flight.origin_iata, flight.terminal, flight.gate, flight.route_type);
  const walkMin = walkInfo.minutes;

  // 5. Pace buffer + optional lounge time
  const paceMap: Record<FlightPace, number> = { tight: 5, balanced: 15, relaxed: 30 };
  const bufferMin = paceMap[flight.pace] ?? 15;
  const loungeMin = Math.max(0, Math.round(flight.lounge_minutes ?? 0));

  // Backward constraint solver
  const gateTargetMs = Math.min(
    boardingMs - (bufferMin + loungeMin) * 60_000,
    gateClosedMs - 15 * 60_000,
  );
  const arriveForSecurityMs =
    gateTargetMs - (walkMin + passportMin + securityMin + bagDropMin) * 60_000;
  const arriveForBagMs =
    bagDropLimitMs !== null ? bagDropLimitMs - (bagDropMin + 5) * 60_000 : Number.POSITIVE_INFINITY;

  const recommendedArrivalMs = Math.min(arriveForSecurityMs, arriveForBagMs);
  const transitMin = Math.max(0, Math.round(flight.transit_minutes ?? 30));
  const transportMode: FlightTransportMode = flight.transport_mode ?? 'rideshare';
  const modeInfo = TRANSPORT_MODE_INFO[transportMode] ?? TRANSPORT_MODE_INFO.rideshare;
  const transportOverheadMin = modeInfo.overheadMin;
  const leaveHomeMs = recommendedArrivalMs - (transitMin + transportOverheadMin) * 60_000;
  const leadTimeMinutes = Math.max(30, Math.round((depMs - recommendedArrivalMs) / 60_000));

  const departureFrom: FlightDepartureOrigin = flight.departure_from ?? 'home';
  const originInfo = DEPARTURE_ORIGIN_INFO[departureFrom] ?? DEPARTURE_ORIGIN_INFO.home;
  const customOriginLabel = flight.departure_from_label?.trim();
  const leaveLabel =
    departureFrom === 'other' && customOriginLabel
      ? `Leave ${customOriginLabel}`
      : originInfo.leaveLabel;
  const leaveDetail = `${modeInfo.shortLabel} · ${transitMin}m + ${transportOverheadMin}m ${modeInfo.overheadNote}`;

  const gatePlace = [
    flight.terminal ? `Terminal ${flight.terminal}` : null,
    flight.gate ? `Gate ${flight.gate}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const bagPlace = [
    flight.terminal ? `Terminal ${flight.terminal}` : null,
    flight.bag_drop_area || null,
  ]
    .filter(Boolean)
    .join(' · ');

  const securityDetailParts: string[] = [];
  if (recommendedCheckpoint) {
    securityDetailParts.push(`Live: ${recommendedCheckpoint}`);
  } else {
    securityDetailParts.push(
      fastTrack.precheck || fastTrack.global_entry
        ? 'PreCheck est.'
        : fastTrack.clear
          ? 'CLEAR est.'
          : 'General lane est.',
    );
  }
  if (passportMin > 0) securityDetailParts.push(`+${passportMin}m passport`);
  securityDetailParts.push(`+${walkMin}m walk`);

  const recommendedDropoff = getCheckpointDropoffHint(flight.origin_iata, recommendedCheckpointId, {
    hasCheckedBag: flight.has_checked_bag,
    transportMode,
  });

  const milestones: FlightTimelineMilestone[] = [
    {
      key: 'leave_home',
      label: leaveLabel,
      time: formatTimeInOffset(leaveHomeMs, offsetMinutes),
      iso: toIsoInOffset(leaveHomeMs, offsetMinutes),
      detail: leaveDetail,
    },
    {
      key: 'airport_arrival',
      label: 'Airport arrival',
      time: formatTimeInOffset(recommendedArrivalMs, offsetMinutes),
      iso: toIsoInOffset(recommendedArrivalMs, offsetMinutes),
      detail: recommendedDropoff
        ? `T-${leadTimeMinutes}m · ${recommendedDropoff}`
        : `Recommended (T-${leadTimeMinutes}m)`,
    },
    ...(bagDropLimitMs !== null
      ? [
          {
            key: 'bag_drop_limit' as const,
            label: 'Bag drop-off limit',
            time: formatTimeInOffset(bagDropLimitMs, offsetMinutes),
            iso: toIsoInOffset(bagDropLimitMs, offsetMinutes),
            detail: bagPlace || `Est. ${bagDropMin}m bag drop`,
          },
        ]
      : [
          {
            key: 'bag_drop_limit' as const,
            label: 'Bag drop-off',
            time: 'Skip',
            iso: null,
            detail: 'Carry-on only',
            highlight: 'muted' as const,
          },
        ]),
    {
      key: 'security',
      label: 'Security & gate walk',
      time: `~${securityMin + passportMin + walkMin}m`,
      iso: null,
      detail: securityDetailParts.join(' · '),
    },
    {
      key: 'boarding',
      label: 'Boarding',
      time: formatTimeInOffset(boardingMs, offsetMinutes),
      iso: toIsoInOffset(boardingMs, offsetMinutes),
      detail: gatePlace || 'Check gate monitor',
      highlight: 'primary',
    },
    {
      key: 'gate_closed',
      label: 'Gate closed',
      time: formatTimeInOffset(gateClosedMs, offsetMinutes),
      iso: toIsoInOffset(gateClosedMs, offsetMinutes),
      detail: flight.boarding_zone || 'Boarding denied after cutoff',
      highlight: 'danger',
    },
    {
      key: 'departure',
      label: 'Departure',
      time: formatTimeInOffset(depMs, offsetMinutes),
      iso: toIsoInOffset(depMs, offsetMinutes),
      detail: [flight.seat ? `Seat ${flight.seat}` : null, flight.cabin || null].filter(Boolean).join(' · ') || `${originUpper} → ${flight.dest_iata.toUpperCase()}`,
    },
  ];

  const liveArrival = opts?.liveArrival ?? null;
  const arrivalHint =
    liveArrival?.concourse_hint ?? getArrivalTerminalHint(flight.carrier_code, flight.dest_iata);

  if (flight.arrival_at || liveArrival?.revised_arrival_at) {
    const effectiveArrivalIso = liveArrival?.revised_arrival_at ?? flight.arrival_at!;
    const arrParsed = parseFlightTimestamp(effectiveArrivalIso);
    const detailParts: string[] = [];

    if (liveArrival?.terminal || liveArrival?.gate) {
      const place = [
        liveArrival.terminal ? `Terminal ${liveArrival.terminal}` : null,
        liveArrival.gate ? `Gate ${liveArrival.gate}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      detailParts.push(place);
      // If we have terminal but no gate yet, append concourse hint if it adds info
      if (!liveArrival.gate && arrivalHint && arrivalHint.includes('Concourse')) {
        const concPart = arrivalHint.split('·').slice(1).join('·').trim();
        if (concPart) detailParts.push(concPart);
      }
    } else if (arrivalHint) {
      detailParts.push(arrivalHint);
    } else {
      detailParts.push(`${flight.dest_iata.toUpperCase()} local time`);
    }

    if (liveArrival?.baggage_belt) {
      detailParts.push(`Bag Belt ${liveArrival.baggage_belt}`);
    }

    if (flight.arrival_at && liveArrival?.revised_arrival_at) {
      const schedParsed = parseFlightTimestamp(flight.arrival_at);
      const deltaMin = Math.round((arrParsed.ms - schedParsed.ms) / 60_000);
      if (deltaMin <= -3) {
        detailParts.push(`${Math.abs(deltaMin)}m early (sched ${formatTimeInOffset(schedParsed.ms, schedParsed.offsetMinutes)})`);
      } else if (deltaMin >= 5) {
        detailParts.push(`${deltaMin}m late (sched ${formatTimeInOffset(schedParsed.ms, schedParsed.offsetMinutes)})`);
      }
    }

    milestones.push({
      key: 'arrival',
      label: 'Arrival',
      time: formatTimeInOffset(arrParsed.ms, arrParsed.offsetMinutes),
      iso: effectiveArrivalIso,
      detail: detailParts.join(' · '),
    });
  }

  const pastSecurity = Boolean(opts?.pastSecurity);
  const atAirport = Boolean(opts?.atAirport) || pastSecurity;
  const boardingDone = boardingMs <= nowMs;
  const groupOffsetMin = estimateBoardingGroupOffsetMin(flight.boarding_zone);
  const boardingInMin = boardingMs > nowMs ? Math.round((boardingMs - nowMs) / 60_000) : null;
  const groupBoardingMs = Math.min(gateClosedMs - 5 * 60_000, boardingMs + groupOffsetMin * 60_000);
  const groupBoardingInMin =
    groupBoardingMs > nowMs ? Math.round((groupBoardingMs - nowMs) / 60_000) : null;
  const gateCloseInMin = gateClosedMs > nowMs ? Math.round((gateClosedMs - nowMs) / 60_000) : null;

  // Enrich boarding milestone detail with group offset when zone is specified
  const boardingMilestone = milestones.find((m) => m.key === 'boarding');
  if (boardingMilestone && flight.boarding_zone && groupOffsetMin > 0) {
    const groupTime = formatTimeInOffset(groupBoardingMs, offsetMinutes);
    boardingMilestone.detail = `${boardingMilestone.detail} · ${flight.boarding_zone} ~${groupTime}`;
  }

  // Assign done / next / upcoming statuses and countdown minutes
  let foundNext = false;
  let nextAction: FlightTimelineComputed['next_action'] = null;
  for (const m of milestones) {
    const minsUntil = m.iso ? Math.round((Date.parse(m.iso) - nowMs) / 60_000) : null;
    m.minutes_until = minsUntil !== null && minsUntil > 0 && minsUntil <= 18 * 60 ? minsUntil : null;

    let isDone = false;
    if (m.key === 'leave_home') {
      isDone = atAirport || (m.iso !== null && Date.parse(m.iso) <= nowMs);
    } else if (m.key === 'airport_arrival') {
      isDone = atAirport || (m.iso !== null && Date.parse(m.iso) <= nowMs);
    } else if (m.key === 'bag_drop_limit') {
      isDone =
        (m.iso === null && (atAirport || boardingDone)) ||
        (m.iso !== null && Date.parse(m.iso) <= nowMs);
    } else if (m.key === 'security') {
      isDone = pastSecurity || boardingDone;
    } else if (m.iso !== null) {
      isDone = Date.parse(m.iso) <= nowMs;
    }

    if (isDone) {
      m.status = 'done';
    } else if (!foundNext && m.highlight !== 'muted') {
      foundNext = true;
      m.status = 'next';
      m.is_next = true;
      nextAction = {
        key: m.key,
        label: m.label,
        time: m.time,
        detail: m.detail,
        minutes_until: m.minutes_until ?? null,
      };
    } else {
      m.status = 'upcoming';
    }
  }

  return {
    milestones,
    next_action: nextAction,
    at_airport: atAirport,
    past_security: pastSecurity,
    boarding_in_minutes: boardingInMin,
    group_boarding_offset_min: groupOffsetMin,
    group_boarding_in_minutes: groupBoardingInMin,
    gate_close_in_minutes: gateCloseInMin,
    live_arrival: liveArrival,
    recommended_arrival_iso: toIsoInOffset(recommendedArrivalMs, offsetMinutes),
    leave_home_iso: toIsoInOffset(leaveHomeMs, offsetMinutes),
    bag_drop_limit_iso: bagDropLimitMs !== null ? toIsoInOffset(bagDropLimitMs, offsetMinutes) : null,
    boarding_iso: toIsoInOffset(boardingMs, offsetMinutes),
    gate_closed_iso: toIsoInOffset(gateClosedMs, offsetMinutes),
    lead_time_minutes: leadTimeMinutes,
    breakdown: {
      bag_drop_min: bagDropMin,
      security_min: securityMin,
      passport_min: passportMin,
      walk_min: walkMin,
      buffer_min: bufferMin,
      lounge_min: loungeMin,
      transit_min: transitMin,
      transport_overhead_min: transportOverheadMin,
      live_tsa_used: liveTsaUsed,
      recommended_checkpoint: recommendedCheckpoint,
      recommended_dropoff: recommendedDropoff,
    },
    wave,
    live_waits: liveWaits,
  };
}

export function getMealWindowForIso(iso: string): AirportMealWindow {
  const { hour, minute } = getLocalWallClockParts(iso);
  const tod = hour + minute / 60;
  if (tod >= 4.5 && tod < 10.75) return 'breakfast';
  if (tod >= 10.75 && tod < 16.0) return 'lunch';
  if (tod >= 16.0 && tod < 22.0) return 'dinner';
  return 'coffee';
}

export function recommendAirportSpots(
  spots: AirportSpotRecord[],
  opts: {
    airportIata: string;
    gate?: string | null;
    freeMinutes: number;
    mealWindow: AirportMealWindow;
  },
): RecommendedAirportSpot[] {
  const iata = opts.airportIata.trim().toUpperCase();
  const gateConc = opts.gate?.trim().toUpperCase().match(/^([A-Z])/)?.[1] ?? null;
  const matchingAirport = spots.filter((s) => s.airport_iata.trim().toUpperCase() === iata);

  const scored: Array<{ rec: RecommendedAirportSpot; score: number }> = [];
  for (const spot of matchingAirport) {
    const mealMatch =
      spot.meals.includes('any') ||
      spot.meals.includes(opts.mealWindow) ||
      (opts.mealWindow === 'breakfast' && spot.meals.includes('coffee'));
    if (!mealMatch) continue;

    const fitsMin = opts.freeMinutes >= spot.min_minutes;
    const fitsMax = spot.max_minutes === null || opts.freeMinutes <= spot.max_minutes;
    const fitsTime = fitsMin && fitsMax;

    let score = spot.priority;
    if (fitsTime) score += 100;
    else if (fitsMin && !fitsMax) score += 20; // Works, just a fast option when you have plenty of time
    else score -= 40; // Not enough time

    const concUpper = spot.concourse?.trim().toUpperCase() ?? '';
    if (gateConc && concUpper === gateConc) score += 15;
    else if (concUpper === 'CENTRAL') score += 5;

    const mealLabel = opts.mealWindow[0].toUpperCase() + opts.mealWindow.slice(1);
    const reasonParts = [mealLabel];
    if (fitsTime) {
      reasonParts.push(`fits ~${opts.freeMinutes}m window`);
    } else if (!fitsMin) {
      reasonParts.push(`needs ~${spot.min_minutes}m (tight)`);
    } else {
      reasonParts.push(`quick option (≤${spot.max_minutes}m)`);
    }
    if (spot.gate_hint) reasonParts.push(spot.gate_hint);

    const query = spot.maps_query?.trim() || `${spot.name} ${iata} Airport`;
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

    scored.push({
      score,
      rec: {
        spot,
        reason: reasonParts.join(' · '),
        maps_url: mapsUrl,
        fits_time: fitsTime,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.rec);
}
