import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildTaskBrief,
  scoreSessionForTask,
  suggestProfileForTask,
  suggestWorkspaceForTask,
  type DiscordSessionDeps,
} from '../src/adapters/discord_sessions.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';

test('suggestWorkspaceForTask, suggestProfileForTask, and scoreSessionForTask rank relevant matches', () => {
  const moveTask = {
    area: 'move',
    component: null,
    external_ref: null,
    source_kind: 'local' as const,
    title: 'Pennymac Loan Services',
  };
  const sampleRules = [
    { matchAreas: ['move', 'admin'], path: path.join(os.homedir(), 'admin'), profile: 'logistics' },
    { matchAreas: ['projects'], matchExternalRefSubstrings: ['octocat/app'], path: path.join(os.homedir(), 'Code', 'app'), profile: 'code' },
  ];
  assert.equal(suggestProfileForTask(moveTask, sampleRules), 'logistics');
  assert.equal(
    suggestWorkspaceForTask(moveTask, (p) => p.endsWith('/admin'), sampleRules),
    path.join(os.homedir(), 'admin'),
  );

  const fwTask = {
    area: 'projects',
    component: 'geometry',
    external_ref: 'octocat/app#42',
    source_kind: 'github' as const,
    title: 'Fix roof overhang snap',
  };
  assert.equal(suggestProfileForTask(fwTask, sampleRules), 'code');
  assert.equal(
    suggestWorkspaceForTask(fwTask, (p) => p.endsWith('/Code/app'), sampleRules),
    path.join(os.homedir(), 'Code', 'app'),
  );

  const taskViewLike = {
    num: 12,
    external_ref: 'octocat/tasks#12',
    area: 'move',
    component: null,
    title: 'Forward USPS mail to new house',
  } as Parameters<typeof scoreSessionForTask>[1];

  const matchingSession = {
    agentName: 'antigravity',
    agentLabel: 'Antigravity',
    sessionId: 'sess-1',
    title: 'Fix octocat/tasks#12 USPS forwarding',
    cwd: '/home/user/admin',
    project: 'admin',
    updatedMs: 1000,
    existingThreadId: '999001',
  };
  const unrelatedSession = {
    agentName: 'claude',
    agentLabel: 'Claude',
    sessionId: 'sess-2',
    title: 'Immich backup check',
    cwd: '/home/user/servers',
    project: 'servers',
    updatedMs: 2000,
    existingThreadId: null,
  };
  assert.ok(scoreSessionForTask(matchingSession, taskViewLike) > scoreSessionForTask(unrelatedSession, taskViewLike));
});

