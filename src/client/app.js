// Votery: yhden sivun käyttöliittymä. Näkymät valitaan osoitteen #-osalla.
// Protokolla on tiedostossa protocol.js; tässä on vain näkymät ja laitteen tallennus.

import WORDS_TXT from '../../wordlist/fi-7776.txt';
import * as P from './protocol.js';
import {
  unb64, codeWords, codeString, codeCheck, codeAuth, randomCode, randomWords, num39, wordsOfNum, numOfWords, ticketNum, fingerprintOf,
  CODE_WORDS, MAX_OPTIONS,
} from '../shared/util.js';

const API = __API__;
const SOURCE = __SOURCE__; // repon index.html, johon Tarkastus-näkymä vertaa
const PAGE = __PAGE__;
const REPO = __REPO__;
// Huone valitaan osoitteen kysymysmerkkiosalla (…/votery/?kosti). Ilman sitä ollaan
// päähuoneessa. Huoneella on oma palvelinkanta ja selaimessa omat tallenteet.
const SPACE = (/^\?([a-z0-9][a-z0-9-]{1,30})$/.exec(location.search.split('&')[0]) || [])[1] || '';
const SCOPE = SPACE ? `${SPACE}/` : '';
const ADMIN_KEY = `votery-admin${SPACE ? `:${SPACE}` : ''}`;
const LIST = WORDS_TXT.trim().split('\n');
const LISTSET = new Set(LIST);
const SEND_DELAY_MS = 20000;

const G = {
  st: null, offline: false, content: {}, boards: {}, tallies: {}, form: {}, msg: {}, busy: false,
  myChk: null, myChkFor: null, sending: false, dirty: false, snapshot: '',
};

// --- Apurit ----------------------------------------------------------------

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'style') Object.assign(el.style, v); // CSP estää style-attribuutin, CSSOM on sallittu
    else if (k === 'checked' || k === 'disabled') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const words3 = (n) => (n == null ? '–' : wordsOfNum(n, LIST).join(' '));
// Sanatunnisteilla on lajinsa mukainen ulkoasu, jotta ne eivät sekoitu keskenään:
// 'ticket' = lipputunniste (keltainen), 'chk' = koodin tarkiste (minttu kehys), 'code' = itse koodi (valkoinen).
const wordsEl = (n, kind = '') => h('span', { class: `words ${kind}` }, words3(n));
const hashWords = (b64hash) => words3(num39(unb64(b64hash)));

async function api(path, body, secret) {
  try {
    const res = await fetch(API + (SPACE ? `/s/${SPACE}` : '') + path, body === undefined ? { cache: 'no-store' } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify(body),
    });
    return await res.json();
  } catch {
    return { error: 'network' };
  }
}

const key = (name) => `votery:${SCOPE}${G.st.election}:${name}`;
const load = (name) => JSON.parse(localStorage.getItem(key(name)) || 'null');
const save = (name, v) => (v == null ? localStorage.removeItem(key(name)) : localStorage.setItem(key(name), JSON.stringify(v)));

