// Claude's webview does not swallow a keydown, so macOS fires the key's menu shortcut a second
// time ~10 ms later (anthropics/claude-code#29631): one ⌘W closed two tabs. A hand never presses
// a key twice inside this window, so a call this close behind the last one is the echo.
export const ECHO_MS = 120;

export function oncePerPress<A extends unknown[], R>(
  fn: (...args: A) => R,
  echoed: (msAfter: number) => void,
  clock: () => number = Date.now,
): (...args: A) => R | undefined {
  let last = -Infinity;
  return (...args) => {
    const now = clock();
    if (now - last < ECHO_MS) return void echoed(now - last);
    last = now;
    return fn(...args);
  };
}
