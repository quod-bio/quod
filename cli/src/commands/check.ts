import { loadCrate } from "../core/crate.js";
import { formatIssue } from "../core/csv.js";
import { checkRemote } from "../core/remote.js";
import { fail, mark, paint, styled, warn } from "../core/ui.js";
import { validateCrate, type Report } from "../core/validate.js";

export function printWarnings({ warnings }: Report): void {
  for (const warning of warnings) warn(formatIssue(warning));
}

export function printReport(report: Report): void {
  const { ok, errors, summary } = report;
  printWarnings(report);
  if (ok) {
    const { tables, rows, files, graphs } = summary;
    const counts = `${tables} tables, ${rows} rows, ${files} other files, ${graphs} graphs`;
    console.log(styled() ? `${mark("ok")} check passed  ${paint("dim", counts)}` : `check passed: ${counts}`);
    return;
  }
  const failed = `check failed: ${errors.length} problem${errors.length === 1 ? "" : "s"}`;
  if (!styled(process.stderr)) {
    for (const error of errors) console.error(`error  ${formatIssue(error)}`);
    console.error(failed);
    return;
  }
  // Where each problem is, in one column, then what it is.
  const places = errors.map(({ file, row, column }) =>
    [file, row === undefined ? "" : `row ${row}`, column === undefined ? "" : `column "${column}"`].filter(Boolean).join(", "));
  const width = Math.min(48, Math.max(...places.map((place) => place.length)));
  errors.forEach((error, i) => fail(`${paint("bold", places[i]!.padEnd(width), process.stderr)}  ${error.message}`));
  console.error(`\n${paint("rose", failed, process.stderr)}\n${paint("dim", "Fix these, then run quod-bio check again.", process.stderr)}`);
}

export interface CheckOptions {
  json?: boolean;
  "verify-remote"?: boolean;
  "verify-sha256"?: boolean;
}

/** Offline unless `--verify-remote` asks for the files in quod:fullData to be compared with their hosts. */
export async function check(dir: string, options: CheckOptions): Promise<number> {
  if (options["verify-sha256"] && !options["verify-remote"]) throw new Error("--verify-sha256 needs --verify-remote");
  const loaded = loadCrate(dir);
  const report = validateCrate(loaded);
  if (options["verify-remote"] && report.ok) {
    const remote = await checkRemote(loaded, { sha256: options["verify-sha256"] });
    report.errors.push(...remote.errors);
    report.warnings.push(...remote.warnings);
    report.ok = report.errors.length === 0;
  } else if (options["verify-remote"]) {
    report.warnings.push({ file: "ro-crate-metadata.json", message: "remote files were not verified; fix the errors first" });
  }
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  return report.ok ? 0 : 1;
}
