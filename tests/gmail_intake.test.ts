import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildClassifierPrompt,
  buildGmailPreviewUrl,
  classifyDeterministicSkip,
  detectCrossThreadResolution,
  extractReferenceTokens,
  findCandidateTasksForResolution,
  findRelevantTasksForClassifier,
  isCompletionSignalEmail,
  runGmailIntake,
  type ClassifierFn,
  type GmailIntakeApiDeps,
  type GmailIntakeMessageMeta,
  type TaskmasterClientDeps,
} from '../src/adapters/gmail_intake.ts';
import type { TaskView } from '../src/shared/types.ts';

function makeFakeTask(partial: Partial<TaskView> & { num: number; title: string }): TaskView {
  return {
    id: `tm_${partial.num}`,
    num: partial.num,
    source_kind: 'local',
    external_ref: partial.external_ref ?? null,
    ext_updated_at: null,
    ext_snapshot_json: null,
    parent_id: null,
    title: partial.title,
    notes: partial.notes ?? '',
    area: partial.area ?? 'admin',
    component: null,
    tags: [],
    is_list: false,
    status: partial.status ?? 'ready',
    owner_type: 'human',
    assignee: null,
    size: null,
    priority: 1,
    defer_at: null,
    planned_for: null,
    day_slot: null,
    deadline_at: partial.deadline_at ?? null,
    rrule: null,
    recurrence_mode: null,
    done_when: null,
    links: partial.links ?? [],
    rev: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    closed_at: null,
    checklist: [],
    blocked_by: [],
    blocking: [],
    lease: null,
    is_overdue: false,
    is_available: true,
  };
}

test('classifyDeterministicSkip filters OTPs, receipts, telemetry, and cold outreach while keeping real alerts', () => {
  assert.equal(
    classifyDeterministicSkip({
      from: 'Bitwarden <no-reply@bitwarden.com>',
      subject: 'Your Bitwarden Verification Code',
      snippet: 'Enter 005936',
      labelIds: ['INBOX'],
      hasUserSentReply: false,
    }),
    'otp_or_verification_code',
  );

  assert.equal(
    classifyDeterministicSkip({
      from: 'Alex Rivera <alex@outreach.example.com>',
      subject: 'code review contract with Anthropic',
      snippet: 'Based on your LinkedIn, I think you could be a strong fit.',
      labelIds: ['CATEGORY_PERSONAL'],
      hasUserSentReply: false,
    }),
    'cold_recruiter_outreach',
  );

  // Failed recurring payment MUST NOT be skipped
  assert.equal(
    classifyDeterministicSkip({
      from: 'Acme <support@acme.example.com>',
      subject: 'There was a problem with your recurring gift',
      snippet: 'When we attempted to process your recurring gift, we ran into an issue.',
      labelIds: ['INBOX'],
      hasUserSentReply: false,
    }),
    null,
  );

  // Steam Guard Authenticator removed MUST NOT be skipped
  assert.equal(
    classifyDeterministicSkip({
      from: 'Steam <noreply@steampowered.com>',
      subject: 'Steam Guard Mobile Authenticator removed',
      snippet: 'The Steam Guard Mobile Authenticator has been removed from your Steam account.',
      labelIds: ['CATEGORY_UPDATES'],
      hasUserSentReply: false,
    }),
    null,
  );
});

