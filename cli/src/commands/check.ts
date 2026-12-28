import { formatIssue } from "../core/csv.js";
import { checkCrate, type Report } from "../core/validate.js";
import { fail, mark, paint, styled } from "../core/ui.js";

export function printReport({ ok, errors, summary }: Report): void {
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

export function check(dir: string, { json }: { json?: boolean }): number {
  const report = checkCrate(dir);
  if (json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  return report.ok ? 0 : 1;
}
