#!/usr/bin/env node
// Pull request checks for jiffy-plugins.
//
// Every file in this repository ships to users as the plugin, so these
// checks guard what users get: valid manifests with only allowed keys, one
// version everywhere, the skill's frontmatter, the Cursor and Antigravity
// manifest fields, the three MCP files, the allow-list of files, and
// Anthropic's size limits.
//
// Run from the repository root: node .github/scripts/check-repo.mjs
// It prints every failure, not only the first, and exits 1 if any check fails.

import { existsSync, openSync, readFileSync, readSync, closeSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { badPinsIn, frontmatter, listFiles, markdownSection, pinsIn, readJson } from "./lib.mjs";

export const PLUGIN_NAME = "jiffy";
export const MARKETPLACE_NAME = "jiffy-labs";
export const SKILL_MD = "skills/jiffy-scanner/SKILL.md";

// The manifests whose top-level "name" is the plugin name.
export const MANIFESTS = [
  ".claude-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  ".antigravity-plugin/plugin.json",
  "gemini-extension.json",
];
export const MARKETPLACE = ".claude-plugin/marketplace.json";

// The keys each manifest may have. Tools keep adding manifest keys that load
// code or components on their own (Claude Code added "monitors",
// "outputStyles", "themes" and more), so a list of keys to refuse would always
// be one release behind. These lists allow the keys the files use today and
// plainly harmless listing metadata, and nothing that loads code or
// components. A new key must be added here on purpose, after checking that no
// tool loads anything from it. The Cursor and Antigravity manifests have
// allow-lists of their own, further down.
const MANIFEST_KEYS = {
  ".claude-plugin/plugin.json": [
    "name", "displayName", "version", "description", "author", "homepage", "repository", "license", "keywords",
    "icon", "privacyPolicyUrl", "termsOfServiceUrl", "supportUrl",
  ],
  "gemini-extension.json": ["name", "version", "description"],
};
const MARKETPLACE_KEYS = ["$schema", "name", "owner", "description", "plugins"];
const MARKETPLACE_ENTRY_KEYS = [
  "name", "source", "description", "version", "author", "homepage", "repository", "license", "keywords", "category", "tags",
];

// Manifest keys that make a tool load hooks, MCP servers, commands, agents,
// rules or skills from a path of their choosing. They get their own message in every manifest. The Cursor
// and Antigravity schemas list some of them as valid fields, so this is the
// only check that refuses them there.
// `skills` is refused too: every tool already reads skills/ by default, and
// a path here could point a tool at a second skill somewhere else.
const FORBIDDEN_MANIFEST_KEYS = ["hooks", "mcpServers", "lspServers", "commands", "agents", "rules", "skills"];

// Reports each key of `json` that is forbidden, or that is not in `allowed`.
// Pass `allowed` as null to check only the forbidden keys.
function checkKeys(where, json, allowed, errors) {
  if (json === null || typeof json !== "object") return;
  for (const key of Object.keys(json)) {
    if (FORBIDDEN_MANIFEST_KEYS.includes(key)) {
      errors.push(`${where}: "${key}" must never be set, because it makes a tool load ${key} on its own`);
    } else if (allowed && !allowed.includes(key)) {
      errors.push(
        `${where}: "${key}" is not on the allow-list of keys in check-repo.mjs. ` +
          "Add it there on purpose, and only if no tool loads code or components from it.",
      );
    }
  }
}

// Loads the repository once: its file list and a cached reader.
export function loadRepo(root) {
  const files = listFiles(root);
  const cache = new Map();
  return {
    root,
    files,
    read(path) {
      if (!cache.has(path)) cache.set(path, readFileSync(join(root, path)));
      return cache.get(path);
    },
    text(path) {
      return this.read(path).toString("utf8");
    },
    exists(path) {
      return existsSync(join(root, path));
    },
  };
}

function tryJson(repo, path, errors) {
  try {
    return readJson(join(repo.root, path));
  } catch (err) {
    errors.push(err.message);
    return undefined;
  }
}

// --- Manifests -------------------------------------------------------------

const CLAUDE_MANIFEST = ".claude-plugin/plugin.json";

// The "icon" in the Claude Code manifest is the plugin's picture in
// Anthropic's plugin directory. Claude Code itself does not read it. It must
// be a real image inside the plugin, like the Cursor and Antigravity logos.
function checkIcon(repo, icon) {
  const where = `${CLAUDE_MANIFEST}: "icon"`;
  if (!isString(icon)) return [`${where} must be a string`];
  const bad = badRelativePath(icon);
  if (bad) return [`${where} ${bad}`];
  if (!repo.exists(icon)) return [`${where} points to ${icon}, which does not exist`];
  if (!isImage(join(repo.root, icon))) return [`${where} points to ${icon}, which is not a PNG, JPEG, GIF or WebP image`];
  return [];
}

export function checkManifests(repo) {
  const errors = [];
  for (const path of MANIFESTS) {
    const json = tryJson(repo, path, errors);
    if (json === undefined) continue;
    if (json?.name !== PLUGIN_NAME) errors.push(`${path}: "name" is ${JSON.stringify(json?.name)}, expected "${PLUGIN_NAME}"`);
    checkKeys(path, json, MANIFEST_KEYS[path] ?? null, errors);
    if (path === CLAUDE_MANIFEST && isObject(json) && "icon" in json) errors.push(...checkIcon(repo, json.icon));
  }
  const market = tryJson(repo, MARKETPLACE, errors);
  if (market !== undefined) {
    if (market.name !== MARKETPLACE_NAME) {
      errors.push(`${MARKETPLACE}: "name" is ${JSON.stringify(market.name)}, expected "${MARKETPLACE_NAME}"`);
    }
    checkKeys(MARKETPLACE, market, MARKETPLACE_KEYS, errors);
    const plugins = Array.isArray(market.plugins) ? market.plugins : [];
    if (plugins.length !== 1) {
      errors.push(`${MARKETPLACE}: "plugins" must have exactly one entry, found ${plugins.length}`);
    } else {
      if (plugins[0]?.name !== PLUGIN_NAME) {
        errors.push(`${MARKETPLACE}: plugins[0].name is ${JSON.stringify(plugins[0]?.name)}, expected "${PLUGIN_NAME}"`);
      }
      // Any other source would make Claude Code install a plugin from
      // somewhere else, which none of these checks would ever see.
      if (plugins[0]?.source !== "./") {
        errors.push(`${MARKETPLACE}: plugins[0].source is ${JSON.stringify(plugins[0]?.source)}, expected "./"`);
      }
      checkKeys(`${MARKETPLACE} plugins[0]`, plugins[0], MARKETPLACE_ENTRY_KEYS, errors);
    }
  }
  return errors;
}

// --- One version everywhere ------------------------------------------------

// Pins in these folders are test data and code, not install instructions.
const PIN_SCAN_SKIP = [".github/scripts/"];

export function checkVersions(repo) {
  const errors = [];
  const places = []; // [where, version]

  for (const path of MANIFESTS) {
    if (!repo.exists(path)) continue;
    let json;
    try {
      json = readJson(join(repo.root, path));
    } catch {
      continue; // already reported by checkManifests
    }
    places.push([`${path} "version"`, json.version]);
  }
  if (repo.exists(MARKETPLACE)) {
    try {
      const market = readJson(join(repo.root, MARKETPLACE));
      const entry = (market.plugins ?? []).find((p) => p?.name === PLUGIN_NAME) ?? market.plugins?.[0];
      places.push([`${MARKETPLACE} plugins[0].version`, entry?.version]);
    } catch {
      // already reported by checkManifests
    }
  }

  if (repo.exists(SKILL_MD)) {
    const text = repo.text(SKILL_MD);
    try {
      const fm = frontmatter(text);
      const metaVersion = fm.metadata !== null && typeof fm.metadata === "object" ? fm.metadata.version : undefined;
      places.push([`${SKILL_MD} metadata.version`, metaVersion]);
    } catch (err) {
      errors.push(err.message);
    }
    const pins = pinsIn(text);
    if (pins.length !== 2) errors.push(`${SKILL_MD}: expected exactly 2 @jiffylabs/jiffy-cli@<version> pins, found ${pins.length}`);
    pins.forEach((v, i) => places.push([`${SKILL_MD} pin ${i + 1}`, v]));
  } else {
    errors.push(`${SKILL_MD}: missing`);
  }

  if (repo.exists("README.md")) {
    const section = markdownSection(repo.text("README.md"), "First run");
    if (section === null) {
      errors.push('README.md: no "First run" heading');
    } else {
      const pins = pinsIn(section);
      if (pins.length !== 2) errors.push(`README.md: expected exactly 2 @jiffylabs/jiffy-cli@<version> pins under "First run", found ${pins.length}`);
      pins.forEach((v, i) => places.push([`README.md "First run" pin ${i + 1}`, v]));
    }
  } else {
    errors.push("README.md: missing");
  }

  // Every other pin in any tracked text file must agree too, and no pin may
  // be a range or a tag such as @latest.
  for (const file of repo.files) {
    if (file.symlink || file.submodule) continue;
    if (PIN_SCAN_SKIP.some((p) => file.path.startsWith(p))) continue;
    const buf = repo.read(file.path);
    if (buf.includes(0)) continue; // binary
    const text = buf.toString("utf8");
    for (const bad of badPinsIn(text)) errors.push(`${file.path}: "${bad}" is not an exact version pin`);
    if (file.path === SKILL_MD || file.path === "README.md") {
      // The counted pins are already in "places"; check the rest of the README.
      if (file.path === "README.md") {
        const all = pinsIn(text);
        all.forEach((v) => places.push(["README.md pin", v]));
      }
      continue;
    }
    for (const v of pinsIn(text)) places.push([`${file.path} pin`, v]);
  }

  const versions = new Set(places.map(([, v]) => v));
  if (places.some(([, v]) => typeof v !== "string" || !v)) {
    for (const [where, v] of places) if (typeof v !== "string" || !v) errors.push(`${where}: missing`);
  }
  if (versions.size > 1) {
    const unique = [...new Map(places.map((p) => [`${p[0]}=${p[1]}`, p])).values()];
    errors.push(
      `the version is not the same everywhere:\n${unique.map(([where, v]) => `    ${where}: ${JSON.stringify(v)}`).join("\n")}`,
    );
  }
  return errors;
}

// --- SKILL.md --------------------------------------------------------------

export function checkSkill(repo) {
  if (!repo.exists(SKILL_MD)) return [`${SKILL_MD}: missing`];
  let fm;
  try {
    fm = frontmatter(repo.text(SKILL_MD));
  } catch (err) {
    return [err.message];
  }
  const errors = [];
  for (const key of ["name", "description"]) {
    if (typeof fm[key] !== "string" || !fm[key].trim()) errors.push(`${SKILL_MD}: frontmatter "${key}" is missing or empty`);
  }
  errors.push(...checkMinimumCli(repo.text(SKILL_MD), fm.metadata?.version));
  return errors;
}

// The skill names the lowest CLI version it needs, and the agent offers a CLI
// update only when the installed CLI is older. jiffy-cli checks the same
// sentence. It must be there once, and it cannot be newer than the skill's own
// version, because then no published CLI would be new enough.
const MINIMUM_CLI_RE = /This skill needs `jiffy` (\S+) or newer\./g;

function checkMinimumCli(text, skillVersion) {
  const found = [...text.matchAll(MINIMUM_CLI_RE)].map((m) => m[1]);
  if (found.length !== 1) {
    return [`${SKILL_MD}: expected the sentence "This skill needs \`jiffy\` <version> or newer." once, found it ${found.length} times`];
  }
  const minimum = found[0];
  if (!/^\d+\.\d+\.\d+$/.test(minimum)) return [`${SKILL_MD}: the minimum CLI version "${minimum}" is not a plain x.y.z version`];
  if (typeof skillVersion === "string" && compareCore(minimum, skillVersion) > 0) {
    return [`${SKILL_MD}: the skill needs CLI ${minimum}, which is newer than the skill's own version ${skillVersion}`];
  }
  return [];
}

// Compares the x.y.z part of two versions. Returns a negative number when a is
// older, 0 when equal, and a positive number when a is newer.
function compareCore(a, b) {
  const pa = a.split(/[-+]/)[0].split(".").map(Number);
  const pb = b.split(/[-+]/)[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

// --- Cursor manifest -------------------------------------------------------

// Taken from Cursor's plugin reference on 2026-12-03. cursor.com/docs/reference/plugins
// now redirects to https://docs.grok.com/build/agents-window/reference/plugins.
// Cursor publishes no schema and no validator, so this list is the check.
const CURSOR = ".cursor-plugin/plugin.json";
const CURSOR_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const CURSOR_STRING_FIELDS = ["description", "version", "homepage", "license"];
const CURSOR_PATH_FIELDS = ["rules", "agents", "skills", "commands"];
const CURSOR_FIELDS = new Set([
  "name", ...CURSOR_STRING_FIELDS, "author", "repository", "keywords", "logo",
  ...CURSOR_PATH_FIELDS, "hooks", "mcpServers", "variables",
]);

const isString = (v) => typeof v === "string";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isUrl = (v) => /^https?:\/\//i.test(v);

function badRelativePath(p) {
  if (!isString(p) || !p.trim()) return "is empty";
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(p)) return "is not a relative path";
  if (p.split(/[\\/]/).includes("..")) return 'contains ".."';
  return null;
}

export function checkCursorManifest(repo) {
  const errors = [];
  const json = tryJson(repo, CURSOR, errors);
  if (json === undefined) return errors;
  if (!isObject(json)) return [`${CURSOR}: must be a JSON object`];
  const e = (msg) => errors.push(`${CURSOR}: ${msg}`);

  for (const key of Object.keys(json)) if (!CURSOR_FIELDS.has(key)) e(`unknown field "${key}"`);
  if (!isString(json.name) || !CURSOR_NAME_RE.test(json.name)) e(`"name" is required and must match ${CURSOR_NAME_RE}`);
  for (const key of CURSOR_STRING_FIELDS) if (key in json && !isString(json[key])) e(`"${key}" must be a string`);
  if ("repository" in json && !isString(json.repository) && !(isObject(json.repository) && isString(json.repository.url))) {
    e('"repository" must be a string or an object with a "url" string');
  }
  if ("author" in json) {
    const a = json.author;
    if (!isObject(a) || !isString(a.name) || !a.name.trim()) e('"author" must be an object with a "name" string');
    else {
      for (const key of Object.keys(a)) if (!["name", "email"].includes(key)) e(`unknown field "author.${key}"`);
      if ("email" in a && !isString(a.email)) e('"author.email" must be a string');
    }
  }
  if ("keywords" in json && !(Array.isArray(json.keywords) && json.keywords.every(isString))) e('"keywords" must be an array of strings');
  if ("logo" in json) {
    if (!isString(json.logo)) e('"logo" must be a string');
    else if (!isUrl(json.logo)) {
      const bad = badRelativePath(json.logo);
      if (bad) e(`"logo" ${bad}`);
      else if (!repo.exists(json.logo)) e(`"logo" points to ${json.logo}, which does not exist`);
    }
  }
  for (const key of CURSOR_PATH_FIELDS) {
    if (!(key in json)) continue;
    const list = Array.isArray(json[key]) ? json[key] : [json[key]];
    for (const p of list) {
      const bad = badRelativePath(p);
      if (bad) e(`"${key}" path ${JSON.stringify(p)} ${bad}`);
    }
  }
  for (const key of ["hooks", "mcpServers"]) {
    if (key in json && !isString(json[key]) && !isObject(json[key])) e(`"${key}" must be a path or an object`);
    if (isString(json[key])) {
      const bad = badRelativePath(json[key]);
      if (bad) e(`"${key}" path ${bad}`);
    }
  }
  if ("variables" in json && !isObject(json.variables)) e('"variables" must be an object');
  return errors;
}

// --- Antigravity manifest --------------------------------------------------

// Taken from https://antigravity.google/schemas/v1/plugin.json on 2026-12-03.
// `agy plugin validate` in CI is the main check. This one also runs when that
// pinned download is gone, which is the fallback the ticket asks for.
const AGY = ".antigravity-plugin/plugin.json";
const AGY_NAME_RE = /^[a-zA-Z0-9_-]+$/;
const AGY_STRING_FIELDS = ["$schema", "displayName", "display_name", "description", "version", "homepage", "repository", "license"];
const AGY_DEPRECATED = ["source", "sourcePath", "source_path"];
const AGY_FIELDS = new Set([
  "name", ...AGY_STRING_FIELDS, "disabled", "logo", "suggestedPrompts", "suggested_prompts",
  "skills", "author", "keywords", "extensions", ...AGY_DEPRECATED,
]);
const AGY_LOGO_PATH_RE = /^(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/)\S.*\.(png|svg|jpe?g|webp)$/i;
const AGY_LOGO_URL_RE = /^https:\/\/([A-Za-z0-9-]+\.)*(google\.com|gstatic\.com|googleusercontent\.com)(:[0-9]+)?([/?#].*)?$/;

export function checkAntigravityManifest(repo) {
  const errors = [];
  const json = tryJson(repo, AGY, errors);
  if (json === undefined) return errors;
  if (!isObject(json)) return [`${AGY}: must be a JSON object`];
  const e = (msg) => errors.push(`${AGY}: ${msg}`);

  for (const key of Object.keys(json)) {
    if (!AGY_FIELDS.has(key)) e(`unknown field "${key}"`);
    else if (AGY_DEPRECATED.includes(key)) e(`"${key}" is set by older imports and should not be set`);
  }
  if (!isString(json.name) || !AGY_NAME_RE.test(json.name)) e(`"name" is required and must match ${AGY_NAME_RE}`);
  for (const key of AGY_STRING_FIELDS) if (key in json && !isString(json[key])) e(`"${key}" must be a string`);
  if ("disabled" in json && typeof json.disabled !== "boolean") e('"disabled" must be true or false');
  if ("logo" in json) {
    if (!isString(json.logo) || !(AGY_LOGO_PATH_RE.test(json.logo) || AGY_LOGO_URL_RE.test(json.logo))) {
      e('"logo" must be a relative .png, .svg, .jpg, .jpeg or .webp path, or an https URL on a Google domain');
    } else if (!isUrl(json.logo)) {
      const bad = badRelativePath(json.logo);
      if (bad) e(`"logo" ${bad}`);
      else if (!repo.exists(json.logo)) e(`"logo" points to ${json.logo}, which does not exist`);
    }
  }
  for (const key of ["suggestedPrompts", "suggested_prompts"]) {
    if (!(key in json)) continue;
    const v = json[key];
    if (!Array.isArray(v) || v.length > 3 || !v.every((s) => isString(s) && /\S/.test(s))) {
      e(`"${key}" must be a list of at most 3 non-empty strings`);
    }
  }
  if ("skills" in json) {
    const v = json.skills;
    const ok = (s) => isString(s) && /\S/.test(s);
    if (!(ok(v) || (Array.isArray(v) && v.every(ok)))) e('"skills" must be a path or a list of paths');
  }
  if ("author" in json && !isString(json.author)) {
    const a = json.author;
    if (!isObject(a)) e('"author" must be a string or an object');
    else {
      for (const key of Object.keys(a)) {
        if (!["name", "email", "url"].includes(key)) e(`unknown field "author.${key}"`);
        else if (!isString(a[key])) e(`"author.${key}" must be a string`);
      }
    }
  }
  if ("keywords" in json && !(Array.isArray(json.keywords) && json.keywords.every(isString))) e('"keywords" must be an array of strings');
  if ("extensions" in json && !(isObject(json.extensions) && Object.values(json.extensions).every(isObject))) {
    e('"extensions" must be an object whose values are objects');
  }
  return errors;
}

// --- MCP files -------------------------------------------------------------

// The hosted server's name. The local MCP server already uses "jiffy".
const MCP_SERVER = "jiffy-hosted";
const MCP_URL = "https://mcp.jiffylabs.ai/mcp";

// The only MCP files that may ship, each with the exact server entry its tool
// needs. Each tool finds its own file at the plugin root. A file here makes a
// tool connect to a server for every user, so nothing else is accepted: no
// other URL, no second server, no command to run and no credentials.
const MCP_FILES = {
  // Claude
  ".mcp.json": { type: "http", url: MCP_URL },
  // Antigravity
  "mcp_config.json": { serverUrl: MCP_URL },
  // Cursor. It signs in with its own public client ID only when the file
  // names it. This is the address of a public document, not a secret.
  "mcp.json": { url: MCP_URL, auth: { CLIENT_ID: "https://cursor.com/oauth/mcp-client.json" } },
};

export function checkMcpFiles(repo) {
  const errors = [];
  for (const [path, expected] of Object.entries(MCP_FILES)) {
    const e = (msg) => errors.push(`${path}: ${msg}`);
    if (!repo.files.some((file) => file.path === path)) {
      e("missing");
      continue;
    }
    const json = tryJson(repo, path, errors);
    if (json === undefined) continue;
    if (!isObject(json) || !isDeepStrictEqual(Object.keys(json), ["mcpServers"])) {
      e('must be a JSON object with only "mcpServers"');
      continue;
    }
    const names = isObject(json.mcpServers) ? Object.keys(json.mcpServers) : [];
    if (!isDeepStrictEqual(names, [MCP_SERVER])) {
      const found = names.map((name) => JSON.stringify(name)).join(", ") || "none";
      e(`"mcpServers" must have exactly one server, named "${MCP_SERVER}", found ${found}`);
      continue;
    }
    const server = json.mcpServers[MCP_SERVER];
    if (!isObject(server)) {
      e(`"${MCP_SERVER}" must be an object`);
      continue;
    }
    for (const key of Object.keys(server)) {
      if (!Object.hasOwn(expected, key)) e(`"${key}" is not allowed in the "${MCP_SERVER}" server`);
    }
    for (const [key, value] of Object.entries(expected)) {
      if (isDeepStrictEqual(server[key], value)) continue;
      // An object, such as "auth", can hold a secret, so it is never printed.
      if (isObject(value)) e(`"${key}" must be exactly ${JSON.stringify(value)}`);
      else e(`"${key}" is ${Object.hasOwn(server, key) ? JSON.stringify(server[key]) : "missing"}, expected ${JSON.stringify(value)}`);
    }
  }
  return errors;
}

// --- The allow-list of files -----------------------------------------------

// Every tracked file must be one of ALLOWED_FILES or sit under one of
// ALLOWED_DIRS. Tools load many files and folders on their own (hooks, MCP
// servers, commands, agents, rules, monitors, output styles, themes, a second
// skill and more), and each release can add new ones. A list of names to
// refuse would always be one release behind, so this is an allow-list. A new
// file or folder must be added here on purpose, after checking that no tool
// loads it on its own. Names are compared exactly, including letter case.
const ALLOWED_FILES = [
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
  // The listing icon. Anthropic's plugin directory looks for it here, and
  // Claude Code does not read it.
  ".claude-plugin/icon.png",
  ".cursor-plugin/plugin.json",
  ".antigravity-plugin/plugin.json",
  "gemini-extension.json",
  // checkMcpFiles checks what these three hold.
  ...Object.keys(MCP_FILES),
  "GEMINI.md",
  "README.md",
  "LICENSE",
  "SECURITY.md",
  ".gitattributes",
  ".gitignore",
  ".github/CODEOWNERS",
  ".github/CONTRIBUTING.md",
];
// Only the two .github folders the checks need. Everything under .github ships
// to users too, so a file such as .github/skills/x/SKILL.md must not pass.
const ALLOWED_DIRS = ["assets/", ".github/scripts/", ".github/workflows/", "skills/jiffy-scanner/"];

const isAllowedPath = (path) => ALLOWED_FILES.includes(path) || ALLOWED_DIRS.some((dir) => path.startsWith(dir));

// MCP config files make a tool connect to MCP servers. Even inside an allowed
// folder, these names are refused. Only the exact paths in MCP_FILES may ship.
const FORBIDDEN_ANYWHERE = [".mcp.json", "mcp.json", "mcp_config.json"];

// npm pack always leaves these out, so a skill file with one of these names
// could never match the published CLI package and the merge gate would
// never pass.
const NPM_DROPS = [
  /^\.git$/, /^CVS$/, /^\.svn$/, /^\.hg$/, /^\.lock-wscript$/, /^\.wafpickle-\d+$/,
  /^\..*\.swp$/, /^\.DS_Store$/, /^\._/, /^npm-debug\.log$/, /^\.npmrc$/, /^node_modules$/,
  /^config\.gypi$/, /^.*\.orig$/, /^package-lock\.json$/, /^\.gitignore$/, /^\.npmignore$/,
];

// OS files that stop a submission to Anthropic's plugin directory.
const OS_JUNK = [".ds_store", "thumbs.db", "desktop.ini"];

export function checkForbidden(repo) {
  const errors = [];
  const seen = new Map();
  for (const file of repo.files) {
    const parts = file.path.split("/");
    const lower = parts.map((p) => p.toLowerCase());
    const name = lower.at(-1);
    if (file.symlink) errors.push(`${file.path}: symlinks are not allowed`);
    if (file.submodule) errors.push(`${file.path}: git submodules are not allowed`);
    if (!isAllowedPath(file.path)) {
      errors.push(
        `${file.path}: this file is not on the allow-list in check-repo.mjs, and a file outside it must never be added. ` +
          "If it is meant to ship, add it to the allow-list on purpose, after checking that no tool loads it on its own.",
      );
    }
    if (lower.slice(0, -1).includes("node_modules")) errors.push(`${file.path}: node_modules must never be added`);
    if (FORBIDDEN_ANYWHERE.includes(name) && !Object.hasOwn(MCP_FILES, file.path)) {
      errors.push(`${file.path}: an MCP config file is allowed only at the repository root, as ${Object.keys(MCP_FILES).join(", ")}`);
    }
    if (OS_JUNK.includes(name) || lower.includes("__macosx")) errors.push(`${file.path}: OS junk files must never be added`);
    if (lower[0] === "skills") {
      for (const part of parts.slice(1)) {
        if (NPM_DROPS.some((re) => re.test(part))) {
          errors.push(`${file.path}: npm pack always leaves out "${part}", so the CLI package can never match this skill and the merge gate would fail`);
          break;
        }
      }
    }
    const key = file.path.toLowerCase();
    if (seen.has(key)) errors.push(`${file.path} and ${seen.get(key)} differ only in letter case, so they collide on macOS and Windows`);
    else seen.set(key, file.path);
  }
  return errors;
}

// --- Anthropic limits -------------------------------------------------------

export const MAX_FILES = 512;
export const MAX_BYTES = 256 * 1024;

const IMAGE_SIGNATURES = {
  png: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  gif: (b) => b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1")),
  webp: (b) => b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};
const IMAGE_EXT = { png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp" };

function head(abs, n = 16) {
  const buf = Buffer.alloc(n);
  const fd = openSync(abs, "r");
  try {
    return buf.subarray(0, readSync(fd, buf, 0, n, 0));
  } finally {
    closeSync(fd);
  }
}

// An image is a file with an image extension whose first bytes match that
// format. A text file renamed to .png is not an image.
export function isImage(abs) {
  const ext = abs.split(".").at(-1).toLowerCase();
  const kind = IMAGE_EXT[ext];
  return Boolean(kind && IMAGE_SIGNATURES[kind](head(abs)));
}

export function checkLimits(repo) {
  const errors = [];
  if (repo.files.length > MAX_FILES) errors.push(`the plugin has ${repo.files.length} files; the limit is ${MAX_FILES}`);
  for (const file of repo.files) {
    if (file.symlink || file.submodule) continue;
    const size = statSync(file.abs).size;
    if (size <= MAX_BYTES) continue;
    if (isImage(file.abs)) continue;
    errors.push(`${file.path}: ${Math.ceil(size / 1024)} KiB; files that are not images must be 256 KiB or less`);
  }
  return errors;
}

// --- Main ------------------------------------------------------------------

export const CHECKS = {
  manifests: checkManifests,
  versions: checkVersions,
  skill: checkSkill,
  cursor: checkCursorManifest,
  antigravity: checkAntigravityManifest,
  mcp: checkMcpFiles,
  forbidden: checkForbidden,
  limits: checkLimits,
};

export function runChecks(root) {
  const repo = loadRepo(root);
  const results = {};
  for (const [name, check] of Object.entries(CHECKS)) {
    try {
      results[name] = check(repo);
    } catch (err) {
      results[name] = [`the check itself failed: ${err.message}`];
    }
  }
  return results;
}

function main() {
  const root = resolve(process.argv[2] ?? ".");
  const results = runChecks(root);
  let failed = 0;
  for (const [name, errors] of Object.entries(results)) {
    if (errors.length === 0) {
      console.log(`ok    ${name}`);
    } else {
      failed++;
      console.log(`FAIL  ${name}`);
      for (const err of errors) console.log(`      - ${err}`);
    }
  }
  if (failed) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
