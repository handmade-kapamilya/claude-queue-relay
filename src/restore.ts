// Chrome-style tab memory for Claude tabs: which tabs were open (so a crash or restart can offer
// "Restore N tabs from last time?"), and which ones were closed (so ⌘⇧T and the board's Recently
// closed list can bring one back). No vscode import, so it runs and tests in plain Node.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface TabRecord {
  id: string;
  title: string;
  label?: string;
  cwd: string;
}

export interface ClosedTab extends TabRecord {
  closedAt: number;
}

interface Memory {
  open?: { at: number; tabs: TabRecord[] };
  closed?: ClosedTab[];
  dismissed?: string;
}

export const CLOSED_KEEP = 50;
export const CLOSED_SHOWN = 20;
const HOME = os.homedir();
export const PROJECTS = path.join(HOME, '.claude', 'projects');
export const LEDGER = path.join(HOME, '.config', 'hk-ops', 'tab-ledger');

// Claude Code's project folder name for a path: every non-alphanumeric character becomes '-'.
export function projectKey(p: string): string {
  return p.replace(/[^A-Za-z0-9]/g, '-');
}

export function under(root: string, cwd: string): boolean {
  return cwd === root || cwd.startsWith(root + path.sep);
}

// One file per workspace folder, so two VS Code windows never write the same file.
export class TabMemory {
  constructor(
    readonly root: string,
    private readonly dir: string,
  ) {}

  get file(): string {
    return path.join(this.dir, `${projectKey(this.root)}.json`);
  }

  private read(): Memory {
    try {
      const m = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return m && typeof m === 'object' ? m : {};
    } catch {
      return {};
    }
  }

  private write(m: Memory): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(m, null, 1));
    fs.renameSync(tmp, this.file);
  }

  // A failed write only costs this one update; it must never throw into the extension.
  private update(fn: (m: Memory) => void): boolean {
    try {
      const m = this.read();
      fn(m);
      this.write(m);
      return true;
    } catch {
      return false;
    }
  }

  lastOpen(): TabRecord[] | undefined {
    const tabs = this.read().open?.tabs;
    return Array.isArray(tabs) ? tabs.filter(valid) : undefined;
  }

  saveOpen(tabs: TabRecord[]): void {
    this.update((m) => (m.open = { at: Date.now(), tabs: unique(tabs) }));
  }

  closed(): ClosedTab[] {
    const list = this.read().closed;
    return Array.isArray(list) ? list.filter((c) => valid(c) && typeof c.closedAt === 'number') : [];
  }

  // Newest first; closing the same conversation again moves it back to the top.
  pushClosed(...tabs: ClosedTab[]): void {
    if (!tabs.length) return;
    this.update((m) => {
      const ids = new Set(tabs.map((t) => t.id));
      m.closed = [...tabs, ...(m.closed ?? []).filter((c) => !ids.has(c.id))].slice(0, CLOSED_KEEP);
    });
  }

  dropClosed(ids: string[]): void {
    const gone = new Set(ids);
    this.update((m) => (m.closed = (m.closed ?? []).filter((c) => !gone.has(c.id))));
  }

  dismissed(): string | undefined {
    return this.read().dismissed;
  }

  dismiss(key: string): void {
    this.update((m) => (m.dismissed = key));
  }
}

function valid(t: Partial<TabRecord>): t is TabRecord {
  return !!t && typeof t.id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(t.id) && typeof t.cwd === 'string';
}

export function unique<T extends TabRecord>(tabs: T[]): T[] {
  const seen = new Set<string>();
  return tabs.filter((t) => valid(t) && !seen.has(t.id) && !!seen.add(t.id));
}

// A set of tabs is the same offer however it is ordered; "Not now" is remembered per set.
export function setKey(tabs: TabRecord[]): string {
  const ids = [...new Set(tabs.map((t) => t.id))].sort().join(',');
  return crypto.createHash('sha1').update(ids).digest('hex').slice(0, 12);
}

