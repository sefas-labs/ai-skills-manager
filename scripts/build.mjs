// Bundles the extension host code and the dashboard webview with esbuild.
//   node scripts/build.mjs               development build (sourcemaps)
//   node scripts/build.mjs --production  minified, no sourcemaps
//   node scripts/build.mjs --watch
import * as esbuild from 'esbuild';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

const production = process.argv.includes('--production');
const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const watch = process.argv.includes('--watch');

// Same id in both bundles: the dashboard warns when it runs against an extension
// host from another build (installed over without reloading the window).
const buildId = Date.now().toString(36);

const common = {
  bundle: true,
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  minify: production,
  sourcemap: production ? false : 'linked',
  logLevel: 'info',
  legalComments: 'none',
};

const configs = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
  },
  {
    // Command line (ai-skills-manager check / snapshot): plain Node, no vscode.
    ...common,
    entryPoints: ['src/cli.ts'],
    outfile: 'dist/cli.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    banner: { js: '#!/usr/bin/env node' },
    define: { ...common.define, __VERSION__: JSON.stringify(packageVersion) },
  },
  {
    ...common,
    entryPoints: ['src/webview/main.ts'],
    outfile: 'dist/webview.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2020',
  },
];

// Start clean so stale sourcemaps never end up in a package.
rmSync('dist', { recursive: true, force: true });

// Codicons (VS Code's icon font, CC BY 4.0) for the dashboard: assets only, no code.
mkdirSync('dist/codicons', { recursive: true });
for (const f of ['codicon.css', 'codicon.ttf']) copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `dist/codicons/${f}`);

if (watch) {
  for (const c of configs) {
    const ctx = await esbuild.context(c);
    await ctx.watch();
  }
  console.log('[build] watching…');
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
  // npm links `bin` itself; this lets `node dist/cli.js` and `./dist/cli.js` both work from a checkout.
  chmodSync('dist/cli.js', 0o755);
}
