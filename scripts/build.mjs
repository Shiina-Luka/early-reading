import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(root, 'apps', 'desktop');
const outDir = path.join(appDir, 'dist');
const rendererOut = path.join(outDir, 'renderer');

await rm(outDir, { recursive: true, force: true });
await mkdir(rendererOut, { recursive: true });

const common = {
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  logLevel: 'info',
  sourcemap: false,
};

await build({
  ...common,
  entryPoints: [path.join(appDir, 'electron', 'main.ts')],
  outfile: path.join(outDir, 'main.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});

await build({
  ...common,
  entryPoints: [path.join(appDir, 'electron', 'preload.ts')],
  outfile: path.join(outDir, 'preload.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});

await build({
  ...common,
  entryPoints: [path.join(appDir, 'src', 'renderer.ts')],
  outfile: path.join(rendererOut, 'renderer.js'),
  platform: 'browser',
  format: 'iife',
  target: 'chrome130',
});

await cp(path.join(appDir, 'src', 'index.html'), path.join(rendererOut, 'index.html'));
await cp(path.join(appDir, 'src', 'style.css'), path.join(rendererOut, 'style.css'));
await cp(path.join(appDir, 'src', 'assets'), path.join(rendererOut, 'assets'), { recursive: true });

console.log('Built Electron main, preload, renderer and static assets into apps/desktop/dist');
