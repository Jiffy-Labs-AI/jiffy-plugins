// Test helpers. makeFixture copies this repository's tracked files into a
// temporary folder so a test can change one thing and check that the right
// check fails. fakeNpm stands in for the npm download, so the tests of the
// merge gate and the sync script never touch the network.

import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE, SKILL_DIR } from "./merge-gate.mjs";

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

// Returns a SKILL.md text that pins exactly the given CLI versions, in order,
// one install command for each. The pins that the text already has are taken
// out first. So a test gets the pins it needs whatever skill this repository
// holds: the 1.2.1 skill has two pins, and from 1.3.0 on it has none.
export function withPins(text, versions) {
  const commands = versions.map((v, i) => `${i % 2 ? "pnpm add -g" : "npm install -g --ignore-scripts"} ${PACKAGE}@${v}\n`);
  return `${text.replace(/@jiffylabs\/jiffy-cli@\d[0-9A-Za-z.-]*/g, "the CLI")}\n${commands.join("")}`;
}

// Runs git in root and returns what it prints. The settings keep a
// developer's own git setup out of the tests: a commit or tag is never
// signed, and no hook runs.
export function git(root, ...args) {
  return execFileSync(
    "git",
    [
      "-C", root,
      "-c", "user.name=t", "-c", "user.email=t@example.com",
      "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false",
      "-c", "maintenance.auto=false", "-c", "core.hooksPath=/dev/null",
      ...args,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

// Turns root into a git repository on a branch named main, and commits every
// file in it. The branch is named here, because a plain `git init` names it
// master on most systems. The name and email are also set in the
// repository's own config, for git commands that a script under test runs.
export function initRepo(root, message = "before the test") {
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.com");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
}

// Returns a fetch function that copies the fixture's skill into a fake
// unpacked package, then lets `change` edit that package's skill folder.
// It records each version it is asked for in `fetch.calls`.
export function fakeNpm(repoDir, change = () => {}) {
  const calls = [];
  const fetch = async (version, workDir) => {
    calls.push(version);
    const pkg = join(workDir, "package");
    const skill = join(pkg, SKILL_DIR);
    mkdirSync(skill, { recursive: true });
    cpSync(join(repoDir, SKILL_DIR), skill, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: PACKAGE, version }));
    change(skill, pkg);
    return pkg;
  };
  fetch.calls = calls;
  return fetch;
}
