// Asserts that the npm package, the Python package and the changelog name the same version.
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { version } = JSON.parse(read("package.json"));
// The [project] table runs until the next line that opens a table.
const project = read("python/pyproject.toml").split(/^\[project\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
const python = /^version\s*=\s*"([^"]+)"/m.exec(project)?.[1];
const changelog = /^## \[(\d[^\]]*)\]/m.exec(read("CHANGELOG.md"))?.[1];

const wrong = Object.entries({ "python/pyproject.toml": python, "CHANGELOG.md (newest entry)": changelog })
  .filter(([, found]) => found !== version);
for (const [file, found] of wrong) console.error(`${file} has ${found ?? "no version"}; package.json has ${version}`);
if (wrong.length) process.exit(1);
console.log(`version ${version} matches in package.json, python/pyproject.toml and CHANGELOG.md`);
