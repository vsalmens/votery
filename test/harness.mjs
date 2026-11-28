// Testien apuri: käynnistää Workerin paikallisesti (Miniflare) ja tarjoaa API-kutsut.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeAuth, codeCheck, randomCode } from '../src/shared/util.js';
import * as P from '../src/client/protocol.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ADMIN = 'testisalaisuus-0123456789';
export const WORDLIST = readFileSync(new URL('../wordlist/fi-7776.txt', import.meta.url), 'utf8').trim().split('\n');

const freePort = () => new Promise((resolve) => {
  const srv = createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// Ajaa Workerin samalla wrangler.jsonc-asetuksella kuin tuotanto (wrangler dev, paikallinen workerd).
export async function startServer({ rounds = 4, port } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'votery-'));
  port ||= await freePort();
  const proc = spawn(process.execPath, [
    join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(await freePort()), '--persist-to', dir, '--show-interactive-dev-session=false',
    '--var', 'ELECTION:testi', '--var', `ROUNDS:${rounds}`, '--var', `ADMIN_SECRET:${ADMIN}`,
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/state`)).ok) break; } catch {}
    if (i > 300 || proc.exitCode !== null) { proc.kill(); throw new Error(`wrangler dev ei käynnistynyt:\n${log}`); }
    await new Promise((r) => setTimeout(r, 100));
  }
  const call = async (path, body, secret) => {
    const res = await fetch(`${url}${path}`, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const s = {
    url, dir, call,
    admin: (path, body) => call(`/admin/${path}`, body, ADMIN),
    state: () => call('/state'),
    round: async (n) => (await call('/state')).rounds[n - 1],
    board: (n) => call(`/board?round=${n}`),
    sqliteFiles: () => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.sqlite')).map((f) => join(dir, f)),
    stop: async () => { proc.kill(); await new Promise((r) => proc.once('exit', r)); rmSync(dir, { recursive: true, force: true }); },
  };
  return s;
}

// Luo koodit ja vie niiden tiivisteet palvelimelle, kuten scripts/init.mjs.
export async function addCodes(s, regular, restricted) {
  const { salt } = await s.state();
  const make = async (kind) => {
    const code = randomCode(WORDLIST);
    return { code, kind, auth: await codeAuth(salt, code), chk: await codeCheck(salt, code) };
  };
  const codes = [];
  for (let i = 0; i < regular; i++) codes.push(await make(0));
  for (let i = 0; i < restricted; i++) codes.push(await make(1));
  await s.admin('codes', { codes: codes.map(({ auth, kind, chk }) => ({ auth, kind, chk })) });
  return codes;
}

// Rekisteröi ja vahvistaa molemmat ääntenlaskijat. Palauttaa yksityiset avaimet.
export async function setupTellers(s) {
  const n = (await s.state()).rounds.length;
  const keys = {};
  for (const slot of ['A', 'B']) {
    keys[slot] = await P.tellerKeys(n, WORDLIST);
    const r = await s.call('/teller/register', { slot, pubs: keys[slot].map((k) => k.pub) });
    if (!r.ok) throw new Error(`register ${r.error}`);
    const fingerprint = (await s.state()).tellers[slot].fingerprint;
    const c = await s.admin('teller-confirm', { slot, fingerprint });
    if (!c.ok) throw new Error(`confirm ${c.error}`);
  }
  return keys;
}

export async function getTicket(s, n, code) {
  const round = await s.round(n);
  const { privateKey, pending } = await P.prepareTicket(round);
  const res = await s.call('/ticket', { round: n, code, blinded: pending.blinded });
  if (res.error) return { error: res.error, pending, privateKey };
  return { ticket: await P.finishTicket(round, pending, res.blindSig), privateKey, pending };
}

export async function release(s, n, keys) {
  for (const slot of ['A', 'B']) {
    const r = await s.call('/teller/release', { round: n, slot, priv: keys[slot][n - 1].priv });
    if (!r.ok) throw new Error(`release ${r.error}`);
  }
}

export { P };
