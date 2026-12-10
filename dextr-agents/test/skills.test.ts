import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ROOT = join(import.meta.dirname, '..', 'doss-skills');

describe('DOSS skills', () => {
  it('every skill has valid frontmatter with a name and a description', () => {
    for (const group of ['builtin', 'learned'].filter((g) => existsSync(join(ROOT, g)))) {
      for (const dir of readdirSync(join(ROOT, group))) {
        const file = join(ROOT, group, dir, 'SKILL.md');
        if (!existsSync(file)) continue;
        const fm = readFileSync(file, 'utf8').match(/^---\n([\s\S]*?)\n---/)?.[1];
        expect(fm, `${group}/${dir} has frontmatter`).toBeTruthy();
        const meta = parse(fm!) as { name?: string; description?: string };
        expect(meta.name, `${group}/${dir} name`).toBe(dir);
        expect(typeof meta.description, `${group}/${dir} description`).toBe('string');
      }
    }
  });
});
