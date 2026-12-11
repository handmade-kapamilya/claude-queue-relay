import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Lane } from './relay';

// A relay task that stopped for Alex: a sign-in wall, a code, a question, a secret, or a site that
// broke. Cowork writes the stop in outbound.md (STATUS NEEDS_YOU_IN_COWORK or BLOCKED); this reads it
// in plain words, finds the page he has to sign in on, and keeps a log so the system learns what
// stops tasks, which stops need him and which don't (see the learning scorecard at the bottom).

export type StopKind = 'login' | 'code' | 'decision' | 'secret' | 'site' | 'missing' | 'other';

export interface Stop {
  kind: StopKind;
  needsAlex: boolean;
  site?: string;
  host?: string;
  url?: string;
  text: string;
  todo: string;
}

const HOME = os.homedir();
const DATA_DIR = path.join(HOME, '.claude-queue-relay');
const PAGES_FILE = path.join(DATA_DIR, 'login-pages.json');
const STOPS_FILE = path.join(DATA_DIR, 'stops.jsonl');
const LEARNING_DIR = path.join(HOME, '.config', 'hk-ops', 'learning');
const SCORECARD = path.join(LEARNING_DIR, 'relay-stops.json');

// The words Cowork uses when it hits each kind of stop (checked in order; the first hit wins).
// Read only from the stop's own words (HEADLINE / BLOCKER / STATUS / NEED), never the DID or NEXT notes,
// where "password" or "login" turn up in passing.
const LOGIN = /\b(not (?:logged|signed) in|sign[- ]?in (?:wall|page|form|screen|prompt)|log[- ]?in (?:wall|page|form|screen|prompt)|signin|login|(?:sign|log) (?:back )?in(?: again)? (?:to|on)\b|needs? (?:you )?to (?:sign|log) in|signed (?:me |us |him )?out|logged (?:me |us |him )?out|session (?:expired|timed out)|re-?auth|reauthenticat|asks? for (?:the |a |your )?password|password (?:prompt|page|screen))/i;
const CODE = /\b(2fa|two[- ]factor|otp|one[- ]time (?:code|password)|verification code|security code|authenticator|passkey|sms code|mfa)\b/i;
const DECISION = /\b(decision|decide|approve|approval|your (?:yes|ok|call)|explicit yes|which (?:one|option)|need one line)\b/i;
const SECRET = /\b(secret|api key|ein|routing|bank account|card number|w-?9)\b/i;
const SITE = /\b(spinner|hangs?|hanging|document[_ -]?idle|unresponsive|timed? ?out|time-?out|did not render|doesn'?t render|not render|is down|down across|error page)\b/i;
const MISSING = /\b(missing|required (?:field|fields)|not provided|did not pre-?fill|no number)\b/i;

// A page you sign in on. Used both to find Cowork's tab and to see when the sign-in is done.
const LOGIN_URL = /(sign[-_]?in|log[-_]?in|\/ap\/|\/auth\b|\/auth\/|oauth|authorize|consent|\/mfa|otp|2fa|two[-_]?factor|\/verify|verification|challenge|\/sso|saml|accounts\.google\.com)/i;
const URL_IN_TEXT = /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|net|org|io|co|app|ai|ph|ca|uk|de|so|dev)(?::\d+)?(?:\/[^\s)"'»,;]*)?)/gi;

const SITE_NAMES: Array<[RegExp, string]> = [
  [/sellercentral\./, 'Seller Central'],
  [/advertising\.amazon/, 'Amazon Ads'],
  [/(^|\.)amazon\./, 'Amazon'],
  [/veeqo\./, 'Veeqo'],
  [/cloudflare\./, 'Cloudflare'],
  [/accounts\.google\.|admin\.google\./, 'Google'],
  [/etsy\./, 'Etsy'],
  [/ebay\./, 'eBay'],
  [/supabase\./, 'Supabase'],
  [/(^|\.)fedex\./, 'FedEx'],
  [/(^|\.)dhl\./, 'DHL'],
  [/tiktok/, 'TikTok'],
  [/facebook\.|meta\./, 'Meta'],
];

export function isLoginUrl(url: string | undefined): boolean {
  return !!url && LOGIN_URL.test(url);
}

export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function withScheme(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function siteName(host: string | undefined): string | undefined {
  if (!host) return undefined;
  const hit = SITE_NAMES.find(([re]) => re.test(host));
  if (hit) return hit[1];
  const parts = host.replace(/^www\./, '').split('.');
  const label = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  return label ? label[0].toUpperCase() + label.slice(1) : undefined;
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

interface LoginPage {
  site: string;
  host: string;
  url: string;
  count: number;
  lastAt: number;
}

export function loginPages(): LoginPage[] {
  try {
    const all = JSON.parse(readText(PAGES_FILE));
    // Hand-edited or half-written entries are skipped, never thrown on.
    return Array.isArray(all) ? all.filter((p) => p && typeof p.site === 'string' && typeof p.host === 'string' && typeof p.url === 'string' && p.site) : [];
  } catch {
    return [];
  }
}

// What a stop says: the result's HEADLINE, BLOCKER(S) and the words after its STATUS. Only a result
// with none of those falls back to its first lines (minus the DID / NEXT notes).
function stopText(lane: Lane): string {
  const f = lane.outbound.fields;
  const trailing = (f.STATUS ?? '').replace(/^\S+\s*/, '').replace(/\[CONSUMED[^\]]*\]/i, '');
  const picked = [f.HEADLINE, f.BLOCKER, f.BLOCKERS, trailing].filter(Boolean).join(' · ');
  if (picked.trim()) return picked.trim();
  return readText(lane.outbound.path)
    .split('\n')
    .slice(0, 20)
    .filter((l) => !/^(?:DID|NEXT|DONE|NOTES?)\s*:/i.test(l))
    .join(' ');
}

function urlsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_IN_TEXT)) {
    // An email address (hi@site.com) names a mailbox, not a page.
    if (m.index && text[m.index - 1] === '@') continue;
    const u = m[0].replace(/[.)\]]+$/, '');
    // Lane file paths (relay/data/x.csv) are not pages.
    if (!/\//.test(u) && !/^https?:/i.test(u) && !/\.(com|net|org|io|co|app|ai)$/i.test(u)) continue;
    out.push(u);
  }
  return out;
}

