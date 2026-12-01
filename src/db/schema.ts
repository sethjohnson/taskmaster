import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 3;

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
  ['openacp', 'OpenACP', 'work', 80],
  ['servers', 'Servers', 'work', 90],
  ['projects', 'Projects', 'work', 100],
];

function ensureTaskColumn(db: DatabaseSync, column: string, definition: string): void {
  const cols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`);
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

  // Normalize inbox pseudo-area to unassigned ('')
  db.exec("UPDATE tasks SET area = '' WHERE area = 'inbox'");
  // Normalize shopping -> errands with explicit list flag
  db.exec("UPDATE tasks SET is_list = 1 WHERE area IN ('errands', 'shopping')");
  db.exec("UPDATE tasks SET area = 'errands' WHERE area = 'shopping'");
  // Move repo component sub-areas out of top-level areas into component column
  db.exec(
    "UPDATE tasks SET component = area, area = 'projects' WHERE external_ref LIKE 'octocat/app#%' AND area != 'projects' AND area != ''",
  );
  db.exec(
    "UPDATE tasks SET area = 'projects' WHERE external_ref LIKE 'octocat/app#%' AND (area = '' OR area IS NULL)",
  );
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
  if (currentVersion < SCHEMA_VERSION) {
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(
      String(SCHEMA_VERSION),
      'schema_version',
    );
  }
}
