// Äänestysprotokollan selainpuoli ilman käyttöliittymää. Samaa koodia ajavat
// sivu ja testit. Kryptografia tulee kirjastoista:
//   sokea allekirjoitus  @cloudflare/blindrsa-ts (RFC 9474)
//   salaus               libsodium sealed box
//   lipun allekirjoitus  WebCrypto ECDSA P-256

import { RSABSSA } from '@cloudflare/blindrsa-ts';
import sodium from 'libsodium-wrappers';
import {
  b64, unb64, concat, equal, sha256, enc, parseContent, encodeBallot, parseBallot, voteMessage,
  ticketNum, randomWords, PREFIX_LEN, CT_LEN,
} from '../shared/util.js';

const suite = RSABSSA.SHA384.PSS.Randomized();
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDSA_SIG = { name: 'ECDSA', hash: 'SHA-256' };

export const ready = sodium.ready;

const rsaPublic = (jwk) => crypto.subtle.importKey('jwk', jwk, { name: 'RSA-PSS', hash: 'SHA-384' }, true, ['verify']);

// Tarkistaa, että palvelimen ilmoittama tiiviste vastaa sisältöä, ja purkaa sisällön.
export async function roundContent(round) {
  const hash = await sha256(enc.encode(round.content));
  if (b64(hash) !== round.chash) throw new Error('Kierroksen sisällön tiiviste ei täsmää');
  const content = parseContent(round.content);
  if (content.round !== round.n) throw new Error('Kierroksen sisältö kuuluu toiselle kierrokselle');
  return { ...content, hash };
}

// Vaihe 2a: kertakäyttöinen avainpari ja sokaistu lipputunniste.
// Yksityinen avain ei ole vietävissä (extractable: false).
export async function prepareTicket(round) {
  const pair = await crypto.subtle.generateKey(ECDSA, false, ['sign']);
  const ticket = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const prepared = suite.prepare(ticket);
  const { blindedMsg, inv } = await suite.blind(await rsaPublic(round.rsaPub), prepared);
  return {
    privateKey: pair.privateKey,
    pending: { ticket: b64(ticket), prefix: b64(prepared.subarray(0, PREFIX_LEN)), inv: b64(inv), blinded: b64(blindedMsg) },
  };
}

// Vaihe 2b: sokaisun purku ja allekirjoituksen tarkistus (finalize heittää, jos väärä).
export async function finishTicket(round, pending, blindSig) {
  const prepared = concat(unb64(pending.prefix), unb64(pending.ticket));
  const sig = await suite.finalize(await rsaPublic(round.rsaPub), prepared, unb64(blindSig), unb64(pending.inv));
  return { ticket: pending.ticket, prefix: pending.prefix, bsig: b64(sig) };
}

// Vaihe 3: vakiopituinen selväteksti, salaus ensin B:lle ja sitten A:lle, allekirjoitus.
export async function buildVote(round, ticket, privateKey, choices) {
  await ready;
  const content = await roundContent(round);
  if (new Set(choices).size !== choices.length || choices.length > content.k) throw new Error('Virheellinen valinta');
  if (choices.some((c) => !Number.isInteger(c) || c < 0 || c >= content.options.length)) throw new Error('Virheellinen valinta');
  const ct = seal(encodeBallot(choices, content.hash), round);
  const sig = new Uint8Array(await crypto.subtle.sign(ECDSA_SIG, privateKey, voteMessage(content.hash, ct)));
  return { round: round.n, ticket: ticket.ticket, prefix: ticket.prefix, bsig: ticket.bsig, ct: b64(ct), sig: b64(sig) };
}

export function seal(plaintext, round) {
  const inner = sodium.crypto_box_seal(plaintext, unb64(round.bPub));
  return sodium.crypto_box_seal(inner, unb64(round.aPub));
}

// Ääntenlaskijan kierrosavain on kahdeksan sanaa (noin 103 bittiä). Avainpari
// johdetaan sanoista libsodiumin valmiilla funktioilla, joten avaimen voi
// luovuttaa myös lukemalla sanat ääneen.
export const TELLER_WORDS = 8;

export async function tellerKeyFromWords(words) {
  await ready;
  const seed = sodium.crypto_generichash(32, enc.encode(`votery-teller-v1\n${words.join('-')}`));
  const k = sodium.crypto_box_seed_keypair(seed);
  return { words, pub: b64(k.publicKey), priv: b64(k.privateKey) };
}

// Avaimet kaikille kierroksille kerralla.
export function tellerKeys(count, list) {
  return Promise.all(Array.from({ length: count }, () => tellerKeyFromWords(randomWords(list, TELLER_WORDS))));
}

function open(ct, pub, priv) {
  try {
    return sodium.crypto_box_seal_open(ct, unb64(pub), unb64(priv));
  } catch {
    return null;
  }
}

// Vaihe 5: laskenta. Kuka tahansa voi toistaa tämän julkisista tiedoista.
export async function tally(round, votes) {
  await ready;
  if (!round.aPriv || !round.bPriv) throw new Error('Ääntenlaskijoiden avaimia ei ole vielä luovutettu');
  for (const s of ['a', 'b']) {
    if (b64(sodium.crypto_scalarmult_base(unb64(round[`${s}Priv`]))) !== round[`${s}Pub`]) throw new Error('Luovutettu avain ei vastaa julkista avainta');
  }
  const content = await roundContent(round);
  const rsa = await rsaPublic(round.rsaPub);
  const counts = content.options.map(() => 0);
  const rows = [];
  const seen = new Set();
  let blank = 0, rejected = 0, cast = 0;
  for (const v of votes) {
    const row = { ticket: v.ticket, num: null, status: 'rejected', choices: [] };
    rows.push(row);
    try {
      const ticket = unb64(v.ticket);
      const ct = unb64(v.ct);
      row.num = await ticketNum(ticket);
      const key = await crypto.subtle.importKey('raw', ticket, ECDSA, false, ['verify']);
      const fresh = !seen.has(v.ticket);
      seen.add(v.ticket);
      const valid = fresh && ct.length === CT_LEN
        && (await suite.verify(rsa, unb64(v.bsig), concat(unb64(v.prefix), ticket)))
        && (await crypto.subtle.verify(ECDSA_SIG, key, unb64(v.sig), voteMessage(content.hash, ct)));
      const outer = valid ? open(ct, round.aPub, round.aPriv) : null;
      const pt = outer ? open(outer, round.bPub, round.bPriv) : null;
      const choices = pt ? parseBallot(pt, content.hash, content.options.length, content.k) : null;
      if (!choices) rejected++;
      else if (choices.length === 0) { blank++; row.status = 'blank'; }
      else { cast++; row.status = 'ok'; row.choices = choices; choices.forEach((c) => counts[c]++); }
    } catch {
      rejected++;
    }
  }
  const results = content.options
    .map((label, index) => ({ index, label, count: counts[index] }))
    .sort((a, b) => b.count - a.count || a.index - b.index);
  for (const r of results) r.tie = results.some((o) => o !== r && o.count === r.count);
  return { content, results, rows, cast, blank, rejected, total: votes.length };
}

export { equal };
