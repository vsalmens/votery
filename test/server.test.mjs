// Päästä päähän -testit ja hylkäystestit paikallista Workeria vastaan.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import sodium from 'libsodium-wrappers';
import { startServer, addCodes, setupTellers, getTicket, release, P, WORDLIST } from './harness.mjs';
import { b64, unb64, sha256, enc, voteMessage, PT_LEN } from '../src/shared/util.js';

let s, codes, keys;
const VOTERS = 30;

before(async () => {
  s = await startServer({ rounds: 8 });
  codes = await addCodes(s, VOTERS, 3);
  keys = await setupTellers(s);
});
after(() => s.stop());

const open = (round, extra = {}) =>
  s.admin('open', { round, question: `Kysymys ${round}`, options: ['Aino', 'Väinö', 'Kerttu', 'Onni'], k: 1, restricted: false, ...extra });

// Allekirjoittaa ja lähettää mielivaltaisen selvätekstin (kelvottomien äänten testaukseen).
async function rawVote(n, t, pt) {
  const round = await s.round(n);
  const ct = P.seal(pt, round);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, t.privateKey, voteMessage(unb64(round.chash), ct)));
  return s.call('/vote', { round: n, ...t.ticket, ct: b64(ct), sig: b64(sig) });
}

async function runRound(n, k, pick) {
  assert.equal((await open(n, { k })).ok, true);
  assert.equal((await s.admin('present', { round: n, count: VOTERS })).ok, true);
  const regular = codes.filter((c) => c.kind === 0);
  const tickets = await Promise.all(regular.map((c) => getTicket(s, n, c.code)));
  assert.ok(tickets.every((t) => t.ticket), 'kaikki saavat lipun');
  assert.equal((await s.round(n)).tickets, VOTERS);
  assert.equal((await s.admin('start', { round: n })).ok, true);
  const round = await s.round(n);
  const expected = [0, 0, 0, 0];
  let blank = 0;
  await Promise.all(tickets.map(async (t, i) => {
    const choices = pick(i);
    choices.forEach((c) => expected[c]++);
    if (!choices.length) blank++;
    const res = await s.call('/vote', await P.buildVote(round, t.ticket, t.privateKey, choices));
    assert.equal(res.ok, true);
  }));
  assert.equal((await s.board(n)).votes, null, 'ääniä ei julkaista ennen sulkemista');
  assert.equal((await s.admin('close', { round: n })).ok, true);
  await release(s, n, keys);
  const board = await s.board(n);
  const result = await P.tally(await s.round(n), board.votes);
  assert.deepEqual(result.content.options.map((_, i) => result.results.find((r) => r.index === i).count), expected);
  assert.equal(result.blank, blank);
  assert.equal(result.rejected, 0);
  assert.equal(result.cast, VOTERS - blank);
  assert.equal(result.total, VOTERS);
  assert.equal(board.used.length, VOTERS);
  // Jokainen äänestäjä löytää oman lippunsa taululta.
  for (const t of tickets) assert.ok(board.votes.some((v) => v.ticket === t.ticket.ticket));
  // Taulu on järjestetty tunnisteen, ei saapumisjärjestyksen mukaan.
  const ids = board.votes.map((v) => v.ticket);
  assert.deepEqual(ids, [...ids].sort());
  return result;
}

test('päästä päähän: 30 äänestäjää, yksi valinta', async () => {
  const r = await runRound(1, 1, (i) => (i % 10 === 9 ? [] : [i % 3]));
  assert.equal(r.blank, 3);
  assert.equal(r.results[0].count, 9);
  assert.ok(r.results.slice(0, 3).every((x) => x.tie), 'tasatilanne merkitään');
  assert.equal(r.results[3].count, 0);
});

test('päästä päähän: 30 äänestäjää, enintään K=3 valintaa', async () => {
  const r = await runRound(2, 3, (i) => [[0, 1, 2], [3], [1, 3], [], [2, 0]][i % 5]);
  assert.equal(r.cast, 24);
  assert.equal(r.blank, 6);
});

