// Tests for the merge gate. They never touch the network. Most tests replace
// `fetch` with a function that builds a fake unpacked npm package. The tests
// under "fetchPackage" go one level deeper: they replace only the npm command,
// feed in npm's real output and let the real code read it and unpack a real
// tarball.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { promisify } from "node:util";
import { cliVersion, compareDirs, fetchPackage, runGate, SKILL_DIR } from "./merge-gate.mjs";
import { fakeNpm, makeFixture, withPins } from "./fixture.mjs";

const run = promisify(execFile);

describe("the merge gate", () => {
  let fx;
  beforeEach(() => {
    fx = makeFixture("jiffy-merge-gate-test-");
  });
  afterEach(() => fx.cleanup());

  test("passes when the skill's version is on npm and its skill matches file for file", async () => {
    const fetch = fakeNpm(fx.root);
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(fetch.calls, [cliVersion(fx.root)]);
    assert.match(result.message, /matches .* file for file/);
  });

  test("fails when a file's content differs", async () => {
    const fetch = fakeNpm(fx.root, (skill) => writeFileSync(join(skill, "SKILL.md"), "changed\n"));
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false);
    assert.deepEqual(result.diff.different, ["SKILL.md"]);
    assert.match(result.message, /different content: +SKILL\.md/);
  });

  test("fails when the package is missing a file", async () => {
    const fetch = fakeNpm(fx.root, (skill) => rmSync(join(skill, "agents"), { recursive: true }));
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false);
    assert.deepEqual(result.diff.missing, ["agents/openai.yaml"]);
  });

  test("fails when the package has an extra file", async () => {
    const fetch = fakeNpm(fx.root, (skill) => writeFileSync(join(skill, "references", "extra.md"), "x\n"));
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false);
    assert.deepEqual(result.diff.extra, ["references/extra.md"]);
  });

  test("fails when the package has no skill folder", async () => {
    const fetch = fakeNpm(fx.root, (skill) => rmSync(skill, { recursive: true }));
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false);
    assert.match(result.message, /has no skills\/jiffy-scanner\/ folder/);
  });

  test("fails with a clear message when the download fails", async () => {
    const fetch = async () => {
      throw new Error("getaddrinfo ENOTFOUND registry.npmjs.org");
    };
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false);
    assert.match(result.message, /could not download .*ENOTFOUND/);
  });

  // The CLI version comes from metadata.version, not from the install pins.
  const skillMd = `${SKILL_DIR}/SKILL.md`;
  const setVersion = (version) => fx.edit(skillMd, (s) => s.replace(/version: "[^"]+"/, `version: "${version}"`));

  for (const pins of [[], ["4.5.6", "4.5.6"]]) {
    test(`downloads the version in metadata.version when SKILL.md has ${pins.length} pins`, async () => {
      setVersion("4.5.6");
      fx.edit(skillMd, (s) => withPins(s, pins));
      const fetch = fakeNpm(fx.root);
      const result = await runGate({ repoDir: fx.root, fetch });
      assert.equal(result.ok, true, result.message);
      assert.equal(result.version, "4.5.6");
      assert.deepEqual(fetch.calls, ["4.5.6"]);
    });
  }

  // Each of these fails before anything is downloaded.
  async function expectNoDownload(pattern) {
    const fetch = fakeNpm(fx.root);
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false, result.message);
    assert.match(result.message, pattern);
    assert.deepEqual(fetch.calls, []);
  }

  test("fails when one SKILL.md pin is not at metadata.version", async () => {
    setVersion("4.5.6");
    fx.edit(skillMd, (s) => withPins(s, ["4.5.6", "9.9.9"]));
    await expectNoDownload(/SKILL\.md pins 9\.9\.9, but its metadata\.version is 4\.5\.6/);
  });

  test("fails when every SKILL.md pin agrees, but not with metadata.version", async () => {
    setVersion("4.5.6");
    fx.edit(skillMd, (s) => withPins(s, ["9.9.9", "9.9.9"]));
    await expectNoDownload(/SKILL\.md pins 9\.9\.9, but its metadata\.version is 4\.5\.6/);
  });

  test("fails when a SKILL.md pin is a tag", async () => {
    fx.edit(skillMd, (s) => withPins(s, ["latest"]));
    await expectNoDownload(/not an exact version: @jiffylabs\/jiffy-cli@latest/);
  });

  test("fails when metadata.version is not an exact version", async () => {
    setVersion("latest");
    await expectNoDownload(/metadata\.version is "latest", which is not an exact version/);
  });

  test("fails when SKILL.md has no metadata.version", async () => {
    fx.edit(skillMd, (s) => s.replace(/^metadata:\n.*\n/m, ""));
    await expectNoDownload(/metadata\.version is null, which is not an exact version/);
  });

  test("walks the package without git, so a .git folder there is a difference", async () => {
    // A .git folder in the package is listed as plain files. Read through git,
    // it would not show up at all, and git would read its config.
    const fetch = fakeNpm(fx.root, (skill) => {
      mkdirSync(join(skill, ".git"));
      writeFileSync(join(skill, ".git", "config"), "[core]\n");
    });
    const result = await runGate({ repoDir: fx.root, fetch });
    assert.equal(result.ok, false, result.message);
    assert.ok(result.diff.extra.includes(".git/config"), result.message);
  });

  test("compares files, not commits", async () => {
    // The repository gets a commit of its own, and the package is built from
    // the same files with no git history at all, as npm packages are. The
    // gate still passes, because it compares only the files with the npm
    // package and never looks at a commit in either repository.
    const git = (...args) =>
      execFileSync("git", ["-C", fx.root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "maintenance.auto=false", ...args], {
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "a commit that the package never had");
    const result = await runGate({ repoDir: fx.root, fetch: fakeNpm(fx.root) });
    assert.equal(result.ok, true, result.message);
  });
});

