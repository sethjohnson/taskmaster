import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';
import {
  countVisibleChecklist,
  getVisibleChecklist,
  resolveEffectiveTaskFields,
} from '../src/shared/decisions.ts';
import { buildChecklistFromClassifierDecision } from '../src/adapters/gmail_intake.ts';
import { buildTaskBrief } from '../src/adapters/discord_sessions.ts';
import { enrichStepLinks, splitStepLabelWithLinks } from '../src/shared/stepLinks.ts';

test('branching decision checklist derives title/done_when and preserves shared + per-branch checkmarks', () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);

  const created = store.createTask({
    title: 'Resolve Acme $5/mo recurring gift (card ...1234)',
    done_when: 'Acme recurring gift is fixed or confirmed cancelled.',
    area: 'admin',
    status: 'ready',
    checklist: [
      {
        key: 'path',
        kind: 'decision',
        label: 'Decide: update payment or cancel',
        options: [
          {
            key: 'fix',
            label: 'Update payment',
            title: 'Fix Acme $5/mo recurring gift',
            done_when: 'Recurring $5/mo gift processes cleanly and receipt arrives.',
          },
          {
            key: 'cancel',
            label: 'Cancel gift',
            title: 'Cancel Acme $5/mo recurring gift',
            done_when: 'Recurring $5/mo gift is cancelled in portal or via support@acme.example.com.',
          },
        ],
      },
      { label: 'Sign in to Acme Donor Portal' },
      {
        label: 'Open Recurring Gifts and edit the $5.00/mo gift',
        when_decision_key: 'path',
        when_option: 'fix',
      },
      {
        label: 'Update billing ZIP to new zip (or swap to Visa ...5678)',
        when_decision_key: 'path',
        when_option: 'fix',
      },
      {
        label: 'Swipe left on $5.00 row in Virtuous and tap Cancel',
        when_decision_key: 'path',
        when_option: 'cancel',
      },
      {
        label: 'Confirm cancellation email arrives',
        when_decision_key: 'path',
        when_option: 'cancel',
      },
    ],
  });

  // Undecided: only decision + shared step visible, base neutral title & done_when
  assert.equal(created.checklist.length, 6);
  const undecidedVisible = getVisibleChecklist(created.checklist);
  assert.equal(undecidedVisible.length, 2);
  assert.deepEqual(countVisibleChecklist(created.checklist), {
    checked: 0,
    total: 2,
    pendingDecisions: 1,
    hasDecisions: true,
  });
  const eff0 = resolveEffectiveTaskFields(created);
  assert.equal(eff0.title, 'Resolve Acme $5/mo recurring gift (card ...1234)');
  assert.equal(eff0.done_when, 'Acme recurring gift is fixed or confirmed cancelled.');
  assert.equal(eff0.hasPendingDecision, true);

  // Check shared step ("Sign in to Acme Donor Portal") before picking path
  const decisionItem = created.checklist[0];
  const sharedStep = created.checklist[1];
  store.updateChecklistItem(sharedStep.id, { checked: true });

  // Pick 'cancel'
  store.updateChecklistItem(decisionItem.id, { selected_option: 'cancel', actor: 'owner' });
  const afterCancel = store.getTask(created.id);
  const cancelVisible = getVisibleChecklist(afterCancel.checklist);
  assert.equal(cancelVisible.length, 4); // decision + shared + 2 cancel steps
  assert.equal(cancelVisible[0].checked, true);
  assert.equal(cancelVisible[1].checked, true); // shared step stayed checked!
  assert.equal(resolveEffectiveTaskFields(afterCancel).title, 'Cancel Acme $5/mo recurring gift');
  assert.match(
    resolveEffectiveTaskFields(afterCancel).done_when ?? '',
    /cancelled in portal/,
  );

  // Check first cancel step
  store.updateChecklistItem(cancelVisible[2].id, { checked: true });

  // Change mind -> switch to 'fix'
  store.updateChecklistItem(decisionItem.id, { selected_option: 'fix', actor: 'owner' });
  const afterFix = store.getTask(created.id);
  const fixVisible = getVisibleChecklist(afterFix.checklist);
  assert.equal(fixVisible.length, 4); // decision + shared + 2 fix steps
  assert.equal(fixVisible[1].checked, true); // shared step STILL checked!
  assert.equal(fixVisible[2].checked, false); // fix step unchecked
  assert.equal(resolveEffectiveTaskFields(afterFix).title, 'Fix Acme $5/mo recurring gift');

  // Switch back to 'cancel' -> prior cancel step checkmark preserved!
  store.updateChecklistItem(decisionItem.id, { selected_option: 'cancel', actor: 'owner' });
  const backToCancel = store.getTask(created.id);
  const backVisible = getVisibleChecklist(backToCancel.checklist);
  assert.equal(backVisible[2].checked, true);

  // Reset to undecided -> reverts cleanly to neutral base title/done_when
  store.updateChecklistItem(decisionItem.id, { selected_option: null, actor: 'owner' });
  const resetTask = store.getTask(created.id);
  assert.equal(
    resolveEffectiveTaskFields(resetTask).title,
    'Resolve Acme $5/mo recurring gift (card ...1234)',
  );

  // Verify decision_changed audit events were recorded
  const events = store.getTaskEvents(created.id);
  const decisionEvents = events.filter((e) => e.event_type === 'decision_changed');
  assert.equal(decisionEvents.length, 4);
  assert.equal(decisionEvents[0].payload.from, null);
  assert.equal(decisionEvents[0].payload.to, 'cancel');

  // Reject invalid option key
  assert.throws(
    () => store.updateChecklistItem(decisionItem.id, { selected_option: 'invalid_key' }),
    /Unknown selected_option/,
  );

  db.close();
});