test('hylkäykset', async (t) => {
  const n = 3;
  assert.equal((await open(n, { k: 2, restricted: true })).ok, true);
  const [c1, c2, c3, c4, c5] = codes.filter((c) => c.kind === 0).map((c) => c.code);
  const restricted = codes.find((c) => c.kind === 1).code;

  await t.test('kierroksen sisältöä ei voi muuttaa lukituksen jälkeen', async () => {
    const before = await s.round(n);
    const res = await open(n, { question: 'Toinen kysymys', options: ['X', 'Y'] });
    assert.equal(res.status, 409);
    assert.equal(res.error, 'locked');
    const now = await s.round(n);
    assert.equal(now.content, before.content);
    assert.equal(now.chash, before.chash);
  });

  await t.test('toista kierrosta ei voi avata kesken', async () => {
    assert.equal((await open(4)).error, 'round_active');
  });

  await t.test('rajoitettu koodi ei kelpaa rajoitetulla kierroksella', async () => {
    assert.equal((await getTicket(s, n, restricted)).error, 'code_restricted');
  });

  await t.test('tuntematon koodi hylätään ja lasketaan', async () => {
    assert.equal((await getTicket(s, n, 'aamu-aamu-aamu-aamu')).error, 'code_unknown');
    assert.equal((await s.round(n)).bad, 1);
  });

  const t1 = await getTicket(s, n, c1);
  assert.ok(t1.ticket);

  await t.test('sama koodi kahdesti', async () => {
    assert.equal((await getTicket(s, n, c1)).error, 'code_used');
    assert.equal((await s.round(n)).tickets, 1);
  });

  await t.test('saman pyynnön uusinta palauttaa saman allekirjoituksen', async () => {
    const again = await s.call('/ticket', { round: n, code: c1, blinded: t1.pending.blinded });
    assert.equal(again.status, 200);
    const round = await s.round(n);
    assert.equal((await P.finishTicket(round, t1.pending, again.blindSig)).bsig, t1.ticket.bsig);
  });

  await t.test('ääni ennen äänestyksen avaamista', async () => {
    const res = await s.call('/vote', await P.buildVote(await s.round(n), t1.ticket, t1.privateKey, [0]));
    assert.equal(res.error, 'phase');
  });

  const t2 = await getTicket(s, n, c2);
  const t3 = await getTicket(s, n, c3);
  const t4 = await getTicket(s, n, c4);
  assert.equal((await s.admin('start', { round: n })).ok, true);
  const round = await s.round(n);

  await t.test('lippua ei saa enää äänestyksen alettua', async () => {
    assert.equal((await getTicket(s, n, c5)).error, 'phase');
  });

  await t.test('väärennetty sokea allekirjoitus', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const ticket = b64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    const forged = { ticket, prefix: t1.ticket.prefix, bsig: b64(crypto.getRandomValues(new Uint8Array(256)).fill(1, 0, 1)) };
    assert.equal((await s.call('/vote', await P.buildVote(round, forged, pair.privateKey, [0]))).error, 'bad_ticket');
    // Toisen lipun allekirjoitus ei kelpaa omalle avaimelle.
    const stolen = { ticket, prefix: t1.ticket.prefix, bsig: t1.ticket.bsig };
    assert.equal((await s.call('/vote', await P.buildVote(round, stolen, pair.privateKey, [0]))).error, 'bad_ticket');
    // Toisen kierroksen lippu ei kelpaa.
    const old = await s.board(1);
    const v = old.votes[0];
    assert.equal((await s.call('/vote', { round: n, ticket: v.ticket, prefix: v.prefix, bsig: v.bsig, ct: v.ct, sig: v.sig })).error, 'bad_ticket');
  });

  await t.test('vaihdettu äänen sisältö', async () => {
    const vote = await P.buildVote(round, t1.ticket, t1.privateKey, [0]);
    const other = await P.buildVote(round, t2.ticket, t2.privateKey, [1]);
    assert.equal((await s.call('/vote', { ...vote, ct: other.ct })).error, 'bad_signature');
    const ct = unb64(vote.ct);
    ct[10] ^= 1;
    assert.equal((await s.call('/vote', { ...vote, ct: b64(ct) })).error, 'bad_signature');
    assert.equal((await s.round(n)).votes, 0);
  });

  await t.test('sama lippu kahdesti', async () => {
    const vote = await P.buildVote(round, t1.ticket, t1.privateKey, [0]);
    assert.equal((await s.call('/vote', vote)).ok, true);
    assert.equal((await s.call('/vote', vote)).ok, true, 'saman äänen uusinta kuitataan');
    const second = await P.buildVote(round, t1.ticket, t1.privateKey, [1]);
    assert.equal((await s.call('/vote', second)).error, 'ticket_used');
    assert.equal((await s.round(n)).votes, 1);
  });

  await t.test('selain ei muodosta ääntä, jossa on yli K valintaa tai sama kahdesti', async () => {
    await assert.rejects(P.buildVote(round, t2.ticket, t2.privateKey, [0, 1, 2]));
    await assert.rejects(P.buildVote(round, t2.ticket, t2.privateKey, [1, 1]));
  });

  // Muokattu selain voi silti lähettää kelvottoman äänen: se lasketaan hylätyksi.
  const pt = (bytes) => {
    const out = new Uint8Array(PT_LEN);
    out.set(bytes);
    out.set(unb64(round.chash), 32);
    return out;
  };
  assert.equal((await rawVote(n, t2, pt([1, 3, 0, 1, 2]))).ok, true); // yli K valintaa
  assert.equal((await rawVote(n, t3, pt([1, 2, 1, 1]))).ok, true); // sama kahdesti
  assert.equal((await rawVote(n, t4, new Uint8Array(PT_LEN).fill(7))).ok, true); // väärä muoto

  await t.test('avaimen luovutus ennen sulkemista', async () => {
    const res = await s.call('/teller/release', { round: n, slot: 'A', priv: keys.A[n - 1].priv });
    assert.equal(res.status, 409);
    assert.equal(res.error, 'phase');
    assert.equal((await s.round(n)).aPriv, null);
  });

  assert.equal((await s.admin('close', { round: n })).ok, true);

  await t.test('ääni ja lippu sulkemisen jälkeen', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    assert.equal((await s.call('/vote', await P.buildVote(round, t2.ticket, t2.privateKey, [0]))).error, 'phase');
    assert.equal((await getTicket(s, n, c5)).error, 'phase');
    assert.equal((await s.admin('start', { round: n })).error, 'phase');
    assert.equal((await open(n)).error, 'locked');
    assert.ok(pair);
  });

  await t.test('väärä avain ei kelpaa luovutukseen', async () => {
    assert.equal((await s.call('/teller/release', { round: n, slot: 'A', priv: keys.B[n - 1].priv })).error, 'wrong_key');
  });

  await t.test('yksi ääntenlaskijan avain ei yksin riitä purkuun', async () => {
    assert.equal((await s.call('/teller/release', { round: n, slot: 'A', priv: keys.A[n - 1].priv })).ok, true);
    const half = await s.round(n);
    const { votes } = await s.board(n);
    await assert.rejects(P.tally(half, votes), /avaimia ei ole/);
    await sodium.ready;
    const chash = unb64(half.chash);
    for (const v of votes) {
      // A:n avaimella aukeaa vain ulompi kerros: tulos on B:lle salattu, ei selväteksti.
      const inner = sodium.crypto_box_seal_open(unb64(v.ct), unb64(half.aPub), unb64(half.aPriv));
      assert.equal(inner.length, PT_LEN + 48);
      assert.equal(Buffer.from(inner).includes(Buffer.from(chash)), false);
      // A:n avaimella ei saa auki sisempää kerrosta.
      assert.throws(() => sodium.crypto_box_seal_open(inner, unb64(half.bPub), unb64(half.aPriv)));
      // B:n avaimella yksin ei aukea mitään.
      assert.throws(() => sodium.crypto_box_seal_open(unb64(v.ct), unb64(half.aPub), unb64(keys.B[n - 1].priv)));
      assert.throws(() => sodium.crypto_box_seal_open(unb64(v.ct), unb64(half.bPub), unb64(keys.B[n - 1].priv)));
    }
  });

  await t.test('laskentakomento vaatii molemmat avaimet ja näyttää tuloksen kaikille', async () => {
    assert.equal((await s.admin('count', { round: n })).error, 'phase');
    assert.equal((await s.round(n)).shown, false);
    assert.equal((await s.call('/teller/release', { round: n, slot: 'B', priv: keys.B[n - 1].priv })).ok, true);
    assert.equal((await s.call('/admin/count', { round: n })).status, 401);
    assert.equal((await s.admin('count', { round: n })).ok, true);
    assert.equal((await s.round(n)).shown, true);
    assert.equal((await s.round(1)).shown, false);
  });

  await t.test('kelvottomat äänet lasketaan hylätyiksi', async () => {
    assert.equal((await s.call('/teller/release', { round: n, slot: 'B', priv: keys.B[n - 1].priv })).ok, true);
    const result = await P.tally(await s.round(n), (await s.board(n)).votes);
    assert.equal(result.total, 4);
    assert.equal(result.cast, 1);
    assert.equal(result.rejected, 3);
    assert.equal(result.blank, 0);
    assert.equal(result.results[0].label, 'Aino');
    assert.equal(result.results[0].count, 1);
  });
});

