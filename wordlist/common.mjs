// Yhteinen osa: Kotuksen sanalistan luku ja ehdokkaiden perussuodatus.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const KOTUS = {
  url: 'https://kaino.kotus.fi/lataa/nykysuomensanalista2024.txt',
  sha256: 'bfa3d6a630fdff100d7765ee057f55f9b5b0c25045dbdfa809d3e4d1b4473cb3',
  cache: new URL('../.cache/kotus/nykysuomensanalista2024.txt', import.meta.url),
};

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function kotusSource() {
  let raw;
  if (existsSync(KOTUS.cache)) raw = readFileSync(KOTUS.cache);
  else {
    raw = Buffer.from(await (await fetch(KOTUS.url)).arrayBuffer());
    mkdirSync(new URL('.', KOTUS.cache), { recursive: true });
    writeFileSync(KOTUS.cache, raw);
  }
  if (sha256(raw) !== KOTUS.sha256) throw new Error('Kotuksen sanalistan tiiviste ei täsmää');
  return raw.toString('utf8');
}

// Perusmuodot: substantiivi, adjektiivi tai verbi; taivutustyyppi merkitty
// (karsii yhdyssanat), ei tyyppejä 99-101; 3-8 suomen peruskirjainta.
export async function candidates() {
  const out = new Set();
  for (const line of (await kotusSource()).split('\n').slice(1)) {
    const [word, , pos = '', infl = ''] = line.replace(/\r$/, '').split('\t');
    if (!word || !/^[adeghijklmnoprstuvyäö]{3,8}$/.test(word)) continue;
    if (!/substantiivi|adjektiivi|verbi/.test(pos) || /adverbi|pronomini|interjektio|numeraali/.test(pos)) continue;
    if (!/\d/.test(infl) || /\b(99|100|101)\b/.test(infl)) continue;
    out.add(word);
  }
  return [...out].sort();
}
