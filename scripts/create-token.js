#!/usr/bin/env node
// Create an API token for a local tool (the MCP server, a script) acting as a Space member.
// The token goes to a private file (mode 600) and is never printed; the config keeps only its
// SHA-256. Restart the server afterwards.
// Usage: node scripts/create-token.js --email you@example.com [--name claude] [--client "Claude Code"] [--out ~/.config/dodo/token] [--config data/config.json]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const home = p => p.replace(/^~(?=\/)/, process.env.HOME);

const email = arg('email') || (console.error('--email is required (a member of the Spaces the tool may use)'), process.exit(1));
const name = arg('name', 'mcp');
const client = arg('client'); // how the agent signs in request threads (default: the name)
const out = path.resolve(home(arg('out', '~/.config/dodo/token')));
const configPath = path.resolve(arg('config', path.join(ROOT, 'data/config.json')));

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const token = crypto.randomBytes(32).toString('base64url');
config.apiTokens = (config.apiTokens || []).filter(t => t.name !== name);
config.apiTokens.push({ name, ...(client ? { client } : {}), email, sha256: crypto.createHash('sha256').update(token).digest('hex'), created: new Date().toISOString().slice(0, 10) });

fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
fs.writeFileSync(out, token + '\n', { mode: 0o600 });
fs.chmodSync(out, 0o600);
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
console.log(`Token "${name}" for ${email} saved to ${out} (a token with the same name was replaced).`);
console.log('Restart the dodo server to use it.');
