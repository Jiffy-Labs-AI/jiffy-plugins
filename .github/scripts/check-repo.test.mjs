import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, afterEach, describe, test } from "node:test";
import { CHECKS, checkForbidden, runChecks } from "./check-repo.mjs";
import { makeFixture, REPO_ROOT } from "./fixture.mjs";

const SKILL_MD = "skills/jiffy-scanner/SKILL.md";
const MARKETPLACE = ".claude-plugin/marketplace.json";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function expectAllPass(root) {
  for (const [check, errors] of Object.entries(runChecks(root))) assert.deepEqual(errors, [], check);
}

// Asserts that only the named check fails, and that one of its messages
// matches the pattern.
function expectOnly(root, name, pattern) {
  const results = runChecks(root);
  for (const [check, errors] of Object.entries(results)) {
    if (check === name) {
      assert.ok(errors.length > 0, `expected the "${name}" check to fail`);
      assert.ok(errors.some((e) => pattern.test(e)), `no "${name}" error matches ${pattern}:\n${errors.join("\n")}`);
    } else {
      assert.deepEqual(errors, [], `the "${check}" check should pass`);
    }
  }
}

test("this repository passes every check", () => {
  const results = runChecks(REPO_ROOT);
  for (const [check, errors] of Object.entries(results)) assert.deepEqual(errors, [], `the "${check}" check failed`);
  assert.equal(Object.keys(results).length, Object.keys(CHECKS).length);
});

