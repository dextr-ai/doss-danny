import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * Shared-secret check that fails closed: with no secret configured, everything is refused unless
 * the escape hatch env var is "1" (local experiments only).
 */
export function secretMatches(given: string | undefined, secret: string | undefined, allowUnauthenticatedEnv: string): boolean {
  if (!secret) return process.env[allowUnauthenticatedEnv] === '1';
  return given !== undefined && timingSafeEqual(digest(given), digest(secret));
}

import { SimpleAuth } from '@mastra/core/server';

/**
 * Bearer-token auth for a Mastra server's built-in API and Studio. Fails closed: refuses to start
 * without a key unless the escape hatch env var is "1" (local experiments only).
 */
export function serverAuth(service: string, key: string | undefined, allowUnauthenticatedEnv: string) {
  if (!key) {
    if (process.env[allowUnauthenticatedEnv] === '1') return undefined;
    throw new Error(`${service}: set an API key for its Mastra API and Studio, or ${allowUnauthenticatedEnv}=1 for local experiments`);
  }
  return new SimpleAuth({ tokens: { [key]: { id: `${service}-operator`, name: `${service} operator`, role: 'admin' } } });
}
