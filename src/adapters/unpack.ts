import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fetchGmailPreview, type GmailReaderDeps } from './gmail.ts';
import { fetchMonarchContextForTask, type MonarchReaderDeps } from './monarch.ts';
import { StoreError } from '../db/store.ts';
import type {
  ChecklistItem,
  ChecklistItemInput,
  DecisionOption,
  TaskLink,
  TaskView,
  UnpackDetailLevel,
  UnpackPlanDraft,
} from '../shared/types.ts';

const execFileAsync = promisify(execFile);

const DEFAULT_OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL =
  process.env.TASKMASTER_UNPACK_OLLAMA_MODEL ?? process.env.TASKMASTER_GMAIL_MODEL ?? 'qwen2.5:14b';
const DEFAULT_AGY_BIN =
  process.env.TASKMASTER_AGY_BIN ?? path.join(os.homedir(), '.local', 'bin', 'agy');
const DEFAULT_AGY_MODEL = process.env.TASKMASTER_UNPACK_MODEL ?? 'Gemini 4 Carbon (Low)';
const DEFAULT_AGY_DETAILED_MODEL =
  process.env.TASKMASTER_UNPACK_DETAILED_MODEL ?? 'Gemini 4 Carbon (Medium)';
const DEFAULT_BACKEND = (process.env.TASKMASTER_UNPACK_BACKEND ?? 'agy').toLowerCase();

const MAX_GMAIL_EXCERPT_CHARS = 8000;
const GMAIL_FETCH_TIMEOUT_MS = 8000;

export interface RawUnpackStep {
  kind?: string;
  label?: string;
  options?: Array<{ key?: string; label?: string; note?: string | null }>;
}

export interface RawUnpackModelOutput {
  guidance?: string;
  done_when?: string | null;
  inherited_link_urls?: string[];
  steps?: RawUnpackStep[];
}

export type UnpackDrafterFn = (params: {
  prompt: string;
  detailLevel: UnpackDetailLevel;
}) => Promise<{ output: RawUnpackModelOutput; model: string }>;

export interface UnpackPlanOptions {
  detailLevel?: UnpackDetailLevel;
  includeGmailContext?: boolean;
  includeMonarchContext?: boolean;
  drafter?: UnpackDrafterFn;
  gmailReader?: GmailReaderDeps;
  monarchReader?: MonarchReaderDeps;
  backend?: 'agy' | 'ollama' | 'auto';
  agyBin?: string;
  ollamaUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export const UNPACK_PLAN_JSON_SCHEMA = {
  type: 'object',
  required: ['guidance', 'done_when', 'inherited_link_urls', 'steps'],
  additionalProperties: false,
  properties: {
    guidance: { type: 'string' },
    done_when: { type: ['string', 'null'] },
    inherited_link_urls: {
      type: 'array',
      items: { type: 'string' },
    },
    steps: {
      type: 'array',
      minItems: 2,
      maxItems: 8,
      items: {
        type: 'object',
        required: ['kind', 'label'],
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['step', 'decision'] },
          label: { type: 'string' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              required: ['key', 'label'],
              additionalProperties: false,
              properties: {
                key: { type: 'string' },
                label: { type: 'string' },
                note: { type: ['string', 'null'] },
              },
            },
          },
        },
      },
    },
  },
};

function granularityRules(detailLevel: UnpackDetailLevel): string {
  if (detailLevel === 'light') {
    return [
      'Detail level: LIGHT.',
      '- Return 2 to 3 crisp, concrete next actions.',
      '- Keep guidance to 1 factual sentence summarizing the key numbers, constraints, or context from the source.',
      '- Only include a decision step if the source context poses an explicit choice between named options.',
    ].join('\n');
  }
  if (detailLevel === 'detailed') {
    return [
      'Detail level: DETAILED.',
      '- Return 5 to 8 granular, concrete steps covering preparation, execution, and verification.',
      '- Keep guidance to 2 crisp sentences stating the exact facts from the source and recommended execution order.',
      '- Include a decision step (2 to 4 options) if the source mentions distinct named tools, services, or paths.',
    ].join('\n');
  }
  return [
    'Detail level: STANDARD.',
    '- Return 3 to 5 concrete, verb-first steps that can be checked off in order.',
    '- Keep guidance to 1 to 2 factual sentences citing concrete numbers, accounts, or deadlines from the source.',
    '- Include a decision step (2 to 4 options) when the source presents named options or providers to choose between.',
  ].join('\n');
}

