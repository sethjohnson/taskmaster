import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  fetchDepartureWave,
  parseSeaCheckpointPayload,
} from '../src/adapters/flights.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';
import {
  computeFlightTimeline,
  computeHeuristicWave,
  isWithinAirportRadius,
  recommendAirportSpots,
} from '../src/shared/flightTimeline.ts';

test('computeFlightTimeline matches Air France CDG->SEA cutoffs and reacts to bag, pace, and fast-track toggles', () => {
  const baseFlight = {
    carrier_code: 'AF',
    origin_iata: 'CDG',
    dest_iata: 'SEA',
    route_type: 'international' as const,
    departure_at: '2026-12-18T10:10:00+01:00',
    arrival_at: '2026-12-18T11:20:00-08:00',
    terminal: '2E',
    gate: 'M41',
    bag_drop_area: 'Area E06',
    boarding_zone: 'Zone 1',
    seat: '09J',
    cabin: 'Business',
    has_checked_bag: true,
    fast_track: { precheck: false, global_entry: false, clear: false, priority: false },
    pace: 'balanced' as const,
    lounge_minutes: 0,
    transit_minutes: 35,
  };

  const withBag = computeFlightTimeline(baseFlight, { nowIso: '2026-12-18T05:00:00+01:00' });
  assert.equal(withBag.milestones.find((m) => m.key === 'bag_drop_limit')?.time, '09:10');
  assert.equal(withBag.milestones.find((m) => m.key === 'boarding')?.time, '09:15');
  assert.equal(withBag.milestones.find((m) => m.key === 'gate_closed')?.time, '09:50');
  assert.equal(withBag.milestones.find((m) => m.key === 'arrival')?.time, '11:20');
  assert.ok(withBag.breakdown.bag_drop_min > 0);
  assert.ok(withBag.breakdown.passport_min > 0);

  const carryOn = computeFlightTimeline(
    { ...baseFlight, has_checked_bag: false },
    { nowIso: '2026-12-18T05:00:00+01:00' },
  );
  assert.equal(carryOn.bag_drop_limit_iso, null);
  assert.equal(carryOn.breakdown.bag_drop_min, 0);
  assert.ok(carryOn.lead_time_minutes < withBag.lead_time_minutes);

  const priorityRelaxed = computeFlightTimeline(
    {
      ...baseFlight,
      fast_track: { priority: true },
      lounge_minutes: 45,
    },
    { nowIso: '2026-12-18T05:00:00+01:00' },
  );
  assert.ok(priorityRelaxed.breakdown.bag_drop_min < withBag.breakdown.bag_drop_min);
  assert.ok(priorityRelaxed.breakdown.passport_min < withBag.breakdown.passport_min);
  assert.equal(priorityRelaxed.breakdown.lounge_min, 45);
});

