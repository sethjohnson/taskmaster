import type http from 'node:http';
import type { SyncDelta } from '../shared/types.ts';

interface SseClient {
  id: number;
  res: http.ServerResponse;
}

export class SseHub {
  private clients = new Map<number, SseClient>();
  private nextId = 1;
  private keepaliveTimer: NodeJS.Timeout | null = null;

  startKeepalive(intervalMs = 25000): void {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        client.res.write(': keepalive\n\n');
      }
    }, intervalMs);
    this.keepaliveTimer.unref();
  }

  stop(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    for (const client of this.clients.values()) {
      client.res.end();
    }
    this.clients.clear();
  }

  subscribe(req: http.IncomingMessage, res: http.ServerResponse, latestSeq: number, build?: number): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const hello = build !== undefined ? { latest_seq: latestSeq, build } : { latest_seq: latestSeq };
    res.write(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);

    const id = this.nextId++;
    this.clients.set(id, { id, res });
    req.on('close', () => {
      this.clients.delete(id);
    });
  }

  broadcast(deltas: SyncDelta[]): void {
    if (this.clients.size === 0 || deltas.length === 0) return;
    for (const delta of deltas) {
      const frame = `id: ${delta.seq}\nevent: delta\ndata: ${JSON.stringify(delta)}\n\n`;
      for (const client of this.clients.values()) {
        client.res.write(frame);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