test('hallintakomennot vaativat salaisuuden', async () => {
  assert.equal((await s.call('/admin/open', { round: 5, question: 'x', options: ['a'], k: 1 }, 'väärä')).status, 401);
  assert.equal((await s.call('/admin/close', { round: 5 })).status, 401);
});

test('ääntenlaskijan avaimia ei voi vaihtaa vahvistuksen jälkeen', async () => {
  const other = await P.tellerKeys(8, WORDLIST);
  assert.equal((await s.call('/teller/register', { slot: 'A', pubs: other.map((k) => k.pub) })).error, 'teller_confirmed');
});

test('ääntenlaskijan avain on kahdeksan sanaa ja syntyy samoista sanoista uudelleen', async () => {
  const [k] = await P.tellerKeys(1, WORDLIST);
  assert.equal(k.words.length, 8);
  assert.ok(k.words.every((w) => WORDLIST.includes(w)));
  const again = await P.tellerKeyFromWords([...k.words]);
  assert.deepEqual([again.pub, again.priv], [k.pub, k.priv]);
  const typo = await P.tellerKeyFromWords([...k.words.slice(0, 7), WORDLIST.find((w) => w !== k.words[7])]);
  assert.notEqual(typo.pub, k.pub);
});

test('tietokanta: koodin tiivistettä ei voi yhdistää lipputunnisteeseen', async () => {
  const file = s.sqliteFiles().find((f) => /Election/.test(f) && !/metadata/.test(f));
  assert.ok(file, 'tietokantatiedosto löytyy');
  const db = new DatabaseSync(file, { readOnly: true });
  const tables = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' `).all()
    // Paikallisen ajoympäristön (Miniflare) ja SQLiten omat aputaulut eivät kuulu sovellukseen.
    .filter((t) => !/^(_cf_|__miniflare_|sqlite_)/.test(t.name));
  assert.deepEqual(tables.map((t) => t.name).sort(), ['codes', 'meta', 'rounds', 'used', 'votes']);
  const data = {};
  for (const t of tables) {
    // Ei rowid:tä: rivien lisäysjärjestys ei tallennu.
    assert.match(t.sql, /WITHOUT ROWID/, `${t.name} on WITHOUT ROWID`);
    assert.throws(() => db.prepare(`SELECT rowid FROM ${t.name}`).all(), `${t.name}: ei rowid-saraketta`);
    const cols = db.prepare(`PRAGMA table_info(${t.name})`).all().map((c) => c.name);
    for (const c of cols) assert.doesNotMatch(c, /time|date|created|updated|seq|order|ip|addr|agent/i, `${t.name}.${c}`);
    data[t.name] = { cols, rows: db.prepare(`SELECT * FROM ${t.name}`).all() };
  }
  assert.deepEqual(data.used.cols, ['round', 'auth', 'bhash']);
  assert.deepEqual(data.votes.cols, ['round', 'ticket', 'prefix', 'bsig', 'ct', 'sig']);
  assert.deepEqual(data.codes.cols, ['auth', 'kind', 'chk']);
  assert.ok(data.used.rows.length >= 60 && data.votes.rows.length >= 60);

  // Yksikään koodipuolen arvo ei esiinny äänipuolella eikä päinvastoin (kierrosnumeroa lukuun ottamatta).
  const values = (name, skip) => new Set(data[name].rows.flatMap((r) => Object.entries(r).filter(([k]) => !skip.includes(k)).map(([, v]) => String(v))));
  const codeSide = new Set([...values('codes', ['kind']), ...values('used', ['round'])]);
  const voteSide = values('votes', ['round']);
  for (const v of voteSide) assert.equal(codeSide.has(v), false);

  // Kummankin taulun fyysinen järjestys on avaimen mukainen, eli riippumaton saapumisjärjestyksestä.
  for (const [name, key] of [['used', 'auth'], ['votes', 'ticket']]) {
    for (const round of [1, 2]) {
      const ks = data[name].rows.filter((r) => r.round === round).map((r) => r[key]);
      assert.deepEqual(ks, [...ks].sort(), `${name} kierros ${round}`);
    }
  }

  // Selväkielisiä koodeja ei ole missään, eikä julkista tarkistetta voi johtaa tallennetusta tiivisteestä toisin päin.
  const dump = JSON.stringify(Object.values(data).map((d) => d.rows));
  for (const c of codes) assert.equal(dump.includes(c.code), false);
  // Suljettujen kierrosten RSA-yksityisavain on tuhottu.
  for (const r of data.rounds.rows.filter((r) => r.phase === 'closed')) assert.equal(r.rsa_priv, null);
  // Sokaistun viestin tiiviste ei ole lipun tai sen allekirjoituksen tiiviste.
  const bh = new Set(data.used.rows.map((r) => r.bhash));
  for (const v of data.votes.rows.slice(0, 20)) {
    for (const f of [v.ticket, v.bsig, v.prefix]) assert.equal(bh.has(b64(await sha256(unb64(f)))), false);
    assert.equal(bh.has(b64(await sha256(enc.encode(v.ticket)))), false);
  }
  db.close();
});

