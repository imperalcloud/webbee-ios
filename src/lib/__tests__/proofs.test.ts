import { describe, expect, it } from 'vitest';
import {
  TIER_NAMES, answeredBy, finalEndsRun, finalNotes, guideLine, kernelNotes, parseMode, parseProof, proofLines, strictRaised,
  planItemNote,
  PLAN_NOTE_CHARS,
} from '../proofs';

describe('proof labels (spec v1 §D, K2)', () => {
  it('draws the closing line and at most three wrong labels', () => {
    const proof = parseProof({
      line: 'L3 checked 2 · L1 read 1',
      counts: { L1: 1, L3: 2 },
      wrong: [1, 2, 3, 4, 5].map((n) => ({ label: 'L3 checked', claim: `claim ${n}`, why: 'no exit 0' })),
    });
    const lines = proofLines(proof, 'normal');
    expect(lines[0]).toBe('proof: L3 checked 2 · L1 read 1');
    expect(lines.slice(1, 4)).toEqual([1, 2, 3].map((n) => `  ✗ [L3 checked] claim ${n} -- no exit 0`));
    expect(lines[4]).toBe('  +2');
  });

  it('names a mode that is not the plain one, and nothing without a proof', () => {
    expect(proofLines(parseProof({ line: 'L1 read 1' }), 'strict')).toEqual(['proof (strict): L1 read 1']);
    expect(proofLines(parseProof(null))).toEqual([]);
    expect(parseProof({ line: '', wrong: [] })).toBeNull();
    expect(parseMode('STRICT')).toBe('strict');
    expect(parseMode('bogus')).toBe('');
  });

  it('keeps a long run going on a milestone final', () => {
    expect(finalEndsRun({ ends_run: false })).toBe(false);
    expect(finalEndsRun({ ends_run: true })).toBe(true);
    expect(finalEndsRun({})).toBe(true); // an older Rust side: every final ends, as before
  });

  it('takes the Guide line as one line', () => {
    expect(guideLine({ text: '  Сейчас   посмотрю тесты. ' })).toBe('Сейчас посмотрю тесты.');
    expect(guideLine({})).toBe('');
  });
});

describe('final metadata (table D gap 4, terminal render.py)', () => {
  const labels = { guide: 'Guide', waiting: 'waiting for your reply', kernel: 'kernel' };

  it('cleans the kernel notes and drops empty ones', () => {
    expect(kernelNotes(['  a   b ', '', null, 'c'])).toEqual(['a b', 'c']);
    expect(kernelNotes('not a list')).toEqual([]);
  });

  it('names the Guide or a known tier, never a guess', () => {
    expect(answeredBy({ answered_by: 'Guide' })).toBe('guide');
    expect(answeredBy({ answered_by: 'bogus', tier: 'supersmart' })).toBe('supersmart');
    expect(answeredBy({ answered_by: 'bogus' })).toBe('');
  });

  it('says strict once per turn', () => {
    expect(strictRaised('', 'strict')).toBe(true);
    expect(strictRaised('normal', 'STRICT')).toBe(true);
    expect(strictRaised('strict', 'strict')).toBe(false);
    expect(strictRaised('strict', 'normal')).toBe(false);
  });

  it('puts who answered and the wait first, then the proof, then the kernel notes only when shown', () => {
    const evt = { answered_by: 'ultrasmart', awaits_reply: true, proof: { line: 'L1 read 1' }, kernel_notes: ['n1'] };
    expect(finalNotes(evt, true, labels)).toEqual([
      `${TIER_NAMES.ultrasmart} · waiting for your reply`, 'proof: L1 read 1', 'kernel', '  n1']);
    expect(finalNotes(evt, false, labels)).toEqual([`${TIER_NAMES.ultrasmart} · waiting for your reply`, 'proof: L1 read 1']);
    expect(finalNotes({ answered_by: 'guide' }, true, labels)).toEqual(['Webbee']);
    expect(finalNotes({ answered_by: 'guide' }, true, { ...labels, guide: 'Гид' })).toEqual(['Webbee']);
    expect(finalNotes({}, true, labels)).toEqual([]);
  });
});


describe('planItemNote (spec v1 §P, kernel P-b4)', () => {
  const level = { have: 1, need: 3, words: 'level now L1 read, needs L3 checked' };
  it('says nothing when the kernel sent no proof fields, or the item is done', () => {
    expect(planItemNote({ status: 'in_progress' })).toBe('');
    expect(planItemNote({ status: 'completed', level })).toBe('');
    expect(planItemNote({ status: 'pending', level: { have: 3, need: 3, words: 'x' } })).toBe('');
  });
  it('gives the answer first, then the wait, then the level still needed', () => {
    expect(planItemNote({ status: 'pending', level })).toBe(level.words);
    expect(planItemNote({ status: 'blocked', waits_for: "the owner's go", level })).toBe("waits for: the owner's go");
    expect(planItemNote({ status: 'blocked', answered: 'yes, ship it', level })).toBe('answered: yes, ship it');
  });
  it('cuts a long answer to one line', () => {
    const note = planItemNote({ status: 'pending', answered: 'word '.repeat(100) });
    expect(note.length).toBeLessThanOrEqual(PLAN_NOTE_CHARS);
    expect(note.endsWith('…')).toBe(true);
  });
  it('shows waiting_on_deps as "after #2, #3" and lets answered/waits_for win', () => {
    expect(planItemNote({ status: 'pending', waiting_on_deps: [2, 3], level })).toBe('after #2, #3');
    expect(planItemNote({ status: 'pending', waiting_on_deps: [2, 3], waits_for: 'owner go', level })).toBe('waits for: owner go');
    expect(planItemNote({ status: 'pending', waiting_on_deps: [2, 3], answered: 'ship it', level })).toBe('answered: ship it');
    expect(planItemNote({ status: 'completed', waiting_on_deps: [2, 3] })).toBe('');
    expect(planItemNote({ status: 'pending', waiting_on_deps: [] })).toBe('');
    expect(planItemNote({ status: 'pending', depends_on: [2] })).toBe('');
  });
});
