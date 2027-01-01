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
import { fakeNpm, initRepo, makeFixture, REPO_ROOT, withPins } from "./fixture.mjs";
import { pinsIn } from "./lib.mjs";
import { cliVersion, NotOnNpmError, runGate, SKILL_DIR } from "./merge-gate.mjs";
import { parseCommandLine, RESTORE, syncSkill } from "./sync-skill.mjs";

const SKILL_MD = `${SKILL_DIR}/SKILL.md`;
const VERSIONED = [...MANIFESTS, MARKETPLACE, "README.md"];

// The version this repository is at, and the next patch version.
const OLD = cliVersion(REPO_ROOT);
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
const commitAll = (root) => initRepo(root, "before the sync");

describe("the sync script", () => {
  let fx;
  let extraDirs;
  beforeEach(() => {
    fx = makeFixture("jiffy-sync-skill-test-");
    extraDirs = [];
  });
  afterEach(() => {
    fx.cleanup();
    for (const dir of extraDirs) rmSync(dir, { recursive: true, force: true });
  });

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

  // From 1.3.0 on the skill has no install pins, because the user installs the
  // CLI. The 1.2.1 skill has two.
  for (const [what, before, after] of [
    ["no pins over a skill with two", [OLD, OLD], []],
    ["no pins over a skill with none", [], []],
    ["two pins over a skill with two", [OLD, OLD], [NEXT, NEXT]],
  ]) {
    test(`syncs a skill with ${what}`, async () => {
      fx.edit(SKILL_MD, (s) => withPins(s, before));
      const skillMd = withPins(bump(fx.read(SKILL_MD), OLD, NEXT), after);
      const fetch = fakeNpm(fx.root, (skill) => writeFileSync(join(skill, "SKILL.md"), skillMd));
      const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch });
      assert.equal(result.ok, true, result.message);
      assert.equal(result.skillVersion, NEXT);
      assert.equal(fx.read(SKILL_MD), skillMd);
      // The README's own two pins still move to the new version.
      assert.deepEqual(pinsIn(fx.read("README.md")), [NEXT, NEXT]);
      for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], `the "${check}" check failed`);
      const gate = await runGate({ repoDir: fx.root, fetch });
      assert.equal(gate.ok, true, gate.message);
      assert.deepEqual(fetch.calls, [NEXT, NEXT]);
    });
  }

  // Moves the fixture to NEXT with a real sync. Returns a release whose skill
  // is the fixture's skill at OLD, copied before the sync, and a snapshot of
  // the fixture from before the sync.
  async function syncedToNext() {
    const original = snapshot(fx.root, { exact: false });
    const pristine = mkdtempSync(join(tmpdir(), "jiffy-sync-skill-older-"));
    extraDirs.push(pristine);
    cpSync(join(fx.root, SKILL_DIR), join(pristine, SKILL_DIR), { recursive: true });
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: nextRelease() });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.skillVersion, NEXT);
    return { older: fakeNpm(pristine), original };
  }

  const escape = (s) => s.replaceAll(".", "\\.");

  test("refuses a release whose skill is older than the repository's", async () => {
    const { older } = await syncedToNext();
    const result = await expectFailure(
      { version: OLD, fetch: older },
      new RegExp(`skill version ${escape(OLD)} in @jiffylabs/jiffy-cli ${escape(OLD)} is older than this repository's ${escape(NEXT)}\\. Nothing was changed`),
    );
    assert.match(result.message, /run again with --allow-older/);
    assert.deepEqual(older.calls, [OLD]);
  });

  test("compares the skill's version, not the CLI version given", async () => {
    // A newer CLI release that bundles an older skill is refused too.
    const { older } = await syncedToNext();
    await expectFailure({ version: "9.9.9", fetch: older }, new RegExp(`skill version ${escape(OLD)} in @jiffylabs/jiffy-cli 9\\.9\\.9 is older than`));
  });

  test("syncs an older skill with allowOlder, and says the version goes down", async () => {
    const { older, original } = await syncedToNext();
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch: older, allowOlder: true });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true);
    assert.equal(result.skillVersion, OLD);
    assert.ok(result.message.includes(`The skill version goes down from ${NEXT} to ${OLD}, because --allow-older was given.`), result.message);
    // Every file is back as it was before the first sync.
    assert.deepEqual(snapshot(fx.root, { exact: false }), original);
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], `the "${check}" check failed`);
  });

  test("allowOlder changes nothing for a newer release", async () => {
    const result = await syncSkill({ repoDir: fx.root, version: NEXT, fetch: nextRelease(), allowOlder: true });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.skillVersion, NEXT);
    assert.doesNotMatch(result.message, /goes down/);
  });

  test("compares with the manifest's version when SKILL.md is gone after a write that failed halfway", async () => {
    // The skill folder is replaced before the manifests are written, so a
    // write that fails halfway can leave no SKILL.md, while the manifests
    // still say NEXT.
    const { older } = await syncedToNext();
    fx.remove(SKILL_MD);
    await expectFailure({ version: OLD, fetch: older }, new RegExp(`skill version ${escape(OLD)} .* is older than this repository's ${escape(NEXT)}\\.`));
  });

  test("a retry of the same release still syncs when SKILL.md is gone", async () => {
    fx.remove(SKILL_MD);
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch: fakeNpm(REPO_ROOT) });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.changed, true);
    assert.equal(fx.read(SKILL_MD), readFileSync(join(REPO_ROOT, SKILL_MD), "utf8"));
  });

  test("syncs when neither SKILL.md nor the manifest has a version to compare with", async () => {
    const { older } = await syncedToNext();
    fx.remove(SKILL_MD);
    fx.edit(".claude-plugin/plugin.json", (s) => s.replace(`"version": "${NEXT}"`, '"version": "unknown"'));
    const result = await syncSkill({ repoDir: fx.root, version: OLD, fetch: older });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.skillVersion, OLD);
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

  test("walks the package without git, and refuses a .git folder in it", async () => {
    // The package is walked, so its .git files are seen and refused. Read
    // through git, they would not show up at all, and git would read them.
    const fetch = fakeNpm(fx.root, (skill) => {
      mkdirSync(join(skill, ".git"));
      writeFileSync(join(skill, ".git", "config"), "[core]\n");
    });
    await expectFailure({ version: OLD, fetch }, /\.git is a git folder or file, which npm pack never includes/);
  });

  test("refuses a .GIT folder in the package, which works as .git on macOS and Windows", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      mkdirSync(join(skill, ".GIT"));
      writeFileSync(join(skill, ".GIT", "config"), "[core]\n");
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
      writeFileSync(path, withPins(readFileSync(path, "utf8"), [OLD, "9.9.9"]));
    });
    await expectFailure({ version: OLD, fetch }, new RegExp(`SKILL\\.md pins 9\\.9\\.9, but SKILL\\.md metadata\\.version is ${OLD.replaceAll(".", "\\.")}`));
  });

  test("fails when a pin in another skill file disagrees with metadata.version", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      writeFileSync(join(skill, "references", "extra.md"), "Run npm i -g @jiffylabs/jiffy-cli@9.9.9 first.\n");
    });
    await expectFailure({ version: OLD, fetch }, /references\/extra\.md pins 9\.9\.9/);
  });

  test("fails when a pin in SKILL.md is a tag", async () => {
    const fetch = fakeNpm(fx.root, (skill) => {
      const path = join(skill, "SKILL.md");
      writeFileSync(path, withPins(readFileSync(path, "utf8"), [OLD, OLD, "latest"]));
    });
    await expectFailure({ version: OLD, fetch }, /SKILL\.md: "@jiffylabs\/jiffy-cli@latest" is not an exact version pin/);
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

describe("the sync script's command line", () => {
  test("reads the version, with --allow-older before or after it", () => {
    assert.deepEqual(parseCommandLine(["1.2.3"]), { version: "1.2.3", allowOlder: false });
    assert.deepEqual(parseCommandLine(["1.2.3", "--allow-older"]), { version: "1.2.3", allowOlder: true });
    assert.deepEqual(parseCommandLine(["--allow-older", "1.2.3"]), { version: "1.2.3", allowOlder: true });
    // No version is left to syncSkill, which refuses it before any download.
    assert.deepEqual(parseCommandLine([]), { version: undefined, allowOlder: false });
  });

  test("refuses an unknown option", () => {
    const { error } = parseCommandLine(["1.2.3", "--force"]);
    assert.match(error, /--force/);
    assert.match(error, /usage: node \.github\/scripts\/sync-skill\.mjs <version> \[--allow-older\]/);
  });

  test("refuses more than one version", () => {
    assert.match(parseCommandLine(["1.2.3", "1.2.4"]).error, /give one version, not 2: 1\.2\.3 1\.2\.4/);
  });
});