export function buildUnpackPrompt(params: {
  stepLabel: string;
  parent: TaskView;
  stepLinks?: TaskLink[];
  detailLevel: UnpackDetailLevel;
  gmailExcerpt?: string | null;
  monarchSummary?: string | null;
}): string {
  const { stepLabel, parent, stepLinks = [], detailLevel, gmailExcerpt, monarchSummary } = params;

  const siblingLines = parent.checklist
    .slice(0, 15)
    .map(
      (c) =>
        `- [${c.checked ? 'x' : ' '}] ${c.label}${c.label === stepLabel ? '  <-- TARGET STEP' : ''}`,
    )
    .join('\n');

  const availableLinks: TaskLink[] = [];
  const seen = new Set<string>();
  for (const l of [...stepLinks, ...parent.links]) {
    const url = l.url.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    availableLinks.push(l);
  }
  const linkLines =
    availableLinks.length > 0
      ? availableLinks.map((l) => `- ${l.label}: ${l.url}`).join('\n')
      : '(none)';

  const sections: string[] = [
    'You are drafting a concrete sub-task execution plan for a single step inside a personal task manager. Do NOT call any tools; rely strictly on the context below.',
    granularityRules(detailLevel),
    '',
    'Strict quality rules:',
    '- GROUND EVERYTHING IN SOURCE FACTS: Quote specific dollar amounts, account types (e.g. 401k, HSA, credit cards), named providers, dates, and commitments from the Source Email and Parent Notes directly in `guidance`, `done_when`, and `steps`.',
    '- USE LIVE MONARCH BALANCES WHEN PROVIDED: If a Live Monarch Financial Snapshot is included below, cite exact account names, live credit card balances to pay off, exact net liquid cash surplus/shortfall against any target (e.g. $50,000), and real current holdings/tickers/percentages in 401(k)/HSA/brokerage accounts.',
    '- NEVER output generic meta-steps like "Log into email", "Open the email", "Review the summary", or "Identify needs". The source email is already attached as a one-tap button.',
    '- NEVER restate the target step title with vague words like "Review X details" or "Understand X". Translate informational bullets into concrete real-world actions or verifications (e.g. "Pay off current credit card balances", "Verify remaining liquid cash meets the $50,000 emergency fund target").',
    '- Start every step with a concrete action verb (Pay, Verify, Compare, Export, Gather, Calculate, Contact, Confirm, Update, etc.).',
    '- Do NOT duplicate sibling steps outside the target step.',
    '- Never invent URLs. For `inherited_link_urls`, ONLY copy exact URLs from Available Links that directly apply to this target step.',
    '- Set `done_when` to a concrete, verifiable end state (never "Notes are updated").',
    '',
    'Return ONLY valid raw JSON matching this exact shape (no markdown fences, no commentary):',
    '{"guidance":"string","done_when":"string or null","inherited_link_urls":["exact url"],"steps":[{"kind":"step","label":"string"},{"kind":"decision","label":"string","options":[{"key":"snake_key","label":"Option Label"}]}]}',
    '',
    '=== TARGET STEP TO UNPACK ===',
    stepLabel,
    '',
    `=== PARENT TASK (#${parent.num}) ===`,
    `Title: ${parent.title}`,
    parent.area ? `Area: ${parent.area}` : '',
    parent.notes.trim() ? `Notes:\n${parent.notes.trim().slice(0, 2000)}` : '',
    siblingLines ? `Sibling Checklist:\n${siblingLines}` : '',
    `Available Links:\n${linkLines}`,
  ].filter(Boolean);

  if (gmailExcerpt && gmailExcerpt.trim()) {
    sections.push(
      '',
      '=== SOURCE EMAIL CONTENT ===',
      gmailExcerpt.trim().slice(0, MAX_GMAIL_EXCERPT_CHARS),
    );
  }

  if (monarchSummary && monarchSummary.trim()) {
    sections.push('', '=== LIVE MONARCH FINANCIAL SNAPSHOT ===', monarchSummary.trim());
  }

  return sections.join('\n');
}

