import { execFile } from 'child_process';

// Which app has the keyboard right now. System Events reports the process name ("Code", "Claude").
export function frontmostApp(): Promise<string> {
  return new Promise((resolve) =>
    execFile('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'], (err, out) => resolve(err ? '' : out.trim())),
  );
}

// Hand the keyboard back to an app by process name. Only its own last window comes forward.
export function bringToFront(app: string): Promise<boolean> {
  const script = `tell application "System Events" to set frontmost of process ${JSON.stringify(app)} to true`;
  return new Promise((resolve) => execFile('osascript', ['-e', script], (err) => resolve(!err)));
}

// Wait for `app` to be frontmost AND at least `floorMs` to have passed since `since`; give up at `limitMs`.
// Returns whoever is frontmost at the end, so the caller can tell success from a miss.
export async function waitForFront(app: string, since: number, floorMs: number, limitMs: number): Promise<string> {
  for (;;) {
    const front = await frontmostApp();
    const elapsed = Date.now() - since;
    if (front === app && elapsed >= floorMs) return front;
    if (elapsed >= limitMs) return front;
    await new Promise((r) => setTimeout(r, 100));
  }
}
