import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { badPinsIn, compareVersions, frontmatter, listFiles, markdownSection, pinsIn } from "./lib.mjs";

test("compareVersions orders versions the way semver does", () => {
  // Each version is older than the one after it.
  const ordered = [
    "0.9.9",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.2.9",
    "1.2.10",
    "1.10.0",
    "2.0.0",
  ];
  for (let i = 0; i < ordered.length; i++) {
    assert.equal(compareVersions(ordered[i], ordered[i]), 0, `${ordered[i]} = ${ordered[i]}`);
    for (let j = i + 1; j < ordered.length; j++) {
      assert.ok(compareVersions(ordered[i], ordered[j]) < 0, `${ordered[i]} < ${ordered[j]}`);
      assert.ok(compareVersions(ordered[j], ordered[i]) > 0, `${ordered[j]} > ${ordered[i]}`);
    }
  }
});

test("compareVersions goes on to the next part when two numbers are equal in value", () => {
  // 01 and 1 are the same number, so the parts after them decide.
  assert.equal(compareVersions("1.0.0-01", "1.0.0-1"), 0);
  assert.ok(compareVersions("1.0.0-01.5", "1.0.0-1.2") > 0);
  assert.ok(compareVersions("1.0.0-1.2", "1.0.0-01.5") < 0);
  assert.ok(compareVersions("01.2.3", "1.2.4") < 0);
});

test("compareVersions keeps numbers past 2^53 exact", () => {
  assert.ok(compareVersions("1.0.0-99999999999999999.1", "1.0.0-99999999999999998.2") > 0);
  assert.ok(compareVersions("1.0.99999999999999999", "1.0.99999999999999998") > 0);
  assert.ok(compareVersions("99999999999999998.0.0", "99999999999999999.0.0") < 0);
});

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
  assert.deepEqual(badPinsIn(`npm i -g @jiffylabs/jiffy-cli@">=1.0.0 <3"`), [`@jiffylabs/jiffy-cli@">=1.0.0 <3"`]);
  assert.deepEqual(badPinsIn("npm i -g @jiffylabs/jiffy-cli@'1.2.1 || 2.0.0'"), ["@jiffylabs/jiffy-cli@'1.2.1 || 2.0.0'"]);
  assert.deepEqual(pinsIn("npm i -g @jiffylabs/jiffy-cli@'1.2.1 || 2.0.0'"), []);
  assert.deepEqual(badPinsIn(`the prefix "@jiffylabs/jiffy-cli@" comes first`), []);
  assert.deepEqual(badPinsIn(`the prefix "@jiffylabs/jiffy-cli@" comes before the "version"`), []);
});