export function extractJsonObjectFromText(rawText: string): RawUnpackModelOutput {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Empty model response');
  }
  try {
    return JSON.parse(trimmed) as RawUnpackModelOutput;
  } catch {
    // Strip markdown fences or leading/trailing prose
  }
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch) {
    return JSON.parse(fenceMatch[1].trim()) as RawUnpackModelOutput;
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as RawUnpackModelOutput;
  }
  throw new Error('No JSON object found in model output');
}

function sanitizeKey(raw: string, fallbackIdx: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `opt_${fallbackIdx + 1}`;
}

export function normalizeDraftResponse(params: {
  raw: RawUnpackModelOutput;
  parent: TaskView;
  stepLinks?: TaskLink[];
  detailLevel: UnpackDetailLevel;
  model: string;
  usedGmailContext: boolean;
  usedMonarchContext: boolean;
}): UnpackPlanDraft {
  const { raw, parent, stepLinks = [], detailLevel, model, usedGmailContext, usedMonarchContext } =
    params;

  const allowedByUrl = new Map<string, TaskLink>();
  for (const l of [...stepLinks, ...parent.links]) {
    const url = l.url.trim();
    if (url && !allowedByUrl.has(url)) {
      allowedByUrl.set(url, l);
    }
  }

  const links: TaskLink[] = [];
  const seenUrls = new Set<string>();
  for (const candidate of raw.inherited_link_urls ?? []) {
    if (typeof candidate !== 'string') continue;
    const match = allowedByUrl.get(candidate.trim());
    if (match && !seenUrls.has(match.url)) {
      seenUrls.add(match.url);
      links.push(match);
    }
  }

  const checklist: ChecklistItemInput[] = [];
  const rawSteps = Array.isArray(raw.steps) ? raw.steps.slice(0, 8) : [];
  for (const step of rawSteps) {
    const label = typeof step?.label === 'string' ? step.label.trim() : '';
    if (!label) continue;
    if (step.kind === 'decision' && Array.isArray(step.options)) {
      const seenKeys = new Set<string>();
      const opts: DecisionOption[] = [];
      step.options.slice(0, 5).forEach((o, idx) => {
        const optLabel = typeof o?.label === 'string' ? o.label.trim() : '';
        if (!optLabel) return;
        let key = sanitizeKey(typeof o.key === 'string' ? o.key : optLabel, idx);
        while (seenKeys.has(key)) key = `${key}_${idx + 1}`;
        seenKeys.add(key);
        opts.push({
          key,
          label: optLabel,
          ...(typeof o.note === 'string' && o.note.trim() ? { note: o.note.trim() } : {}),
        });
      });
      if (opts.length >= 2) {
        checklist.push({
          kind: 'decision',
          label,
          options: opts,
        });
        continue;
      }
    }
    checklist.push({ kind: 'step', label });
  }

  const guidance = typeof raw.guidance === 'string' ? raw.guidance.trim() : '';
  const doneWhen =
    typeof raw.done_when === 'string' && raw.done_when.trim() ? raw.done_when.trim() : null;

  return {
    guidance,
    done_when: doneWhen,
    links,
    checklist,
    detail_level: detailLevel,
    model,
    used_gmail_context: usedGmailContext,
    used_monarch_context: usedMonarchContext,
  };
}