// Lipun yksityinen avain säilyy IndexedDB:ssä ei-vietävänä CryptoKey-oliona.
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('votery', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode);
      const rq = fn(tx.objectStore('keys'));
      tx.oncomplete = () => { open.result.close(); resolve(rq.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}
const keyId = (n) => `${SCOPE}${G.st.election}:${n}`;

const ERRORS = {
  network: 'Yhteys palvelimeen ei toimi. Yritä uudelleen.',
  phase: 'Toiminto ei ole mahdollinen kierroksen tässä vaiheessa.',
  unauthorized: SPACE ? `Hallintasalasana on väärä. Tämä on huone ${SPACE}: käytä tämän huoneen omaa salasanaa.` : 'Hallintasalasana on väärä. Huoneen salasana kelpaa vain huoneen omassa osoitteessa.',
  admin_not_configured: 'Palvelimelle ei ole asetettu hallintasalasanaa.',
  locked: 'Kierroksen sisältö on jo lukittu.',
  round_active: 'Edellinen kierros on vielä kesken.',
  tellers_not_ready: 'Ääntenlaskijoiden avaimia ei ole vielä luotu ja vahvistettu.',
  bad_content: 'Tarkista kysymys, vaihtoehdot ja valintojen enimmäismäärä.',
  fingerprint_mismatch: 'Avainten tunniste on muuttunut. Tarkista sanat uudelleen.',
  teller_registered: 'Tälle ääntenlaskijalle on jo luotu avaimet toisella laitteella.',
  teller_confirmed: 'Tämän ääntenlaskijan avaimet on jo vahvistettu.',
  wrong_key: 'Avain ei vastaa palvelimelle rekisteröityä avainta.',
  no_space: 'Tätä huonetta ei ole. Tarkista osoite.',
  space_exists: 'Tämänniminen huone on jo olemassa.',
  main_only: 'Huoneita hallitaan päähuoneen Hallinnasta.',
  too_many: 'Huoneita on jo enimmäismäärä. Poista jokin ensin.',
  weak_secret: 'Hallintasalasanassa pitää olla vähintään 16 merkkiä, ei välilyöntejä eikä kirjaimia ä, ö tai å.',
  bad_name: 'Nimessä saa olla pieniä kirjaimia, numeroita ja väliviivoja: kokouksen nimessä 3–40 merkkiä, huoneen nimessä 2–31 eikä kirjaimia ä, ö tai å.',
  same_name: 'Uuden kokouksen nimen pitää erota nykyisestä.',
  bad_request: 'Virheellinen pyyntö.',
  internal: 'Palvelimen virhe.',
};
const errText = (e) => ERRORS[e] || `Virhe: ${e}`;

const PHASES = { new: 'Ei avattu', tickets: 'Lipunhaku', voting: 'Äänestys', closed: 'Suljettu' };

const activeRound = () => G.st.rounds.find((r) => r.phase === 'tickets' || r.phase === 'voting');
const lastClosed = () => [...G.st.rounds].reverse().find((r) => r.phase === 'closed');
const unlocked = (r) => r.phase === 'closed' && r.aPriv && r.bPriv;
// Tulos näytetään kaikille yhtä aikaa vasta, kun puheenjohtaja on antanut laskentakomennon.
const counted = (r) => unlocked(r) && r.shown;
const route = () => location.hash.replace(/^#\/?/, '').split('?')[0].replace(/^tarkastaja$/, 'tarkastus').replace(/^taulu$/, 'kokous');

// --- Tilan haku ------------------------------------------------------------

async function refresh() {
  const st = await api('/state');
  G.noSpace = st.error === 'no_space';
  if (st.error) G.offline = !G.noSpace;
  else {
    G.offline = false;
    G.st = st;
    await derive();
    await precompute();
  }
  const snap = JSON.stringify([G.st, G.offline, G.content, G.boards, Object.keys(G.tallies), G.myChk, G.ticketNums, G.fp]);
  if (snap !== G.snapshot) {
    G.snapshot = snap;
    render(true);
  }
}

function neededBoards() {
  const v = route();
  const st = G.st;
  if (v === 'tarkastus') return st.rounds.filter((r) => r.phase !== 'new').map((r) => r.n);
  // Tauluja haetaan vain, kun niitä tarvitaan: jokainen haku on pyyntö palvelimelle.
  // Suljetun kierroksen taulu haetaan kerran. Kesken olevan kierroksen taulua tarvitsee
  // vain Tarkastus ja äänestäjä, joka katsoo oman koodinsa tilaa.
  if (v === 'kokous') return [stageRound()].filter((x) => x?.phase === 'closed').map((x) => x.n);
  const active = activeRound();
  const r = active ? (G.form.showCheck ? active : null) : lastClosed();
  // Äänestäjän "Omat ääneni" tarvitsee ne lasketut kierrokset, joilla tämä laite äänesti.
  const own = st.rounds.filter((x) => counted(x) && load(`r${x.n}`)?.done).map((x) => x.n);
  return [...new Set([...(r ? [r.n] : []), ...own])];
}

async function derive() {
  for (const r of G.st.rounds) {
    if (r.content && !G.content[r.n]) {
      try {
        G.content[r.n] = await P.roundContent(r);
      } catch (e) {
        G.content[r.n] = { error: String(e.message || e) };
      }
    }
  }
  const code = load('code');
  if (code && G.myChkFor !== code) {
    G.myChk = await codeCheck(G.st.salt, code);
    G.myChkFor = code;
  }
  if (!code) G.myChk = G.myChkFor = null;
  for (const n of neededBoards()) {
    const r = G.st.rounds[n - 1];
    if (!(G.boards[n] && G.boards[n].phase === 'closed')) {
      const b = await api(`/board?round=${n}`);
      if (!b.error) G.boards[n] = b;
    }
    const b = G.boards[n];
    if (counted(r) && b && b.votes && !G.tallies[n]) {
      try {
        G.tallies[n] = await P.tally(r, b.votes);
      } catch (e) {
        G.tallies[n] = { error: String(e.message || e) };
      }
    }
  }
}

// --- Sanakenttä: pienet kirjaimet, väliviiva tai välilyönti, täydennys -----

function wordField(id, count, placeholder) {
  const sugg = h('div', { class: 'sugg' });
  const input = h('input', {
    id, type: 'text', class: 'wordinput', value: G.form[id] || '', placeholder,
    autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done',
  });
  const update = () => {
    const raw = input.value.toLowerCase();
    if (raw !== input.value) input.value = raw;
    G.form[id] = raw;
    const parts = raw.split(/[^a-zåäö]+/);
    const last = parts[parts.length - 1];
    const done = parts.filter(Boolean).length - (last ? 1 : 0);
    sugg.replaceChildren();
    if (last && done < count && !(LISTSET.has(last) && LIST.filter((w) => w.startsWith(last)).length === 1)) {
      for (const w of LIST.filter((x) => x.startsWith(last)).slice(0, 8)) {
        sugg.append(h('button', { type: 'button', class: 'chip', onclick: () => {
          const head = raw.slice(0, raw.length - last.length);
          input.value = head + w + (done + 1 < count ? '-' : '');
          update();
          input.focus();
        } }, w));
      }
      if (!sugg.children.length) sugg.append(h('span', { class: 'muted' }, 'Sanaa ei ole listalla'));
    }
  };
  input.addEventListener('input', update);
  update();
  return h('div', { class: 'wordfield' }, input, sugg);
}

const fieldWords = (id) => codeWords(G.form[id] || '');
const validWords = (id, count) => {
  const w = fieldWords(id);
  return w.length === count && w.every((x) => LISTSET.has(x)) ? w : null;
};

// Leikepöytä-API ei toimi kaikissa selaimissa: varalla vanha kopiointitapa.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = h('textarea', { readonly: true }, text);
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function confirmButton(id, label, confirmLabel, fn, cls = 'danger') {
  if (G.form.confirm === id) {
    return h('div', { class: 'row' },
      h('button', { class: cls, id: `${id}-yes`, disabled: G.busy, onclick: async () => { G.form.confirm = null; await fn(); } }, confirmLabel),
      h('button', { class: 'ghost', onclick: () => { G.form.confirm = null; render(); } }, 'Peruuta'));
  }
  return h('button', { class: cls, id, disabled: G.busy, onclick: () => { G.form.confirm = id; render(); } }, label);
}

async function act(fn) {
  if (G.busy) return;
  G.busy = true;
  G.msg = {}; // vanha palaute pois: uusi näytetään painetun painikkeen vieressä
  render();
  try {
    await fn();
  } finally {
    G.busy = false;
    await refresh();
    render();
  }
}

const message = (id) => (G.msg[id] ? h('p', { class: `note ${G.msg[id].kind || 'error'}`, id: `msg-${id}` }, G.msg[id].text) : null);
const setMsg = (id, text, kind) => { G.msg[id] = text ? { text, kind } : null; };

// --- Yhteiset osat ---------------------------------------------------------

function questionBox(r, label = true) {
  const c = G.content[r.n];
  if (!c) return null;
  if (c.error) return h('p', { class: 'note error' }, `Kierroksen sisältöä ei voi varmentaa: ${c.error}`);
  return h('div', { class: 'question' },
    label ? h('div', { class: 'muted' }, `Kierros ${r.n}`, r.restricted ? ' · rajoitettu' : '') : r.restricted ? h('div', { class: 'muted' }, 'Rajoitettu kierros') : null,
    h('h2', {}, c.question),
    h('p', { class: 'muted' }, c.k === 1 ? 'Valitaan yksi.' : `Valitaan enintään ${c.k}.`, ' Tyhjä ääni on aina mahdollinen.'));
}

// Kuvitukset ovat kiinteitä SVG-merkkijonoja (ei käyttäjän dataa), siksi innerHTML.
function art(svg, label) {
  const el = h('div', { class: 'art', role: 'img', 'aria-label': label });
  el.innerHTML = svg;
  return el;
}
const SKY = '<path d="M-30 120 C 70 30, 210 150, 420 50" fill="none" stroke="#2B3BFF" stroke-width="34" stroke-linecap="round"/><path d="M-30 104 C 80 24, 200 128, 420 34" fill="none" stroke="#7CF2C4" stroke-width="16" stroke-linecap="round"/><path d="M-30 142 C 90 66, 220 170, 420 78" fill="none" stroke="#FF8FB1" stroke-width="8" stroke-linecap="round"/>';
const BOAT_ART = `<svg viewBox="0 0 390 300" aria-hidden="true"><rect width="390" height="300" fill="#080A26"/>${SKY}<circle cx="322" cy="118" r="22" fill="#FFF6C9"/><circle cx="40" cy="40" r="2" fill="#FBFBFF"/><circle cx="118" cy="150" r="2" fill="#FBFBFF"/><circle cx="246" cy="30" r="2.5" fill="#FBFBFF"/><circle cx="364" cy="170" r="2" fill="#FBFBFF"/><path d="M0 214 L14 186 L28 214 L40 178 L54 214 L70 190 L84 214 L98 172 L114 214 L390 214 L390 206 L372 214 L358 184 L344 214 L330 192 L316 214 L300 180 L286 214 L0 214 Z" fill="#141A52"/><rect y="212" width="390" height="88" fill="#1A2270"/><path d="M20 240 h50 M110 252 h36 M250 244 h60 M300 270 h44 M40 286 h64" stroke="#2B3BFF" stroke-width="4" stroke-linecap="round"/><path d="M150 236 Q195 270 244 236 L234 252 Q195 276 160 252 Z" fill="#C7773A"/><path d="M196 238 V150" stroke="#FBFBFF" stroke-width="4" stroke-linecap="round"/><path d="M202 152 L252 164 L246 222 L202 228 Z" fill="#FFD60A" stroke="#0E1238" stroke-width="3" stroke-linejoin="round"/><path d="M212 172 h26 M212 186 h20" stroke="#0E1238" stroke-width="4" stroke-linecap="round"/><path d="M212 204 l7 7 l14 -16" fill="none" stroke="#2B3BFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// Äänet arkussa lautalla yöjärvellä. Lukot A ja B piirretään tilansa mukaan, ja kun
// molemmat ovat auki, kansi nousee ja liput pääsevät ulos.
function chestArt(a, b) {
  const lock = (x, open, name) => {
    const body = `<rect x="${x}" y="196" width="40" height="34" rx="5" fill="${open ? '#7CF2C4' : '#0E1238'}" stroke="#0E1238" stroke-width="3"/><text x="${x + 20}" y="220" text-anchor="middle" font-family="system-ui,sans-serif" font-size="19" font-weight="800" fill="${open ? '#0E1238' : '#FFD60A'}">${name}</text>`;
    const shackle = open
      ? `<path d="M${x + 9} 196 v-9 a11 11 0 0 1 22 0 v3" fill="none" stroke="#7CF2C4" stroke-width="6" stroke-linecap="round" transform="rotate(-32 ${x + 9} 196)"/>`
      : `<path d="M${x + 9} 196 v-8 a11 11 0 0 1 22 0 v8" fill="none" stroke="#0E1238" stroke-width="6"/><path d="M${x + 9} 196 v-8 a11 11 0 0 1 22 0 v8" fill="none" stroke="#5A62A8" stroke-width="2"/>`;
    return shackle + body;
  };
  const both = a && b;
  const lid = both
    ? '<g transform="rotate(-42 170 172)"><path d="M170 172 Q240 112 310 172 Z" fill="#FFD60A" stroke="#0E1238" stroke-width="4" stroke-linejoin="round"/><path d="M214 141 V172 M266 141 V172" stroke="#0E1238" stroke-width="4"/></g>'
      + '<path d="M176 172 H304 L296 158 H184 Z" fill="#0E1238"/>'
      + '<g stroke="#0E1238" stroke-width="2.5" stroke-linejoin="round"><path d="M232 146 l26 -8 l8 30 l-26 8 Z" fill="#FBFBFF"/><path d="M270 108 l24 8 l-9 28 l-24 -8 Z" fill="#FBFBFF"/><path d="M296 76 l22 -10 l11 26 l-22 10 Z" fill="#FBFBFF"/></g>'
      + '<path d="M241 154 l5 5 l9 -11 M274 124 l5 5 l9 -11 M305 86 l5 5 l9 -11" fill="none" stroke="#2B3BFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
    : '<path d="M170 172 Q240 112 310 172 Z" fill="#FFD60A" stroke="#0E1238" stroke-width="4" stroke-linejoin="round"/><path d="M214 141 V172 M266 141 V172" stroke="#0E1238" stroke-width="4"/>';
  const trees = Array.from({ length: 14 }, (_, i) => { const x = i * 36 + (i % 3) * 5 - 6; const t = 150 + ((i * 7) % 4) * 8; return `M${x} 212 L${x + 13} ${t} L${x + 26} 212 Z`; }).join(' ');
  return `<svg viewBox="0 0 480 320" aria-hidden="true"><rect width="480" height="320" fill="#080A26"/>`
    + '<path d="M-30 96 C 90 10, 250 130, 510 26" fill="none" stroke="#2B3BFF" stroke-width="34" stroke-linecap="round"/><path d="M-30 80 C 100 0, 240 108, 510 10" fill="none" stroke="#7CF2C4" stroke-width="15" stroke-linecap="round"/><path d="M-30 118 C 110 44, 260 148, 510 54" fill="none" stroke="#FF8FB1" stroke-width="7" stroke-linecap="round"/>'
    + '<circle cx="408" cy="112" r="24" fill="#FFF6C9"/><circle cx="398" cy="104" r="5" fill="#F1E3A0"/><circle cx="416" cy="120" r="3.5" fill="#F1E3A0"/>'
    + '<g fill="#FBFBFF"><circle cx="40" cy="150" r="2"/><circle cx="118" cy="26" r="2"/><circle cx="212" cy="148" r="1.6"/><circle cx="300" cy="24" r="2.4"/><circle cx="350" cy="160" r="1.6"/><circle cx="456" cy="170" r="2"/><circle cx="78" cy="176" r="1.4"/></g>'
    + `<path d="${trees}" fill="#141A52"/><rect y="210" width="480" height="110" fill="#1A2270"/>`
    + '<path d="M384 226 h48 M392 240 h32 M400 254 h18" stroke="#FFF6C9" stroke-width="3" stroke-linecap="round" opacity="0.7"/>'
    + '<path d="M18 236 h44 M70 262 h30 M24 296 h60 M392 290 h56" stroke="#2B3BFF" stroke-width="4" stroke-linecap="round"/>'
    + '<g stroke="#0E1238" stroke-width="3"><rect x="118" y="244" width="244" height="14" rx="7" fill="#C7773A"/><rect x="110" y="258" width="260" height="14" rx="7" fill="#B0652E"/><rect x="118" y="272" width="244" height="14" rx="7" fill="#C7773A"/></g>'
    + '<path d="M150 244 v42 M330 244 v42" stroke="#8A4B1E" stroke-width="5" stroke-linecap="round"/>'
    + '<rect x="170" y="172" width="140" height="72" fill="#FFD60A" stroke="#0E1238" stroke-width="4"/><path d="M214 172 V244 M266 172 V244" stroke="#0E1238" stroke-width="4"/><rect x="170" y="172" width="140" height="10" fill="#E6BD00" stroke="#0E1238" stroke-width="4"/>'
    + lid + lock(184, a, 'A') + lock(256, b, 'B')
    + '<path d="M196 300 h88" stroke="#FFD60A" stroke-width="4" stroke-linecap="round" opacity="0.8"/></svg>';
}

function countsBox(r, full) {
  const item = (label, value, id) => h('div', { class: 'count' }, h('div', { class: 'num', id }, value ?? '–'), h('div', { class: 'muted' }, label));
  // Lipunhaun päätyttyä näytetään kierrokselle silloin jaettujen koodien määrä.
  const codes = r.codes || G.st.codes;
  return h('div', { class: 'counts' },
    codes.restricted
      ? [item('tavallisia koodeja jaettu', codes.regular, 'count-codes'), item('rajoitettuja koodeja jaettu', codes.restricted)]
      : item('koodeja jaettu', codes.regular, 'count-codes'),
    item('äänioikeutettuja läsnä', r.present, 'count-present'),
    item('lippuja haettu', r.tickets, 'count-tickets'),
    item('ääniä vastaanotettu', r.votes, 'count-votes'),
    full ? item('tuntemattomia koodiyrityksiä', r.bad) : null);
}

function resultBox(r) {
  const t = G.tallies[r.n];
  if (!t) return null;
  if (t.error) return h('p', { class: 'note error' }, `Laskenta epäonnistui: ${t.error}`);
  const max = Math.max(1, ...t.results.map((x) => x.count));
  return h('div', { class: 'result', id: 'result' },
    h('table', {},
      t.results.map((x) => h('tr', { class: x.tie && x.count > 0 ? 'tie' : '' },
        h('td', { class: 'opt' }, x.label, x.tie && x.count > 0 ? h('span', { class: 'tag' }, 'tasan') : null),
        h('td', { class: 'bar' }, h('div', { style: { width: `${(100 * x.count) / max}%` } })),
        h('td', { class: 'n' }, String(x.count))))),
    h('div', { class: 'counts' },
      // Monivalinnassa yksi äänestäjä antaa useita ääniä: näytetään sekä äänet että äänestäneet.
      t.content.k > 1 ? h('div', { class: 'count' }, h('div', { class: 'num', id: 'res-marks' }, t.results.reduce((a, x) => a + x.count, 0)), h('div', { class: 'muted' }, 'annettuja ääniä yhteensä')) : null,
      h('div', { class: 'count' }, h('div', { class: 'num', id: 'res-cast' }, t.cast), h('div', { class: 'muted' }, t.content.k > 1 ? 'äänestäneitä (ilman tyhjiä ja hylättyjä)' : 'annettuja ääniä (ilman tyhjiä ja hylättyjä)')),
      h('div', { class: 'count' }, h('div', { class: 'num', id: 'res-blank' }, t.blank), h('div', { class: 'muted' }, 'tyhjiä')),
      h('div', { class: 'count' }, h('div', { class: 'num', id: 'res-rejected' }, t.rejected), h('div', { class: 'muted' }, 'hylättyjä'))));
}

function locksBox(r) {
  const lock = (slot, open) => h('div', { class: `lock ${open ? 'open' : ''}`, id: `lock-${slot}` },
    h('div', { class: 'num' }, open ? 'Avattu' : 'Lukossa'), h('div', { class: 'muted' }, `Ääntenlaskijan ${slot} avain`));
  return h('div', { class: 'locks' },
    art(chestArt(!!r.aPriv, !!r.bPriv), `Äänet arkussa lautalla. Lukko A on ${r.aPriv ? 'auki' : 'kiinni'}, lukko B on ${r.bPriv ? 'auki' : 'kiinni'}.`),
    h('div', { class: 'counts' }, lock('A', !!r.aPriv), lock('B', !!r.bPriv),
      h('p', { class: 'muted' }, 'Äänet aukeavat vasta, kun molemmat lukot on avattu. Yksi avain ei riitä.')));
}

const choiceText = (t, row) => (row.status === 'ok' ? row.choices.map((c) => t.content.options[c]).join(', ') : row.status === 'blank' ? 'tyhjä' : 'hylätty');

function voteRows(r) {
  const t = G.tallies[r.n];
  if (!t || t.error) return null;
  // Näkymä heijastetaan: omaa riviä ei korosteta. Oman äänen näkee äänestysnäkymästä.
  return h('div', { class: 'rows' },
    h('h3', {}, `Lipputunnisteet ja äänet (${t.rows.length})`),
    h('p', { class: 'muted' }, 'Jokainen rivi on yksi ääni. Lipputunniste ei kerro, kenen ääni on; äänestäjä näkee oman äänensä omalta laitteeltaan.'),
    h('table', { class: 'list' },
      t.rows.map((row) => h('tr', {}, h('td', {}, wordsEl(row.num, 'ticket')), h('td', {}, choiceText(t, row))))));
}

function myCodeStatus(r, id = 'code-status') {
  const b = G.boards[r.n];
  if (G.myChk == null || !b) return null;
  const used = b.used.some((u) => u.chk === G.myChk);
  return h('p', { class: `note ${used ? 'ok' : 'info'}`, id },
    used ? `Koodisi on merkitty käytetyksi kierroksella ${r.n}.` : `Koodiasi ei ole käytetty kierroksella ${r.n}.`);
}

// --- Äänestäjä -------------------------------------------------------------

function codeEntry() {
  return h('section', { class: 'card' },
    art(BOAT_ART, 'Kaarnalaiva purjehtii yöllä järvellä revontulten alla, purjeena keltainen äänestyslippu'),
    h('h2', {}, 'Anna äänestyskoodisi'),
    h('p', { class: 'muted' }, 'Neljä sanaa lapulta tai yksityisviestistä. Pienet kirjaimet, väliin väliviiva tai välilyönti.'),
    wordField('code', CODE_WORDS, 'sana-sana-sana-sana'),
    message('code'),
    h('button', { id: 'save-code', class: 'primary', onclick: () => {
      const w = validWords('code', CODE_WORDS);
      if (!w) {
        setMsg('code', 'Koodissa pitää olla neljä listan sanaa. Tarkista kirjoitusasu.');
        return render();
      }
      save('code', codeString(w));
      G.form.code = '';
      setMsg('code', null);
      setMsg('ticket', null);
      act(async () => {});
    } }, 'Jatka'));
}

async function fetchTicket(r) {
  const name = `r${r.n}`;
  let rec = load(name) || {};
  if (!rec.pending) {
    const { privateKey, pending } = await P.prepareTicket(r);
    await idb('readwrite', (s) => s.put(privateKey, keyId(r.n)));
    rec = { pending, ticketId: pending.ticket };
    save(name, rec); // tallennetaan ennen lähetystä, jotta katkennut pyyntö voidaan uusia
  }
  const res = await api('/ticket', { round: r.n, code: load('code'), blinded: rec.pending.blinded });
  if (res.error) {
    rec.error = res.error;
    save(name, rec);
    return;
  }
  try {
    rec = { ticket: await P.finishTicket(r, rec.pending, res.blindSig), ticketId: rec.ticketId };
  } catch {
    rec.error = 'bad_blind_signature';
  }
  save(name, rec);
}

async function castVote(r, choices) {
  const name = `r${r.n}`;
  const rec = load(name);
  const privateKey = await idb('readonly', (s) => s.get(keyId(r.n)));
  if (!rec?.ticket || !privateKey) {
    setMsg('vote', 'Lippua ei löydy tältä laitteelta. Ääntä ei voi antaa.');
    return;
  }
  const rand = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  rec.vote = await P.buildVote(r, rec.ticket, privateKey, choices);
  rec.sendAt = Date.now() + Math.floor(rand * SEND_DELAY_MS);
  save(name, rec);
}

// Lähettää odottavan äänen satunnaisen viiveen jälkeen. Pyynnössä ei ole koodia.
async function pump() {
  if (!G.st || G.sending) return;
  for (const r of G.st.rounds) {
    if (r.phase === 'new') continue;
    const name = `r${r.n}`;
    const rec = load(name);
    if (!rec?.vote || rec.error === 'late' || Date.now() < rec.sendAt) continue;
    G.sending = true;
    try {
      const res = await api('/vote', rec.vote);
      if (res.ok) {
        // Palvelin kuittasi: tuhotaan lipun yksityinen avain, säilytetään vain tunniste.
        await idb('readwrite', (s) => s.delete(keyId(r.n)));
        save(name, { ticketId: rec.ticketId, done: true });
      } else if (res.error === 'network') {
        rec.sendAt = Date.now() + 3000;
        save(name, rec);
      } else {
        rec.error = res.error === 'phase' ? 'late' : res.error;
        save(name, rec);
      }
    } finally {
      G.sending = false;
    }
    render(true);
  }
}

function ticketError(r, rec) {
  const again = (label) => h('button', { class: 'ghost', onclick: () => { save(`r${r.n}`, rec.pending ? { pending: rec.pending, ticketId: rec.ticketId } : null); render(); } }, label);
  const change = h('button', { class: 'ghost', id: 'change-code', onclick: () => { save('code', null); save(`r${r.n}`, rec.pending ? { pending: rec.pending, ticketId: rec.ticketId } : null); G.myChk = G.myChkFor = null; render(); } }, 'Kirjoita koodi uudelleen');
  if (rec.error === 'code_used') {
    return h('div', { class: 'note alarm', id: 'code-used' },
      h('h3', {}, 'Koodisi on jo käytetty tällä kierroksella'),
      h('p', {}, 'Et saanut lippua. Jos et itse hakenut lippua toisella laitteella, joku muu on käyttänyt koodiasi.'),
      h('p', {}, h('strong', {}, 'Ilmoita tästä heti puheenjohtajalle'), ' (nosta käsi tai kirjoita videoneuvottelun keskusteluun), ennen kuin äänestys suljetaan.'),
      h('p', { class: 'muted' }, 'Koodisi tarkiste: ', wordsEl(G.myChk, 'chk')));
  }
  if (rec.error === 'code_unknown') {
    return h('div', { class: 'note error', id: 'code-unknown' }, h('p', {}, 'Koodia ei tunnisteta. Tarkista, että kirjoitit sen oikein.'), change);
  }
  if (rec.error === 'code_restricted') {
    return h('div', { class: 'note info', id: 'code-restricted' }, h('p', {}, 'Tämä kierros on rajoitettu, eikä koodisi kelpaa siihen. Et osallistu tähän äänestykseen.'));
  }
  if (rec.error === 'late') return h('div', { class: 'note error' }, h('p', {}, 'Kierros suljettiin ennen kuin äänesi ehti perille. Ilmoita puheenjohtajalle.'));
  return h('div', { class: 'note error' }, h('p', {}, rec.error === 'bad_blind_signature' ? 'Palvelimen allekirjoitus ei kelpaa. Ilmoita puheenjohtajalle.' : errText(rec.error)), again('Yritä uudelleen'));
}

function ballot(r, cast = castVote) {
  const c = G.content[r.n];
  const f = (G.form.ballot = G.form.ballot && G.form.ballot.n === r.n ? G.form.ballot : { n: r.n, picks: [], blank: false, confirm: false });
  const toggle = (i) => {
    f.blank = false;
    if (f.picks.includes(i)) f.picks = f.picks.filter((x) => x !== i);
    else if (c.k === 1) f.picks = [i];
    else if (f.picks.length < c.k) f.picks.push(i);
    render();
  };
  const chosen = f.blank ? 'Tyhjä' : f.picks.slice().sort((a, b) => a - b).map((i) => c.options[i]).join(', ');
  if (f.confirm) {
    return h('div', { class: 'ballot' },
      h('p', {}, 'Olet äänestämässä:'),
      h('p', { class: 'chosen', id: 'chosen' }, chosen),
      h('p', { class: 'muted' }, 'Ääntä ei voi muuttaa lähettämisen jälkeen.'),
      message('vote'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', id: 'send-vote', disabled: G.busy, onclick: () => act(() => cast(r, f.blank ? [] : f.picks)) }, 'Lähetä ääni'),
        h('button', { class: 'ghost', onclick: () => { f.confirm = false; render(); } }, 'Takaisin')));
  }
  return h('div', { class: 'ballot' },
    c.options.map((label, i) => h('button', {
      class: `option ${f.picks.includes(i) ? 'on' : ''}`, 'data-option': i, 'aria-pressed': String(f.picks.includes(i)),
      disabled: !f.picks.includes(i) && c.k > 1 && f.picks.length >= c.k, onclick: () => toggle(i),
    }, label)),
    h('button', { class: `option blank ${f.blank ? 'on' : ''}`, id: 'blank', 'aria-pressed': String(f.blank), onclick: () => { f.blank = !f.blank; f.picks = []; render(); } }, 'Tyhjä'),
    c.k > 1 ? h('p', { class: 'muted' }, `Valittu ${f.picks.length} / ${c.k}`) : null,
    h('button', { class: 'primary', id: 'to-confirm', disabled: !f.blank && !f.picks.length, onclick: () => { f.confirm = true; render(); } }, 'Jatka'));
}

function voterView() {
  const code = load('code');
  if (!code) return [codeEntry(), voterExtras(null)];
  const r = activeRound();
  if (!r) {
    const last = lastClosed();
    return [
      last ? null : h('section', { class: 'card' }, h('h2', {}, 'Odota'), h('p', {}, 'Yhtään kierrosta ei ole nyt avoinna. Sivu päivittyy itsestään, kun puheenjohtaja avaa kierroksen.')),
      last ? voterResult(last) : null,
      last ? h('p', { class: 'muted', id: 'wait-note' }, 'Yhtään kierrosta ei ole nyt avoinna. Sivu päivittyy itsestään, kun puheenjohtaja avaa seuraavan.') : null,
      myVotes(last?.n),
      voterExtras(last),
    ];
  }
  const c = G.content[r.n];
  const rec = load(`r${r.n}`) || {};
  let body;
  if (!c || c.error) body = null;
  else if (rec.done) {
    body = h('div', { class: 'note ok', id: 'vote-done' },
      h('h3', {}, 'Ääni annettu'),
      h('p', {}, 'Lipputunnisteesi: ', wordsEl(G.ticketNums?.[rec.ticketId], 'ticket')),
      h('p', { class: 'muted' }, 'Näet oman äänesi tässä, kun tulos on laskettu. Kaikki äänet ovat Kokous-näkymässä.'));
  } else if (rec.vote && rec.error !== 'late') {
    body = h('div', { class: 'note info', id: 'vote-sending' }, h('h3', {}, 'Ääntä lähetetään'),
      h('p', {}, 'Lähetys tapahtuu satunnaisen, enintään 20 sekunnin viiveen jälkeen. Pidä tämä sivu auki.'));
  } else if (rec.error) body = ticketError(r, rec);
  else if (r.phase === 'tickets' && !rec.ticket) {
    body = h('div', {},
      h('p', {}, 'Hae lippu nyt. Äänestys avataan erikseen, kun kaikki ovat hakeneet lippunsa.'),
      h('p', { class: 'muted' }, 'Jos olet esteellinen tässä asiassa, älä hae lippua. Tyhjää äänestävä hakee lipun.'),
      h('button', { class: 'primary', id: 'get-ticket', disabled: G.busy, onclick: () => act(() => fetchTicket(r)) }, G.busy ? 'Haetaan…' : 'Hae lippu'));
  } else if (r.phase === 'tickets') {
    body = h('div', { class: 'note ok', id: 'ticket-ok' }, h('h3', {}, 'Lippu haettu'),
      h('p', {}, 'Odota, että puheenjohtaja avaa äänestyksen. Pidä tämä sivu auki samalla laitteella.'));
  } else if (!rec.ticket) {
    body = h('div', { class: 'note info', id: 'no-ticket' }, h('p', {}, 'Et hakenut lippua tälle kierrokselle, joten et voi äänestää siinä.'));
  } else body = ballot(r);
  return [h('section', { class: 'card' }, questionBox(r), body), myVotes(), voterExtras(r)];
}

function voterExtras(r) {
  const code = G.st && load('code');
  return h('section', { class: 'card quiet' },
    code && G.form.showCheck ? h('div', { id: 'my-check' },
      h('p', {}, 'Koodisi tarkiste: ', wordsEl(G.myChk, 'chk')),
      r ? myCodeStatus(r, 'code-status-check') : null,
      h('p', { class: 'muted' }, 'Tarkiste ei paljasta koodia. Esteellinen voi sen avulla osoittaa, ettei hänen koodiaan ole käytetty.')) : null,
    h('div', { class: 'row' },
      code ? h('button', { class: 'ghost', id: 'show-check', onclick: () => { G.form.showCheck = !G.form.showCheck; render(); } }, G.form.showCheck ? 'Piilota tarkiste' : 'Näytä koodini tarkiste') : null,
      // Kesken olevalla kierroksella ei ole tulosta katsottavana.
      activeRound() ? null : h('a', { class: 'button ghost', href: '#/kokous' }, 'Tulos ja kaikki äänet')));
}

// Omat äänet aiemmilta lasketuilta kierroksilta: pysyvät näkyvissä seuraavien kierrosten ajan.
function myVotes(skip) {
  const items = G.st.rounds.filter((r) => r.n !== skip && counted(r) && load(`r${r.n}`)?.done).map((r) => {
    const t = G.tallies[r.n];
    if (!t || t.error) return null;
    const row = t.rows.find((x) => x.ticket === load(`r${r.n}`).ticketId);
    return h('tr', { 'data-round': r.n },
      h('td', {}, h('div', { class: 'muted' }, `Kierros ${r.n}`), t.content.question),
      row ? h('td', {}, h('strong', {}, choiceText(t, row)), h('div', { class: 'small' }, wordsEl(row.num, 'ticket')))
        : h('td', { class: 'missing' }, 'Ääntäsi ei löydy lasketuista. Ilmoita puheenjohtajalle.'));
  }).filter(Boolean);
  if (!items.length) return null;
  return h('section', { class: 'card', id: 'my-votes' }, h('h3', {}, 'Omat ääneni'),
    h('p', { class: 'muted' }, 'Aiemmat kierrokset: valintasi ja lipputunnisteesi. Tiedot ovat vain tällä laitteella.'),
    h('table', {}, items));
}

// Äänestäjän oma näkymä suljetusta kierroksesta: tulos ja oma ääni, ei muiden rivejä.
function voterResult(r) {
  const t = G.tallies[r.n];
  // Oma ääni etsitään vain, jos tämä laite sai kuittauksen äänen vastaanotosta.
  const rec = load(`r${r.n}`);
  const mine = rec?.done ? rec.ticketId : null;
  const done = counted(r) && t && !t.error;
  const row = done && mine ? t.rows.find((x) => x.ticket === mine) : null;
  return h('section', { class: 'card' },
    questionBox(r),
    counted(r) ? resultBox(r) : h('p', { class: 'note info' }, 'Kierros on suljettu. Tulos näkyy kaikille yhtä aikaa, kun molemmat lukot on avattu ja tulos laskettu.'),
    row ? h('div', { class: 'note ok', id: 'own-row' }, h('h3', {}, 'Oma äänesi'),
      h('p', {}, h('span', { class: 'chosen' }, choiceText(t, row))),
      h('p', { class: 'muted' }, 'Lipputunnisteesi'),
      h('p', { class: 'big' }, h('span', { class: 'words ticket', id: 'own-ticket' }, words3(row.num))),
      h('p', { class: 'muted' }, 'Äänesi on mukana laskennassa. Löydät saman rivin tällä tunnisteella Kokous-näkymän listasta.'))
      : done && mine ? h('p', { class: 'note alarm', id: 'own-missing' }, 'Ääntäsi ei löydy lasketuista äänistä. Ilmoita heti puheenjohtajalle.') : null,
    G.form.showCheck ? null : myCodeStatus(r));
}

// --- Tarkastus -------------------------------------------------------------

// Vertaa selaimessa pyörivää sivua repon index.html:ään. Tämä on mukavuustarkistus:
// väärennetty sivu voisi näyttää vihreää, joten ohjeessa on myös riippumaton tapa.
async function checkSource() {
  G.src = { state: 'checking' };
  render();
  try {
    const get = async (url) => {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('fetch');
      return new Uint8Array(await res.arrayBuffer());
    };
    const hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const [served, repo] = await Promise.all([get(location.pathname), get(SOURCE)]);
    const [a, b] = [await hex(served), await hex(repo)];
    // Lisäksi: juuri tämä ajossa oleva skripti löytyy repon tiedostosta sellaisenaan.
    const running = new TextDecoder().decode(repo).includes(`<script>${document.scripts[0].textContent}</script>`);
    G.src = { state: a === b && running ? 'ok' : 'differs', served: a, repo: b, running };
  } catch {
    G.src = { state: 'unknown' };
  }
  render();
}

function sourceBox() {
  if (!G.src) { G.src = { state: 'checking' }; checkSource(); }
  const x = G.src;
  const text = {
    ok: ['✓ Sivu vastaa GitHubin lähdekoodia', 'Tässä selaimessa pyörivä sivu on sama kuin repon index.html.'],
    differs: ['✗ Sivu EROAA GitHubin lähdekoodista', 'Älä jatka ennen kuin syy on selvitetty. Julkaisu voi myös olla kesken: yritä hetken päästä uudelleen.'],
    checking: ['Verrataan sivua GitHubin lähdekoodiin…', ''],
    unknown: ['Vertailu ei onnistunut', 'GitHubiin ei saatu yhteyttä. Yritä uudelleen tai vertaa käsin.'],
  }[x.state];
  const page = PAGE || location.origin + location.pathname;
  return h('section', { class: 'card' },
    h('h3', {}, 'Lähdekoodi'),
    h('button', { class: `status ${x.state}`, id: 'source-status', 'data-state': x.state, 'aria-expanded': String(!!G.form.srcHelp), onclick: () => { G.form.srcHelp = !G.form.srcHelp; render(); } },
      text[0], h('small', {}, text[1], text[1] ? ' ' : '', G.form.srcHelp ? 'Piilota ohje.' : 'Paina, niin näet mitä verrattiin ja miten vertaat itse.')),
    G.form.srcHelp ? h('div', { id: 'source-help' },
      h('p', {}, 'Selain haki kaksi tiedostoa ja laski kummastakin SHA-256-tiivisteen: tämän sivun sellaisena kuin palvelin sen tarjoilee, ja repon ', h('span', { class: 'words' }, REPO), ' main-haaran index.html:n. Lisäksi se tarkisti, että juuri nyt ajossa oleva skripti on repon tiedostossa sellaisenaan.'),
      x.served ? h('pre', { id: 'source-hashes' }, `tämä sivu  ${x.served}\nGitHub     ${x.repo}\najossa oleva skripti on repon tiedostossa: ${x.running ? 'kyllä' : 'EI'}`) : null,
      h('p', {}, 'Tämä tarkistus on sivun itsensä tekemä. Väärennetty sivu voisi näyttää vihreää, joten riippumaton vertailu tehdään sivun ulkopuolella. Komentorivillä (Mac, Linux) kahden rivin pitää olla samat:'),
      h('pre', {}, `curl -s ${page} | shasum -a 256\ncurl -s ${SOURCE} | shasum -a 256`),
      h('p', {}, 'Windowsissa (PowerShell):'),
      h('pre', {}, `curl.exe -s -o sivu.html ${page}\ncurl.exe -s -o repo.html ${SOURCE}\nGet-FileHash sivu.html, repo.html`),
      h('p', {}, 'Ilman komentoriviä: avaa sivun lähdekoodi selaimessa (view-source:), tallenna se tiedostoksi ja vertaa GitHubista ladattuun index.html:ään millä tahansa tiivistetyökalulla.'),
      h('p', {}, 'Että repon index.html on rakennettu repon lähdekoodista, tarkistetaan näin (sama tehdään automaattisesti jokaiselle commitille, GitHubin Actions-välilehti):'),
      h('pre', {}, `git clone https://github.com/${REPO} && cd ${REPO.split('/')[1]}\nnpm ci && npm run verify`),
      h('button', { class: 'ghost', id: 'source-again', onclick: () => checkSource() }, 'Vertaa uudelleen')) : null);
}

