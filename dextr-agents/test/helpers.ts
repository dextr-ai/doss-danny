import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/store.js';

/** A fresh database per test (openDb caches clients by URL, so ':memory:' would be shared). */
export const freshDb = () => openDb(`file:${join(tmpdir(), `dextr-test-${randomUUID()}.db`)}`);

/** An ISO timestamp `days` ago, so tests don't age out of retention windows. */
export const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/**
 * A stand-in for DOSS's BAML editor: each instruction is the JSON the editing model would return, so tests
 * exercise rendering, validation and applying without calling a model.
 */
// A retry appends the checker's findings to the instruction; the stand-in reads only the JSON before them.
const parse = (instruction: string) => JSON.parse(instruction.split('\n\nThe previous attempt was refused')[0]);
export const jsonEditor = {
  EditSopTopic: async (instruction: string) => parse(instruction),
  EditPromptSection: async (instruction: string) => parse(instruction),
  EditKbTopic: async (instruction: string) => parse(instruction),
  EditFacts: async (instruction: string) => parse(instruction),
  EditSetting: async (_key: string, _desc: string, _current: string, instruction: string) => ({ value: parse(instruction) }),
  EditToolSwitches: async (instruction: string) => parse(instruction),
} as unknown as import('../src/doss/baml-edits.js').Editor;

/**
 * A fixed copy of the Lakeside hotel for tests that edit or quote its files (test/fixtures/hotels), next to the
 * live shared base sections. The live hotel is the owner's (DOSS edits it), so tests mustn't depend on its text.
 */
export function copyFixtureHotels(root: string): string {
  const repo = join(import.meta.dirname, '..');
  cpSync(join(repo, 'hotels', '_base'), join(root, 'hotels', '_base'), { recursive: true });
  cpSync(join(repo, 'test', 'fixtures', 'hotels', 'resnexus-19175'), join(root, 'hotels', 'resnexus-19175'), { recursive: true });
  return join(root, 'hotels');
}

let fixtureDir: string | undefined;
/** A hotels/ folder with the fixture hotel (read-only use; made once per test file). */
export function fixtureHotelsDir(): string {
  if (!fixtureDir) {
    const root = mkdtempSync(join(tmpdir(), 'fixture-hotels-'));
    cpSync(join(import.meta.dirname, '..', 'pms'), join(root, 'pms'), { recursive: true }); // the loader reads pms/ beside hotels/
    fixtureDir = copyFixtureHotels(root);
  }
  return fixtureDir;
}
