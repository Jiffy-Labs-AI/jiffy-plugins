#!/usr/bin/env node
// Syncs the skill from a CLI release on npm.
//
// The skill is edited only in jiffy-cli. Each @jiffylabs/jiffy-cli release on
// npm bundles it in skills/jiffy-scanner/. This script copies that folder
// from one exact release into this repository, and sets the skill's
// metadata.version in every manifest and in the README's install commands.
// The merge gate then compares the result with the same release on npm.
//
// Run from the repository root:
//   node .github/scripts/sync-skill.mjs <version> [--allow-older]
// The version must be exact, such as 1.2.1: a tag such as `latest` or a
// range is refused before anything is downloaded. A release whose skill is
// older than the one in this repository is refused, so a typo cannot take the
// skill back by mistake. --allow-older syncs it anyway. It downloads the package
// with `npm pack` (install scripts are never run) into a temporary folder
// that is deleted afterwards. Nothing from the package is run, and git is
// never run inside it. It checks everything and works out every change
// before it writes anything, so a failed check leaves the repository as it
// was. A write that fails halfway can leave some files changed, so then it
// prints a command (RESTORE below) that restores the files it writes.
// Like the merge gate, it runs on macOS and Linux only, because
// execFile("npm") cannot start npm.cmd on Windows.

import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MANIFESTS, MARKETPLACE } from "./check-repo.mjs";
import { badPinsIn, compareVersions, EXACT_VERSION_RE, frontmatter, listFiles, pinsIn, readJson } from "./lib.mjs";
import { compareDirs, fetchPackage, NotOnNpmError, PACKAGE, SKILL_DIR } from "./merge-gate.mjs";

// The paths this script writes, relative to the repository root.
const WRITTEN = [SKILL_DIR, ...MANIFESTS, MARKETPLACE, "README.md"];

// The command that undoes a sync that stopped halfway. It touches only the
// paths this script writes, so other uncommitted work is kept.
export const RESTORE = `git checkout -- ${WRITTEN.join(" ")} && git clean -fd ${SKILL_DIR}`;

const VERSION_FIELD_RE = /("version"\s*:\s*")[^"\\]*(")/g;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A pin of exactly this version, quoted or not, as pinsIn reads it. The
// lookahead stops 1.2.1 from matching the start of 1.2.10 or 1.2.1-rc.1, but
// still matches "1.2.1." at the end of a sentence. Group 1 is the quote.
function pinRe(version) {
  return new RegExp(`${escapeRegExp(`${PACKAGE}@`)}(["']?)${escapeRegExp(version)}\\1(?![0-9A-Za-z-]|\\.[0-9A-Za-z])`, "g");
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

// The paths in WRITTEN, and the folders above them, that are symlinks in
// repoDir. A write through one of them would land outside the repository.
function symlinksOnWritePaths(repoDir) {
  const found = [];
  for (const path of WRITTEN) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const rel = parts.slice(0, i).join("/");
      let stat;
      try {
        stat = lstatSync(join(repoDir, ...parts.slice(0, i)));
      } catch {
        break; // It does not exist, so nothing below it does either.
      }
      if (stat.isSymbolicLink()) {
        if (!found.includes(rel)) found.push(rel);
        break;
      }
    }
  }
  return found;
}

// The skill's metadata.version. It throws when the frontmatter cannot be read.
function skillVersion(text) {
  const fm = frontmatter(text);
  const meta = fm.metadata !== null && typeof fm.metadata === "object" ? fm.metadata : {};
  return meta.version;
}

// The manifest the guard falls back on when SKILL.md gives no version.
const FALLBACK_MANIFEST = ".claude-plugin/plugin.json";

// The skill version of repoDir: SKILL.md's metadata.version, or, when that
// cannot be read, the "version" in FALLBACK_MANIFEST. A write that fails
// halfway can leave the skill folder without SKILL.md, but the manifests are
// written last, so they still hold the version from before. Returns undefined
// when neither is an exact version. Then there is nothing to protect.
function repoSkillVersion(repoDir) {
  const exact = (v) => (typeof v === "string" && EXACT_VERSION_RE.test(v) ? v : undefined);
  try {
    const version = exact(skillVersion(readFileSync(join(repoDir, SKILL_DIR, "SKILL.md"), "utf8")));
    if (version !== undefined) return version;
  } catch {
    // Fall back on the manifest.
  }
  try {
    return exact(readJson(join(repoDir, FALLBACK_MANIFEST)).version);
  } catch {
    return undefined;
  }
}

// Checks the package's skill folder. Returns { files, version, problems }.
function checkPackageSkill(pkgSkill) {
  const problems = [];
  // The package came from outside, so git is never run in it.
  const files = listFiles(pkgSkill, "", { git: false });
  const texts = new Map(); // path -> text, for the regular files only
  const gitEntries = new Set();

  for (const file of files) {
    const parts = file.path.split("/");
    // Compared in lower case, because macOS and Windows disks ignore letter
    // case, so a .GIT folder there works as .git.
    const git = parts.findIndex((p) => p.toLowerCase() === ".git");
    if (git !== -1) {
      gitEntries.add(parts.slice(0, git + 1).join("/"));
    } else if (file.symlink) {
      problems.push(`${file.path} is a symlink`);
    } else if (!lstatSync(file.abs).isFile()) {
      problems.push(`${file.path} is not a regular file`);
    } else {
      const buf = readFileSync(file.abs);
      if (buf.includes(0x0d)) problems.push(`${file.path} has a CR byte; the skill must use LF line endings only`);
      texts.set(file.path, buf.toString("utf8"));
    }
  }
  for (const entry of gitEntries) problems.push(`${entry} is a git folder or file, which npm pack never includes`);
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
function planVersionChanges(repoDir, newVersion) {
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
    // check-repo.mjs wants every exact pin in the README at the skill's
    // version. So each pin that is at another version is set, whatever that
    // version is: it may not be the skill's old version, for example after a
    // sync that stopped halfway.
    let next = readme;
    for (const pin of new Set(pinsIn(readme))) {
      if (pin !== newVersion) next = next.replaceAll(pinRe(pin), (_, quote) => `${PACKAGE}@${quote}${newVersion}${quote}`);
    }
    if (next !== readme) writes.push({ path: "README.md", text: next });
  }
  return { writes, problems };
}

