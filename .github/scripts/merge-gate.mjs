#!/usr/bin/env node
// The npm merge gate for jiffy-plugins.
//
// The skill's metadata.version in SKILL.md is the version of the CLI release
// that first bundles it. From CLI 1.2.1, `jiffy setup` and `jiffy audit`
// treat any difference between this skill and the copy the CLI bundles at the
// same version as a modified skill. So a skill change may merge only when that
// exact version is on npm and its skills/jiffy-scanner/ folder matches this
// one file for file. The skill is edited in jiffy-cli, and sync-skill.mjs
// copies it here from npm.
//
// The gate compares files with the npm package, not with jiffy-cli's
// repository: jiffy-cli is private, and the npm package is what users get.
//
// Run from the repository root: node .github/scripts/merge-gate.mjs
// It downloads the package with `npm pack` (install scripts are never run)
// and unpacks it into a temporary folder that is deleted afterwards.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { badPinsIn, EXACT_VERSION_RE, listFiles, pinsIn, skillVersion } from "./lib.mjs";

const run = promisify(execFile);

export const PACKAGE = "@jiffylabs/jiffy-cli";
export const SKILL_DIR = "skills/jiffy-scanner";
export const REGISTRY = "https://registry.npmjs.org/";

export class NotOnNpmError extends Error {
  constructor(version) {
    super(`${PACKAGE} ${version} is not on npm`);
    this.version = version;
  }
}

// The CLI version that first bundles the skill: SKILL.md's metadata.version.
// SKILL.md does not need any install pin, but each one it has must be exactly
// this version.
export function cliVersion(repoDir) {
  const path = `${SKILL_DIR}/SKILL.md`;
  const text = readFileSync(join(repoDir, path), "utf8");
  const version = skillVersion(text);
  if (typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
    throw new Error(`${path} metadata.version is ${JSON.stringify(version ?? null)}, which is not an exact version`);
  }
  const bad = badPinsIn(text);
  if (bad.length) throw new Error(`${path} has a pin that is not an exact version: ${bad.join(", ")}`);
  const other = [...new Set(pinsIn(text))].filter((v) => v !== version);
  if (other.length) throw new Error(`${path} pins ${other.join(", ")}, but its metadata.version is ${version}`);
  return version;
}

