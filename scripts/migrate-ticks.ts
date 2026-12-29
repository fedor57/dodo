#!/usr/bin/env node
// Once: move the completions of repeating tasks from log/*.md into the task files (`ticks`,
// docs/storage-format.md, Completion).
// Usage: node scripts/migrate-ticks.ts <space-dir>... [--apply]
// Without --apply it only lists what it would do. With it: one commit per Space that has a log/, which is
// removed; nothing is pushed. A Space with uncommitted changes, or with ticks already, stops the run.
//
// A log line says when a task was ticked, not for which occurrence. Git does: the commit that added the line
// changed the task's `due`, and the old value is the occurrence. A later commit that put `due` back there (or
// before it) undid it. A line git does not explain is reported, not guessed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpace } from '../server/format.ts';
import { parseTask, sortTicks, ticksOut } from '../server/kinds/task.ts';
import { dumpYaml } from '../server/yaml.ts';
import type { Tick } from '../server/types.ts';

const LINE = /^- (\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?) \[\[([^\]|]+?)(?:\|[^\]]*)?\]\]/;

export interface TickMigration {
  /** task path -> its ticks */
  ticks: Map<string, Tick[]>;
  /** log lines that give no tick because the completion was taken back, or made again */
  undone: string[];
  /** log lines git does not explain, and why */
  unknown: { line: string; why: string }[];
  log: string[];
}

export function planTicks(dir: string): TickMigration {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  if (git('status', '--porcelain').trim()) throw new Error(`${dir}: uncommitted changes`);
  const out: TickMigration = { ticks: new Map(), undone: [], unknown: [], log: [] };
  const logDir = path.join(dir, 'log');
  out.log = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter(f => f.endsWith('.md')).sort().map(f => `log/${f}`) : [];
  const tz = parseSpace(fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8')).timezone;
  const show = (rev: string, file: string): string | null => { try { return git('show', `${rev}:${file}`); } catch { return null; } };
  const linesOf = (text: string | null): string[] => (text ?? '').split('\n').filter(l => l.trim());
  const dueAt = (rev: string, file: string): string | null => {
    const text = show(rev, file);
    try { return text === null ? null : parseTask(text, file.replace(/\.yaml$/, ''), tz).due; } catch { return null; }
  };

  // The history of a task's file, oldest first, with the path it had: [commit, file].
  const histories = new Map<string, [string, string][]>();
  const historyOf = (task: string): [string, string][] => {
    let h = histories.get(task);
    if (!h) {
      h = git('log', '--follow', '--format=%x00%H', '--name-status', '--', `${task}.yaml`).split('\0').filter(Boolean).flatMap((c): [string, string][] => {
        const [sha = '', ...files] = c.trim().split('\n').filter(Boolean);
        const file = files.at(-1)?.split('\t').at(-1);
        return file ? [[sha, file]] : [];
      }).reverse();
      histories.set(task, h);
    }
    return h;
  };

  const found: { line: string; task: string; due: string; at: string; order: number }[] = [];
  for (const file of out.log) {
    const now = linesOf(fs.readFileSync(path.join(dir, file), 'utf8'));
    // The log only grows at its end (a rename rewrites links in place), so the Nth line now is the Nth line
    // then: the first commit in which the file had N lines added it.
    const added: string[] = [];
    let stable = true;
    for (const sha of git('log', '--reverse', '--format=%H', '--', file).split('\n').filter(Boolean)) {
      const lines = linesOf(show(sha, file));
      if (lines.length < added.length) stable = false;
      while (added.length < lines.length) added.push(sha);
    }
    for (const [i, line] of now.entries()) {
      const no = (why: string) => { out.unknown.push({ line, why }); };
      const m = LINE.exec(line);
      if (!m) { no('not a line of a completion'); continue; }
      const at = m[1]!, task = m[2]!.trim(), commit = added[i];
      if (!stable || !commit) { no('the log was edited by hand: its commit is not known'); continue; }
      if (!linesOf(show(commit, file))[i]?.startsWith(`- ${at} `)) { no('the line was changed by hand'); continue; }
      if (!fs.existsSync(path.join(dir, `${task}.yaml`))) { no('the task is gone'); continue; }
      const h = historyOf(task), k = h.findIndex(([sha]) => sha === commit);
      if (k < 0) { no('the commit that added the line did not change the task'); continue; }
      const [, was] = h[k]!;
      const before = dueAt(`${commit}~1`, was), after = dueAt(commit, was);
      if (!before || !after || after <= before) { no('the commit that added the line did not move `due` on'); continue; }
      // Undone: a later commit put `due` back to this occurrence, or before it (it is to be done again).
      let last = after, undone = false;
      for (const [sha, f] of h.slice(k + 1)) {
        const due = dueAt(sha, f);
        if (due && last > before && due <= before) { undone = true; break; }
        if (due) last = due;
      }
      if (undone) out.undone.push(`${line} (for ${before.replace('T', ' ')})`);
      else found.push({ line, task, due: before, at, order: found.length });
    }
  }
  for (const [task, list] of Map.groupBy(found, x => x.task)) {
    const latest = list.toSorted((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
    const ticks = sortTicks(latest.map(({ due, at }) => ({ due, at })));
    for (const x of latest) if (!ticks.some(t => t.due === x.due && t.at === x.at)) out.undone.push(`${x.line} (for ${x.due.replace('T', ' ')}, ticked again later)`);
    if (parseTask(fs.readFileSync(path.join(dir, `${task}.yaml`), 'utf8'), task, tz).ticks.length) throw new Error(`${dir}: ${task}.yaml has ticks already`);
    out.ticks.set(task, ticks);
  }
  return out;
}

export function applyTicks(dir: string, m: TickMigration): void {
  if (!m.log.length) return;
  for (const [task, ticks] of m.ticks) { // at the end of the file: nothing else in it is touched
    const file = path.join(dir, `${task}.yaml`), text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${text}${text.endsWith('\n') ? '' : '\n'}${dumpYaml({ ticks: ticksOut(ticks) })}`);
  }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=dodo-bot', '-c', 'user.email=dodo-bot@users.noreply.github.com', ...args], { cwd: dir });
  git('rm', '-q', '--', ...m.log);
  git('commit', '-q', '-a', '-m', 'Repeating tasks: ticks live in the task, log/ is gone');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), apply = args.includes('--apply');
  const dirs = args.filter(a => !a.startsWith('--')).map(d => path.resolve(d));
  if (!dirs.length) { console.error('Usage: node scripts/migrate-ticks.ts <space-dir>... [--apply]'); process.exit(1); }
  const all = dirs.map(dir => ({ dir, m: planTicks(dir) })); // every Space is checked before one is changed
  for (const { dir, m } of all) {
    const n = [...m.ticks.values()].reduce((a, t) => a + t.length, 0);
    console.log(`${path.basename(dir)}: ${m.log.length ? `${n} ticks in ${m.ticks.size} tasks, ${m.undone.length} undone, ${m.unknown.length} not explained; removes ${m.log.join(', ')}` : 'nothing to do'}`);
    for (const [task, ticks] of m.ticks) { console.log(`  ${task}.yaml`); for (const t of ticks) console.log(`    ${t.due.replace('T', ' ')}: ${t.at}`); }
    for (const l of m.undone) console.log(`  no tick, undone: ${l}`);
    for (const x of m.unknown) console.log(`  NOT EXPLAINED, no tick (${x.why}): ${x.line}`);
    if (apply) applyTicks(dir, m);
  }
  console.log(apply ? 'Done: one commit per Space that had a log/.' : 'Dry run: nothing was changed (--apply does it).');
}
