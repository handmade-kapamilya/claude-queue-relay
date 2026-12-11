# Changelog

## 1.4.0 (2026-12-11): sign-in walls glow, lanes start themselves, received results go away

- **A lane that needs you to sign in glows.** When Cowork stops on a sign-in page, a 2FA code or an
  expired session (live gate or BLOCKED), the lane number gets an amber caution sign that fades in
  and out. **One click opens the tray and brings the very Chrome tab Cowork stopped on to the front**
  (or opens the site's sign-in page in Chrome when that tab is gone). The tray also has
  "Open <site> sign-in" and "I'm signed in, carry on".
- **It carries on by itself once you are in.** The tab is watched; when it has left the sign-in
  pages, Cowork gets "Signed in. Carry on with the task from where you stopped." (live gate) or the
  BLOCKED task is sent again. A question Cowork asks live glows too, without opening anything.
- **Lanes start themselves.** A READY or queued task with Cowork idle starts without pressing Start,
  once nothing is owed to a tab first. Cowork has to come forward for a second to take the words,
  so this only happens when you have paused in VS Code for 12 seconds or stepped away 5 minutes,
  never while you type, work in another app or the Mac is locked. Right before typing it checks
  again: one key or mouse touch since the pause and it types nothing and hands the keyboard back.
  It leaves Cowork alone for 90 seconds after its last activity (it may be mid-task or running its
  own loop), types each task's start once, from one VS Code window only. Setting
  `claudeQueueRelay.autoStart` (on by default).
- **Receive means gone.** Pressing Receive (or the tab reading the result) hides the result at
  once and closes the tray; the job is filed away when that tab's turn ends. No more "You already
  took this one… Clear it". If the typed "check relay N" never starts a turn in that tab, the
  result comes back with a note. Only the tab a result belongs to takes it by reading it.
- Sign-in pages open only on known business sites (Amazon, Veeqo, Etsy, eBay, Google, Cloudflare,
  Supabase, Wise, PayPal and the like), over https; any other address in Cowork's words is never
  opened. A carry-on that could not reach Cowork leaves the glow on.
- **Learning loop.** Every stop is logged to `~/.claude-queue-relay/stops.jsonl` (what stopped it,
  which site, whether it needed you, how long it waited, how it ended), with a plain-words
  scorecard in `~/.config/hk-ops/learning/relay-stops.json`. A sign-in that works teaches the
  site's sign-in page (`login-pages.json`) for later stops that name none.
- Lanes: Cowork now writes `NEED`, `SITE` and `LOGIN_URL` with a sign-in wall
  (`relay-kit/CLAUDE.md.template`). "Send it again" on a BLOCKED task shows as running again
  instead of still BLOCKED.
- Tests: `node scripts/test-gate.cjs` (after `npm run compile`).

## 1.3.1 (2026-12-07): park a whole group

- **Drag a group's header onto Parked** (the header or the open shelf) and the whole group moves
  there with its name, color and tabs. Drag its header back onto the main list to unpark it as one
  piece. Tabs can be dropped onto a parked group to join it.
- Deleting a parked group leaves its tabs parked, where the group was (on the main list, the tabs
  also stay where the group was instead of dropping to the bottom).
- Parked's count is now tabs, including the ones inside parked groups. ⌘⌥←/→ steps into parked
  groups too.

## 1.3.0 (2026-12-06): Claude tabs behave like Chrome tabs

- **Restore after a crash or restart.** The open Claude tabs are remembered per folder
  (`~/.claude-queue-relay/tab-memory/`). At startup, once VS Code and Claude have finished bringing
  tabs back, any that are still missing get one non-modal "Restore N Claude tabs from last time?"
  [Restore] [Not now]. Same offer 15 s after 3+ tabs close at once without you closing them (the
  Claude extension crashing or updating). Never reopens without the click; Not now is remembered
  per set. Commands: Restore Claude Tabs from Last Time, and a dry run that only lists them. First
  run after the upgrade falls back to the hk-ops tab ledger's last snapshot.
- **⌘⇧T reopens the last closed Claude tab**, also after a restart; defers to Claude Code's own
  ⌘⇧T while it remembers the close, and to VS Code's reopen when a file was closed last.
- **Recently closed** foldout in the board (last 20), click to reopen.
- **⌃⌘J searches every tab by your words**: recently closed tabs are listed, and typing asks
  `hk-tabs find` for matching tabs, open or closed.
- Restored and reopened worktree tabs get their transcript copied into the window's project folder
  first, so Claude can resume them there.
- Tests: `node scripts/test-restore.cjs` (after `npm run compile`).
