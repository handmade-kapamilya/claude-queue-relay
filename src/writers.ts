import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

export interface Candidate {
  sessionId: string;
  transcriptPath: string;
}

export interface Writer {
  sessionId: string;
  at: number;
}

// Every transcript that could hold what a tab (or one of its subagents) wrote: the tab's own, plus
// <session>/subagents/*.jsonl. A subagent's work is the parent tab's work, so both map to the parent.
function transcriptsOf(c: Candidate): Array<{ file: string; sessionId: string }> {
  const out = [{ file: c.transcriptPath, sessionId: c.sessionId }];
  const dir = path.join(path.dirname(c.transcriptPath), c.sessionId, 'subagents');
  try {
    for (const name of fs.readdirSync(dir)) if (name.endsWith('.jsonl')) out.push({ file: path.join(dir, name), sessionId: c.sessionId });
  } catch {
    // no subagents
  }
  return out;
}

// grep exits 1 when nothing matches, which is an answer and not an error.
function filesMentioning(needle: string, files: string[]): Promise<string[]> {
  if (!files.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('grep', ['-l', '-F', '--', needle, ...files], { maxBuffer: 1 << 20 }, (_err, stdout) => resolve(String(stdout ?? '').split('\n').filter(Boolean)));
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// When a transcript line is the tool call that AUTHORED this task: a Bash/Write/Edit call whose own text
// carries the "TASK_ID: <id>" header. A read, ls or grep of the file never contains that header, so it
// can't be mistaken for the sender. Returns the call's time, else undefined.
export function authoredAt(line: string, taskId: string): number | undefined {
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  const blocks = entry?.message?.content;
  if (!Array.isArray(blocks)) return undefined;
  const header = new RegExp(`TASK_ID:\\s*${escapeRe(taskId)}(?![\\w-])`);
  for (const block of blocks) {
    if (block?.type !== 'tool_use') continue;
    const input = block.input ?? {};
    const text = [input.command, input.content, input.new_string].filter((x): x is string => typeof x === 'string').join('\n');
    if (header.test(text)) return Date.parse(entry.timestamp) || 0;
  }
  return undefined;
}

async function authoredIn(file: string, taskId: string): Promise<number | undefined> {
  let earliest: number | undefined;
  const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes(taskId)) continue;
      const at = authoredAt(line, taskId);
      if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at;
    }
  } catch {
    return earliest;
  }
  return earliest;
}

// Who wrote this task, by reading the open tabs' transcripts. The shell command a tab ran is only a
// hint (a heredoc, a subagent, a script all look different); what it actually wrote is in its
// transcript, so that is the ground truth the tie is rebuilt from. Earliest author wins.
export async function findWriter(taskId: string, candidates: Candidate[]): Promise<Writer | undefined> {
  const all = candidates.flatMap(transcriptsOf);
  const hits = new Set(await filesMentioning(taskId, all.map((t) => t.file)));
  let best: Writer | undefined;
  for (const { file, sessionId } of all) {
    if (!hits.has(file)) continue;
    const at = await authoredIn(file, taskId);
    if (at !== undefined && (!best || at < best.at)) best = { sessionId, at };
  }
  return best;
}
