// ⌘⇧X / Ctrl+Shift+X toggles Solve mode. Chrome's command often never reaches
// a question iframe, so the page listens too and the worker tells every frame.
export function isSolveShortcut(event) {
  if (!event || event.repeat || event.altKey || event.isComposing) return false;
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return false;
  return String(event.key || "").toLowerCase() === "x" || event.code === "KeyX";
}

export function isShortcutKey(event) {
  return String(event?.key || "").toLowerCase() === "x" || event?.code === "KeyX";
}

export function watchSolveShortcut(onToggle) {
  if (globalThis.__auraShortcutWatch) return;
  globalThis.__auraShortcutWatch = true;
  window.addEventListener("keydown", event => {
    if (!isSolveShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  }, true);
}

export function bindHighlight(apply) {
  globalThis.__auraSetHighlight = value => apply(Boolean(value));
  if (globalThis.__auraHighlight !== undefined) apply(Boolean(globalThis.__auraHighlight));
}