// Sites stops name in words ("Veeqo is NOT logged in", "it's on Cloudflare"), with the page to sign in on
// when the stop names none. Pages learned from real sign-ins (login-pages.json) come first.
const SITES: Array<[string, RegExp, string?]> = [
  ['Seller Central', /seller ?central/i, 'https://sellercentral.amazon.com/'],
  ['Amazon Ads', /amazon ads|advertising console|advertising\.amazon/i, 'https://advertising.amazon.com/'],
  ['Veeqo', /veeqo/i, 'https://app.veeqo.com/signin'],
  ['Cloudflare', /cloudflare/i, 'https://dash.cloudflare.com/login'],
  ['Supabase', /supabase/i, 'https://supabase.com/dashboard/sign-in'],
  ['Etsy', /\betsy\b/i, 'https://www.etsy.com/signin'],
  ['eBay', /\bebay\b/i, 'https://signin.ebay.com/'],
  ['Google', /\bgoogle\b|\bgmail\b/i, 'https://accounts.google.com/'],
  ['FedEx', /fedex/i],
  ['DHL', /\bdhl\b|mydhl/i],
  ['TikTok', /tiktok/i],
  ['Meta', /\bmeta\b|facebook|instagram/i],
  ['Omnisend', /omnisend/i],
  ['Pinterest', /pinterest/i],
  ['Wise', /\bwise\.com\b|\bwise (?:account|business|payment|transfer)/i, 'https://wise.com/login'],
  ['PayPal', /paypal/i, 'https://www.paypal.com/signin'],
];

// The site a stop's words name first (the blocking site usually leads the sentence).
function mentionedSite(text: string): { site: string; url?: string; host?: string } | undefined {
  const learned = loginPages().map((p) => [p.site, new RegExp(`\\b${p.site.replace(/\W/g, '\\$&')}\\b`, 'i'), p.url] as [string, RegExp, string]);
  let best: { at: number; site: string; url?: string } | undefined;
  for (const [site, re, url] of [...learned, ...SITES]) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.at)) best = { at: m.index, site, url };
  }
  return best && { site: best.site, url: best.url, host: hostOf(best.url) };
}

