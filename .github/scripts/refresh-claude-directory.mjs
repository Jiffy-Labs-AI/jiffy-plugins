#!/usr/bin/env node
// Keeps the claude-directory branch equal to a release, without .github/.
//
// Anthropic's plugin directory validates the whole branch it tracks as the
// plugin, and our CI tooling in .github/ fails that validation. So the
// directory tracks the claude-directory branch, which holds a release's files
// without .github/. Every version pushed there starts a review at Anthropic,
// so the branch moves only for a release tag, never for each merge to main.
//
// Run from the repository root:
//   node .github/scripts/refresh-claude-directory.mjs <tag>
//   node .github/scripts/refresh-claude-directory.mjs --check
//
// With a tag, such as v1.2.1, it commits the tag's tree without .github/ on
// top of the local claude-directory branch. The whole tree comes from the
// tag, so a file that the tag no longer has is removed too. It checks the tag
// first, and refuses a branch name, a range, a pre-release, a tag that does
// not exist, a tag that is not on origin/main, and a tag whose files do not
// all say the tag's version. It never pushes: it prints the commands that a
// maintainer runs after checking the commit.
//
// With --check, it compares claude-directory with the newest release tag
// without .github/, and fails when they differ. The claude-directory workflow
// runs this every day.
//
// It runs only local git commands and never uses the network. It never
// changes the working tree or the index. Like the other scripts, it runs on
// macOS and Linux.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MANIFESTS, MARKETPLACE, PLUGIN_NAME, SKILL_MD } from "./check-repo.mjs";
import { compareVersions, frontmatter, markdownSection, pinsIn } from "./lib.mjs";

export const BRANCH = "claude-directory";
const BRANCH_REF = `refs/heads/${BRANCH}`;
const REMOTE_BRANCH_REF = `refs/remotes/origin/${BRANCH}`;
const MAIN_REF = "refs/remotes/origin/main";

// The top-level folder that the directory must never see.
const LEFT_OUT = ".github";

// A release tag: v and an x.y.z version, with no pre-release part.
export const TAG_RE = /^v(\d+\.\d+\.\d+)$/;

const SCRIPT = "node .github/scripts/refresh-claude-directory.mjs";
// Makes the local branch equal to origin's. The + also replaces a local
// refresh that was never pushed: only this script writes the branch, so such
// a commit can always be made again.
const FETCH_BRANCH = `git fetch origin +${BRANCH}:${BRANCH}`;

class GitError extends Error {
  constructor(args, err) {
    const stderr = err.stderr ? err.stderr.toString().trim() : "";
    super(`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ` (${err.message})`}`);
    this.status = err.status;
  }
}

