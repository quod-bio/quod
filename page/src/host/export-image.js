// Composes the PNG a reader downloads: the figure title centred above the graph, 48px of padding, the
// Quod mark bottom-left and the DOI bottom-right (spec/SPEC.md section 4.1). Sizes are CSS px at SCALE.
import { QUOD_MARK } from "../quod-mark.ts";

const SCALE = 2.4;
const BODY = { width: 864, height: 500 };
const PAD = 48;
const TITLE = { size: 34, line: 1.12, gap: 16 };
const FOOTER = { pad: 18, mark: 32, name: 24, doi: 17 };

function wrap(context, text, width) {
  const lines = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && context.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** The fewest lines that fit, evened out like text-wrap: balance. */
function balanced(context, text, width) {
  const count = wrap(context, text, width).length;
  let low = 0;
  let high = width;
  while (high - low > 1) {
    const middle = (low + high) / 2;
    if (wrap(context, text, middle).length > count) low = middle;
    else high = middle;
  }
  return wrap(context, text, high);
}

/** `graph` is the PNG blob from the iframe; `theme` the tokens it was drawn with. */
export async function composePng(graph, { title, doi, theme }) {
  const { tokens, fontDisplay } = theme;
  const titleFont = `400 ${TITLE.size}px ${fontDisplay}`;
  const nameFont = `400 ${FOOTER.name}px ${fontDisplay}`;
  const doiFont = `400 ${FOOTER.doi}px ${tokens.fontMono}`;
  const [body] = await Promise.all([
    createImageBitmap(graph),
    document.fonts.load(titleFont, title),
    document.fonts.load(nameFont, "Quod"),
    document.fonts.load(doiFont, doi ?? "Quod"),
  ]);

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const setTitle = () => {
    context.font = titleFont;
    if ("letterSpacing" in context) context.letterSpacing = `${-0.02 * TITLE.size}px`;
  };
  setTitle();
  const lines = balanced(context, title, BODY.width);
  const width = BODY.width + 2 * PAD;
  const lineHeight = TITLE.size * TITLE.line;
  const bodyTop = PAD + lines.length * lineHeight + TITLE.gap;
  const footerTop = bodyTop + BODY.height + PAD;
  const height = footerTop + 1 + 2 * FOOTER.pad + FOOTER.mark;
  canvas.width = Math.round(width * SCALE);
  canvas.height = Math.round(height * SCALE);
  context.scale(SCALE, SCALE);

  context.fillStyle = tokens.bg;
  context.fillRect(0, 0, width, height);

  setTitle();
  context.fillStyle = tokens.ink;
  context.textAlign = "center";
  context.textBaseline = "middle";
  lines.forEach((line, i) => context.fillText(line, width / 2, PAD + lineHeight * (i + 0.5)));

  context.drawImage(body, PAD, bodyTop, BODY.width, BODY.height);
  body.close();

  context.fillStyle = tokens.rule;
  context.fillRect(0, footerTop, width, 1);
  const middle = footerTop + 1 + FOOTER.pad + FOOTER.mark / 2;
  const markScale = FOOTER.mark / QUOD_MARK.height;
  context.fillStyle = tokens.ink;
  context.save();
  context.translate(PAD, middle - FOOTER.mark / 2);
  context.scale(markScale, markScale);
  for (const path of QUOD_MARK.paths) context.fill(new Path2D(path), "evenodd");
  context.restore();
  context.font = nameFont;
  if ("letterSpacing" in context) context.letterSpacing = `${-0.025 * FOOTER.name}px`;
  context.textAlign = "left";
  context.fillText("Quod", PAD + QUOD_MARK.width * markScale + 9, middle);
  context.font = doiFont;
  if ("letterSpacing" in context) context.letterSpacing = "0px";
  context.textAlign = "right";
  context.fillStyle = tokens.muted;
  if (doi) context.fillText(`doi:${doi}`, width - PAD, middle);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("the PNG could not be encoded"))), "image/png");
  });
}
