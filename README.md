# Taskmaster

Tailnet-private personal and human+agent task hub backed by SQLite WAL, incremental delta sync, SSE live updates, and the `tm` CLI.

## Development

```bash
npm install
npm run typecheck
npm test
```

## Server & CLI

- Start locally: `npm start` (defaults to `127.0.0.1:8787`, data under `~/.local/share/taskmaster`)
- CLI: `node src/cli/tm.ts --help` (or `tm` symlink in `~/bin/tm`)
