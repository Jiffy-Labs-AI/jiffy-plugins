// Tests for the sync script. They never touch the network: `fetch` is
// replaced with fakeNpm, which builds a fake unpacked npm package from the
// fixture's skill and lets a test change it. A sync that fails a check must
// leave the fixture exactly as it was, so every such test compares every
// file before and after. A write that fails halfway is tested on its own, at
// the end.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { MANIFESTS, MARKETPLACE, runChecks } from "./check-repo.mjs";
import { fakeNpm, makeFixture, plantGitCommand, REPO_ROOT } from "./fixture.mjs";
import { NotOnNpmError, pinnedVersion, runGate, SKILL_DIR } from "./merge-gate.mjs";
import { RESTORE, syncSkill } from "./sync-skill.mjs";

const SKILL_MD = `${SKILL_DIR}/SKILL.md`;
const VERSIONED = [...MANIFESTS, MARKETPLACE, "README.md"];

// The version this repository is at, and the next patch version.
const OLD = pinnedVersion(REPO_ROOT);
const NEXT = OLD.replace(/^(\d+)\.(\d+)\.(\d+).*$/, (_, major, minor, patch) => `${major}.${minor}.${Number(patch) + 1}`);

// Sets a new version in a SKILL.md text: metadata.version and every pin.
function bump(text, from, to) {
  return text
    .replace(`version: "${from}"`, `version: "${to}"`)
    .replaceAll(`@jiffylabs/jiffy-cli@${from}`, `@jiffylabs/jiffy-cli@${to}`);
}

// Every file and folder under root, except .git. Each file is recorded by a
// hash of its bytes. With `exact`, its inode and change time are recorded
// too, so a file that was written again with the same bytes still shows up.
function snapshot(root, { exact = true } = {}) {
  const out = {};
  const visit = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = join(dir, entry.name);
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      const stat = lstatSync(abs, { bigint: true });
      const extra = exact ? ` ino=${stat.ino} mtime=${stat.mtimeNs}` : "";
      if (entry.isDirectory()) {
        out[path] = `folder${extra}`;
        visit(abs, path);
      } else {
        const bytes = entry.isSymbolicLink() ? readlinkSync(abs) : readFileSync(abs);
        out[path] = `${createHash("sha256").update(bytes).digest("hex")}${extra}`;
      }
    }
  };
  visit(root, "");
  return out;
}

// Turns root into a git repository and commits every file in it.
function commitAll(root) {
  const git = (...args) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      stdio: "ignore",
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "before the sync");
}

