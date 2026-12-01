import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';

const execFileAsync = promisify(execFile);

test('tm CLI creates, claims, hands off, and completes tasks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cli-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('cli-test', 'human', ['read', 'write', 'admin']);
  const { server, sse } = createApp({ store });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  const env = {
    ...process.env,
    TASKMASTER_URL: `http://127.0.0.1:${addr.port}`,
    TASKMASTER_TOKEN: token,
  };
  const cliPath = path.resolve(process.cwd(), 'src/cli/tm.ts');

  try {
    const addOut = await execFileAsync('node', [
      cliPath,
      'add',
      'Test',
      'CLI',
      'task',
      '--area',
      'servers',
      '--status',
      'ready',
      '--check',
      'Step 1',
      '--json',
    ], { env });
    const created = JSON.parse(addOut.stdout) as { num: number; checklist: Array<{ id: string }> };
    assert.equal(created.num, 1);
    assert.equal(created.checklist.length, 1);

    const claimOut = await execFileAsync(
      'node',
      [cliPath, 'claim', '1', '--agent', 'agent:gemini', '--ttl', '120', '--json'],
      { env },
    );
    const claimed = JSON.parse(claimOut.stdout) as { status: string };
    assert.equal(claimed.status, 'claimed');

    const handoffOut = await execFileAsync(
      'node',
      [cliPath, 'handoff', '1', '--to', 'human', '--reason', 'Confirm merge', '--json'],
      { env },
    );
    const handed = JSON.parse(handoffOut.stdout) as { status: string };
    assert.equal(handed.status, 'waiting_on_human');

    const doneOut = await execFileAsync('node', [cliPath, 'done', '1', '--json'], { env });
    const done = JSON.parse(doneOut.stdout) as { task: { status: string } };
    assert.equal(done.task.status, 'done');
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
