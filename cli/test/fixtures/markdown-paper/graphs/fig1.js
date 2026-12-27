export const meta = {
  id: "fig1",
  title: "Entropy along the motif",
  subtitle: "Shannon entropy of base frequencies at each of eight positions.",
  caption: "Bars show the entropy in bits. The dashed line marks 2 bits, where all four bases are equally likely.",
  source: "Table 1",
  kind: "svg",
  inputs: { tables: ["site_entropy"], files: [] },
};

export default async function render({ root, data, theme, width, height, d3, kit, onExportReady }) {
  const rows = data.tables.site_entropy;
  const margin = { top: 20, right: 16, bottom: 40, left: 44 };
  const x = d3.scaleBand(rows.map((row) => row.position), [margin.left, width - margin.right]).padding(0.25);
  const y = d3.scaleLinear([0, 2.1], [height - margin.bottom, margin.top]);
  const svg = kit.svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img" });
  const tip = kit.tooltip(root, theme);
  const text = (attrs, value) => svg.append(kit.svg("text", { fill: theme.tokens.muted, "font-family": theme.tokens.fontMono, "font-size": 11, ...attrs }, value));
  for (const tick of [0, 0.5, 1, 1.5, 2]) {
    svg.append(kit.svg("line", { x1: margin.left, x2: width - margin.right, y1: y(tick), y2: y(tick), stroke: tick === 2 ? theme.tokens.warm : theme.tokens.rule, "stroke-dasharray": tick === 2 ? "5 4" : "none" }));
    text({ x: margin.left - 8, y: y(tick) + 4, "text-anchor": "end" }, String(tick));
  }
  for (const row of rows) {
    const bar = kit.svg("rect", { x: x(row.position), y: y(row.entropy_bits), width: x.bandwidth(), height: y(0) - y(row.entropy_bits), fill: theme.categorical[1] });
    bar.addEventListener("pointerenter", (event) => tip.show(event, [`Position ${row.position}`, `${row.entropy_bits.toFixed(3)} bits`]));
    bar.addEventListener("pointerleave", () => tip.hide());
    svg.append(bar);
    text({ x: x(row.position) + x.bandwidth() / 2, y: height - margin.bottom + 16, "text-anchor": "middle" }, String(row.position));
  }
  text({ x: (margin.left + width - margin.right) / 2, y: height - 6, "text-anchor": "middle" }, "Motif position");
  text({ x: 4, y: 12 }, "bits");
  root.append(svg);
  onExportReady({ kind: "svg", element: root });
  return { destroy: () => tip.destroy() };
}