test('extractReferenceTokens and detectCrossThreadResolution resolve refunded Amazon returns', () => {
  const tokens = extractReferenceTokens(
    '[Important] Your Product Return Information',
    'Order ID: 123-4567890-1234567 Agreement Number: ABC1234567',
  );
  assert.deepEqual(tokens.sort(), ['amz:123-4567890-1234567', 'ref:ABC1234567']);

  const windowMsgs: GmailIntakeMessageMeta[] = [
    {
      id: 'm_ret',
      thread_id: 'th_ret',
      internal_date: '2026-11-13T21:10:16.000Z',
      date: 'Fri, 13 Nov 2026 21:10:16 +0000',
      from: 'no-reply@amazon.com',
      subject: '[Important] Your Product Return Information',
      label_ids: ['CATEGORY_UPDATES'],
      snippet: 'Order ID: 112-3398444-4580233',
    },
    {
      id: 'm_ref',
      thread_id: 'th_ref',
      internal_date: '2026-11-20T23:33:33.000Z',
      date: 'Fri, 20 Nov 2026 23:33:33 +0000',
      from: 'payments-messages@amazon.com',
      subject: 'Refund on order 112-3398444-4580233',
      label_ids: ['CATEGORY_UPDATES'],
      snippet: 'We processed your refund of $116.07 for your Order 112-3398444-4580233',
    },
  ];

  const resolved = detectCrossThreadResolution(
    Date.parse('2026-11-13T21:10:16.000Z'),
    ['amz:112-3398444-4580233'],
    'amazon.com',
    '[Important] Your Product Return Information',
    windowMsgs,
  );
  assert.equal(resolved, 'resolved_by_later_return_or_refund:m_ref');
});

test('buildGmailPreviewUrl formats rfc822msgid links compatible with EmailReaderModal', () => {
  const url = buildGmailPreviewUrl('<4WOBdjDARc@geopod-ismtpd-95>', 'Recurring gift');
  assert.equal(
    url,
    'https://mail.google.com/mail/#search/rfc822msgid%3A4WOBdjDARc%40geopod-ismtpd-95',
  );
});

