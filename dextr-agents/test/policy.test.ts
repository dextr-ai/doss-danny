import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { approverName, approverPhrase, codeApproval, notLiveYetLabel, parseCodeApproval, withPolicy } from '../src/doss/policy.js';
import { renderSop } from '../src/hotelkit/sop.js';
import { formatTopicView, topicView } from '../src/hotelkit/topics.js';
import { loadHotel } from '../src/hotelkit/load.js';
import { fixtureHotelsDir } from './helpers.js';

const REPO = join(import.meta.dirname, '..');

describe('code approval policy', () => {
  it('reads owner or dextr; anything else falls back to owner with a warning', () => {
    expect(parseCodeApproval(undefined)).toEqual({ policy: 'owner' });
    expect(parseCodeApproval('')).toEqual({ policy: 'owner' });
    expect(parseCodeApproval('dextr')).toEqual({ policy: 'dextr' });
    expect(parseCodeApproval(' Dextr ')).toEqual({ policy: 'dextr' });
    expect(parseCodeApproval('owner')).toEqual({ policy: 'owner' });
    expect(parseCodeApproval('dextr-team')).toMatchObject({ policy: 'owner', warning: expect.stringMatching(/owner, dextr/) });
    expect(codeApproval({ DOSS_CODE_APPROVAL: 'dextr' })).toBe('dextr');
    expect(codeApproval({})).toBe('owner');
  });

  it('words who approves code to match', () => {
    expect(approverPhrase('owner')).toBe('you approve it');
    expect(approverPhrase('dextr')).toBe('a Dextr engineer approves it');
    expect(approverName('owner')).toBe('the owner');
    expect(notLiveYetLabel('owner')).toBe('Waiting for the code to be built and approved');
    expect(notLiveYetLabel('dextr')).toBe('Waiting for someone from the team to approve it');
  });

  it('fills DOSS’s instructions: no policy placeholder left, hotel placeholders untouched', () => {
    const text = readFileSync(join(REPO, 'src/doss/instructions.md'), 'utf8');
    const owner = withPolicy(text, 'owner');
    const dextr = withPolicy(text, 'dextr');
    for (const t of [owner, dextr]) {
      expect(t).not.toMatch(/\{\{\s*policy\./);
      expect(t).toContain('{{facts.x}}');
      expect(t).toContain('{{explain.<setting>}}');
    }
    expect(owner).not.toMatch(/Dextr engineer/);
    expect(owner).toContain('The owner approves code');
    expect(owner).toContain('"Waiting for the code to be built and approved"');
    expect(dextr).toContain('A Dextr engineer approves code, never the owner');
    expect(dextr).toContain('"Waiting for someone from the team to approve it"');
    expect(withPolicy('{{policy.nope}} {{policy.approver}}', 'owner')).toBe('{{policy.nope}} the owner');
  });

  it('leaves no fixed approver in the skills or the coder’s instructions', () => {
    const skills = join(REPO, 'doss-skills', 'builtin');
    for (const dir of readdirSync(skills)) {
      const text = readFileSync(join(skills, dir, 'SKILL.md'), 'utf8');
      expect(text, dir).not.toMatch(/Dextr engineer|engineer approves|someone from the team to approve/);
    }
    expect(readFileSync(join(REPO, 'src/doss/mastra/agents/coder.ts'), 'utf8')).not.toMatch(/Dextr engineer/);
  });

  it('owners see "Not live yet" under the policy’s label', () => {
    const r = loadHotel(fixtureHotelsDir(), 'resnexus-19175');
    if (!r.ok) throw new Error(r.errors.join('; '));
    const b = r.bundle;
    const s = b.sop!.sections[0];
    const withWaiting = { ...b, sop: { ...b.sop!, sections: [{ ...s, notLiveYet: ['Pets get a welcome treat.'] }] } };
    expect(renderSop(withWaiting, notLiveYetLabel('owner'))).toContain('> **Waiting for the code to be built and approved**\n> - Pets get a welcome treat.');
    expect(renderSop(withWaiting)).toContain('> **Waiting for someone from the team to approve it**');
    expect(formatTopicView(topicView(withWaiting, withWaiting.sop.sections[0]), notLiveYetLabel('owner'))).toContain('## Not live yet (waiting for the code to be built and approved)');
  });
});
