#!/usr/bin/env node
// Create the device token of a wall board (deploy/board.md). The token goes to a private file
// (mode 600) and is never printed; the config keeps only its SHA-256. Restart the server afterwards,
// then open https://<server>/board?token=<the token> once on the device.
// Usage: node scripts/board-token.ts --board <space>[/<board name>] [--name kitchen] [--out ~/.config/dodo/board-kitchen.token] [--config data/config.json]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { BoardConfig } from '../server/types.ts';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name: string): string | undefined => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const home = (p: string) => p.replace(/^~(?=\/)/, process.env.HOME ?? '~');

const board = arg('board') || arg('space') || (console.error('--board is required: "<space>/<board name>", or "<space>" for its first board'), process.exit(1));
const space = board.split('/')[0]!;
const name = arg('name') || 'kitchen';
const out = path.resolve(home(arg('out') || `~/.config/dodo/board-${name}.token`));
const configPath = path.resolve(arg('config') || path.join(ROOT, 'data/config.json'));

const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { boards?: BoardConfig[]; spaces?: { id: string }[] };
if (!config.spaces?.some(s => s.id === space)) { console.error(`No Space "${space}" in ${configPath}`); process.exit(1); }
const token = crypto.randomBytes(32).toString('base64url');
const old = config.boards?.find(b => b.name === name);
const boards = config.boards = (config.boards || []).filter(b => b.name !== name);
const { space: _old, ...rest } = old ?? {}; // older configs named only the Space
boards.push({ ...rest, name, board, sha256: crypto.createHash('sha256').update(token).digest('hex') });

fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
fs.writeFileSync(out, token + '\n', { mode: 0o600 });
fs.chmodSync(out, 0o600);
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
console.log(`Board "${name}" (${board}): token saved to ${out}${old ? ' (it replaces the old one, which stops working)' : ''}.`);
console.log('Restart the dodo server, then open /board?token=<the token> once on the device.');
