import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildTaskBrief, startDiscordSessionForTask } from '../src/adapters/discord_sessions.ts';
import {
  fetchMonarchContextForTask,
  formatMonarchFinancialSnapshot,
  isFinancialContextRelevant,
  type MonarchReaderDeps,
} from '../src/adapters/monarch.ts';
import { draftUnpackPlan, type UnpackDrafterFn } from '../src/adapters/unpack.ts';
import { openDatabase, SCHEMA_VERSION } from '../src/db/schema.ts';
import { ConflictError, TaskStore, ValidationError } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';
import type { TaskView } from '../src/shared/types.ts';

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-unpack-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  return { dir, db, store };
}

test('schema v7 migrates cleanly and enforces 1:1 unpack, depth cap, folding, and completion rollup', () => {
  const { db, store } = makeStore();
  const ver = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as {
    value: string;
  };
  assert.equal(Number(ver.value), SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 7);

  const nowIso = '2026-12-04T18:00:00.000Z';
  const parent = store.createTask(
    {
      title: 'Review Jordan Taylor CFP meeting summary',
      area: 'admin',
      status: 'ready',
      planned_for: '2026-12-04',
      notes: 'Meeting summary covering cash reserves, 401k/HSA rebalancing, and estate planning.',
      links: [
        { label: 'CFP Email', url: 'https://mail.google.com/mail/u/0/#search/rfc822msgid%3Acfp1', kind: 'gmail' },
        { label: 'LegalZoom', url: 'https://www.legalzoom.com/', kind: 'url' },
        { label: 'Trust and Will', url: 'https://trustandwill.com/', kind: 'url' },
      ],
      checklist: [
        { label: 'Understand emergency cash needs' },
        { label: 'Plan for portfolio design and rebalancing of 401k and HSA accounts' },
        {
          kind: 'decision',
          label: 'Choose estate provider',
          options: [
            { key: 'lz', label: 'LegalZoom' },
            { key: 'tw', label: 'Trust and Will' },
          ],
        },
      ],
    },
    nowIso,
  );

  const step2 = parent.checklist[1];
  const decisionStep = parent.checklist[2];

  // Decision items cannot be unpacked
  assert.throws(
    () => store.unpackChecklistItem(decisionStep.id, { mode: 'empty' }, null, nowIso),
    ValidationError,
  );

  // Unpack step 2 with a draft
  const { parent: updatedParent, child } = store.unpackChecklistItem(
    step2.id,
    { mode: 'ollama', detail_level: 'standard' },
    {
      guidance: 'Export current holdings before queuing trades.',
      done_when: 'Target allocation verified across 401k and HSA',
      links: [{ label: 'LegalZoom', url: 'https://www.legalzoom.com/', kind: 'url' }],
      checklist: [
        { kind: 'step', label: 'Export 401k holdings' },
        { kind: 'step', label: 'Check HSA investment mix' },
      ],
      detail_level: 'standard',
      model: 'qwen2.5:14b',
    },
    nowIso,
  );

  assert.equal(child.parent_id, parent.id);
  assert.equal(child.area, 'admin');
  assert.equal(child.planned_for, null);
  assert.equal(child.checklist.length, 2);
  assert.equal(child.done_when, 'Target allocation verified across 401k and HSA');
  // Inherits both draft link AND parent Gmail source link
  assert.ok(child.links.some((l) => l.kind === 'gmail'));
  assert.ok(child.links.some((l) => l.url === 'https://www.legalzoom.com/'));
  assert.equal(updatedParent.checklist[1].child_task_id, child.id);

  // Double-unpack returns ConflictError
  assert.throws(
    () => store.unpackChecklistItem(step2.id, { mode: 'empty' }, null, nowIso),
    ConflictError,
  );

  // Depth cap: cannot unpack a step on an already-unpacked child task
  assert.throws(
    () => store.unpackChecklistItem(child.checklist[0].id, { mode: 'empty' }, null, nowIso),
    ValidationError,
  );

  // Folding invariant: child stays hidden from Today AND Ready until planned_for/deadline_at is set
  const readyBefore = store.listTasks({ view: 'ready', now: nowIso });
  const todayBefore = store.listTasks({ view: 'today', now: nowIso });
  assert.ok(readyBefore.some((t) => t.id === parent.id));
  assert.ok(!readyBefore.some((t) => t.id === child.id));
  assert.ok(!todayBefore.some((t) => t.id === child.id));

  // Pulling child into Today surfaces it in both Today and Ready
  store.updateTask(child.id, { planned_for: '2026-12-04' }, nowIso);
  assert.ok(store.listTasks({ view: 'today', now: nowIso }).some((t) => t.id === child.id));
  assert.ok(store.listTasks({ view: 'ready', now: nowIso }).some((t) => t.id === child.id));

  // Folding out of Today hides it again cleanly
  store.updateTask(child.id, { planned_for: null, day_slot: null }, nowIso);
  assert.ok(!store.listTasks({ view: 'today', now: nowIso }).some((t) => t.id === child.id));
  assert.ok(!store.listTasks({ view: 'ready', now: nowIso }).some((t) => t.id === child.id));

  // Replacing parent checklist preserves child_task_id by item id
  const afterReplace = store.updateTask(
    parent.id,
    {
      checklist: updatedParent.checklist.map((c) => ({
        id: c.id,
        label: c.label,
        checked: c.checked,
        kind: c.kind,
        options: c.options,
      })),
    },
    nowIso,
  );
  assert.equal(afterReplace.checklist[1].child_task_id, child.id);

  // Completing child auto-checks parent checklist slot; reopening unchecks it
  store.completeTask(child.id, { status: 'done', actor: 'human' }, nowIso);
  assert.equal(store.getTask(parent.id, nowIso).checklist[1].checked, true);

  store.updateTask(child.id, { status: 'ready', title: 'Rebalance 401k and HSA accounts' }, nowIso);
  const syncedParent = store.getTask(parent.id, nowIso);
  assert.equal(syncedParent.checklist[1].checked, false);
  assert.equal(syncedParent.checklist[1].label, 'Rebalance 401k and HSA accounts');

  // Discord brief includes parent context for child tasks
  const brief = buildTaskBrief(store.getTask(child.id, nowIso), undefined, syncedParent);
  assert.match(brief, /Sub-task of #1:/);
  assert.match(brief, /Parent Context \(#1 Review Jordan Taylor CFP meeting summary\)/);
});

test('foldBackChildTask merges notes/steps/links back into parent and deletes child cleanly', () => {
  const { store } = makeStore();
  const nowIso = '2026-12-04T18:00:00.000Z';
  const parent = store.createTask(
    {
      title: 'Plan house setup',
      status: 'ready',
      notes: 'Base notes.',
      checklist: ['Set up estate documents'],
    },
    nowIso,
  );

  const { child } = store.unpackChecklistItem(
    parent.checklist[0].id,
    { mode: 'empty' },
    {
      guidance: 'Compare Trust & Will against local attorney quotes.',
      done_when: 'Will signed',
      links: [{ label: 'Trust and Will', url: 'https://trustandwill.com/', kind: 'url' }],
      checklist: [
        { kind: 'step', label: 'Gather deed and IDs' },
        { kind: 'step', label: 'Verify 401k beneficiaries', checked: true },
      ],
      detail_level: 'standard',
    },
    nowIso,
  );

  const folded = store.foldBackChildTask(child.id, { preserve_notes: true }, nowIso);
  assert.equal(folded.deleted_child_id, child.id);
  assert.equal(folded.parent.checklist[0].child_task_id, undefined);
  assert.equal(folded.parent.checklist[0].links?.[0]?.url, 'https://trustandwill.com/');
  assert.match(folded.parent.notes, /Folded from #2: Set up estate documents/);
  assert.match(folded.parent.notes, /Gather deed and IDs/);
  assert.doesNotMatch(folded.parent.notes, /Verify 401k beneficiaries/);
  assert.throws(() => store.getTask(child.id));
});

test('completing a parent task supports detach and close cascade modes for open children', () => {
  const { store } = makeStore();
  const nowIso = '2026-12-04T18:00:00.000Z';

  // Detach mode
  const p1 = store.createTask({ title: 'Parent Detach', status: 'ready', checklist: ['Sub A'] }, nowIso);
  const { child: c1 } = store.unpackChecklistItem(p1.checklist[0].id, { mode: 'empty' }, null, nowIso);
  store.completeTask(p1.id, { status: 'done', cascade_children: 'detach' }, nowIso);
  const c1After = store.getTask(c1.id, nowIso);
  assert.equal(c1After.parent_id, null);
  assert.equal(c1After.status, 'ready');
  assert.ok(store.listTasks({ view: 'ready', now: nowIso }).some((t) => t.id === c1.id));

  // Cascade close mode
  const p2 = store.createTask({ title: 'Parent Cascade', status: 'ready', checklist: ['Sub B'] }, nowIso);
  const { child: c2 } = store.unpackChecklistItem(p2.checklist[0].id, { mode: 'empty' }, null, nowIso);
  store.completeTask(p2.id, { status: 'done', cascade_children: 'close' }, nowIso);
  const c2After = store.getTask(c2.id, nowIso);
  assert.equal(c2After.status, 'done');
});

test('draftUnpackPlan allowlists parent links, uses Gmail excerpt when available, and HTTP unpack/replan/fold routes work end-to-end', async () => {
  const { store } = makeStore();
  const { token } = store.createAuthToken('unpack-api-test', 'owner', ['read', 'write']);

  let seenPrompt = '';
  const mockDrafter: UnpackDrafterFn = async ({ prompt, detailLevel }) => {
    seenPrompt = prompt;
    return {
      model: 'mock-qwen2.5:14b',
      output: {
        guidance: `Drafted at ${detailLevel} level.`,
        done_when: 'Estate path chosen and beneficiaries verified',
        inherited_link_urls: [
          'https://trustandwill.com/',
          'https://hallucinated-url.example.com/', // must be stripped!
        ],
        steps: [
          {
            kind: 'decision',
            label: 'Pick estate planning path',
            options: [
              { key: 'trust_will', label: 'Trust & Will' },
              { key: 'attorney', label: 'Local Attorney' },
            ],
          },
          { kind: 'step', label: 'Verify 401k and HSA beneficiaries' },
        ],
      },
    };
  };

  const { server, sse } = createApp({
    store,
    unpackDrafter: mockDrafter,
    monarchReader: {
      callTool: async () => ({ content: [{ text: JSON.stringify({ accounts: [] }) }] }),
    },
    gmailReader: {
      searchMessages: async () => ({
        messages: [
          {
            id: 'msg1',
            thread_id: 'th1',
            subject: 'CFP Meeting Summary',
            from: 'Jordan Taylor <jordan@example.com>',
            date: '2026-12-03',
            snippet: 'Consider LegalZoom or Trust and Will',
          },
        ],
      }),
      getMessage: async () => ({
        id: 'msg1',
        thread_id: 'th1',
        subject: 'CFP Meeting Summary',
        from: 'Jordan Taylor <jordan@example.com>',
        date: '2026-12-03',
        snippet: 'Consider LegalZoom or Trust and Will',
        body_text: 'Consider LegalZoom or Trust and Will for estate documents.',
      }),
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  try {
    const parent = store.createTask({
      title: 'Review Jordan Taylor CFP meeting summary',
      status: 'ready',
      links: [
        { label: 'CFP Email', url: 'https://mail.google.com/mail/u/0/#search/rfc822msgid%3Aabc', kind: 'gmail' },
        { label: 'Trust and Will', url: 'https://trustandwill.com/', kind: 'url' },
      ],
      checklist: ['Consider estate planning needs and documentation'],
    });

    // Direct adapter unit verification
    const directDraft = await draftUnpackPlan({
      stepLabel: parent.checklist[0].label,
      parent,
      options: {
        detailLevel: 'detailed',
        drafter: mockDrafter,
        includeGmailContext: false,
        includeMonarchContext: false,
      },
    });
    assert.equal(directDraft.links.length, 1);
    assert.equal(directDraft.links[0].url, 'https://trustandwill.com/');
    assert.equal(directDraft.checklist[0].kind, 'decision');

    // HTTP POST /api/checklists/:id/unpack
    const unpackRes = await fetch(
      `${baseUrl}/api/checklists/${encodeURIComponent(parent.checklist[0].id)}/unpack`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ mode: 'ollama', detail_level: 'standard' }),
      },
    );
    assert.equal(unpackRes.status, 201);
    const unpacked = (await unpackRes.json()) as {
      parent: TaskView;
      child: TaskView;
      draft_meta: { used_gmail_context: boolean; model: string };
    };
    assert.equal(unpacked.child.parent_id, parent.id);
    assert.equal(unpacked.draft_meta.used_gmail_context, true);
    assert.match(seenPrompt, /Consider LegalZoom or Trust and Will/);
    assert.equal(unpacked.child.checklist.length, 2);
    assert.equal(unpacked.child.checklist[0].kind, 'decision');

    // HTTP POST /api/tasks/:ref/replan
    const replanRes = await fetch(
      `${baseUrl}/api/tasks/${encodeURIComponent(unpacked.child.id)}/replan`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ detail_level: 'light', replace_checklist: true }),
      },
    );
    assert.equal(replanRes.status, 200);
    const replanned = (await replanRes.json()) as { task: TaskView };
    assert.match(replanned.task.notes, /Drafted at light level/);

    // HTTP POST /api/tasks/:ref/fold-back
    const foldRes = await fetch(
      `${baseUrl}/api/tasks/${encodeURIComponent(unpacked.child.id)}/fold-back`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ preserve_notes: true }),
      },
    );
    assert.equal(foldRes.status, 200);
    const folded = (await foldRes.json()) as { parent: TaskView; deleted_child_id: string };
    assert.equal(folded.deleted_child_id, unpacked.child.id);
    assert.equal(folded.parent.checklist[0].child_task_id, undefined);
  } finally {
    sse.stop();
    server.close();
  }
});