test('koodiskripti: luo molemmat lajit, vie vain tiivisteet ja koodit kelpaavat', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, rmSync, readdirSync } = await import('node:fs');
  const before = (await s.state()).codes;
  const out = execFileSync(process.execPath, ['scripts/codes.mjs', '--regular', '2', '--restricted', '1', '--api', s.url], {
    env: { ...process.env, VOTERY_ADMIN: (await import('./harness.mjs')).ADMIN }, encoding: 'utf8',
  });
  const now = (await s.state()).codes;
  assert.equal(now.regular, before.regular + 2);
  assert.equal(now.restricted, before.restricted + 1);
  const [, regular, restricted] = out.match(/TAVALLISET \(2\)\n([\s\S]*?)\n\nRAJOITETUT \(1\)\n([\s\S]*?)\n\n/);
  assert.equal(regular.split('\n').length, 2);
  assert.match(restricted, /^[a-zäö]+(-[a-zäö]+){3}$/);
  for (const f of readdirSync('koodit').filter((f) => f.startsWith('testi-'))) rmSync(`koodit/${f}`);
  // Uusi tavallinen koodi kelpaa lipunhakuun, rajoitettu ei rajoitetulla kierroksella.
  assert.equal((await open(5, { restricted: true })).ok, true);
  assert.ok((await getTicket(s, 5, regular.split('\n')[0])).ticket);
  assert.equal((await getTicket(s, 5, restricted)).error, 'code_restricted');
  assert.equal((await s.admin('close', { round: 5 })).ok, true);
});

