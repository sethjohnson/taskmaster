import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  crossCheckEmailEventWithCalendar,
  syncGoogleCalendar,
  type CalendarClientDeps,
} from '../src/adapters/calendar.ts';
import {
  runGmailIntake,
  type GmailIntakeApiDeps,
  type GmailIntakeMessageMeta,
  type TaskmasterClientDeps,
} from '../src/adapters/gmail_intake.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';
import type { CalendarEventRecord, TaskView } from '../src/shared/types.ts';

test('syncGoogleCalendar upserts events, prunes removed events in window, and preserves attachments', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);

  const client: CalendarClientDeps = {
    listEvents: async () => [
      {
        id: 'ev_jordan',
        summary: 'Jordan',
        start: { dateTime: '2026-12-09T16:00:00-08:00' },
        end: { dateTime: '2026-12-09T17:00:00-08:00' },
        status: 'confirmed',
        htmlLink: 'https://calendar.google.com/event?eid=ev_jordan',
      },
      {
        id: 'ev_flight',
        summary: 'Flight to Denver (UA 123)',
        location: 'Airport DEN',
        start: { dateTime: '2026-12-10T13:45:00-08:00' },
        end: { dateTime: '2026-12-10T19:00:00-08:00' },
        status: 'confirmed',
      },
    ],
  };

  const first = await syncGoogleCalendar(store, {
    calendarIds: ['primary'],
    nowIso: '2026-12-07T14:00:00.000Z',
    client,
  });
  assert.equal(first.synced, 2);
  assert.equal(first.removed, 0);

  const jordanId = 'cal:primary:ev_jordan';
  store.attachToCalendarEvent(jordanId, {
    link: { label: 'Reminder Email', url: 'https://mail.google.com/mail/#search/jordan', kind: 'gmail' },
    note: 'Email lists location: 123 Main St, Springfield',
  });

  // Re-sync with ev_flight removed: ev_flight is pruned, ev_jordan keeps its attachment & note
  const second = await syncGoogleCalendar(store, {
    calendarIds: ['primary'],
    nowIso: '2026-12-07T14:30:00.000Z',
    client: {
      listEvents: async () => [
        {
          id: 'ev_jordan',
          summary: 'Jordan',
          start: { dateTime: '2026-12-09T16:00:00-08:00' },
          end: { dateTime: '2026-12-09T17:00:00-08:00' },
          status: 'confirmed',
          htmlLink: 'https://calendar.google.com/event?eid=ev_jordan',
        },
      ],
    },
  });
  assert.equal(second.synced, 1);
  assert.equal(second.removed, 1);

  const events = store.listCalendarEvents({ from: '2026-12-07', to: '2026-12-15' });
  assert.equal(events.length, 1);
  assert.equal(events[0].attachments.length, 1);
  assert.equal(events[0].notes.length, 1);
});

test('crossCheckEmailEventWithCalendar handles matched_ok with soft location note, mismatches, and missing events', () => {
  const calendarEvents: CalendarEventRecord[] = [
    {
      id: 'cal:primary:ev_jordan',
      calendar_id: 'primary',
      gcal_event_id: 'ev_jordan',
      summary: 'Jordan',
      description: '',
      location: '',
      start_at: '2026-12-09T16:00:00-08:00',
      end_at: '2026-12-09T17:00:00-08:00',
      all_day: false,
      status: 'confirmed',
      html_link: 'https://calendar.google.com/event?eid=ev_jordan',
      attachments: [],
      notes: [],
      discrepancy: null,
      synced_at: '2026-12-07T14:00:00.000Z',
    },
  ];

  // Exact match on time + provider -> matched_ok with soft location note (not a discrepancy)
  const okRes = crossCheckEmailEventWithCalendar(
    {
      title: 'Appointment with Dr. Jordan Lee',
      date: '2026-12-09',
      start_time: '16:00',
      location: '123 Main St, Springfield',
      provider: 'Dr. Jordan Lee',
      is_cancellation: false,
      requires_action: false,
    },
    calendarEvents,
  );
  assert.equal(okRes.outcome, 'matched_ok');
  assert.equal(okRes.event?.id, 'cal:primary:ev_jordan');
  assert.match(okRes.locationNote ?? '', /123 Main St/);

  // Time mismatch -> matched_mismatch
  const timeMismatch = crossCheckEmailEventWithCalendar(
    {
      title: 'Appointment with Dr. Jordan Lee',
      date: '2026-12-09',
      start_time: '15:00',
      provider: 'Dr. Jordan Lee',
      is_cancellation: false,
      requires_action: false,
    },
    calendarEvents,
  );
  assert.equal(timeMismatch.outcome, 'matched_mismatch');
  assert.equal(timeMismatch.discrepancy?.kind, 'time_mismatch');

  // Cancellation mismatch -> matched_mismatch
  const cancelMismatch = crossCheckEmailEventWithCalendar(
    {
      title: 'Appointment with Dr. Jordan Lee',
      date: '2026-12-09',
      start_time: '16:00',
      provider: 'Dr. Jordan Lee',
      is_cancellation: true,
      requires_action: false,
    },
    calendarEvents,
  );
  assert.equal(cancelMismatch.outcome, 'matched_mismatch');
  assert.equal(cancelMismatch.discrepancy?.kind, 'cancelled');

  // Unrelated event not on calendar -> missing_event
  const missing = crossCheckEmailEventWithCalendar(
    {
      title: 'Dentist cleaning with Dr. Patel',
      date: '2026-12-12',
      start_time: '10:30',
      provider: 'Dr. Patel',
      is_cancellation: false,
      requires_action: false,
    },
    calendarEvents,
  );
  assert.equal(missing.outcome, 'missing_event');
});