test('runGmailIntake deduplicates linked tasks, collapses clusters, captures triage tasks, and stays idempotent on re-run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-gmail-intake-'));
  const statePath = path.join(tmpDir, 'state.json');
  const auditLogPath = path.join(tmpDir, 'audit.jsonl');

  try {
    const existingTasks: TaskView[] = [
      makeFakeTask({
        num: 67,
        title: 'Bilt Rewards (Apartment Rent AutoPay)',
        area: 'move',
        links: [
          {
            kind: 'gmail',
            label: 'Open Bilt Email',
            url: 'https://mail.google.com/mail/#search/rfc822msgid%3Abilt-msg-1%40sparkpost',
          },
        ],
      }),
    ];
    const createdPayloads: Array<Record<string, unknown>> = [];

    const fakeTm: TaskmasterClientDeps = {
      listAllTasks: async () => [...existingTasks],
      createTask: async (input) => {
        createdPayloads.push(input as unknown as Record<string, unknown>);
        const created = makeFakeTask({
          num: 200 + createdPayloads.length,
          title: input.title,
          area: input.area,
          status: input.status,
          external_ref: input.external_ref,
          deadline_at: input.deadline_at,
          links: input.links,
        });
        existingTasks.push(created);
        return created;
      },
    };

    const messages: GmailIntakeMessageMeta[] = [
      // Already linked via rfc822msgid in Task #67
      {
        id: 'm_bilt',
        thread_id: 'th_bilt',
        internal_date: '2026-11-30T10:00:00.000Z',
        date: 'Mon, 30 Nov 2026 10:00:00 +0000',
        from: 'Bilt <alerts@bilt.com>',
        subject: 'Rent alert requiring check',
        label_ids: ['INBOX'],
        snippet: 'Check your Bilt account',
      },
      // Older AppleCare warning (should be superseded by m_ac_cancel sharing ref:LAU6727104)
      {
        id: 'm_ac_warn',
        thread_id: 'th_ac_warn',
        internal_date: '2026-11-16T12:00:00.000Z',
        date: 'Mon, 16 Nov 2026 12:00:00 +0000',
        from: 'Apple <no_reply@email.apple.com>',
        subject: 'Problem with the AppleCare+ coverage for your device',
        label_ids: ['CATEGORY_UPDATES'],
        snippet: 'Billing Problem Agreement Number: LAU6727104 Apple Watch SE 3',
      },
      // Newer AppleCare cancellation
      {
        id: 'm_ac_cancel',
        thread_id: 'th_ac_cancel',
        internal_date: '2026-11-17T15:25:00.000Z',
        date: 'Tue, 17 Nov 2026 15:25:00 +0000',
        from: 'Apple <no_reply@email.apple.com>',
        subject: 'Your AppleCare+ plan has been canceled',
        label_ids: ['CATEGORY_UPDATES'],
        snippet: 'Cancellation Notice Agreement Number: LAU6727104 Apple Watch SE 3',
      },
    ];

    const fakeGmail: GmailIntakeApiDeps = {
      searchMessages: async ({ query }) => ({
        messages: query.includes('is:starred') ? [] : messages,
        next_page_token: null,
      }),
      getMessage: async () => {
        throw new Error('unexpected getMessage');
      },
      getThread: async ({ thread_id }) => {
        if (thread_id === 'th_bilt') {
          return {
            thread_id,
            messages: [
              {
                ...messages[0],
                rfc_message_id: '<bilt-msg-1@sparkpost>',
                body_text: 'Check your Bilt account',
              },
            ],
          };
        }
        return {
          thread_id,
          messages: [
            {
              ...messages[2],
              rfc_message_id: '<ac-cancel-1@email.apple.com>',
              body_text: 'Agreement Number: LAU6727104 canceled for non-payment.',
              body_html:
                '<p>Canceled.</p><a href="https://mysupport.apple.com/ plans">Manage Coverage</a>',
            },
          ],
        };
      },
    };

    const discordCalls: Array<{ thread: string; message: string; ping: boolean }> = [];
    const ntfyCalls: Array<{ title: string; message: string }> = [];

    const fakeClassifier: ClassifierFn = async () => ({
      actionable: true,
      skip_reason: null,
      duplicate_of_task_num: null,
      confidence: 0.94,
      urgency: 'urgent',
      title: 'Decide whether to reinstate canceled Apple Watch SE 3 AppleCare+',
      area: 'admin',
      planned_for: '2026-12-02',
      defer_at: null,
      deadline_at: null,
      priority: 2,
      notes: 'Plan LAU6727104 ($29.99/yr) for Apple Watch SE 3 was canceled Nov 17 due to billing failure.',
      done_when: 'Coverage reinstated via Apple Support or intentionally left canceled',
      checklist: ['Contact Apple Support with Agreement LAU6727104'],
    });

    const firstRun = await runGmailIntake({
      mode: 'backfill',
      lookbackDays: 35,
      nowIso: '2026-12-02T07:50:00.000Z',
      statePath,
      auditLogPath,
      gmail: fakeGmail,
      taskmaster: fakeTm,
      classifier: fakeClassifier,
      notifiers: {
        sendDiscord: async (payload) => {
          discordCalls.push(payload);
        },
        sendNtfy: async (payload) => {
          ntfyCalls.push(payload);
        },
      },
    });

    assert.equal(firstRun.duplicateSkips, 1);
    assert.equal(firstRun.resolvedSkips, 1);
    assert.equal(firstRun.llmEvaluated, 1);
    assert.equal(firstRun.capturedCount, 1);
    assert.equal(firstRun.urgentCount, 1);
    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0].status, 'triage');
    assert.equal(createdPayloads[0].owner_type, 'human');
    assert.equal(createdPayloads[0].external_ref, 'gmail:th_ac_cancel');
    assert.equal(createdPayloads[0].no_discord, true);
    assert.equal(discordCalls.length, 1);
    assert.equal(discordCalls[0].ping, true);
    assert.equal(ntfyCalls.length, 1);

    // Second run on identical mailbox should skip all 3 threads immediately as alreadySeenThreads
    const secondRun = await runGmailIntake({
      mode: 'poll',
      lookbackDays: 35,
      nowIso: '2026-12-02T08:20:00.000Z',
      statePath,
      auditLogPath,
      gmail: fakeGmail,
      taskmaster: fakeTm,
      classifier: async () => {
        throw new Error('Classifier should not be called on already-seen threads');
      },
    });
    assert.equal(secondRun.alreadySeenThreads, 3);
    assert.equal(secondRun.capturedCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isCompletionSignalEmail and findCandidateTasksForResolution match confirmations while ignoring OTPs and grab-bag lists', () => {
  const openTasks: TaskView[] = [
    makeFakeTask({
      num: 88,
      title: 'Apple Account & Apple Wallet',
      area: 'move',
      status: 'deferred',
      notes: '[Move week] Update Apple Media billing address + each card billing address inside Wallet.',
    }),
    makeFakeTask({
      num: 116,
      title: 'Other Retail & Digital Accounts (Wayfair, IKEA, Spotify, Steam)',
      area: 'move',
      status: 'deferred',
      notes: 'Delete old zip code from saved retail address books.',
    }),
    makeFakeTask({
      num: 188,
      title: 'Cancel Acme $5/mo recurring gift',
      area: 'admin',
      status: 'ready',
      done_when: 'Recurring $5/mo gift is cancelled in Virtuous Donor Portal',
    }),
    makeFakeTask({
      num: 190,
      title: 'Review & pay High Point HOA Nov 25 statement (#XN46322248)',
      area: 'house',
      status: 'triage',
    }),
  ];

  // Email verification OTP should NOT be treated as task completion
  assert.equal(
    isCompletionSignalEmail({
      from: 'Acme <support@acme.example.com>',
      subject: 'Acme | please verify your email',
      snippet: 'Please use the code below to verify your email. Verification Code 197388',
      detSkip: null,
      hasUserSentReply: false,
      hasLinkedOpenTask: false,
      hasSharedRefToken: false,
    }),
    false,
  );

  // Apple Account billing update SHOULD be a completion signal and match #88
  assert.equal(
    isCompletionSignalEmail({
      from: 'Apple <appleid@id.apple.com>',
      subject: 'Your Apple Account information has been updated.',
      snippet: 'The following changes to your Apple Account were made: Billing Information',
      detSkip: null,
      hasUserSentReply: false,
      hasLinkedOpenTask: false,
      hasSharedRefToken: false,
    }),
    true,
  );
  const appleCandidates = findCandidateTasksForResolution(
    {
      threadId: 'th_apple_upd',
      from: 'Apple <appleid@id.apple.com>',
      subject: 'Your Apple Account information has been updated.',
      snippet: 'Billing Information',
      refTokens: [],
    },
    openTasks,
  );
  assert.deepEqual(
    appleCandidates.map((c) => c.num),
    [88],
  );

  // Single Spotify PayPal receipt should NOT select grab-bag #116
  const spotifyCandidates = findCandidateTasksForResolution(
    {
      threadId: 'th_spotify',
      from: 'PayPal <service@paypal.com>',
      subject: 'Spotify USA Inc: $14.36 USD',
      snippet: 'You paid $14.36 USD to Spotify USA Inc',
      refTokens: [],
    },
    openTasks,
  );
  assert.equal(spotifyCandidates.length, 0);

  // Shared HOA reference token #XN46322248 matches #190
  const hoaRefs = extractReferenceTokens('Payment Confirmation [#XN46322248]', 'Thank you');
  assert.deepEqual(hoaRefs, ['ref:XN46322248']);
  const hoaCandidates = findCandidateTasksForResolution(
    {
      threadId: 'th_hoa_paid',
      from: 'The Management Trust <cs@managementtrust.com>',
      subject: 'Payment Confirmation [#XN46322248]',
      snippet: 'Thank you for your payment',
      refTokens: hoaRefs,
    },
    openTasks,
  );
  assert.equal(hoaCandidates[0]?.num, 190);
});

