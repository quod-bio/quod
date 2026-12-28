// All terminal styling lives here: ANSI only, no dependencies. Without a TTY, with NO_COLOR or
// TERM=dumb, and for machine-readable commands, every command prints plain text.

export type Color = "lime" | "rose" | "amber" | "bold" | "dim";

/** [truecolor, 16-colour] SGR parameters. Primary ink is the terminal's own foreground, in bold. */
const SGR: Record<Color, [string, string]> = {
  lime: ["38;2;197;248;42", "92"], // #C5F82A
  rose: ["38;2;235;77;116", "31"], // #EB4D74
  amber: ["38;2;255;158;69", "33"],
  bold: ["1", "1"],
  dim: ["2", "2"],
};

const MARKS = { ok: ["✓", "lime"], fail: ["✗", "rose"], warn: ["⚠", "amber"] } as const;

let plainOnly = false;
/** For `mcp` and `--json`, whose output is read by programs. */
export const forcePlain = () => void (plainOnly = true);

/** Whether to decorate output to `stream`. A piped stdout makes stderr plain too. */
export function styled(stream: NodeJS.WriteStream = process.stdout): boolean {
  const { NO_COLOR, TERM } = process.env;
  return !plainOnly && !NO_COLOR && TERM !== "dumb" && !!process.stdout.isTTY && !!stream.isTTY;
}

const truecolor = (stream: NodeJS.WriteStream) =>
  /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? "") || (stream.getColorDepth?.() ?? 4) >= 24;

export function paint(color: Color, text: string, stream: NodeJS.WriteStream = process.stdout): string {
  return styled(stream) && text ? `\x1b[${SGR[color][truecolor(stream) ? 0 : 1]}m${text}\x1b[0m` : text;
}

export function mark(kind: keyof typeof MARKS, stream: NodeJS.WriteStream = process.stdout): string {
  const [symbol, color] = MARKS[kind];
  return paint(color, symbol, stream);
}

/** A warning on stderr. Plain output keeps the `label` column it has always had. */
export function warn(text: string, label = "warning"): void {
  const prefix = styled(process.stderr)
    ? `${mark("warn", process.stderr)} ${label === "warning" ? "" : `${label}  `}`
    : `${label}  `;
  console.error(`${prefix}${text}`);
}

/** An error on stderr, as `plain` when undecorated. */
export function fail(text: string, plain = text): void {
  console.error(styled(process.stderr) ? `${mark("fail", process.stderr)} ${text}` : plain);
}

/** Indented `label  value` lines with the values in one column. */
export function fields(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `  ${paint("dim", label.padEnd(width))}  ${value}`).join("\n");
}

/** Saved sign-in, as `localAuth` reads it. */
export type Auth = { handle?: string } | undefined;

// The Quod mark, rasterised to half blocks, beside a block wordmark.
const LOGO = ["███   ███", " ███▄███ ", "█████████", "▄▄█████▄▄", "▀▀█████▀▀", "   ███   "];
const WORDMARK = ["█▀▀█  █  █  █▀▀█  █▀▀▄", "█  █  █  █  █  █  █  █", "▀▀█▄  ▀▀▀▀  ▀▀▀▀  ▀▀▀ "];

export const BANNER_WIDTH = 66;
/** Columns left for text once the border, margin, logo and gap are taken. */
const TEXT_WIDTH = BANNER_WIDTH - 2 - 2 - LOGO[0]!.length - 4;

const clip = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, width - 1)}…`);

function authLines(auth: Auth): string[] {
  if (!auth) return ["Signed out · local commands work offline", "(run quod-bio login to publish to quod.bio)"];
  return [clip(auth.handle ? `Signed in as @${auth.handle}` : "Signed in", TEXT_WIDTH)];
}

export function banner(version: string, auth: Auth): string {
  const [status, hint = ""] = authLines(auth);
  const text: [string, Color][] = [
    ...WORDMARK.map((line): [string, Color] => [line, "bold"]),
    [`v${version} · quod.bio`, "dim"],
    [status!, auth ? "lime" : "amber"],
    [hint, "dim"],
  ];
  const corner = paint("lime", "+");
  const edge = `${corner}${paint("dim", "-".repeat(BANNER_WIDTH - 2))}${corner}`;
  const side = paint("dim", "|");
  const body = LOGO.map((logo, i) => {
    const [line, color] = text[i]!;
    return `${side}  ${paint("lime", logo)}    ${paint(color, line)}${" ".repeat(TEXT_WIDTH - line.length)}${side}`;
  });
  return [edge, ...body, edge].join("\n");
}

export function prefix(version: string, command: string): string {
  return `${paint("lime", "+")} ${paint("bold", "Quod")} ${paint("dim", `v${version} · ${command}`)}`;
}

/**
 * Printed before a command runs, only on a terminal: the framed banner for the bare command, help
 * and `init`, and one line for the rest. A terminal too narrow for the frame gets the line and status.
 */
export function header(version: string, command: string | undefined, auth: () => Auth): void {
  if (!styled()) return;
  if (command !== undefined && command !== "init") console.log(prefix(version, command));
  else if ((process.stdout.columns || BANNER_WIDTH) >= BANNER_WIDTH) console.log(banner(version, auth()));
  else console.log([prefix(version, command ?? "help"), ...authLines(auth())].join("\n"));
}
