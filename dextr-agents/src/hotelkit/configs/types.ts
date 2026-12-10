import { z } from 'zod';

// A config type: one kind of hotel setting owners can change (pets, deposits, closures, add-ons…).
// Each lives in its own module here and is registered in index.ts. rules.yaml is validated against the
// registry, DOSS discovers them through the stack MCP, and SOP sections show them with {{explain.<key>}}.

export type ExplainContext = {
  /** Display name of a room type (unit group) id, from hotel.yaml `rooms`. */
  room: (id: string) => string;
};

export type ConfigType<S extends z.ZodType = z.ZodType> = {
  key: string; // top-level key in rules.yaml
  title: string;
  /** For DOSS: what it controls, when to use it, and how it's enforced. */
  description: string;
  /** True if it can differ per room type (via unit_groups). */
  perRoom: boolean;
  schema: S;
  /** The setting in plain language for owners (markdown). Pure. */
  explain: (value: z.infer<S>, ctx: ExplainContext) => string;
};

export const defineConfig = <S extends z.ZodType>(c: ConfigType<S>) => c;

// ---- shared bits ----
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const unitGroups = z.array(z.union([z.number(), z.string()]).transform(String)).min(1);
export const money = (n: number) => `$${Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2)}`;
/** "a", "a and b", "a, b and c". */
export const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''));
export const rooms = (ids: string[], ctx: ExplainContext) => and(ids.map(ctx.room));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 2026-12-24 as "December 24, 2026". */
export const day = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
/** 2026-12-24 as "December 24" (no year). */
export const monthDay = (iso: string) => day(iso).replace(/, \d+$/, '');
/**
 * Items that repeat in consecutive years (December 25 in 2026, 2027 and 2028), grouped so an explainer can say
 * "every year through 2028". `key` is what must match (dates without the year, and any other fields); order is kept.
 */
export function yearly<T>(items: T[], key: (x: T) => string, year: (x: T) => number): { item: T; years: number[] }[] {
  const out: { item: T; years: number[]; key: string }[] = [];
  for (const x of items) {
    const run = out.find((g) => g.key === key(x) && g.years.at(-1) === year(x) - 1);
    if (run) run.years.push(year(x));
    else out.push({ item: x, years: [year(x)], key: key(x) });
  }
  return out.map(({ item, years }) => ({ item, years }));
}
/** A yearly group's dates in words: "December 25, every year through 2030", or the one date with its year. */
export const yearlyDay = (iso: string, years: number[]) => (years.length > 1 ? `${monthDay(iso)}, every year through ${years.at(-1)}` : day(iso));
/** 20:00 as "8:00 PM". */
export const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
export const list = (lines: string[]) => lines.map((l) => `- ${l}`).join('\n');
/** An override's fields that are actually set (so merging over a base doesn't erase base values). */
export const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
