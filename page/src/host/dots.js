// The dot field of a figure that is loading or has stopped: 23 by 9 dots, 12px apart. A swell passes through it
// while the figure is drawn (page.css), and a signal with a gap says that it stopped.
const SVG = "http://www.w3.org/2000/svg";
const [WIDE, HIGH, STEP, FLAT] = [23, 9, 12, 1.5];
const MIDDLE = (HIGH - 1) / 2;

function field(radius) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ class: "q-graph__dots", viewBox: `0 0 ${WIDE * STEP} ${HIGH * STEP}`, "aria-hidden": "true" })) svg.setAttribute(name, value);
  for (let column = 0; column < WIDE; column += 1) {
    for (let row = 0; row < HIGH; row += 1) {
      const dot = document.createElementNS(SVG, "circle");
      const r = Math.max(FLAT, radius(column, Math.abs(row - MIDDLE)));
      for (const [name, value] of Object.entries({ cx: (column + 0.5) * STEP, cy: (row + 0.5) * STEP, r })) dot.setAttribute(name, value);
      dot.style.cssText = `--r:${r.toFixed(2)}px;--delay:${column * 50 + Math.abs(row - MIDDLE) * 40 - 1600}ms`;
      svg.append(dot);
    }
  }
  return svg;
}

/** Two bumps, tall in the middle row. */
const signal = (column, off) => {
  const height = Math.exp(-(((column - 14) / 4.6) ** 2)) * 4.2 + Math.exp(-(((column - 5.5) / 2.3) ** 2)) * 2.4 + 0.4;
  return off < height ? (1 - off / (height + 1)) * 5 : FLAT;
};

export const loadingDots = () => field(signal);
export const stoppedDots = () => field((column, off) => (column >= 10 && column <= 12 ? FLAT : signal(column, off)));
