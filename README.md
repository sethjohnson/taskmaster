# Taskmaster

Self-hosted personal and human+agent task hub backed by Node 25 built-in SQLite (`node:sqlite` WAL), incremental delta sync, SSE live updates, an offline-first React/Vite PWA, a CLI (`tm`), and an MCP server.

## Features

- **Core Store & Sync:** SQLite WAL database, tripartite dates (`defer_at`, `planned_for`, `deadline_at`), dependencies, recurrence, branching decision checklists, step-to-subtask unpack/fold, and idempotent client mutations with IndexedDB offline delta sync.
- **Agent Coordination:** Atomic TTL claim leases (`tm_claim` / `tm_heartbeat`), explicit human/agent handoffs (`waiting_on_human`, `waiting_on_agent`), closed-loop `done_when` review proofs, and an 11-tool MCP server (`src/mcp/server.ts`).
- **PWA & CLI:** Installable desktop/mobile web app (`web/`) with SSE updates, plus the `tm` CLI (`src/cli/tm.ts`) for capture, triage, claim, handoff, unpack/fold, and sync.
- **Optional Adapters:**
  - **GitHub Issues:** 3-way sync with durable outbound push queue (`src/adapters/github.ts`).
  - **Alerts:** Push notifications via `ntfy` and optional Discord CLI (`src/server/alerts.ts`).
  - **Gmail:** Read-only inline email preview, deterministic `auto_check` verification, and local-LLM (Ollama) Gmail triage intake (`src/adapters/gmail.ts`, `src/adapters/verifier.ts`, `src/adapters/gmail_intake.ts`).
  - **Google Calendar:** Read-only event sync and email-to-calendar cross-checking (`src/adapters/calendar.ts`).
  - **OpenACP / Discord Sessions & Monarch:** Link or start agent threads from tasks and optionally inject read-only financial context (`src/adapters/discord_sessions.ts`, `src/adapters/monarch.ts`).

## Requirements

- Node.js 25+ (uses built-in `node:sqlite` and native TypeScript stripping)
- Optional: `gh` CLI for GitHub sync, Ollama for local Gmail triage/unpack planning, Tailscale Serve for zero-token browser auth

## Quick Start

```bash
npm install
npm run build:web
npm start
```

The server listens on `http://127.0.0.1:8787` by default, stores data under `~/.local/share/taskmaster`, and auto-generates a local bearer token at `~/.local/share/taskmaster/local.token`.

### CLI & MCP

```bash
# CLI
node src/cli/tm.ts --help

# MCP server (stdio)
node src/mcp/server.ts
```

## Configuration

Taskmaster reads settings from environment variables and an optional JSON config file at `~/.config/taskmaster/config.json` (override with `TASKMASTER_CONFIG_FILE`, or set `TASKMASTER_CONFIG_FILE=none` to disable). Environment variables take precedence over the JSON config file.

- Copy [.env.example](.env.example) for environment variable reference.
- Copy [config.example.json](config.example.json) to `~/.config/taskmaster/config.json` to customize owner identity, areas, GitHub repo mapping rules, workspaces, and Gmail intake filters without modifying tracked code.

## Development & Tests

```bash
npm run typecheck
npm test
npm run build:web
```
