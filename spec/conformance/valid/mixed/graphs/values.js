export const meta = {
  "id": "values",
  "title": "Values",
  "subtitle": "One mark per row.",
  "caption": "Synthetic values.",
  "source": "Fig. 1",
  "kind": "svg",
  "inputs": {
    "tables": [
      "sites",
      "genes"
    ],
    "files": [],
    "tableColumns": {
      "sites": [
        "position",
        "gene"
      ],
      "genes": [
        "score"
      ]
    }
  }
};

export default async function render({ root, data, width, height, kit, onExportReady }) {
  const svg = kit.svg('svg', { width, height });
  svg.append(kit.svg('text', { x: 10, y: 20 }, JSON.stringify(data.tables)));
  root.append(svg);
  onExportReady({ kind: 'svg', element: svg });
  return { reset() {}, destroy() {} };
}
