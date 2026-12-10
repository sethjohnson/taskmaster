import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getConfiguredAreas } from '../server/config.ts';

export const SCHEMA_VERSION = 11;

const MIGRATION_V1 = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  num INTEGER UNIQUE NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'local',
  external_ref TEXT UNIQUE,
  parent_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'triage',
  owner_type TEXT NOT NULL DEFAULT 'human',
  assignee TEXT,
  size TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  defer_at TEXT,
  planned_for TEXT,
  day_slot TEXT,
  deadline_at TEXT,
  rrule TEXT,
  recurrence_mode TEXT,
  done_when TEXT,
  links_json TEXT NOT NULL DEFAULT '[]',
  rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_area ON tasks(area);
CREATE INDEX IF NOT EXISTS idx_tasks_planned ON tasks(planned_for);
CREATE INDEX IF NOT EXISTS idx_tasks_deadline ON tasks(deadline_at);
CREATE INDEX IF NOT EXISTS idx_tasks_defer ON tasks(defer_at);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);

CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  checked INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checklist_task ON checklist_items(task_id, position);

CREATE TABLE IF NOT EXISTS dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  blocked_by_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, blocked_by_id),
  CHECK (task_id != blocked_by_id)
);

CREATE INDEX IF NOT EXISTS idx_deps_blocker ON dependencies(blocked_by_id);

CREATE TABLE IF NOT EXISTS agent_leases (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  session_id TEXT,
  workspace TEXT,
  branch TEXT,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leases_expires ON agent_leases(expires_at);

CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_task ON task_events(task_id, id);

CREATE TABLE IF NOT EXISTS sync_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS applied_mutations (
  client_mutation_id TEXT PRIMARY KEY,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_rules (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  matcher_json TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'review',
  secret_hash TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inbound_events (
  event_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'accepted',
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  actor TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '["read","write"]',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
`;

const MIGRATION_V2 = `
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT '',
  owner_type TEXT NOT NULL DEFAULT 'human',
  notes TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
`;

const MIGRATION_V3 = `
CREATE TABLE IF NOT EXISTS areas (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('life', 'work')),
  color TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ext_push_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  op TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ext_push_task ON ext_push_queue(task_id, next_attempt_at);

CREATE TABLE IF NOT EXISTS github_sync_cursor (
  repo TEXT PRIMARY KEY,
  last_synced_at TEXT NOT NULL
);
`;

const DEFAULT_AREAS: Array<[string, string, 'life' | 'work', number]> = [
  ['move', 'Move', 'life', 10],
  ['admin', 'Admin', 'life', 20],
  ['errands', 'Errands', 'life', 30],
  ['house', 'House', 'life', 40],
  ['travel', 'Travel', 'life', 50],
  ['health', 'Health', 'life', 60],
  ['dev', 'Dev', 'work', 70],
  ['servers', 'Servers', 'work', 80],
  ['projects', 'Projects', 'work', 90],
];

function ensureTaskColumn(db: DatabaseSync, column: string, definition: string): void {
  const cols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`);
  }
}

function ensureChecklistColumn(db: DatabaseSync, column: string, definition: string): void {
  const cols = db.prepare('PRAGMA table_info(checklist_items)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE checklist_items ADD COLUMN ${column} ${definition}`);
  }
}

function applyV4Migration(db: DatabaseSync): void {
  ensureChecklistColumn(db, 'kind', "TEXT NOT NULL DEFAULT 'step'");
  ensureChecklistColumn(db, 'options_json', 'TEXT');
  ensureChecklistColumn(db, 'selected_option', 'TEXT');
  ensureChecklistColumn(
    db,
    'when_decision_id',
    'TEXT REFERENCES checklist_items(id) ON DELETE CASCADE',
  );
  ensureChecklistColumn(db, 'when_option', 'TEXT');
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_checklist_when ON checklist_items(when_decision_id, when_option)',
  );
}

function applyV5Migration(db: DatabaseSync): void {
  ensureChecklistColumn(db, 'links_json', "TEXT NOT NULL DEFAULT '[]'");
}

function applyV6Migration(db: DatabaseSync): void {
  ensureChecklistColumn(db, 'auto_check_json', 'TEXT');
}

function applyV7Migration(db: DatabaseSync): void {
  ensureChecklistColumn(db, 'child_task_id', 'TEXT REFERENCES tasks(id) ON DELETE SET NULL');
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_checklist_child_task ON checklist_items(child_task_id) WHERE child_task_id IS NOT NULL',
  );
}

const MIGRATION_V8 = `
CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  gcal_event_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'confirmed',
  html_link TEXT,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  notes_json TEXT NOT NULL DEFAULT '[]',
  discrepancy_json TEXT,
  synced_at TEXT NOT NULL,
  UNIQUE(calendar_id, gcal_event_id)
);

CREATE INDEX IF NOT EXISTS idx_cal_events_start ON calendar_events(start_at);
`;

