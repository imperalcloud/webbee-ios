import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Every look of Webbee iOS lives in one centralized place (canonical parity with Webbee Desktop):
 * components carry layout, spacing, typography scale and semantic ink roles (text-body, text-muted,
 * text-primary, ...); fill, border color, radius, shadow and arbitrary values come from named classes
 * in @imperal/design-tokens / @imperal/ui-kit or src/styles/index.css + src/features/mobile/mobile.css.
 *
 * Each existing file may hold at most the look classes recorded in styleGuard.baseline.json, and that
 * count only goes down. Any new file starts at zero.
 */
const ROOT = join(__dirname, '..', '..', '..');
const BASELINE = join(__dirname, 'styleGuard.baseline.json');

const LOOK =
  /^(?:[a-z0-9-]+:)*!?(?:bg-|rounded|shadow|ring-(?!0$|1$|2$|inset$|offset)|accent-|from-|via-|to-|border-(?:hair|primary|danger|success|warning|info|transparent|subtle|default|strong|app|panel|card|surface|white|black|gray|zinc|slate|neutral|current|\[))|\[/;

const CLASS_STRING = /(?:className=|\? |: |\+ |\(|, )(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'locales') continue;
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

export function lookClasses(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(CLASS_STRING)) {
    const text = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ');
    if (!/^[\w\s:/.[\]()%#!,-]*$/.test(text) || !/[a-z]-/.test(text)) continue;
    for (const token of text.split(/\s+/)) if (token && LOOK.test(token)) found.push(token);
  }
  return found;
}

function measure(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of files(join(ROOT, 'src')).sort()) {
    const n = lookClasses(readFileSync(f, 'utf8')).length;
    if (n > 0) counts[relative(ROOT, f).split('\\').join('/')] = n;
  }
  return counts;
}

describe('one place for every look', () => {
  it('a component never adds a fill, border colour, radius, shadow or arbitrary value of its own', () => {
    const now = measure();
    if (process.env.UPDATE_STYLE_BASELINE === '1') {
      writeFileSync(BASELINE, JSON.stringify(now, null, 2) + '\n');
    }
    const base: Record<string, number> = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const grew = Object.entries(now)
      .filter(([f, n]) => n > (base[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${base[f] ?? 0})`);
    expect(grew, "move the look into a named class in src/styles/index.css or use the kit's").toEqual([]);
  });

  it('the baseline only records what is still there', () => {
    const now = measure();
    const base: Record<string, number> = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const stale = Object.entries(base)
      .filter(([f, n]) => (now[f] ?? 0) < n)
      .map(([f, n]) => `${f}: ${now[f] ?? 0} now, baseline ${n} - lower it`);
    expect(stale).toEqual([]);
  });

  it('recognises a look class and leaves layout and ink alone', () => {
    expect(
      lookClasses(
        '<div className="flex gap-2 px-3 text-muted text-xs bg-app rounded-xl border border-hair hover:bg-card w-[320px]" />'
      )
    ).toEqual(['bg-app', 'rounded-xl', 'border-hair', 'hover:bg-card', 'w-[320px]']);
    expect(lookClasses('<div className="surface-overlay menu-pad flex flex-col text-body" />')).toEqual([]);
  });
});
