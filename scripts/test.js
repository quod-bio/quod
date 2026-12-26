// Runs every cli/test/**/*.test.ts. Node 20 cannot expand the glob itself.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const files = readdirSync("cli/test", { recursive: true })
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => join("cli/test", file));
const { status } = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files], { stdio: "inherit" });
process.exitCode = status ?? 1;