function applyV8Migration(db: DatabaseSync): void {
  db.exec(MIGRATION_V8);
}

const MIGRATION_V9 = `
CREATE TABLE IF NOT EXISTS flights (
  id TEXT PRIMARY KEY,
  flight_number TEXT NOT NULL,
  carrier_code TEXT NOT NULL,
  carrier_name TEXT NOT NULL DEFAULT '',
  origin_iata TEXT NOT NULL,
  origin_city TEXT NOT NULL DEFAULT '',
  dest_iata TEXT NOT NULL,
  dest_city TEXT NOT NULL DEFAULT '',
  route_type TEXT NOT NULL DEFAULT 'domestic',
  departure_at TEXT NOT NULL,
  arrival_at TEXT,
  terminal TEXT,
  gate TEXT,
  bag_drop_area TEXT,
  boarding_zone TEXT,
  seat TEXT,
  cabin TEXT,
  confirmation_code TEXT,
  e_ticket TEXT,
  has_checked_bag INTEGER NOT NULL DEFAULT 0,
  fast_track_json TEXT NOT NULL DEFAULT '{}',
  pace TEXT NOT NULL DEFAULT 'balanced',
  lounge_minutes INTEGER NOT NULL DEFAULT 0,
  transit_minutes INTEGER NOT NULL DEFAULT 30,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_flights_departure ON flights(departure_at);

CREATE TABLE IF NOT EXISTS flight_wave_cache (
  cache_key TEXT PRIMARY KEY,
  airport_iata TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  provider TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_flight_wave_expires ON flight_wave_cache(expires_at);
`;

function applyV9Migration(db: DatabaseSync): void {
  db.exec(MIGRATION_V9);
}

function ensureFlightColumn(db: DatabaseSync, column: string, definition: string): void {
  const cols = db.prepare('PRAGMA table_info(flights)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE flights ADD COLUMN ${column} ${definition}`);
  }
}

function applyV10Migration(db: DatabaseSync): void {
  ensureFlightColumn(db, 'departure_from', "TEXT NOT NULL DEFAULT 'home'");
  ensureFlightColumn(db, 'departure_from_label', 'TEXT');
  ensureFlightColumn(db, 'transport_mode', "TEXT NOT NULL DEFAULT 'rideshare'");
}

const MIGRATION_V11 = `
CREATE TABLE IF NOT EXISTS airport_spots (
  id TEXT PRIMARY KEY,
  airport_iata TEXT NOT NULL,
  name TEXT NOT NULL,
  concourse TEXT,
  gate_hint TEXT,
  meals_json TEXT NOT NULL DEFAULT '["any"]',
  min_minutes INTEGER NOT NULL DEFAULT 20,
  max_minutes INTEGER,
  pace TEXT NOT NULL DEFAULT 'medium',
  priority INTEGER NOT NULL DEFAULT 50,
  notes TEXT NOT NULL DEFAULT '',
  maps_query TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_airport_spots_iata ON airport_spots(airport_iata, priority DESC);
`;

const DEFAULT_AIRPORT_SPOTS: Array<{
  id: string;
  airport_iata: string;
  name: string;
  concourse: string;
  gate_hint: string;
  meals: string[];
  min_minutes: number;
  max_minutes: number | null;
  pace: string;
  priority: number;
  notes: string;
  maps_query: string;
}> = [
  {
    id: 'spot_sea_floret',
    airport_iata: 'SEA',
    name: 'Floret by Café Flora',
    concourse: 'A',
    gate_hint: 'Gate A1',
    meals: ['breakfast', 'lunch'],
    min_minutes: 35,
    max_minutes: null,
    pace: 'sitdown',
    priority: 95,
    notes: 'Favorite sit-down breakfast when you have enough time to wait.',
    maps_query: 'Floret by Cafe Flora Seattle-Tacoma International Airport',
  },
  {
    id: 'spot_sea_mcdonalds',
    airport_iata: 'SEA',
    name: "McDonald's",
    concourse: 'B',
    gate_hint: 'Concourse B / Central',
    meals: ['breakfast'],
    min_minutes: 12,
    max_minutes: 34,
    pace: 'fast',
    priority: 90,
    notes: 'Go-to quick breakfast when short on time.',
    maps_query: "McDonald's Seattle-Tacoma International Airport",
  },
  {
    id: 'spot_sea_caphill_hall',
    airport_iata: 'SEA',
    name: 'Capitol Hill Food Hall',
    concourse: 'A',
    gate_hint: 'Gate A5',
    meals: ['lunch', 'dinner'],
    min_minutes: 18,
    max_minutes: null,
    pace: 'fast',
    priority: 88,
    notes: 'Quick non-breakfast food hall right in Concourse A.',
    maps_query: 'Capitol Hill Food Hall Seattle-Tacoma International Airport',
  },
  {
    id: 'spot_sea_central_terminal',
    airport_iata: 'SEA',
    name: 'Central Terminal (Evergreens / BrewTop / Lucky Louie)',
    concourse: 'Central',
    gate_hint: 'Central Terminal',
    meals: ['lunch', 'dinner', 'drinks'],
    min_minutes: 22,
    max_minutes: null,
    pace: 'medium',
    priority: 82,
    notes: 'Tarmac views, food court options, and BrewTop Social upstairs.',
    maps_query: 'Central Terminal Seattle-Tacoma International Airport',
  },
  {
    id: 'spot_sea_africa_lounge',
    airport_iata: 'SEA',
    name: 'Africa Lounge',
    concourse: 'A',
    gate_hint: 'Gate A5',
    meals: ['lunch', 'dinner', 'drinks', 'coffee'],
    min_minutes: 30,
    max_minutes: null,
    pace: 'sitdown',
    priority: 76,
    notes: 'Relaxed bar, coffee, and Central African food near Gate A5.',
    maps_query: 'Africa Lounge Seattle-Tacoma International Airport',
  },
];

