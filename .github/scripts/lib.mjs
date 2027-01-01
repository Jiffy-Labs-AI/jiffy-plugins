// Shared helpers for the other scripts in this folder.
// Plain Node with no dependencies. These files ship to users with the plugin,
// so keep them small and easy to read.

import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

// What comes after "@jiffylabs/jiffy-cli@". It is either a quoted value, as
// in @"^1" (the shell removes the quotes, so npm still sees a range), or
// everything up to a space, a quote, a backtick or a closing bracket.
// Trailing sentence punctuation is dropped from an unquoted value. A quoted
// range may have spaces, as in @">=1 <3", so a quoted value that starts like a
// version or a range is read up to its closing quote.
const PIN_TOKEN_RE = /@jiffylabs\/jiffy-cli@(?:(["'])([^"'\s]+|[\dvx*^~<>=][^"'\n]*)\1|([^\s`'")\]]*))/g;

// An exact version: x.y.z with an optional pre-release part.
export const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// Compares two exact versions the way semver orders them. Returns a negative
// number when a is older, 0 when they are equal, and a positive number when a
// is newer. The x.y.z part decides first. With the same x.y.z, a pre-release
// is older than the release, so 1.2.2-rc.1 is older than 1.2.2.
export function compareVersions(a, b) {
  const parse = (v) => {
    const dash = v.indexOf("-");
    return { core: (dash === -1 ? v : v.slice(0, dash)).split("."), pre: dash === -1 ? [] : v.slice(dash + 1).split(".") };
  };
  // Numbers are compared as BigInt, so a number of any length stays exact,
  // and 01 equals 1. Equal numbers go on to the next part.
  const byValue = (x, y) => {
    const d = BigInt(x) - BigInt(y);
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = byValue(pa.core[i], pb.core[i]);
    if (d !== 0) return d;
  }
  if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length;
  // Pre-release parts are compared one by one: numbers by value, numbers
  // before words, and words by their characters. When one list runs out
  // first, it is the older one.
  const isNumber = (s) => /^\d+$/.test(s);
  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    if (isNumber(x) && isNumber(y)) {
      const d = byValue(x, y);
      if (d !== 0) return d;
      continue;
    }
    if (isNumber(x) !== isNumber(y)) return isNumber(x) ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return pa.pre.length - pb.pre.length;
}

// An install or run command that names the CLI with no version at all, such
// as `npm install -g @jiffylabs/jiffy-cli` or `npx @jiffylabs/jiffy-cli`.
// Only flags such as -g or --ignore-scripts may come between the command and
// the package name, so a sentence that happens to mention npx and the package
// is not mistaken for a command. The name may be in quotes.
const UNPINNED_RE =
  /\b(?:npx|bunx|(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|exec|x|dlx|global\s+add))(?:\s+-\S+)*\s+["']?@jiffylabs\/jiffy-cli(?![@\w/-])/g;

// Each pin in the text as { value, shown }: the version as npm sees it, and
// the pin as it is written, for error messages.
function pinTokens(text) {
  return [...text.matchAll(PIN_TOKEN_RE)].map((m) => {
    if (m[2] !== undefined) return { value: m[2], shown: m[0] };
    const value = m[3].replace(/[.,;:!?]+$/, "");
    return { value, shown: `@jiffylabs/jiffy-cli@${value}` };
  });
}

// The exact versions pinned in the text, such as "1.2.1".
export function pinsIn(text) {
  return pinTokens(text)
    .map((t) => t.value)
    .filter((v) => EXACT_VERSION_RE.test(v));
}

// Pins that are not an exact version, such as @latest, @^1.2.0 or @<2.0.0,
// and install commands with no version. Two forms are allowed: the
// placeholder @<version> in the maintainer notes, and a bare
// "@jiffylabs/jiffy-cli@" in prose, with nothing after the @.
export function badPinsIn(text) {
  const bad = pinTokens(text)
    .filter(({ value }) => value !== "" && value !== "<version>" && !EXACT_VERSION_RE.test(value))
    .map((t) => t.shown);
  for (const m of text.matchAll(UNPINNED_RE)) bad.push(m[0]);
  return bad;
}

// Reads and parses a JSON file. The error names the file.
export function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`${path}: cannot read the file (${err.code ?? err.message})`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${path}: not valid JSON (${err.message})`);
  }
}

function isGitRoot(dir) {
  try {
    const top = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return realpathSync(top) === realpathSync(dir);
  } catch {
    return false;
  }
}