export function createAgyUnpackDrafter(options?: {
  agyBin?: string;
  model?: string;
  detailedModel?: string;
  timeoutMs?: number;
}): UnpackDrafterFn {
  const agyBin = options?.agyBin ?? DEFAULT_AGY_BIN;
  const baseModel = options?.model ?? DEFAULT_AGY_MODEL;
  const detailedModel = options?.detailedModel ?? DEFAULT_AGY_DETAILED_MODEL;
  const timeoutMs = options?.timeoutMs ?? 75_000;

  return async ({ prompt, detailLevel }) => {
    if (!fs.existsSync(agyBin)) {
      throw new StoreError(`agy CLI not found at ${agyBin}`, 502, 'AGY_UNAVAILABLE');
    }
    const chosenModel = detailLevel === 'detailed' && !options?.model ? detailedModel : baseModel;
    const printTimeoutSec = Math.max(15, Math.floor(timeoutMs / 1000) - 3);

    let stdout = '';
    try {
      const res = await execFileAsync(
        agyBin,
        [
          '-p',
          prompt,
          '--model',
          chosenModel,
          '--disable-slash-commands',
          '--output-format',
          'json',
          '--print-timeout',
          `${printTimeoutSec}s`,
        ],
        {
          cwd: os.tmpdir(),
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      stdout = res.stdout;
    } catch (err) {
      const e = err as { message?: string; stdout?: string; stderr?: string };
      const detail = (e.stderr || e.stdout || e.message || String(err)).trim().slice(0, 220);
      throw new StoreError(`Cloud draft failed (${chosenModel}): ${detail}`, 502, 'AI_DRAFT_ERROR');
    }

    let envelope: { status?: string; response?: string; error?: string; structured_output?: RawUnpackModelOutput };
    try {
      envelope = JSON.parse(stdout.trim()) as typeof envelope;
    } catch {
      throw new StoreError(
        `Unexpected response from ${chosenModel}: ${stdout.trim().slice(0, 180)}`,
        502,
        'AI_DRAFT_ERROR',
      );
    }

    if (envelope.status && envelope.status !== 'SUCCESS') {
      throw new StoreError(
        `Cloud draft error (${chosenModel}): ${(envelope.error ?? envelope.status).slice(0, 220)}`,
        502,
        'AI_DRAFT_ERROR',
      );
    }

    if (envelope.structured_output && typeof envelope.structured_output === 'object') {
      return { output: envelope.structured_output, model: chosenModel };
    }

    try {
      const parsed = extractJsonObjectFromText(envelope.response ?? '');
      return { output: parsed, model: chosenModel };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new StoreError(
        `Cloud draft returned invalid JSON (${chosenModel}): ${msg}`,
        502,
        'AI_DRAFT_ERROR',
      );
    }
  };
}

export function createOllamaUnpackDrafter(options?: {
  ollamaUrl?: string;
  model?: string;
  timeoutMs?: number;
}): UnpackDrafterFn {
  const baseUrl = (options?.ollamaUrl ?? DEFAULT_OLLAMA_URL).replace(/\/$/, '');
  const model = options?.model ?? DEFAULT_OLLAMA_MODEL;
  const timeoutMs = options?.timeoutMs ?? 45_000;

  return async ({ prompt }) => {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model,
          stream: false,
          format: UNPACK_PLAN_JSON_SCHEMA,
          options: {
            temperature: 0.15,
            num_ctx: 8192,
          },
          messages: [{ role: 'user', content: prompt }],
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new StoreError(`Ollama unavailable (${model}): ${msg}`, 502, 'OLLAMA_ERROR');
    }

    if (!res.ok) {
      const errText = await res.text();
      let detail = errText.slice(0, 220);
      try {
        const parsedErr = JSON.parse(errText) as { error?: string };
        if (parsedErr.error) detail = parsedErr.error.slice(0, 220);
      } catch {
        // use raw text
      }
      throw new StoreError(`Ollama error (${res.status}): ${detail}`, 502, 'OLLAMA_ERROR');
    }

    const data = (await res.json()) as { message?: { content?: string } };
    const rawText = data.message?.content ?? '';
    try {
      const parsed = extractJsonObjectFromText(rawText);
      return { output: parsed, model };
    } catch {
      throw new StoreError(`Ollama returned invalid JSON for ${model}`, 502, 'OLLAMA_ERROR');
    }
  };
}

export function createDefaultUnpackDrafter(options?: UnpackPlanOptions): UnpackDrafterFn {
  const backend = options?.backend ?? (DEFAULT_BACKEND === 'ollama' ? 'ollama' : 'auto');
  if (backend === 'ollama') {
    return createOllamaUnpackDrafter({
      ollamaUrl: options?.ollamaUrl,
      model: options?.model,
      timeoutMs: options?.timeoutMs,
    });
  }

  const agyDrafter = createAgyUnpackDrafter({
    agyBin: options?.agyBin,
    model: options?.model,
    timeoutMs: options?.timeoutMs,
  });

  if (backend === 'agy') {
    return agyDrafter;
  }

  // auto: prefer Gemini 4 Carbon via agy, fall back to local Ollama if agy fails
  const ollamaDrafter = createOllamaUnpackDrafter({
    ollamaUrl: options?.ollamaUrl,
    timeoutMs: options?.timeoutMs,
  });

  return async (params) => {
    try {
      return await agyDrafter(params);
    } catch (agyErr) {
      try {
        return await ollamaDrafter(params);
      } catch {
        throw agyErr;
      }
    }
  };
}

async function maybeFetchParentGmailExcerpt(
  parent: TaskView,
  gmailReader?: GmailReaderDeps,
): Promise<string | null> {
  const gmailLink = parent.links.find(
    (l) => l.kind === 'gmail' || l.url.includes('mail.google.com'),
  );
  if (!gmailLink) return null;

  try {
    const preview = await Promise.race([
      fetchGmailPreview({ url: gmailLink.url }, gmailReader),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), GMAIL_FETCH_TIMEOUT_MS)),
    ]);
    if (!preview || !preview.active?.body_text) return null;
    const header = preview.active.subject ? `Subject: ${preview.active.subject}\n` : '';
    return `${header}${preview.active.body_text}`.slice(0, MAX_GMAIL_EXCERPT_CHARS);
  } catch {
    return null;
  }
}