function applyV11Migration(db: DatabaseSync): void {
  db.exec(MIGRATION_V11);
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM airport_spots').get() as { cnt: number };
  if (countRow.cnt === 0) {
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT OR IGNORE INTO airport_spots (
        id, airport_iata, name, concourse, gate_hint, meals_json, min_minutes, max_minutes,
        pace, priority, notes, maps_query, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of DEFAULT_AIRPORT_SPOTS) {
      insert.run(
        s.id,
        s.airport_iata,
        s.name,
        s.concourse,
        s.gate_hint,
        JSON.stringify(s.meals),
        s.min_minutes,
        s.max_minutes,
        s.pace,
        s.priority,
        s.notes,
        s.maps_query,
        now,
        now,
      );
    }
  }
}

function applyV3Migration(db: DatabaseSync): void {
  db.exec(MIGRATION_V3);
  ensureTaskColumn(db, 'component', 'TEXT');
  ensureTaskColumn(db, 'is_list', 'INTEGER NOT NULL DEFAULT 0');
  ensureTaskColumn(db, 'ext_updated_at', 'TEXT');
  ensureTaskColumn(db, 'ext_snapshot_json', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_area_component ON tasks(area, component)');

  const insertArea = db.prepare(
    'INSERT OR IGNORE INTO areas (key, label, kind, sort) VALUES (?, ?, ?, ?)',
  );
  for (const [key, label, kind, sort] of DEFAULT_AREAS) {
    insertArea.run(key, label, kind, sort);
  }
  for (const [idx, extra] of getConfiguredAreas().entries()) {
    insertArea.run(extra.key, extra.label, extra.kind, extra.sort ?? 100 + idx * 10);
  }

  // Normalize inbox pseudo-area to unassigned ('')
  db.exec("UPDATE tasks SET area = '' WHERE area = 'inbox'");
  // Normalize shopping -> errands with explicit list flag
  db.exec("UPDATE tasks SET is_list = 1 WHERE area IN ('errands', 'shopping')");
  db.exec("UPDATE tasks SET area = 'errands' WHERE area = 'shopping'");
}

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  migrateDatabase(db);
  return db;
}

export function migrateDatabase(db: DatabaseSync): void {
  db.exec(MIGRATION_V1);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    | { value: string }
    | undefined;
  if (!row) {
    db.exec(MIGRATION_V2);
    applyV3Migration(db);
    applyV4Migration(db);
    applyV5Migration(db);
    applyV6Migration(db);
    applyV7Migration(db);
    applyV8Migration(db);
    applyV9Migration(db);
    applyV10Migration(db);
    applyV11Migration(db);
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(
      String(SCHEMA_VERSION),
    );
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('next_task_num', '1')").run();
    return;
  }
  const currentVersion = Number.parseInt(row.value, 10);
  if (currentVersion < 2) {
    db.exec(MIGRATION_V2);
  }
  if (currentVersion < 3) {
    applyV3Migration(db);
  }
  if (currentVersion < 4) {
    applyV4Migration(db);
  }
  if (currentVersion < 5) {
    applyV5Migration(db);
  }
  if (currentVersion < 6) {
    applyV6Migration(db);
  }
  if (currentVersion < 7) {
    applyV7Migration(db);
  }
  if (currentVersion < 8) {
    applyV8Migration(db);
  }
  if (currentVersion < 9) {
    applyV9Migration(db);
  }
  if (currentVersion < 10) {
    applyV10Migration(db);
  }
  if (currentVersion < 11) {
    applyV11Migration(db);
  }
  if (currentVersion < SCHEMA_VERSION) {
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(
      String(SCHEMA_VERSION),
      'schema_version',
    );
  }
}