// Lists the files under root/sub. Each entry is
// { path, abs, symlink, submodule } where path is relative to root/sub and
// always uses forward slashes.
//
// In a git checkout the list comes from the git index, because users get only
// what git tracks: an ignored .DS_Store or node_modules on a laptop is not
// part of the plugin. Anywhere else (test fixtures) the folder is walked, and
// a .git folder in it is left out. Symlinks are reported and never followed.
//
// Pass { git: false } for a folder that came from outside this repository,
// such as an unpacked npm package. Then git is never run in it, because git
// runs commands that a folder's own .git/config names (core.fsmonitor, for
// example). The folder is always walked, and a .git folder in it is listed
// like any other folder, so that the caller can refuse it.
export function listFiles(root, sub = "", { git = true } = {}) {
  const base = sub ? join(root, sub) : root;
  if (!git) return walk(base, { skipGit: false });
  if (isGitRoot(root)) return listGitFiles(root, sub);
  return walk(base, { skipGit: true });
}

function listGitFiles(root, sub) {
  const args = ["-C", root, "ls-files", "-s", "-z"];
  if (sub) args.push("--", sub);
  const out = execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const prefix = sub ? `${sub.replace(/\/+$/, "")}/` : "";
  const files = [];
  for (const record of out.split("\0")) {
    if (!record) continue;
    // "<mode> <hash> <stage>\t<path>"
    const tab = record.indexOf("\t");
    const mode = record.slice(0, record.indexOf(" "));
    const full = record.slice(tab + 1);
    let abs = join(root, ...full.split("/"));
    // A file deleted from the working tree but not yet from the index does
    // not exist on disk, so there is nothing to check.
    let stat;
    try {
      stat = lstatSync(abs);
    } catch {
      continue;
    }
    files.push({
      path: full.slice(prefix.length),
      abs,
      symlink: mode === "120000" || stat.isSymbolicLink(),
      submodule: mode === "160000",
    });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function walk(base, { skipGit }) {
  const files = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const path = relative(base, abs).split(sep).join("/");
      if (entry.isSymbolicLink()) {
        files.push({ path, abs, symlink: true, submodule: false });
      } else if (entry.isDirectory()) {
        if (skipGit && entry.name === ".git") continue;
        visit(abs);
      } else {
        files.push({ path, abs, symlink: false, submodule: false });
      }
    }
  };
  visit(base);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Removes a trailing YAML comment from an unquoted value: "1.2.1 # note".
function stripYamlComment(raw) {
  return raw.replace(/(^|\s+)#.*$/, "").trim();
}

// Reads a one-line YAML value: quoted or not, with an optional trailing
// comment. An empty value, null or ~ is YAML's null, so it returns null.
function scalar(raw, where) {
  const v = raw.trim();
  const q = v[0];
  if (q === '"' || q === "'") {
    let out = "";
    let i = 1;
    for (; i < v.length; i++) {
      const c = v[i];
      if (q === '"' && c === "\\" && i + 1 < v.length) {
        out += v[++i];
      } else if (c === q && q === "'" && v[i + 1] === "'") {
        out += "'";
        i++;
      } else if (c === q) {
        break;
      } else {
        out += c;
      }
    }
    if (i >= v.length) throw new Error(`${where}: the quoted value has no closing ${q}`);
    // Only a comment may follow the closing quote, and YAML needs a space
    // before the # of a comment.
    const rest = v.slice(i + 1);
    if (rest.trim() && !/^\s+#/.test(rest)) throw new Error(`${where}: unexpected text after the quoted value: ${rest.trim()}`);
    return out;
  }
  const value = stripYamlComment(v);
  return /^(|null|Null|NULL|~)$/.test(value) ? null : value;
}

// An unquoted value that starts with one of these is not plain text in YAML:
// a flow list or map, an anchor, an alias, a tag, a block scalar, or a
// character YAML reserves.
const YAML_INDICATOR_RE = /^[[{&*!|>%@`]/;

// Parses SKILL.md frontmatter. It accepts only the shapes this repository
// uses: "key: value" lines (quoted or not, with an optional comment) and one
// level of nested "key:" blocks, such as metadata.version. Anything else,
// such as a folded "description: >" value, is an error instead of a guess.
// It also refuses these, which real YAML parsers reject: a tab in a line's
// indentation, a key set twice at the same level, ": " in an unquoted
// value, and text after a quoted value other than a comment.
export function frontmatter(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0] !== "---") throw new Error("SKILL.md does not start with a --- frontmatter line");
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new Error("SKILL.md frontmatter has no closing --- line");

  const data = {};
  let block = null;
  let blockKey = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const where = `SKILL.md frontmatter line ${i + 1}`;
    if (/^ *\t/.test(line)) throw new Error(`${where}: the indentation has a tab character. YAML allows only spaces there.`);
    const nested = /^\s+([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line);
    const top = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line);
    const m = top ?? nested;
    if (!m) throw new Error(`${where} has a shape this check does not read: ${line}`);
    const key = m[1];
    const raw = m[2] ?? "";
    const bare = stripYamlComment(raw);
    if (!/^["']/.test(raw.trim())) {
      if (YAML_INDICATOR_RE.test(bare)) {
        throw new Error(`${where}: "${key}" starts with "${bare[0]}", a YAML form this check does not read. Write the value on one line, in quotes.`);
      }
      if (bare.includes(": ")) {
        throw new Error(`${where}: the value of "${key}" has ": " in it, which YAML reads as another key. Put the value in quotes.`);
      }
    }
    if (top) {
      if (Object.hasOwn(data, key)) throw new Error(`${where}: "${key}" is already set. YAML does not allow a key twice.`);
      if (bare === "") {
        block = {};
        blockKey = key;
        data[key] = block;
      } else {
        block = null;
        data[key] = scalar(raw, where);
      }
    } else {
      if (!block) throw new Error(`${where} is indented but is not inside a block`);
      if (bare === "") throw new Error(`${where}: nesting deeper than one level is not read`);
      if (Object.hasOwn(block, key)) throw new Error(`${where}: "${key}" is already set in "${blockKey}". YAML does not allow a key twice.`);
      block[key] = scalar(raw, where);
    }
  }
  return data;
}

// The metadata.version in a SKILL.md text. It throws when the frontmatter
// cannot be read, and returns undefined or null when there is no version.
export function skillVersion(text) {
  const fm = frontmatter(text);
  const meta = fm.metadata !== null && typeof fm.metadata === "object" ? fm.metadata : {};
  return meta.version;
}

// Lists the headings in a Markdown text: { line, first, level, text }, where
// "first" is the first line that belongs to the heading (the text line of a
// setext heading). It follows the CommonMark rules that matter here: lines
// inside a ``` or ~~~ fence are never headings, a fence closes only on a
// line of the same character that is at least as long and has nothing after
// it, an ATX heading may be indented by up to 3 spaces, and a paragraph
// underlined with === or --- is a setext heading.
function headings(lines) {
  const out = [];
  let fence = null;
  let paraStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence.char && f[1].length >= fence.len && !f[2].trim()) fence = null;
      continue;
    }
    if (f && !(f[1][0] === "`" && f[2].includes("`"))) {
      fence = { char: f[1][0], len: f[1].length };
      paraStart = -1;
      continue;
    }
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (atx) {
      out.push({ line: i, first: i, level: atx[1].length, text: (atx[2] ?? "").trim() });
      paraStart = -1;
      continue;
    }
    const setext = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    if (setext && paraStart !== -1) {
      const text = lines.slice(paraStart, i).map((l) => l.trim()).join(" ");
      out.push({ line: i, first: paraStart, level: setext[1][0] === "=" ? 1 : 2, text });
      paraStart = -1;
      continue;
    }
    if (!line.trim()) paraStart = -1;
    else if (paraStart === -1) {
      // A list item, a quote, an indented code line or a thematic break does
      // not start a paragraph that a setext underline could turn into a heading.
      const block = /^(?: {4}|\t| {0,3}(?:[-*+]\s|\d+[.)]\s|>|(?:[-*_][ \t]*){3,}$))/.test(line);
      if (!block) paraStart = i;
    }
  }
  return out;
}

// The section that starts at the given heading and ends at the next heading
// of the same or a higher level. Returns null when the heading is missing.
export function markdownSection(text, title) {
  const lines = text.split(/\r?\n/);
  const all = headings(lines);
  const at = all.findIndex((h) => h.text === title);
  if (at === -1) return null;
  const start = all[at];
  const next = all.slice(at + 1).find((h) => h.level <= start.level);
  return lines.slice(start.line + 1, next ? next.first : lines.length).join("\n");
}