// Read the stop a lane is sitting on, if it is sitting on one.
export function readStop(lane: Lane): Stop | undefined {
  if (lane.stage !== 'needs_you_live' && lane.stage !== 'blocked') return undefined;
  const f = lane.outbound.fields;
  const text = stopText(lane);
  const need = (f.NEED ?? '').toLowerCase();
  const all = `${text} ${readText(lane.outbound.path).split('\n').slice(0, 30).join(' ')}`;
  const named = (f.LOGIN_URL ?? f.URL)?.trim();
  // A sign-in page counts only when the stop itself names it, not when the notes mention one.
  const signInUrl = urlsIn(text).find(isLoginUrl);
  let kind: StopKind;
  if (/2fa|code|otp|mfa/.test(need)) kind = 'code';
  else if (/login|sign|password/.test(need) || f.LOGIN_URL) kind = 'login';
  else if (/decision|question|approve/.test(need)) kind = 'decision';
  else if (LOGIN.test(text) || isLoginUrl(named) || signInUrl) kind = 'login';
  else if (CODE.test(text)) kind = 'code';
  else if (SECRET.test(text)) kind = 'secret';
  else if (DECISION.test(text)) kind = 'decision';
  else if (SITE.test(text)) kind = 'site';
  else if (MISSING.test(text)) kind = 'missing';
  else kind = lane.stage === 'needs_you_live' ? 'decision' : 'other';
  const mention = mentionedSite(text) ?? mentionedSite(all);
  let url: string | undefined;
  if (kind === 'login' || kind === 'code') {
    // Only a page to sign in on: the one Cowork named, one in its words, else the site it names.
    const raw = named ?? signInUrl;
    url = raw ? withScheme(raw) : undefined;
    const host = hostOf(url);
    const known = loginPages().find((p) => p.host === host);
    if (!url && mention?.url) url = mention.url;
    else if (url && !isLoginUrl(url) && known) url = known.url;
  }
  const host = hostOf(url);
  const site = f.SITE ?? (host ? siteName(host) : mention?.site);
  return { kind, needsAlex: !['site', 'missing', 'other'].includes(kind), site, host, url, text, todo: todoFor(kind, site, lane.stage === 'blocked') };
}

function todoFor(kind: StopKind, site: string | undefined, blocked: boolean): string {
  const where = site ? ` to ${site}` : '';
  const after = blocked ? 'Once you are in, it sends the task again by itself.' : 'Once you are in, Cowork carries on by itself.';
  switch (kind) {
    case 'login':
      return `Sign in${where} on the page I opened in Chrome (type any code it asks for). ${after}`;
    case 'code':
      return `Type the ${site ? `${site} ` : ''}code on the page I opened in Chrome. ${after}`;
    case 'decision':
      return 'Cowork is asking you something only you can answer. Read it above, then answer it in Cowork.';
    case 'secret':
      return 'It needs something only you may type (a key, a bank or card detail). Do that part yourself, then send it again.';
    case 'site':
      return 'Nothing for you: the site misbehaved, not the task. Send it again later.';
    case 'missing':
      return 'Usually nothing for you: the tab that sent it can fill in what is missing. Receive it there.';
    default:
      return blocked ? 'Receive it in its tab, which says what to do next.' : 'Open Cowork to see what it needs.';
  }
}

export function needsSignIn(stop: Stop | undefined): boolean {
  return !!stop && (stop.kind === 'login' || stop.kind === 'code');
}

// ---- Chrome: find the tab Cowork stopped on and bring it forward ----------------------------------

export interface ChromeTab {
  windowId: number;
  // 1 = the front Chrome window
  order: number;
  index: number;
  tabId: number;
  url: string;
}

function osa(script: string): Promise<string | undefined> {
  return new Promise((resolve) => execFile('osascript', ['-e', script], { timeout: 8000 }, (err, out) => resolve(err ? undefined : out.trim())));
}

// Every tab in every Chrome window (all profiles), without launching Chrome if it is closed.
export async function chromeTabs(): Promise<ChromeTab[]> {
  const out = await osa(`if application "Google Chrome" is running then
  tell application "Google Chrome"
    set s to ""
    set o to 0
    repeat with w in windows
      set o to o + 1
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        set s to s & (id of w) & tab & o & tab & i & tab & (id of t) & tab & (URL of t) & linefeed
      end repeat
    end repeat
    return s
  end tell
end if`);
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((p) => p.length >= 5)
    .map(([w, o, i, t, ...u]) => ({ windowId: Number(w), order: Number(o), index: Number(i), tabId: Number(t), url: u.join('\t') }));
}

// A bare site address (https://sellercentral.amazon.com/) matches every page on the site, so it only
// says which site, not which page.
function isSiteRoot(url: string): boolean {
  try {
    const u = new URL(withScheme(url));
    return (u.pathname === '/' || u.pathname === '') && !u.search;
  } catch {
    return true;
  }
}

