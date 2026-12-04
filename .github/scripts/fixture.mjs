// Test helpers: copies this repository's tracked files into a temporary
// folder so a test can change one thing and check that the right check fails.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const TRACKED = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

// Returns a fixture: { root, read, write, edit, remove, cleanup }.
export function makeFixture(prefix = "jiffy-plugins-test-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  for (const path of TRACKED) {
    const to = join(root, path);
    mkdirSync(dirname(to), { recursive: true });
    try {
      copyFileSync(join(REPO_ROOT, path), to);
    } catch (err) {
      if (err.code !== "ENOENT") throw err; // deleted but not yet committed
    }
  }
  return {
    root,
    read: (path) => readFileSync(join(root, path), "utf8"),
    write(path, content) {
      const to = join(root, path);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, content);
    },
    edit(path, fn) {
      this.write(path, fn(this.read(path)));
    },
    editJson(path, fn) {
      const json = JSON.parse(this.read(path));
      fn(json);
      this.write(path, `${JSON.stringify(json, null, 2)}\n`);
    },
    remove: (path) => rmSync(join(root, path), { recursive: true, force: true }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
