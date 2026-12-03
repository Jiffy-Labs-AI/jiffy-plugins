import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { plantGitCommand } from "./fixture.mjs";
import { badPinsIn, frontmatter, listFiles, markdownSection, pinsIn } from "./lib.mjs";

test("pinsIn finds exact versions and leaves out a trailing period", () => {
  assert.deepEqual(pinsIn("run npm i -g @jiffylabs/jiffy-cli@1.2.1."), ["1.2.1"]);
  assert.deepEqual(pinsIn("`@jiffylabs/jiffy-cli@1.2.1` and @jiffylabs/jiffy-cli@2.0.0-rc.1)"), ["1.2.1", "2.0.0-rc.1"]);
  assert.deepEqual(pinsIn("@jiffylabs/jiffy-cli@latest"), []);
});

test("badPinsIn flags tags and ranges but allows a <version> placeholder", () => {
  assert.deepEqual(badPinsIn("npm i @jiffylabs/jiffy-cli@latest"), ["@jiffylabs/jiffy-cli@latest"]);
  assert.deepEqual(badPinsIn("npm i @jiffylabs/jiffy-cli@^1.2.0"), ["@jiffylabs/jiffy-cli@^1.2.0"]);
  assert.deepEqual(badPinsIn("npm i @jiffylabs/jiffy-cli@<version>"), []);
  assert.deepEqual(badPinsIn("npm i @jiffylabs/jiffy-cli@1.2.1"), []);
  assert.deepEqual(badPinsIn("every other `@jiffylabs/jiffy-cli@` pin"), []);
  assert.deepEqual(badPinsIn('"@jiffylabs/jiffy-cli@next"'), ['@jiffylabs/jiffy-cli@next']);
  assert.deepEqual(badPinsIn('npx "@jiffylabs/jiffy-cli@<2.0.0" scan'), ["@jiffylabs/jiffy-cli@<2.0.0"]);
  assert.deepEqual(badPinsIn('"@jiffylabs/jiffy-cli@1.2.1||2.0.0"'), ["@jiffylabs/jiffy-cli@1.2.1||2.0.0"]);
  assert.deepEqual(badPinsIn("@jiffylabs/jiffy-cli@1.2.1.4"), ["@jiffylabs/jiffy-cli@1.2.1.4"]);
  assert.deepEqual(pinsIn("@jiffylabs/jiffy-cli@1.2.1||2.0.0"), []);
  assert.deepEqual(badPinsIn(`npm i -g @jiffylabs/jiffy-cli@"^1"`), [`@jiffylabs/jiffy-cli@"^1"`]);
  assert.deepEqual(badPinsIn("npm i -g @jiffylabs/jiffy-cli@'>=1'"), ["@jiffylabs/jiffy-cli@'>=1'"]);
  assert.deepEqual(badPinsIn(`npm i -g @jiffylabs/jiffy-cli@"1.2.1"`), []);
  assert.deepEqual(pinsIn(`npm i -g @jiffylabs/jiffy-cli@"1.2.1"`), ["1.2.1"]);
  assert.deepEqual(badPinsIn(`the prefix "@jiffylabs/jiffy-cli@" comes first`), []);
});