test('Monarch adapter skips non-financial tasks, formats net cash & holdings, and injects into unpack and Discord briefs', async () => {
  assert.equal(isFinancialContextRelevant('Fix squeaky garage door hinge'), false);
  assert.equal(isFinancialContextRelevant('Plan for portfolio design and rebalancing of 401k and HSA accounts'), true);

  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const mockMonarch: MonarchReaderDeps = {
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (name === 'GetAccounts') {
        return {
          content: [
            {
              text: JSON.stringify({
                accounts: [
                  { name: 'Savings Account (...1234)', type: 'Savings', balance: 58000, institution: 'Ally Bank' },
                  { name: 'CREDIT CARD (...5678)', type: 'Credit Card', balance: -4500, institution: 'Chase' },
                  { name: '401(k) Savings Plan (...9999)', type: '401k', balance: 210000, institution: 'Vanguard' },
                  { name: 'HSA Account (...4321)', type: 'HSA', balance: 14000, institution: 'HealthEquity' },
                ],
              }),
            },
          ],
        };
      }
      if (name === 'GetInvestments') {
        return {
          content: [
            {
              text: JSON.stringify({
                investments: [
                  {
                    ticker: 'VTI',
                    security_type: 'etf',
                    value: 150000,
                    account_holdings: [
                      { account_name: '401(k) Savings Plan (...9999)', value: 150000 },
                    ],
                  },
                  {
                    ticker: 'VXUS',
                    security_type: 'etf',
                    value: 60000,
                    account_holdings: [
                      { account_name: '401(k) Savings Plan (...9999)', value: 60000 },
                    ],
                  },
                ],
              }),
            },
          ],
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
  };

  // Non-financial task never touches Monarch
  const nonFin = await fetchMonarchContextForTask({
    task: { title: 'Replace kitchen faucet aerator', notes: '', area: 'house', checklist: [] },
    deps: mockMonarch,
  });
  assert.equal(nonFin, null);
  assert.equal(calls.length, 0);

  // Financial task fetches Accounts + Investments and computes Net Cash After Paying Cards
  const { store } = makeStore();
  const parent = store.createTask({
    title: 'Review CFP meeting summary',
    area: 'admin',
    status: 'ready',
    checklist: ['Plan for portfolio design and rebalancing of 401k and HSA accounts'],
  });

  let capturedPrompt = '';
  const draft = await draftUnpackPlan({
    stepLabel: parent.checklist[0].label,
    parent,
    options: {
      detailLevel: 'standard',
      includeGmailContext: false,
      monarchReader: mockMonarch,
      drafter: async ({ prompt }) => {
        capturedPrompt = prompt;
        return {
          model: 'mock-carbon',
          output: {
            guidance: 'Net cash after Chase card is $53,500; 401(k) is 71.4% VTI / 28.6% VXUS.',
            done_when: '401(k) and HSA targets confirmed',
            inherited_link_urls: [],
            steps: [
              { kind: 'step', label: 'Pay $4,500 Chase card balance' },
              { kind: 'step', label: 'Review VTI/VXUS split in Vanguard 401(k)' },
            ],
          },
        };
      },
    },
  });

  assert.equal(draft.used_monarch_context, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'GetAccounts');
  assert.equal(calls[0].args.intent, 'financial_planning');
  assert.equal(calls[1].name, 'GetInvestments');
  assert.match(capturedPrompt, /LIVE MONARCH FINANCIAL SNAPSHOT/);
  assert.match(capturedPrompt, /Net Cash After Paying Cards: \$53,500\.00/);
  assert.match(capturedPrompt, /VTI \(etf\): \$150,000\.00 \(71\.4%\)/);

  // Compact formatter omits investment holdings for concise Discord briefs
  const compact = formatMonarchFinancialSnapshot({
    accounts: [
      { name: 'Savings (...1234)', type: 'Savings', balance: 58000, institution: 'Ally Bank' },
      { name: 'Card (...5678)', type: 'Credit Card', balance: -4500, institution: 'Chase' },
    ],
    asOfDate: '2026-12-04',
    mode: 'compact',
  });
  assert.match(compact, /Net Cash After Paying Cards: \$53,500\.00/);

  // Discord agent handoff automatically includes compact Monarch context for financial tasks
  let sentBrief = '';
  await startDiscordSessionForTask(
    store,
    parent.id,
    { actor: 'owner' },
    {
      monarchReader: mockMonarch,
      callDaemon: async (payload) => {
        sentBrief = String(payload.brief ?? '');
        return { ok: true, threadId: 'th_fin', sessionId: 'sess_fin' };
      },
    },
  );
  assert.match(sentBrief, /Live Monarch Financial Context \(read-only\)/);
  assert.match(sentBrief, /Net Cash After Paying Cards: \$53,500\.00/);
});

