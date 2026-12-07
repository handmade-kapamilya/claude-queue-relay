# Changelog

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