test("badPinsIn flags install commands with no version, but not prose", () => {
  assert.deepEqual(badPinsIn("npm install -g @jiffylabs/jiffy-cli"), ["npm install -g @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("run `npx @jiffylabs/jiffy-cli scan`"), ["npx @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn("pnpm add -g @jiffylabs/jiffy-cli"), ["pnpm add -g @jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn(`npm install -g "@jiffylabs/jiffy-cli"`), [`npm install -g "@jiffylabs/jiffy-cli`]);
  assert.deepEqual(badPinsIn("npx '@jiffylabs/jiffy-cli' scan"), ["npx '@jiffylabs/jiffy-cli"]);
  assert.deepEqual(badPinsIn(`npm install -g "@jiffylabs/jiffy-cli@1.2.1"`), []);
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

// Real YAML parsers reject each of these, so the check must not read a value
// from them that the tools would never see.
test("frontmatter refuses a tab in a line's indentation", () => {
  assert.throws(() => frontmatter('---\nmetadata:\n\tversion: "1.2.1"\n---\n'), /line 3: the indentation has a tab character/);
  assert.throws(() => frontmatter('---\nmetadata:\n  \tversion: "1.2.1"\n---\n'), /line 3: the indentation has a tab character/);
  assert.throws(() => frontmatter("---\n\tname: x\n---\n"), /line 2: the indentation has a tab character/);
});

test("frontmatter refuses a key set twice at the same level", () => {
  assert.throws(() => frontmatter("---\nname: a\ndescription: d\nname: b\n---\n"), /line 4: "name" is already set\./);
  assert.throws(() => frontmatter("---\nmetadata:\n  version: x\nmetadata:\n  other: y\n---\n"), /line 4: "metadata" is already set\./);
  assert.throws(
    () => frontmatter('---\nmetadata:\n  version: "1.2.1"\n  version: "9.9.9"\n---\n'),
    /line 4: "version" is already set in "metadata"/,
  );
});

test('frontmatter refuses ": " in an unquoted value', () => {
  assert.throws(() => frontmatter("---\ndescription: Use it when: the user asks\n---\n"), /line 2: the value of "description" has ": " in it/);
  assert.throws(() => frontmatter("---\nmetadata:\n  version: 1.2.1: x\n---\n"), /line 3: the value of "version" has ": " in it/);
  assert.throws(() => frontmatter("---\nname: a: b # note\n---\n"), /has ": " in it/);
});

test("frontmatter refuses an unquoted value that starts with a YAML indicator", () => {
  for (const c of ["[", "{", "&", "*", "!", "|", ">", "%", "@", "`"]) {
    assert.throws(() => frontmatter(`---\nname: ${c}x\n---\n`), new RegExp(`"name" starts with "\\${c}", a YAML form this check does not read`), c);
    assert.throws(() => frontmatter(`---\nmetadata:\n  version: ${c}x\n---\n`), /a YAML form this check does not read/, c);
  }
});

test("frontmatter refuses text after a quoted value other than a comment", () => {
  assert.throws(() => frontmatter('---\nname: "x" y\n---\n'), /unexpected text after the quoted value: y/);
  assert.throws(() => frontmatter("---\nname: 'x'y\n---\n"), /unexpected text after the quoted value: y/);
  assert.throws(() => frontmatter('---\nname: "x"# no space before the #\n---\n'), /unexpected text after the quoted value/);
  assert.throws(() => frontmatter('---\nmetadata:\n  version: "1.2.1" 9\n---\n'), /unexpected text after the quoted value: 9/);
});

test("frontmatter refuses nesting deeper than one level", () => {
  assert.throws(() => frontmatter("---\nmetadata:\n  inner:\n    version: x\n---\n"), /line 3: nesting deeper than one level is not read/);
});

test("frontmatter still reads valid YAML that is close to the refused forms", () => {
  const fm = frontmatter(
    '---\nname: a:b\n\t# a comment line may start with a tab\ndescription: x # a note: with a colon\nversion: "1"\t# a tab before the #\nmetadata:\n  version: "1.2.1"\n---\n',
  );
  assert.deepEqual(fm, { name: "a:b", description: "x", version: "1", metadata: { version: "1.2.1" } });
  assert.equal(frontmatter("---\nname: 'a: b'\n---\n").name, "a: b");
  assert.equal(frontmatter('---\nname: "@x [y]"\n---\n').name, "@x [y]");
  assert.equal(frontmatter("---\nname: x@y\n---\n").name, "x@y");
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

test("listFiles with { git: false } walks the folder and lists a .git folder, so git is never asked about it", () => {
  const dir = mkdtempSync(join(tmpdir(), "jiffy-lib-test-"));
  try {
    // A real git repository. git ls-files never lists the files inside .git,
    // so seeing .git/HEAD in the result shows the folder was walked, not
    // read through git.
    const folder = join(dir, "from-outside");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.md"), "a\n");
    execFileSync("git", ["-C", folder, "init", "-q"], { stdio: "ignore" });
    execFileSync("git", ["-C", folder, "add", "-A"], { stdio: "ignore" });

    const paths = listFiles(folder, "", { git: false }).map((f) => f.path);
    assert.ok(paths.includes("a.md"), paths.join(", "));
    assert.ok(paths.includes(".git/HEAD"), paths.join(", "));

    // The default reads the git index, which never shows .git itself.
    assert.deepEqual(listFiles(folder).map((f) => f.path), ["a.md"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
