#!/usr/bin/env node
// Create a new Space repo (working copy, storage v3) from the template.
// Usage: node scripts/init-space.ts <dir> --name Personal --owner you@example.com [--owner-name You]
//        [--timezone Europe/London] [--color red] [--remote git@github.com:you/dodo-personal.git]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serializeSpace } from '../server/format.ts';
import type { SpaceFile } from '../server/types.ts';

export const TEMPLATE = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'examples/space-template');

export interface InitSpaceOptions {
  name: string;
  owner: string;
  ownerName?: string;
  timezone?: string;
  color?: string;
  remote?: string;
}

export function initSpace(dir: string, { name, owner, ownerName, timezone = 'Europe/London', color = 'red', remote }: InitSpaceOptions) {
  for (const f of ['space.yaml']) if (fs.existsSync(path.join(dir, f))) throw new Error(`${dir} already has a ${f}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(TEMPLATE, dir, { recursive: true });
  const space: SpaceFile = { name, color, timezone, plan: 'off', goals: [], boards: [], slots: {}, slots_weekend: {}, members: [{ email: owner, name: ownerName || owner.split('@')[0], role: 'owner' }], order: [], extra: {} };
  fs.writeFileSync(path.join(dir, 'space.yaml'), serializeSpace(space));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
  }
}

export function commitAll(dir: string, message: string) {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=dodo-bot', '-c', 'user.email=dodo-bot@users.noreply.github.com', 'commit', '-q', '-m', message], { cwd: dir });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
  const dir = args[0];
  if (!dir || !opt('name') || !opt('owner')) {
    console.error('Usage: node scripts/init-space.ts <dir> --name <Name> --owner <email> [--owner-name <name>] [--timezone <tz>] [--color <color>] [--remote <git url>]');
    process.exit(1);
  }
  initSpace(path.resolve(dir), { name: opt('name')!, owner: opt('owner')!, ownerName: opt('owner-name'), timezone: opt('timezone'), color: opt('color'), remote: opt('remote') });
  commitAll(path.resolve(dir), 'Create Space');
  console.log(`Created Space "${opt('name')}" in ${dir}`);
}
