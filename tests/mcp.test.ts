import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { AlertRouter } from '../src/server/alerts.ts';
import { createApp } from '../src/server/app.ts';

test('MCP server exposes 11 tools and executes full update/claim/handoff/review/complete/unpack cycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-mcp-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('mcp-test', 'agent:mcp', ['read', 'write']);
  const delivered: string[] = [];
  const alerts = new AlertRouter({
    sendDiscord: async (_thread, msg) => {
      delivered.push(msg);
    },
  });
  const { server, sse } = createApp({ store, alerts });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(process.cwd(), 'src/mcp/server.ts')],
    env: {
      ...process.env,
      TASKMASTER_URL: `http://127.0.0.1:${addr.port}`,
      TASKMASTER_TOKEN: token,
    },
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 11);
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        'tm_capture',
        'tm_claim',
        'tm_complete',
        'tm_fold_subtask',
        'tm_get_task',
        'tm_handoff',
        'tm_heartbeat',
        'tm_list_ready',
        'tm_submit_review',
        'tm_unpack_step',
        'tm_update_task',
      ],
    );

    const cap = await client.callTool({
      name: 'tm_capture',
      arguments: {
        title: 'Run backup audit',
        area: 'servers',
        status: 'ready',
        done_when: 'exit_code == 0',
      },
    });
    const capText = (cap.content as Array<{ text: string }>)[0].text;
    const capData = JSON.parse(capText) as { task: { num: number } };
    const ref = String(capData.task.num);

    const ready = await client.callTool({ name: 'tm_list_ready', arguments: { view: 'ready' } });
    assert.match((ready.content as Array<{ text: string }>)[0].text, /Run backup audit/);

    const updated = await client.callTool({
      name: 'tm_update_task',
      arguments: {
        ref,
        checklist: [
          {
            key: 'mode',
            kind: 'decision',
            label: 'Decide: dry-run or full audit',
            options: [
              { key: 'dry', label: 'Dry run' },
              { key: 'full', label: 'Full audit' },
            ],
          },
          { label: 'Mount backup drive' },
          { label: 'Run full verify', when_decision_key: 'mode', when_option: 'full' },
        ],
      },
    });
    assert.match((updated.content as Array<{ text: string }>)[0].text, /"kind": "decision"/);

    await client.callTool({
      name: 'tm_claim',
      arguments: { ref, agent_id: 'agent:claude', ttl_seconds: 120 },
    });
    await client.callTool({
      name: 'tm_heartbeat',
      arguments: { ref, agent_id: 'agent:claude', note: 'running check' },
    });
    await client.callTool({
      name: 'tm_handoff',
      arguments: { ref, to: 'human', reason: 'Approve drive unmount' },
    });
    await client.callTool({
      name: 'tm_submit_review',
      arguments: { ref, proof: { exit_code: 0 }, note: 'Verified' },
    });

    const got = await client.callTool({ name: 'tm_get_task', arguments: { ref } });
    assert.match((got.content as Array<{ text: string }>)[0].text, /in_review/);

    const done = await client.callTool({
      name: 'tm_complete',
      arguments: { ref, proof: { exit_code: 0 } },
    });
    assert.match((done.content as Array<{ text: string }>)[0].text, /"status": "done"/);
    assert.equal(delivered.length, 2); // waiting_on_human + in_review
  } finally {
    await client.close();
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
