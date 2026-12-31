// Proof labels under an answer, the Guide's lines, late answers (frame pipeline spec v1 §D, kernel contract K2).
// Pure: the views turn an agent event into timeline notes with these; the Rust side acks late finals.

export const WRONG_SHOWN = 3; // owner-facing: at most three wrong labels, the rest as "+N"
const MODES = ['fast', 'normal', 'strict'] as const;
export type ProofMode = (typeof MODES)[number] | '';

export interface ProofWrong {
  label: string;
  claim: string;
  why: string;
}

export interface Proof {
  line: string;
  wrong: ProofWrong[];
}

const oneLine = (v: unknown): string => String(v ?? '').split(/\s+/).filter(Boolean).join(' ');

/** `final.proof` normalized, or null when the kernel sent none. */
export function parseProof(raw: unknown): Proof | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const line = oneLine(r.line);
  const wrong: ProofWrong[] = [];
  for (const w of Array.isArray(r.wrong) ? r.wrong : []) {
    if (!w || typeof w !== 'object') continue;
    const o = w as Record<string, unknown>;
    const claim = oneLine(o.claim);
    if (!claim) continue;
    wrong.push({ label: oneLine(o.label), claim, why: oneLine(o.why) });
  }
  if (!line && wrong.length === 0) return null;
  return { line, wrong };
}

/** A proof mode the client knows, else "" (never guessed). */
export function parseMode(raw: unknown): ProofMode {
  const m = String(raw ?? '').trim().toLowerCase();
  return (MODES as readonly string[]).includes(m) ? (m as ProofMode) : '';
}

/** The quiet lines under an answer: the closing line (with the mode when it is not the plain one), then one line per
 * wrong label, at most WRONG_SHOWN and "+N" for the rest. */
export function proofLines(proof: Proof | null, mode: unknown = ''): string[] {
  if (!proof) return [];
  const m = parseMode(mode);
  const lines: string[] = [];
  if (proof.line) lines.push(m && m !== 'normal' ? `proof (${m}): ${proof.line}` : `proof: ${proof.line}`);
  for (const w of proof.wrong.slice(0, WRONG_SHOWN)) {
    lines.push(`  ✗ ${w.label ? `[${w.label}] ` : ''}${w.claim}${w.why ? ` -- ${w.why}` : ''}`);
  }
  if (proof.wrong.length > WRONG_SHOWN) lines.push(`  +${proof.wrong.length - WRONG_SHOWN}`);
  return lines;
}

/** The Guide's own line inside the turn (frame `guide`: opening / beat / ack_steer), "" when empty. */
export function guideLine(evt: { text?: unknown }): string {
  return oneLine(evt.text);
}

/** False only for a milestone final of a long run: the run goes on (the Rust side says so in `ends_run`). */
export function finalEndsRun(evt: Record<string, unknown>): boolean {
  return evt.ends_run !== false;
}

/** `final.kernel_notes`: one line each, empties dropped; [] when the kernel sent none (terminal: render.py). */
export function kernelNotes(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(oneLine).filter(Boolean) : [];
}

/** The tiers' product names (not translated; the same names the tier pickers show). */
export const TIER_NAMES = { webbeesmart: 'WebbeeSmart', supersmart: 'SuperSmart', ultrasmart: 'UltraSmart' } as const;
const TIERS = Object.keys(TIER_NAMES) as Array<keyof typeof TIER_NAMES>;
export type Speaker = 'guide' | keyof typeof TIER_NAMES | '';

/** Who answered (`final.answered_by`, else the final's `tier`): the Guide or a known tier, else "" (never guessed). */
export function answeredBy(evt: { answered_by?: unknown; tier?: unknown }): Speaker {
  for (const v of [evt.answered_by, evt.tier]) {
    const s = String(v ?? '').trim().toLowerCase();
    if (s === 'guide' || (TIERS as readonly string[]).includes(s)) return s as Speaker;
  }
  return '';
}

/** The strict line is said once per turn: only when the mode turns strict from anything else (render.py
 * proof_mode_changed). */
export function strictRaised(prev: unknown, next: unknown): boolean {
  return parseMode(next) === 'strict' && parseMode(prev) !== 'strict';
}

export interface FinalLabels {
  guide: string;
  waiting: string;
  kernel: string;
}

/** The quiet lines under a final, in order: who answered and whether it waits for the person's reply, then the
 * proof lines, then the kernel's notes when the person turned them on. */
export function finalNotes(
  evt: { answered_by?: unknown; tier?: unknown; awaits_reply?: unknown; proof?: unknown; proof_mode?: unknown;
    kernel_notes?: unknown },
  showKernelNotes: boolean,
  labels: FinalLabels,
): string[] {
  const who = answeredBy(evt);
  const guideLabel = (() => {
    const raw = (labels.guide || '').trim();
    if (!raw || /^(guide|гид)$/i.test(raw)) return 'Webbee';
    return raw;
  })();
  const head = [who === 'guide' ? guideLabel : who ? TIER_NAMES[who] : '', evt.awaits_reply === true ? labels.waiting : '']
    .filter(Boolean)
    .join(' · ');
  const notes = showKernelNotes ? kernelNotes(evt.kernel_notes) : [];
  return [
    ...(head ? [head] : []),
    ...proofLines(parseProof(evt.proof), evt.proof_mode),
    ...(notes.length ? [labels.kernel, ...notes.map((n) => `  ${n}`)] : []),
  ];
}

// spec v1 §P (kernel P-b4): what an open plan item still needs -- its answer, what it waits for, or the proof level it
// lacks, as the kernel sends them on the todo item. The same words as Webbee's proof_note. "" when none was sent or
// the item is done, so the row stays as it was.
export const PLAN_NOTE_CHARS = 120;

export interface PlanItemProof {
  status?: string;
  level?: { have?: number; need?: number; words?: string };
  waits_for?: string;
  answered?: string;
  depends_on?: number[];
  waiting_on_deps?: number[];
}

function depNums(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const x of raw) {
    if (typeof x === 'boolean') continue;
    const n = Number(x);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

export function planItemNote(item: PlanItemProof | null | undefined): string {
  if (!item || item.status === 'completed' || item.status === 'cancelled') return '';
  const answered = oneLine(item.answered);
  const waits = oneLine(item.waits_for);
  const deps = depNums(item.waiting_on_deps);
  let note = '';
  if (answered) note = `answered: ${answered}`;
  else if (waits) note = `waits for: ${waits}`;
  else if (deps.length > 0) note = `after ${deps.map((n) => `#${n}`).join(', ')}`;
  else if (item.level && Number(item.level.need ?? 0) > Number(item.level.have ?? 0)) note = oneLine(item.level.words);
  return note.length <= PLAN_NOTE_CHARS ? note : `${note.slice(0, PLAN_NOTE_CHARS - 1).trimEnd()}…`;
}