test('runGmailIntake attaches matching reminder to calendar event without creating a duplicate task', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cal-intake-'));
  try {
    const db = openDatabase(':memory:');
    const store = new TaskStore(db);
    store.upsertCalendarEvents([
      {
        calendar_id: 'primary',
        gcal_event_id: 'ev_jordan',
        summary: 'Jordan',
        start_at: '2026-12-09T16:00:00-08:00',
        end_at: '2026-12-09T17:00:00-08:00',
        all_day: false,
        status: 'confirmed',
        html_link: 'https://calendar.google.com/event?eid=ev_jordan',
      },
    ]);

    const createdTasks: TaskView[] = [];
    const fakeTm: TaskmasterClientDeps = {
      listAllTasks: async () => createdTasks,
      createTask: async (input) => {
        const created = store.createTask(input);
        createdTasks.push(created);
        return created;
      },
      listCalendarEvents: async (opts) => store.listCalendarEvents(opts),
      attachToCalendarEvent: async (id, input) => store.attachToCalendarEvent(id, input),
    };

    const msg: GmailIntakeMessageMeta = {
      id: 'm_jordan',
      thread_id: 'th_jordan',
      internal_date: '2026-12-07T12:35:11.000Z',
      date: 'Mon, 07 Dec 2026 12:35:11 +0000',
      from: 'Appointment Reminders <reminders@clinic.example.com>',
      subject: 'Appointment Reminder for Dec 9',
      label_ids: ['INBOX'],
      snippet: 'Appointment with Dr. Jordan Lee on Dec 9 at 4:00 PM PST',
    };

    const fakeGmail: GmailIntakeApiDeps = {
      searchMessages: async () => ({ messages: [msg], next_page_token: null }),
      getMessage: async () => {
        throw new Error('unexpected');
      },
      getThread: async () => ({
        thread_id: 'th_jordan',
        messages: [
          {
            ...msg,
            rfc_message_id: '<jordan-dec9@clinic.example.com>',
            body_text: 'Alex, reminder: appointment with Dr. Jordan Lee Wednesday Dec 9 at 4:00 PM PST 123 Main St, Springfield.',
          },
        ],
      }),
    };

    const summary = await runGmailIntake({
      mode: 'poll',
      lookbackDays: 4,
      nowIso: '2026-12-07T13:00:00.000Z',
      statePath: path.join(tmpDir, 'state.json'),
      auditLogPath: path.join(tmpDir, 'audit.jsonl'),
      gmail: fakeGmail,
      taskmaster: fakeTm,
      notify: false,
      classifier: async () => ({
        actionable: true,
        skip_reason: null,
        duplicate_of_task_num: null,
        confidence: 0.92,
        urgency: 'normal',
        title: 'Attend appointment with Dr. Jordan Lee',
        area: 'health',
        planned_for: '2026-12-09',
        defer_at: null,
        deadline_at: '2026-12-09',
        priority: 1,
        notes: 'Appointment with Dr. Jordan Lee on Dec 9 at 4:00 PM PST.',
        done_when: null,
        checklist: [],
        event: {
          title: 'Appointment with Dr. Jordan Lee',
          date: '2026-12-09',
          start_time: '16:00',
          location: '123 Main St, Springfield',
          provider: 'Dr. Jordan Lee',
          is_cancellation: false,
          requires_action: false,
        },
      }),
    });

    assert.equal(summary.capturedCount, 0);
    assert.equal(summary.attachedToEventCount, 1);
    assert.equal(summary.attachedToEvents[0].eventSummary, 'Jordan');
    assert.equal(createdTasks.length, 0);

    const updatedEvent = store.getCalendarEvent('cal:primary:ev_jordan');
    assert.equal(updatedEvent?.attachments.length, 1);
    assert.equal(updatedEvent?.attachments[0].kind, 'gmail');
    assert.match(updatedEvent?.notes[0] ?? '', /123 Main St/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP calendar routes sync, list, and attach to calendar events', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const { server } = createApp({
    store,
    auth: { staticToken: 'test-token' },
    calendarIds: ['primary'],
    calendarClient: {
      listEvents: async () => [
        {
          id: 'ev_1',
          summary: 'Jordan',
          start: { dateTime: '2026-12-09T16:00:00-08:00' },
          end: { dateTime: '2026-12-09T17:00:00-08:00' },
          status: 'confirmed',
        },
      ],
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };

  try {
    const syncRes = await fetch(`${baseUrl}/api/calendar/sync`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as { synced: number };
    assert.equal(syncBody.synced, 1);

    const listRes = await fetch(`${baseUrl}/api/calendar/events?from=2026-12-07&to=2026-12-15`, {
      headers,
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { events: CalendarEventRecord[] };
    assert.equal(listBody.events.length, 1);
    assert.equal(listBody.events[0].summary, 'Jordan');

    const attachRes = await fetch(
      `${baseUrl}/api/calendar/events/${encodeURIComponent(listBody.events[0].id)}/attach`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          link: { label: 'Reminder Email', url: 'https://mail.google.com/mail/#search/test', kind: 'gmail' },
          note: 'Email lists location: Springfield',
        }),
      },
    );
    assert.equal(attachRes.status, 200);
    const attachBody = (await attachRes.json()) as { event: CalendarEventRecord };
    assert.equal(attachBody.event.attachments.length, 1);
    assert.equal(attachBody.event.notes[0], 'Email lists location: Springfield');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
