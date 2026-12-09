import { generateId, NotFoundError, ValidationError, type TaskStore } from '../db/store.ts';
import { getOwnerActor } from '../server/config.ts';
import { toLocalDateKey } from '../shared/dates.ts';
import type { OwnerType, TaskTemplate, TaskView, TemplateItemSpec } from '../shared/types.ts';

interface RawTemplateRow {
  id: string;
  name: string;
  area: string;
  owner_type: string;
  notes: string;
  items_json: string;
  created_at: string;
}

function mapTemplateRow(row: RawTemplateRow): TaskTemplate {
  return {
    id: row.id,
    name: row.name,
    area: row.area,
    owner_type: row.owner_type as OwnerType,
    notes: row.notes,
    items: JSON.parse(row.items_json) as TemplateItemSpec[],
    created_at: row.created_at,
  };
}

function addDays(baseDateKey: string, offsetDays: number | null | undefined): string | null {
  if (offsetDays === null || offsetDays === undefined) return null;
  const d = new Date(`${baseDateKey}T00:00:00`);
  d.setDate(d.getDate() + offsetDays);
  return toLocalDateKey(d);
}

export function listTemplates(store: TaskStore): TaskTemplate[] {
  const rows = store.db
    .prepare('SELECT * FROM templates ORDER BY created_at DESC')
    .all() as unknown as RawTemplateRow[];
  return rows.map(mapTemplateRow);
}

export function createTemplate(
  store: TaskStore,
  input: {
    name: string;
    area?: string;
    owner_type?: OwnerType;
    notes?: string;
    items: TemplateItemSpec[];
  },
): TaskTemplate {
  if (!input.name?.trim()) throw new ValidationError('Template name is required');
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new ValidationError('Template requires at least one item');
  }
  const id = generateId('tpl');
  const nowIso = new Date().toISOString();
  store.db
    .prepare(
      'INSERT INTO templates (id, name, area, owner_type, notes, items_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      input.name.trim(),
      input.area?.trim() || 'inbox',
      input.owner_type ?? 'human',
      input.notes ?? '',
      JSON.stringify(input.items),
      nowIso,
    );
  const row = store.db
    .prepare('SELECT * FROM templates WHERE id = ?')
    .get(id) as unknown as RawTemplateRow;
  return mapTemplateRow(row);
}

export function deleteTemplate(store: TaskStore, id: string): { deleted: true } {
  const res = store.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
  if (res.changes === 0) throw new NotFoundError(`Template ${id} not found`);
  return { deleted: true };
}

export function instantiateTemplate(
  store: TaskStore,
  templateId: string,
  options?: { anchor_date?: string; area_override?: string; actor?: string },
): TaskView[] {
  const row = store.db
    .prepare('SELECT * FROM templates WHERE id = ?')
    .get(templateId) as unknown as RawTemplateRow | undefined;
  if (!row) throw new NotFoundError(`Template ${templateId} not found`);

  const tpl = mapTemplateRow(row);
  const anchor = options?.anchor_date || toLocalDateKey();
  const area = options?.area_override?.trim() || tpl.area;
  const created: TaskView[] = [];

  for (const item of tpl.items) {
    const deferAt = addDays(anchor, item.defer_offset_days);
    const plannedFor = addDays(anchor, item.planned_offset_days);
    const deadlineAt = addDays(anchor, item.deadline_offset_days);
    const task = store.createTask({
      title: item.title,
      area,
      owner_type: item.owner_type ?? tpl.owner_type,
      notes: tpl.notes,
      status: deferAt && deferAt > toLocalDateKey() ? 'deferred' : 'ready',
      defer_at: deferAt,
      planned_for: plannedFor,
      deadline_at: deadlineAt,
      checklist: item.checklist ?? [],
      actor: options?.actor ?? getOwnerActor(),
    });
    created.push(task);
  }

  return created;
}
