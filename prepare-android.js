import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

// Resolve known imports through Node; esbuild otherwise scans inaccessible
// parent directories on managed Windows workspaces.
const workspaceResolver = {
  name: 'workspace-files',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => {
      const base = args.importer ? dirname(args.importer) : process.cwd();
      let path;
      if (args.path.startsWith('.') || args.kind === 'entry-point') path = resolve(base, args.path);
      else {
        const parts = args.path.split('/');
        const name = parts.splice(0, args.path.startsWith('@') ? 2 : 1).join('/');
        let directory = base;
        let root;
        while (directory.startsWith(process.cwd())) {
          const candidate = resolve(directory, 'node_modules', name);
          if (existsSync(resolve(candidate, 'package.json'))) { root = candidate; break; }
          directory = dirname(directory);
        }
        if (!root) throw new Error(`Android paketi çözümlenemedi: ${args.path}`);
        const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
        const condition = value => {
          if (typeof value === 'string') return value;
          for (const key of ['browser', args.kind === 'require-call' ? 'require' : 'import', 'default']) {
            const target = value?.[key] && condition(value[key]);
            if (target) return target;
          }
        };
        const subpath = parts.length ? './' + parts.join('/') : '.';
        const target = condition(pkg.exports?.[subpath] ?? (subpath === '.' ? pkg.exports : null)) ??
          (parts.length ? parts.join('/') : typeof pkg.browser === 'string' ? pkg.browser : pkg.module ?? pkg.main ?? 'index.js');
        path = resolve(root, target);
      }
      if (!existsSync(path) && existsSync(path + '.js')) path += '.js';
      return { path, namespace: 'workspace' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'workspace' }, async args => ({
      contents: await readFile(args.path, 'utf8'), loader: 'js', resolveDir: dirname(args.path),
    }));
  },
};

await mkdir('dist', { recursive: true });
await Promise.all([
  ...['index.html', 'style.css', 'app.js', 'chart-range.js', 'technical.js', 'watchlist.js', 'logo.svg', 'favicon.svg'].map(file => copyFile('public/' + file, 'dist/' + file)),
  copyFile('node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js', 'dist/charts.js'),
  build({ entryPoints: ['android-client.js'], plugins: [workspaceResolver], bundle: true, format: 'iife', platform: 'browser', target: 'chrome90', outfile: 'dist/transport.js',
    define: { __DATACEDAR_KEY__: JSON.stringify(process.env.DATACEDAR_API_KEY ?? '') } }),
]);
