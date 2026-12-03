#!/usr/bin/env node
// Syncs the skill from a CLI release on npm (JIF-1562).
//
// The skill is edited only in jiffy-cli. Each @jiffylabs/jiffy-cli release on
// npm bundles it in skills/jiffy-scanner/. This script copies that folder
// from one exact release into this repository, and sets the skill's
// metadata.version in every manifest and in the README's install commands.
// The merge gate then compares the result with the same release on npm.
//
// Run from the repository root: node .github/scripts/sync-skill.mjs <version>
// The version must be exact, such as 1.2.1: a tag such as `latest` or a
// range is refused before anything is downloaded. It downloads the package
// with `npm pack` (install scripts are never run) into a temporary folder
// that is deleted afterwards. It checks everything and works out every
// change before it writes anything, so a failure leaves the repository as it
// was. Like the merge gate, it runs on macOS and Linux only, because
// execFile("npm") cannot start npm.cmd on Windows.

import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MANIFESTS, MARKETPLACE } from "./check-repo.mjs";
import { badPinsIn, EXACT_VERSION_RE, frontmatter, listFiles, pinsIn } from "./lib.mjs";
import { compareDirs, fetchPackage, NotOnNpmError, PACKAGE, SKILL_DIR } from "./merge-gate.mjs";

// The command that undoes a sync that stopped halfway.
export const RESTORE = `git checkout -- . && git clean -fd ${SKILL_DIR}`;

