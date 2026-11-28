// Votery-palvelin: yksi Worker + yksi Durable Object (SQLite). Pelkkä API ja CORS.
//
// Periaatteet:
// - Ei lokitusta, ei IP-osoitteita, ei aikaleimoja mihinkään tauluun.
// - Taulut ovat WITHOUT ROWID -tauluja, joten lisäysjärjestys ei tallennu.
// - Koodit (codes, used) ja äänet (votes) eivät jaa yhtään kenttää.
// - Sokea allekirjoitus tehdään vain kirjastolla @cloudflare/blindrsa-ts.

import { DurableObject } from 'cloudflare:workers';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import {
  b64, unb64, concat, sha256, enc, codeWords, codeString, codeAuth, fingerprintOf, contentString,
  voteMessage, CHECK_SPACE, CODE_WORDS, TICKET_LEN, PREFIX_LEN, RSA_LEN, SIG_LEN, CT_LEN, MAX_OPTIONS,
} from '../shared/util.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    // Tila valitaan polun alusta: /s/<tila>/... on huone, muu on päähuone.
    // Jokainen tila on oma Durable Objectinsa: oma tietokanta, salasana ja kokous.
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/s\/([^/]+)(\/.*)$/);
    if (m && !SPACE_NAME.test(m[1])) return json({ error: 'no_space' }, 404);
    if (m) url.pathname = m[2];
    if (url.pathname.startsWith('/internal/')) return json({ error: 'not_found' }, 404); // vain DO:lta toiselle
    // Selaimen lähettämät sisäiset otsakkeet eivät koskaan pääse perille.
    const headers = new Headers(request.headers);
    headers.delete(INTERNAL);
    headers.delete(SPACE);
    if (m) headers.set(SPACE, m[1]);
    const body = request.method === 'POST' ? await request.arrayBuffer() : undefined;
    return spaceStub(env, m?.[1]).fetch(new Request(url, { method: request.method, headers, body }));
  },
};

const SPACE = 'X-Votery-Space';
const INTERNAL = 'X-Votery-Internal';
const SPACE_NAME = /^[a-z0-9][a-z0-9-]{1,30}$/;
const spaceStub = (env, name) => env.ELECTION_DO.get(env.ELECTION_DO.idFromName(name ? `space:${name}` : 'votery'));

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code) => {
  throw new HttpError(status, code);
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS },
  });

function bytes(value, len) {
  let out;
  try {
    out = unb64(value);
  } catch {
    fail(400, 'bad_request');
  }
  if (out.length !== len) fail(400, 'bad_request');
  return out;
}

const SLOTS = { A: 'a', B: 'b' };
const X25519_PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);

