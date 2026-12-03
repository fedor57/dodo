#!/usr/bin/env node
// Bundle the web UI (public/app.ts and what it imports) into public/dist/app.js.
// The server runs this on start (and keeps watching in dev mode); `npm run build` runs it alone.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const options: esbuild.BuildOptions = {
  entryPoints: [path.join(ROOT, 'public/app.ts')],
  outfile: path.join(ROOT, 'public/dist/app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  sourcemap: 'linked',
  logLevel: 'warning',
};

// watch: rebuild on every change until the process ends.
export async function buildUi({ watch = false }: { watch?: boolean } = {}): Promise<void> {
  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.rebuild();
    await ctx.watch();
  } else await esbuild.build(options);
}

if (import.meta.main) {
  await buildUi();
  console.log('public/dist/app.js');
}