describe("the sync script", () => {
  let fx;
  beforeEach(() => {
    fx = makeFixture("jiffy-sync-skill-test-");
  });
  afterEach(() => fx.cleanup());

  // Runs a sync that must fail, and checks that it changed nothing.
  async function expectFailure(args, pattern) {
    const before = snapshot(fx.root);
    const result = await syncSkill({ repoDir: fx.root, ...args });
    assert.equal(result.ok, false, "the sync should have failed");
    assert.match(result.message, pattern);
    assert.deepEqual(snapshot(fx.root), before, "a failed sync must not change any file");
    return result;
  }

  // A fake release at NEXT that changes SKILL.md, drops one file and adds
  // another. It writes the same result every time, so the merge gate can use
  // the same fake after the sync. It is built from the skill in `from`, which
  // is the fixture unless a test says otherwise. Like npm pack, it leaves out
  // a .DS_Store.
  function nextRelease(from = fx.root) {
    const skillMd = `${bump(fx.read(SKILL_MD), OLD, NEXT)}\nA line that the new release added.\n`;
    return fakeNpm(from, (skill) => {
      writeFileSync(join(skill, "SKILL.md"), skillMd);
      rmSync(join(skill, "references", "sources.md"), { force: true });
      writeFileSync(join(skill, "references", "new.md"), "A file that the new release added.\n");
      rmSync(join(skill, ".DS_Store"), { force: true });
    });
  }

  test("copies a new release's skill and sets its version everywhere", async () => {
    const before = Object.fromEntries(VERSIONED.map((p) => [p, fx.read(p)]));
    const fetch = nextRelease();
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true);
    assert.equal(result.skillVersion, NEXT);
    assert.deepEqual(result.diff, { missing: ["references/sources.md"], extra: ["references/new.md"], different: ["SKILL.md"] });

    // The skill folder is now the release's folder.
    assert.match(fx.read(SKILL_MD), /A line that the new release added\./);
    assert.equal(existsSync(join(fx.root, SKILL_DIR, "references", "sources.md")), false);
    assert.equal(fx.read(`${SKILL_DIR}/references/new.md`), "A file that the new release added.\n");

    // Only the version changed in each manifest, so its formatting is kept.
    for (const path of [...MANIFESTS, MARKETPLACE]) {
      assert.equal(fx.read(path), before[path].replace(`"version": "${OLD}"`, `"version": "${NEXT}"`), path);
      assert.notEqual(fx.read(path), before[path], path);
    }
    assert.notEqual(fx.read("README.md"), before["README.md"]);
    assert.equal(fx.read("README.md"), before["README.md"].replaceAll(`@jiffylabs/jiffy-cli@${OLD}`, `@jiffylabs/jiffy-cli@${NEXT}`));

    assert.match(result.message, /git add -A skills\/jiffy-scanner/);
    assert.ok(result.message.includes(`chore(skill): sync jiffy-scanner from CLI ${NEXT}`), result.message);

    // The result passes every repository check and the merge gate.
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], `the "${check}" check failed`);
    const gate = await runGate({ repoDir: fx.root, fetch });
    assert.equal(gate.ok, true, gate.message);
    assert.deepEqual(fetch.calls, [NEXT, NEXT]);
  });

  test("writes nothing when the repository already matches the release", async () => {
    const before = snapshot(fx.root);
    const fetch = fakeNpm(fx.root);
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, false);
    assert.match(result.message, /already matches/);
    assert.deepEqual(fetch.calls, [OLD]);
    assert.deepEqual(snapshot(fx.root), before);
  });

  test("a later release that bundles the same skill unchanged already matches", async () => {
    // The versions stay at the skill's own version, which is what the merge
    // gate downloads.
    const before = snapshot(fx.root);
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: fakeNpm(fx.root) });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, false);
    assert.equal(result.skillVersion, OLD);
    assert.match(result.message, /already matches/);
    assert.deepEqual(snapshot(fx.root), before);
  });

  test("sets README pins that are not at the skill's version", async () => {
    // This happens after a sync that stopped halfway: the new SKILL.md is in
    // place, but README.md still pins an older version.
    const expected = fx.read("README.md");
    fx.edit("README.md", (s) => s.replaceAll(`@jiffylabs/jiffy-cli@${OLD}`, "@jiffylabs/jiffy-cli@0.9.0"));
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch: fakeNpm(fx.root) });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true, result.message);
    assert.equal(fx.read("README.md"), expected);
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], `the "${check}" check failed`);
  });

  test("sets each README pin as a whole, so a pin of x.y.1 never changes the start of x.y.10", async () => {
    const line = (a, b, c) => `\nOlder notes: @jiffylabs/jiffy-cli@${a}, @jiffylabs/jiffy-cli@${b} and @jiffylabs/jiffy-cli@"${c}".\n`;
    const readme = fx.read("README.md");
    fx.write("README.md", `${readme}${line(`${OLD}0`, `${OLD}-rc.1`, OLD)}`);
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: nextRelease() });
    assert.equal(result.ok, true, result.message);
    const synced = readme.replaceAll(`@jiffylabs/jiffy-cli@${OLD}`, `@jiffylabs/jiffy-cli@${NEXT}`);
    assert.equal(fx.read("README.md"), `${synced}${line(NEXT, NEXT, NEXT)}`);
  });

  test("a file that git ignores in the skill folder is not a change, as in the merge gate", async () => {
    commitAll(fx.root);
    fx.write(`${SKILL_DIR}/.DS_Store`, "Finder data\n");
    // npm pack always leaves out .DS_Store, so a release never has one.
    const release = () => fakeNpm(fx.root, (skill) => rmSync(join(skill, ".DS_Store")));
    const before = snapshot(fx.root);
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch: release() });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, false, result.message);
    assert.deepEqual(snapshot(fx.root), before);
    const gate = await runGate({ repoDir: fx.root, fetch: release() });
    assert.equal(gate.ok, true, gate.message);
  });

  test("says so when replacing the skill folder removes a file that git does not track", async () => {
    commitAll(fx.root);
    fx.write(`${SKILL_DIR}/.DS_Store`, "Finder data\n");
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: nextRelease() });
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.diff, { missing: ["references/sources.md"], extra: ["references/new.md"], different: ["SKILL.md"] });
    assert.ok(result.message.includes(`removed: ${SKILL_DIR}/.DS_Store (git did not track it)`), result.message);
    assert.equal(existsSync(join(fx.root, SKILL_DIR, ".DS_Store")), false);
  });

  test("removes the download folder after a failure and after a sync", async () => {
    const workDirs = [];
    const recording = (fetch) => async (version, workDir) => {
      workDirs.push(workDir);
      return fetch(version, workDir);
    };
    const noSkillMd = fakeNpm(fx.root, (skill) => rmSync(join(skill, "SKILL.md")));
    const failed = await syncSkill({ repoDir: fx.root, version: OLD, fetch: recording(noSkillMd) });
    assert.equal(failed.ok, false, failed.message);
    const synced = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: recording(nextRelease()) });
    assert.equal(synced.ok, true, synced.message);
    assert.equal(workDirs.length, 2);
    for (const dir of workDirs) assert.equal(existsSync(dir), false, `${dir} was not removed`);
  });

  for (const spec of ["latest", "next", "^1.2.0", "~1.2.1", ">=1.2.0", "1.2", "1", "v1.2.1", "1.2.1 || 2.0.0", "", undefined]) {
    test(`refuses ${JSON.stringify(spec) ?? "no version"} before any download`, async () => {
      const fetch = fakeNpm(fx.root);
      await expectFailure({ version: spec, fetch }, /is not an exact version/);
      assert.deepEqual(fetch.calls, []);
    });
  }

  test("fails when the version is not on npm", async () => {
    const fetch = async (version) => {
      throw new NotOnNpmError(version);
    };
    await expectFailure({ version: "9.9.9", fetch }, /@jiffylabs\/jiffy-cli 9\.9\.9 is not on npm/);
  });

  test("fails with a clear message when the download fails", async () => {
    const fetch = async () => {
      throw new Error("getaddrinfo ENOTFOUND registry.npmjs.org");
    };
    await expectFailure({ version: NEXT, fetch }, /could not download .*ENOTFOUND/);
  });

  test("fails when the package has no skill folder", async () => {
    const fetch = fakeNpm(fx.root, (skill) => rmSync(skill, { recursive: true }));
    await expectFailure({ version: OLD, fetch }, /has no skills\/jiffy-scanner\/ folder/);
  });

  test("fails when the package's skill folder is a symlink", async () => {
    const fetch = fakeNpm(fx.root, (skill, pkg) => {
      renameSync(skill, join(pkg, "elsewhere"));
      symlinkSync(join(pkg, "elsewhere"), skill);
    });
    await expectFailure({ version: OLD, fetch }, /is a symlink or not a folder/);
  });

  test("never runs git inside the package, and refuses a .git folder in it", async () => {
    const marker = `${fx.root}-git-ran`; // outside the fixture
    try {
      const fetch = fakeNpm(fx.root, (skill) => plantGitCommand(skill, marker));
      await expectFailure({ version: OLD, fetch }, /\.git is a git folder or file, which npm pack never includes/);
      assert.equal(existsSync(marker), false, "git ran a command from the package's .git/config");
    } finally {
      rmSync(marker, { force: true });
    }
  });

  test("refuses a .GIT folder in the package, which works as .git on macOS and Windows", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      mkdirSync(join(skill, ".GIT"));
      writeFileSync(join(skill, ".GIT", "config"), "[core]\n\tfsmonitor = ./run-me.sh\n");
    });
    await expectFailure({ version: OLD, fetch }, /\.GIT is a git folder or file, which npm pack never includes/);
  });

  for (const path of ["skills", SKILL_DIR, ".claude-plugin", "README.md"]) {
    test(`refuses to write through a symlink at ${path}`, async () => {
      const outside = mkdtempSync(join(tmpdir(), "jiffy-sync-skill-outside-"));
      try {
        // The release is built from a copy of the skill, made before the swap.
        const pristine = join(outside, "pristine");
        cpSync(join(fx.root, SKILL_DIR), join(pristine, SKILL_DIR), { recursive: true });
        const fetch = nextRelease(pristine);

        // Move the real path out of the fixture and leave a symlink to it.
        const target = join(outside, "target", path);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(join(fx.root, path), target);
        symlinkSync(target, join(fx.root, path));

        const before = snapshot(join(outside, "target"));
        await expectFailure({ version: NEXT, fetch }, new RegExp(`symlinks, so the sync would write outside the repository: ${path.replaceAll(".", "\\.")}\\. Nothing was changed`));
        assert.deepEqual(snapshot(join(outside, "target")), before, "the sync changed files outside the repository");
        assert.deepEqual(fetch.calls, [], "the sync downloaded the release before it refused");
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  }

  test("fails when the package's skill has no SKILL.md", async () => {
    const fetch = fakeNpm(fx.root, (skill) => rmSync(join(skill, "SKILL.md")));
    await expectFailure({ version: OLD, fetch }, /SKILL\.md is missing/);
  });

  test("fails when the package's skill has a symlink", async () => {
    const fetch = fakeNpm(fx.root, (skill) => symlinkSync("../SKILL.md", join(skill, "references", "link.md")));
    await expectFailure({ version: OLD, fetch }, /references\/link\.md is a symlink/);
  });

  test("fails when the package's skill has a CR byte", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      const path = join(skill, "references", "security.md");
      writeFileSync(path, readFileSync(path, "utf8").replaceAll("\n", "\r\n"));
    });
    await expectFailure({ version: OLD, fetch }, /references\/security\.md has a CR byte/);
  });

  test("fails when a pin disagrees with metadata.version", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      const path = join(skill, "SKILL.md");
      writeFileSync(path, readFileSync(path, "utf8").replace(`@jiffylabs/jiffy-cli@${OLD}`, "@jiffylabs/jiffy-cli@9.9.9"));
    });
    await expectFailure({ version: OLD, fetch }, new RegExp(`SKILL\\.md pins 9\\.9\\.9, but SKILL\\.md metadata\\.version is ${OLD.replaceAll(".", "\\.")}`));
  });

  test("fails when a pin in another skill file disagrees with metadata.version", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      writeFileSync(join(skill, "references", "extra.md"), "Run npm i -g @jiffylabs/jiffy-cli@9.9.9 first.\n");
    });
    await expectFailure({ version: OLD, fetch }, /references\/extra\.md pins 9\.9\.9/);
  });

  test("fails when SKILL.md does not have exactly two pins", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      const path = join(skill, "SKILL.md");
      writeFileSync(path, readFileSync(path, "utf8").replace(`pnpm add -g @jiffylabs/jiffy-cli@${OLD}`, "pnpm add -g jiffy"));
    });
    await expectFailure({ version: OLD, fetch }, /exactly 2 @jiffylabs\/jiffy-cli@<version> pins, but it has 1/);
  });

  test("fails when metadata.version is not an exact version", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      const path = join(skill, "SKILL.md");
      writeFileSync(path, readFileSync(path, "utf8").replace(`version: "${OLD}"`, 'version: "latest"'));
    });
    await expectFailure({ version: OLD, fetch }, /metadata\.version is "latest", which is not an exact version/);
  });

  test("fails when the package's skill has a pin that is a tag", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      writeFileSync(join(skill, "references", "extra.md"), "Run npm i -g @jiffylabs/jiffy-cli@latest first.\n");
    });
    await expectFailure({ version: OLD, fetch }, /"@jiffylabs\/jiffy-cli@latest" is not an exact version pin/);
  });

  test("fails before writing when a manifest has more than one version field", async () => {
    fx.edit("gemini-extension.json", (s) => s.replace('"name": "jiffy",', '"name": "jiffy",\n  "settings": { "version": "1" },'));
    await expectFailure({ version: NEXT, fetch: nextRelease() }, /gemini-extension\.json: expected exactly one "version" field, found 2/);
  });

  test(
    "a write that fails halfway prints a command that restores the repository",
    { skip: process.getuid?.() === 0 ? "root can write to a read-only file" : false },
    async () => {
      commitAll(fx.root);
      // A change that has nothing to do with the sync and is not committed
      // yet. The restore command must keep it.
      fx.edit(".github/CONTRIBUTING.md", (s) => `${s}\nA change that is not committed yet.\n`);
      const before = snapshot(fx.root, { exact: false });

      // README.md is written last, after the skill folder and the manifests.
      chmodSync(join(fx.root, "README.md"), 0o444);
      const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: nextRelease() });
      assert.equal(result.ok, false);
      assert.ok(result.message.includes(RESTORE), result.message);
      assert.notDeepEqual(snapshot(fx.root, { exact: false }), before);

      execFileSync("sh", ["-c", RESTORE], { cwd: fx.root, stdio: "ignore" });
      assert.deepEqual(snapshot(fx.root, { exact: false }), before);
    },
  );
});