// The tab to send Alex to: the page Cowork named, else a sign-in page on that site, else that site,
// else the one sign-in page open anywhere. Ties go to the front-most window, then its right-most tab
// (Cowork opens new tabs at the end).
export function pickTab(list: ChromeTab[], url: string | undefined, host: string | undefined): ChromeTab | undefined {
  const base = url && !isSiteRoot(url) ? withScheme(url).replace(/[?#].*$/, '') : undefined;
  const tiers: Array<(t: ChromeTab) => boolean> = [
    (t) => !!base && t.url.startsWith(base),
    (t) => !!host && hostOf(t.url) === host && isLoginUrl(t.url),
    (t) => !!host && hostOf(t.url) === host,
    (t) => !host && isLoginUrl(t.url),
  ];
  const best = (hits: ChromeTab[]) => [...hits].sort((a, b) => a.order - b.order || b.index - a.index)[0];
  for (const test of tiers) {
    const hits = list.filter(test);
    if (hits.length) return best(hits);
  }
  return undefined;
}

export async function focusChromeTab(t: ChromeTab): Promise<boolean> {
  const out = await osa(`tell application "Google Chrome"
  set w to (first window whose id is ${t.windowId})
  set active tab index of w to ${t.index}
  set index of w to 1
  activate
  return "ok"
end tell`);
  return out === 'ok';
}

// Sites a stop may open a new page on. The address comes from Cowork's words, which come from web pages,
// so a page anywhere else is never opened (an existing tab on it can still be brought forward).
const OPENABLE = [
  'amazon.com', 'amazon.ca', 'veeqo.com', 'cloudflare.com', 'supabase.com', 'etsy.com', 'ebay.com', 'google.com',
  'fedex.com', 'dhl.com', 'tiktok.com', 'tiktokshop.com', 'facebook.com', 'meta.com', 'instagram.com', 'omnisend.com',
  'pinterest.com', 'wise.com', 'paypal.com', 'intuit.com', 'vercel.com', 'github.com', 'handmadekapamilya.com',
  'upwork.com', 'linkedin.com', 'canva.com', 'claude.ai',
];

export function openable(url: string | undefined): boolean {
  if (!url || !/^https:\/\//i.test(withScheme(url))) return false;
  const host = hostOf(url);
  return !!host && OPENABLE.some((d) => host === d || host.endsWith(`.${d}`));
}

// Opens a page in Alex's HMK Chrome profile (Profile 3), the one Cowork's browser work runs in.
export function openInChrome(url: string): boolean {
  if (!openable(url)) return false;
  execFile('open', ['-na', 'Google Chrome', '--args', '--profile-directory=Profile 3', withScheme(url)], () => {});
  return true;
}

export async function chromeTabUrl(tabId: number): Promise<string | undefined> {
  const out = await osa(`if application "Google Chrome" is running then
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        if (id of t) is ${tabId} then return URL of t
      end repeat
    end repeat
  end tell
end if
return ""`);
  return out || undefined;
}

// ---- Mac idle time: auto-start waits for a moment Alex is not typing -------------------------------

// Never type while the Mac is locked: the keystrokes would go to the lock screen.
export function screenLocked(): Promise<boolean> {
  return new Promise((resolve) =>
    execFile('ioreg', ['-n', 'Root', '-d1'], { maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve(true);
      resolve(/"IOConsoleLocked" = Yes/.test(out) || /CGSSessionScreenIsLocked"?\s*=\s*Yes/i.test(out));
    }),
  );
}

export function idleSeconds(): Promise<number> {
  return new Promise((resolve) =>
    execFile('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      const m = err ? null : /"HIDIdleTime" = (\d+)/.exec(out);
      resolve(m ? Number(m[1]) / 1e9 : 0);
    }),
  );
}

// ---- Learning loop: every stop, what it was, whether it needed Alex, how it ended ------------------

interface OpenRec {
  ev: 'open';
  key: string;
  at: number;
  lane: number;
  taskId?: string;
  task?: string;
  status: string;
  kind: StopKind;
  needsAlex: boolean;
  site?: string;
  host?: string;
  url?: string;
  text: string;
}

interface CloseRec {
  ev: 'close';
  key: string;
  at: number;
  how: string;
}

type Rec = OpenRec | CloseRec;

// Read on every board paint (handled() below), so the parsed file is kept until it changes on disk.
let cache: { stamp: string; recs: Rec[] } | undefined;

function readRecs(): Rec[] {
  let stamp = '';
  try {
    const st = fs.statSync(STOPS_FILE);
    stamp = `${st.mtimeMs}|${st.size}`;
  } catch {
    return [];
  }
  if (cache?.stamp === stamp) return cache.recs;
  const recs = readText(STOPS_FILE)
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Rec];
      } catch {
        return [];
      }
    });
  cache = { stamp, recs };
  return recs;
}