test('buildTaskBrief formats notes, done_when, checklist, and skips duplicate discord links', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-discord-brief-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const t = store.createTask({
    title: 'Update Bilt Rent AutoPay',
    notes: 'Verify $2,445.68 debit clears cleanly.',
    area: 'move',
    done_when: 'AutoPay confirmation received',
    links: [
      { label: 'Bilt Portal', url: 'https://bilt.example.com', kind: 'url' },
      { label: 'Open in Discord', url: 'https://discord.com/channels/111/222', kind: 'discord' },
    ],
  });
  store.addChecklistItem(t.id, 'Log into rent portal');
  const full = store.getTask(t.id);
  const brief = buildTaskBrief(full, 'Draft a quick checklist check.');
  assert.match(brief, /Task #1: Update Bilt Rent AutoPay/);
  assert.match(brief, /Verify \$2,445\.68 debit/);
  assert.match(brief, /Done when:.*AutoPay confirmation received/);
  assert.match(brief, /- \[ \] Log into rent portal/);
  assert.match(brief, /Bilt Portal/);
  assert.doesNotMatch(brief, /Open in Discord/);
  assert.match(brief, /Draft a quick checklist check\./);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Discord session API routes list, start, link (resume), and unlink threads on tasks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-discord-api-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('test', 'owner', ['read', 'write']);

  const task = store.createTask({
    title: 'Check Kickstarter LEGO Gameboy',
    area: 'move',
    notes: 'Find shipping email',
  });

  const daemonCalls: Array<Record<string, unknown>> = [];
  const discordDeps: DiscordSessionDeps = {
    guildId: '1000000000000000001',
    existsSync: () => true,
    callDaemon: async (payload) => {
      daemonCalls.push(payload);
      if (payload.action === 'list') {
        return {
          ok: true,
          sessions: [
            {
              agentName: 'antigravity',
              agentLabel: 'Antigravity',
              sessionId: 'abc-123',
              title: 'Check Kickstarter LEGO Gameboy Emails',
              cwd: '/home/user/admin',
              project: 'admin',
              updatedMs: 1700000000000,
              existingThreadId: '1577000111222',
            },
            {
              agentName: 'claude',
              agentLabel: 'Claude',
              sessionId: 'def-456',
              title: 'Unopened CLI session',
              cwd: '/home/user',
              project: 'home',
              updatedMs: 1699999000000,
              existingThreadId: null,
            },
          ],
        };
      }
      if (payload.action === 'profiles') {
        return {
          ok: true,
          defaultProfile: 'code',
          profiles: [
            {
              id: 'logistics',
              label: 'Logistics',
              shortLabel: 'Logistics',
              description: 'Admin workflows',
              agent: 'antigravity',
              pool: 'gemini-5h',
              when: 'Admin',
              showInNewPicker: true,
              isDefault: false,
            },
            {
              id: 'operator',
              label: 'Operator',
              shortLabel: 'Operator',
              description: 'Hidden from picker',
              agent: 'antigravity',
              pool: 'gemini-5h',
              when: 'Operator',
              showInNewPicker: false,
              isDefault: false,
            },
          ],
        };
      }
      if (payload.action === 'resume') {
        return {
          ok: true,
          threadId: '1577000333444',
          threadUrl: 'https://discord.com/channels/1000000000000000001/1577000333444',
        };
      }
      if (payload.action === 'spawn') {
        return {
          ok: true,
          sessionId: 'new-sess-789',
          threadId: '1577000999888',
          threadUrl: 'https://discord.com/channels/1000000000000000001/1577000999888',
        };
      }
      return { ok: false, error: 'unexpected action' };
    },
  };

  const { server } = createApp({ store, discordDeps });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. List sessions + suggested defaults
    const listRes = await fetch(`${baseUrl}/api/discord/sessions?task_ref=${task.id}`, { headers });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      sessions: Array<{ sessionId: string; threadUrl: string | null }>;
      profiles: Array<{ id: string }>;
      suggestedProfile: string;
    };
    assert.equal(listJson.suggestedProfile, 'logistics');
    assert.deepEqual(
      listJson.profiles.map((p) => p.id),
      ['logistics'],
    );
    assert.equal(listJson.sessions[0].sessionId, 'abc-123');
    assert.equal(
      listJson.sessions[0].threadUrl,
      'https://discord.com/channels/1000000000000000001/1577000111222',
    );

    // 2. Start a brand-new Discord conversation
    const startRes = await fetch(`${baseUrl}/api/tasks/${task.id}/discord/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ profile: 'logistics', prompt: 'Look in Gmail' }),
    });
    assert.equal(startRes.status, 201);
    const startJson = (await startRes.json()) as {
      threadId: string;
      threadUrl: string;
      task: { links: Array<{ label: string; url: string; kind?: string }> };
    };
    assert.equal(startJson.threadId, '1577000999888');
    assert.equal(startJson.task.links[0].kind, 'discord');
    assert.equal(startJson.task.links[0].url, startJson.threadUrl);
    const spawnCall = daemonCalls.find((c) => c.action === 'spawn');
    assert.ok(spawnCall);
    assert.match(String(spawnCall.brief), /Look in Gmail/);

    // 3. Link a non-Discord session (triggers resume -> creates thread & attaches link)
    const linkRes = await fetch(`${baseUrl}/api/tasks/${task.id}/discord/link`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ session_id: 'def-456' }),
    });
    assert.equal(linkRes.status, 200);
    const linkJson = (await linkRes.json()) as {
      threadId: string;
      threadUrl: string;
      task: { links: Array<{ url: string }> };
    };
    assert.equal(linkJson.threadId, '1577000333444');
    assert.equal(linkJson.task.links.length, 2);

    // 4. Unlink one Discord link cleanly
    const unlinkRes = await fetch(`${baseUrl}/api/tasks/${task.id}/discord/unlink`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: linkJson.threadUrl }),
    });
    assert.equal(unlinkRes.status, 200);
    const unlinkJson = (await unlinkRes.json()) as {
      task: { links: Array<{ url: string }> };
    };
    assert.equal(unlinkJson.task.links.length, 1);
    assert.equal(unlinkJson.task.links[0].url, startJson.threadUrl);

    // 5. Auto-link active session Discord thread on /api/capture and /api/tasks + @discord parsing
    const autoCapRes = await fetch(`${baseUrl}/api/capture`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: 'Order LEGO batteries #move @today @discord',
        session_id: 'abc-123',
      }),
    });
    assert.equal(autoCapRes.status, 201);
    const autoCapJson = (await autoCapRes.json()) as {
      task: { title: string; tags: string[]; links: Array<{ kind?: string; url: string }> };
    };
    assert.equal(autoCapJson.task.title, 'Order LEGO batteries');
    assert.equal(autoCapJson.task.tags.includes('discord'), false);
    assert.equal(autoCapJson.task.links[0].kind, 'discord');
    assert.equal(
      autoCapJson.task.links[0].url,
      'https://discord.com/channels/1000000000000000001/1577000111222',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
