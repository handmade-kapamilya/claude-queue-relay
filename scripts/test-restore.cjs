#!/usr/bin/env node
// Tests for src/restore.ts (Chrome-style tab memory), run against the compiled out/restore.js with
// throwaway folders, so nothing in ~/.claude or ~/.claude-queue-relay is touched.
//   npm run compile && node scripts/test-restore.cjs
const fs = require('fs');
const os = require('os');
const path = require('path');
const r = require('../out/restore.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ''}`);
  }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `expected ${JSON.stringify(want)} got ${JSON.stringify(got)}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctq-restore-'));
const projects = path.join(tmp, 'projects');
const root = path.join(tmp, 'hk-ops');
const wt = path.join(root, '.claude', 'worktrees', 'wt1');
fs.mkdirSync(wt, { recursive: true });
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const C = 'cccccccc-3333-4333-8333-333333333333';
const tab = (id, title, cwd = root) => ({ id, title, cwd });

console.log('memory per folder');
const mem = new r.TabMemory(root, path.join(tmp, 'mem'));
const other = new r.TabMemory(path.join(tmp, 'tak-ops'), path.join(tmp, 'mem'));
eq('nothing saved yet', mem.lastOpen(), undefined);
mem.saveOpen([tab(A, 'PO for Nestor'), tab(B, 'Returns'), tab(A, 'dup')]);
other.saveOpen([tab(C, 'Arcane Key')]);
eq('saved set comes back, duplicates dropped', mem.lastOpen().map((t) => t.id), [A, B]);
eq('each folder has its own file', other.lastOpen().map((t) => t.id), [C]);
ok('file is named after the folder', fs.existsSync(path.join(tmp, 'mem', `${r.projectKey(root)}.json`)));
fs.writeFileSync(mem.file, '{not json');
eq('a corrupt file reads as nothing saved', mem.lastOpen(), undefined);
mem.saveOpen([{ id: '../../etc', title: 'x', cwd: root }, tab(A, 'ok')]);
eq('unsafe ids are dropped', mem.lastOpen().map((t) => t.id), [A]);

console.log('closed list');
mem.pushClosed({ ...tab(A, 'one'), closedAt: 1 });
mem.pushClosed({ ...tab(B, 'two'), closedAt: 2 });
mem.pushClosed({ ...tab(A, 'one again'), closedAt: 3 });
eq('newest first, a re-closed tab moves to the top once', mem.closed().map((c) => [c.id, c.closedAt]), [[A, 3], [B, 2]]);
for (let i = 0; i < 60; i++) mem.pushClosed({ id: `dddddddd-0000-4000-8000-${String(i).padStart(12, '0')}`, title: `t${i}`, cwd: root, closedAt: 10 + i });
eq(`capped at ${r.CLOSED_KEEP}`, mem.closed().length, r.CLOSED_KEEP);
mem.dropClosed([mem.closed()[0].id]);
eq('dropClosed removes it', mem.closed().length, r.CLOSED_KEEP - 1);
eq('open set untouched by the closed list', mem.lastOpen().map((t) => t.id), [A]);

console.log('offers');
eq('set key ignores order', r.setKey([tab(A, 'x'), tab(B, 'y')]), r.setKey([tab(B, 'y'), tab(A, 'x')]));
ok('different sets, different keys', r.setKey([tab(A, 'x')]) !== r.setKey([tab(B, 'x')]));
mem.dismiss(r.setKey([tab(A, 'x')]));
eq('Not now is remembered', mem.dismissed(), r.setKey([tab(A, 'x')]));
eq('missing = not open, in order, once', r.missingTabs([tab(A, 'a'), tab(B, 'b'), tab(C, 'c'), tab(A, 'a')], (t) => t.id === B).map((t) => t.id), [A, C]);

console.log('transcripts');
const put = (dir, id, mtime) => {
  fs.mkdirSync(path.join(projects, dir), { recursive: true });
  const f = path.join(projects, dir, `${id}.jsonl`);
  fs.writeFileSync(f, `{"sessionId":"${id}"}\n`);
  fs.utimesSync(f, mtime, mtime);
  return f;
};
const wtCopy = put(r.projectKey(wt), A, 2000);
put('-somewhere-else', A, 1000);
eq('newest copy wins', r.findTranscript(A, projects), wtCopy);
eq('no transcript, no restore', r.whyNot(tab(B, 'b'), projects), 'no conversation file for it on this Mac');
put(r.projectKey(root), C, 1000);
eq('restorable tab has no reason', r.whyNot(tab(C, 'c'), projects), undefined);
eq('deleted worktree is named', r.whyNot(tab(A, 'a', path.join(root, '.claude', 'worktrees', 'gone')), projects), 'its worktree folder was deleted');
ok('worktree tab gets copied where the window looks', r.makeResumable(A, root, projects));
ok('copy is in place', fs.existsSync(path.join(projects, r.projectKey(root), `${A}.jsonl`)));
ok('second time: already there, no copy', !r.makeResumable(A, root, projects));
ok('tab stored in the root folder: nothing to copy', !r.makeResumable(C, root, projects));
ok('unknown tab: nothing to copy', !r.makeResumable(B, root, projects));

console.log('first run after the upgrade: the tab ledger');
const ledger = path.join(tmp, 'ledger');
fs.mkdirSync(path.join(ledger, 'sessions'), { recursive: true });
eq('no ledger, no fallback', r.ledgerSnapshot(root, ledger), undefined);
fs.writeFileSync(path.join(ledger, 'sessions', `${A}.json`), JSON.stringify({ sid: A, title: 'PO for Nestor', cwd: root }));
fs.writeFileSync(path.join(ledger, 'sessions', `${B}.json`), JSON.stringify({ sid: B, title: 'Worktree job', cwd: wt }));
fs.writeFileSync(path.join(ledger, 'sessions', `${C}.json`), JSON.stringify({ sid: C, title: 'Other repo', cwd: path.join(tmp, 'tak-ops') }));
fs.writeFileSync(
  path.join(ledger, 'open-history.jsonl'),
  [JSON.stringify({ ts: 'old', sessions: [C] }), JSON.stringify({ ts: 'new', sessions: [A, B, C, 'eeeeeeee-5555-4555-8555-555555555555'] }), 'garbage'].join('\n') + '\n',
);
eq('newest snapshot, this folder (and its worktrees) only, described tabs only', r.ledgerSnapshot(root, ledger), [tab(A, 'PO for Nestor'), tab(B, 'Worktree job', wt)]);

fs.writeFileSync(path.join(ledger, 'sessions', `${C}.json`), 'null');
fs.appendFileSync(path.join(ledger, 'open-history.jsonl'), 'null\n' + JSON.stringify({ ts: 'newest', sessions: [C, A] }) + '\n');
let threw = false;
let got;
try {
  got = r.ledgerSnapshot(root, ledger);
} catch {
  threw = true;
}
ok('a null line or a null session file never throws', !threw);
eq('...and still reads the newest usable snapshot', (got || []).map((t) => t.id), [A]);
const stuck = new r.TabMemory(root, path.join(tmp, 'mem', `${r.projectKey(root)}.json`, 'not-a-dir'));
threw = false;
try {
  stuck.pushClosed({ ...tab(A, 'a'), closedAt: 1 });
  stuck.saveOpen([tab(A, 'a')]);
  stuck.dismiss('x');
} catch {
  threw = true;
}
ok('an unwritable folder never throws into the extension', !threw);

console.log('crash bursts');
const b = new r.BurstWatch();
eq('one close is not a burst', b.note(1000), false);
eq('two closes are not a burst', b.note(1500), false);
eq('a third within 2 s is', b.note(2500), true);
eq('it fires once per burst', b.note(2600), false);
eq('burst starts at the first close', b.firstAt, 1000);
const spaced = new r.BurstWatch();
eq('closes 3 s apart never burst', [spaced.note(0), spaced.note(3000), spaced.note(6000)], [false, false, false]);
eq('three in one event burst', new r.BurstWatch().note(0, 3), true);

console.log('labels');
eq('ago: minutes', r.agoText(0, 5 * 60_000), '5m ago');
eq('ago: hours', r.agoText(0, 3 * 3_600_000), '3h ago');
eq('ago: days', r.agoText(0, 5 * 86_400_000), '5d ago');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
