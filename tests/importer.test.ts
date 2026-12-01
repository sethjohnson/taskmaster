import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { importChecklistMarkdown } from '../src/adapters/importer.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';

const SAMPLE_MD = `# Move Address-Change Checklist (Old City to New City)

## 1. Mail & Mortgage
| Status | Account / Institution | Priority / Deadline | Direct Action & Gmail Links | Notes & Verification Gotchas |
| :--- | :--- | :--- | :--- | :--- |
| \`Done\` | **Chase** | Done (Nov 30) | [Chase](https://secure.chase.com/) | Already updated. |
| \`Todo\` | **USPS Official Change of Address** | Before Dec 16 | [File USPS COA](https://moversguide.usps.com/) · [Open Digest Email](https://mail.google.com/mail/#search/from%3AUSPS) | File Permanent COA. |
| \`Waiting\` | **Maple Apartments** | By Dec 16 | [RentPortal](https://portal.example.com/) | Confirm deposit refund. |
| \`Todo\` | **Chewy Rx Autoship** | **Immediate** | [Chewy](https://www.chewy.com/) | Update card + new zip. |
`;

test('importChecklistMarkdown parses rows, links, parent project, and stays idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-import-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });

  try {
    const first = importChecklistMarkdown(store, SAMPLE_MD, {
      projectKey: 'move-test',
      area: 'admin',
    });
    assert.equal(first.created, 3);
    assert.equal(first.skipped_done, 1);
    assert.equal(first.project_task.title, 'Move Address-Change Checklist (Old City to New City)');

    // Second import is idempotent
    const second = importChecklistMarkdown(store, SAMPLE_MD, {
      projectKey: 'move-test',
      area: 'admin',
    });
    assert.equal(second.created, 0);
    assert.equal(second.unchanged, 3);

    const all = store.listTasks({ view: 'all' });
    const children = all.filter((t) => t.parent_id === first.project_task.id);
    assert.equal(children.length, 3);

    const usps = children.find((c) => c.title.includes('USPS'));
    assert.ok(usps);
    assert.equal(usps.status, 'deferred');
    assert.equal(usps.deadline_at, '2026-12-16');
    assert.equal(usps.links.length, 2);
    assert.equal(usps.links[0].kind, 'url');
    assert.equal(usps.links[1].kind, 'gmail');

    const chewy = children.find((c) => c.title.includes('Chewy'));
    assert.ok(chewy);
    assert.equal(chewy.status, 'ready');
    assert.equal(chewy.planned_for, '2026-12-01');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
