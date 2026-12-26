import { formatIssue } from "../core/csv.js";
import { checkCrate, type Report } from "../core/validate.js";

export function printReport({ ok, errors, summary }: Report): void {
  if (ok) {
    const { tables, rows, files, graphs } = summary;
    console.log(`check passed: ${tables} tables, ${rows} rows, ${files} other files, ${graphs} graphs`);
    return;
  }
  for (const error of errors) console.error(`error  ${formatIssue(error)}`);
  console.error(`check failed: ${errors.length} problem${errors.length === 1 ? "" : "s"}`);
}

export function check(dir: string, { json }: { json?: boolean }): number {
  const report = checkCrate(dir);
  if (json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  return report.ok ? 0 : 1;
}