// Runs git in repoDir. Returns its output as text, or as a Buffer when
// `buffer` is true. Throws a GitError when git exits with an error.
function git(repoDir, args, { input, buffer = false } = {}) {
  try {
    return execFileSync("git", ["-C", repoDir, ...args], {
      input,
      encoding: buffer ? "buffer" : "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    throw new GitError(args, err);
  }
}

// The object that `ref` names, peeled to the given type, or null when there
// is no such ref. `git rev-parse --verify --quiet` exits 1 for a missing ref.
function resolveRef(repoDir, ref, type = "commit") {
  try {
    return git(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{${type}}`]).trim();
  } catch (err) {
    if (err.status === 1) return null;
    throw err;
  }
}

// True when commit a is commit b or an ancestor of it. Both must exist:
// `git merge-base --is-ancestor` exits 1 for "no", and with another error code
// for a missing commit.
function isAncestor(repoDir, a, b) {
  try {
    git(repoDir, ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

// The text of a file at a commit, or undefined when the commit has no such
// file.
function readAt(repoDir, commit, path) {
  try {
    return git(repoDir, ["cat-file", "blob", `${commit}:${path}`]);
  } catch {
    return undefined;
  }
}

function parseJson(text, path, problems) {
  try {
    return JSON.parse(text);
  } catch (err) {
    problems.push(`${path}: not valid JSON (${err.message})`);
    return undefined;
  }
}

// Checks that every place .github/CONTRIBUTING.md lists in "One version
// everywhere" says `version` at the commit. Returns a list of problems.
function versionProblems(repoDir, commit, version) {
  const problems = [];
  const places = []; // [where, value]
  const read = (path) => {
    const text = readAt(repoDir, commit, path);
    if (text === undefined) problems.push(`${path} is missing`);
    return text;
  };

  for (const path of MANIFESTS) {
    const text = read(path);
    const json = text === undefined ? undefined : parseJson(text, path, problems);
    if (json !== undefined) places.push([`${path} "version"`, json?.version]);
  }

  const marketText = read(MARKETPLACE);
  const market = marketText === undefined ? undefined : parseJson(marketText, MARKETPLACE, problems);
  if (market !== undefined) {
    // The entry is found by its name only. check-repo.mjs makes sure there is
    // exactly one, so a missing name is a problem, not a reason to guess.
    const entry = Array.isArray(market?.plugins) ? market.plugins.find((p) => p?.name === PLUGIN_NAME) : undefined;
    if (entry === undefined) problems.push(`${MARKETPLACE} has no plugin entry named "${PLUGIN_NAME}"`);
    else places.push([`${MARKETPLACE} "${PLUGIN_NAME}" entry "version"`, entry.version]);
  }

  const skill = read(SKILL_MD);
  if (skill !== undefined) {
    try {
      const fm = frontmatter(skill);
      const meta = fm.metadata !== null && typeof fm.metadata === "object" ? fm.metadata : {};
      places.push([`${SKILL_MD} metadata.version`, meta.version]);
    } catch (err) {
      problems.push(`${SKILL_MD}: ${err.message}`);
    }
    const pins = pinsIn(skill);
    if (pins.length !== 2) problems.push(`${SKILL_MD} must have exactly 2 install pins, but it has ${pins.length}`);
    pins.forEach((v, i) => places.push([`${SKILL_MD} install pin ${i + 1}`, v]));
  }

  const readme = read("README.md");
  if (readme !== undefined) {
    const section = markdownSection(readme, "First run");
    if (section === null) {
      problems.push('README.md has no "First run" heading');
    } else {
      const pins = pinsIn(section);
      if (pins.length !== 2) problems.push(`README.md must have exactly 2 install pins under "First run", but it has ${pins.length}`);
      pins.forEach((v, i) => places.push([`README.md "First run" pin ${i + 1}`, v]));
    }
  }

  for (const [where, value] of places) {
    if (value !== version) problems.push(`${where} is ${JSON.stringify(value ?? null)}`);
  }
  return problems;
}

// Checks a release tag. Returns { ok: true, commit, version }, or
// { ok: false, message } with the reason it cannot go to the directory.
function checkRelease(repoDir, tag) {
  const m = typeof tag === "string" ? TAG_RE.exec(tag) : null;
  if (!m) {
    return {
      ok: false,
      message: `${JSON.stringify(tag ?? "")} is not a release tag. Give one exact tag, such as v1.2.1. A branch name, a range or a pre-release is not accepted.`,
    };
  }
  const version = m[1];

  // Only refs/tags is looked up, so a branch with the same name is never used.
  const commit = resolveRef(repoDir, `refs/tags/${tag}`);
  if (!commit) {
    return { ok: false, message: `there is no tag ${tag} in this repository. Check the name, or run git fetch origin --tags.` };
  }

  // origin/main only: a local main can hold commits that never passed the
  // checks that a pull request needs.
  const main = resolveRef(repoDir, MAIN_REF);
  if (!main) {
    return { ok: false, message: `there is no origin/main here, so ${tag} cannot be checked against it. Run git fetch origin.` };
  }
  if (!isAncestor(repoDir, commit, main)) {
    return {
      ok: false,
      message: `${tag} is not on origin/main, so it has not passed the checks that every merge to main needs. Tag a commit on origin/main. If the tag's commit was merged recently, run git fetch origin.`,
    };
  }

  const problems = versionProblems(repoDir, commit, version);
  if (problems.length) {
    return {
      ok: false,
      message: `${tag} does not say ${version} in every place that .github/CONTRIBUTING.md lists:\n${problems.map((p) => `    - ${p}`).join("\n")}`,
    };
  }
  return { ok: true, commit, version };
}

// Writes the tree of `commit` without the top-level .github folder, and
// returns its hash. The entries are kept as raw bytes, so any file name
// passes through unchanged.
function releaseTree(repoDir, commit) {
  // --full-tree lists the whole tree even when git runs in a subfolder.
  const listing = git(repoDir, ["ls-tree", "--full-tree", "-z", `${commit}^{tree}`], { buffer: true });
  const kept = [];
  let start = 0;
  while (start < listing.length) {
    let end = listing.indexOf(0, start);
    if (end === -1) end = listing.length;
    const entry = listing.subarray(start, end);
    start = end + 1;
    if (entry.length === 0) continue;
    // "<mode> <type> <hash>\t<name>"
    const tab = entry.indexOf(0x09);
    const type = entry.subarray(0, tab).toString("latin1").split(" ")[1];
    const name = entry.subarray(tab + 1).toString("latin1");
    if (type === "tree" && name === LEFT_OUT) continue;
    kept.push(entry, Buffer.from([0]));
  }
  return git(repoDir, ["mktree", "-z"], { input: Buffer.concat(kept) }).trim();
}

// The files that differ between two trees or commits, as lines such as
// "    added:   README.md".
function changeLines(repoDir, from, to) {
  const out = git(repoDir, ["diff-tree", "-r", "-z", "--name-status", from, to]).split("\0");
  const lines = [];
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [status, path] = [out[i], out[i + 1]];
    if (!status) break;
    const word = status === "A" ? "added:  " : status === "D" ? "removed:" : "changed:";
    lines.push(`    ${word} ${path}`);
  }
  return lines;
}

// The worktree that has claude-directory checked out, or null.
function checkedOutAt(repoDir) {
  let worktree = null;
  for (const line of git(repoDir, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) worktree = line.slice("worktree ".length);
    else if (line === `branch ${BRANCH_REF}`) return worktree;
  }
  return null;
}

// Commits the tag's tree without .github/ on top of the local
// claude-directory branch. Returns { ok, changed, message }.
export function refreshClaudeDirectory({ repoDir, tag }) {
  const fail = (message) => ({ ok: false, changed: false, message: `${message} Nothing was changed.` });
  try {
    const release = checkRelease(repoDir, tag);
    if (!release.ok) return fail(release.message);

    const old = resolveRef(repoDir, BRANCH_REF);
    if (!old) return fail(`there is no local ${BRANCH} branch. Run ${FETCH_BRANCH}, then run this again.`);
    const worktree = checkedOutAt(repoDir);
    if (worktree !== null) {
      return fail(`${BRANCH} is checked out in ${worktree}. Moving it would leave that worktree out of step, so switch it to another branch first.`);
    }
    const remote = resolveRef(repoDir, REMOTE_BRANCH_REF);
    if (remote && !isAncestor(repoDir, remote, old)) {
      return fail(
        `the local ${BRANCH} branch does not have every commit of origin/${BRANCH}, so the push would be refused. Run ${FETCH_BRANCH}, then run this again. That command drops any refresh here that was never pushed.`,
      );
    }

    const tree = releaseTree(repoDir, release.commit);
    if (tree === resolveRef(repoDir, BRANCH_REF, "tree")) {
      const lines = [`${BRANCH} already matches ${tag} without ${LEFT_OUT}/. Nothing was written.`];
      // An earlier refresh that was never pushed: the directory does not
      // have it yet.
      if (remote && remote !== old) {
        lines.push(
          `But origin/${BRANCH} is not at it yet. Check it with git show --stat ${BRANCH}, then push it, as a maintainer with the ${BRANCH} ruleset bypass: git push origin ${BRANCH}`,
        );
      }
      return { ok: true, changed: false, message: lines.join("\n") };
    }

    const short = git(repoDir, ["rev-parse", "--short", release.commit]).trim();
    const subject = `chore(claude-directory): sync from ${tag} (${short})`;
    const next = git(repoDir, ["commit-tree", tree, "-p", old, "-m", subject]).trim();
    // Giving the old value makes git refuse the update if the branch moved
    // in the meantime.
    git(repoDir, ["update-ref", "-m", `refresh-claude-directory: sync from ${tag}`, BRANCH_REF, next, old]);

    const lines = [
      `Committed ${next.slice(0, short.length)} on ${BRANCH}: ${subject}`,
      ...changeLines(repoDir, old, next),
      "",
      "Next steps:",
      `    1. If the tag is not on GitHub yet: git push origin ${tag}`,
      `    2. Check the commit: git show --stat ${BRANCH}`,
      `    3. Push it, as a maintainer with the ${BRANCH} ruleset bypass: git push origin ${BRANCH}`,
      "",
      `To undo the commit before you push it: git update-ref ${BRANCH_REF} ${old} ${next}`,
    ];
    return { ok: true, changed: true, message: lines.join("\n") };
  } catch (err) {
    return fail(err.message);
  }
}

// Compares claude-directory with the newest release tag without .github/.
// It reads origin/claude-directory, which is what the directory sees, or the
// local branch when there is no origin/claude-directory. Returns
// { ok, changed: false, message }.
export function checkDrift({ repoDir }) {
  const fail = (message) => ({ ok: false, changed: false, message });
  try {
    const tags = git(repoDir, ["for-each-ref", "--format=%(refname:strip=2)", "refs/tags/v*"])
      .split("\n")
      .filter((name) => TAG_RE.test(name))
      .sort((a, b) => compareVersions(a.slice(1), b.slice(1)));
    if (tags.length === 0) {
      return fail(`there is no release tag such as v1.2.1 here, so there is nothing to compare ${BRANCH} with. A CI checkout needs fetch-depth: 0 to get the tags.`);
    }
    const tag = tags.at(-1);
    const release = checkRelease(repoDir, tag);
    if (!release.ok) return fail(`the newest release tag, ${tag}, cannot go to the directory: ${release.message}`);

    const remote = resolveRef(repoDir, REMOTE_BRANCH_REF);
    const [ref, name] = remote ? [REMOTE_BRANCH_REF, `origin/${BRANCH}`] : [BRANCH_REF, BRANCH];
    if (!remote && !resolveRef(repoDir, BRANCH_REF)) return fail(`there is no ${BRANCH} branch here, neither origin/${BRANCH} nor a local one.`);

    const tree = releaseTree(repoDir, release.commit);
    const current = resolveRef(repoDir, ref, "tree");
    if (tree === current) return { ok: true, changed: false, message: `${name} matches ${tag} without ${LEFT_OUT}/.` };
    return fail(
      [
        `${name} does not match ${tag} without ${LEFT_OUT}/. A refresh would make these changes:`,
        ...changeLines(repoDir, current, tree),
        `To fix it, a maintainer runs ${SCRIPT} ${tag} and pushes ${BRANCH}. See .github/CONTRIBUTING.md.`,
      ].join("\n"),
    );
  } catch (err) {
    return fail(err.message);
  }
}

const USAGE = `usage: ${SCRIPT} <tag>\n       ${SCRIPT} --check`;

// Reads the command line. Returns { tag, check }, or { error }.
export function parseCommandLine(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { check: { type: "boolean" } } });
  } catch (err) {
    // Node's message ends with a tip about "--" that does not apply here.
    return { error: `${err.message.replace(/\. To specify a positional argument.*$/s, ".")}\n${USAGE}` };
  }
  const check = parsed.values.check === true;
  const { positionals } = parsed;
  if (check && positionals.length) {
    return { error: `--check takes no tag, because it always compares with the newest release tag: ${positionals.join(" ")}\n${USAGE}` };
  }
  if (positionals.length > 1) return { error: `give one tag, not ${positionals.length}: ${positionals.join(" ")}\n${USAGE}` };
  if (!check && positionals.length === 0) return { error: `give the release tag to sync from, such as v1.2.1\n${USAGE}` };
  return { tag: positionals[0], check };
}

function main() {
  const args = parseCommandLine(process.argv.slice(2));
  if (args.error) {
    console.log(`FAIL  ${args.error}`);
    process.exit(1);
  }
  const repoDir = resolve(".");
  const result = args.check ? checkDrift({ repoDir }) : refreshClaudeDirectory({ repoDir, tag: args.tag });
  console.log(result.ok ? `ok    ${result.message}` : `FAIL  ${result.message}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