test('hallintasalasanan vaihto sivulta', async () => {
  const fresh = 'uusi-salaisuus-abcdefgh';
  assert.equal((await s.admin('secret', { secret: 'lyhyt' })).error, 'weak_secret');
  assert.equal((await s.admin('secret', { secret: 'ääkkösiä-ei-sallita-tässä' })).error, 'weak_secret');
  assert.equal((await s.call('/admin/secret', { secret: fresh }, 'arvaus-arvaus-arvaus')).status, 401);
  assert.equal((await s.admin('secret', { secret: fresh })).ok, true);
  assert.equal((await s.call('/admin/ping', {}, fresh)).ok, true);
  // Toinen vaihto: edellinen sivulta asetettu salaisuus ei enää kelpaa.
  assert.equal((await s.call('/admin/secret', { secret: 'toinen-salaisuus-abcdefgh' }, fresh)).ok, true);
  assert.equal((await s.call('/admin/ping', {}, fresh)).status, 401);
  assert.equal((await s.call('/admin/ping', {}, 'toinen-salaisuus-abcdefgh')).ok, true);
});

test('uusi kokous sivulta: tyhjentää kaiken ja säilyttää hallintasalasanan', async () => {
  const secret = 'toinen-salaisuus-abcdefgh';
  const old = await s.state();
  assert.equal((await s.call('/admin/new-election', { name: 'kevät-2027', rounds: 3 })).status, 401);
  assert.equal((await s.admin('new-election', { name: old.election })).error, 'same_name');
  assert.equal((await s.admin('new-election', { name: 'Iso Nimi!' })).error, 'bad_name');
  // Kesken olevaa kierrosta ei voi pyyhkiä pois.
  assert.equal((await open(6)).ok, true);
  assert.equal((await s.admin('new-election', { name: 'kevät-2027', rounds: 3 })).error, 'round_active');
  assert.equal((await s.admin('close', { round: 6 })).ok, true);
  assert.equal((await s.admin('new-election', { name: 'kevät-2027', rounds: 3 })).ok, true);
  const st = await s.state();
  assert.equal(st.election, 'kevät-2027');
  assert.notEqual(st.salt, old.salt);
  assert.deepEqual(st.codes, { regular: 0, restricted: 0 });
  assert.equal(st.rounds.length, 3);
  assert.ok(st.rounds.every((r) => r.phase === 'new' && !r.aPub && !r.bPub && !r.content && r.tickets === 0 && r.votes === 0));
  assert.equal(st.tellers.A.confirmed, false);
  assert.equal((await s.board(1)).used.length, 0);
  // Vanha koodi ei kelpaa, hallintasalasana kelpaa edelleen.
  assert.equal((await s.call('/admin/ping', {}, secret)).ok, true);
  const db = new DatabaseSync(s.sqliteFiles().find((f) => /Election/.test(f) && !/metadata/.test(f)), { readOnly: true });
  for (const t of ['votes', 'used', 'codes']) assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c, 0);
  db.close();
});

