# Changelog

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