export function missingTabs(previous: TabRecord[], isOpen: (t: TabRecord) => boolean): TabRecord[] {
  return unique(previous).filter((t) => !isOpen(t));
}

// The newest copy: resuming a session from another folder leaves a copy in each project folder.
export function findTranscript(id: string, projects = PROJECTS): string | undefined {
  let best: { file: string; at: number } | undefined;
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(projects);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const file = path.join(projects, d, `${id}.jsonl`);
    try {
      const at = fs.statSync(file).mtimeMs;
      if (!best || at > best.at) best = { file, at };
    } catch {
      // not in this folder
    }
  }
  return best?.file;
}

// Why a tab can't come back, or undefined when it can.
export function whyNot(t: TabRecord, projects = PROJECTS): string | undefined {
  if (!findTranscript(t.id, projects)) return 'no conversation file for it on this Mac';
  if (t.cwd && !fs.existsSync(t.cwd)) return t.cwd.includes(`${path.sep}worktrees${path.sep}`) ? 'its worktree folder was deleted' : `its folder ${t.cwd} is gone`;
  return undefined;
}

// Claude Code only resumes a conversation stored under the open folder's project folder. A tab that
// ran in a worktree (or a subfolder) is stored elsewhere, so put a copy where this window looks.
export function makeResumable(id: string, root: string, projects = PROJECTS): boolean {
  const src = findTranscript(id, projects);
  if (!src) return false;
  const home = path.join(projects, projectKey(root));
  const dest = path.join(home, `${id}.jsonl`);
  if (path.dirname(src) === home) return false;
  try {
    if (fs.statSync(dest).mtimeMs >= fs.statSync(src).mtimeMs) return false;
  } catch {
    // no copy yet
  }
  fs.mkdirSync(home, { recursive: true });
  const tmp = path.join(home, `.${id}.${process.pid}.tmp`);
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
  return true;
}

// First run after an upgrade has no saved set yet. The hk-ops tab ledger (hk-tabs) snapshots the
// running tabs on every prompt, so its newest snapshot is what was open before the restart.
export function ledgerSnapshot(root: string, ledger = LEDGER): TabRecord[] | undefined {
  let lines: string[];
  try {
    lines = fs.readFileSync(path.join(ledger, 'open-history.jsonl'), 'utf8').trim().split('\n');
  } catch {
    return undefined;
  }
  for (const line of lines.reverse()) {
    let snap: { sessions?: unknown } | null;
    try {
      snap = JSON.parse(line);
    } catch {
      continue;
    }
    if (!snap || !Array.isArray(snap.sessions)) continue;
    const tabs: TabRecord[] = [];
    for (const id of snap.sessions) {
      if (typeof id !== 'string') continue;
      let e: { title?: unknown; cwd?: unknown } | null = null;
      try {
        e = JSON.parse(fs.readFileSync(path.join(ledger, 'sessions', `${id}.json`), 'utf8'));
      } catch {
        // a tab the ledger never described: no folder to tell which window it belongs to
      }
      if (!e || typeof e.cwd !== 'string' || !under(root, e.cwd)) continue;
      tabs.push({ id, title: typeof e.title === 'string' && e.title ? e.title : id.slice(0, 8), cwd: e.cwd });
    }
    return unique(tabs);
  }
  return undefined;
}

// Three or more tabs closing within two seconds, none of them closed on purpose, is a crash (the
// Claude extension restarting, an update), not Alex. Fires once per burst.
export class BurstWatch {
  private times: number[] = [];
  firstAt = 0;

  constructor(
    private readonly windowMs = 2000,
    private readonly min = 3,
  ) {}

  note(at: number, n = 1): boolean {
    this.times = this.times.filter((t) => at - t <= this.windowMs);
    const already = this.times.length >= this.min;
    for (let i = 0; i < n; i++) this.times.push(at);
    this.firstAt = this.times[0];
    return !already && this.times.length >= this.min;
  }
}

export function agoText(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}
