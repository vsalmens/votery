// Poimii ehdokassanojen yleisyydet Kielipankin aineistosta tiedostoon taajuus.tsv.
//
// Lähde: Psycholinguistic Descriptives. Kielipankki. http://urn.fi/urn:nbn:fi:lb-2018081601
//   https://www.kielipankki.fi/download/psychlingdesc/psychlingdesc.zip  (CC BY 4.0)
//   zip sha256 8065137b863778962e615bee3715b3c0e9adb317e6d1fcb0c5ef086a075f94b9
//
// Käyttö: pura zip ja aja
//   node wordlist/freq.mjs polku/psychlingdesc/tables/lemma_freqs.csv > wordlist/taajuus.tsv
//
// Arvo on perusmuodon keskimääräinen suhteellinen taajuus (esiintymää miljoonassa
// sanassa, keskiarvo kuudesta korpuksesta), suurin arvo sanaluokista N, A ja V.
// Tulos on tallennettu repoon, jotta sanalistan voi johtaa ilman 65 Mt:n latausta.

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { candidates } from './common.mjs';

const CSV_SHA256 = '33956cf7b9c7f330be8bdd2bf0233dd5198fb5081b39b4207fb89755a462e579';
const file = process.argv[2];
if (!file) throw new Error('Anna lemma_freqs.csv:n polku');
if (createHash('sha256').update(readFileSync(file)).digest('hex') !== CSV_SHA256) throw new Error('lemma_freqs.csv:n tiiviste ei täsmää');

const wanted = new Set(await candidates());
const freq = new Map();
let header;
for await (const line of createInterface({ input: createReadStream(file) })) {
  const f = line.split(',');
  if (!header) { header = f; continue; }
  if (!wanted.has(f[0]) || !['N', 'A', 'V'].includes(f[1])) continue;
  const v = Number(f[header.indexOf('AVERAGE_RELATIVE')]);
  if (v > (freq.get(f[0]) || 0)) freq.set(f[0], v);
}
for (const w of [...freq.keys()].sort()) process.stdout.write(`${w}\t${freq.get(w).toFixed(3)}\n`);