test('computeFlightTimeline uses live SEA checkpoint wait times when departing within 6 hours', () => {
  const waits = parseSeaCheckpointPayload([
    {
      CheckpointID: 1,
      Name: '1',
      IsOpen: true,
      WaitTimeMinutes: 14,
      IsDataAvailable: true,
      LastUpdated: '/Date(1796919697330)/',
      Options: [
        { Name: 'General', Availability: 'Available' },
        { Name: 'Pre', Availability: 'Not Available' },
        { Name: 'Clear', Availability: 'Available' },
      ],
    },
    {
      CheckpointID: 4,
      Name: '4',
      IsOpen: true,
      WaitTimeMinutes: 9,
      IsDataAvailable: true,
      LastUpdated: '/Date(1796919697330)/',
      Options: [
        { Name: 'General', Availability: 'Not Available' },
        { Name: 'Pre', Availability: 'Available' },
        { Name: 'Clear', Availability: 'Available' },
      ],
    },
  ]);

  assert.equal(waits.length, 2);
  assert.equal(waits[0].general, true);
  assert.equal(waits[1].precheck, true);
  assert.ok(waits[0].updated_at?.startsWith('2026-'));

  const flight = {
    carrier_code: 'AS',
    origin_iata: 'SEA',
    dest_iata: 'SFO',
    route_type: 'domestic' as const,
    departure_at: '2026-12-18T11:00:00-08:00',
    arrival_at: '2026-12-18T13:15:00-08:00',
    terminal: 'Main',
    gate: 'N12',
    bag_drop_area: null,
    boarding_zone: 'Group B',
    seat: '14A',
    cabin: 'Economy',
    has_checked_bag: false,
    fast_track: { precheck: false, global_entry: false, clear: false, priority: false },
    pace: 'balanced' as const,
    lounge_minutes: 0,
    transit_minutes: 30,
  };

  const generalTl = computeFlightTimeline(flight, {
    liveWaits: waits,
    nowIso: '2026-12-18T09:30:00-08:00',
  });
  assert.equal(generalTl.breakdown.live_tsa_used, true);
  assert.equal(generalTl.breakdown.security_min, 14);
  assert.match(generalTl.breakdown.recommended_checkpoint ?? '', /Checkpoint 1/);
  assert.match(generalTl.breakdown.recommended_dropoff ?? '', /Arrivals Drive \(lower\).*Doors 4–6/);
  assert.match(
    generalTl.milestones.find((m) => m.key === 'airport_arrival')?.detail ?? '',
    /Arrivals Drive \(lower\)/,
  );
  assert.equal(generalTl.breakdown.walk_min, 18); // N-gate underground train

  const checkedBagDropoff = computeFlightTimeline(
    { ...flight, has_checked_bag: true },
    { liveWaits: waits, nowIso: '2026-12-18T09:30:00-08:00' },
  );
  assert.match(checkedBagDropoff.breakdown.recommended_dropoff ?? '', /Departures Drive \(upper\)/);

  const precheckTl = computeFlightTimeline(
    { ...flight, fast_track: { precheck: true } },
    { liveWaits: waits, nowIso: '2026-12-18T09:30:00-08:00' },
  );
  assert.equal(precheckTl.breakdown.live_tsa_used, true);
  assert.match(precheckTl.breakdown.recommended_checkpoint ?? '', /Checkpoint 4/);
  assert.ok(precheckTl.breakdown.security_min < generalTl.breakdown.security_min);
});

test('fetchDepartureWave caches AeroDataBox wave scores in SQLite and falls back cleanly without keys', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);

  let calls = 0;
  const mockFetch = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        departures: Array.from({ length: 45 }, (_, idx) => ({
          aircraft: { model: idx % 4 === 0 ? 'Boeing 787-9' : 'Boeing 737-900' },
          movement: { airport: { countryCode: idx % 5 === 0 ? 'FR' : 'US' } },
        })),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const first = await fetchDepartureWave(store, 'SEA', '2026-12-20T08:00:00-08:00', {
    aerodataboxKey: 'test-key',
    fetchFn: mockFetch,
  });
  assert.equal(first.provider, 'aerodatabox');
  assert.equal(first.departing_flights, 45);
  assert.equal(first.cached, false);
  assert.ok(first.congestion_level === 'heavy' || first.congestion_level === 'peak');
  assert.equal(calls, 1);

  const second = await fetchDepartureWave(store, 'SEA', '2026-12-20T08:00:00-08:00', {
    aerodataboxKey: 'test-key',
    fetchFn: mockFetch,
  });
  assert.equal(second.cached, true);
  assert.equal(second.departing_flights, 45);
  assert.equal(calls, 1); // served from SQLite flight_wave_cache

  const heuristic = computeHeuristicWave('SEA', '2026-12-23T07:30:00-08:00');
  assert.equal(heuristic.provider, 'heuristic');
  assert.match(heuristic.reason, /Holiday travel period/);
});

