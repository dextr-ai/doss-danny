import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** The repo root: the nearest folder above cwd that has hotels/_base. (mastra dev runs from .mastra/output.) */
export function repoRoot(start = process.cwd()): string {
  if (process.env.DEXTR_ROOT) return resolve(process.env.DEXTR_ROOT);
  let dir = resolve(start);
  while (!existsSync(join(dir, 'hotels', '_base'))) {
    const up = dirname(dir);
    if (up === dir) throw new Error(`Could not find hotels/_base above ${start}; set DEXTR_ROOT`);
    dir = up;
  }
  return dir;
}

export const hotelsDir = (root = repoRoot()) => join(root, 'hotels');
/** LibSQL URL for a file under data/ (created if missing; LibSQL won't create it). */
export function dataUrl(name: string, root = repoRoot()): string {
  mkdirSync(join(root, 'data'), { recursive: true });
  return `file:${join(root, 'data', name)}`;
}

/** Danny's operational database. DOSS reads it; override with DANNY_DB_URL. */
export const dannyDbUrl = () => process.env.DANNY_DB_URL ?? dataUrl('danny.db');