// The message for a version that is not on npm. It says to re-run the check
// once a release that is about to be published is out, and otherwise to
// edit the skill in jiffy-cli and sync it.
const NOT_ON_NPM =
  /is not on npm\. If that release is about to be published, re-run this check once it is on npm\. Otherwise, edit the skill in jiffy-cli, not here, .*sync-skill\.mjs <version>/;

// npm's real output for a version that does not exist, captured from npm 12.
// npm 10 prints the same "code" lines.
const NPM_ETARGET = {
  stdout: JSON.stringify(
    {
      error: {
        code: "ETARGET",
        summary: "No matching version found for @jiffylabs/jiffy-cli@9.9.9.",
        detail: "In most cases you or one of your dependencies are requesting a package version that doesn't exist.",
      },
    },
    null,
    2,
  ),
  stderr: [
    "npm error code ETARGET",
    "npm error notarget No matching version found for @jiffylabs/jiffy-cli@9.9.9.",
    "npm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.",
  ].join("\n"),
};

// npm's real output for a package that does not exist at all.
const NPM_E404 = {
  stdout: JSON.stringify({
    error: {
      code: "E404",
      summary: "Not Found - GET https://registry.npmjs.org/@jiffylabs%2fjiffy-cli - Not found",
      detail: "The requested resource '@jiffylabs/jiffy-cli@9.9.9' could not be found or you do not have permission to access it.",
    },
  }),
  stderr: "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@jiffylabs%2fjiffy-cli - Not found",
};

// Returns an `exec` that runs tar for real but replaces npm. `npm` either
// fails with the given output, or writes a real tarball of the fixture's
// skill (plus any `extra` top-level folders) into --pack-destination and
// prints `--json` output in the given npm version's form.
function fakeNpmExec({ fail, repoDir, form = "npm11", extra = [] }) {
  return async (cmd, args, opts) => {
    if (cmd !== "npm") return run(cmd, args, opts);
    if (fail) {
      const err = new Error("Command failed: npm pack");
      err.code = 1;
      err.stdout = fail.stdout;
      err.stderr = fail.stderr;
      throw err;
    }
    const dest = args[args.indexOf("--pack-destination") + 1];
    const version = args[1].split("@").at(-1);
    const src = join(dest, "src");
    cpSync(join(repoDir, SKILL_DIR), join(src, "package", SKILL_DIR), { recursive: true });
    writeFileSync(join(src, "package", "package.json"), JSON.stringify({ name: "@jiffylabs/jiffy-cli", version }));
    for (const dir of extra) mkdirSync(join(src, dir), { recursive: true }), writeFileSync(join(src, dir, "x"), "x");
    const filename = `jiffylabs-jiffy-cli-${version}.tgz`;
    execFileSync("tar", ["-czf", join(dest, filename), "-C", src, "package", ...extra]);
    rmSync(src, { recursive: true });
    const entry = { id: `@jiffylabs/jiffy-cli@${version}`, name: "@jiffylabs/jiffy-cli", version, filename };
    const json = form === "npm10" ? [entry] : { "@jiffylabs/jiffy-cli": entry };
    return { stdout: JSON.stringify(json, null, 2), stderr: "" };
  };
}

