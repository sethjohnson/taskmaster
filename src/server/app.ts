import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createDebugLogHandler, createDebugLogSink } from '@seth/pwa-kit/debug-log-server';
import { createFreshnessHandler, getBuildStampSync } from '@seth/pwa-kit/freshness';
import {
  InvalidJsonError,
  mimeForPath,
  PayloadTooLargeError,
  readJsonBody as readPwaJsonBody,
  readRequestBody,
} from '@seth/pwa-kit/http';
import {
  syncGoogleCalendar,
  type CalendarClientDeps,
} from '../adapters/calendar.ts';
import {
  linkDiscordSessionToTask,
  listDiscordSessions,
  resolveDiscordLinkForContext,
  startDiscordSessionForTask,
  unlinkDiscordLinkFromTask,
  type DiscordSessionDeps,
} from '../adapters/discord_sessions.ts';
import {
  processExtPushQueue,
  syncGitHubRepos,
  type GhRunner,
} from '../adapters/github.ts';
import {
  buildFlightView,
  estimateAirportTravelTime,
  fetchLiveAirportWaits,
  lookupFlightSchedule,
  type FlightDataDeps,
} from '../adapters/flights.ts';
import { fetchGmailPreview, type GmailReaderDeps } from '../adapters/gmail.ts';
import { importChecklistMarkdown } from '../adapters/importer.ts';
import type { MonarchReaderDeps } from '../adapters/monarch.ts';
import { getGithubRepos } from './config.ts';
import {
  createTemplate,
  deleteTemplate,
  instantiateTemplate,
  listTemplates,
} from '../adapters/templates.ts';
import { draftUnpackPlan, type UnpackDrafterFn } from '../adapters/unpack.ts';
import {
  createVerificationRule,
  deleteVerificationRule,
  handleWebhookIngress,
  listVerificationRules,
  runGmailVerification,
  type GmailSearchFn,
} from '../adapters/verifier.ts';
import { StoreError, type TaskStore } from '../db/store.ts';
import type {
  CalendarEventDiscrepancy,
  ChecklistAutoCheck,
  ClaimTaskInput,
  CompleteTaskInput,
  CreateAirportSpotInput,
  CreateFlightInput,
  CreateTaskInput,
  FoldBackInput,
  HandoffInput,
  ListFilter,
  OwnerType,
  ReplanTaskInput,
  TaskLink,
  TemplateItemSpec,
  UnpackDetailLevel,
  UnpackPlanDraft,
  UnpackStepInput,
  UpdateAirportSpotInput,
  UpdateFlightInput,
  UpdateTaskInput,
} from '../shared/types.ts';
import { authenticateRequest, type AuthConfig } from './auth.ts';
import type { AlertRouter } from './alerts.ts';
import { SseHub } from './sse.ts';
import { appendAuditLog, defaultAuditLogPath } from '../adapters/gmail_intake.ts';

export interface AppOptions {
  store: TaskStore;
  auth?: AuthConfig;
  sse?: SseHub;
  staticDir?: string;
  debugLogFile?: string;
  alerts?: AlertRouter;
  githubRepos?: string[];
  ghRunner?: GhRunner;
  gmailSearch?: GmailSearchFn;
  gmailReader?: GmailReaderDeps;
  monarchReader?: MonarchReaderDeps;
  discordDeps?: DiscordSessionDeps;
  unpackDrafter?: UnpackDrafterFn;
  calendarClient?: CalendarClientDeps;
  calendarIds?: string[];
  flightDeps?: FlightDataDeps;
}

function tryServeStatic(
  method: string,
  res: http.ServerResponse,
  staticDir: string | undefined,
  pathname: string,
): boolean {
  if (!staticDir || !fs.existsSync(staticDir)) return false;
  if (pathname.includes('..') || decodeURIComponent(pathname).includes('..')) {
    return false;
  }
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(staticDir);
  let target = path.resolve(resolvedRoot, rel);
  if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) {
    return false;
  }

  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback when requesting a non-asset route
    if (path.extname(rel)) return false;
    target = path.join(resolvedRoot, 'index.html');
    if (!fs.existsSync(target)) return false;
  }

  const contentType = mimeForPath(target);
  const cacheControl =
    rel === 'sw.js' || target.endsWith('index.html') || rel === 'manifest.webmanifest'
      ? 'no-cache'
      : rel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600';

  const bytes = fs.readFileSync(target);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': bytes.length,
    'Cache-Control': cacheControl,
  });
  res.end(method === 'HEAD' ? undefined : bytes);
  return true;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<string> {
  try {
    return await readRequestBody(req, maxBytes);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      throw new StoreError(err.message, 413, 'PAYLOAD_TOO_LARGE');
    }
    throw err;
  }
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
  try {
    return await readPwaJsonBody<T>(req, { maxBytes, allowEmpty: true });
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      throw new StoreError(err.message, 413, 'PAYLOAD_TOO_LARGE');
    }
    if (err instanceof InvalidJsonError) {
      throw new StoreError(err.message, 400, 'INVALID_JSON');
    }
    throw err;
  }
}

