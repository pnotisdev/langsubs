// Bundles src/ into dist/, the folder to load in the browser.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), at = name => path.join(root, name);
const watch = process.argv.includes('--watch');

for (const name of ['unidic.bin', 'jmdict.bin']) if (!fs.existsSync(at(`data/${name}`))) throw new Error(`data/${name} is missing: run "npm run data" first`);
fs.mkdirSync(at('dist/data'), { recursive: true });
for (const name of fs.readdirSync(at('data'))) {
  const from = at(`data/${name}`), to = at(`dist/data/${name}`);
  if (!fs.existsSync(to) || fs.statSync(to).mtimeMs < fs.statSync(from).mtimeMs) fs.copyFileSync(from, to);
}

const copyStatic = { name: 'static', setup(build) {
  build.onEnd(() => {
    fs.copyFileSync(at('src/manifest.json'), at('dist/manifest.json'));
    fs.copyFileSync(at('src/content/page.css'), at('dist/page.css'));
    for (const old of ['engine.html', 'engine.js']) fs.rmSync(at(`dist/${old}`), { force: true });
    for (const name of ['options.html', 'options.css']) fs.copyFileSync(at(`src/options/${name}`), at(`dist/${name}`));
    fs.cpSync(at('src/icons'), at('dist/icons'), { recursive: true });
  });
} };

const context = await esbuild.context({
  entryPoints: {
    content: at('src/content/main.js'), background: at('src/background.js'), options: at('src/options/options.js'),
    'page-youtube': at('src/page/youtube.js'), 'page-netflix': at('src/page/netflix.js'),
  },
  outdir: at('dist'), bundle: true, format: 'iife', target: 'firefox140', charset: 'utf8', loader: { '.css': 'text' }, legalComments: 'none', plugins: [copyStatic], logLevel: 'info',
});
if (watch) await context.watch(); else { await context.rebuild(); await context.dispose(); }