test('PATCH /api/tasks/:ref atomically replaces checklist tree and preserves IDs', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const token = store.createAuthToken('test', 'owner', ['read', 'write']).token;
  const { server, sse } = createApp({ store });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const task = store.createTask({
      title: 'Fix Acme gift',
      checklist: ['Contact card issuer to resolve the issue.'],
    });

    const patchRes = await fetch(`${baseUrl}/api/tasks/${task.num}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Resolve Acme $5/mo recurring gift',
        checklist: [
          {
            key: 'd1',
            kind: 'decision',
            label: 'Decide: update or cancel',
            selected_option: 'fix',
            options: [
              { key: 'fix', label: 'Update payment', title: 'Fix Acme gift' },
              { key: 'cancel', label: 'Cancel gift', title: 'Cancel Acme gift' },
            ],
          },
          { label: 'Sign in to portal', when_decision_key: 'd1', when_option: '*' },
          { label: 'Update ZIP', when_decision_key: 'd1', when_option: 'fix' },
        ],
      }),
    });
    assert.equal(patchRes.status, 200);
    const body = (await patchRes.json()) as { task: ReturnType<TaskStore['getTask']> };
    assert.equal(body.task.checklist.length, 3);
    assert.equal(body.task.checklist[0].selected_option, 'fix');
    assert.equal(body.task.checklist[1].when_option, '*');
    assert.equal(getVisibleChecklist(body.task.checklist).length, 3);

    const brief = buildTaskBrief(body.task);
    assert.match(brief, /\*\*Task #1: Fix Acme gift\*\*/);
    assert.match(brief, /\*\*Decision:\*\* Decide: update or cancel/);
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('gmail-intake builds decision checklist from classifier fork and recurrence resets decisions', () => {
  const built = buildChecklistFromClassifierDecision({
    checklist: ['Fallback step'],
    decision: {
      prompt: 'Decide: update payment or cancel',
      shared_steps: ['Sign in to Acme Donor Portal'],
      branches: [
        {
          key: 'fix',
          label: 'Update payment',
          title: 'Fix Acme gift',
          done_when: 'Receipt received',
          steps: ['Edit card ...1234'],
        },
        {
          key: 'cancel',
          label: 'Cancel gift',
          title: 'Cancel Acme gift',
          done_when: 'Cancellation confirmed',
          steps: ['Swipe left and tap Cancel'],
        },
      ],
    },
  });
  assert.equal(built.length, 4);
  assert.equal(typeof built[0], 'object');

  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const recurring = store.createTask({
    title: 'Monthly check',
    status: 'ready',
    planned_for: '2026-12-01',
    rrule: 'monthly',
    checklist: built,
  });
  const dec = recurring.checklist[0];
  store.updateChecklistItem(dec.id, { selected_option: 'fix' });
  const { next_occurrence } = store.completeTask(recurring.id, { status: 'done', actor: 'owner' });
  assert.ok(next_occurrence);
  const nextDec = next_occurrence!.checklist[0];
  assert.equal(nextDec.kind, 'decision');
  assert.equal(nextDec.selected_option, null);
  assert.equal(nextDec.checked, false);
  assert.notEqual(nextDec.id, dec.id);
  const nextBranchStep = next_occurrence!.checklist.find((i) => i.when_option === 'fix');
  assert.equal(nextBranchStep?.when_decision_id, nextDec.id);

  db.close();
});

test('checklist items persist per-step link chips across create, PATCH, recurrence, and Discord brief', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const token = store.createAuthToken('test', 'owner', ['read', 'write']).token;
  const { server, sse } = createApp({ store });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const created = store.createTask({
      title: 'Acme check',
      status: 'ready',
      planned_for: '2026-12-01',
      rrule: 'monthly',
      checklist: [
        {
          label: 'Sign in to Acme Donor Portal',
          links: [{ label: 'Acme Donor Portal', url: 'https://acme.donor.example.com/' }],
        },
        {
          label: 'Email support if locked',
          links: [{ label: 'Email support@acme.example.com', url: 'mailto:support@acme.example.com' }],
        },
      ],
    });

    assert.equal(created.checklist[0].links?.length, 1);
    assert.equal(created.checklist[0].links?.[0].label, 'Acme Donor Portal');
    assert.equal(created.checklist[1].links?.[0].kind, 'mailto');

    // Patch checklist item links directly via REST API
    const patchRes = await fetch(`${baseUrl}/api/checklists/${created.checklist[0].id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        links: [
          { label: 'Acme Donor Portal', url: 'https://acme.donor.example.com/' },
          { label: 'Acme Emails', url: 'https://mail.google.com/mail/#search/from%3Aacme.example.com' },
        ],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as { item: ReturnType<TaskStore['addChecklistItem']> };
    assert.equal(patched.item.links?.length, 2);
    assert.equal(patched.item.links?.[1].kind, 'gmail');

    // Discord brief includes per-step links
    const reloaded = store.getTask(created.id);
    const brief = buildTaskBrief(reloaded);
    assert.match(brief, /\[Acme Donor Portal\]\(https:\/\/acme\.donor\.example\.com\/\)/);

    // Recurrence preserves checklist item links
    const { next_occurrence } = store.completeTask(created.id, { status: 'done', actor: 'owner' });
    assert.ok(next_occurrence);
    assert.equal(next_occurrence!.checklist[0].links?.length, 2);
    assert.equal(next_occurrence!.checklist[1].links?.[0].url, 'mailto:support@acme.example.com');
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('splitStepLabelWithLinks embeds matching link labels inline and leaves unmatched links trailing', () => {
  const inline = splitStepLabelWithLinks(
    'Delete card ...1234 under Payment Methods (or email support@acme.example.com if locked)',
    [
      { label: 'support@acme.example.com', url: 'mailto:support@acme.example.com', kind: 'mailto' },
      { label: 'Portal Help', url: 'https://example.com/help', kind: 'url' },
    ],
  );
  assert.deepEqual(
    inline.segments.map((s) => (s.type === 'text' ? s.text : `[${s.text}]`)),
    [
      'Delete card ...1234 under Payment Methods (or email ',
      '[support@acme.example.com]',
      ' if locked)',
    ],
  );
  assert.equal(inline.trailingLinks.length, 1);
  assert.equal(inline.trailingLinks[0].label, 'Portal Help');

  // Word-boundary check: "mail" must not match inside "Gmail"
  const boundary = splitStepLabelWithLinks('Verify receipt arrives in Gmail', [
    { label: 'mail', url: 'https://mail.google.com/', kind: 'gmail' },
  ]);
  assert.equal(boundary.segments.length, 1);
  assert.equal(boundary.trailingLinks.length, 1);
});

test('enrichStepLinks auto-links bare domains, emails, and task links while ignoring code filenames', () => {
  const wfLinks = [
    { label: 'Open Email', url: 'https://mail.google.com/mail/#search/rfc822msgid%3Aabc', kind: 'gmail' as const },
    { label: 'Your new brokerage document is now available', url: 'https://www.wellsfargo.com', kind: 'url' as const },
    { label: 'Security Center', url: 'https://www.wellsfargoadvisors.com/disclosures/security.htm', kind: 'url' as const },
  ];

  // Bare web domains in #184: skips secondary /disclosures/security.htm and prefers root https://wellsfargoadvisors.com/
  const step1 = enrichStepLinks(
    'Sign on to wellsfargoadvisors.com or wellsfargo.com to view the document',
    undefined,
    wfLinks,
  );
  assert.deepEqual(
    step1.map((l) => [l.label, l.url]),
    [
      ['wellsfargoadvisors.com', 'https://wellsfargoadvisors.com/'],
      ['wellsfargo.com', 'https://www.wellsfargo.com'],
    ],
  );

  // Code filenames like dynamic-questions.js / formatter.test.js must NOT be turned into web links
  const codeStep = enrichStepLinks(
    'Tighten looksLikeActionableQuestions() in dynamic-questions.js and formatter.test.js',
    undefined,
    [],
  );
  assert.equal(codeStep.length, 0);

  // TaskStore.createTask automatically enriches plain string checklists from task.links + bare domains
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const created = store.createTask({
    title: 'Review Wells Fargo Advisors Verification',
    links: wfLinks,
    checklist: [
      'Sign on to wellsfargoadvisors.com or wellsfargo.com to view the document',
      'Log into email to confirm receipt',
    ],
  });
  assert.equal(created.checklist[0].links?.length, 2);
  assert.equal(created.checklist[1].links?.[0].kind, 'gmail');
  assert.equal(created.checklist[1].links?.[0].label, 'email');
  db.close();
});