test('runGmailIntake marks open task tentatively done (in_review) with Proof Email link on confirmation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-gmail-res-test-'));
  try {
    const statePath = path.join(tmpDir, 'state.json');
    const auditLogPath = path.join(tmpDir, 'audit.jsonl');

    const openTask = makeFakeTask({
      num: 88,
      title: 'Apple Account & Apple Wallet',
      area: 'move',
      status: 'deferred',
      notes: 'Update Apple Media billing address.',
    });
    const tasks: TaskView[] = [openTask];
    const reviewsSubmitted: Array<{ ref: string; note?: string; proof: Record<string, unknown> }> = [];

    const fakeTm: TaskmasterClientDeps = {
      listAllTasks: async () => tasks,
      createTask: async () => {
        throw new Error('Should not create a new task for a completion confirmation');
      },
      updateTask: async (_ref, patch) => {
        if (patch.links) openTask.links = patch.links;
        return openTask;
      },
      submitTaskForReview: async (ref, input) => {
        reviewsSubmitted.push({ ref, note: input.note, proof: input.proof });
        openTask.status = 'in_review';
        return openTask;
      },
    };

    const msg: GmailIntakeMessageMeta = {
      id: 'm_apple_upd',
      thread_id: 'th_apple_upd',
      internal_date: '2026-12-03T13:14:06.000Z',
      date: 'Thu, 3 Dec 2026 13:14:06 +0000',
      from: 'Apple <appleid@id.apple.com>',
      subject: 'Your Apple Account information has been updated.',
      label_ids: ['INBOX'],
      snippet: 'Changes made to your Apple Account: Billing Information',
    };

    const fakeGmail: GmailIntakeApiDeps = {
      searchMessages: async () => ({ messages: [msg], next_page_token: null }),
      getMessage: async () => {
        throw new Error('unexpected getMessage');
      },
      getThread: async ({ thread_id }) => ({
        thread_id,
        messages: [
          {
            ...msg,
            rfc_message_id: '<apple-billing-upd@id.apple.com>',
            body_text: 'Changes to your Apple Account were made on December 3, 2026: Billing Information.',
          },
        ],
      }),
    };

    const discordCalls: Array<{ thread: string; message: string; ping: boolean }> = [];

    const summary = await runGmailIntake({
      mode: 'poll',
      lookbackDays: 4,
      nowIso: '2026-12-03T20:00:00.000Z',
      statePath,
      auditLogPath,
      gmail: fakeGmail,
      taskmaster: fakeTm,
      classifier: async () => {
        throw new Error('New-todo classifier should be bypassed once tentative completion matches');
      },
      resolutionClassifier: async ({ candidateNums }) => {
        assert.deepEqual(candidateNums, [88]);
        return {
          matches: [
            {
              task_num: 88,
              confidence: 0.93,
              resolution_note: 'Apple confirmed Apple Account Billing Information updated on Dec 3.',
            },
          ],
        };
      },
      notifiers: {
        sendDiscord: async (p) => {
          discordCalls.push(p);
        },
      },
    });

    assert.equal(summary.capturedCount, 0);
    assert.equal(summary.tentativeCompletedCount, 1);
    assert.equal(summary.tentativeCompleted[0].num, 88);
    assert.equal(reviewsSubmitted.length, 1);
    assert.equal(reviewsSubmitted[0].proof.previous_status, 'deferred');
    assert.equal(openTask.links[0]?.label, 'Proof Email');
    assert.equal(openTask.links[0]?.kind, 'gmail');
    assert.equal(discordCalls.length, 1);
    assert.equal(discordCalls[0].ping, false);
    assert.match(discordCalls[0].message, /tentatively done/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('findRelevantTasksForClassifier excludes same-date unrelated tasks while keeping real overlaps', () => {
  const tasks: TaskView[] = [
    makeFakeTask({
      num: 101,
      title: 'City Vet Clinic (Pet Checkup)',
      area: 'health',
      deadline_at: '2026-12-09',
      notes: '[Before Dec 9] Annual vaccines due Dec 9, 2026.',
    }),
    makeFakeTask({
      num: 99,
      title: 'MedSupply Reorder',
      area: 'health',
      notes: 'Order medical supplies from MedSupply.',
    }),
    makeFakeTask({
      num: 210,
      title: 'Appointment with Dr. Jordan Lee',
      area: 'health',
      deadline_at: '2026-12-09',
      notes: '123 Main St, Springfield',
    }),
  ];

  // Clinic reminder should NOT pull in the unrelated Dec 9 vet task (#101)
  const withoutClinicTask = findRelevantTasksForClassifier(
    {
      from: 'Appointment Reminders <reminders@clinic.example.com>',
      subject: 'Appointment Reminder for Dec 9',
      bodyOrSnippet:
        'Alex, This is a reminder that you have an appointment with Dr. Jordan Lee. Wednesday Dec 9 at 4:00 PM PST 123 Main St, Springfield',
      refTokens: [],
      nowMs: Date.parse('2026-12-07T13:00:00.000Z'),
    },
    tasks.filter((t) => t.num !== 210),
  );
  assert.deepEqual(withoutClinicTask, []);

  // When a Dr. Jordan Lee task DOES exist, it is returned (and #101 is still excluded)
  const withClinicTask = findRelevantTasksForClassifier(
    {
      from: 'Appointment Reminders <reminders@clinic.example.com>',
      subject: 'Appointment Reminder for Dec 9',
      bodyOrSnippet:
        'Alex, This is a reminder that you have an appointment with Dr. Jordan Lee. Wednesday Dec 9 at 4:00 PM PST 123 Main St, Springfield',
      refTokens: [],
      nowMs: Date.parse('2026-12-07T13:00:00.000Z'),
    },
    tasks,
  );
  assert.deepEqual(
    withClinicTask.map((t) => t.num),
    [210],
  );

  // Vendor-domain match still surfaces existing MedSupply task (#99)
  const medSupplyMatches = findRelevantTasksForClassifier(
    {
      from: 'MedSupply <supplies@medsupply.example.com>',
      subject: "It's time to reorder your supplies!",
      bodyOrSnippet: 'Log in to reorder medical supplies.',
      refTokens: [],
      nowMs: Date.parse('2026-12-07T13:00:00.000Z'),
    },
    tasks,
  );
  assert.deepEqual(
    medSupplyMatches.map((t) => t.num),
    [99],
  );
});

test('buildClassifierPrompt enforces strict grounding and omits hardcoded backfill entities', () => {
  const prompt = buildClassifierPrompt({
    nowIso: '2026-12-07T13:00:00.000Z',
    todayKey: '2026-12-07',
    travelSummary: '',
    existingTasksSummary: '',
    relatedTimeline: [],
    thread: {
      thread_id: 'th_clinic',
      messages: [
        {
          id: 'm_clinic',
          thread_id: 'th_clinic',
          internal_date: '2026-12-07T12:35:11.000Z',
          date: 'Mon, 07 Dec 2026 12:35:11 +0000',
          from: 'Appointment Reminders <reminders@clinic.example.com>',
          subject: 'Appointment Reminder for Dec 9',
          label_ids: ['INBOX'],
          snippet: 'Appointment with Dr. Jordan Lee on Dec 9 at 4:00 PM PST',
          rfc_message_id: '<clinic@clinic.example.com>',
          body_text: 'Alex, This is a reminder that you have an appointment with Dr. Jordan Lee.',
        },
      ],
    },
  });

  assert.match(prompt, /GROUNDING RULE \(STRICT\)/);
  assert.doesNotMatch(prompt, /City Vet|MedSupply|#101|#67/);
});