function auditorView() {
  const st = G.st;
  const opened = st.rounds.filter((r) => r.phase !== 'new');
  const w = validWords('audit', 3);
  const target = w ? numOfWords(w, LIST) : null;
  const flag = (ok, text) => (ok ? null : h('span', { class: 'tag' }, text));
  return [
    h('section', { class: 'card' },
      h('h2', {}, 'Tarkastus'),
      h('p', { class: 'muted' }, 'Kuka tahansa voi tarkistaa täältä, onko koodia käytetty, täsmäävätkö lukumäärät ja vastaako sivu julkista lähdekoodia.')),
    h('section', { class: 'card' },
      h('h3', {}, 'Onko koodia käytetty?'),
      h('p', { class: 'muted' }, 'Anna koodin kolmen sanan tarkiste (äänestäjä näkee omansa äänestysnäkymästä). Tarkisteesta ei voi päätellä koodia.'),
      wordField('audit', 3, 'sana sana sana'),
      h('button', { class: 'ghost', id: 'audit-search', onclick: () => render() }, 'Hae'),
      fieldWords('audit').length && !w ? h('p', { class: 'muted' }, 'Anna kolme listan sanaa.') : null,
      w ? h('ul', { id: 'audit-result' }, opened.length ? opened.map((r) => {
        const used = G.boards[r.n]?.used.some((u) => u.chk === target);
        return h('li', { class: used ? 'used' : '' }, `Kierros ${r.n}: `, used ? h('strong', {}, 'käytetty') : 'ei käytetty');
      }) : h('li', {}, 'Yhtään kierrosta ei ole vielä avattu.')) : null),
    h('section', { class: 'card' },
      h('h3', {}, 'Lukumäärät kierroksittain'),
      h('p', { class: 'muted' }, st.codes.restricted ? `Koodeja jaettu nyt: tavallisia ${st.codes.regular}, rajoitettuja ${st.codes.restricted}.` : `Koodeja jaettu nyt: ${st.codes.regular}.`, ' Taulukossa on kullekin kierrokselle lipunhaun päättyessä jaettu määrä.'),
      opened.length ? h('table', { class: 'nums', id: 'audit-counts' },
        h('tr', {}, ['Kierros', 'Läsnä', 'Liput', 'Koodit', 'Äänet', 'Väärät', 'Jaettu'].map((x) => h('th', {}, x))),
        opened.map((r) => {
          const used = G.boards[r.n]?.used.length;
          return h('tr', { 'data-round': r.n },
            h('td', {}, `${r.n} · ${PHASES[r.phase]}`,
              flag(r.present == null || r.tickets <= r.present, 'lippuja yli läsnäolijoiden'),
              flag(r.votes <= r.tickets, 'ääniä yli lippujen'),
              flag(used == null || used === r.tickets, 'koodit ja liput eivät täsmää')),
            h('td', {}, r.present ?? '–'), h('td', {}, r.tickets), h('td', {}, used ?? '–'), h('td', {}, r.votes), h('td', {}, r.bad),
            h('td', {}, ((c) => c.regular + c.restricted)(r.codes || st.codes)));
        })) : h('p', { class: 'muted' }, 'Yhtään kierrosta ei ole vielä avattu.'),
      h('p', { class: 'muted' }, 'Koodit = käytetyt koodit, Väärät = tuntemattomat koodiyritykset, Jaettu = koodeja jaettu lipunhaun päättyessä. Lippuja saa olla enintään läsnäolijoiden verran, ääniä enintään lippujen verran, ja käytettyjä koodeja yhtä monta kuin lippuja.')),
    opened.map((r) => {
      const b = G.boards[r.n];
      return h('section', { class: 'card' },
        h('h3', {}, `Kierros ${r.n}`, r.restricted ? ' (rajoitettu)' : '', ` · ${PHASES[r.phase]}`),
        h('p', { class: 'muted' }, G.content[r.n]?.question || ''),
        h('p', { class: 'muted' }, 'Sisällön tarkiste: ', h('span', { class: 'words' }, hashWords(r.chash))),
        h('p', {}, `Käytettyjen koodien tarkisteet (${b ? b.used.length : '–'})`),
        h('p', { class: 'muted' }, 'Nämä ovat koodien tarkisteita: niistä näkee, millä koodeilla on haettu lippu. Ne eivät ole lipputunnisteita, eikä niistä voi päätellä, kuka äänesti mitä. Lipputunnisteet ja äänet ovat Kokous-näkymässä.'),
        b ? h('ul', { class: 'checks', 'data-round': r.n }, b.used.map((u) => h('li', { class: u.chk === target ? 'used' : '' },
          h('span', { class: 'words chk' }, words3(u.chk)), u.kind === 1 ? h('span', { class: 'tag' }, 'rajoitettu') : null))) : null);
    }),
    sourceBox(),
  ];
}

