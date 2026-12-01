import os from 'node:os';
import path from 'node:path';
import { processExtPushQueue, syncGitHubRepos } from '../adapters/github.ts';
import { runGmailVerification } from '../adapters/verifier.ts';
import { openDatabase } from '../db/schema.ts';
import { TaskStore } from '../db/store.ts';
import { AlertRouter } from './alerts.ts';
import { createApp } from './app.ts';
import { ensureLocalTokenFile } from './auth.ts';
import { SseHub } from './sse.ts';

const DATA_DIR =
  process.env.TASKMASTER_DATA_DIR ?? path.join(os.homedir(), '.local', 'share', 'taskmaster');
const DB_PATH = process.env.TASKMASTER_DB_PATH ?? path.join(DATA_DIR, 'taskmaster.db');
const LOGS_DIR = process.env.TASKMASTER_LOGS_DIR ?? path.join(DATA_DIR, 'logs');
const TOKEN_PATH = process.env.TASKMASTER_TOKEN_FILE ?? path.join(DATA_DIR, 'local.token');
const HOST = process.env.TASKMASTER_HOST ?? '127.0.0.1';
const PORT = Number.parseInt(process.env.TASKMASTER_PORT ?? '8787', 10);
const SWEEP_INTERVAL_MS = Number.parseInt(process.env.TASKMASTER_SWEEP_MS ?? '30000', 10);

const db = openDatabase(DB_PATH);
const store = new TaskStore(db, { logsDir: LOGS_DIR });
ensureLocalTokenFile(store, TOKEN_PATH);

const alerts = new AlertRouter({
  discordSignalBin: process.env.TASKMASTER_DISCORD_SIGNAL_BIN,
  discordThread: process.env.TASKMASTER_DISCORD_THREAD ?? 'Taskmaster Alerts',
  ntfyUrl: process.env.TASKMASTER_NTFY_URL,
  ntfyToken: process.env.TASKMASTER_NTFY_TOKEN,
  ntfyClickUrl: process.env.TASKMASTER_NTFY_CLICK_URL,
  taskmasterPublicUrl: process.env.TASKMASTER_PUBLIC_URL,
});

const sse = new SseHub();
sse.startKeepalive();

const STATIC_DIR =
  process.env.TASKMASTER_STATIC_DIR ?? path.resolve(import.meta.dirname, '../../dist/web');

const GITHUB_REPOS = (process.env.TASKMASTER_GITHUB_REPOS ?? 'octocat/tasks,octocat/app')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const SYNC_INTERVAL_MS = Number.parseInt(process.env.TASKMASTER_ADAPTER_MS ?? '300000', 10);

const { server } = createApp({
  store,
  sse,
  alerts,
  staticDir: STATIC_DIR,
  debugLogFile: path.join(LOGS_DIR, 'client-debug.jsonl'),
  githubRepos: GITHUB_REPOS,
  auth: {
    allowedTailscaleUser: process.env.TASKMASTER_ALLOWED_TAILSCALE_USER,
    staticToken: process.env.TASKMASTER_TOKEN,
  },
});

const adapterTimer = setInterval(() => {
  void (async () => {
    try {
      await processExtPushQueue(store);
      if (GITHUB_REPOS.length > 0) {
        await syncGitHubRepos(store, GITHUB_REPOS);
      }
      await runGmailVerification(store, { alerts });
    } catch (err) {
      console.error('Background adapter sync error:', err);
    }
  })();
}, SYNC_INTERVAL_MS);
adapterTimer.unref();

const sweepTimer = setInterval(() => {
  try {
    const expired = store.sweepExpiredLeases();
    for (const task of expired) {
      console.log(`Swept expired agent lease on #${task.num}`);
      void alerts.onLeaseExpired(task);
    }
    void alerts.checkDueDeadlines(store);
  } catch (err) {
    console.error('Lease sweep error:', err);
  }
}, SWEEP_INTERVAL_MS);
sweepTimer.unref();

server.listen(PORT, HOST, () => {
  console.log(`Taskmaster listening on http://${HOST}:${PORT} (db: ${DB_PATH})`);
});

function shutdown(signal: string): void {
  console.log(`Shutting down on ${signal}`);
  clearInterval(sweepTimer);
  clearInterval(adapterTimer);
  sse.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
