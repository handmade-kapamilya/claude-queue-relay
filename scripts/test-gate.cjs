// Offline tests for src/gate.ts: reading a relay stop, picking the Chrome tab, and the stop log.
// Run after `npm run compile`: node scripts/test-gate.cjs   (uses a throwaway HOME, touches nothing real)
const fs = require('fs');
const os = require('os');
const path = require('path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-test-'));
process.env.HOME = home;
const g = require('../out/gate.js');

const FIELD = /^\s*[-*]?\s*\**([A-Z][A-Z_-]+)\**\s*:\s*(.+?)\s*$/;
function lane(name, stage, body, mtime) {
  const file = path.join(home, `${name}.md`);
  fs.writeFileSync(file, `=== RESULTS HANDOVER -> VSCode ===\nTASK_ID:   ${name}\n${body}\n=== END ===\n`);
  const fields = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = FIELD.exec(line);
    if (m && !(m[1] in fields)) fields[m[1]] = m[2];
  }
  return { n: 2, stage, outbound: { path: file, exists: true, mtime: mtime ?? fs.statSync(file).mtimeMs, fields }, queue: [] };
}
let fail = 0;
const ok = (c, msg) => { console.log(`${c ? 'PASS' : 'FAIL'} ${msg}`); if (!c) fail++; };

