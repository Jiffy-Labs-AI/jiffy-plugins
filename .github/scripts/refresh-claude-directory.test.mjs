// Tests for refresh-claude-directory.mjs. Each test builds its own git
// repository from a copy of this one, with a main branch, an origin/main ref,
// a release tag and a claude-directory branch made the way the real one was
// made: the release's files with .github/ removed. Nothing depends on this
// checkout's own tags or branches, because CI checks out only one commit.
//
// A refusal must change nothing, so every refusal test compares all refs and
// the working tree before and after, and checks the refusal's own message.
// Each refusal fixture passes every other rule, so a test fails when the rule
// it covers is taken out.

import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { MANIFESTS, MARKETPLACE, SKILL_MD } from "./check-repo.mjs";
import { git, initRepo, makeFixture, withPins } from "./fixture.mjs";
import { cliVersion } from "./merge-gate.mjs";
import { checkDrift, parseCommandLine, refreshClaudeDirectory } from "./refresh-claude-directory.mjs";

// Every file that holds the version, as .github/CONTRIBUTING.md lists them.
const VERSIONED = [...MANIFESTS, MARKETPLACE, SKILL_MD, "README.md"];

describe("the claude-directory refresh", () => {
  let fx;
  let OLD;
  let NEXT;
  const g = (...args) => git(fx.root, ...args);
  const rev = (ref) => g("rev-parse", ref).trim();

  // Sets the version in every place, the way a skill sync does.
  function setVersion(from, to) {
    for (const path of VERSIONED) fx.edit(path, (s) => s.replaceAll(from, to));
  }

  // Commits the working tree on main, moves origin/main to it and tags it.
  // Pass { push: false } to leave origin/main where it was.
  function release(tag, message, { push = true } = {}) {
    g("add", "-A");
    g("commit", "-q", "-m", message);
    if (push) g("update-ref", "refs/remotes/origin/main", "HEAD");
    if (tag) g("tag", tag);
  }

  // A new release at NEXT that also changes one file and removes another.
  function nextRelease(options) {
    setVersion(OLD, NEXT);
    fx.edit("SECURITY.md", (s) => `${s}\nA line that the new release added.\n`);
    fx.remove(`${SKILL_MD.replace("SKILL.md", "references/sources.md")}`);
    release(`v${NEXT}`, `release ${NEXT}`, options);
  }

  // Everything a refresh could change: every ref, the checked-out branch,
  // the index and the working tree.
  function state() {
    return [
      g("for-each-ref", "--format=%(refname) %(objectname)"),
      g("symbolic-ref", "-q", "HEAD"),
      g("ls-files", "-s"),
      g("status", "--porcelain", "-uall"),
    ].join("\n--\n");
  }

  function expectRefusal(tag, pattern) {
    const before = state();
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag });
    assert.equal(result.ok, false, `the refresh should have been refused:\n${result.message}`);
    assert.match(result.message, pattern);
    assert.match(result.message, /Nothing was changed\.$/);
    assert.equal(state(), before, "a refused refresh must not change anything");
    return result;
  }

  // Runs --check, which must never change anything.
  function drift() {
    const before = state();
    const result = checkDrift({ repoDir: fx.root });
    assert.equal(state(), before, "--check must not change anything");
    return result;
  }

  // The names of the files in a commit or tree.
  const filesIn = (ref) => g("ls-tree", "-r", "--name-only", ref).split("\n").filter(Boolean);

  beforeEach(() => {
    fx = makeFixture("jiffy-refresh-test-");
    OLD = cliVersion(fx.root);
    NEXT = OLD.replace(/^(\d+)\.(\d+)\.(\d+)$/, (_, major, minor, patch) => `${major}.${minor}.${Number(patch) + 1}`);
    initRepo(fx.root, `release ${OLD}`);
    g("update-ref", "refs/remotes/origin/main", "HEAD");
    g("tag", `v${OLD}`);
    // The way the real branch was made: the release with .github/ removed.
    g("switch", "-q", "-c", "claude-directory");
    g("rm", "-r", "-q", ".github");
    g("commit", "-q", "-m", "chore(directory): plugin files only");
    g("switch", "-q", "main");
    g("update-ref", "refs/remotes/origin/claude-directory", "claude-directory");
  });
  afterEach(() => fx.cleanup());

  test("the test repository is on a branch named main", () => {
    assert.equal(g("symbolic-ref", "HEAD").trim(), "refs/heads/main");
  });

  test("commits a new release on claude-directory, without .github/", () => {
    nextRelease();
    const old = rev("claude-directory");
    const main = state().split("\n--\n").slice(1);
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true);

    // One commit on top of the old branch, with the agreed message.
    const short = g("rev-parse", "--short", `v${NEXT}`).trim();
    assert.equal(rev("claude-directory^"), old);
    assert.equal(g("log", "-1", "--format=%B", "claude-directory").trim(), `chore(claude-directory): sync from v${NEXT} (${short})`);
    assert.equal(g("reflog", "-1", "--format=%gs", "claude-directory").trim(), `refresh-claude-directory: sync from v${NEXT}`);

    // Its files are the tag's files without .github/, byte for byte.
    const expected = filesIn(`v${NEXT}`).filter((p) => !p.startsWith(".github/"));
    assert.ok(filesIn(`v${NEXT}`).some((p) => p.startsWith(".github/")), "the tag should have .github/ files");
    assert.deepEqual(filesIn("claude-directory"), expected);
    assert.equal(g("diff", "--name-only", `v${NEXT}`, "claude-directory", "--", ".", ":!.github"), "");

    // main, the index and the working tree are as they were.
    assert.deepEqual(state().split("\n--\n").slice(1), main);

    // It lists the changes and the next steps, and never pushes.
    assert.match(result.message, /changed: SECURITY\.md/);
    assert.match(result.message, /git show --stat claude-directory/);
    assert.match(result.message, /git push origin claude-directory/);
    assert.ok(result.message.includes(`git update-ref refs/heads/claude-directory ${old} ${rev("claude-directory")}`), result.message);
    assert.equal(rev("refs/remotes/origin/claude-directory"), old);
  });

  test("removes a file that the tag no longer has", () => {
    const gone = SKILL_MD.replace("SKILL.md", "references/sources.md");
    assert.ok(filesIn("claude-directory").includes(gone));
    nextRelease();
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
    assert.equal(result.ok, true, result.message);
    assert.ok(!filesIn("claude-directory").includes(gone), `${gone} should be gone`);
    assert.ok(result.message.includes(`removed: ${gone}`), result.message);
  });

  test("gives the same result when run from a subfolder", () => {
    nextRelease();
    const result = refreshClaudeDirectory({ repoDir: join(fx.root, "skills"), tag: `v${NEXT}` });
    assert.equal(result.ok, true, result.message);
    const expected = filesIn(`v${NEXT}`).filter((p) => !p.startsWith(".github/"));
    assert.deepEqual(filesIn("claude-directory"), expected);
    g("update-ref", "refs/remotes/origin/claude-directory", "claude-directory");
    const check = checkDrift({ repoDir: join(fx.root, ".github") });
    assert.equal(check.ok, true, check.message);
  });

  test("works when there is no origin/claude-directory", () => {
    nextRelease();
    g("update-ref", "-d", "refs/remotes/origin/claude-directory");
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true);
    assert.equal(g("diff", "--name-only", `v${NEXT}`, "claude-directory", "--", ".", ":!.github"), "");
  });

  test("says the push is still needed when an earlier refresh was never pushed", () => {
    nextRelease();
    assert.equal(refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` }).changed, true);
    const again = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
    assert.equal(again.ok, true, again.message);
    assert.equal(again.changed, false);
    assert.match(again.message, /origin\/claude-directory is not at it yet\..*git push origin claude-directory/);
    g("update-ref", "refs/remotes/origin/claude-directory", "claude-directory");
    assert.doesNotMatch(refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` }).message, /not at it yet/);
  });

  test("changes nothing when claude-directory already matches the tag", () => {
    const before = state();
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${OLD}` });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, false);
    assert.match(result.message, /already matches/);
    assert.equal(state(), before);
  });

  test("a second refresh with the same tag changes nothing", () => {
    nextRelease();
    assert.equal(refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` }).changed, true);
    const before = state();
    const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
    assert.equal(result.changed, false, result.message);
    assert.equal(state(), before);
  });

  // The tag name
  for (const tag of ["main", "1.2.3", "v1.2", "v1.2.3-rc.1", "v^1.2.3", "v1.2.3..v1.2.4", ""]) {
    test(`refuses ${JSON.stringify(tag)}, which is not a release tag`, () => {
      expectRefusal(tag, /is not a release tag/);
    });
  }

  test("refuses a branch that is named like a tag, when there is no such tag", () => {
    // Everything about this branch would pass, except that it is not a tag.
    setVersion(OLD, NEXT);
    release(null, `release ${NEXT}`);
    g("branch", `v${NEXT}`);
    expectRefusal(`v${NEXT}`, new RegExp(`there is no tag v${NEXT.replaceAll(".", "\\.")} in this repository`));
  });

  test("refuses a tag that does not exist", () => {
    expectRefusal("v9.9.9", /there is no tag v9\.9\.9 in this repository/);
  });

  // The tag must be on origin/main
  test("refuses a tag that is only on a local main", () => {
    nextRelease({ push: false });
    expectRefusal(`v${NEXT}`, /is not on origin\/main/);
  });

  test("refuses a tag on a branch that was never merged", () => {
    g("switch", "-q", "-c", "side");
    nextRelease({ push: false });
    g("switch", "-q", "main");
    expectRefusal(`v${NEXT}`, /is not on origin\/main/);
  });

  test("refuses when there is no origin/main", () => {
    g("update-ref", "-d", "refs/remotes/origin/main");
    expectRefusal(`v${OLD}`, /there is no origin\/main here/);
  });

  // The versions at the tag
  const mismatches = [
    ["a manifest", "gemini-extension.json", (s, from, to) => s.replace(`"version": "${to}"`, `"version": "${from}"`), /gemini-extension\.json "version" is "OLD"/],
    ["the marketplace entry", MARKETPLACE, (s, from, to) => s.replace(`"version": "${to}"`, `"version": "${from}"`), /marketplace\.json "jiffy" entry "version" is "OLD"/],
    ["SKILL.md metadata.version", SKILL_MD, (s, from, to) => s.replace(`version: "${to}"`, `version: "${from}"`), /SKILL\.md metadata\.version is "OLD"/],
    ["a SKILL.md install pin", SKILL_MD, (s, from, to) => withPins(s, [to, from]), /SKILL\.md install pin 2 is "OLD"/],
    ["a README install pin", "README.md", (s, from, to) => s.replace(`pnpm add -g @jiffylabs/jiffy-cli@${to}`, `pnpm add -g @jiffylabs/jiffy-cli@${from}`), /README\.md "First run" pin 2 is "OLD"/],
  ];
  for (const [what, path, undo, pattern] of mismatches) {
    test(`refuses a tag whose ${what} says another version`, () => {
      setVersion(OLD, NEXT);
      const before = fx.read(path);
      fx.edit(path, (s) => undo(s, OLD, NEXT));
      assert.notEqual(fx.read(path), before, "the test should change the file");
      release(`v${NEXT}`, `release ${NEXT}`);
      expectRefusal(`v${NEXT}`, new RegExp(pattern.source.replace("OLD", OLD.replaceAll(".", "\\."))));
    });
  }

  test("refuses a tag whose files all say another version, and lists every place", () => {
    fx.edit(SKILL_MD, (s) => withPins(s, [OLD, OLD]));
    release(`v${NEXT}`, `release ${NEXT}`);
    const { message } = expectRefusal(`v${NEXT}`, new RegExp(`v${NEXT.replaceAll(".", "\\.")} does not say`));
    // 4 manifests, the marketplace entry, metadata.version, 2 SKILL.md pins
    // and 2 README pins.
    assert.equal((message.match(/^ {4}- /gm) ?? []).length, 10, message);
  });

  for (const count of [0, 1, 2, 3]) {
    test(`accepts a tag whose SKILL.md has ${count} install pins at the tag's version`, () => {
      setVersion(OLD, NEXT);
      fx.edit(SKILL_MD, (s) => withPins(s, Array(count).fill(NEXT)));
      release(`v${NEXT}`, `release ${NEXT}`);
      const result = refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` });
      assert.equal(result.ok, true, result.message);
      assert.equal(result.changed, true);
    });
  }

  test("refuses a tag whose SKILL.md has an @latest install pin", () => {
    setVersion(OLD, NEXT);
    fx.edit(SKILL_MD, (s) => withPins(s, [NEXT, NEXT, "latest"]));
    release(`v${NEXT}`, `release ${NEXT}`);
    expectRefusal(`v${NEXT}`, /SKILL\.md: "@jiffylabs\/jiffy-cli@latest" is not an exact version pin/);
  });

  test('refuses a tag whose README has a third install pin under "First run"', () => {
    setVersion(OLD, NEXT);
    fx.edit("README.md", (s) => s.replace("```sh\nnpm install -g", `\`\`\`sh\nyarn global add @jiffylabs/jiffy-cli@${NEXT}\nnpm install -g`));
    release(`v${NEXT}`, `release ${NEXT}`);
    expectRefusal(`v${NEXT}`, /README\.md must have exactly 2 install pins under "First run", but it has 3/);
  });

  test('refuses a tag whose marketplace has no entry named "jiffy"', () => {
    setVersion(OLD, NEXT);
    fx.editJson(MARKETPLACE, (j) => {
      j.plugins[0].name = "jiffy-old";
    });
    release(`v${NEXT}`, `release ${NEXT}`);
    expectRefusal(`v${NEXT}`, /has no plugin entry named "jiffy"/);
  });

  test('refuses a tag whose README has no "First run" heading', () => {
    setVersion(OLD, NEXT);
    fx.edit("README.md", (s) => s.replace("## First run", "## Getting started"));
    release(`v${NEXT}`, `release ${NEXT}`);
    expectRefusal(`v${NEXT}`, /README\.md has no "First run" heading/);
  });

  test("refuses a tag that has no README.md", () => {
    setVersion(OLD, NEXT);
    fx.remove("README.md");
    release(`v${NEXT}`, `release ${NEXT}`);
    expectRefusal(`v${NEXT}`, /README\.md is missing/);
  });

  // The local claude-directory branch
  test("refuses when there is no local claude-directory branch", () => {
    nextRelease();
    g("branch", "-D", "-q", "claude-directory");
    expectRefusal(`v${NEXT}`, /there is no local claude-directory branch\. Run git fetch origin \+claude-directory:claude-directory/);
  });

  test("refuses when claude-directory is checked out here", () => {
    nextRelease();
    g("switch", "-q", "claude-directory");
    expectRefusal(`v${NEXT}`, /claude-directory is checked out in /);
  });

  test("refuses when claude-directory is checked out in another worktree", () => {
    nextRelease();
    const other = `${fx.root}-worktree`;
    g("worktree", "add", "-q", other, "claude-directory");
    try {
      expectRefusal(`v${NEXT}`, /claude-directory is checked out in .*-worktree/);
    } finally {
      g("worktree", "remove", "--force", other);
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("refuses when the local claude-directory is behind origin/claude-directory", () => {
    nextRelease();
    // Someone else pushed a commit that this clone has not fetched.
    const tree = g("rev-parse", "claude-directory^{tree}").trim();
    const pushed = g("commit-tree", tree, "-p", "claude-directory", "-m", "pushed elsewhere").trim();
    g("update-ref", "refs/remotes/origin/claude-directory", pushed);
    expectRefusal(`v${NEXT}`, /does not have every commit of origin\/claude-directory, so the push would be refused\. Run git fetch origin \+claude-directory:claude-directory/);
  });

  // --check
  describe("--check", () => {
    test("passes when claude-directory matches the newest tag", () => {
      const result = drift();
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, new RegExp(`origin/claude-directory matches v${OLD.replaceAll(".", "\\.")}`));
    });

    test("fails when a newer tag has not reached origin/claude-directory, and passes after the push", () => {
      nextRelease();
      const before = drift();
      assert.equal(before.ok, false, before.message);
      assert.match(before.message, new RegExp(`origin/claude-directory does not match v${NEXT.replaceAll(".", "\\.")}`));
      assert.match(before.message, /changed: SECURITY\.md/);
      assert.match(before.message, /removed: skills\/jiffy-scanner\/references\/sources\.md/);

      assert.equal(refreshClaudeDirectory({ repoDir: fx.root, tag: `v${NEXT}` }).ok, true);
      // Only a push changes what the directory sees.
      assert.equal(drift().ok, false);
      g("update-ref", "refs/remotes/origin/claude-directory", "claude-directory");
      const after = drift();
      assert.equal(after.ok, true, after.message);
    });

    test("picks the newest tag by version, so v1.10.0 wins over v1.9.0", () => {
      setVersion(OLD, "1.10.0");
      release("v1.10.0", "release 1.10.0");
      // v1.9.0 is made later and sorts after v1.10.0 as text.
      setVersion("1.10.0", "1.9.0");
      release("v1.9.0", "release 1.9.0");
      assert.equal(refreshClaudeDirectory({ repoDir: fx.root, tag: "v1.10.0" }).ok, true);
      g("update-ref", "refs/remotes/origin/claude-directory", "claude-directory");
      const result = drift();
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /matches v1\.10\.0/);
    });

    test("ignores tags that are not release tags", () => {
      g("tag", "v99.0.0-rc.1");
      g("tag", "vnext");
      g("tag", "v100");
      const result = drift();
      assert.equal(result.ok, true, result.message);
    });

    test("fails when there is no release tag", () => {
      g("tag", "-d", `v${OLD}`);
      const result = drift();
      assert.equal(result.ok, false);
      assert.match(result.message, /there is no release tag/);
    });

    test("fails with the reason when the newest tag cannot go to the directory", () => {
      nextRelease({ push: false });
      const result = drift();
      assert.equal(result.ok, false);
      assert.match(result.message, new RegExp(`the newest release tag, v${NEXT.replaceAll(".", "\\.")}, cannot go to the directory: .*is not on origin/main`));
    });

    test("uses the local branch when there is no origin/claude-directory", () => {
      g("update-ref", "-d", "refs/remotes/origin/claude-directory");
      const same = drift();
      assert.equal(same.ok, true, same.message);
      assert.match(same.message, /^claude-directory matches/);
      nextRelease();
      const differs = drift();
      assert.equal(differs.ok, false);
      assert.match(differs.message, /^claude-directory does not match/);
    });
  });
});

describe("the refresh script's command line", () => {
  test("reads a tag, or --check", () => {
    assert.deepEqual(parseCommandLine(["v1.2.3"]), { tag: "v1.2.3", check: false });
    assert.deepEqual(parseCommandLine(["--check"]), { tag: undefined, check: true });
  });

  test("refuses no tag at all", () => {
    assert.match(parseCommandLine([]).error, /give the release tag to sync from/);
  });

  test("refuses two tags", () => {
    assert.match(parseCommandLine(["v1.2.3", "v1.2.4"]).error, /give one tag, not 2/);
  });

  test("refuses a tag together with --check", () => {
    assert.match(parseCommandLine(["--check", "v1.2.3"]).error, /--check takes no tag/);
  });

  test("refuses an unknown option", () => {
    const { error } = parseCommandLine(["v1.2.3", "--push"]);
    assert.match(error, /--push/);
    assert.match(error, /usage: node \.github\/scripts\/refresh-claude-directory\.mjs <tag>/);
  });
});
