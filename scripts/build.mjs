// Toistettava build: tuottaa yhden itsenäisen index.html:n, jossa kirjastot,
// sanalista ja tyylit ovat sisällä. Samoista lähteistä ja lukitusta
// riippuvuuslistasta (npm ci) syntyvät samat tavut.
//
//   node scripts/build.mjs            kirjoittaa index.html:n
//   node scripts/build.mjs --check    vertaa buildia commitoituun index.html:ään
//   node scripts/build.mjs --api URL --out polku   (testit)

import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const config = JSON.parse(readFileSync(`${root}config.json`, 'utf8'));
const api = arg('--api') || config.api;
// Tarkastus-näkymä vertaa sivua tähän tiedostoon (repon main-haaran index.html).
const source = arg('--source') || `https://raw.githubusercontent.com/${config.repo}/main/index.html`;
const out = arg('--out') || `${root}index.html`;
const hash = (alg, s) => createHash(alg).update(s).digest(alg === 'sha256' ? 'base64' : 'hex');

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/client/app.js'],
  bundle: true, format: 'iife', platform: 'browser', target: ['es2022'],
  minify: false, legalComments: 'inline', charset: 'utf8', write: false, logLevel: 'warning',
  loader: { '.txt': 'text' },
  define: { __API__: JSON.stringify(api), __SOURCE__: JSON.stringify(source), __PAGE__: JSON.stringify(config.page), __REPO__: JSON.stringify(config.repo) },
});
// HTML-jäsennin ei saa nähdä skriptin sisällä lopputagia tai kommentin alkua.
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const style = readFileSync(`${root}src/client/style.css`, 'utf8');
const html = readFileSync(`${root}src/client/index.template.html`, 'utf8')
  .replace('__SCRIPT_HASH__', () => `sha256-${hash('sha256', script)}`)
  .replace('__STYLE_HASH__', () => `sha256-${hash('sha256', style)}`)
  .replace('__API__', () => new URL(api).origin)
  .replace('__SOURCE__', () => new URL(source).origin)
  .replace('__STYLE__', () => style)
  .replace('__SCRIPT__', () => script);

const digest = createHash('sha256').update(html).digest('hex');
if (process.argv.includes('--check')) {
  const current = createHash('sha256').update(readFileSync(out)).digest('hex');
  console.log(`build     ${digest}\nindex.html ${current}`);
  if (current !== digest) {
    console.error('EROAA: index.html ei vastaa lähdekoodia.');
    process.exit(1);
  }
  console.log('OK: index.html vastaa lähdekoodia.');
} else {
  writeFileSync(out, html);
  console.log(`${digest}  ${out.replace(root, '')}  (${html.length} merkkiä, API ${api})`);
}