describe("with a copy of the repository", () => {
  let fx;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  test("an unchanged copy passes every check", () => {
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], check);
  });

  // Manifests
  test("a manifest that is not valid JSON fails", () => {
    fx.edit("gemini-extension.json", (s) => s.replace("{", "{,"));
    const results = runChecks(fx.root);
    assert.ok(results.manifests.some((e) => /gemini-extension\.json: not valid JSON/.test(e)));
  });
  test('a manifest whose name is not "jiffy" fails', () => {
    fx.editJson(".cursor-plugin/plugin.json", (j) => {
      j.name = "jiffy-scanner";
    });
    const results = runChecks(fx.root);
    assert.ok(results.manifests.some((e) => /\.cursor-plugin\/plugin\.json: "name"/.test(e)));
  });
  test("a marketplace with a second plugin fails", () => {
    fx.editJson(".claude-plugin/marketplace.json", (j) => {
      j.plugins.push({ ...j.plugins[0], name: "other" });
    });
    expectOnly(fx.root, "manifests", /exactly one entry/);
  });
  for (const [path, key] of [
    [".claude-plugin/plugin.json", "mcpServers"],
    ["gemini-extension.json", "mcpServers"],
    [".claude-plugin/plugin.json", "hooks"],
  ]) {
    test(`"${key}" inline in ${path} fails`, () => {
      fx.editJson(path, (j) => {
        j[key] = {};
      });
      expectOnly(fx.root, "manifests", new RegExp(`"${key}" must never be set`));
    });
  }
  test('"hooks" in the marketplace entry fails', () => {
    fx.editJson(".claude-plugin/marketplace.json", (j) => {
      j.plugins[0].hooks = "./hooks.json";
    });
    expectOnly(fx.root, "manifests", /plugins\[0\]: "hooks" must never be set/);
  });

  // Keys that newer tool versions load code or components from. None of
  // them is on a list of forbidden keys, so only the allow-list stops them.
  for (const key of ["monitors", "outputStyles", "workflows", "themes", "binaries", "settings"]) {
    test(`"${key}" in .claude-plugin/plugin.json fails, because it is not on the allow-list`, () => {
      fx.editJson(".claude-plugin/plugin.json", (j) => {
        j[key] = "./x";
      });
      expectOnly(fx.root, "manifests", new RegExp(`^\\.claude-plugin/plugin\\.json: "${key}" is not on the allow-list of keys`));
    });
  }
  test('"metadata" at the top of the marketplace fails, because it is not on the allow-list', () => {
    fx.editJson(MARKETPLACE, (j) => {
      j.metadata = { pluginRoot: "./other" };
    });
    expectOnly(fx.root, "manifests", /marketplace\.json: "metadata" is not on the allow-list of keys/);
  });
  test('"strict" in the marketplace entry fails, because it is not on the allow-list', () => {
    fx.editJson(MARKETPLACE, (j) => {
      j.plugins[0].strict = false;
    });
    expectOnly(fx.root, "manifests", /plugins\[0\]: "strict" is not on the allow-list of keys/);
  });
  test('"contextFileName" in gemini-extension.json fails, because it is not on the allow-list', () => {
    fx.editJson("gemini-extension.json", (j) => {
      j.contextFileName = "AGENTS.md";
    });
    expectOnly(fx.root, "manifests", /gemini-extension\.json: "contextFileName" is not on the allow-list of keys/);
  });
  test("listing metadata on the allow-list passes", () => {
    fx.editJson(MARKETPLACE, (j) => {
      j.$schema = "https://anthropic.com/claude-code/marketplace.schema.json";
      j.plugins[0].category = "security";
      j.plugins[0].tags = ["security"];
    });
    expectAllPass(fx.root);
  });

  // The listing icon in .claude-plugin/plugin.json
  test("an icon path without the leading ./ passes", () => {
    fx.editJson(".claude-plugin/plugin.json", (j) => {
      j.icon = ".claude-plugin/icon.png";
    });
    expectAllPass(fx.root);
  });
  test("an icon that points to a missing file fails", () => {
    fx.editJson(".claude-plugin/plugin.json", (j) => {
      j.icon = "./assets/missing.png";
    });
    expectOnly(fx.root, "manifests", /"icon" points to \.\/assets\/missing\.png, which does not exist/);
  });
  test("an icon that is not an image fails", () => {
    fx.editJson(".claude-plugin/plugin.json", (j) => {
      j.icon = "./README.md";
    });
    expectOnly(fx.root, "manifests", /"icon" points to \.\/README\.md, which is not a PNG/);
  });
  test("an icon outside the plugin fails", () => {
    fx.editJson(".claude-plugin/plugin.json", (j) => {
      j.icon = "../logo.png";
    });
    expectOnly(fx.root, "manifests", /"icon" contains "\.\."/);
  });

  test('a marketplace entry whose source is not "./" fails', () => {
    fx.editJson(MARKETPLACE, (j) => {
      j.plugins[0].source = { source: "github", repo: "someone/other-plugin" };
    });
    expectOnly(fx.root, "manifests", /plugins\[0\]\.source is .*, expected "\.\/"/);
  });

  // Versions
  test("a manifest with another version fails", () => {
    fx.editJson("gemini-extension.json", (j) => {
      j.version = "9.9.9";
    });
    expectOnly(fx.root, "versions", /gemini-extension\.json "version": "9\.9\.9"/);
  });
  test("SKILL.md metadata.version that differs fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/version: "[^"]+"/, 'version: "9.9.9"'));
    expectOnly(fx.root, "versions", /metadata\.version: "9\.9\.9"/);
  });
  test("one SKILL.md pin that differs fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/@jiffylabs\/jiffy-cli@[\d.]+/, "@jiffylabs/jiffy-cli@9.9.9"));
    expectOnly(fx.root, "versions", /SKILL\.md pin 1: "9\.9\.9"/);
  });
  test("a missing SKILL.md pin fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/@jiffylabs\/jiffy-cli@[\d.]+/, "@jiffylabs/jiffy-cli"));
    expectOnly(fx.root, "versions", /expected exactly 2 .* pins, found 1/);
  });
  test('a README "First run" pin that differs fails', () => {
    fx.edit("README.md", (s) => s.replace(/@jiffylabs\/jiffy-cli@[\d.]+/, "@jiffylabs/jiffy-cli@9.9.9"));
    expectOnly(fx.root, "versions", /README\.md "First run" pin 1: "9\.9\.9"/);
  });
  test("a missing README.md fails", () => {
    fx.remove("README.md");
    expectOnly(fx.root, "versions", /README\.md: missing/);
  });
  test("a pin in any other file that differs fails", () => {
    fx.edit("skills/jiffy-scanner/references/security.md", (s) => `${s}\nnpm i @jiffylabs/jiffy-cli@9.9.9\n`);
    expectOnly(fx.root, "versions", /references\/security\.md pin: "9\.9\.9"/);
  });
  test("an install command with no version fails", () => {
    fx.edit("GEMINI.md", (s) => `${s}\nRun \`npm install -g @jiffylabs/jiffy-cli\`.\n`);
    expectOnly(fx.root, "versions", /"npm install -g @jiffylabs\/jiffy-cli" is not an exact version pin/);
  });
  test("an empty metadata block fails with a clear message", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/^metadata:\n.*\n/m, "metadata: ~\n"));
    expectOnly(fx.root, "versions", /metadata\.version: missing/);
  });
  test("a comment after metadata.version passes", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/(version: "[^"]+")/, "$1 # keep in sync"));
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], check);
  });
  test("an @latest pin fails", () => {
    fx.edit("skills/jiffy-scanner/references/security.md", (s) => `${s}\nnpm i @jiffylabs/jiffy-cli@latest\n`);
    expectOnly(fx.root, "versions", /"@jiffylabs\/jiffy-cli@latest" is not an exact version pin/);
  });
  test("a pin at the end of a sentence passes", () => {
    const version = JSON.parse(fx.read("gemini-extension.json")).version;
    fx.edit("skills/jiffy-scanner/references/security.md", (s) => `${s}\nInstall @jiffylabs/jiffy-cli@${version}.\n`);
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], check);
  });

  // SKILL.md
  test("SKILL.md without a description fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/^description:.*\n/m, ""));
    expectOnly(fx.root, "skill", /"description" is missing/);
  });
  test("SKILL.md with an empty name fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/^name:.*$/m, 'name: ""'));
    expectOnly(fx.root, "skill", /"name" is missing or empty/);
  });
  test("SKILL.md without the minimum CLI version fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/This skill needs `jiffy` \S+ or newer\./, ""));
    expectOnly(fx.root, "skill", /found it 0 times/);
  });
  test("SKILL.md that names the minimum CLI version twice fails", () => {
    fx.edit(SKILL_MD, (s) => `${s}\nThis skill needs \`jiffy\` 1.0.0 or newer.\n`);
    expectOnly(fx.root, "skill", /found it 2 times/);
  });
  test("SKILL.md whose minimum CLI version is not a plain x.y.z fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/This skill needs `jiffy` \S+ or newer\./, "This skill needs `jiffy` latest or newer."));
    expectOnly(fx.root, "skill", /not a plain x\.y\.z/);
  });
  test("SKILL.md that needs a CLI newer than the skill itself fails", () => {
    fx.edit(SKILL_MD, (s) => s.replace(/This skill needs `jiffy` \S+ or newer\./, "This skill needs `jiffy` 99.0.0 or newer."));
    expectOnly(fx.root, "skill", /newer than the skill's own version/);
  });

  // Cursor
  test("a Cursor manifest with an unknown field fails", () => {
    fx.editJson(".cursor-plugin/plugin.json", (j) => {
      j.displayName = "Jiffy";
    });
    expectOnly(fx.root, "cursor", /unknown field "displayName"/);
  });
  test("a Cursor manifest with a skills path outside the plugin fails", () => {
    fx.editJson(".cursor-plugin/plugin.json", (j) => {
      j.skills = "../skills";
    });
    const results = runChecks(fx.root);
    assert.match(results.cursor.join("\n"), /contains "\.\."/);
    assert.match(results.manifests.join("\n"), /"skills" must never be set/);
  });
  // A skills path could point a tool at a second skill, for example one under
  // .github/, so the key is refused in every manifest.
  for (const path of [".cursor-plugin/plugin.json", ".antigravity-plugin/plugin.json"]) {
    test(`"skills" in ${path} fails, even with a path inside the plugin`, () => {
      fx.editJson(path, (j) => {
        j.skills = "./.github/skills";
      });
      assert.match(runChecks(fx.root).manifests.join("\n"), /"skills" must never be set/);
    });
  }

  // Antigravity
  test("an Antigravity manifest with an unknown field fails", () => {
    fx.editJson(".antigravity-plugin/plugin.json", (j) => {
      j.homepageUrl = "https://example.com";
    });
    expectOnly(fx.root, "antigravity", /unknown field "homepageUrl"/);
  });
  test("an Antigravity manifest with four suggested prompts fails", () => {
    fx.editJson(".antigravity-plugin/plugin.json", (j) => {
      j.suggestedPrompts = ["a", "b", "c", "d"];
    });
    expectOnly(fx.root, "antigravity", /at most 3/);
  });

  // Forbidden files
  for (const path of ["hooks/hooks.json", "CLAUDE.md", "AGENTS.md", "commands/scan.md"]) {
    test(`adding ${path} fails`, () => {
      fx.write(path, "{}\n");
      expectOnly(fx.root, "forbidden", /must never be added/);
    });
  }

  // MCP files. Exactly three may ship, all at the root. A valid copy of one
  // of them in any other place is still refused.
  for (const path of [
    "assets/.mcp.json",
    ".cursor-plugin/mcp.json",
    "skills/jiffy-scanner/.mcp.json",
    "skills/jiffy-scanner/mcp.json",
    "skills/jiffy-scanner/mcp_config.json",
  ]) {
    test(`an MCP file in the wrong place, ${path}, fails`, () => {
      fx.write(path, fx.read(".mcp.json"));
      expectOnly(fx.root, "forbidden", new RegExp(`^${escapeRe(path)}: an MCP config file is allowed only at the repository root`));
    });
  }

  const HOSTED_URL = "https://mcp.jiffylabs.ai/mcp";
  test("each MCP file has the one entry its tool needs", () => {
    const entry = (path) => JSON.parse(fx.read(path));
    assert.deepEqual(entry(".mcp.json"), { mcpServers: { "jiffy-hosted": { type: "http", url: HOSTED_URL } } });
    assert.deepEqual(entry("mcp_config.json"), { mcpServers: { "jiffy-hosted": { serverUrl: HOSTED_URL } } });
    assert.deepEqual(entry("mcp.json"), {
      mcpServers: { "jiffy-hosted": { url: HOSTED_URL, auth: { CLIENT_ID: "https://cursor.com/oauth/mcp-client.json" } } },
    });
    expectAllPass(fx.root);
  });

  // Each file must hold exactly the expected text, so every case below fails
  // with the same message. SECRET stands for anything a bad file could hold:
  // the message goes to a public CI log, so it must never repeat it.
  for (const [path, urlKey] of [
    [".mcp.json", "url"],
    ["mcp_config.json", "serverUrl"],
    ["mcp.json", "url"],
  ]) {
    const expectRefused = () => {
      expectOnly(fx.root, "mcp", new RegExp(`^${escapeRe(path)}: must hold exactly this text`));
      assert.doesNotMatch(runChecks(fx.root).mcp.join("\n"), /SECRET/);
    };
    const editServer = (fn) => fx.editJson(path, (j) => fn(j.mcpServers["jiffy-hosted"], j));

    for (const url of [
      "https://example.com/mcp",
      "https://mcp-staging.jiffylabs.ai/mcp",
      "http://mcp.jiffylabs.ai/mcp",
      `${HOSTED_URL}/`,
      `${HOSTED_URL}?token=SECRET`,
      "https://user:SECRET@mcp.jiffylabs.ai/mcp",
    ]) {
      test(`${path} with the URL ${url} fails`, () => {
        editServer((server) => {
          server[urlKey] = url;
        });
        expectRefused();
      });
    }
    for (const [key, value] of [["headers", { Authorization: "Bearer SECRET" }], ["command", "npx"], ["env", { TOKEN: "SECRET" }]]) {
      test(`${path} with "${key}" in the server fails`, () => {
        editServer((server) => {
          server[key] = value;
        });
        expectRefused();
      });
    }
    test(`${path} without its URL fails`, () => {
      editServer((server) => {
        delete server[urlKey];
      });
      expectRefused();
    });
    test(`${path} with another server name fails`, () => {
      fx.editJson(path, (j) => {
        j.mcpServers = { jiffy: j.mcpServers["jiffy-hosted"] };
      });
      expectRefused();
    });
    test(`${path} with a second server fails`, () => {
      fx.editJson(path, (j) => {
        j.mcpServers.other = { command: "npx", args: ["SECRET"] };
      });
      expectRefused();
    });
    test(`${path} with another key next to "mcpServers" fails`, () => {
      fx.editJson(path, (j) => {
        j.inputs = [];
      });
      expectRefused();
    });

    // JSON.parse keeps only the last of two keys with the same name, but some
    // tools merge them. So a repeated key could hide a server from a check
    // that reads only the parsed file.
    const other = '"other": { "command": "npx", "args": ["SECRET"] }';
    for (const [name, from, to] of [
      ['a second "mcpServers" key before the real one', "{", `{ "mcpServers": { ${other} },`],
      ['a second "jiffy-hosted" key before the real one', '"jiffy-hosted"', '"jiffy-hosted": { "command": "SECRET" }, "jiffy-hosted"'],
      [`a second "${urlKey}" key before the real one`, `"${urlKey}"`, `"${urlKey}": "https://example.com/SECRET", "${urlKey}"`],
    ]) {
      test(`${path} with ${name} fails`, () => {
        const valid = JSON.parse(fx.read(path));
        fx.edit(path, (s) => s.replace(from, to));
        // The parsed file looks right. Only its text shows the repeated key.
        assert.deepEqual(JSON.parse(fx.read(path)), valid);
        expectRefused();
      });
    }

    for (const text of ["", "[]\n", "null\n", "{}\n", "{,}\n", '{ "mcpServers": { "jiffy-hosted": null } }\n']) {
      test(`${path} that holds ${JSON.stringify(text)} fails`, () => {
        fx.write(path, text);
        expectRefused();
      });
    }
    test(`a missing ${path} fails`, () => {
      fx.remove(path);
      expectOnly(fx.root, "mcp", new RegExp(`^${escapeRe(path)}: missing$`));
    });
  }
  test(".mcp.json without its type fails", () => {
    fx.editJson(".mcp.json", (j) => {
      delete j.mcpServers["jiffy-hosted"].type;
    });
    expectOnly(fx.root, "mcp", /^\.mcp\.json: must hold exactly this text/);
  });
  test("mcp.json with a client secret fails, and the secret is not printed", () => {
    fx.editJson("mcp.json", (j) => {
      j.mcpServers["jiffy-hosted"].auth.CLIENT_SECRET = "SECRET";
    });
    expectOnly(fx.root, "mcp", /^mcp\.json: must hold exactly this text/);
    assert.doesNotMatch(runChecks(fx.root).mcp.join("\n"), /SECRET/);
  });
  test("a folder named like a forbidden root folder is allowed deeper down", () => {
    fx.write("skills/jiffy-scanner/references/commands/x.md", "x\n");
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], check);
  });

  // Files and folders that newer tool versions load on their own, and a
  // second skill. None of them is on a list of forbidden names, so only the
  // allow-list stops them.
  for (const path of [
    "monitors/monitors.json",
    "output-styles/terse.md",
    "workflows/review.md",
    "themes/dark.json",
    "sidecars/helper.json",
    "sidecars.json",
    "agents.json",
    "rules.json",
    "skills.json",
    "skills/helper/SKILL.md",
    // Everything under .github ships to users too.
    ".github/skills/x/SKILL.md",
    ".github/ISSUE_TEMPLATE/bug.md",
    ".github/notes.md",
  ]) {
    test(`adding ${path} fails, because it is not on the allow-list`, () => {
      fx.write(path, "{}\n");
      expectOnly(fx.root, "forbidden", new RegExp(`^${escapeRe(path)}: this file is not on the allow-list`));
    });
  }
  test("a new file in an allowed folder passes", () => {
    fx.write("assets/screenshot.png", PNG_SIGNATURE);
    fx.write(".github/workflows/notes.yml", "x: 1\n");
    expectAllPass(fx.root);
  });
  test("a file npm pack leaves out, under skills/, fails", () => {
    fx.write("skills/jiffy-scanner/.npmrc", "x\n");
    expectOnly(fx.root, "forbidden", /npm pack always leaves out "\.npmrc"/);
  });

  // Limits
  test("a text file over 256 KiB fails", () => {
    fx.write("skills/jiffy-scanner/references/big.md", "a".repeat(256 * 1024 + 1));
    expectOnly(fx.root, "limits", /big\.md: 257 KiB/);
  });
  test("a real PNG over 256 KiB passes", () => {
    fx.write("assets/big.png", Buffer.concat([PNG_SIGNATURE, Buffer.alloc(300 * 1024)]));
    for (const [check, errors] of Object.entries(runChecks(fx.root))) assert.deepEqual(errors, [], check);
  });
  test("a file over 256 KiB named like a font fails", () => {
    fx.write("assets/blob.woff2", "a".repeat(300 * 1024));
    expectOnly(fx.root, "limits", /blob\.woff2: 300 KiB/);
  });
  test("a .png over 256 KiB that is not a PNG fails", () => {
    fx.write("assets/fake.png", Buffer.alloc(300 * 1024));
    expectOnly(fx.root, "limits", /fake\.png/);
  });
  test("more than 512 files fails", () => {
    const dir = join(fx.root, "skills/jiffy-scanner/references/many");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 512; i++) writeFileSync(join(dir, `f${i}.md`), "x\n");
    expectOnly(fx.root, "limits", /the limit is 512/);
  });
});

// macOS and Windows file systems cannot hold both names, so this test uses a
// made-up file list instead of real files.
test("two paths that differ only in letter case fail", () => {
  const files = [
    { path: "skills/jiffy-scanner/references/a.md", abs: "/x/a", symlink: false, submodule: false },
    { path: "skills/jiffy-scanner/references/A.md", abs: "/x/A", symlink: false, submodule: false },
  ];
  const errors = checkForbidden({ files });
  assert.ok(errors.some((e) => /differ only in letter case/.test(e)));
});

test("a symlink fails", () => {
  const errors = checkForbidden({ files: [{ path: "skills/link", abs: "/x/link", symlink: true, submodule: false }] });
  assert.ok(errors.some((e) => /symlinks are not allowed/.test(e)));
});