export function createApp(options: AppOptions): {
  server: http.Server;
  sse: SseHub;
} {
  const { store } = options;
  const authConfig = options.auth ?? {};
  const sse = options.sse ?? new SseHub();
  const indexHtmlPath = options.staticDir ? path.join(options.staticDir, 'index.html') : '';
  const handleFreshness = indexHtmlPath ? createFreshnessHandler({ indexHtmlPath }) : null;
  const handleDebugLog = options.debugLogFile
    ? createDebugLogHandler(createDebugLogSink({ logFile: options.debugLogFile }))
    : null;

  const prevOnDeltas = store.onDeltas;
  store.onDeltas = (deltas) => {
    if (prevOnDeltas) prevOnDeltas(deltas);
    sse.broadcast(deltas);
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          build: indexHtmlPath ? getBuildStampSync(indexHtmlPath) : 0,
          latest_seq: store.getLatestSeq(),
          sse_clients: sse.clientCount,
          ext_push: store.getExtPushStatus(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/freshness') {
        if (handleFreshness) {
          await handleFreshness(req, res);
        } else {
          res.setHeader('Cache-Control', 'no-store');
          sendJson(res, 200, { build: 0 });
        }
        return;
      }

      if ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
        const rawUrl = req.url ?? '/';
        if (!rawUrl.includes('..') && !rawUrl.toLowerCase().includes('%2e%2e')) {
          if (tryServeStatic(method, res, options.staticDir, pathname)) {
            return;
          }
        }
      }

      const webhookMatch = /^\/api\/webhooks\/([^/]+)$/.exec(pathname);
      if (method === 'POST' && webhookMatch) {
        const ruleId = decodeURIComponent(webhookMatch[1]);
        const rawBody = await readRawBody(req);
        const sigHeader =
          (req.headers['x-taskmaster-signature'] as string | undefined) ??
          (req.headers['x-hub-signature-256'] as string | undefined);
        const eventIdHeader =
          (req.headers['x-event-id'] as string | undefined) ??
          (req.headers['x-github-delivery'] as string | undefined);
        const callerAuth = authenticateRequest(req, store, authConfig);
        const outcome = await handleWebhookIngress(store, ruleId, {
          rawBody,
          signatureHeader: sigHeader,
          eventIdHeader,
          authenticatedCaller: Boolean(callerAuth),
          alerts: options.alerts,
        });
        sendJson(res, 200, outcome);
        return;
      }

      const auth = authenticateRequest(req, store, authConfig);
      if (!auth) {
        sendJson(res, 401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }

      if (method === 'GET' && pathname === '/api/events') {
        sse.subscribe(req, res, store.getLatestSeq(), indexHtmlPath ? getBuildStampSync(indexHtmlPath) : 0);
        return;
      }

      if (pathname === '/api/debug-log' && handleDebugLog) {
        await handleDebugLog(req, res);
        return;
      }

      if (method === 'GET' && pathname === '/api/sync') {
        const sinceSeq = Number.parseInt(url.searchParams.get('since_seq') ?? '0', 10);
        const limit = Number.parseInt(url.searchParams.get('limit') ?? '500', 10);
        sendJson(
          res,
          200,
          store.getSyncSince(Number.isFinite(sinceSeq) ? sinceSeq : 0, Number.isFinite(limit) ? limit : 500),
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/areas') {
        const includeArchived = url.searchParams.get('include_archived') === 'true';
        sendJson(res, 200, { areas: store.listAreas(includeArchived) });
        return;
      }

      if (method === 'POST' && pathname === '/api/areas') {
        const body = await readJsonBody<{
          key: string;
          label: string;
          kind: 'life' | 'work';
          color?: string | null;
          sort?: number;
          archived?: boolean;
        }>(req);
        const area = store.upsertArea(body);
        sendJson(res, 201, { area });
        return;
      }

      if (method === 'GET' && pathname === '/api/sync/status') {
        sendJson(res, 200, {
          latest_seq: store.getLatestSeq(),
          ext_push: store.getExtPushStatus(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/tasks') {
        const filter: ListFilter = {
          view: (url.searchParams.get('view') as ListFilter['view']) ?? undefined,
          area: url.searchParams.get('area') ?? undefined,
          component: url.searchParams.get('component') ?? undefined,
          status: (url.searchParams.get('status') as ListFilter['status']) ?? undefined,
          owner_type: (url.searchParams.get('owner_type') as ListFilter['owner_type']) ?? undefined,
          source_kind: (url.searchParams.get('source_kind') as ListFilter['source_kind']) ?? undefined,
          assignee: url.searchParams.get('assignee') ?? undefined,
          now: url.searchParams.get('now') ?? undefined,
        };
        sendJson(res, 200, {
          tasks: store.listTasks(filter),
          areas: store.listAreas(),
          ext_push: store.getExtPushStatus(),
          latest_seq: store.getLatestSeq(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/tasks') {
        const body = await readJsonBody<
          CreateTaskInput & {
            session_id?: string;
            discord_thread_id?: string;
            discord_thread_url?: string;
            no_discord?: boolean;
          }
        >(req);
        let links = body.links ? [...body.links] : [];
        const hasDiscord = links.some(
          (l) => l.kind === 'discord' || /discord(?:app)?\.com\/channels\//i.test(l.url),
        );
        if (!body.no_discord && !hasDiscord && (body.session_id || body.discord_thread_id || body.discord_thread_url)) {
          const resolvedLink = await resolveDiscordLinkForContext(
            {
              sessionId: body.session_id,
              discordThreadId: body.discord_thread_id,
              discordThreadUrl: body.discord_thread_url,
            },
            options.discordDeps,
          );
          if (resolvedLink) {
            links = [resolvedLink, ...links];
          }
        }
        const created = store.createTask({ ...body, links, actor: body.actor ?? auth.actor });
        sendJson(res, 201, { task: created });
        return;
      }

      if (method === 'POST' && pathname === '/api/capture') {
        const body = await readJsonBody<{
          id?: string;
          text?: string;
          title?: string;
          url?: string;
          area?: string;
          client_mutation_id?: string;
          session_id?: string;
          discord_thread_id?: string;
          discord_thread_url?: string;
          no_discord?: boolean;
        }>(req);
        const baseInput = body.text
          ? store.parseQuickCapture(body.text)
          : { title: body.title ?? '', area: body.area ?? 'inbox', status: 'triage' as const };
        if (body.id) baseInput.id = body.id;
        if (body.area && !baseInput.area) baseInput.area = body.area;
        const links: TaskLink[] = body.url ? [{ label: 'Source', url: body.url, kind: 'url' }] : [];
        if (!body.no_discord && (body.session_id || body.discord_thread_id || body.discord_thread_url)) {
          const resolvedLink = await resolveDiscordLinkForContext(
            {
              sessionId: body.session_id,
              discordThreadId: body.discord_thread_id,
              discordThreadUrl: body.discord_thread_url,
            },
            options.discordDeps,
          );
          if (resolvedLink) {
            links.unshift(resolvedLink);
          }
        }
        if (links.length > 0) {
          baseInput.links = links;
        }
        const created = store.createTask({
          ...baseInput,
          client_mutation_id: body.client_mutation_id,
          actor: auth.actor,
        });
        sendJson(res, 201, { task: created });
        return;
      }

      if (method === 'POST' && pathname === '/api/tokens') {
        if (!auth.scopes.includes('admin')) {
          sendJson(res, 403, { error: 'Admin scope required', code: 'FORBIDDEN' });
          return;
        }
        const body = await readJsonBody<{ label: string; actor?: string; scopes?: string[] }>(req);
        if (!body.label?.trim()) {
          sendJson(res, 400, { error: 'Token label is required', code: 'VALIDATION_ERROR' });
          return;
        }
        const created = store.createAuthToken(body.label.trim(), body.actor ?? auth.actor, body.scopes);
        sendJson(res, 201, created);
        return;
      }

      if (method === 'POST' && pathname === '/api/import/markdown') {
        const body = await readJsonBody<{
          markdown: string;
          project_key?: string;
          area?: string;
          include_done?: boolean;
          source_file?: string;
        }>(req);
        if (!body.markdown?.trim()) {
          sendJson(res, 400, { error: 'markdown content is required', code: 'VALIDATION_ERROR' });
          return;
        }
        const resImport = importChecklistMarkdown(store, body.markdown, {
          projectKey: body.project_key,
          area: body.area,
          includeDone: body.include_done,
          sourceFile: body.source_file,
          actor: auth.actor,
        });
        sendJson(res, 200, resImport);
        return;
      }

      if (method === 'POST' && pathname === '/api/sync/github') {
        const body = await readJsonBody<{ repos?: string[] }>(req);
        const repos = body.repos ?? options.githubRepos ?? getGithubRepos();
        const pushed = await processExtPushQueue(store, options.ghRunner);
        const summary = await syncGitHubRepos(store, repos, options.ghRunner);
        sendJson(res, 200, { ...summary, pushed });
        return;
      }

      if (method === 'POST' && pathname === '/api/verify/gmail') {
        const body = await readJsonBody<{ task_ref?: string }>(req);
        const taskRef = body.task_ref ?? url.searchParams.get('task_ref') ?? undefined;
        const summary = await runGmailVerification(store, {
          search: options.gmailSearch,
          alerts: options.alerts,
          taskRef,
        });
        sendJson(res, 200, {
          ...summary,
          task: taskRef ? store.getTask(taskRef) : undefined,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/gmail/preview') {
        const preview = await fetchGmailPreview(
          {
            url: url.searchParams.get('url') ?? undefined,
            query: url.searchParams.get('q') ?? undefined,
            message_id: url.searchParams.get('message_id') ?? undefined,
          },
          options.gmailReader,
        );
        sendJson(res, 200, preview);
        return;
      }

      if (method === 'GET' && pathname === '/api/discord/sessions') {
        const result = await listDiscordSessions(
          store,
          {
            taskRef: url.searchParams.get('task_ref') ?? undefined,
            search: url.searchParams.get('q') ?? undefined,
          },
          options.discordDeps,
        );
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/verification-rules') {
        const taskRef = url.searchParams.get('task_ref') ?? undefined;
        sendJson(res, 200, { rules: listVerificationRules(store, taskRef) });
        return;
      }

      if (method === 'POST' && pathname === '/api/verification-rules') {
        const body = await readJsonBody<{
          task_ref: string;
          kind: 'webhook' | 'gmail' | 'github';
          matcher: Record<string, unknown>;
          action?: 'close' | 'review' | 'unblock';
          secret?: string;
        }>(req);
        const rule = createVerificationRule(store, body);
        sendJson(res, 201, { rule });
        return;
      }

      const ruleMatch = /^\/api\/verification-rules\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && ruleMatch) {
        sendJson(res, 200, deleteVerificationRule(store, decodeURIComponent(ruleMatch[1])));
        return;
      }

      if (method === 'GET' && pathname === '/api/templates') {
        sendJson(res, 200, { templates: listTemplates(store) });
        return;
      }

      if (method === 'POST' && pathname === '/api/templates') {
        const body = await readJsonBody<{
          name: string;
          area?: string;
          owner_type?: OwnerType;
          notes?: string;
          items: TemplateItemSpec[];
        }>(req);
        sendJson(res, 201, { template: createTemplate(store, body) });
        return;
      }

      const tplInstMatch = /^\/api\/templates\/([^/]+)\/instantiate$/.exec(pathname);
      if (method === 'POST' && tplInstMatch) {
        const body = await readJsonBody<{ anchor_date?: string; area_override?: string }>(req);
        const tasks = instantiateTemplate(store, decodeURIComponent(tplInstMatch[1]), {
          anchor_date: body.anchor_date,
          area_override: body.area_override,
          actor: auth.actor,
        });
        sendJson(res, 201, { tasks });
        return;
      }

      const tplDeleteMatch = /^\/api\/templates\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && tplDeleteMatch) {
        sendJson(res, 200, deleteTemplate(store, decodeURIComponent(tplDeleteMatch[1])));
        return;
      }

      // Task-scoped routes: /api/tasks/:ref/...
      const taskMatch = /^\/api\/tasks\/([^/]+)(?:\/(.*))?$/.exec(pathname);
      if (taskMatch) {
        const ref = decodeURIComponent(taskMatch[1]);
        const sub = taskMatch[2] ?? '';

        if (method === 'GET' && sub === '') {
          const task = store.getTask(ref);
          const events = store.getTaskEvents(ref);
          sendJson(res, 200, { task, events });
          return;
        }
        if (method === 'PATCH' && sub === '') {
          const body = await readJsonBody<UpdateTaskInput>(req);
          const task = store.updateTask(ref, { ...body, actor: body.actor ?? auth.actor });
          if (task.source_kind === 'github' && options.githubRepos !== undefined) {
            void processExtPushQueue(store, options.ghRunner).catch((e) =>
              console.error('GitHub push queue failed:', e),
            );
          }
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'DELETE' && sub === '') {
          sendJson(res, 200, store.deleteTask(ref));
          return;
        }
        if (method === 'POST' && sub === 'claim') {
          const body = await readJsonBody<ClaimTaskInput>(req);
          const task = store.claimTask(ref, { ...body, agent_id: body.agent_id || auth.actor });
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'heartbeat') {
          const body = await readJsonBody<{ agent_id?: string; ttl_seconds?: number; note?: string }>(req);
          const task = store.heartbeatLease(ref, body.agent_id ?? auth.actor, body.ttl_seconds, body.note);
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'release') {
          const body = await readJsonBody<{ reason?: string }>(req);
          const task = store.releaseLease(ref, auth.actor, body.reason);
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'handoff') {
          const body = await readJsonBody<HandoffInput>(req);
          const task = store.handoffTask(ref, { ...body, actor: body.actor ?? auth.actor });
          if (body.to === 'human' && options.alerts) {
            void options.alerts.onWaitingOnHuman(task, body.reason);
          }
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'review') {
          const body = await readJsonBody<{
            proof: Record<string, unknown>;
            note?: string;
            actor?: string;
            no_alert?: boolean;
            client_mutation_id?: string;
          }>(req);
          const task = store.submitForReview(ref, {
            actor: body.actor ?? auth.actor,
            proof: body.proof ?? {},
            note: body.note,
            client_mutation_id: body.client_mutation_id,
          });
          if (options.alerts && !body.no_alert) {
            void options.alerts.onSubmittedForReview(task, body.note);
          }
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'complete') {
          const body = await readJsonBody<CompleteTaskInput>(req);
          const result = store.completeTask(ref, { ...body, actor: body.actor ?? auth.actor });
          if (result.task.source_kind === 'github' && options.githubRepos !== undefined) {
            void processExtPushQueue(store, options.ghRunner).catch((e) =>
              console.error('GitHub close queue failed:', e),
            );
          }
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && sub === 'soft-finish') {
          const body = await readJsonBody<{
            item_id?: string;
            timeout_hours?: number;
            actor?: string;
            client_mutation_id?: string;
          }>(req);
          const task = store.softFinishTask(ref, {
            ...body,
            actor: body.actor ?? auth.actor,
          });
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'wake') {
          const body = await readJsonBody<{ actor?: string; client_mutation_id?: string }>(req);
          const task = store.wakeSoftFinishedTask(ref, {
            ...body,
            actor: body.actor ?? auth.actor,
          });
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'reopen') {
          const body = await readJsonBody<{ client_mutation_id?: string; status?: 'ready' | 'triage' }>(req);
          const task = store.updateTask(ref, {
            status: body.status ?? 'ready',
            client_mutation_id: body.client_mutation_id,
            actor: auth.actor,
            reason: 'Reopened',
          });
          if (task.source_kind === 'github' && options.githubRepos !== undefined) {
            void processExtPushQueue(store, options.ghRunner).catch((e) =>
              console.error('GitHub reopen queue failed:', e),
            );
          }
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'checklists') {
          const body = await readJsonBody<{
            label: string;
            position?: number;
            kind?: 'step' | 'decision';
            options?: Array<{
              key: string;
              label: string;
              title?: string | null;
              done_when?: string | null;
              note?: string | null;
            }> | null;
            selected_option?: string | null;
            when_decision_id?: string | null;
            when_option?: string | null;
            links?: TaskLink[];
            auto_check?: ChecklistAutoCheck | null;
            client_mutation_id?: string;
          }>(req);
          const item = store.addChecklistItem(ref, body.label, body);
          sendJson(res, 201, { item });
          return;
        }
        if (method === 'POST' && sub === 'dependencies') {
          const body = await readJsonBody<{ blocked_by: string }>(req);
          const task = store.addDependency(ref, body.blocked_by);
          sendJson(res, 200, { task });
          return;
        }
        const depDeleteMatch = /^dependencies\/([^/]+)$/.exec(sub);
        if (method === 'DELETE' && depDeleteMatch) {
          const task = store.removeDependency(ref, decodeURIComponent(depDeleteMatch[1]));
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'GET' && sub === 'logs') {
          const tail = Number.parseInt(url.searchParams.get('tail') ?? '50', 10);
          sendJson(res, 200, { entries: store.readTaskLog(ref, Number.isFinite(tail) ? tail : 50) });
          return;
        }
        if (method === 'POST' && sub === 'logs') {
          const body = await readJsonBody<Record<string, unknown>>(req);
          const logPath = store.appendTaskLog(ref, { actor: auth.actor, ...body });
          sendJson(res, 201, { path: logPath });
          return;
        }
        if (method === 'POST' && sub === 'discord/link') {
          const body = await readJsonBody<{
            session_id?: string;
            thread_id?: string;
            thread_url?: string;
            label?: string;
          }>(req);
          const outcome = await linkDiscordSessionToTask(
            store,
            ref,
            { ...body, actor: auth.actor },
            options.discordDeps,
          );
          sendJson(res, 200, outcome);
          return;
        }
        if (method === 'POST' && sub === 'discord/start') {
          const body = await readJsonBody<{
            title?: string;
            workspace?: string;
            profile?: string;
            prompt?: string;
            send_brief?: boolean;
          }>(req);
          const outcome = await startDiscordSessionForTask(
            store,
            ref,
            { ...body, actor: auth.actor },
            options.monarchReader
              ? { ...options.discordDeps, monarchReader: options.monarchReader }
              : options.discordDeps,
          );
          sendJson(res, 201, outcome);
          return;
        }
        if (method === 'POST' && sub === 'discord/unlink') {
          const body = await readJsonBody<{ url: string }>(req);
          if (!body.url?.trim()) {
            sendJson(res, 400, { error: 'url is required', code: 'VALIDATION_ERROR' });
            return;
          }
          const task = unlinkDiscordLinkFromTask(store, ref, body.url.trim(), auth.actor);
          sendJson(res, 200, { task });
          return;
        }
        if (method === 'POST' && sub === 'replan') {
          const body = await readJsonBody<ReplanTaskInput>(req);
          const task = store.getTask(ref);
          const parent = task.parent_id ? store.getTask(task.parent_id) : task;
          const detailLevel: UnpackDetailLevel =
            body.detail_level === 'light' || body.detail_level === 'detailed'
              ? body.detail_level
              : 'standard';
          const draft = await draftUnpackPlan({
            stepLabel: task.title,
            parent,
            stepItem: { links: task.links },
            options: {
              detailLevel,
              includeGmailContext: body.include_gmail_context,
              includeMonarchContext: body.include_monarch_context,
              drafter: options.unpackDrafter,
              gmailReader: options.gmailReader,
              monarchReader: options.monarchReader,
            },
          });
          const updated = store.applyPlanDraftToTask(task.id, draft, {
            replace_checklist: body.replace_checklist,
            actor: body.actor ?? auth.actor,
          });
          sendJson(res, 200, {
            task: updated,
            draft_meta: {
              detail_level: draft.detail_level,
              model: draft.model ?? null,
              used_gmail_context: Boolean(draft.used_gmail_context),
              used_monarch_context: Boolean(draft.used_monarch_context),
              step_count: draft.checklist.length,
            },
          });
          return;
        }
        if (method === 'POST' && sub === 'fold-back') {
          const body = await readJsonBody<FoldBackInput>(req);
          const outcome = store.foldBackChildTask(ref, {
            ...body,
            actor: body.actor ?? auth.actor,
          });
          sendJson(res, 200, outcome);
          return;
        }
      }

      // Checklist unpack route: POST /api/checklists/:id/unpack
      const checklistUnpackMatch = /^\/api\/checklists\/([^/]+)\/unpack$/.exec(pathname);
      if (checklistUnpackMatch && method === 'POST') {
        const itemId = decodeURIComponent(checklistUnpackMatch[1]);
        const body = await readJsonBody<UnpackStepInput>(req);
        const mode = body.mode === 'ollama' ? 'ollama' : 'empty';
        const detailLevel: UnpackDetailLevel =
          body.detail_level === 'light' || body.detail_level === 'detailed'
            ? body.detail_level
            : 'standard';

        let draft: UnpackPlanDraft | null = null;
        if (mode === 'ollama') {
          const item = store.getChecklistItem(itemId);
          if (item.kind === 'decision') {
            sendJson(res, 400, {
              error: 'Decision checklist items cannot be unpacked into sub-tasks',
              code: 'VALIDATION_ERROR',
            });
            return;
          }
          if (item.child_task_id) {
            sendJson(res, 409, {
              error: `Checklist item ${itemId} is already unpacked into a sub-task`,
              code: 'CONFLICT',
              details: { child_task_id: item.child_task_id },
            });
            return;
          }
          const parent = store.getTask(item.task_id);
          if (parent.parent_id) {
            sendJson(res, 400, {
              error: 'Nested unpacking beyond 1 level is not supported',
              code: 'VALIDATION_ERROR',
            });
            return;
          }
          draft = await draftUnpackPlan({
            stepLabel: item.label,
            parent,
            stepItem: item,
            options: {
              detailLevel,
              includeGmailContext: body.include_gmail_context,
              includeMonarchContext: body.include_monarch_context,
              drafter: options.unpackDrafter,
              gmailReader: options.gmailReader,
              monarchReader: options.monarchReader,
            },
          });
        }

        const outcome = store.unpackChecklistItem(
          itemId,
          { ...body, mode, detail_level: detailLevel, actor: body.actor ?? auth.actor },
          draft,
        );
        sendJson(res, 201, {
          ...outcome,
          draft_meta: draft
            ? {
                detail_level: draft.detail_level,
                model: draft.model ?? null,
                used_gmail_context: Boolean(draft.used_gmail_context),
                used_monarch_context: Boolean(draft.used_monarch_context),
                step_count: draft.checklist.length,
              }
            : null,
        });
        return;
      }

      // Checklist item direct routes: /api/checklists/:id
      const checklistMatch = /^\/api\/checklists\/([^/]+)$/.exec(pathname);
      if (checklistMatch) {
        const itemId = decodeURIComponent(checklistMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody<{
            label?: string;
            checked?: boolean;
            position?: number;
            kind?: 'step' | 'decision';
            options?: Array<{
              key: string;
              label: string;
              title?: string | null;
              done_when?: string | null;
              note?: string | null;
            }> | null;
            selected_option?: string | null;
            when_decision_id?: string | null;
            when_option?: string | null;
            links?: TaskLink[];
            auto_check?: ChecklistAutoCheck | null;
            actor?: string;
            client_mutation_id?: string;
          }>(req);
          sendJson(res, 200, {
            item: store.updateChecklistItem(itemId, { ...body, actor: body.actor ?? auth.actor }),
          });
          return;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, store.deleteChecklistItem(itemId));
          return;
        }
      }

      // Calendar events routes
      if (pathname === '/api/calendar/events' && method === 'GET') {
        const from = url.searchParams.get('from') ?? undefined;
        const to = url.searchParams.get('to') ?? undefined;
        const includeCancelled = url.searchParams.get('include_cancelled') === '1';
        sendJson(res, 200, {
          events: store.listCalendarEvents({ from, to, includeCancelled }),
        });
        return;
      }

      if (pathname === '/api/calendar/sync' && method === 'POST') {
        const body = await readJsonBody<{
          days_back?: number;
          days_forward?: number;
          calendar_ids?: string[];
        }>(req);
        try {
          const result = await syncGoogleCalendar(store, {
            calendarIds: body.calendar_ids ?? options.calendarIds,
            daysBack: body.days_back,
            daysForward: body.days_forward,
            client: options.calendarClient,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 502, {
            error: err instanceof Error ? err.message : String(err),
            code: 'CALENDAR_SYNC_ERROR',
          });
        }
        return;
      }

      const calAttachMatch = /^\/api\/calendar\/events\/([^/]+)\/attach$/.exec(pathname);
      if (calAttachMatch && method === 'POST') {
        const eventId = decodeURIComponent(calAttachMatch[1]);
        const body = await readJsonBody<{
          link?: TaskLink;
          note?: string;
          discrepancy?: CalendarEventDiscrepancy | null;
          clear_discrepancy?: boolean;
        }>(req);
        const event = store.attachToCalendarEvent(eventId, {
          link: body.link,
          note: body.note,
          discrepancy: body.discrepancy,
          clearDiscrepancy: body.clear_discrepancy,
        });
        sendJson(res, 200, { event });
        return;
      }

      // Flights routes
      if (pathname === '/api/flights' && method === 'GET') {
        const includePast = url.searchParams.get('include_past') !== '0';
        const records = store.listFlights({ includePast });
        const [flights, seaWaits] = await Promise.all([
          Promise.all(records.map((f) => buildFlightView(store, f, options.flightDeps))),
          fetchLiveAirportWaits('SEA', options.flightDeps),
        ]);
        const spots = store.listAirportSpots();
        sendJson(res, 200, { flights, sea_waits: seaWaits, spots });
        return;
      }

      if (pathname === '/api/flights/spots' && method === 'GET') {
        const airport = url.searchParams.get('airport') ?? undefined;
        sendJson(res, 200, { spots: store.listAirportSpots(airport) });
        return;
      }

      if (pathname === '/api/flights/spots' && method === 'POST') {
        const body = await readJsonBody<CreateAirportSpotInput>(req);
        const spot = store.createAirportSpot(body);
        sendJson(res, 201, { spot });
        return;
      }

      const spotMatch = /^\/api\/flights\/spots\/([^/]+)$/.exec(pathname);
      if (spotMatch) {
        const spotId = decodeURIComponent(spotMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody<UpdateAirportSpotInput>(req);
          const spot = store.updateAirportSpot(spotId, body);
          sendJson(res, 200, { spot });
          return;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, store.deleteAirportSpot(spotId));
          return;
        }
      }

      if (pathname === '/api/flights' && method === 'POST') {
        const body = await readJsonBody<CreateFlightInput>(req);
        const created = store.createFlight(body);
        const flight = await buildFlightView(store, created, options.flightDeps);
        sendJson(res, 201, { flight });
        return;
      }

      if (pathname === '/api/flights/lookup' && method === 'GET') {
        const num = url.searchParams.get('number') ?? '';
        const date = url.searchParams.get('date') ?? '';
        if (!num.trim()) {
          sendJson(res, 400, { error: 'number query param is required', code: 'VALIDATION_ERROR' });
          return;
        }
        const result = await lookupFlightSchedule(num, date, options.flightDeps);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/flights/waits' && method === 'GET') {
        const airport = (url.searchParams.get('airport') ?? 'SEA').trim().toUpperCase();
        const waits = await fetchLiveAirportWaits(airport, options.flightDeps);
        sendJson(res, 200, { airport, waits });
        return;
      }

      if (pathname === '/api/flights/travel-time' && method === 'GET') {
        const airport = (url.searchParams.get('airport') ?? 'SEA').trim().toUpperCase();
        const modeRaw = (url.searchParams.get('mode') ?? 'rideshare').trim();
        const mode =
          modeRaw === 'transit' || modeRaw === 'dropoff' || modeRaw === 'park_and_ride'
            ? modeRaw
            : 'rideshare';
        const latParam = url.searchParams.get('lat');
        const lonParam = url.searchParams.get('lon');
        const address = url.searchParams.get('address') ?? undefined;
        try {
          const estimate = await estimateAirportTravelTime(
            {
              airportIata: airport,
              mode,
              lat: latParam !== null ? Number(latParam) : undefined,
              lon: lonParam !== null ? Number(lonParam) : undefined,
              address,
            },
            options.flightDeps,
          );
          sendJson(res, 200, estimate);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
            code: 'TRAVEL_TIME_ERROR',
          });
        }
        return;
      }

      const flightMatch = /^\/api\/flights\/([^/]+)$/.exec(pathname);
      if (flightMatch) {
        const flightId = decodeURIComponent(flightMatch[1]);
        if (method === 'GET') {
          const found = store.getFlight(flightId);
          if (!found) {
            sendJson(res, 404, { error: `Flight ${flightId} not found`, code: 'NOT_FOUND' });
            return;
          }
          const flight = await buildFlightView(store, found, options.flightDeps);
          sendJson(res, 200, { flight });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody<UpdateFlightInput>(req);
          const updated = store.updateFlight(flightId, body);
          const flight = await buildFlightView(store, updated, options.flightDeps);
          sendJson(res, 200, { flight });
          return;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, store.deleteFlight(flightId));
          return;
        }
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}`, code: 'NOT_FOUND' });
    } catch (err) {
      if (err instanceof StoreError) {
        sendJson(res, err.statusCode, { error: err.message, code: err.code });
        return;
      }
      console.error('Unhandled request error:', err);
      sendJson(res, 500, { error: 'Internal server error', code: 'INTERNAL_ERROR' });
    }
  });

  return { server, sse };
}
