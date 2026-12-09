import os from 'node:os';
import path from 'node:path';
import { syncGoogleCalendar } from '../adapters/calendar.ts';
import { processExtPushQueue, syncGitHubRepos } from '../adapters/github.ts';
import { runGmailVerification } from '../adapters/verifier.ts';
import { openDatabase } from '../db/schema.ts';
import { TaskStore } from '../db/store.ts';
import { DEFAULT_AUTO_CHECK_TIMEOUT_HOURS, getVisibleAutoCheckItems } from '../shared/autoCheck.ts';
import { getDiscordSignalBin, getGithubRepos, getPublicUrl } from './config.ts';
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
  discordSignalBin: getDiscordSignalBin(),
  discordThread: process.env.TASKMASTER_DISCORD_THREAD ?? 'Taskmaster Alerts',
  ntfyUrl: process.env.TASKMASTER_NTFY_URL,
  ntfyToken: process.env.TASKMASTER_NTFY_TOKEN,
  ntfyClickUrl: process.env.TASKMASTER_NTFY_CLICK_URL,
  taskmasterPublicUrl: getPublicUrl(),
});

const sse = new SseHub();
sse.startKeepalive();

const STATIC_DIR =
  process.env.TASKMASTER_STATIC_DIR ?? path.resolve(import.meta.dirname, '../../dist/web');

const GITHUB_REPOS = getGithubRepos();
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
      try {
        await syncGoogleCalendar(store);
      } catch (calErr) {
        console.error('Background Google Calendar sync error:', calErr);
      }
    } catch (err) {
      console.error('Background adapter sync error:', err);
    }
  })();
}, SYNC_INTERVAL_MS);
adapterTimer.unref();

// Kick off an initial non-blocking calendar sync on startup
void syncGoogleCalendar(store).catch((calErr) => {
  console.error('Initial Google Calendar sync error:', calErr);
});

const sweepTimer = setInterval(() => {
  void (async () => {
    try {
      const expired = store.sweepExpiredLeases();
      for (const task of expired) {
        console.log(`Swept expired agent lease on #${task.num}`);
        void alerts.onLeaseExpired(task);
      }

      // Before timing out any expired soft-finish auto-checks, run one final Gmail check
      const nowMs = Date.now();
      const dueAutoTasks = store.listTasks({ view: 'all' }).filter((t) =>
        getVisibleAutoCheckItems(t.checklist).some(
          (i) => !i.checked && i.auto_check?.armed_at && i.auto_check?.expires_at && new Date(i.auto_check.expires_at).getTime() <= nowMs,
        ),
      );
      for (const t of dueAutoTasks) {
        try {
          await runGmailVerification(store, { alerts, taskRef: t.id });
        } catch (err) {
          console.error(`Final Gmail auto-check before timeout failed on #${t.num}:`, err);
        }
      }
      const woken = store.sweepExpiredAutoChecks();
      for (const entry of woken) {
        const hrs = entry.item.auto_check?.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
        console.log(`Reawakened #${entry.task.num} after ${hrs}h auto-check timeout`);
        void alerts.onAutoCheckTimedOut(entry.task, entry.item.label, hrs);
      }

      void alerts.checkDueDeadlines(store);
    } catch (err) {
      console.error('Sweep error:', err);
    }
  })();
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