// Downloads <PACKAGE>@<version> from the public npm registry and unpacks it
// into workDir. Returns the path of the unpacked "package" folder. `exec`
// runs a command; the tests replace it to feed in npm's real output.
export async function fetchPackage(version, workDir, exec = run) {
  const spec = `${PACKAGE}@${version}`;
  let stdout;
  try {
    // Both registry flags are needed to ignore a mirror set in a local
    // .npmrc: for @jiffylabs packages, npm uses a scoped
    // "@jiffylabs:registry" setting ahead of --registry.
    //
    // `npm view` is not used, because it exits 0 with no output for a
    // version that does not exist.
    ({ stdout } = await exec(
      "npm",
      ["pack", spec, `--registry=${REGISTRY}`, `--@jiffylabs:registry=${REGISTRY}`, "--pack-destination", workDir, "--json", "--ignore-scripts"],
      { cwd: workDir, maxBuffer: 16 * 1024 * 1024 },
    ));
  } catch (err) {
    const output = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
    if (/\bE404\b|\bETARGET\b/.test(output)) throw new NotOnNpmError(version);
    if (err.code === "ENOENT") throw new Error("npm was not found on PATH");
    throw new Error(`npm pack ${spec} failed: ${output.trim().split("\n").slice(-5).join(" ") || err.message}`);
  }

  let tarball;
  try {
    // npm 10 prints an array of packages; npm 11 and later print an object
    // keyed by package name.
    const start = stdout.search(/[[{]/);
    const json = JSON.parse(stdout.slice(start));
    const entry = Array.isArray(json) ? json[0] : Object.values(json)[0];
    if (typeof entry?.filename !== "string") throw new Error("no filename");
    tarball = join(workDir, entry.filename);
  } catch {
    throw new Error(`npm pack ${spec} printed output this script could not read: ${stdout.slice(0, 200)}`);
  }

  // Refuse an archive with any entry outside package/ before unpacking it.
  // Also refuse a .git entry anywhere: npm pack never includes one, and git
  // would run commands that its config names. The names are compared in
  // lower case, because macOS and Windows disks ignore letter case, so a
  // .GIT folder there works as .git.
  const { stdout: listing } = await exec("tar", ["-tzf", tarball], { maxBuffer: 16 * 1024 * 1024 });
  for (const entry of listing.split("\n").filter(Boolean)) {
    const parts = entry.split("/");
    if (parts[0] !== "package" || entry.startsWith("/") || parts.includes("..") || parts.some((p) => p.toLowerCase() === ".git")) {
      throw new Error(`the ${spec} archive has an unexpected entry: ${entry}`);
    }
  }
  const dest = join(workDir, "unpacked");
  mkdirSync(dest, { recursive: true });
  await exec("tar", ["-xzf", tarball, "-C", dest, "--no-same-owner"]);
  return join(dest, "package");
}

// Compares two folders file by file: same relative paths and same bytes.
// Returns lists of paths that are missing from b, extra in b, or different.
export function compareDirs(a, b) {
  const listA = a.files ?? listFiles(a.root, a.sub);
  const listB = b.files ?? listFiles(b.root, b.sub);
  const mapA = new Map(listA.map((f) => [f.path, f]));
  const mapB = new Map(listB.map((f) => [f.path, f]));
  const missing = [];
  const extra = [];
  const different = [];
  for (const [path, fa] of mapA) {
    const fb = mapB.get(path);
    if (!fb) missing.push(path);
    else if (fa.symlink || fb.symlink || fa.submodule || fb.submodule) different.push(path);
    else if (!readFileSync(fa.abs).equals(readFileSync(fb.abs))) different.push(path);
  }
  for (const path of mapB.keys()) if (!mapA.has(path)) extra.push(path);
  return { missing, extra, different };
}

// Runs the gate. `fetch` is replaceable so the tests need no network.
// Returns { ok, version, message, diff }.
export async function runGate({ repoDir, fetch = fetchPackage }) {
  let version;
  try {
    version = cliVersion(repoDir);
  } catch (err) {
    return { ok: false, message: err.message };
  }

  const workDir = mkdtempSync(join(tmpdir(), "jiffy-merge-gate-"));
  try {
    let pkgDir;
    try {
      pkgDir = await fetch(version, workDir);
    } catch (err) {
      if (err instanceof NotOnNpmError) {
        return {
          ok: false,
          version,
          message:
            `${PACKAGE} ${version} is not on npm. If that release is about to be published, re-run this check once it is on npm. ` +
            "Otherwise, edit the skill in jiffy-cli, not here, and copy it from a published CLI release with: node .github/scripts/sync-skill.mjs <version>",
        };
      }
      return { ok: false, version, message: `could not download ${PACKAGE} ${version}: ${err.message}` };
    }

    const pkgSkill = join(pkgDir, SKILL_DIR);
    if (!existsSync(pkgSkill)) {
      return { ok: false, version, message: `${PACKAGE} ${version} has no ${SKILL_DIR}/ folder, so it cannot be the release that bundles this skill.` };
    }

    // Git is never run in the package: a .git folder in it could name a
    // command for git to run. A .git folder there shows up as extra files.
    const diff = compareDirs({ root: repoDir, sub: SKILL_DIR }, { files: listFiles(pkgSkill, "", { git: false }) });
    const ok = !diff.missing.length && !diff.extra.length && !diff.different.length;
    const lines = [
      ...diff.missing.map((p) => `    missing from the package: ${p}`),
      ...diff.extra.map((p) => `    only in the package:      ${p}`),
      ...diff.different.map((p) => `    different content:        ${p}`),
    ];
    return {
      ok,
      version,
      diff,
      message: ok
        ? `${SKILL_DIR}/ matches ${PACKAGE} ${version} on npm file for file.`
        : `${SKILL_DIR}/ does not match ${PACKAGE} ${version} on npm:\n${lines.join("\n")}`,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const repoDir = resolve(process.argv[2] ?? ".");
  const result = await runGate({ repoDir });
  console.log(result.ok ? `ok    ${result.message}` : `FAIL  ${result.message}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
