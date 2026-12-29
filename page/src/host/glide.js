// Scrolling to a place by script. A reader who scrolls, presses a key or touches the page stops it at once.
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let frame = 0;
let onStop = null;

export function stopGlide() {
  cancelAnimationFrame(frame);
  const stopped = onStop;
  onStop = null;
  stopped?.();
}
for (const type of ["wheel", "touchstart", "keydown"]) addEventListener(type, stopGlide, { passive: true });

/** How long a glide over `distance` pixels takes: 360 to 800ms. */
export const glideTime = (distance) => (calm.matches || distance < 2 ? 0 : Math.min(800, 360 + distance * 0.12));

/** Moves what `at` reads and `to` sets to `target` in `ms`, slow at both ends. `done` runs however it ends. */
export function glide(at, to, target, ms, done) {
  stopGlide();
  if (calm.matches || !ms) { to(target); done?.(); return; }
  const from = at();
  const started = performance.now();
  onStop = done;
  const step = (now) => {
    const part = Math.max(0, Math.min(1, (now - started) / ms));
    to(from + (target - from) * (part < 0.5 ? 4 * part ** 3 : 1 - (-2 * part + 2) ** 3 / 2));
    if (part < 1) frame = requestAnimationFrame(step);
    else stopGlide();
  };
  frame = requestAnimationFrame(step);
}