describe("fetchPackage with npm's real output", () => {
  let fx;
  beforeEach(() => {
    fx = makeFixture("jiffy-merge-gate-npm-test-");
  });
  afterEach(() => fx.cleanup());

  const gate = (exec) => runGate({ repoDir: fx.root, fetch: (version, workDir) => fetchPackage(version, workDir, exec) });

  test("a version that is not on npm (ETARGET) fails as not on npm", async () => {
    const result = await gate(fakeNpmExec({ fail: NPM_ETARGET }));
    assert.equal(result.ok, false);
    assert.match(result.message, NOT_ON_NPM);
  });

  test("a package that is not on npm (E404) fails as not on npm", async () => {
    const result = await gate(fakeNpmExec({ fail: NPM_E404 }));
    assert.equal(result.ok, false);
    assert.match(result.message, NOT_ON_NPM);
  });

  test("any other npm failure is reported as a failed download", async () => {
    const result = await gate(fakeNpmExec({ fail: { stdout: "", stderr: "npm error code ECONNRESET\nnpm error network aborted" } }));
    assert.equal(result.ok, false);
    assert.match(result.message, /could not download .*ECONNRESET/);
  });

  test("asks npm for the public registry, also for the @jiffylabs scope", async () => {
    let npmArgs;
    const exec = fakeNpmExec({ repoDir: fx.root });
    const result = await gate(async (cmd, args, opts) => {
      if (cmd === "npm") npmArgs = args;
      return exec(cmd, args, opts);
    });
    assert.equal(result.ok, true, result.message);
    assert.ok(npmArgs.includes("--registry=https://registry.npmjs.org/"));
    assert.ok(npmArgs.includes("--@jiffylabs:registry=https://registry.npmjs.org/"));
  });

  for (const form of ["npm10", "npm11"]) {
    test(`passes with a real tarball and ${form}'s --json output`, async () => {
      const result = await gate(fakeNpmExec({ repoDir: fx.root, form }));
      assert.equal(result.ok, true, result.message);
    });
  }

  test("refuses a tarball with an entry outside package/", async () => {
    const result = await gate(fakeNpmExec({ repoDir: fx.root, extra: ["evil"] }));
    assert.equal(result.ok, false);
    assert.match(result.message, /unexpected entry: evil/);
  });

  test("refuses a tarball with a .git folder, which npm pack never includes", async () => {
    const result = await gate(fakeNpmExec({ repoDir: fx.root, extra: [`package/${SKILL_DIR}/.git`] }));
    assert.equal(result.ok, false);
    assert.match(result.message, /unexpected entry: package\/skills\/jiffy-scanner\/\.git/);
  });

  test("refuses a tarball with a .GIT folder, which works as .git on macOS and Windows", async () => {
    const result = await gate(fakeNpmExec({ repoDir: fx.root, extra: [`package/${SKILL_DIR}/.GIT`] }));
    assert.equal(result.ok, false);
    assert.match(result.message, /unexpected entry: package\/skills\/jiffy-scanner\/\.GIT/);
  });
});

test("compareDirs treats a symlink as a difference", () => {
  const fx = makeFixture("jiffy-compare-test-");
  try {
    const a = join(fx.root, "a");
    const b = join(fx.root, "b");
    mkdirSync(a);
    mkdirSync(b);
    writeFileSync(join(a, "x.md"), "same\n");
    writeFileSync(join(b, "target.md"), "same\n");
    symlinkSync("target.md", join(b, "x.md"));
    const diff = compareDirs({ root: a }, { root: b });
    assert.deepEqual(diff.different, ["x.md"]);
    assert.deepEqual(diff.extra, ["target.md"]);
  } finally {
    fx.cleanup();
  }
});