export class Election extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.keys = new Map(); // tuodut RSA-avaimet muistissa
    // Workersissa on natiivi RSA-RAW; Nodessa (ei käytössä tuotannossa) ei.
    this.suite = RSABSSA.SHA384.PSS.Randomized({ supportsRSARAW: env.RSA_RAW !== 'off' });
    // Huoneen tietokanta luodaan vasta, kun huone perustetaan: pelkkä osoitteen
    // arvaaminen ei luo mitään. Varsinainen kokous alustetaan ensimmäisellä pyynnöllä.
    this.ready = this.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).toArray().length > 0;
  }

  init(name) {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS codes(auth TEXT PRIMARY KEY, kind INTEGER NOT NULL, chk INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rounds(
        n INTEGER PRIMARY KEY, phase TEXT NOT NULL, restricted INTEGER NOT NULL DEFAULT 0,
        content TEXT, chash TEXT, present INTEGER, bad INTEGER NOT NULL DEFAULT 0,
        rsa_pub TEXT, rsa_priv TEXT, a_pub TEXT, b_pub TEXT, a_priv TEXT, b_priv TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS used(round INTEGER NOT NULL, auth TEXT NOT NULL, bhash TEXT NOT NULL,
        PRIMARY KEY(round, auth)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS votes(round INTEGER NOT NULL, ticket TEXT NOT NULL, prefix TEXT NOT NULL,
        bsig TEXT NOT NULL, ct TEXT NOT NULL, sig TEXT NOT NULL, PRIMARY KEY(round, ticket)) WITHOUT ROWID;
    `);
    this.ready = true;
    if (!this.meta('salt')) this.begin(name, parseInt(this.env.ROUNDS || '20', 10) || 20);
  }

  // Aloittaa tyhjän kokouksen: uusi suola ja esiluodut kierrokset.
  begin(name, rounds) {
    this.setMeta('election', name);
    this.setMeta('salt', b64(crypto.getRandomValues(new Uint8Array(16))));
    const n = Math.min(Math.max(rounds, 1), 99);
    for (let i = 1; i <= n; i++) this.sql.exec(`INSERT INTO rounds(n, phase) VALUES (?, 'new')`, i);
  }

  election() {
    return this.meta('election') || this.env.ELECTION || 'default';
  }

  meta(k) {
    return this.sql.exec('SELECT v FROM meta WHERE k = ?', k).toArray()[0]?.v ?? null;
  }
  setMeta(k, v) {
    this.sql.exec('INSERT INTO meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }
  round(n) {
    if (!Number.isInteger(n)) fail(400, 'bad_request');
    return this.sql.exec('SELECT * FROM rounds WHERE n = ?', n).toArray()[0] ?? fail(404, 'no_round');
  }

  async fetch(request) {
    try {
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname}`;
      const space = request.headers.get(SPACE);
      if (request.headers.get(INTERNAL) === '1') return json(await this.internal(url.pathname, await request.json()));
      if (!this.ready) {
        if (space) fail(404, 'no_space');
        this.init(this.env.ELECTION || 'default');
      }
      if (route === 'GET /state') return json(await this.state());
      if (route === 'GET /board') return json(this.board(parseInt(url.searchParams.get('round'), 10)));
      if (request.method !== 'POST') fail(404, 'not_found');
      let body;
      try {
        body = await request.json();
      } catch {
        fail(400, 'bad_request');
      }
      if (!body || typeof body !== 'object') fail(400, 'bad_request');
      if (url.pathname.startsWith('/admin/')) await this.requireAdmin(request);
      switch (url.pathname) {
        case '/ticket': return json(await this.ticket(body));
        case '/vote': return json(await this.vote(body));
        case '/teller/register': return json(this.tellerRegister(body));
        case '/teller/release': return json(await this.tellerRelease(body));
        case '/admin/ping': return json({ ok: true });
        case '/admin/secret': return json(await this.setSecret(body));
        case '/admin/new-election': return json(this.newElection(body));
        case '/admin/codes': return json(this.addCodes(body));
        case '/admin/teller-confirm': return json(await this.tellerConfirm(body));
        case '/admin/teller-reset': return json(this.tellerReset(body));
        case '/admin/open': return json(await this.open(body));
        case '/admin/present': return json(this.present(body));
        case '/admin/start': return json(this.start(body));
        case '/admin/close': return json(this.close(body));
        case '/admin/count': return json(this.count(body));
        case '/admin/space': return json(await this.spaceCreate(body, space));
        case '/admin/space-delete': return json(await this.spaceDelete(body, space));
        case '/admin/space-secret': return json(await this.spaceSecret(body, space));
        default: fail(404, 'not_found');
      }
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code }, e.status);
      return json({ error: 'internal' }, 500); // ei lokitusta
    }
  }

  async requireAdmin(request) {
    // Kelpaa sivulta asetettu salaisuus (tiiviste meta-taulussa) tai ylläpitäjän
    // varakeino, Workerin salaisuus ADMIN_SECRET.
    const env = this.env.ADMIN_SECRET && this.env.ADMIN_SECRET.length >= 16 ? this.env.ADMIN_SECRET : null;
    const stored = this.meta('admin_hash');
    if (!env && !stored) fail(503, 'admin_not_configured');
    const given = b64(await sha256(enc.encode((request.headers.get('Authorization') || '').replace(/^Bearer /, ''))));
    const envHash = env ? b64(await sha256(enc.encode(env))) : null;
    if (given !== stored && given !== envHash) fail(401, 'unauthorized');
  }

  // --- Huoneet -------------------------------------------------------------
  // Päähuoneen hallinta voi perustaa erillisiä huoneita: omia kokouksia omalla
  // osoitteella. Huone saa alkusalasanan, jonka sen käyttäjä vaihtaa omakseen.

  spaces() { return JSON.parse(this.meta('spaces') || '[]'); }

  async spaceCall(name, path, body) {
    const res = await spaceStub(this.env, name).fetch(new Request(`https://do${path}`, {
      method: 'POST', headers: { [INTERNAL]: '1', [SPACE]: name, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    return res.json();
  }

  async spaceCreate({ name }, space) {
    if (space) fail(403, 'main_only');
    if (typeof name !== 'string' || !SPACE_NAME.test(name)) fail(400, 'bad_name');
    if (this.spaces().length >= 50) fail(409, 'too_many');
    const secret = this.newSecret();
    const res = await this.spaceCall(name, '/internal/create', { name, hash: b64(await sha256(enc.encode(secret))) });
    if (res.error) fail(409, res.error);
    this.setMeta('spaces', JSON.stringify([...this.spaces().filter((x) => x !== name), name].sort()));
    return { ok: true, space: name, secret };
  }

  newSecret() {
    const raw = crypto.getRandomValues(new Uint8Array(20));
    return Array.from(raw, (x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('').replace(/(.{5})(?=.)/g, '$1-');
  }

  // Päähuoneen hallinta voi antaa huoneelle uuden salasanan, jos vanha on hukassa.
  async spaceSecret({ name }, space) {
    if (space) fail(403, 'main_only');
    if (!this.spaces().includes(name)) fail(404, 'no_space');
    const secret = this.newSecret();
    const res = await this.spaceCall(name, '/internal/secret', { hash: b64(await sha256(enc.encode(secret))) });
    if (res.error) fail(409, res.error);
    return { ok: true, space: name, secret };
  }

  async spaceDelete({ name }, space) {
    if (space) fail(403, 'main_only');
    if (!this.spaces().includes(name)) fail(404, 'no_space');
    await this.spaceCall(name, '/internal/delete', {});
    this.setMeta('spaces', JSON.stringify(this.spaces().filter((x) => x !== name)));
    return { ok: true };
  }

  // Vain toisen Durable Objectin kutsuttavissa: Worker poistaa otsakkeen ulkoa tulevista.
  async internal(path, body) {
    if (path === '/internal/create') {
      if (this.ready) return { error: 'space_exists' };
      this.init(body.name);
      this.setMeta('admin_hash', body.hash);
      return { ok: true };
    }
    if (path === '/internal/secret') {
      if (!this.ready) return { error: 'no_space' };
      this.setMeta('admin_hash', body.hash);
      return { ok: true };
    }
    if (path === '/internal/delete') {
      await this.ctx.storage.deleteAll();
      this.keys.clear();
      this.ready = false;
      return { ok: true };
    }
    return { error: 'not_found' };
  }

  // Hallintasalasanan vaihto sivulta. Vanha sivulta asetettu salaisuus lakkaa kelpaamasta.
  async setSecret({ secret }) {
    // Vain ASCII: salaisuus kulkee HTTP-otsakkeessa, jossa muut merkit eivät ole luotettavia.
    if (typeof secret !== 'string' || !/^[\x21-\x7e]{16,200}$/.test(secret)) fail(400, 'weak_secret');
    this.setMeta('admin_hash', b64(await sha256(enc.encode(secret))));
    return { ok: true };
  }

  // Uusi kokous sivulta: tyhjentää kaiken paitsi hallintasalasanan.
  newElection({ name, rounds = 20 }) {
    if (typeof name !== 'string' || !/^[a-z0-9åäö][a-z0-9åäö-]{2,39}$/.test(name)) fail(400, 'bad_name');
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 99) fail(400, 'bad_request');
    if (name === this.election()) fail(409, 'same_name'); // selaimen tallennus on kokouskohtainen
    if (this.sql.exec(`SELECT n FROM rounds WHERE phase IN ('tickets', 'voting')`).toArray().length) fail(409, 'round_active');
    const keep = ['admin_hash', 'spaces'].map((k) => [k, this.meta(k)]);
    this.sql.exec('DELETE FROM votes; DELETE FROM used; DELETE FROM codes; DELETE FROM rounds; DELETE FROM meta;');
    this.keys.clear();
    for (const [k, v] of keep) if (v) this.setMeta(k, v);
    this.begin(name, rounds);
    return { ok: true, election: name };
  }

  // --- Julkinen tila ------------------------------------------------------

  async state() {
    const count = (table) =>
      Object.fromEntries(this.sql.exec(`SELECT round, COUNT(*) AS c FROM ${table} GROUP BY round`).toArray().map((r) => [r.round, r.c]));
    const tickets = count('used');
    const votes = count('votes');
    const kinds = Object.fromEntries(this.sql.exec('SELECT kind, COUNT(*) AS c FROM codes GROUP BY kind').toArray().map((r) => [r.kind, r.c]));
    const rounds = this.sql.exec('SELECT * FROM rounds ORDER BY n').toArray();
    const tellers = {};
    for (const [slot, col] of Object.entries(SLOTS)) {
      tellers[slot] = {
        registered: rounds.filter((r) => r[`${col}_pub`]).length,
        confirmed: this.meta(`teller_${slot}`) === '1',
        fingerprint: await this.fingerprint(col, rounds),
      };
    }
    return {
      election: this.election(),
      spaces: this.spaces(),
      salt: this.meta('salt'),
      codes: { regular: kinds[0] || 0, restricted: kinds[1] || 0 },
      tellers,
      rounds: rounds.map((r) => ({
        n: r.n, phase: r.phase, restricted: !!r.restricted, content: r.content, chash: r.chash,
        present: r.present, bad: r.bad, codes: JSON.parse(this.meta(`codes:${r.n}`) || 'null'), rsaPub: r.rsa_pub ? JSON.parse(r.rsa_pub) : null,
        aPub: r.a_pub, bPub: r.b_pub, aPriv: r.a_priv, bPriv: r.b_priv,
        tickets: tickets[r.n] || 0, votes: votes[r.n] || 0, shown: this.meta(`shown_${r.n}`) === '1',
      })),
    };
  }

  // Laskijan avainjoukon tunniste: luku, jonka selain näyttää kolmena sanana.
  async fingerprint(col, rounds) {
    return fingerprintOf(rounds.map((r) => r[`${col}_pub`]));
  }

  board(n) {
    const r = this.round(n);
    const used = this.sql
      .exec('SELECT c.chk AS chk, c.kind AS kind FROM used u JOIN codes c ON c.auth = u.auth WHERE u.round = ? ORDER BY c.chk', n)
      .toArray();
    // Äänet julkaistaan vasta suljetulta kierrokselta, tunnisteen mukaan järjestettynä.
    const votes = r.phase === 'closed'
      ? this.sql.exec('SELECT ticket, prefix, bsig, ct, sig FROM votes WHERE round = ? ORDER BY ticket', n).toArray()
      : null;
    return { round: n, phase: r.phase, used, votes };
  }

  // --- Avaimet ------------------------------------------------------------

  async rsaKey(r, type) {
    const id = `${r.n}:${type}`;
    if (!this.keys.has(id)) {
      const alg = { name: 'RSA-PSS', hash: 'SHA-384' };
      const key = type === 'private'
        ? await crypto.subtle.importKey('pkcs8', unb64(r.rsa_priv), alg, true, ['sign'])
        : await crypto.subtle.importKey('jwk', JSON.parse(r.rsa_pub), alg, true, ['verify']);
      this.keys.set(id, key);
    }
    return this.keys.get(id);
  }

  // --- Lipun haku ---------------------------------------------------------

  async ticket({ round: n, code, blinded }) {
    let r = this.round(n);
    if (r.phase !== 'tickets') fail(409, 'phase');
    const blindedMsg = bytes(blinded, RSA_LEN);
    const words = codeWords(code);
    if (words.length !== CODE_WORDS) fail(400, 'bad_request');
    const auth = await codeAuth(this.meta('salt'), codeString(words));
    const bhash = b64(await sha256(blindedMsg));
    const key = await this.rsaKey(r, 'private');

    // Atominen osuus: tästä eteenpäin ei awaitia ennen kuin koodi on merkitty.
    r = this.round(n);
    if (r.phase !== 'tickets') fail(409, 'phase');
    const c = this.sql.exec('SELECT kind FROM codes WHERE auth = ?', auth).toArray()[0];
    if (!c) {
      this.sql.exec('UPDATE rounds SET bad = bad + 1 WHERE n = ?', n);
      fail(403, 'code_unknown');
    }
    if (r.restricted && c.kind === 1) fail(403, 'code_restricted');
    const prev = this.sql.exec('SELECT bhash FROM used WHERE round = ? AND auth = ?', n, auth).toArray()[0];
    // Sama sokaistu viesti uudelleen = saman pyynnön uusinta (katkennut yhteys): sama vastaus.
    if (prev && prev.bhash !== bhash) fail(409, 'code_used');
    if (!prev) this.sql.exec('INSERT INTO used(round, auth, bhash) VALUES (?, ?, ?)', n, auth, bhash);

    try {
      return { blindSig: b64(await this.suite.blindSign(key, blindedMsg)) };
    } catch {
      if (!prev) this.sql.exec('DELETE FROM used WHERE round = ? AND auth = ?', n, auth);
      fail(400, 'bad_request');
    }
  }

  // --- Äänestys -----------------------------------------------------------

  async vote({ round: n, ticket, prefix, bsig, ct, sig }) {
    let r = this.round(n);
    if (r.phase !== 'voting') fail(409, 'phase');
    const t = bytes(ticket, TICKET_LEN);
    const p = bytes(prefix, PREFIX_LEN);
    const s = bytes(bsig, RSA_LEN);
    const c = bytes(ct, CT_LEN);
    const g = bytes(sig, SIG_LEN);

    const pub = await this.rsaKey(r, 'public');
    if (!(await this.suite.verify(pub, s, concat(p, t)))) fail(403, 'bad_ticket');
    let ok = false;
    try {
      const tk = await crypto.subtle.importKey('raw', t, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, tk, g, voteMessage(unb64(r.chash), c));
    } catch {
      ok = false;
    }
    if (!ok) fail(403, 'bad_signature');

    r = this.round(n);
    if (r.phase !== 'voting') fail(409, 'phase');
    const prev = this.sql.exec('SELECT ct FROM votes WHERE round = ? AND ticket = ?', n, b64(t)).toArray()[0];
    if (prev) {
      if (prev.ct === b64(c)) return { ok: true }; // saman äänen uusinta
      fail(409, 'ticket_used');
    }
    this.sql.exec('INSERT INTO votes(round, ticket, prefix, bsig, ct, sig) VALUES (?, ?, ?, ?, ?, ?)',
      n, b64(t), b64(p), b64(s), b64(c), b64(g));
    return { ok: true };
  }

  // --- Ääntenlaskijat -----------------------------------------------------

  slot(slot) {
    return SLOTS[slot] ?? fail(400, 'bad_request');
  }

  tellerRegister({ slot, pubs }) {
    const col = this.slot(slot);
    const rounds = this.sql.exec('SELECT n, phase, a_pub, b_pub FROM rounds ORDER BY n').toArray();
    if (!Array.isArray(pubs) || pubs.length !== rounds.length) fail(400, 'bad_request');
    const keys = pubs.map((p) => b64(bytes(p, 32)));
    if (this.meta(`teller_${slot}`) === '1') fail(409, 'teller_confirmed');
    const free = rounds.filter((r) => r.phase === 'new' && !r[`${col}_pub`]);
    if (!free.length || rounds.some((r) => r.phase === 'new' && r[`${col}_pub`])) fail(409, 'teller_registered');
    for (const r of free) this.sql.exec(`UPDATE rounds SET ${col}_pub = ? WHERE n = ?`, keys[r.n - 1], r.n);
    return { ok: true, rounds: free.map((r) => r.n) };
  }

  async tellerConfirm({ slot, fingerprint }) {
    const col = this.slot(slot);
    const rounds = this.sql.exec('SELECT * FROM rounds ORDER BY n').toArray();
    const fp = await this.fingerprint(col, rounds);
    if (fp === null || fp !== fingerprint) fail(409, 'fingerprint_mismatch');
    this.setMeta(`teller_${slot}`, '1');
    return { ok: true };
  }

  // Laskija vaihtuu tai laite katoaa: avaamattomien kierrosten avaimet nollataan.
  tellerReset({ slot }) {
    const col = this.slot(slot);
    this.sql.exec(`UPDATE rounds SET ${col}_pub = NULL WHERE phase = 'new'`);
    this.setMeta(`teller_${slot}`, '0');
    return { ok: true };
  }

  async tellerRelease({ round: n, slot, priv }) {
    const col = this.slot(slot);
    const r = this.round(n);
    if (r.phase !== 'closed') fail(409, 'phase');
    const sk = bytes(priv, 32);
    // Tarkista WebCryptolla, että yksityinen avain vastaa rekisteröityä julkista avainta.
    let pub;
    try {
      const base = new Uint8Array(32);
      base[0] = 9;
      const key = await crypto.subtle.importKey('pkcs8', concat(X25519_PKCS8, sk), { name: 'X25519' }, false, ['deriveBits']);
      const point = await crypto.subtle.importKey('raw', base, { name: 'X25519' }, false, []);
      pub = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: point }, key, 256));
    } catch {
      fail(400, 'bad_request');
    }
    if (b64(pub) !== r[`${col}_pub`]) fail(403, 'wrong_key');
    this.sql.exec(`UPDATE rounds SET ${col}_priv = ? WHERE n = ? AND phase = 'closed'`, b64(sk), n);
    return { ok: true };
  }

  // --- Puheenjohtajan komennot -------------------------------------------

  addCodes({ codes }) {
    if (!Array.isArray(codes) || codes.length > 5000) fail(400, 'bad_request');
    for (const c of codes) {
      bytes(c.auth, 32);
      if (![0, 1].includes(c.kind) || !Number.isInteger(c.chk) || c.chk < 0 || c.chk >= CHECK_SPACE) fail(400, 'bad_request');
    }
    // Olemassa olevaa koodia ei muuteta: lajia ei voi vaihtaa jaon jälkeen.
    for (const c of codes) this.sql.exec('INSERT INTO codes(auth, kind, chk) VALUES (?, ?, ?) ON CONFLICT(auth) DO NOTHING', c.auth, c.kind, c.chk);
    return { ok: true };
  }

  async open({ round: n, question, options, k, restricted }) {
    const r = this.round(n);
    if (r.phase !== 'new') fail(409, 'locked');
    if (this.sql.exec(`SELECT n FROM rounds WHERE phase IN ('tickets', 'voting')`).toArray().length) fail(409, 'round_active');
    if (this.meta('teller_A') !== '1' || this.meta('teller_B') !== '1' || !r.a_pub || !r.b_pub) fail(409, 'tellers_not_ready');
    if (typeof question !== 'string' || !question.trim() || question.length > 300) fail(400, 'bad_content');
    if (!Array.isArray(options) || options.length < 1 || options.length > MAX_OPTIONS) fail(400, 'bad_content');
    if (options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 120) || new Set(options).size !== options.length) fail(400, 'bad_content');
    if (!Number.isInteger(k) || k < 1 || k > options.length) fail(400, 'bad_content');

    const content = contentString({ election: this.election(), round: n, question, options, k, restricted: !!restricted });
    const chash = b64(await sha256(enc.encode(content)));
    const pair = await this.suite.generateKey({ publicExponent: Uint8Array.from([1, 0, 1]), modulusLength: 2048 });
    const pub = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.publicKey));
    const priv = b64(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)));

    // Sisältö lukitaan samalla päivityksellä, joka avaa lipunhaun.
    if (this.round(n).phase !== 'new') fail(409, 'locked');
    if (this.sql.exec(`SELECT n FROM rounds WHERE phase IN ('tickets', 'voting')`).toArray().length) fail(409, 'round_active');
    this.sql.exec(`UPDATE rounds SET phase = 'tickets', restricted = ?, content = ?, chash = ?, rsa_pub = ?, rsa_priv = ? WHERE n = ?`,
      restricted ? 1 : 0, content, chash, pub, priv, n);
    return { ok: true, chash };
  }

  present({ round: n, count }) {
    this.round(n);
    if (!Number.isInteger(count) || count < 0 || count > 100000) fail(400, 'bad_request');
    this.sql.exec('UPDATE rounds SET present = ? WHERE n = ?', count, n);
    return { ok: true };
  }

  start({ round: n }) {
    if (this.round(n).phase !== 'tickets') fail(409, 'phase');
    this.freezeCodes(n);
    this.sql.exec(`UPDATE rounds SET phase = 'voting' WHERE n = ?`, n);
    return { ok: true };
  }

  codeCounts() {
    const kinds = [0, 0];
    for (const row of this.sql.exec('SELECT kind, COUNT(*) AS c FROM codes GROUP BY kind')) kinds[row.kind] = row.c;
    return { regular: kinds[0], restricted: kinds[1] };
  }

  // Kun lipunhaku päättyy, kierrokselle jää talteen silloin jaettujen koodien määrä:
  // myöhemmin luodut koodit eivät ole voineet olla tällä kierroksella käytössä.
  freezeCodes(n) { this.setMeta(`codes:${n}`, JSON.stringify(this.codeCounts())); }

  // Lukitsee kierroksen pysyvästi ja tuhoaa sen RSA-yksityisavaimen.
  close({ round: n }) {
    const r = this.round(n);
    if (r.phase !== 'tickets' && r.phase !== 'voting') fail(409, 'phase');
    if (r.phase === 'tickets') this.freezeCodes(n);
    this.sql.exec(`UPDATE rounds SET phase = 'closed', rsa_priv = NULL WHERE n = ?`, n);
    this.keys.delete(`${n}:private`);
    return { ok: true };
  }

  // Laskenta: tulos tulee näkyviin kaikille yhtä aikaa. Avaimet ovat tässä
  // vaiheessa jo julkisia, joten komento ei paljasta mitään uutta; se vain
  // kertoo sivuille, että tuloksen saa näyttää.
  count({ round: n }) {
    const r = this.round(n);
    if (r.phase !== 'closed' || !r.a_priv || !r.b_priv) fail(409, 'phase');
    this.setMeta(`shown_${n}`, '1');
    return { ok: true };
  }
}
