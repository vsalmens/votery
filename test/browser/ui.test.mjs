// Selaintesti: koko kokouksen kulku oikealla sivulla (Playwright, Chromium).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, addCodes, getTicket, ADMIN, P } from '../harness.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let s, web, base, browser, codes;
const pages = {};

before(async () => {
  s = await startServer({ rounds: 3 });
  const out = join(mkdtempSync(join(tmpdir(), 'votery-web-')), 'index.html');
  let html;
  web = createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)).listen(0, '127.0.0.1');
  await new Promise((r) => web.once('listening', r));
  base = `http://127.0.0.1:${web.address().port}/`;
  // Testissä "repon index.html" tarjoillaan samalta paikalliselta palvelimelta.
  execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs'), '--api', s.url, '--source', `${base}repo/index.html`, '--out', out]);
  html = readFileSync(out);
  browser = await chromium.launch();
  codes = await addCodes(s, 3, 1);
});

after(async () => {
  await browser?.close();
  web?.close();
  await s?.stop();
});

async function open(name, hash, mobile = true) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw new Error(`${name}: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) throw new Error(`${name}: ${m.text()}`); });
  await page.goto(base + hash);
  pages[name] = page;
  return page;
}

// Kaikki, mitä selain säilyttää tälle sivustolle.
const storage = (page) => page.evaluate(async () => {
  const keys = await new Promise((resolve, reject) => {
    const open = indexedDB.open('votery', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction('keys').objectStore('keys').getAllKeys();
      all.onsuccess = () => { open.result.close(); resolve(all.result); };
    };
  });
  const dbs = (await indexedDB.databases()).map((d) => d.name);
  return { keys, dbs, local: { ...localStorage }, session: { ...sessionStorage }, cookies: document.cookie };
});

test('kokouksen kulku selaimessa', { timeout: 180000 }, async (t) => {
  const chair = await open('chair', '#/kokous', false);

  await t.test('ääntenlaskijat luovat avaimet ja puheenjohtaja vahvistaa ne', async () => {
    for (const slot of ['A', 'B']) {
      const p = await open(`teller${slot}`, '#/laskija');
      // Toinen laskija näkee, että A on jo valittu, eikä voi valita sitä.
      if (slot === 'B') {
        await p.waitForSelector('#slot-A-taken');
        assert.equal(await p.locator('#slot-A').count(), 0);
      }
      await p.click(`#slot-${slot}`);
      await p.waitForSelector('#teller-ready');
    }
    await chair.click('#chair-open');
    await chair.fill('#chair-secret', ADMIN);
    await chair.click('#chair-login');
    for (const slot of ['A', 'B']) {
      await chair.waitForSelector(`#confirm-${slot}`);
      const shown = (await pages[`teller${slot}`].textContent('#teller-fp')).trim();
      assert.match(shown, /^\S+ \S+ \S+$/);
      assert.ok((await chair.textContent('#chair')).includes(shown), 'puheenjohtaja näkee saman tunnisteen');
      await chair.click(`#confirm-${slot}`);
      await chair.waitForSelector(`#teller-${slot}.open`);
    }
  });

  await t.test('ääntenlaskijan avaimet säilyvät: toinen välilehti ja äänestysnäkymässä käynti', async () => {
    const p = pages.tellerA;
    const before = (await storage(p)).local['votery:testi:teller-A'];
    assert.ok(before);
    // Sama selain, uusi välilehti: näkyy laskijan A näkymä, ei roolin valintaa.
    const tab = await p.context().newPage();
    await tab.goto(`${base}#/laskija`);
    await tab.waitForSelector('#teller-ready');
    assert.equal(await tab.locator('#slot-A').count(), 0);
    assert.equal(await tab.locator('#slot-B').count(), 0, 'B on jo valittu toisella laitteella');
    await tab.close();
    // Käynti äänestysnäkymässä ja takaisin ei hävitä avaimia.
    await p.click('footer a[href="#/"]');
    await p.waitForSelector('#code');
    await p.click('footer a[href="#/laskija"]');
    await p.waitForSelector('#teller-ready');
    assert.equal((await storage(p)).local['votery:testi:teller-A'], before);
    // Selain ilman avaimia, kun molemmat on jo valittu: selvä ilmoitus.
    const other = await open('stranger', '#/laskija');
    await other.waitForSelector('#teller-nokeys');
    await other.context().close();
    delete pages.stranger;
  });

  await t.test('puheenjohtaja avaa kierroksen ja sisältö lukittuu', async () => {
    await chair.fill('#q', 'Kuka valitaan puheenjohtajaksi?');
    await chair.fill('#opts', 'Aino\nVäinö\nKerttu');
    await chair.fill('#k', '1');
    await chair.click('#open');
    await chair.click('#open-yes');
    await chair.waitForSelector('[data-phase="tickets"].on');
    assert.equal(await chair.locator('#q').count(), 0, 'avaamislomaketta ei enää ole');
    assert.equal((await s.round(1)).phase, 'tickets');
  });

  await t.test('äänestäjät syöttävät koodin ja hakevat lipun', async () => {
    for (let i = 0; i < 3; i++) {
      const p = await open(`voter${i}`, '');
      const words = codes[i].code.split('-');
      // Koodin voi kirjoittaa isoilla kirjaimilla ja välilyönneillä; viimeinen sana täydennetään ehdotuksesta.
      await p.fill('#code', `${words[0].toUpperCase()} ${words[1]} ${words[2]} ${words[3].slice(0, -1)}`);
      // Ehdotuksia näytetään enintään kahdeksan: jos sana ei ole joukossa, se kirjoitetaan loppuun.
      const chip = p.locator('.sugg .chip', { hasText: new RegExp(`^${words[3]}$`) });
      if (await chip.count()) await chip.click();
      else await p.fill('#code', `${words[0]} ${words[1]} ${words[2]} ${words[3]}`);
      assert.equal(await p.inputValue('#code'), `${words[0]} ${words[1]} ${words[2]} ${words[3]}`);
      await p.click('#save-code');
      await p.waitForSelector('#get-ticket');
      assert.equal(await p.locator('#content-check').count(), 0, 'sisällön tarkiste ei ole äänestäjän näytöllä');
      assert.equal(await chair.locator('#content-check').count(), 0);
      await p.click('#get-ticket');
      await p.waitForSelector('#ticket-ok');
      const st = await storage(p);
      assert.deepEqual(st.keys, ['testi:1'], 'lipun avain on laitteella ennen ääntä');
    }
    await chair.waitForFunction(() => document.querySelector('#count-tickets')?.textContent === '3');
  });

  await t.test('jo käytetty koodi: selvä ilmoitus ja ohje hälyttää puheenjohtaja', async () => {
    const p = await open('thief', '');
    await p.fill('#code', codes[0].code);
    await p.click('#save-code');
    await p.click('#get-ticket');
    await p.waitForSelector('#code-used');
    const text = await p.textContent('#code-used');
    assert.match(text, /jo käytetty/);
    assert.match(text, /Ilmoita tästä heti puheenjohtajalle/);
    assert.equal((await s.round(1)).tickets, 3);
  });

  await t.test('varoitus näkyy, kun lippuja on haettu yli kirjatun määrän', async () => {
    assert.equal(await chair.locator('#over-warning').count(), 0);
    await chair.waitForSelector('#present-missing');
    await chair.fill('#present', '2');
    await chair.click('#present-save');
    await chair.waitForSelector('#over-warning');
    assert.match(await chair.textContent('#over-warning'), /lippuja on haettu 3.*vain 2/);
    await chair.fill('#present', '3');
    await chair.click('#present-save');
    await chair.waitForSelector('#over-warning', { state: 'detached' });
    assert.equal(await chair.textContent('#count-present'), '3');
  });

  await t.test('ääntenlaskija ei voi luovuttaa avainta ennen sulkemista', async () => {
    await pages.tellerA.waitForSelector('#release-1');
    assert.equal(await pages.tellerA.isDisabled('#release-1'), true);
  });

  await t.test('äänestys: valinta, vahvistus, lähetys ja avaimen tuhoaminen', async () => {
    if (process.env.SHOTS) await chair.screenshot({ path: join(process.env.SHOTS, 'mid-chair-tickets.png'), fullPage: true });
    if (process.env.SHOTS) await pages.voter1.screenshot({ path: join(process.env.SHOTS, 'mid-voter-ticket.png'), fullPage: true });
    await chair.click('#start');
    await chair.click('#start-yes');
    await chair.waitForSelector('[data-phase="voting"].on');
    const picks = [0, 0, null]; // kaksi ääntä Ainolle, yksi tyhjä
    for (let i = 0; i < 3; i++) {
      const p = pages[`voter${i}`];
      await p.waitForSelector('.option');
      if (picks[i] === null) await p.click('#blank');
      else {
        await p.click('[data-option="1"]');
        await p.click(`[data-option="${picks[i]}"]`); // yhden valinnan kierroksella uusi valinta korvaa edellisen
        assert.equal(await p.locator('.option.on').count(), 1);
      }
      if (i === 0 && process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, 'mid-ballot.png'), fullPage: true });
      await p.click('#to-confirm');
      if (i === 0 && process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, 'mid-confirm.png'), fullPage: true });
      assert.equal((await p.textContent('#chosen')).trim(), picks[i] === null ? 'Tyhjä' : 'Aino');
      await p.click('#send-vote');
      await p.waitForSelector('#vote-sending, #vote-done');
    }
    for (let i = 0; i < 3; i++) {
      const p = pages[`voter${i}`];
      await p.waitForSelector('#vote-done', { timeout: 40000 });
      const st = await storage(p);
      // Lipun yksityinen avain on poissa selaimen tallennuksesta äänen jälkeen.
      assert.deepEqual(st.keys, [], 'IndexedDB:ssä ei ole avainta');
      assert.deepEqual(st.dbs, ['votery']);
      assert.deepEqual(Object.keys(st.local).sort(), ['votery:testi:code', 'votery:testi:r1']);
      const rec = JSON.parse(st.local['votery:testi:r1']);
      assert.deepEqual(Object.keys(rec).sort(), ['done', 'ticketId'], 'jäljellä vain lipputunniste');
      assert.deepEqual(st.session, {});
      assert.equal(st.cookies, '');
    }
    await chair.waitForFunction(() => document.querySelector('#count-votes')?.textContent === '3');
  });

  await t.test('sivulla ei ole toimintoa lipun omistuksen todistamiseen', async () => {
    const p = pages.voter0;
    const labels = (await p.locator('button, a').allTextContents()).join(' | ');
    assert.doesNotMatch(labels, /todista|allekirjoita|vie avain|kuitti/i);
  });

  await t.test('sulkeminen, avainten luovutus ja laskenta', async () => {
    if (process.env.SHOTS) await chair.screenshot({ path: join(process.env.SHOTS, 'mid-chair-voting.png'), fullPage: true });
    if (process.env.SHOTS) await pages.voter0.screenshot({ path: join(process.env.SHOTS, 'mid-voted.png'), fullPage: true });
    await chair.click('#close');
    await chair.click('#close-yes');
    await chair.waitForSelector('[data-phase="closed"].on');
    assert.equal(await chair.isDisabled('#count'), true, 'laskenta ei ole mahdollinen ennen avaimia');
    // A luovuttaa omalta laitteeltaan.
    const a = pages.tellerA;
    await a.waitForSelector('#release-1:not([disabled])');
    await a.click('#release-1');
    await a.click('#release-1-yes');
    await a.waitForSelector('#released-1');
    await chair.waitForSelector('#lock-A.open');
    // B lukee kahdeksan avainsanaa ääneen ja puheenjohtaja kirjoittaa ne.
    const b = pages.tellerB;
    await b.click('#show-1');
    const spoken = (await b.textContent('#keywords-1')).trim();
    assert.equal(spoken.split(' ').length, 8);
    const wrong = spoken.split(' ').reverse().join(' ');
    await chair.fill('#key-B', wrong);
    await chair.click('#key-B-send');
    await chair.waitForSelector('#msg-key-B');
    assert.match(await chair.textContent('#msg-key-B'), /eivät vastaa/);
    await chair.fill('#key-B', spoken);
    await chair.click('#key-B-send');
    await chair.waitForSelector('#lock-B.open');
    await b.waitForSelector('#released-1');
    assert.equal(await chair.locator('#result').count(), 0, 'tulos näytetään vasta puheenjohtajan komennosta');
    // Tulos ei näy äänestäjälle ennen puheenjohtajan laskentakomentoa, vaikka lukot on avattu.
    await pages.voter1.waitForFunction(() => /Tulos näkyy kaikille yhtä aikaa/.test(document.body.innerText), null, { timeout: 30000 });
    assert.equal(await pages.voter1.locator('#result').count(), 0);
    assert.equal((await s.round(1)).shown, false);
    await chair.click('#count');
    await chair.waitForSelector('#result');
    assert.equal(await chair.textContent('#res-cast'), '2');
    assert.equal(await chair.textContent('#res-blank'), '1');
    assert.equal(await chair.textContent('#res-rejected'), '0');
    const first = await chair.locator('#result tr').first().textContent();
    assert.match(first, /Aino.*2/);
  });

  await t.test('äänestäjä löytää oman rivinsä ja näkee koodinsa käytetyksi', async () => {
    const p = pages.voter0;
    await p.waitForSelector('#own-row', { timeout: 30000 });
    assert.match(await p.textContent('#own-row'), /Oma äänesi.*Aino/s);
    assert.equal((await p.textContent('#own-ticket')).trim().split(' ').length, 3, 'lipputunniste näkyy isolla');
    assert.equal(await p.locator('#my-votes').count(), 0, 'viimeisin kierros ei toistu listassa');
    // Sivu, jolla ei ole lippua, näkee saman tuloksen ilman omaa ääntä.
    await pages.thief.waitForSelector('#result', { timeout: 30000 });
    assert.equal(await pages.thief.locator('#own-row, #own-missing').count(), 0);
    assert.equal(await p.locator('.rows').count(), 0, 'äänestäjän näkymässä ei listata muiden lippuja ja ääniä');
    assert.equal(await p.locator('#count-tickets').count(), 0);
    // Kaikki äänet ovat Kokous-näkymässä tuloksen alla.
    assert.equal(await chair.locator('.rows tr').count(), 3);
    // Rajoitettuja koodeja on jaettu, joten ne eritellään.
    assert.match(await chair.locator('.counts').first().textContent(), /rajoitettuja koodeja jaettu/);
    await p.waitForSelector('#code-status');
    assert.match(await p.textContent('#code-status'), /Koodisi on merkitty käytetyksi/);
    await p.click('#show-check');
    assert.match(await p.textContent('#my-check'), /Koodisi tarkiste: \S+ \S+ \S+/);
  });

  await t.test('tarkastus: käytettyjen koodien tarkisteet, haku ja lukumäärät', async () => {
    const voterCheck = (await pages.voter0.textContent('#my-check .words')).trim();
    const p = await open('auditor', '#/tarkastus');
    await p.waitForSelector('ul.checks li');
    const listed = (await p.locator('ul.checks[data-round="1"] li .words').allTextContents()).map((x) => x.trim());
    assert.equal(listed.length, 3);
    assert.ok(listed.includes(voterCheck));
    await p.fill('#audit', voterCheck);
    await p.click('#audit-search');
    assert.match(await p.textContent('#audit-result'), /Kierros 1: käytetty/);
    // Käyttämättömän (rajoitetun) koodin tarkiste ei ole listalla.
    assert.equal((await s.board(1)).used.some((u) => u.chk === codes[3].chk), false);
    // Lukumäärät: läsnä, lippuja, käytettyjä koodeja, ääniä.
    const r1 = await s.round(1);
    const cells = await p.locator('#audit-counts tr[data-round="1"] td').allTextContents();
    assert.deepEqual(cells.slice(1, 5), [String(r1.present), String(r1.tickets), '3', String(r1.votes)]);
    // Vanha osoite toimii edelleen.
    await p.goto(`${base}#/tarkastaja`);
    await p.waitForSelector('#audit-counts');
  });

  await t.test('tarkastus: sivun vertailu repon lähdekoodiin, vihreä ja punainen', async () => {
    const p = pages.auditor;
    await p.waitForSelector('#source-status[data-state="ok"]');
    assert.equal(await p.locator('#source-help').count(), 0, 'ohje on piilossa oletuksena');
    await p.click('#source-status');
    const help = await p.textContent('#source-help');
    assert.match(help, /shasum -a 256/);
    assert.match(help, /Get-FileHash/);
    assert.match(help, /npm ci && npm run verify/);
    const [mine, repo] = (await p.textContent('#source-hashes')).match(/[0-9a-f]{64}/g);
    assert.equal(mine, repo);
    const { createHash } = await import('node:crypto');
    assert.equal(mine, createHash('sha256').update(await (await fetch(base)).bytes()).digest('hex'));
    // Repossa on eri tiedosto: painike muuttuu punaiseksi.
    await p.route('**/repo/index.html', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>muu</title>' }));
    await p.click('#source-again');
    await p.waitForSelector('#source-status[data-state="differs"]');
    assert.match(await p.textContent('#source-status'), /EROAA/);
    // Repoon ei saada yhteyttä: ei vihreä eikä punainen.
    await p.unroute('**/repo/index.html');
    await p.route('**/repo/index.html', (route) => route.abort());
    await p.click('#source-again');
    await p.waitForSelector('#source-status[data-state="unknown"]');
    await p.unroute('**/repo/index.html');
    await p.click('#source-again');
    await p.waitForSelector('#source-status[data-state="ok"]');
    await p.click('#source-status'); // ohje piiloon: heksaa ei jää näkyviin
  });

  if (process.env.SHOTS) {
    for (const [name, page] of Object.entries(pages)) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true });
  }

  await t.test('koodien luonti selaimessa: määrät annetaan kokouksessa, lajit erikseen', async () => {
    const before = (await s.state()).codes;
    const p = await open('codes', '#/koodit', false);
    await p.fill('#codes-secret', ADMIN);
    await p.click('#codes-login');
    await p.fill('#n-regular', '4');
    await p.fill('#n-restricted', '2');
    await p.click('#make-codes');
    await p.waitForSelector('#codes-out');
    assert.equal(await p.locator('.codesheet[data-kind="0"] .slip').count(), 4);
    assert.equal(await p.locator('.codesheet[data-kind="1"] .slip').count(), 2);
    const now = (await s.state()).codes;
    assert.deepEqual(now, { regular: before.regular + 4, restricted: before.restricted + 2 });
    // Määrää voi kasvattaa myöhemmin; aiemmat koodit pysyvät.
    await p.fill('#n-regular', '1');
    await p.click('#make-codes');
    await p.waitForFunction(() => document.querySelectorAll('.codesheet[data-kind="0"] .slip').length === 5);
    assert.equal((await s.state()).codes.regular, before.regular + 5);
    // Luotu koodi kelpaa lipunhakuun seuraavalla kierroksella.
    const code = (await p.locator('.codesheet[data-kind="0"] .slip .code').first().textContent()).trim();
    assert.match(code, /^[a-zäö]+(-[a-zäö]+){3}$/);
    assert.equal((await s.admin('open', { round: 2, question: 'Toinen', options: ['Kyllä', 'Ei'], k: 1, restricted: false })).ok, true);
    // Uuden kierroksen aikana aiemman kierroksen oma ääni ja tunniste pysyvät näkyvissä.
    await pages.voter0.waitForSelector('#my-votes tr[data-round="1"]', { timeout: 30000 });
    assert.match(await pages.voter0.textContent('#my-votes tr[data-round="1"]'), /Kierros 1.*Aino/s);
    assert.ok((await getTicket(s, 2, code)).ticket);
    assert.equal((await s.admin('close', { round: 2 })).ok, true);
    const st = await storage(p);
    assert.equal(JSON.stringify(st.local).includes(code), false, 'koodeja ei tallenneta selaimeen');
    // Kopiointi antaa palautteen painikkeen vieressä, onnistui se tai ei.
    await p.click('#copy-codes');
    await p.waitForSelector('#msg-copy');
    assert.match(await p.textContent('#msg-copy'), /Kopioitu \d+ koodia|Valitse ja kopioi/);
    // Kierroksen 1 lipunhaku päättyi ennen näitä koodeja: sen luku ei muutu.
    assert.deepEqual((await s.round(1)).codes, before);
    // Kierros 2 suljettiin lisäyksen jälkeen: sen luvussa uudet koodit ovat mukana.
    assert.equal((await s.round(2)).codes.regular, before.regular + 5);
    await chair.waitForFunction((n) => document.querySelector('#count-codes')?.textContent === n, String(before.regular + 5));
  });

  await t.test('yhteislaite: yksi käynti lipunhaun aikana, äänet lähtevät vasta äänestyksen avauduttua', async () => {
    const n = 3;
    const fresh = await addCodes(s, 2, 0);
    assert.equal((await s.admin('open', { round: n, question: 'Kolmas', options: ['Kyllä', 'Ei'], k: 1, restricted: false })).ok, true);
    const p = await open('kiosk', '#/yhteislaite');
    await p.click('#kiosk-on');
    const tickets = [];
    for (const [i, c] of fresh.entries()) {
      await p.fill('#kcode', c.code);
      await p.click('#kiosk-go');
      await p.click(`[data-option="${i}"]`);
      if (i === 0 && process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, 'mid-ballot.png'), fullPage: true });
      await p.click('#to-confirm');
      if (i === 0 && process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, 'mid-confirm.png'), fullPage: true });
      await p.click('#send-vote');
      await p.waitForSelector('#kiosk-done');
      tickets.push((await p.textContent('#kiosk-ticket')).trim());
      // Laitteelle ei jää koodia, lipun avainta eikä keskeneräistä tilaa.
      const st = await storage(p);
      assert.deepEqual(st.keys, []);
      assert.equal(JSON.stringify(st.local).includes(c.code), false);
      assert.equal(st.local['votery:testi:kiosk-current'], undefined);
      assert.equal(JSON.parse(st.local['votery:testi:kiosk'])[n].items.length, i + 1);
      await p.click('#kiosk-next');
      await p.waitForSelector('#kcode');
    }
    // Sama koodi uudelleen: selvä ilmoitus.
    await p.fill('#kcode', fresh[0].code);
    await p.click('#kiosk-go');
    await p.waitForSelector('#msg-kiosk');
    assert.match(await p.textContent('#msg-kiosk'), /jo käytetty/);
    // Palvelimella on liput mutta ei yhtään ääntä ennen äänestyksen avaamista.
    let round = await s.round(n);
    assert.equal(round.tickets, 2);
    assert.equal(round.votes, 0);
    assert.equal((await s.admin('start', { round: n })).ok, true);
    await p.waitForFunction(() => document.querySelector('#kiosk-status [data-round="3"] .sent')?.textContent === '2', null, { timeout: 40000 });
    assert.equal((await s.round(n)).votes, 2);
    assert.equal(JSON.parse((await storage(p)).local['votery:testi:kiosk'])[n].items.length, 0);
    // Laskenta: äänet ovat mukana, ja ruudulla näytetyt tunnisteet löytyvät taululta.
    assert.equal((await s.admin('close', { round: n })).ok, true);
    for (const slot of ['A', 'B']) {
      const priv = await pages[`teller${slot}`].evaluate((x) => JSON.parse(localStorage.getItem(`votery:testi:teller-${x.slot}`))[x.n - 1].priv, { slot, n });
      assert.equal((await s.call('/teller/release', { round: n, slot, priv })).ok, true);
    }
    const result = await P.tally(await s.round(n), (await s.board(n)).votes);
    assert.deepEqual(result.results.map((x) => x.count), [1, 1]);
    assert.equal(result.rejected, 0);
    const { wordsOfNum } = await import('../../src/shared/util.js');
    const { WORDLIST } = await import('../harness.mjs');
    assert.deepEqual(result.rows.map((x) => wordsOfNum(x.num, WORDLIST).join(' ')).sort(), [...tickets].sort());
  });

  await t.test('käyttöliittymässä ei näy heksaa eikä base64-tunnisteita', async () => {
    for (const name of ['chair', 'voter0', 'tellerA', 'auditor']) {
      const text = await pages[name].evaluate(() => document.getElementById('app').innerText);
      assert.doesNotMatch(text, /[0-9a-f]{16,}|[A-Za-z0-9_-]{30,}/, name);
    }
  });
  await t.test('kokouksen hallinta sivulta: aineiston lataus, salaisuuden vaihto ja uusi kokous', async () => {
    await chair.click('#manage-open');
    // Tulokset tekstinä: ihmisluettava yhteenveto ilman tunnisteita.
    const text = await chair.evaluate(() => new Promise((res) => {
      const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (t) => { navigator.clipboard.writeText = orig; res(t); };
      document.getElementById('copy-results').click();
    }));
    assert.match(text, /äänestystulokset/);
    assert.match(text, /Kierros 1: Kuka valitaan puheenjohtajaksi\?/);
    assert.match(text, /Aino: 2/);
    assert.match(text, /Annettuja ääniä 2, tyhjiä 1, hylättyjä 0\./);
    assert.doesNotMatch(text, /lipputunniste|tarkiste/i);
    await chair.waitForSelector('#msg-export.ok');
    const [download] = await Promise.all([chair.waitForEvent('download'), chair.click('#export')]);
    assert.equal(download.suggestedFilename(), 'votery-testi.json');
    const data = JSON.parse(readFileSync(await download.path(), 'utf8'));
    assert.equal(data.state.election, 'testi');
    assert.ok(data.boards[1].votes.length >= 3);

    await chair.click('#secret-random');
    const fresh = await chair.inputValue('#new-secret');
    assert.match(fresh, /^[a-z]+(-[a-z]+){5}$/);
    await chair.click('#secret-set');
    await chair.click('#secret-set-yes');
    await chair.waitForSelector('#msg-secret.ok');
    assert.equal((await s.call('/admin/ping', {}, fresh)).ok, true);

    await chair.fill('#new-name', 'testi');
    await chair.click('#new-election');
    await chair.click('#new-election-yes');
    await chair.waitForSelector('#msg-newel.error');
    assert.match(await chair.textContent('#msg-newel'), /erota nykyisestä/);
    await chair.fill('#new-name', 'Uusi-Kokous');
    await chair.fill('#new-rounds', '2');
    await chair.click('#new-election');
    await chair.click('#new-election-yes');
    await chair.waitForSelector('#msg-newel.ok');
    const st = await s.state();
    // Uudessa kokouksessa ei ole rajoitettuja koodeja: niitä ei mainita missään.
    assert.doesNotMatch(await chair.evaluate(() => document.getElementById('app').innerText), /rajoitet/i);
    assert.equal(st.election, 'uusi-kokous');
    assert.equal(st.rounds.length, 2);
    assert.deepEqual(st.codes, { regular: 0, restricted: 0 });
    // Puheenjohtaja pysyy kirjautuneena uudella salaisuudella, ja äänestäjän sivu palaa alkuun.
    assert.equal((await s.call('/admin/ping', {}, fresh)).ok, true);
    await pages.voter0.waitForSelector('#code');
  });

  await t.test('huone: luonti Hallinnasta, oma osoite, oma salasana ja omat tallenteet', async () => {
    await chair.fill('#space-name', 'kosti');
    await chair.click('#space-create');
    await chair.waitForSelector('#space-made');
    const secret = (await chair.textContent('#space-secret')).trim();
    assert.match(await chair.textContent('#space-link'), /\?kosti$/);
    await chair.waitForSelector('#spaces tr[data-space="kosti"]');
    // Tilan sivu: merkintä yläpalkissa, oma kokous, kirjautuminen tilan salasanalla.
    const p = await open('space', '?kosti#/kokous', false);
    await p.waitForSelector('#space-tag');
    assert.match(await p.textContent('header'), /Huone kosti/);
    assert.match(await p.textContent('header'), /kosti/);
    await p.click('#chair-open');
    await p.fill('#chair-secret', secret);
    await p.click('#chair-login');
    await p.waitForSelector('#q');
    assert.equal(await p.locator('#space-name').count(), 0, 'tilasta ei perusteta tiloja');
    // Tilan laskijat ovat omansa: varsinaisen kokouksen laskijoista ei näy mitään.
    assert.match(await p.textContent('#chair'), /Ääntenlaskija A ei ole vielä valinnut rooliaan/);
    assert.equal((await s.call('/s/kosti/state')).election, 'kosti');
    assert.equal((await s.call('/s/kosti/admin/ping', {}, secret)).ok, true);
    // Selaimen tallenteet ovat tilakohtaisia.
    assert.equal(await p.evaluate(() => sessionStorage.getItem('votery-admin:kosti') !== null && sessionStorage.getItem('votery-admin') === null), true);
    // Alapalkin linkit pysyvät tilassa.
    await p.click('footer a[href="#/tarkastus"]');
    assert.match(p.url(), /\?kosti#\/tarkastus$/);
    // Tuntematon tila kertoo sen selvästi.
    const none = await open('nospace', '?eiole', true);
    await none.waitForSelector('#no-space');
    // Poisto Hallinnasta.
    await chair.click('#space-del-kosti');
    await chair.click('#space-del-kosti-yes');
    await chair.waitForSelector('#msg-space.ok');
    assert.equal((await s.call('/s/kosti/state')).error, 'no_space');
  });
});