test('huoneet: oma kanta ja salasana, ei pääsyä ilman perustamista', async () => {
  const main = await s.state();
  // Arvattu osoite ei luo tilaa.
  assert.equal((await s.call('/s/kosti/state')).error, 'no_space');
  assert.equal((await s.call('/s/Iso!/state')).error, 'no_space');
  // Tilan perustaa vain varsinaisen kokouksen hallinta.
  assert.equal((await s.call('/admin/space', { name: 'kosti' })).status, 401);
  assert.equal((await s.admin('space', { name: 'Ei Käy' })).error, 'bad_name');
  const made = await s.admin('space', { name: 'kosti' });
  assert.equal(made.ok, true);
  assert.match(made.secret, /^[a-z0-9-]{16,}$/);
  assert.equal((await s.admin('space', { name: 'kosti' })).error, 'space_exists');
  assert.deepEqual((await s.state()).spaces, ['kosti']);
  // Tila on erillinen kokous: oma suola, tyhjät koodit, oma salasana.
  const sub = await s.call('/s/kosti/state');
  assert.equal(sub.election, 'kosti');
  assert.notEqual(sub.salt, main.salt);
  assert.deepEqual(sub.spaces, []);
  assert.equal((await s.call('/s/kosti/admin/ping', {}, made.secret)).ok, true);
  assert.equal((await s.call('/admin/ping', {}, made.secret)).status, 401, 'tilan salasana ei kelpaa varsinaisessa kokouksessa');
  // Tilassa tehty ei näy varsinaisessa kokouksessa.
  assert.equal((await s.call('/s/kosti/admin/new-election', { name: 'koe-kaksi', rounds: 3 }, made.secret)).ok, true);
  assert.equal((await s.call('/s/kosti/state')).rounds.length, 3);
  const still = await s.state();
  assert.equal(still.election, main.election);
  assert.equal(still.rounds.length, main.rounds.length);
  // Tilasta ei voi perustaa tiloja, eikä sisäisiä reittejä tai otsakkeita voi käyttää ulkoa.
  assert.equal((await s.call('/s/kosti/admin/space', { name: 'toinen' }, made.secret)).error, 'main_only');
  assert.equal((await s.call('/internal/delete', {})).status, 404);
  assert.equal((await s.call('/s/kosti/internal/delete', {})).status, 404);
  const spoof = await fetch(`${s.url}/internal/create`, { method: 'POST', headers: { 'X-Votery-Internal': '1', 'X-Votery-Space': 'x1' }, body: '{"name":"x1","hash":"x"}' });
  assert.equal(spoof.status, 404);
  const spoof2 = await fetch(`${s.url}/state`, { headers: { 'X-Votery-Internal': '1', 'X-Votery-Space': 'kosti' } });
  assert.equal((await spoof2.json()).election, main.election, 'ulkoa annettu tilaotsake ei vaikuta');
  // Uusi kokous varsinaisessa tilassa ei hävitä tilaluetteloa.
  assert.equal((await s.admin('new-election', { name: 'tilojen-jalkeen', rounds: 2 })).ok, true);
  assert.deepEqual((await s.state()).spaces, ['kosti']);
  // Päähuone voi antaa huoneelle uuden salasanan; vanha lakkaa kelpaamasta.
  const reset = await s.admin('space-secret', { name: 'kosti' });
  assert.equal(reset.ok, true);
  assert.notEqual(reset.secret, made.secret);
  assert.equal((await s.call('/s/kosti/admin/ping', {}, reset.secret)).ok, true);
  assert.equal((await s.call('/s/kosti/admin/ping', {}, made.secret)).status, 401);
  assert.equal((await s.admin('space-secret', { name: 'eiole' })).error, 'no_space');
  assert.equal((await s.call('/s/kosti/admin/space-secret', { name: 'kosti' }, reset.secret)).error, 'main_only');
  // Poisto hävittää tilan tiedot, ja saman nimen voi perustaa uudelleen tyhjänä.
  assert.equal((await s.admin('space-delete', { name: 'kosti' })).ok, true);
  assert.equal((await s.call('/s/kosti/state')).error, 'no_space');
  assert.deepEqual((await s.state()).spaces, []);
  const again = await s.admin('space', { name: 'kosti' });
  assert.equal(again.ok, true);
  assert.equal((await s.call('/s/kosti/state')).rounds[0].phase, 'new');
  assert.equal((await s.call('/s/kosti/admin/ping', {}, made.secret)).status, 401);
});
