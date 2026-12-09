import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { TaskStore } from '../db/store.ts';
import { getOwnerActor } from './config.ts';

export interface AuthContext {
  actor: string;
  via: 'tailscale' | 'bearer';
  scopes: string[];
}

export interface AuthConfig {
  allowedTailscaleUser?: string;
  staticToken?: string;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function ensureLocalTokenFile(store: TaskStore, tokenPath: string): string {
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing && store.verifyBearerToken(existing)) {
      return existing;
    }
  }
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  const { token } = store.createAuthToken('local-cli', getOwnerActor(), ['read', 'write', 'admin']);
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  return token;
}

export function authenticateRequest(
  req: http.IncomingMessage,
  store: TaskStore,
  config: AuthConfig,
): AuthContext | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const raw = authHeader.slice('Bearer '.length).trim();
    if (config.staticToken) {
      const a = Buffer.from(raw);
      const b = Buffer.from(config.staticToken);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return { actor: 'token', via: 'bearer', scopes: ['read', 'write', 'admin'] };
      }
    }
    const verified = store.verifyBearerToken(raw);
    if (verified) {
      return { actor: verified.actor, via: 'bearer', scopes: verified.scopes };
    }
    return null;
  }

  // Trust Tailscale-User-Login only when arriving via loopback Tailscale Serve proxy
  const tsUser = req.headers['tailscale-user-login'];
  if (typeof tsUser === 'string' && tsUser.trim() && isLoopbackAddress(req.socket.remoteAddress)) {
    const user = tsUser.trim();
    if (config.allowedTailscaleUser && user !== config.allowedTailscaleUser) {
      return null;
    }
    return { actor: user, via: 'tailscale', scopes: ['read', 'write', 'admin'] };
  }

  return null;
}
