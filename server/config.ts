// data/config.json: read once on start and normalised. Usage of the server:
//   node server/server.ts [config.json]   (default: $DODO_CONFIG or data/config.json)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './types.ts';

/** The checkout: public/ and data/ are found from here. */
export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Read the config named on the command line (or $DODO_CONFIG, or data/config.json). Space paths
 * become absolute, GitHub App settings go into the environment, and dev mode off this machine exits. */
export async function loadConfig(): Promise<{ config: Config; configPath: string }> {
  const configPath = path.resolve(process.argv[2] || process.env.DODO_CONFIG || path.join(ROOT, 'data/config.json'));
  const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as Config;
  // Space paths are relative to the config file.
  for (const s of config.spaces || []) s.path = path.resolve(path.dirname(configPath), s.path);
  // GitHub App settings may come from the config instead of the environment.
  if (config.github?.appId && !process.env.GITHUB_APP_ID) {
    process.env.GITHUB_APP_ID = String(config.github.appId);
    process.env.GITHUB_APP_PRIVATE_KEY_PATH = config.github.privateKeyPath.replace(/^~(?=\/)/, process.env.HOME || '~');
  }

  // Dev mode signs everyone in as devEmail: only ever on this machine.
  if (config.auth?.mode === 'dev' && !['127.0.0.1', 'localhost', '::1'].includes(process.env.HOST || config.host || '127.0.0.1')) {
    console.error('auth.mode "dev" is only allowed with host 127.0.0.1 / localhost.');
    process.exit(1);
  }
  return { config, configPath };
}

/** How people in the browser sign in: Cloudflare Access unless the config says dev. */
export const authMode = (config: Config): 'cloudflare' | 'dev' => config.auth?.mode || 'cloudflare';
