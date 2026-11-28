// Yhteiset apufunktiot: sama koodi selaimessa, Workerissa ja testeissä.
// Ei omaa kryptografiaa: vain SHA-256 (WebCrypto) ja tavujen käsittelyä.

export const enc = new TextEncoder();
export const dec = new TextDecoder();

export const WORDS = 7776; // Diceware: 6^5
export const CHECK_SPACE = WORDS ** 3; // kolme sanaa, noin 38,8 bittiä
export const CODE_WORDS = 4;

export const TICKET_LEN = 65; // P-256 julkinen avain, raw
export const PREFIX_LEN = 32; // RFC 9474 Randomized: satunnainen etuliite
export const RSA_LEN = 256; // RSA-2048
export const SIG_LEN = 64; // ECDSA P-256, r||s
export const PT_LEN = 64; // äänen selväteksti, vakiopituus
export const SEAL = 48; // sealed boxin lisäys per kerros
export const CT_LEN = PT_LEN + 2 * SEAL;
export const MAX_OPTIONS = 30;

export function b64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad base64');
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function equal(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

// --- Koodit ja tarkisteet -------------------------------------------------

// Syöte: pienet kirjaimet, erottimena väliviiva, välilyönti tai mikä tahansa muu.
export function codeWords(input) {
  return String(input)
    .normalize('NFC')
    .toLowerCase()
    .split(/[^a-zåäö]+/)
    .filter(Boolean);
}

export const codeString = (words) => words.join('-');

// Palvelimen tallentama tiiviste (koko SHA-256). Ei koskaan julkinen.
export async function codeAuth(salt, code) {
  return b64(await sha256(enc.encode(`votery-code-auth-v1\n${salt}\n${code}`)));
}

// Julkinen tarkiste: eri alkuliite, katkaistu kolmeen sanaan (luku 0..7776^3-1).
export async function codeCheck(salt, code) {
  return num39(await sha256(enc.encode(`votery-code-check-v1\n${salt}\n${code}`)));
}

// SHA-256:n kahdeksan ensimmäistä tavua -> luku, joka esitetään kolmena sanana.
export function num39(hash) {
  let x = 0n;
  for (let i = 0; i < 8; i++) x = (x << 8n) | BigInt(hash[i]);
  return Number(x % BigInt(CHECK_SPACE));
}

export function wordsOfNum(n, list) {
  return [Math.floor(n / (WORDS * WORDS)), Math.floor(n / WORDS) % WORDS, n % WORDS].map((i) => list[i]);
}

export function numOfWords(words, list) {
  if (words.length !== 3) return null;
  const idx = words.map((w) => list.indexOf(w));
  if (idx.some((i) => i < 0)) return null;
  return (idx[0] * WORDS + idx[1]) * WORDS + idx[2];
}

export async function ticketNum(ticketBytes) {
  return num39(await sha256(ticketBytes));
}

// --- Kierroksen sisältö ---------------------------------------------------

// Taulukko, jotta kenttien järjestys on yksikäsitteinen. Palvelin tallentaa
// tämän merkkijonon sellaisenaan ja selain laskee tiivisteen samoista tavuista.
export function contentString({ election, round, question, options, k, restricted }) {
  return JSON.stringify([1, election, round, question, options, k, restricted ? 1 : 0]);
}

export function parseContent(str) {
  const [v, election, round, question, options, k, restricted] = JSON.parse(str);
  if (v !== 1) throw new Error('unknown content version');
  return { election, round, question, options, k, restricted: !!restricted };
}

export async function contentHash(str) {
  return sha256(enc.encode(str));
}

// --- Äänen selväteksti ----------------------------------------------------
// [0]=1 (versio), [1]=valintojen määrä c, [2..2+c)=vaihtoehtojen indeksit
// aidosti nousevassa järjestyksessä, loput nollia 32 tavuun asti,
// [32..64)=kierroksen sisällön tiiviste.

export function encodeBallot(choices, chash) {
  const pt = new Uint8Array(PT_LEN);
  const sorted = [...choices].sort((a, b) => a - b);
  pt[0] = 1;
  pt[1] = sorted.length;
  sorted.forEach((c, i) => (pt[2 + i] = c));
  pt.set(chash, 32);
  return pt;
}

// Palauttaa valinnat tai null, jos ääni on kelvoton (lasketaan hylätyksi).
export function parseBallot(pt, chash, nOptions, k) {
  if (!(pt instanceof Uint8Array) || pt.length !== PT_LEN) return null;
  if (pt[0] !== 1) return null;
  const c = pt[1];
  if (c > k || c > MAX_OPTIONS) return null;
  const choices = [];
  for (let i = 0; i < c; i++) {
    const v = pt[2 + i];
    if (v >= nOptions) return null;
    if (i > 0 && v <= choices[i - 1]) return null; // sama kahdesti tai väärä järjestys
    choices.push(v);
  }
  for (let i = 2 + c; i < 32; i++) if (pt[i] !== 0) return null;
  if (!equal(pt.subarray(32), chash)) return null;
  return choices;
}

// Viesti, jonka lipun avain allekirjoittaa.
export function voteMessage(chash, ct) {
  return concat(enc.encode('votery-vote-v1'), chash, ct);
}

// Satunnaiset sanat listalta (tasajakauma hylkäysotannalla).
export function randomWords(list, count) {
  const words = [];
  const buf = new Uint16Array(1);
  while (words.length < count) {
    crypto.getRandomValues(buf);
    if (buf[0] < WORDS * 8) words.push(list[buf[0] % WORDS]);
  }
  return words;
}

// Satunnainen neljän sanan koodi.
export const randomCode = (list) => codeString(randomWords(list, CODE_WORDS));

// Ääntenlaskijan avainjoukon tunniste (luku, näytetään kolmena sanana).
// pubs: kierrosten julkiset avaimet järjestyksessä, puuttuva = tyhjä merkkijono.
export async function fingerprintOf(pubs) {
  if (!pubs.some(Boolean)) return null;
  return num39(await sha256(enc.encode(pubs.map((p) => p || '').join('\n'))));
}
