#!/usr/bin/env node
// Once: rename the week plan files of Spaces from ISO weeks to weeks named by their Sunday
// (plan/2026-W49.yaml -> plan/2026-12-W1.yaml, docs/storage-format.md, Plan files), and rewrite links to them.
// Usage: node scripts/migrate-week-ids.ts <space-dir>... [--apply]
// Without --apply it only lists what it would do. With it: one commit per Space that has such files;
// nothing is pushed. A Space with uncommitted changes, or a name already taken, stops the run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewriteLinks } from '../server/format.ts';
import { periodKind, weekOf } from '../shared/rhythm.ts';
import { addDays, ymd } from '../shared/dates.ts';

/** "2026-W49" -> "2026-12-W1": the same Monday to Sunday; null when it is not an ISO week. */
export function newWeekId(iso: string): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(iso);
  if (!m) return null;
  const jan4 = new Date(Number(m[1]), 0, 4); // always in week 1
  const monday = addDays(jan4, -((jan4.getDay() + 6) % 7) + 7 * (Number(m[2]) - 1));
  const thursday = addDays(monday, 3);
  return Number(m[2]) < 1 || thursday.getFullYear() !== Number(m[1]) ? null : weekOf(ymd(addDays(monday, 6)));
}

export interface Migration { renames: { from: string; to: string }[]; links: string[]; other: string[] }

/** What the migration changes in a Space: files to rename, files with links to them, plan files left as they are. */
export function planMigration(dir: string): Migration {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (git('status', '--porcelain').trim()) throw new Error(`${dir}: uncommitted changes`);
  const out: Migration = { renames: [], links: [], other: [] };
  const files = fs.existsSync(path.join(dir, 'plan')) ? fs.readdirSync(path.join(dir, 'plan')).sort() : [];
  for (const f of files) {
    const id = f.replace(/\.yaml$/, ''), to = f.endsWith('.yaml') ? newWeekId(id) : null;
    if (to) {
      if (files.includes(`${to}.yaml`)) throw new Error(`${dir}: plan/${to}.yaml exists already`);
      out.renames.push({ from: `plan/${id}`, to: `plan/${to}` });
    } else out.other.push(`plan/${f}${periodKind(id) ? '' : ' (not a period!)'}`);
  }
  for (const f of git('ls-files', '-z').split('\0').filter(f => /\.(ya?ml|md)$/.test(f))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    if (out.renames.some(r => rewriteLinks(text, r.from, r.to) !== text)) out.links.push(f);
  }
  return out;
}

export function applyMigration(dir: string, m: Migration): void {
  if (!m.renames.length) return;
  for (const f of m.links) {
    const p = path.join(dir, f);
    fs.writeFileSync(p, m.renames.reduce((text, r) => rewriteLinks(text, r.from, r.to), fs.readFileSync(p, 'utf8')));
  }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=dodo-bot', '-c', 'user.email=dodo-bot@users.noreply.github.com', ...args], { cwd: dir });
  for (const r of m.renames) git('mv', `${r.from}.yaml`, `${r.to}.yaml`);
  git('commit', '-q', '-a', '-m', 'Plan files: weeks are named by their Sunday');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), apply = args.includes('--apply');
  const dirs = args.filter(a => !a.startsWith('--')).map(d => path.resolve(d));
  if (!dirs.length) { console.error('Usage: node scripts/migrate-week-ids.ts <space-dir>... [--apply]'); process.exit(1); }
  const all = dirs.map(dir => ({ dir, m: planMigration(dir) })); // every Space is checked before one is changed
  for (const { dir, m } of all) {
    console.log(`${path.basename(dir)}: ${m.renames.length ? `${m.renames.length} to rename` : 'nothing to do'}`);
    for (const r of m.renames) console.log(`  ${r.from}.yaml -> ${r.to}.yaml`);
    for (const f of m.links) console.log(`  links in ${f}`);
    for (const f of m.other) console.log(`  as it is: ${f}`);
    if (apply) applyMigration(dir, m);
  }
  console.log(apply ? 'Done: one commit per Space that had week files.' : 'Dry run: nothing was changed (--apply does it).');
}
