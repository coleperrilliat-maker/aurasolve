/** Next UTC midnight — matches server freeAllowance(). */
export function nextFreeResetMs(now = Date.now()) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

export function resetAtMs(account, now = Date.now()) {
  const stamped = Number(account?.freeResetsAt);
  return Number.isFinite(stamped) && stamped > now ? stamped : nextFreeResetMs(now);
}

export function formatCountdown(msLeft) {
  const total = Math.max(0, Math.floor(msLeft / 1000));
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function startResetCountdown(node, account, {prefix = "Resets in"} = {}) {
  if (!node) return () => {};
  let timer = 0;
  const tick = () => {
    const left = resetAtMs(account) - Date.now();
    if (left <= 0) {
      node.textContent = "Ready to refresh";
      node.hidden = false;
      return;
    }
    node.textContent = `${prefix} ${formatCountdown(left)}`;
    node.hidden = false;
  };
  tick();
  timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}