test("badPinsIn flags install commands with no version, but not prose", () => {
  assert.deepEqual(badPinsIn("npm install -g @jiffylabs/jiffy-cli"), ["npm install -g @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("run `npx @jiffylabs/jiffy-cli scan`"), ["npx @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("pnpm add -g @jiffylabs/jiffy-cli"), ["pnpm add -g @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("npm install -g --ignore-scripts @jiffylabs/jiffy-cli@1.2.1"), []);
  assert.deepEqual(badPinsIn("The `jiffy` CLI (`@jiffylabs/jiffy-cli`) is on npm."), []);
  assert.deepEqual(badPinsIn("the npm package @jiffylabs/jiffy-cli ships the skill"), []);
  assert.deepEqual(badPinsIn("npm exec -- @jiffylabs/jiffy-cli scan"), ["npm exec -- @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("Use npx to run tools. The package @jiffylabs/jiffy-cli ships the skill."), []);
  assert.deepEqual(badPinsIn("npx -y @jiffylabs/jiffy-cli@1.2.1 scan, see @jiffylabs/jiffy-cli docs"), []);
});

test("frontmatter reads quoted, unquoted and nested values with CRLF endings", () => {
  const fm = frontmatter('---\r\nname: jiffy-scanner\r\ndescription: "Scans things."\r\nmetadata:\r\n  version: "1.2.1"\r\n---\r\nbody');
  assert.deepEqual(fm, { name: "jiffy-scanner", description: "Scans things.", metadata: { version: "1.2.1" } });
});

test("frontmatter reads trailing comments and YAML nulls", () => {
  const fm = frontmatter('---\nname: jiffy-scanner # the folder name\ndescription: ~\nmetadata:\n  version: "1.2.1" # keep in sync\n  other: it\'s # x\n---\n');
  assert.deepEqual(fm, { name: "jiffy-scanner", description: null, metadata: { version: "1.2.1", other: "it's" } });
  assert.equal(frontmatter("---\nname: 'it''s \"#1\"'\n---\n").name, 'it\'s "#1"');
  assert.equal(frontmatter("---\nname: null\n---\n").name, null);
  assert.throws(() => frontmatter('---\nname: "x" y\n---\n'), /unexpected text after the quoted value/);
});

test("frontmatter refuses YAML forms it does not read", () => {
  assert.throws(() => frontmatter("---\nname: x\ndescription: >\n  folded\n---\n"), /does not read/);
  assert.throws(() => frontmatter("name: x\n"), /does not start/);
  assert.throws(() => frontmatter("---\nname: x\n"), /no closing/);
});

test("markdownSection ignores headings inside code fences", () => {
  const text = "# Title\n\n## First run\n\n```sh\n# a shell comment\nnpm i @jiffylabs/jiffy-cli@1.2.1\n```\n\n### Sub\nmore\n\n## Next\nafter";
  const section = markdownSection(text, "First run");
  assert.match(section, /jiffy-cli@1\.2\.1/);
  assert.match(section, /### Sub/);
  assert.doesNotMatch(section, /after/);
  assert.equal(markdownSection(text, "Missing"), null);
});

test("markdownSection closes a fence only on a matching fence line", () => {
  const text = "## First run\n````md\n```\n## Not a heading\n```\n````\nnpm i @jiffylabs/jiffy-cli@1.2.1\n\n## Next\nafter";
  const section = markdownSection(text, "First run");
  assert.match(section, /jiffy-cli@1\.2\.1/);
  assert.doesNotMatch(section, /after/);
});

test("markdownSection ends at indented and setext headings", () => {
  const indented = "## First run\none\n   ## Next\nafter";
  assert.equal(markdownSection(indented, "First run"), "one");
  const setext = "First run\n---------\none\n\nNext\n----\nafter";
  assert.equal(markdownSection(setext, "First run"), "one\n");
  const notSetext = "## First run\none\n\n---\n\n- item\n---\ntwo\n## Next\nafter";
  assert.match(markdownSection(notSetext, "First run"), /two/);
});

test("listFiles with { git: false } never runs git, and lists a .git folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "jiffy-lib-test-"));
  try {
    const folder = join(dir, "from-outside");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.md"), "a\n");
    const marker = join(dir, "git-ran");
    plantGitCommand(folder, marker);

    const paths = listFiles(folder, "", { git: false }).map((f) => f.path);
    assert.equal(existsSync(marker), false, "git ran a command from the folder's .git/config");
    assert.ok(paths.includes("a.md"), paths.join(", "));
    assert.ok(paths.includes(".git/config"), paths.join(", "));

    // Without { git: false }, git lists the folder and runs the command. This
    // shows that the planted command works, so the check above means
    // something.
    assert.deepEqual(listFiles(folder).map((f) => f.path), ["a.md"]);
    assert.equal(existsSync(marker), true, "the planted command did not run, so this test checks nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