test('Flights REST API supports create, list, patch, lookup, waits, and delete', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const { token } = store.createAuthToken('test', 'owner', ['read', 'write', 'admin']);
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const { server } = createApp({
    store,
    flightDeps: {
      aerodataboxKey: '',
      airlabsKey: '',
      fetchFn: (async () =>
        new Response(
          JSON.stringify([
            {
              CheckpointID: 1,
              Name: '1',
              IsOpen: true,
              WaitTimeMinutes: 6,
              IsDataAvailable: true,
              Options: [{ Name: 'General', Availability: 'Available' }],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const createRes = await fetch(`${base}/api/flights`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        flight_number: 'AS342',
        origin_iata: 'SEA',
        origin_city: 'Seattle',
        dest_iata: 'SFO',
        dest_city: 'San Francisco',
        departure_at: '2026-12-22T08:15:00-08:00',
        gate: 'N8',
        has_checked_bag: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { flight: { id: string; has_checked_bag: boolean; timeline: { lead_time_minutes: number } } };
    assert.equal(created.flight.has_checked_bag, false);
    const noBagLead = created.flight.timeline.lead_time_minutes;

    const patchRes = await fetch(`${base}/api/flights/${created.flight.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ has_checked_bag: true, pace: 'relaxed' }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as { flight: { has_checked_bag: boolean; timeline: { lead_time_minutes: number } } };
    assert.equal(patched.flight.has_checked_bag, true);
    assert.ok(patched.flight.timeline.lead_time_minutes > noBagLead);

    const listRes = await fetch(`${base}/api/flights`, { headers: authHeaders });
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as { flights: unknown[]; sea_waits: Array<{ wait_minutes: number }> };
    assert.equal(listed.flights.length, 1);
    assert.equal(listed.sea_waits[0].wait_minutes, 6);

    const lookupRes = await fetch(`${base}/api/flights/lookup?number=AF0368&date=2026-12-22`, {
      headers: authHeaders,
    });
    assert.equal(lookupRes.status, 200);
    const lookup = (await lookupRes.json()) as { carrier_name: string; carrier_code: string };
    assert.equal(lookup.carrier_code, 'AF');
    assert.equal(lookup.carrier_name, 'Air France');

    const delRes = await fetch(`${base}/api/flights/${created.flight.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('departure origin and transport mode adjust leave label and mode overhead minutes', () => {
  const base = {
    carrier_code: 'DL',
    origin_iata: 'SEA',
    dest_iata: 'MSP',
    route_type: 'domestic' as const,
    departure_at: '2026-12-10T13:45:00-08:00',
    arrival_at: '2026-12-10T19:11:00-06:00',
    terminal: 'Main',
    gate: null,
    bag_drop_area: null,
    boarding_zone: null,
    seat: '33F',
    cabin: 'Main',
    has_checked_bag: false,
    fast_track: {},
    pace: 'balanced' as const,
    lounge_minutes: 0,
    transit_minutes: 30,
  };

  const dropoff = computeFlightTimeline({ ...base, departure_from: 'home', transport_mode: 'dropoff' });
  const rideshare = computeFlightTimeline({ ...base, departure_from: 'work', transport_mode: 'rideshare' });
  const transit = computeFlightTimeline({ ...base, departure_from: 'current', transport_mode: 'transit' });
  const parkRide = computeFlightTimeline({
    ...base,
    departure_from: 'other',
    departure_from_label: 'Bellevue',
    transport_mode: 'park_and_ride',
  });

  assert.equal(dropoff.milestones[0].label, 'Leave home');
  assert.equal(dropoff.breakdown.transport_overhead_min, 3);
  assert.equal(rideshare.milestones[0].label, 'Leave work');
  assert.equal(rideshare.breakdown.transport_overhead_min, 10);
  assert.equal(transit.milestones[0].label, 'Leave current location');
  assert.equal(transit.breakdown.transport_overhead_min, 12);
  assert.equal(parkRide.milestones[0].label, 'Leave Bellevue');
  assert.equal(parkRide.breakdown.transport_overhead_min, 22);

  // Park+Ride leaves 19 minutes earlier than Friend/Family drop-off
  const diffMin = Math.round(
    (Date.parse(dropoff.leave_home_iso) - Date.parse(parkRide.leave_home_iso)) / 60_000,
  );
  assert.equal(diffMin, 19);

  // Airport proximity detection & marking departure steps done when at airport
  assert.equal(isWithinAirportRadius('SEA', 47.4502, -122.3088), true);
  assert.equal(isWithinAirportRadius('SEA', 47.55, -122.37), false);

  const atSea = computeFlightTimeline(
    { ...base, departure_from: 'home', transport_mode: 'rideshare' },
    { nowIso: '2026-12-10T12:10:00-08:00', atAirport: true },
  );
  assert.equal(atSea.milestones.find((m) => m.key === 'leave_home')?.status, 'done');
  assert.equal(atSea.milestones.find((m) => m.key === 'airport_arrival')?.status, 'done');
  assert.equal(atSea.next_action?.key, 'security');
});

test('recommendAirportSpots applies meal window and free-time rules for SEA dining preferences', () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const spots = store.listAirportSpots('SEA');
  assert.ok(spots.length >= 4);

  const longBreakfast = recommendAirportSpots(spots, {
    airportIata: 'SEA',
    gate: 'A5',
    freeMinutes: 45,
    mealWindow: 'breakfast',
  });
  assert.equal(longBreakfast[0].spot.name, 'Floret by Café Flora');
  assert.equal(longBreakfast[0].fits_time, true);

  const shortBreakfast = recommendAirportSpots(spots, {
    airportIata: 'SEA',
    gate: 'A5',
    freeMinutes: 20,
    mealWindow: 'breakfast',
  });
  assert.equal(shortBreakfast[0].spot.name, "McDonald's");
  assert.equal(shortBreakfast[0].fits_time, true);

  const lunch = recommendAirportSpots(spots, {
    airportIata: 'SEA',
    gate: 'A5',
    freeMinutes: 25,
    mealWindow: 'lunch',
  });
  assert.equal(lunch[0].spot.name, 'Capitol Hill Food Hall');
  assert.equal(
    lunch.some((r) => r.spot.name === "McDonald's"),
    false,
  );
});

test('computeFlightTimeline formats live arrival terminal, gate, baggage belt, and early ETA delta', () => {
  const tl = computeFlightTimeline(
    {
      carrier_code: 'DL',
      origin_iata: 'SEA',
      dest_iata: 'MSP',
      route_type: 'domestic',
      departure_at: '2026-12-10T13:45:00-08:00',
      arrival_at: '2026-12-10T19:11:00-06:00',
      terminal: 'Main',
      gate: null,
      bag_drop_area: null,
      boarding_zone: null,
      seat: '33F',
      cabin: 'Main',
      has_checked_bag: false,
      fast_track: {},
      pace: 'balanced',
      lounge_minutes: 0,
      transit_minutes: 30,
    },
    {
      nowIso: '2026-12-10T14:05:00-08:00',
      liveArrival: {
        terminal: '1',
        gate: 'F12',
        baggage_belt: '4',
        revised_arrival_at: '2026-12-10T18:57:00-06:00',
        runway_arrival_at: '2026-12-10T18:51:00-06:00',
        status: 'EnRoute',
        concourse_hint: 'Terminal 1 · Concourses C/D/F/G',
        fetched_at: '2026-12-10T22:05:00Z',
      },
    },
  );
  const arr = tl.milestones.find((m) => m.key === 'arrival');
  assert.equal(arr?.time, '18:57');
  assert.match(arr?.detail ?? '', /Terminal 1 · Gate F12 · Bag Belt 4 · 14m early \(sched 19:11\)/);
});