export async function draftUnpackPlan(params: {
  stepLabel: string;
  parent: TaskView;
  stepItem?: Pick<ChecklistItem, 'links'>;
  options?: UnpackPlanOptions;
}): Promise<UnpackPlanDraft> {
  const detailLevel: UnpackDetailLevel = params.options?.detailLevel ?? 'standard';
  const includeGmail = params.options?.includeGmailContext !== false;
  const includeMonarch = params.options?.includeMonarchContext !== false;

  const [gmailExcerpt, monarchSnap] = await Promise.all([
    includeGmail
      ? maybeFetchParentGmailExcerpt(params.parent, params.options?.gmailReader)
      : Promise.resolve(null),
    includeMonarch
      ? fetchMonarchContextForTask({
          task: params.parent,
          stepLabel: params.stepLabel,
          mode: 'full',
          deps: params.options?.monarchReader,
        })
      : Promise.resolve(null),
  ]);

  const prompt = buildUnpackPrompt({
    stepLabel: params.stepLabel,
    parent: params.parent,
    stepLinks: params.stepItem?.links,
    detailLevel,
    gmailExcerpt,
    monarchSummary: monarchSnap?.summary ?? null,
  });

  const drafter = params.options?.drafter ?? createDefaultUnpackDrafter(params.options);
  const { output, model } = await drafter({ prompt, detailLevel });

  return normalizeDraftResponse({
    raw: output,
    parent: params.parent,
    stepLinks: params.stepItem?.links,
    detailLevel,
    model,
    usedGmailContext: Boolean(gmailExcerpt),
    usedMonarchContext: Boolean(monarchSnap),
  });
}
