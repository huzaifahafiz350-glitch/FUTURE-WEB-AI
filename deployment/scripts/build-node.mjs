// Bundles a Node service: node deployment/scripts/build-node.mjs apps/api src/index.ts [more entries]
import { existsSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const [app, ...entries] = process.argv.slice(2)
const root = resolve(fileURLToPath(import.meta.url), '../../..'), dir = resolve(root, app)
if (!app || !entries.length || !dir.startsWith(resolve(root, 'apps'))) throw new Error('Usage: build-node.mjs apps/<name> <entry.ts> [entry.ts]')
const require = createRequire(resolve(dir, 'dist/index.js'))
rmSync(resolve(dir, 'dist'), { recursive: true, force: true })
await build({
  absWorkingDir: dir,
  entryPoints: Object.fromEntries(entries.map((e) => [basename(e, '.ts'), resolve(dir, e)])),
  outdir: 'dist', bundle: true, splitting: true, platform: 'node', target: 'node22', format: 'esm', sourcemap: true, logLevel: 'info',
  // Our own packages are TypeScript source and go into the bundle. Everything from npm stays in node_modules.
  plugins: [{ name: 'npm-external', setup(b) { b.onResolve({ filter: /^[^./]/ }, (a) => {
    if (a.kind === 'entry-point' || a.path.startsWith('@fwai/')) return
    // A package that npm placed inside packages/* would be missing when the service starts. Stop here instead.
    if (!a.path.startsWith('node:') && !require.resolve.paths(a.path)?.some((p) => existsSync(resolve(p, a.path.split('/').slice(0, a.path[0] === '@' ? 2 : 1).join('/'))))) return { errors: [{ text: `${a.path} cannot be found from ${app}. Use one version of it in every package.json.` }] }
    return { path: a.path, external: true }
  }) } }],
})