// --- Kokouksen yhteinen näkymä ja puheenjohtajan komennot ------------------

const secret = () => sessionStorage.getItem(ADMIN_KEY) || '';

async function admin(path, body, msgId = 'chair') {
  const res = await api(`/admin/${path}`, body, secret());
  if (res.error === 'unauthorized') sessionStorage.removeItem(ADMIN_KEY);
  setMsg(msgId, res.error ? errText(res.error) : null);
  return res;
}

// Näytettävä kierros: oletuksena kesken oleva tai viimeksi suljettu. Käsin tehty
// valinta on voimassa, kunnes kierroksen tilanne muuttuu (uusi kierros avataan).
const stageKey = () => `${activeRound()?.n || 0}:${lastClosed()?.n || 0}`;
function stageRound() {
  const pick = G.form.stage?.key === stageKey() ? G.st.rounds.find((r) => r.n === G.form.stage.n && r.phase !== 'new') : null;
  return pick || activeRound() || lastClosed();
}

function meetingView() {
  const st = G.st;
  const r = stageRound();
  const tellers = h('div', { class: 'counts' }, ['A', 'B'].map((slot) => {
    const t = st.tellers[slot];
    return h('div', { class: `lock ${t.confirmed ? 'open' : ''}`, id: `teller-${slot}` },
      h('div', { class: 'num' }, t.confirmed ? 'Valmis' : t.registered ? 'Vahvistamatta' : 'Ei avaimia'),
      h('div', { class: 'muted' }, `Ääntenlaskija ${slot}`),
      t.fingerprint != null ? h('div', { class: 'words' }, words3(t.fingerprint)) : null);
  }));
  const opened = st.rounds.filter((x) => x.phase !== 'new');
  let stage;
  if (!r) {
    stage = h('section', { class: 'card stage' }, h('h2', {}, 'Kokous ei ole vielä avannut äänestyskierrosta'),
      h('h3', {}, 'Ääntenlaskijoiden avaimet'), tellers);
  } else {
    const over = r.present != null && r.tickets > r.present;
    stage = h('section', { class: 'card stage' },
      questionBox(r, opened.length < 2), // valitsimen napissa on jo kierroksen numero
      G.content[r.n] && !G.content[r.n].error && r.phase !== 'closed' ? h('ol', { class: 'options' }, G.content[r.n].options.map((o) => h('li', {}, o))) : null,
      h('div', { class: 'phases' }, ['tickets', 'voting', 'closed'].map((p) => h('span', { class: p === r.phase ? 'on' : '', 'data-phase': p }, PHASES[p]))),
      over ? h('p', { class: 'note alarm', id: 'over-warning' }, `Varoitus: lippuja on haettu ${r.tickets}, mutta äänioikeutettuja on kirjattu läsnä vain ${r.present}.`) : null,
      r.present == null && r.tickets > 0 ? h('p', { class: 'note info', id: 'present-missing' }, 'Äänioikeutettujen läsnäolijoiden määrää ei ole kirjattu tälle kierrokselle.') : null,
      countsBox(r, true),
      r.phase === 'closed' ? locksBox(r) : [h('h3', {}, 'Ääntenlaskijoiden avaimet'), tellers],
      counted(r) ? [resultBox(r), voteRows(r)] : null,
      unlocked(r) && !r.shown ? h('p', { class: 'note info' }, 'Molemmat lukot on avattu. Tulos voidaan laskea.') : null);
  }
  const picker = opened.length > 1 ? h('nav', { class: 'rounds', id: 'round-picker' }, opened.map((o) => h('button', { class: o.n === r.n ? 'chip on' : 'chip', onclick: () => { G.form.stage = { n: o.n, key: stageKey() }; act(async () => {}); } }, `Kierros ${o.n}`))) : null;
  return [picker, stage, chairPanel(r)];
}

