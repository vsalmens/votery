// Luo kertakäyttökoodit kokouksen alussa ja vie palvelimelle vain niiden tiivisteet.
//
//   npm run codes -- --regular 40 --restricted 5
//
// Koodit syntyvät tällä koneella. Palvelimelle lähtee koodista vain
// SHA-256-tiiviste, laji ja kolmen sanan tarkiste. Selväkieliset koodit
// kirjoitetaan kansioon koodit/ (ei versionhallinnassa): tulostettava
// HTML-arkki ja tekstitiedosto etäosallistujien yksityisviestejä varten. Tavalliset ja
// rajoitetut tulostuvat erikseen. Skriptin voi ajaa uudelleen, jos koodeja
// tarvitaan lisää; olemassa olevan koodin lajia ei voi muuttaa.
//
// Hallintasalasana luetaan ympäristömuuttujasta VOTERY_ADMIN tai kysytään.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { codeAuth, codeCheck, randomCode, wordsOfNum } from '../src/shared/util.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const config = JSON.parse(readFileSync(`${root}config.json`, 'utf8'));
// Huoneen koodit: --space <nimi>
const space = arg('--space', '');
const api = arg('--api', config.api).replace(/\/$/, '') + (space ? `/s/${space}` : '');
const counts = [parseInt(arg('--regular', '0'), 10), parseInt(arg('--restricted', '0'), 10)];
if (!counts.every((n) => n >= 0) || counts[0] + counts[1] < 1) {
  console.error('Käyttö: npm run codes -- --regular <määrä> --restricted <määrä>');
  process.exit(1);
}
const list = readFileSync(`${root}wordlist/fi-7776.txt`, 'utf8').trim().split('\n');

let secret = process.env.VOTERY_ADMIN;
if (!secret) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  secret = (await rl.question('Hallintasalasana: ')).trim();
  rl.close();
}

const state = await (await fetch(`${api}/state`)).json();
const seen = new Set();
const codes = [];
for (const kind of [0, 1]) {
  while (codes.filter((c) => c.kind === kind).length < counts[kind]) {
    const code = randomCode(list);
    const chk = await codeCheck(state.salt, code);
    if (seen.has(chk)) continue; // tarkisteet pidetään yksikäsitteisinä
    seen.add(chk);
    codes.push({ code, kind, chk, auth: await codeAuth(state.salt, code) });
  }
}

const res = await fetch(`${api}/admin/codes`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
  body: JSON.stringify({ codes: codes.map(({ auth, kind, chk }) => ({ auth, kind, chk })) }),
});
if (!res.ok) {
  console.error(`Palvelin hylkäsi pyynnön: ${res.status} ${(await res.json().catch(() => ({}))).error || ''}`);
  process.exit(1);
}

const after = await (await fetch(`${api}/state`)).json();
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const dir = `${root}koodit/`;
mkdirSync(dir, { recursive: true });
const names = ['TAVALLISET', 'RAJOITETUT'];
const text = [0, 1].map((k) => `${names[k]} (${counts[k]})\n${codes.filter((c) => c.kind === k).map((c) => c.code).join('\n')}`).join('\n\n');
const slip = (c) => `<div class="slip"><div class="kind">${c.kind ? 'Rajoitettu koodi' : 'Äänestyskoodi'} · ${state.election}</div>
<div class="code">${c.code.replace(/-/g, '-<wbr>')}</div><div class="url">${(config.page || '') + (space ? `?${space}` : '')}</div>
<div class="chk">tarkiste: ${wordsOfNum(c.chk, list).join(' ')}</div></div>`;
const html = `<!doctype html><html lang="fi"><meta charset="utf-8"><title>Koodit ${state.election}</title><style>
body{font:12pt system-ui,sans-serif;margin:8mm}h1{font-size:14pt;break-before:page}h1:first-of-type{break-before:auto}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:0}.slip{border:1px dashed #888;padding:6mm;break-inside:avoid}
.kind,.url,.chk{font-size:9pt;color:#444}.code{font:700 15pt ui-monospace,Menlo,monospace;margin:3mm 0}
</style>${[0, 1].filter((k) => counts[k]).map((k) => `<h1>${names[k]}: ${counts[k]} koodia (oma kulho)</h1><div class="grid">${codes.filter((c) => c.kind === k).map(slip).join('')}</div>`).join('')}</html>`;
writeFileSync(`${dir}${state.election}-${stamp}.txt`, text + '\n', { mode: 0o600 });
writeFileSync(`${dir}${state.election}-${stamp}.html`, html, { mode: 0o600 });

console.log(text);
console.log(`\nLisätty ${counts[0]} tavallista ja ${counts[1]} rajoitettua koodia kokoukseen "${state.election}".`);
console.log(`Palvelimella nyt yhteensä: tavallisia ${after.codes.regular}, rajoitettuja ${after.codes.restricted}.`);
console.log(`Tulostettava arkki: koodit/${state.election}-${stamp}.html`);
console.log('Hävitä tiedostot ja ylijääneet laput kokouksen jälkeen. Älä lähetä koodeja ryhmäkeskusteluun.');
