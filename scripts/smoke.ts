import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const archive = resolve(
  execFileSync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8" }).trim(),
);
function check(node: string, ...dependencies: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "medusa-poppy-"));
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  try {
    cpSync("consumer", cwd, { recursive: true });
    writeFileSync(join(cwd, "package.json"), '{"private":true}');
    run(
      "npm",
      "install",
      "--no-audit",
      "--ignore-scripts",
      "--no-save",
      ...dependencies,
      ...(process.env.POPPY_CORE ? [process.env.POPPY_CORE] : []),
      archive,
    );
    run(
      "tsc",
      "--types",
      "node",
      "--module",
      "NodeNext",
      "--strict",
      "--skipLibCheck",
      "--outDir",
      "build",
      "api/middlewares.ts",
      "check.ts",
    );
    run(node, "build/check.js");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

check(process.execPath, "@medusajs/framework@2.25.1", "express@5.3.0", "@types/express@5.0.6");
const node22 = process.argv[2];
if (node22) {
  // Medusa 2.18 imports ioredis from its host even when the test store runs without Redis.
  check(
    node22,
    "@medusajs/framework@2.18.0",
    "express@4.22.3",
    "@types/express@4",
    "ioredis@5.11.1",
  );
}