const veeqo = lane('veeqo', 'blocked', 'STATUS:    BLOCKED\nBLOCKER: Veeqo is NOT logged in; it redirected to the sign-in wall (app.veeqo.com/signin). Per SAFETY ("If 2FA or a login appears, report BLOCKED"), I stopped.\nNEXT: Alex logs into Veeqo, then re-drain.');
const cases = [
  [veeqo, 'login', 'Veeqo', 'https://app.veeqo.com/signin'],
  [lane('sc', 'needs_you_live', 'STATUS:    NEEDS_YOU_IN_COWORK\nNEED:      2fa\nSITE:      Seller Central\nLOGIN_URL: https://sellercentral.amazon.com/ap/mfa?arb=x\nHEADLINE:  wants the code sent to the phone'), 'code', 'Seller Central', 'https://sellercentral.amazon.com/ap/mfa?arb=x'],
  [lane('cf', 'blocked', 'STATUS:    BLOCKED (cannot reach the DNS zone for example.com -- it is on Cloudflare, and the user is not logged in)'), 'login', 'Cloudflare', 'https://dash.cloudflare.com/login'],
  [lane('spa', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  three pages loaded but none reached document-idle; the SPA is unresponsive'), 'site'],
  [lane('key', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Did not rotate: rotating a live secret is not something I can store'), 'secret'],
  [lane('price', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Held before publishing: the price differs; need one line: publish at the new price or keep the old one?'), 'decision'],
  [lane('form', 'blocked', 'STATUS:    BLOCKED\nBLOCKERS:  Required "Address" and "City" fields are empty and did not pre-fill'), 'missing'],
  [lane('q', 'needs_you_live', 'STATUS:    NEEDS_YOU_IN_COWORK\nHEADLINE:  Pick the shipping speed for this order'), 'decision'],
];
for (const [l, kind, site, url] of cases) {
  const s = g.readStop(l);
  ok(s.kind === kind, `${path.basename(l.outbound.path)}: ${kind} (got ${s.kind})`);
  if (site) ok(s.site === site, `  site ${site} (got ${s.site})`);
  if (url) ok(s.url === url, `  url ${url} (got ${s.url})`);
}
ok(g.readStop({ ...veeqo, stage: 'complete' }) === undefined, 'a finished lane has no stop');

const tabs = [
  { windowId: 1, order: 1, index: 1, tabId: 11, url: 'https://mail.google.com/mail/u/0/' },
  { windowId: 1, order: 1, index: 2, tabId: 12, url: 'https://app.veeqo.com/listings' },
  { windowId: 2, order: 2, index: 1, tabId: 21, url: 'https://app.veeqo.com/signin?redirect=%2Flistings' },
];
ok(g.pickTab(tabs, 'https://app.veeqo.com/signin', 'app.veeqo.com')?.tabId === 21, 'pickTab: the named page');
ok(g.pickTab(tabs, 'https://app.veeqo.com/x', 'app.veeqo.com')?.tabId === 21, 'pickTab: a sign-in page on that site');
ok(g.pickTab(tabs.slice(0, 2), 'https://app.veeqo.com/signin', 'app.veeqo.com')?.tabId === 12, 'pickTab: that site');
ok(g.pickTab(tabs, undefined, undefined)?.tabId === 21, 'pickTab: no site named, the one sign-in page');
ok(g.pickTab(tabs.slice(0, 1), 'https://x.com/login', 'x.com') === undefined, 'pickTab: nothing to pick');
const sc = [
  { windowId: 1, order: 1, index: 1, tabId: 31, url: 'https://sellercentral.amazon.com/inventory' },
  { windowId: 2, order: 2, index: 4, tabId: 41, url: 'https://sellercentral.amazon.com/ap/signin?openid=x' },
  { windowId: 1, order: 1, index: 3, tabId: 32, url: 'https://sellercentral.amazon.com/ap/signin?openid=y' },
];
ok(g.pickTab(sc, 'https://sellercentral.amazon.com/', 'sellercentral.amazon.com')?.tabId === 32, 'pickTab: a bare site address finds the sign-in tab, front window first');
ok(g.pickTab(sc.slice(0, 2), 'https://sellercentral.amazon.com/', 'sellercentral.amazon.com')?.tabId === 41, 'pickTab: a sign-in tab in a back window beats a plain page in front');

ok(g.openable('https://app.veeqo.com/signin') && g.openable('sellercentral.amazon.com/ap/signin'), 'openable: known sites');
ok(!g.openable('https://evil.example/login') && !g.openable('http://app.veeqo.com/signin') && !g.openable('https://veeqo.com.evil.io/login'), 'openable: never other sites, plain http, or look-alikes');

const more = [
  [lane('next', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  the listings page hangs on a spinner\nNEXT:      if it keeps hanging, Alex may need to log in to Veeqo again'), 'site'],
  [lane('pw', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Need one line: publish at the new price or keep the old?\nDID:       left the password field alone'), 'decision'],
  [lane('etsy', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Please sign in to Etsy; the shop manager asked again'), 'login', 'Etsy', 'https://www.etsy.com/signin'],
];
for (const [l, kind, site, url] of more) {
  const st = g.readStop(l);
  ok(st.kind === kind, `${path.basename(l.outbound.path)}: ${kind} (got ${st.kind})`);
  if (site) ok(st.site === site, `  site ${site} (got ${st.site})`);
  if (url) ok(st.url === url, `  url ${url} (got ${st.url})`);
}

const stops = () => fs.readFileSync(path.join(home, '.claude-queue-relay', 'stops.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const log = new g.StopLog();
const s = g.readStop(veeqo);
log.observe(veeqo, s);
log.observe({ ...veeqo, outbound: { ...veeqo.outbound, mtime: veeqo.outbound.mtime + 1500 } }, s);
ok(stops().length === 1, 'Cowork writing the same stop twice is one stop');
log.learnPage(s);
log.ended(2, 'signed in, sent again');
ok(stops().filter((r) => r.ev === 'close').length === 1, 'the stop closes once');
const other = new g.StopLog();
other.observe(veeqo, s);
ok(stops().length === 2 && other.handled(veeqo), 'another window does not reopen a stop already handled');
const later = { ...veeqo, outbound: { ...veeqo.outbound, mtime: Date.now() + 60_000 } };
ok(!other.handled(later), 'Cowork writing again is a new stop');
const card = JSON.parse(fs.readFileSync(path.join(home, '.config/hk-ops/learning/relay-stops.json'), 'utf8'));
ok(card.loop === 'relay-stops' && card.scorecard.length >= 2 && card.changes.some((c) => /Veeqo sign-in page/.test(c.what)), 'scorecard written with the learned page');
const noUrl = g.readStop(lane('again', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Veeqo signed me out again before I could read the listings.'));
ok(noUrl.url === 'https://app.veeqo.com/signin', 'a learned sign-in page fills in when the stop names none: ' + JSON.stringify(noUrl));

fs.writeFileSync(path.join(home, '.claude-queue-relay', 'login-pages.json'), JSON.stringify([5, null, { site: null }, { host: 'x' }, ...JSON.parse(fs.readFileSync(path.join(home, '.claude-queue-relay', 'login-pages.json'), 'utf8'))]));
let threw = false;
try {
  g.readStop(lane('junk', 'blocked', 'STATUS:    BLOCKED\nHEADLINE:  Veeqo signed me out'));
} catch {
  threw = true;
}
ok(!threw && g.loginPages().length === 1, 'hand-edited junk in login-pages.json is skipped, not thrown on');

// The relay lane: a task sent again after BLOCKED, Cowork flipping the inbox before writing the new result.
const Module = require('module');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'vscode') return new Proxy({}, { get: () => class {} });
  return load.call(this, req, ...rest);
};
const r = require('../out/relay.js');
const file = (fields, mtime) => ({ path: '/x', exists: true, mtime, fields });
const L = { n: 2, dir: '/x', queue: [], seen: true, stage: 'empty' };
const id = { TASK_ID: 't1', TASK_NAME: 'Veeqo' };
L.outbound = file({ ...id, STATUS: 'BLOCKED' }, 100);
L.inbound = file({ ...id, STATUS: 'READY' }, 200);
r.compute(L);
ok(L.stage === 'ready', 'sent again: ready');
L.inbound = file({ ...id, STATUS: 'COMPLETE' }, 300);
r.compute(L);
ok(L.stage === 'running', 'inbox flipped before the new result: still running, no second BLOCKED ping (got ' + L.stage + ')');
L.outbound = file({ ...id, STATUS: 'COMPLETE' }, 310);
r.compute(L);
ok(L.stage === 'complete', 'the new result lands');
const L2 = { n: 3, dir: '/x', queue: [], seen: true, stage: 'empty', outbound: file({ ...id, STATUS: 'BLOCKED' }, 100), inbound: file({ ...id, STATUS: 'BLOCKED' }, 103) };
r.compute(L2);
ok(L2.stage === 'blocked', 'a plain BLOCKED (inbox flipped a moment after) still reads blocked');

fs.rmSync(home, { recursive: true, force: true });
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