function chairPanel(r) {
  const st = G.st;
  if (!G.form.chairOpen) return h('section', { class: 'card quiet' }, h('button', { class: 'ghost', id: 'chair-open', onclick: () => { G.form.chairOpen = true; render(); } }, 'Hallinta'));
  if (!secret()) {
    return h('section', { class: 'card', id: 'chair' }, h('h3', {}, 'Hallinta'),
      h('input', { id: 'chair-secret', type: 'password', placeholder: 'Hallintasalasana', value: G.form.secret || '', autocomplete: 'off', oninput: (e) => { G.form.secret = e.target.value; } }),
      h('button', { class: 'primary', id: 'chair-login', onclick: () => act(async () => {
        sessionStorage.setItem(ADMIN_KEY, (G.form.secret || '').trim()); // liitetyssä salasanassa on usein välilyönti perässä
        G.form.secret = '';
        await admin('ping', {}, 'login');
      }) }, 'Kirjaudu'),
      message('login'));
  }
  const next = st.rounds.find((x) => x.phase === 'new');
  const active = activeRound();
  const parts = [];

  for (const slot of ['A', 'B']) {
    const t = st.tellers[slot];
    if (t.registered && !t.confirmed) {
      parts.push(h('div', { class: 'cmd' },
        h('p', {}, `Ääntenlaskija ${slot} lukee omalta laitteeltaan avaintensa tunnisteen. Vahvista, jos se on: `, wordsEl(t.fingerprint)),
        h('div', { class: 'row' },
          h('button', { class: 'primary', id: `confirm-${slot}`, disabled: G.busy, onclick: () => act(() => admin('teller-confirm', { slot, fingerprint: t.fingerprint }, `teller-${slot}`)) }, `Vahvista ${slot}`),
          h('button', { class: 'ghost', disabled: G.busy, onclick: () => act(() => admin('teller-reset', { slot }, `teller-${slot}`)) }, 'Hylkää avaimet')),
        message(`teller-${slot}`)));
    } else if (!t.registered) parts.push(h('div', { class: 'cmd' }, h('p', { class: 'muted' }, `Ääntenlaskija ${slot} ei ole vielä valinnut rooliaan (näkymä: Ääntenlaskija).`)));
  }

  // Suljetulle kierrokselle määrää kysytään vain, jos se jäi kirjaamatta.
  if (active || (r && r.present == null)) {
    const cur = active || r;
    parts.push(h('div', { class: 'cmd' },
      h('label', { for: 'present' }, `Äänioikeutettuja läsnä kierroksella ${cur.n} (paikalla ja etänä)`),
      h('div', { class: 'row' },
        h('input', { id: 'present', type: 'number', min: '0', inputmode: 'numeric', value: G.form.present ?? '', oninput: (e) => { G.form.present = e.target.value; } }),
        h('button', { class: 'ghost', id: 'present-save', disabled: G.busy, onclick: () => act(async () => {
          const count = parseInt(G.form.present, 10);
          if (!(count >= 0)) return setMsg('present', 'Anna läsnäolijoiden määrä numerona.');
          const res = await admin('present', { round: cur.n, count }, 'present');
          if (res.ok) { G.form.present = ''; setMsg('present', `Kirjattu: ${count}.`, 'ok'); }
        }) }, 'Kirjaa')),
      message('present')));
  }

  if (active?.phase === 'tickets') {
    parts.push(h('div', { class: 'cmd' },
      h('p', {}, 'Kun kaikki äänioikeutetut ovat hakeneet lipun ja määrä täsmää, avaa äänestys. Lippuja ei voi hakea sen jälkeen.'),
      h('div', { class: 'row' },
        confirmButton('start', 'Avaa äänestys', 'Vahvista: avaa äänestys', () => act(() => admin('start', { round: active.n }, 'phase')), 'primary'),
        confirmButton('abort', 'Keskeytä kierros', 'Vahvista: sulje kierros pysyvästi', () => act(() => admin('close', { round: active.n }, 'phase')))),
      message('phase')));
  }
  if (active?.phase === 'voting') {
    parts.push(h('div', { class: 'cmd' },
      h('p', {}, 'Sulje vasta, kun äänimäärä on pysynyt paikallaan vähintään 30 sekuntia: äänet lähtevät satunnaisella viiveellä.'),
      confirmButton('close', 'Sulje kierros', 'Vahvista: sulje pysyvästi', () => act(() => admin('close', { round: active.n }, 'phase'))),
      message('phase')));
  }
  if (!active && r && r.phase === 'closed' && !r.shown) {
    parts.push(h('div', { class: 'cmd' },
      h('p', {}, unlocked(r) ? 'Molemmat lukot on avattu. Laskenta näyttää tuloksen kaikille yhtä aikaa.' : 'Äänet ovat kahden lukon takana. Pyydä ääntenlaskijoita A ja B avaamaan tämän kierroksen lukkonsa: joko omalta laitteeltaan tai lukemalla kierroksen kahdeksan avainsanaa ääneen, jolloin kirjoitat ne tähän.'),
      ['A', 'B'].filter((slot) => !r[`${slot.toLowerCase()}Priv`]).map((slot) => h('div', { class: 'keyentry' },
        h('label', { for: `key-${slot}` }, `Ääntenlaskijan ${slot} avainsanat (${P.TELLER_WORDS} sanaa)`),
        wordField(`key-${slot}`, P.TELLER_WORDS, 'sana-sana-sana-…'),
        h('button', { class: 'ghost', id: `key-${slot}-send`, disabled: G.busy, onclick: () => act(async () => {
          const w = validWords(`key-${slot}`, P.TELLER_WORDS);
          if (!w) return setMsg(`key-${slot}`, `Tarvitaan ${P.TELLER_WORDS} sanalistan sanaa.`);
          const k = await P.tellerKeyFromWords(w);
          if (k.pub !== r[`${slot.toLowerCase()}Pub`]) return setMsg(`key-${slot}`, `Sanat eivät vastaa ääntenlaskijan ${slot} avainta. Tarkista sanat.`);
          const res = await api('/teller/release', { round: r.n, slot, priv: k.priv });
          setMsg(`key-${slot}`, res.error ? errText(res.error) : null);
          if (!res.error) G.form[`key-${slot}`] = '';
        }) }, `Avaa ${slot}:n lukko sanoilla`),
        message(`key-${slot}`))),
      h('button', { class: 'primary', id: 'count', disabled: !unlocked(r) || G.busy, onclick: () => act(() => admin('count', { round: r.n }, 'count')) }, 'Laske tulos'),
      message('count')));
  }
  if (!active && next) {
    const f = (G.form.open ||= { question: '', options: '', k: '1', restricted: false });
    const set = (k) => (e) => { f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; };
    parts.push(h('div', { class: 'cmd' },
      h('h3', {}, `Avaa kierros ${next.n}`),
      h('label', { for: 'q' }, 'Kysymys'),
      h('input', { id: 'q', type: 'text', value: f.question, oninput: set('question'), maxlength: '300' }),
      h('label', { for: 'opts' }, `Vaihtoehdot, yksi rivilleen (enintään ${MAX_OPTIONS}). Tyhjä ääni lisätään automaattisesti.`),
      h('textarea', { id: 'opts', rows: '4', oninput: set('options') }, f.options),
      h('label', { for: 'k' }, 'Valintojen enimmäismäärä'),
      h('input', { id: 'k', type: 'number', min: '1', inputmode: 'numeric', value: f.k, oninput: set('k') }),
      st.codes.restricted ? h('label', { class: 'check' }, h('input', { id: 'restricted', type: 'checkbox', checked: f.restricted, onchange: set('restricted') }), ' Rajoitettu kierros: rajoitetut koodit eivät kelpaa') : null,
      h('p', { class: 'muted' }, 'Sisältö lukitaan heti, eikä sitä voi muuttaa. Lipunhaku alkaa samalla.'),
      confirmButton('open', 'Avaa kierros ja lukitse sisältö', 'Vahvista: lukitse ja avaa lipunhaku', () => act(async () => {
        const options = f.options.split('\n').map((x) => x.trim()).filter(Boolean);
        const res = await admin('open', { round: next.n, question: f.question.trim(), options, k: parseInt(f.k, 10), restricted: !!st.codes.restricted && f.restricted }, 'open');
        if (res.ok) G.form.open = null;
      }), 'primary'),
      message('open')));
  }
  return h('section', { class: 'card', id: 'chair' }, h('h3', {}, 'Hallinta'), h('div', { class: 'cmds' }, parts), manageBox(active));
}

