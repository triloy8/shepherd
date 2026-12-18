import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

test("every deployment default matches the documented Codex schema baseline", async () => {
  const root = path.resolve(import.meta.dir, "..");
  const read = (file: string) => readFile(path.join(root, file), "utf8");
  const [matrix, bootstrap] = await Promise.all([
    read(".docs/codex-parity-matrix.md"), read("deploy/bootstrap.sh"),
  ]);
  const version = matrix.match(/Codex version: `codex-cli ([\d.]+)`/)?.[1];
  expect(version).toBeDefined();
  expect(bootstrap.match(/CODEX_VERSION:-([\d.]+)/)?.[1]).toBe(version);
});