const VERSION_FIELD_RE = /("version"\s*:\s*")[^"\\]*(")/g;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A pin of exactly this version. The lookahead stops 1.2.1 from matching the
// start of 1.2.10 or 1.2.1-rc.1, but still matches "1.2.1." at the end of a
// sentence.
function pinRe(version) {
  return new RegExp(`${escapeRegExp(`${PACKAGE}@${version}`)}(?![0-9A-Za-z-]|\\.[0-9A-Za-z])`, "g");
}

// True when path is a real folder. lstat does not follow a symlink, so a
// symlink to a folder is not one.
function isRealDir(path) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

// The skill's metadata.version. It throws when the frontmatter cannot be read.
function skillVersion(text) {
  const fm = frontmatter(text);
  const meta = fm.metadata !== null && typeof fm.metadata === "object" ? fm.metadata : {};
  return meta.version;
}

// Checks the package's skill folder. Returns { files, version, problems }.
function checkPackageSkill(pkgSkill) {
  const problems = [];
  const files = listFiles(pkgSkill);
  const texts = new Map(); // path -> text, for the regular files only

  for (const file of files) {
    if (file.symlink) {
      problems.push(`${file.path} is a symlink`);
    } else if (!lstatSync(file.abs).isFile()) {
      problems.push(`${file.path} is not a regular file`);
    } else {
      const buf = readFileSync(file.abs);
      if (buf.includes(0x0d)) problems.push(`${file.path} has a CR byte; the skill must use LF line endings only`);
      texts.set(file.path, buf.toString("utf8"));
    }
  }
  for (const [path, text] of texts) {
    for (const bad of badPinsIn(text)) problems.push(`${path}: "${bad}" is not an exact version pin`);
  }

  const text = texts.get("SKILL.md");
  if (text === undefined) {
    if (!files.some((f) => f.path === "SKILL.md")) problems.push("SKILL.md is missing");
    return { files, problems };
  }
  let version;
  try {
    version = skillVersion(text);
  } catch (err) {
    problems.push(err.message);
    return { files, problems };
  }
  if (typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
    problems.push(`SKILL.md metadata.version is ${JSON.stringify(version)}, which is not an exact version`);
    return { files, problems };
  }
  const pins = pinsIn(text);
  if (pins.length !== 2) problems.push(`SKILL.md must have exactly 2 ${PACKAGE}@<version> pins, but it has ${pins.length}`);
  // Every pin in the skill, not only the two in SKILL.md, must be the
  // skill's own version, or check-repo.mjs fails after the sync.
  for (const [path, t] of texts) {
    for (const pin of pinsIn(t)) {
      if (pin !== version) problems.push(`${path} pins ${pin}, but SKILL.md metadata.version is ${version}`);
    }
  }
  return { files, version, problems };
}

// Works out the new text of each manifest and the README. Returns
// { writes, problems }, where writes lists only the files that change.
function planVersionChanges(repoDir, oldVersion, newVersion) {
  const writes = [];
  const problems = [];
  for (const path of [...MANIFESTS, MARKETPLACE]) {
    let text;
    try {
      text = readFileSync(join(repoDir, path), "utf8");
    } catch (err) {
      problems.push(`${path}: cannot read the file (${err.code ?? err.message})`);
      continue;
    }
    // A text replace keeps the file's formatting. JSON.stringify would
    // spread the one-line "keywords" arrays over several lines.
    const count = [...text.matchAll(VERSION_FIELD_RE)].length;
    if (count !== 1) {
      problems.push(`${path}: expected exactly one "version" field, found ${count}`);
      continue;
    }
    const next = text.replace(VERSION_FIELD_RE, (_, start, end) => `${start}${newVersion}${end}`);
    if (next !== text) writes.push({ path, text: next });
  }

  let readme;
  try {
    readme = readFileSync(join(repoDir, "README.md"), "utf8");
  } catch (err) {
    problems.push(`README.md: cannot read the file (${err.code ?? err.message})`);
  }
  if (readme !== undefined) {
    const next = readme.replaceAll(pinRe(oldVersion), `${PACKAGE}@${newVersion}`);
    if (next !== readme) writes.push({ path: "README.md", text: next });
  }
  return { writes, problems };
}

// Copies the skill from <PACKAGE>@<version> on npm into repoDir. `fetch` is
// replaceable so the tests need no network.
// Returns { ok, version, skillVersion, changed, diff, message }.
export async function syncSkill({ repoDir, version, fetch = fetchPackage }) {
  // a. Refuse a tag or a range before anything is downloaded.
  if (typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
    return {
      ok: false,
      version,
      message: `${JSON.stringify(version ?? "")} is not an exact version. Give the CLI version to sync from, such as 1.2.1. A tag such as "latest" or a range is not accepted.`,
    };
  }

  const repoSkill = join(repoDir, SKILL_DIR);
  let oldVersion;
  try {
    oldVersion = skillVersion(readFileSync(join(repoSkill, "SKILL.md"), "utf8"));
  } catch (err) {
    return { ok: false, version, message: `cannot read metadata.version from ${SKILL_DIR}/SKILL.md in ${repoDir}: ${err.code ?? err.message}` };
  }
  if (typeof oldVersion !== "string" || !oldVersion) {
    return { ok: false, version, message: `${SKILL_DIR}/SKILL.md in ${repoDir} has no metadata.version` };
  }

  const workDir = mkdtempSync(join(tmpdir(), "jiffy-sync-skill-"));
  try {
    // b. Download the release.
    let pkgDir;
    try {
      pkgDir = await fetch(version, workDir);
    } catch (err) {
      if (err instanceof NotOnNpmError) {
        return { ok: false, version, message: `${PACKAGE} ${version} is not on npm, so there is nothing to sync from.` };
      }
      return { ok: false, version, message: `could not download ${PACKAGE} ${version}: ${err.message}` };
    }

    // c. Check the package's skill.
    const pkgSkill = join(pkgDir, SKILL_DIR);
    if (!existsSync(pkgSkill)) {
      return { ok: false, version, message: `${PACKAGE} ${version} has no ${SKILL_DIR}/ folder, so there is no skill to sync from.` };
    }
    if (!isRealDir(join(pkgDir, "skills")) || !isRealDir(pkgSkill)) {
      return { ok: false, version, message: `${SKILL_DIR}/ in ${PACKAGE} ${version} is a symlink or not a folder, so it cannot be synced.` };
    }
    const pkg = checkPackageSkill(pkgSkill);
    if (pkg.problems.length) {
      return {
        ok: false,
        version,
        message: `the ${SKILL_DIR}/ folder in ${PACKAGE} ${version} cannot be synced. Nothing was changed.\n${pkg.problems.map((p) => `    - ${p}`).join("\n")}`,
      };
    }

    // d. Work out every change before writing anything. The skill folder is
    // not a git root, so compareDirs walks the disk on both sides.
    const diff = compareDirs({ root: repoSkill }, { root: pkgSkill });
    const skillChanged = diff.missing.length + diff.extra.length + diff.different.length > 0;
    const plan = planVersionChanges(repoDir, oldVersion, pkg.version);
    if (plan.problems.length) {
      return {
        ok: false,
        version,
        message: `cannot set version ${pkg.version} in this repository. Nothing was changed.\n${plan.problems.map((p) => `    - ${p}`).join("\n")}`,
      };
    }

    // e. Nothing to do.
    if (!skillChanged && plan.writes.length === 0) {
      return {
        ok: true,
        version,
        skillVersion: pkg.version,
        changed: false,
        diff,
        message: `This repository already matches ${PACKAGE} ${version} (skill version ${pkg.version}). Nothing was written.`,
      };
    }

    // f. Write. The skill folder is replaced as a whole, so a file that the
    // release no longer has is removed.
    try {
      if (skillChanged) {
        rmSync(repoSkill, { recursive: true, force: true });
        for (const file of pkg.files) {
          const to = join(repoSkill, ...file.path.split("/"));
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(file.abs, to);
        }
      }
      for (const { path, text } of plan.writes) writeFileSync(join(repoDir, path), text);
    } catch (err) {
      return {
        ok: false,
        version,
        message: `writing the sync failed halfway: ${err.message}\n    To restore this repository, run from its root: ${RESTORE}`,
      };
    }

    // g. Say what changed and what to do next.
    const lines = [
      ...diff.different.map((p) => `    updated: ${SKILL_DIR}/${p}`),
      ...diff.extra.map((p) => `    added:   ${SKILL_DIR}/${p}`),
      ...diff.missing.map((p) => `    removed: ${SKILL_DIR}/${p}`),
      ...plan.writes.map((w) => `    version: ${w.path} now says ${pkg.version}`),
    ];
    const next = [
      `    1. git add -A ${SKILL_DIR}`,
      "    2. node .github/scripts/check-repo.mjs",
      "       node --test .github/scripts/*.test.mjs",
      "       node .github/scripts/merge-gate.mjs",
      `    3. Open a pull request titled "chore(skill): sync jiffy-scanner from CLI ${version}".`,
    ];
    return {
      ok: true,
      version,
      skillVersion: pkg.version,
      changed: true,
      diff,
      message: `Synced ${SKILL_DIR}/ from ${PACKAGE} ${version} (skill version ${pkg.version}):\n${lines.join("\n")}\n\nNext steps:\n${next.join("\n")}`,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const result = await syncSkill({ repoDir: resolve("."), version: process.argv[2] });
  console.log(result.ok ? `ok    ${result.message}` : `FAIL  ${result.message}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
