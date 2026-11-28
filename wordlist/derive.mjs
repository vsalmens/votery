// Johtaa 7776 sanan Diceware-listan Kotuksen Nykysuomen sanalistasta 2024.
//
// Lähteet:
//  - Nykysuomen sanalista. Kotimaisten kielten keskus. Päivitetty 30.4.2024.
//    https://kaino.kotus.fi/lataa/nykysuomensanalista2024.txt  (CC BY 4.0)
//  - Yleisyydet: Psycholinguistic Descriptives, Kielipankki (CC BY 4.0),
//    poimittu tiedostoon taajuus.tsv skriptillä freq.mjs.
//
// Käyttö:  node wordlist/derive.mjs > wordlist/fi-7776.txt
// Kotuksen lista ladataan (ja sen tiiviste tarkistetaan), ellei se ole jo
// kansiossa .cache/kotus/.
//
// Säännöt:
//  1. Ehdokkaat (common.mjs): perusmuodot, substantiivi/adjektiivi/verbi, ei
//     yhdyssanoja, 3-8 kirjainta, vain suomen peruskirjaimet.
//  2. Estolista (blocklist.txt): ei loukkaavia tai epämiellyttäviä sanoja.
//  3. Pisteet: yleisyys on päämittari, pituus toinen.
//       pisteet = log10(taajuus miljoonaa sanaa kohti) - 0,25 * abs(pituus - 5)
//     Yksi kirjain poispäin viidestä vastaa siis noin 1,8-kertaista harvinaisuutta:
//     pitkä sana on työläs kirjoittaa ja harvinainen lyhyt sana on vaikea tunnistaa.
//     Sana, jota taajuusaineisto ei tunne, saa pienimmän taajuuden.
//  4. Sanat käydään läpi pisteiden mukaan parhaasta alkaen. Sana hylätään, jos
//     se on lähes sama kuin jo valittu: alle kaksi muutosta (lisäys, poisto,
//     vaihto tai vierekkäisten vaihto), kun ä=a ja ö=o. Kahdesta lähes samasta
//     jää siis yleisempi.
//  5. 7776 ensimmäistä hyväksyttyä muodostavat listan (aakkosjärjestyksessä).

import { readFileSync } from 'node:fs';
import { candidates } from './common.mjs';

const TARGET = 7776;
const FLOOR = 0.001; // esiintymää miljoonassa: taajuusaineiston ulkopuoliset sanat

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').split('\n');
const block = read('blocklist.txt').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const blocked = (w) => block.some((b) => (b.startsWith('*') ? w.includes(b.slice(1)) : w.startsWith(b)));
const freq = new Map(read('taajuus.tsv').filter(Boolean).map((l) => l.split('\t')).map(([w, f]) => [w, Number(f)]));

export const score = (w) => Math.log10(Math.max(freq.get(w) || 0, FLOOR)) - 0.25 * Math.abs(w.length - 5);

const fold = (w) => w.replace(/ä/g, 'a').replace(/ö/g, 'o');
// Etäisyys enintään 1 (Damerau-Levenshtein) taitetuilla muodoilla.
function near(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.slice(i) === l.slice(i + 1);
}

// Indeksi: taitettu sana, sen yhden merkin poistot ja (vaihtoa varten) kahden
// vierekkäisen merkin poistot -> jo valitut sanat. Osuma tarkistetaan near():lla.
const index = new Map();
const variants = (f) => {
  const v = new Set([f]);
  for (let i = 0; i < f.length; i++) v.add(f.slice(0, i) + f.slice(i + 1));
  for (let i = 0; i + 1 < f.length; i++) v.add('~' + f.slice(0, i) + f.slice(i + 2));
  return v;
};
const clash = (f) => {
  for (const v of variants(f)) for (const o of index.get(v) || []) if (near(f, o)) return true;
  return false;
};
const take = (f) => {
  for (const v of variants(f)) index.set(v, [...(index.get(v) || []), f]);
};

const ranked = (await candidates())
  .filter((w) => !blocked(w))
  .map((w) => ({ w, s: score(w) }))
  .sort((a, b) => b.s - a.s || (a.w < b.w ? -1 : 1));

const chosen = [];
for (const { w } of ranked) {
  const f = fold(w);
  if (clash(f)) continue;
  take(f);
  chosen.push(w);
  if (chosen.length === TARGET) break;
}
if (chosen.length !== TARGET || new Set(chosen).size !== TARGET) throw new Error(`Sanoja ${chosen.length}, tarvitaan ${TARGET}`);

const last = chosen[TARGET - 1];
const by = (n) => chosen.filter((w) => w.length === n).length;
process.stderr.write(`ehdokkaita ${ranked.length}, valittu ${TARGET}\n`);
process.stderr.write(`pituudet: ${[3, 4, 5, 6, 7, 8].map((n) => `${n}:${by(n)}`).join(' ')}\n`);
process.stderr.write(`harvinaisin valittu: ${last} (${freq.get(last) ?? 0} / milj.)\n`);
process.stdout.write(chosen.sort().join('\n') + '\n');