const baseOf = (key: string) => key.split('|').slice(0, 2).join('|');

function append(rec: Rec): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.appendFileSync(STOPS_FILE, JSON.stringify(rec) + '\n');
}

// A stop written at `writtenAt` was already dealt with if a close for the same task and state came
// after it (Alex signed in, received it, or cleared it in any window). Cowork writing again starts anew.
function handledAfter(base: string, writtenAt: number): boolean {
  const recs = readRecs();
  const keys = new Set(recs.filter((r) => r.ev === 'open' && baseOf(r.key) === base).map((r) => r.key));
  return recs.some((r) => r.ev === 'close' && keys.has(r.key) && r.at > writtenAt);
}

// Several VS Code windows watch the same lanes, and Cowork writes a result twice within seconds, so
// a stop is opened once: a window that finds the same task's stop already open adopts that record.
function openOnce(rec: OpenRec, writtenAt: number): string | undefined {
  const recs = readRecs();
  const closed = new Set(recs.filter((r) => r.ev === 'close').map((r) => r.key));
  const live = recs.find((r) => r.ev === 'open' && baseOf(r.key) === baseOf(rec.key) && !closed.has(r.key));
  if (live) return live.key;
  if (handledAfter(baseOf(rec.key), writtenAt)) return undefined;
  append(rec);
  return rec.key;
}

function closeOnce(rec: CloseRec): boolean {
  if (readRecs().some((r) => r.ev === 'close' && r.key === rec.key)) return false;
  append(rec);
  return true;
}

export class StopLog {
  // lane → the stop it is sitting on now (key = task id, status and when the result was written)
  private readonly open = new Map<number, string>();

  constructor(private readonly onChange: (what: string) => void = () => {}) {
    // A stop still open from before a reload keeps its key, so its close is still counted.
    const recs = readRecs();
    const closed = new Set(recs.filter((r) => r.ev === 'close').map((r) => r.key));
    for (const r of recs) if (r.ev === 'open' && !closed.has(r.key)) this.open.set(r.lane, r.key);
  }

  // Called on every lane change. `stop` is undefined when the lane is not waiting on anyone (including
  // a gate Alex already handled that Cowork has not rewritten yet).
  observe(lane: Lane, stop: Stop | undefined): void {
    const base = stop ? `${lane.outbound.fields.TASK_ID ?? '?'}|${lane.stage}` : undefined;
    const was = this.open.get(lane.n);
    if (was && baseOf(was) !== base) this.close(lane.n, was, howItEnded(lane));
    if (!stop || !base || (was && baseOf(was) === base)) return;
    try {
      const key = openOnce({
        ev: 'open',
        key: `${base}|${Math.round(lane.outbound.mtime)}`,
        at: Date.now(),
        lane: lane.n,
        taskId: lane.outbound.fields.TASK_ID,
        task: lane.outbound.fields.TASK_NAME,
        status: lane.stage === 'blocked' ? 'BLOCKED' : 'NEEDS_YOU_IN_COWORK',
        kind: stop.kind,
        needsAlex: stop.needsAlex,
        site: stop.site,
        host: stop.host,
        url: stop.url,
        text: stop.text.slice(0, 240),
      }, lane.outbound.mtime);
      if (!key) return;
      this.open.set(lane.n, key);
      this.writeScorecard();
    } catch {
      // the log is a nice-to-have; never let it break the board
    }
  }

  // Has the stop this lane sits on been dealt with already, here or in another window?
  handled(lane: Lane): boolean {
    if (lane.stage !== 'needs_you_live' && lane.stage !== 'blocked') return false;
    return handledAfter(`${lane.outbound.fields.TASK_ID ?? '?'}|${lane.stage}`, lane.outbound.mtime);
  }

  // Ended on purpose from here (signed in, sent again, cleared): say how before the lane changes.
  ended(n: number, how: string): void {
    const key = this.open.get(n);
    if (key) this.close(n, key, how);
  }

  private close(n: number, key: string, how: string): void {
    this.open.delete(n);
    try {
      if (closeOnce({ ev: 'close', key, at: Date.now(), how })) this.writeScorecard();
    } catch {
      // see above
    }
  }