// Kokouksen hallinta: aineiston lataus, salasanan vaihto ja uusi kokous.
function manageBox(active) {
  const st = G.st;
  if (!G.form.manage) return h('div', { class: 'cmd' }, h('button', { class: 'ghost', id: 'manage-open', onclick: () => { G.form.manage = true; render(); } }, 'Tulokset ja asetukset'));
  const f = (G.form.mg ||= { secret: '', name: '', rounds: '20' });
  const set = (k) => (e) => { f[k] = e.target.value; };
  return h('div', { class: 'cmd', id: 'manage' },
    h('h3', {}, `Tulokset ja asetukset (${st.election})`),

    h('h3', {}, 'Tulokset ja tarkastusaineisto'),
    h('div', { class: 'row' },
      h('button', { class: 'ghost', id: 'copy-results', disabled: G.busy, onclick: () => act(async () => {
        const text = await resultsText();
        const ok = await copyText(text);
        G.form.resultsText = ok ? null : text;
        setMsg('export', ok ? 'Tulokset kopioitu leikepöydälle tekstinä.' : 'Selain esti kopioinnin. Valitse ja kopioi tulokset alla olevasta kentästä.', ok ? 'ok' : 'error');
      }) }, 'Kopioi tulokset tekstinä'),
      h('button', { class: 'ghost', id: 'export', disabled: G.busy, onclick: () => act(async () => {
        const boards = {};
        for (const r of st.rounds.filter((x) => x.phase !== 'new')) boards[r.n] = await api(`/board?round=${r.n}`);
        const url = URL.createObjectURL(new Blob([JSON.stringify({ votery: 1, state: await api('/state'), boards }, null, 1)], { type: 'application/json' }));
        const a = h('a', { href: url, download: `votery-${SPACE ? `${SPACE}-` : ''}${st.election}.json` });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }) }, 'Lataa tarkastusaineisto (JSON)')),
    message('export'),
    G.form.resultsText ? h('textarea', { id: 'results-text', readonly: true, rows: '10', onfocus: (e) => e.target.select() }, G.form.resultsText) : null,
    h('p', { class: 'muted' }, 'Tulokset tekstinä on pöytäkirjaan sopiva yhteenveto ilman tunnisteita. Tarkastusaineisto on raakadata, jolla laskennan voi toistaa jälkikäteen: kierrosten sisältö, salatut äänet, avatut lukot ja käytettyjen koodien tarkisteet. Kummassakaan ei ole tietoa siitä, kuka äänesti mitä.'),

    h('label', { for: 'new-secret' }, 'Uusi hallintasalasana (vähintään 16 merkkiä, ei ä, ö, å eikä välilyöntejä)'),
    h('div', { class: 'row' },
      h('input', { id: 'new-secret', type: 'text', value: f.secret, oninput: set('secret'), autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' }),
      h('button', { class: 'ghost', id: 'secret-random', onclick: () => { f.secret = randomWords(LIST, 12).filter((w) => /^[a-z]+$/.test(w)).slice(0, 6).join('-'); render(); } }, 'Arvo')),
    h('p', { class: 'muted' }, 'Kirjoita salasana muistiin ennen vaihtoa. Vanha lakkaa kelpaamasta heti.'),
    confirmButton('secret-set', 'Vaihda hallintasalasana', 'Vahvista: vaihda salasana', () => act(async () => {
      const res = await admin('secret', { secret: f.secret }, 'secret');
      if (!res.ok) return;
      sessionStorage.setItem(ADMIN_KEY, f.secret);
      f.secret = '';
      setMsg('secret', 'Hallintasalasana on vaihdettu.', 'ok');
    }), 'primary'),
    message('secret'),

    h('h3', {}, 'Aloita uusi kokous'),
    h('p', { class: 'note alarm' }, 'Tämä poistaa pysyvästi nykyisen kokouksen koodit, äänet, tulokset ja ääntenlaskijoiden avaimet. Lataa aineisto ensin, jos sitä tarvitaan pöytäkirjaan.'),
    h('label', { for: 'new-name' }, 'Uuden kokouksen nimi, esimerkiksi syyskokous-2026'),
    h('input', { id: 'new-name', type: 'text', value: f.name, oninput: (e) => { f.name = e.target.value = e.target.value.toLowerCase(); }, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '40' }),
    h('label', { for: 'new-rounds' }, 'Esiluotavien kierrosten määrä'),
    h('input', { id: 'new-rounds', type: 'number', min: '1', max: '99', inputmode: 'numeric', value: f.rounds, oninput: set('rounds') }),
    active ? h('p', { class: 'muted' }, 'Sulje kesken oleva kierros ensin.')
      : confirmButton('new-election', 'Aloita uusi kokous', `Vahvista: poista kokous ${st.election} ja aloita uusi`, () => act(async () => {
        const res = await admin('new-election', { name: f.name.trim(), rounds: parseInt(f.rounds, 10) }, 'newel');
        if (!res.ok) return;
        G.form = { chairOpen: true, manage: true };
        setMsg('newel', `Uusi kokous ${res.election} on aloitettu. Ääntenlaskijat valitsevat roolinsa ja koodit luodaan uudelleen.`, 'ok');
      })),
    message('newel'),
    SPACE ? null : spacesBox());
}

// Ihmisluettava yhteenveto lasketuista kierroksista pöytäkirjaa varten. Ei tunnisteita.
async function resultsText() {
  const st = G.st;
  const out = [`${st.election}: äänestystulokset`];
  for (const r of st.rounds.filter((x) => x.phase === 'closed')) {
    const c = G.content[r.n];
    const head = `Kierros ${r.n}: ${c && !c.error ? c.question : '(sisältöä ei voitu varmentaa)'}`;
    if (!counted(r)) { out.push('', head, 'Ei laskettu.'); continue; }
    const b = await api(`/board?round=${r.n}`);
    const t = b.error ? { error: b.error } : await P.tally(r, b.votes);
    if (t.error) { out.push('', head, `Laskenta epäonnistui: ${t.error}`); continue; }
    const k = t.content.k;
    const marks = t.results.reduce((a, x) => a + x.count, 0);
    out.push('', head, k === 1 ? 'Valittiin yksi.' : `Valittiin enintään ${k}.`,
      ...t.results.map((x) => `  ${x.label}: ${x.count}${x.tie && x.count > 0 ? ' (tasan)' : ''}`),
      [k > 1 ? `Annettuja ääniä yhteensä ${marks}` : null, `${k > 1 ? 'Äänestäneitä' : 'Annettuja ääniä'} ${t.cast}`, `tyhjiä ${t.blank}`, `hylättyjä ${t.rejected}`].filter(Boolean).join(', ') + '.',
      [r.present != null ? `Äänioikeutettuja läsnä ${r.present}` : null, `lippuja haettu ${r.tickets}`, `ääniä vastaanotettu ${r.votes}`].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) + '.');
  }
  if (out.length === 1) out.push('', 'Yhtään kierrosta ei ole suljettu.');
  return out.join('\n');
}

// Huoneet: erilliset kokoukset omalla osoitteella ja omalla hallintasalasanalla.
function spacesBox() {
  const f = (G.form.space ||= { name: '' });
  const link = (name) => `${PAGE || location.origin + location.pathname}?${name}`;
  const made = G.form.spaceMade;
  return [
    h('h3', {}, 'Huoneet'),
    h('p', { class: 'muted' }, 'Huone on erillinen kokous omalla osoitteellaan ja omalla hallintasalasanallaan. Se ei näe tätä kokousta eikä vaikuta siihen. Huoneen hallinta vaihtaa salasanansa ja kokouksensa nimen itse omasta Hallinnastaan.'),
    G.st.spaces.length ? h('table', { id: 'spaces' }, G.st.spaces.map((name) => h('tr', { 'data-space': name },
      h('td', {}, h('a', { href: link(name) }, link(name))),
      h('td', {}, h('div', { class: 'row' },
        confirmButton(`space-pw-${name}`, 'Uusi salasana', `Vahvista: vaihda huoneen ${name} salasana`, () => act(async () => {
          const res = await admin('space-secret', { name }, 'space');
          if (res.ok) G.form.spaceMade = { name: res.space, secret: res.secret, reset: true };
        })),
        confirmButton(`space-del-${name}`, 'Poista', `Vahvista: poista huone ${name}`, () => act(async () => {
          const res = await admin('space-delete', { name }, 'space');
          if (res.ok) { G.form.spaceMade = null; setMsg('space', `Huone ${name} on poistettu.`, 'ok'); }
        }))))))) : null,
    h('label', { for: 'space-name' }, 'Uuden huoneen nimi osoitteeseen (pienet kirjaimet a–z, numerot ja väliviiva)'),
    h('div', { class: 'row' },
      h('input', { id: 'space-name', type: 'text', value: f.name, oninput: (e) => { f.name = e.target.value = e.target.value.toLowerCase(); }, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '31' }),
      h('button', { class: 'ghost', id: 'space-create', disabled: G.busy, onclick: () => act(async () => {
        const res = await admin('space', { name: f.name.trim() }, 'space');
        if (!res.ok) return;
        G.form.spaceMade = { name: res.space, secret: res.secret };
        f.name = '';
      }) }, 'Luo huone')),
    message('space'),
    made ? h('div', { class: 'note ok', id: 'space-made' },
      h('h3', {}, made.reset ? `Huoneen ${made.name} salasana on vaihdettu` : `Huone ${made.name} on luotu`),
      h('p', {}, 'Osoite: ', h('span', { class: 'words', id: 'space-link' }, link(made.name))),
      h('p', {}, 'Hallintasalasana: ', h('span', { class: 'words', id: 'space-secret' }, made.secret)),
      h('p', { class: 'muted' }, 'Anna nämä huoneen käyttäjälle. Salasana näytetään vain nyt; käyttäjä voi vaihtaa sen omakseen huoneen Hallinnasta.')) : null,
  ];
}

// --- Ääntenlaskija ---------------------------------------------------------

// Rooli määräytyy siitä, minkä laskijan avaimet tällä laitteella on. Avaimia ei
// koskaan kirjoiteta yli eikä poisteta, jos ne on kerran saatu palvelimelle.
function tellerView() {
  const st = G.st;
  const held = ['A', 'B'].filter((s) => load(`teller-${s}`));
  const makeKeys = (sl) => act(async () => {
    if (load(`teller-${sl}`)) return; // olemassa olevia avaimia ei korvata
    const made = await P.tellerKeys(st.rounds.length, LIST);
    save(`teller-${sl}`, made); // tallennetaan ennen rekisteröintiä
    const res = await api('/teller/register', { slot: sl, pubs: made.map((k) => k.pub) });
    if (res.error === 'network') {
      // Pyyntö saattoi mennä perille: avaimet pidetään, tila selviää seuraavasta päivityksestä.
      setMsg('teller', 'Yhteys katkesi avaimia vietäessä. Tila tarkistetaan hetken päästä.');
    } else if (res.error) {
      save(`teller-${sl}`, null); // palvelin ei ottanut näitä avaimia vastaan
      setMsg('teller', errText(res.error));
    } else setMsg('teller', null);
  });
  const choose = ['A', 'B'].filter((s) => !held.includes(s)).map((s) => (st.tellers[s].registered
    ? h('p', { class: 'note ok', id: `slot-${s}-taken` }, `Ääntenlaskija ${s} on jo valittu toisella laitteella${st.tellers[s].confirmed ? ' ja puheenjohtaja on vahvistanut avaimet' : ''}.`)
    : h('button', { class: held.length ? 'ghost' : 'primary', id: `slot-${s}`, disabled: G.busy, onclick: () => makeKeys(s) }, `Olen ääntenlaskija ${s}`)));
  if (!held.length) {
    return h('section', { class: 'card' }, h('h2', {}, 'Ääntenlaskija'),
      h('p', {}, `Valitse, kumpi ääntenlaskija olet. Valinta luo samalla avaimesi kaikille ${st.rounds.length} kierrokselle; yksityiset avaimet jäävät vain tälle laitteelle.`),
      h('p', { class: 'note info' }, 'Käytä koko kokouksen ajan tätä samaa laitetta ja selainta. Älä tyhjennä selaimen tietoja äläkä käytä yksityistä selausta. Jos avaat sivun toisesta sovelluksesta (esimerkiksi videoneuvottelun tai viestisovelluksen linkistä), se voi aueta eri selaimeen, jossa avaimiasi ei ole.'),
      message('teller'),
      choose,
      st.tellers.A.registered && st.tellers.B.registered ? h('p', { class: 'note alarm', id: 'teller-nokeys' }, 'Molemmat ääntenlaskijat on jo valittu, mutta tällä selaimella ei ole kummankaan avaimia. Jos olet ääntenlaskija, avaa sivu samalla laitteella ja selaimella, jolla valitsit roolisi. Jos avaimet ovat kadonneet, kerro puheenjohtajalle.') : null);
  }
  return [
    held.length > 1 ? h('p', { class: 'note alarm', id: 'teller-both' }, 'Tällä laitteella on molempien ääntenlaskijoiden avaimet. Se sopii kokeiluun, mutta oikeassa kokouksessa laskijoilla pitää olla eri laitteet.') : null,
    message('teller'),
    held.map((slot) => tellerCard(slot, held.length > 1 ? `-${slot}` : '')),
    held.length < 2 && choose.length ? h('section', { class: 'card quiet' }, choose) : null,
  ];
}

function tellerCard(slot, sfx) {
  const st = G.st;
  const col = slot === 'A' ? 'a' : 'b';
  const keys = load(`teller-${slot}`);
  const t = st.tellers[slot];
  const mine = (r) => r[`${col}Pub`] === keys[r.n - 1]?.pub;
  const pending = st.rounds.filter((r) => r.phase === 'new');
  const mismatch = st.rounds.filter((r) => r[`${col}Pub`] && r.phase === 'new' && !mine(r));
  const waiting = !t.registered && !st.rounds.some(mine);
  return [
    h('section', { class: 'card' }, h('h2', {}, `Ääntenlaskija ${slot}`),
      waiting ? h('p', { class: 'note info' }, 'Avaimet on luotu tälle laitteelle, mutta palvelin ei ole vielä vahvistanut saaneensa niitä.')
        : mismatch.length || (pending.length && !pending.some(mine))
          ? h('p', { class: 'note alarm', id: `teller-mismatch${sfx}` }, 'Palvelimella on eri avaimet kuin tällä laitteella. Ilmoita puheenjohtajalle: avaimet pitää hylätä ja luoda uudelleen.')
          : h('div', { class: 'note ok', id: `teller-ready${sfx}` },
            h('p', {}, 'Avaimesi ovat palvelimella. Lue tämä tunniste ääneen puheenjohtajalle:'),
            h('p', { class: 'words big', id: `teller-fp${sfx}` }, words3(G.fp?.[slot])),
            h('p', { class: 'muted' }, t.confirmed ? 'Puheenjohtaja on vahvistanut avaimet.' : 'Odottaa puheenjohtajan vahvistusta.')),
      h('p', { class: 'muted' }, 'Pidä tämä laite ja selain tallessa kokouksen loppuun. Äänet ovat kahden lukon takana, ja sinulla on toisen avain. Lukon voi avata vasta, kun kierros on suljettu; avaaminen julkaisee kierroksen avaimen, jotta äänet voidaan laskea.')),
    h('section', { class: 'card' }, h('h3', {}, `Kierrokset (${slot})`),
      h('table', { class: 'list' }, st.rounds.filter((r) => r.phase !== 'new').map((r) => {
        const released = !!r[`${col}Priv`];
        const id = `release-${r.n}${sfx}`;
        const k = keys[r.n - 1];
        return h('tr', {},
          h('td', {}, `Kierros ${r.n}`), h('td', { class: 'muted' }, PHASES[r.phase]),
          h('td', {}, released ? h('span', { class: 'tag ok', id: `released-${r.n}${sfx}` }, 'lukko avattu')
            : !mine(r) ? h('span', { class: 'muted' }, 'ei tämän laitteen avain')
              : r.phase !== 'closed' ? h('button', { class: 'ghost', id, disabled: true }, 'Avaa lukko')
                : [G.form.showKey === id && k.words
                  ? h('p', { class: 'words big', id: `keywords-${r.n}${sfx}` }, k.words.join(' '))
                  : k.words ? h('button', { class: 'ghost', id: `show-${r.n}${sfx}`, onclick: () => { G.form.showKey = id; render(); } }, 'Näytä avainsanat') : null,
                confirmButton(id, 'Avaa lukko', `Vahvista: avaa kierroksen ${r.n} lukko`, () => act(async () => {
                  const res = await api('/teller/release', { round: r.n, slot, priv: k.priv });
                  setMsg('teller', res.error ? errText(res.error) : null);
                }), 'primary')]));
      })),
      st.rounds.every((r) => r.phase === 'new') ? h('p', { class: 'muted' }, 'Yhtään kierrosta ei ole vielä avattu.') : null),
  ];
}

// --- Runko -----------------------------------------------------------------

// --- Yhteislaite ------------------------------------------------------------
// Kännykättömille: yksi käynti lipunhakuvaiheen aikana. Laite hakee lipun,
// äänestäjä valitsee heti, ja laite salaa ja allekirjoittaa äänen, tuhoaa lipun
// avaimen ja unohtaa koodin. Äänet odottavat jonossa sekoitetussa järjestyksessä
// ja lähtevät satunnaisin viivein vasta, kun puheenjohtaja avaa äänestyksen.
// Palvelimelle nämä äänestäjät näyttävät samalta kuin muutkin.

const kioskQueue = (n) => (load('kiosk') || {})[n] || { items: [], sent: 0, lost: 0 };
const kioskSave = (n, q) => save('kiosk', { ...(load('kiosk') || {}), [n]: q });
const kioskKey = (n) => `kiosk:${SCOPE}${G.st.election}:${n}`;
const rand32 = () => crypto.getRandomValues(new Uint32Array(1))[0];

async function kioskDrop(n) {
  await idb('readwrite', (s) => s.delete(kioskKey(n)));
  save('kiosk-current', null);
}

async function kioskTicket(r) {
  const w = validWords('kcode', CODE_WORDS);
  if (!w) return setMsg('kiosk', 'Koodissa pitää olla neljä listan sanaa. Tarkista kirjoitusasu.');
  let cur = load('kiosk-current');
  if (!cur || cur.n !== r.n || !cur.pending) {
    const { privateKey, pending } = await P.prepareTicket(r);
    await idb('readwrite', (s) => s.put(privateKey, kioskKey(r.n)));
    cur = { n: r.n, pending };
    save('kiosk-current', cur);
  }
  const res = await api('/ticket', { round: r.n, code: codeString(w), blinded: cur.pending.blinded });
  if (res.error) {
    const text = {
      code_used: 'Tämä koodi on jo käytetty tällä kierroksella. Jos et ole itse äänestänyt, ilmoita heti puheenjohtajalle.',
      code_unknown: 'Koodia ei tunnisteta. Tarkista kirjoitusasu.',
      code_restricted: 'Tämä kierros on rajoitettu, eikä koodisi kelpaa siihen.',
      network: 'Yhteys ei toimi. Yritä uudelleen samalla koodilla.',
    }[res.error] || errText(res.error);
    return setMsg('kiosk', text);
  }
  try {
    save('kiosk-current', { n: r.n, ticket: await P.finishTicket(r, cur.pending, res.blindSig) });
  } catch {
    return setMsg('kiosk', 'Palvelimen allekirjoitus ei kelpaa. Kutsu valvoja.');
  }
  G.form.kcode = '';
  G.form.ballot = null;
  setMsg('kiosk', null);
}

async function kioskCast(r, choices) {
  const cur = load('kiosk-current');
  const privateKey = await idb('readonly', (s) => s.get(kioskKey(r.n)));
  if (!cur?.ticket || cur.n !== r.n || !privateKey) return setMsg('vote', 'Lippua ei löydy tältä laitteelta. Kutsu valvoja.');
  const vote = await P.buildVote(r, cur.ticket, privateKey, choices);
  const q = kioskQueue(r.n);
  q.items.splice(rand32() % (q.items.length + 1), 0, { vote }); // satunnaiseen kohtaan: jono ei kerro käyntijärjestystä
  kioskSave(r.n, q);
  await kioskDrop(r.n); // lipun avain ja keskeneräinen tila pois heti
  const done = (G.kioskDone = { n: r.n, num: await ticketNum(unb64(cur.ticket.ticket)) });
  G.form.ballot = null;
  setTimeout(() => { if (G.kioskDone === done) { G.kioskDone = null; render(true); } }, 30000);
}

async function kioskPump() {
  if (!G.st || G.kioskSending || !load('kiosk')) return;
  G.kioskSending = true;
  try {
    for (const r of G.st.rounds) {
      const q = kioskQueue(r.n);
      if (!q.items.length) continue;
      if (r.phase === 'closed') {
        kioskSave(r.n, { ...q, items: [], lost: q.lost + q.items.length });
        render(true);
        continue;
      }
      if (r.phase !== 'voting') continue;
      if (q.items.some((it) => !it.sendAt)) {
        for (const it of q.items) it.sendAt ||= Date.now() + Math.floor((rand32() / 2 ** 32) * SEND_DELAY_MS);
        kioskSave(r.n, q);
      }
      const due = q.items.find((it) => Date.now() >= it.sendAt);
      if (!due) continue;
      const res = await api('/vote', due.vote);
      const now = kioskQueue(r.n); // jonoon on voinut tulla uusi ääni lähetyksen aikana
      const i = now.items.findIndex((it) => it.vote.ticket === due.vote.ticket);
      if (i < 0) continue;
      if (res.ok) { now.items.splice(i, 1); now.sent++; }
      else if (res.error === 'network' || res.error === 'phase') now.items[i].sendAt = Date.now() + 3000;
      else { now.items.splice(i, 1); now.lost++; }
      kioskSave(r.n, now);
      render(true);
    }
  } finally {
    G.kioskSending = false;
  }
}

function kioskStatus() {
  const all = load('kiosk') || {};
  const rows = Object.entries(all).filter(([, q]) => q.items.length || q.sent || q.lost);
  return h('section', { class: 'card quiet', id: 'kiosk-status' },
    h('p', { class: 'muted' }, 'Valvojalle: pidä laite päällä, verkossa ja tämä sivu auki, kunnes jono on tyhjä. Äänet lähtevät, kun puheenjohtaja avaa äänestyksen.'),
    rows.map(([n, q]) => h('p', { class: q.lost ? 'note alarm' : 'muted', 'data-round': n },
      `Kierros ${n}: jonossa `, h('strong', { class: 'queued' }, String(q.items.length)), ', lähetetty ', h('strong', { class: 'sent' }, String(q.sent)),
      q.lost ? `, MENETETTY ${q.lost}. Ilmoita puheenjohtajalle: kierros suljettiin ennen kuin äänet ehtivät perille.` : '')));
}

function kioskView() {
  if (!load('kiosk-on')) {
    return h('section', { class: 'card' }, h('h2', {}, 'Yhteislaite'),
      h('p', {}, 'Tämä tila on tarkoitettu kokoustilan yhteiselle laitteelle, jolla äänestävät ne, joilla ei ole omaa laitetta. Jokainen käy laitteella kerran lipunhakuvaiheen aikana.'),
      h('p', { class: 'note info' }, 'Älä ota tilaa käyttöön omalla puhelimellasi. Omalla laitteella äänestetään tavallisessa näkymässä.'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', id: 'kiosk-on', onclick: () => { save('kiosk-on', true); render(); } }, 'Ota yhteislaitetila käyttöön'),
        h('a', { class: 'button ghost', href: '#/' }, 'Takaisin')));
  }
  const r = activeRound();
  const cur = load('kiosk-current');
  let card;
  if (G.kioskDone) {
    card = h('section', { class: 'card' }, h('div', { class: 'note ok', id: 'kiosk-done' },
      h('h2', {}, 'Äänesi on tallennettu'),
      h('p', {}, 'Se lähetetään, kun puheenjohtaja avaa äänestyksen. Lipputunnisteesi:'),
      h('p', { class: 'big' }, h('span', { class: 'words ticket', id: 'kiosk-ticket' }, words3(G.kioskDone.num))),
      h('p', { class: 'muted' }, 'Kirjoita sanat muistiin, jos haluat tarkistaa äänesi tulostaululta.')),
      h('button', { class: 'primary', id: 'kiosk-next', onclick: () => { G.kioskDone = null; render(); } }, 'Valmis, seuraava äänestäjä'));
  } else if (!r) {
    card = h('section', { class: 'card' }, h('h2', {}, 'Odota'), h('p', {}, 'Yhtään kierrosta ei ole nyt avoinna.'));
  } else if (cur?.ticket && cur.n === r.n) {
    card = h('section', { class: 'card' }, questionBox(r), ballot(r, kioskCast));
  } else if (r.phase !== 'tickets') {
    card = h('section', { class: 'card' }, questionBox(r),
      h('p', { class: 'note info', id: 'kiosk-late' }, 'Lipunhaku on tällä kierroksella päättynyt. Yhteislaitteella äänestetään lipunhaun aikana.'));
  } else {
    card = h('section', { class: 'card' }, questionBox(r),
      h('p', {}, 'Anna äänestyskoodisi. Valitset heti sen jälkeen.'),
      h('p', { class: 'muted' }, 'Jos olet esteellinen tässä asiassa, älä syötä koodia.'),
      wordField('kcode', CODE_WORDS, 'sana-sana-sana-sana'),
      message('kiosk'),
      h('button', { class: 'primary', id: 'kiosk-go', disabled: G.busy, onclick: () => act(() => kioskTicket(r)) }, G.busy ? 'Haetaan…' : 'Jatka'));
  }
  return [card, kioskStatus()];
}

// --- Koodien luonti (koodien jakajan omalla koneella, ei heijasteta) --------

function codesView() {
  const st = G.st;
  if (!secret()) {
    return h('section', { class: 'card' }, h('h2', {}, 'Koodien luonti'),
      h('p', { class: 'note alarm' }, 'Älä avaa tätä näkymää heijastetulla tai jaetulla näytöllä: koodit näkyvät ruudulla.'),
      h('input', { id: 'codes-secret', type: 'password', placeholder: 'Hallintasalasana', value: G.form.secret || '', autocomplete: 'off', oninput: (e) => { G.form.secret = e.target.value; } }),
      message('codes'),
      h('button', { class: 'primary', id: 'codes-login', onclick: () => act(async () => {
        sessionStorage.setItem(ADMIN_KEY, (G.form.secret || '').trim()); // liitetyssä salasanassa on usein välilyönti perässä
        G.form.secret = '';
        await admin('ping', {}, 'codes');
      }) }, 'Kirjaudu'));
  }
  const f = (G.form.codes ||= { regular: '', restricted: '0' });
  const made = G.made || [];
  const list = (kind, title) => {
    const own = made.filter((c) => c.kind === kind);
    if (!own.length) return null;
    return h('div', { class: 'codesheet', 'data-kind': kind },
      h('h3', {}, `${title}: ${own.length} koodia`, h('span', { class: 'muted' }, kind ? ' · oma kulho' : '')),
      h('div', { class: 'slips' }, own.map((c) => h('div', { class: 'slip' },
        h('div', { class: 'muted' }, kind ? 'Rajoitettu koodi' : 'Äänestyskoodi', ` · ${st.election}`),
        h('div', { class: 'words code' }, c.code),
        h('div', { class: 'muted' }, location.origin + location.pathname + location.search)))));
  };
  return [
    h('section', { class: 'card noprint' }, h('h2', {}, 'Koodien luonti'),
      h('p', {}, `Palvelimella on nyt ${st.codes.regular} tavallista ja ${st.codes.restricted} rajoitettua koodia.`),
      h('p', { class: 'muted' }, 'Koodit syntyvät tässä selaimessa. Palvelimelle lähtee vain tiiviste, laji ja tarkiste. Koodeja voi luoda lisää milloin tahansa; aiemmin luodut pysyvät voimassa, eikä koodin lajia voi muuttaa.'),
      h('label', { for: 'n-regular' }, 'Tavallisia koodeja (kelpaavat kaikilla kierroksilla)'),
      h('input', { id: 'n-regular', type: 'number', min: '0', inputmode: 'numeric', value: f.regular, oninput: (e) => { f.regular = e.target.value; } }),
      h('label', { for: 'n-restricted' }, 'Rajoitettuja koodeja (eivät kelpaa rajoitetulla kierroksella)'),
      h('input', { id: 'n-restricted', type: 'number', min: '0', inputmode: 'numeric', value: f.restricted, oninput: (e) => { f.restricted = e.target.value; } }),
      message('codes'),
      h('button', { class: 'primary', id: 'make-codes', disabled: G.busy, onclick: () => act(async () => {
        const counts = [parseInt(f.regular || '0', 10), parseInt(f.restricted || '0', 10)];
        if (!counts.every((n) => n >= 0 && n <= 2000) || counts[0] + counts[1] < 1) return setMsg('codes', 'Anna koodien määrät numeroina.');
        const fresh = [];
        const seen = new Set(made.map((c) => c.chk));
        for (const kind of [0, 1]) {
          while (fresh.filter((c) => c.kind === kind).length < counts[kind]) {
            const code = randomCode(LIST);
            const chk = await codeCheck(st.salt, code);
            if (seen.has(chk)) continue;
            seen.add(chk);
            fresh.push({ code, kind, chk, auth: await codeAuth(st.salt, code) });
          }
        }
        const res = await admin('codes', { codes: fresh.map(({ auth, kind, chk }) => ({ auth, kind, chk })) }, 'codes');
        if (res.ok) {
          G.made = [...made, ...fresh];
          G.form.codes = null;
          setMsg('codes', `Luotu ${counts[0]} tavallista ja ${counts[1]} rajoitettua koodia. Tulosta tai kopioi ne nyt: koodeja ei tallenneta, ja ne katoavat, kun sivu suljetaan.`, 'ok');
        }
      }) }, 'Luo koodit'),
      made.length ? h('div', { class: 'row' },
        h('button', { class: 'ghost', id: 'print-codes', onclick: () => window.print() }, 'Tulosta laput'),
        h('button', { class: 'ghost', id: 'copy-codes', onclick: async () => {
          const text = [[0, 'TAVALLISET'], [1, 'RAJOITETUT']].filter(([k]) => made.some((c) => c.kind === k))
            .map(([k, t]) => `${t}\n${made.filter((c) => c.kind === k).map((c) => c.code).join('\n')}`).join('\n\n');
          // Leikepöytä-API ei toimi kaikissa selaimissa: varalla vanha kopiointitapa, ja
          // jos sekään ei onnistu, koodit näytetään tekstinä käsin kopioitavaksi.
          const ok = await copyText(text);
          G.form.copyText = ok ? null : text;
          setMsg('copy', ok ? `Kopioitu ${made.length} koodia leikepöydälle. Lähetä etäosallistujille jokaiselle oma koodi yksityisviestinä.` : 'Selain esti kopioinnin. Valitse ja kopioi koodit alla olevasta kentästä.', ok ? 'ok' : 'error');
          render();
        } }, 'Kopioi tekstinä')) : null,
      message('copy'),
      G.form.copyText ? h('textarea', { id: 'copy-text', readonly: true, rows: '8', class: 'wordinput', onfocus: (e) => e.target.select() }, G.form.copyText) : null),
    made.length ? h('section', { class: 'card', id: 'codes-out' }, list(0, 'Tavalliset'), list(1, 'Rajoitetut')) : null,
  ];
}

const VIEWS = { koodit: ['Luo koodit', codesView], laskija: ['Ääntenlaskija', tellerView], kokous: ['Kokous', meetingView], '': ['Äänestys', voterView], tarkastus: ['Tarkastus', auditorView], yhteislaite: ['Yhteislaite', kioskView, true] };

const root = document.getElementById('app');

function render(fromPoll) {
  const a = document.activeElement;
  const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.type !== 'checkbox';
  // Kirjoittamista ei keskeytetä taustapäivityksellä: näkymä piirretään, kun kenttä jätetään.
  if (fromPoll && typing) {
    G.dirty = true;
    return;
  }
  G.dirty = false;
  const focus = a && a.id ? { id: a.id, start: a.selectionStart, end: a.selectionEnd } : null;
  const v = VIEWS[route()] ? route() : '';
  document.body.dataset.view = v || 'aanestys';
  const body = G.noSpace ? h('section', { class: 'card', id: 'no-space' }, h('h2', {}, 'Huonetta ei ole'), h('p', {}, `Huonetta ”${SPACE}” ei ole perustettu tai se on poistettu. Tarkista osoite.`), h('a', { class: 'button ghost', href: location.pathname }, 'Päähuoneeseen'))
    : !G.st ? h('section', { class: 'card' }, h('p', {}, G.offline ? 'Palvelimeen ei saada yhteyttä.' : 'Ladataan…')) : VIEWS[v][1]();
  root.replaceChildren(...[
    h('header', {}, h('h1', {}, h('a', { href: `https://github.com/${REPO}#readme`, target: '_blank', rel: 'noopener', title: 'Lähdekoodi ja mallin kuvaus GitHubissa' }, 'Votery')),
      // Äänestys ja kokouksen nimi ovat linkkejä, paitsi siinä näkymässä, jossa jo ollaan.
      h('span', { class: 'muted' }, v === '' ? 'Äänestys' : h('a', { href: '#/', id: 'head-vote' }, 'Äänestys'),
        G.st ? [' · ', v === 'kokous' ? G.st.election : h('a', { href: '#/kokous', id: 'head-election' }, G.st.election)] : null), SPACE ? h('span', { class: 'tag space', id: 'space-tag' }, `Huone ${SPACE}`) : null),
    G.offline && G.st ? h('p', { class: 'note error' }, 'Yhteys palvelimeen katkesi. Yritetään uudelleen…') : null,
    h('main', {}, body),
    h('footer', {}, Object.entries(VIEWS).filter(([, x]) => !x[2]).map(([k, [label]]) => h('a', { href: `#/${k}`, class: k === v ? 'on' : '' }, label))),
  ].filter(Boolean));
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) {
      el.focus();
      try { el.setSelectionRange(focus.start, focus.end); } catch { /* ei tekstikenttä */ }
    }
  }
}

// Tunnisteiden sanat lasketaan valmiiksi (SHA-256 on asynkroninen).
async function precompute() {
  if (!G.st) return;
  G.ticketNums ||= {};
  for (const r of G.st.rounds) {
    const id = load(`r${r.n}`)?.ticketId;
    if (id && G.ticketNums[id] == null) G.ticketNums[id] = await ticketNum(unb64(id));
  }
  G.fp = {};
  for (const [slot, col] of [['A', 'a'], ['B', 'b']]) G.fp[slot] = await fingerprintOf(G.st.rounds.map((r) => r[`${col}Pub`]));
}

async function tick() {
  if (!document.hidden) await refresh();
  // Kysely 5 s välein, kun jotain on kesken (kierros auki tai tulos laskematta), muuten
  // 10 s välein. Piilossa oleva välilehti ei kysele lainkaan.
  const last = G.st && lastClosed();
  const busy = !G.st || activeRound() || (last && !counted(last));
  setTimeout(tick, busy ? 5000 : 10000);
}

window.addEventListener('hashchange', () => { render(); refresh(); });
document.addEventListener('focusout', () => setTimeout(() => { if (G.dirty) render(true); }, 50));
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(async () => { await pump(); await kioskPump(); }, 500);
render();
tick();