// Copies the skill from <PACKAGE>@<version> on npm into repoDir. It refuses a
// release whose skill is older than repoDir's, unless allowOlder is true.
// `fetch` is replaceable so the tests need no network.
// Returns { ok, version, skillVersion, changed, diff, message }.
export async function syncSkill({ repoDir, version, fetch = fetchPackage, allowOlder = false }) {
  // a. Refuse a tag or a range before anything is downloaded.
  if (typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
    return {
      ok: false,
      version,
      message: `${JSON.stringify(version ?? "")} is not an exact version. Give the CLI version to sync from, such as 1.2.1. A tag such as "latest" or a range is not accepted.`,
    };
  }

  // Refuse a symlink where this script writes. Otherwise a write or the
  // removal of the skill folder could change files outside the repository.
  const links = symlinksOnWritePaths(repoDir);
  if (links.length) {
    return {
      ok: false,
      version,
      message: `cannot sync into ${repoDir}, because these paths are symlinks, so the sync would write outside the repository: ${links.join(", ")}. Nothing was changed.`,
    };
  }

  const repoSkill = join(repoDir, SKILL_DIR);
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

    // d. Refuse an older skill. The skill's own version is compared, not the
    // CLI version given, because a later CLI release can bundle an older skill.
    const repoVersion = repoSkillVersion(repoDir);
    const older = repoVersion !== undefined && compareVersions(pkg.version, repoVersion) < 0;
    if (older && !allowOlder) {
      return {
        ok: false,
        version,
        message: `skill version ${pkg.version} in ${PACKAGE} ${version} is older than this repository's ${repoVersion}. Nothing was changed. To sync an older skill on purpose, run again with --allow-older.`,
      };
    }

    // e. Work out every change before writing anything. The repository's
    // skill is listed the way the merge gate lists it: from the git index in
    // a git checkout, so a file that git ignores, such as .DS_Store, is not a
    // change.
    const repoFiles = listFiles(repoDir, SKILL_DIR);
    const diff = compareDirs({ files: repoFiles }, { files: pkg.files });
    const skillChanged = diff.missing.length + diff.extra.length + diff.different.length > 0;
    // Replacing the skill folder also removes the files on disk that the list
    // above leaves out, so they are reported too.
    const listed = new Set(repoFiles.map((f) => f.path));
    const untracked = listFiles(repoSkill, "", { git: false })
      .map((f) => f.path)
      .filter((p) => !listed.has(p));
    const plan = planVersionChanges(repoDir, pkg.version);
    if (plan.problems.length) {
      return {
        ok: false,
        version,
        message: `cannot set version ${pkg.version} in this repository. Nothing was changed.\n${plan.problems.map((p) => `    - ${p}`).join("\n")}`,
      };
    }

    // f. Nothing to do.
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

    // g. Write. The skill folder is replaced as a whole, so a file that the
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
        message: [
          `writing the sync failed halfway: ${err.message}`,
          `    To restore the files this script writes, run from the repository root: ${RESTORE}`,
          "    That command also discards any unstaged change you had made to those files.",
        ].join("\n"),
      };
    }

    // h. Say what changed and what to do next.
    const lines = [
      ...diff.different.map((p) => `    updated: ${SKILL_DIR}/${p}`),
      ...diff.extra.map((p) => `    added:   ${SKILL_DIR}/${p}`),
      ...diff.missing.map((p) => `    removed: ${SKILL_DIR}/${p}`),
      ...(skillChanged ? untracked.map((p) => `    removed: ${SKILL_DIR}/${p} (git did not track it)`) : []),
      ...plan.writes.map((w) => `    version: ${w.path} now says ${pkg.version}`),
      ...(older ? [`    The skill version goes down from ${repoVersion} to ${pkg.version}, because --allow-older was given.`] : []),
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

const USAGE = "usage: node .github/scripts/sync-skill.mjs <version> [--allow-older]";

// Reads the command line. Returns { version, allowOlder }, or { error } when
// it has an unknown option or more than one version.
export function parseCommandLine(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { "allow-older": { type: "boolean" } } });
  } catch (err) {
    // Node's message ends with a tip about "--" that does not apply here.
    return { error: `${err.message.replace(/\. To specify a positional argument.*$/s, ".")}\n${USAGE}` };
  }
  if (parsed.positionals.length > 1) {
    return { error: `give one version, not ${parsed.positionals.length}: ${parsed.positionals.join(" ")}\n${USAGE}` };
  }
  return { version: parsed.positionals[0], allowOlder: parsed.values["allow-older"] === true };
}

async function main() {
  const args = parseCommandLine(process.argv.slice(2));
  if (args.error) {
    console.log(`FAIL  ${args.error}`);
    process.exit(1);
  }
  const result = await syncSkill({ repoDir: resolve("."), version: args.version, allowOlder: args.allowOlder });
  console.log(result.ok ? `ok    ${result.message}` : `FAIL  ${result.message}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