  // A sign-in that worked teaches where that site's sign-in page is, for stops that name no page.
  learnPage(stop: Stop): void {
    if (!stop.url || !stop.host || !isLoginUrl(stop.url)) return;
    const pages = loginPages();
    const site = stop.site ?? siteName(stop.host) ?? stop.host;
    const hit = pages.find((p) => p.host === stop.host);
    const isNew = !hit;
    if (hit) Object.assign(hit, { url: stop.url, count: hit.count + 1, lastAt: Date.now() });
    else pages.push({ site, host: stop.host, url: stop.url, count: 1, lastAt: Date.now() });
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(PAGES_FILE, JSON.stringify(pages, null, 1));
      if (isNew) {
        this.writeScorecard([`learned the ${site} sign-in page (${stop.host})`]);
        this.onChange(`learned the ${site} sign-in page`);
      }
    } catch {
      // see above
    }
  }

  // Same shape as hk-ops scripts/learning/learned.py record(), so `learned.py` shows it with the rest.
  writeScorecard(changes: string[] = []): void {
    const cutoff = Date.now() - 30 * 86_400_000;
    const recs = readRecs();
    const closes = new Map(recs.filter((r): r is CloseRec => r.ev === 'close').map((r) => [r.key, r]));
    const opens = recs.filter((r): r is OpenRec => r.ev === 'open' && r.at >= cutoff);
    const lines: string[] = [];
    if (!opens.length) {
      lines.push('No relay task has stopped for you in the last 30 days.');
    } else {
      const count = (k: StopKind) => opens.filter((o) => o.kind === k).length;
      const mine = opens.filter((o) => o.needsAlex);
      const parts = (pairs: Array<[string, number]>) => pairs.filter(([, n]) => n).map(([w, n]) => `${w} ${n}`).join(', ');
      lines.push(
        `${opens.length} relay stop${opens.length === 1 ? '' : 's'} in 30 days. ${mine.length} needed you (${parts([['sign-ins', count('login')], ['codes', count('code')], ['questions', count('decision')], ['secrets', count('secret')]]) || 'none'}); ${opens.length - mine.length} did not (${parts([['site trouble', count('site')], ['missing info', count('missing')], ['other', count('other')]]) || 'none'}).`,
      );
      const signIns = opens.filter((o) => o.kind === 'login' || o.kind === 'code');
      if (signIns.length) {
        const bySite = new Map<string, number>();
        for (const o of signIns) bySite.set(o.site ?? 'unknown site', (bySite.get(o.site ?? 'unknown site') ?? 0) + 1);
        const top = [...bySite.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ');
        const selfDone = signIns.filter((o) => /signed in/.test(closes.get(o.key)?.how ?? '')).length;
        lines.push(`Sign-ins by site: ${top}. Carried on by itself after you signed in: ${selfDone} of ${signIns.length}.`);
      }
      const waits = mine.flatMap((o) => (closes.get(o.key) ? [(closes.get(o.key)!.at - o.at) / 60_000] : [])).sort((a, b) => a - b);
      if (waits.length) lines.push(`Median wait on you: ${Math.round(waits[Math.floor(waits.length / 2)])} min (${waits.length} closed).`);
    }
    const pages = loginPages();
    if (pages.length) lines.push(`Sign-in pages it knows: ${pages.map((p) => p.site).join(', ')}.`);
    let old: { changes?: Array<{ at: string; what: string }> } = {};
    try {
      old = JSON.parse(readText(SCORECARD) || '{}');
    } catch {
      old = {};
    }
    const today = new Date().toISOString().slice(0, 10);
    const kept = old.changes ?? [];
    for (const what of changes) if (!kept.some((c) => c.what === what && c.at === today)) kept.push({ at: today, what });
    const rec = { loop: 'relay-stops', title: 'Relay stops (what blocks Cowork, what needs you)', updated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), scorecard: lines, changes: kept.slice(-20) };
    fs.mkdirSync(LEARNING_DIR, { recursive: true });
    const tmp = `${SCORECARD}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 1));
    fs.renameSync(tmp, SCORECARD);
  }
}

function howItEnded(lane: Lane): string {
  switch (lane.stage) {
    case 'complete':
      return 'finished';
    case 'partial':
      return 'finished partly';
    case 'running':
    case 'ready':
      return 'running again';
    case 'blocked':
    case 'needs_you_live':
      return 'stopped again';
    case 'abandoned':
      return 'abandoned';
    default:
      return 'cleared';
  }
}
