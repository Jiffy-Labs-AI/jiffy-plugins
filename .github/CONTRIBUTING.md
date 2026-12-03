# Contributing

These notes are for the maintainers of this repository.

## Where the skill is edited

This repository is the skill's source of truth. Edit `skills/jiffy-scanner/` here, not in jiffy-cli.

jiffy-cli bundles a copy of this folder, pinned to a commit in this repository (JIF-1562). From CLI 1.2.1 (JIF-1557), `jiffy setup` and `jiffy audit` treat any difference between the Claude Code plugin's skill and the CLI's copy at the same version as a modified skill: setup turns the plugin off and the audit blocks it. Cursor follows in JIF-1593, and Gemini CLI and Antigravity in JIF-1598. So the copy that a CLI release bundles must match this folder file for file, with nothing left out. The `merge-gate` check (see "Checks" below) checks this before a skill change merges.

The skill was last synced from jiffy-cli `main` at commit 6c5bc1d. Until JIF-1562 lands, jiffy-cli still has its own copy. If someone changes the skill there, bring the change here too, so it is not lost when jiffy-cli starts building from this repository.

## One version everywhere

Every manifest and the skill use the same version. It is the version of the `jiffy` CLI release that bundles the skill. When the version changes, change all of these in the same pull request:

- `.claude-plugin/plugin.json`: `version`
- `.claude-plugin/marketplace.json`: the `version` of the `jiffy` entry
- `.cursor-plugin/plugin.json`: `version`
- `.antigravity-plugin/plugin.json`: `version`
- `gemini-extension.json`: `version`
- `skills/jiffy-scanner/SKILL.md`: `metadata.version`, and the two `@jiffylabs/jiffy-cli@<version>` install pins
- `README.md`: the two `@jiffylabs/jiffy-cli@<version>` install commands under "First run"

## Pull requests

`main` changes only through pull requests, and pull requests are squash-merged. Titles use the form `type(scope): imperative summary [JIF-123]`.

## Files that must never be added

The Claude Code marketplace entry uses `source: "./"`, so the whole repository is the plugin and every file in it ships to users. Some tools also load certain files on their own. Never add:

- `CLAUDE.md` or `AGENTS.md` at the root
- a `hooks/`, `rules/`, `commands/`, `agents/` or `docs/` folder at the root. The tools look for these folders only at the root, so a folder with the same name deeper down is fine.
- `node_modules/`, anywhere
- an MCP config file anywhere: `.mcp.json`, `mcp.json` or `mcp_config.json`
- `hooks`, `mcpServers`, `lspServers`, `commands`, `agents` or `rules` in a manifest. Tools load these from the manifest just as they load the files above.
- a `plugin.json` at the root (two tools read that file, with different schemas)
- symlinks
- secrets of any kind

Also do not add other folders or files that one of the tools loads on its own, such as a root `bin/` or `policies/` folder, or a root `hooks.json` or `.lsp.json`. Keep every file that is not an image at 256 KiB or less, and keep the whole repository at 512 files or fewer. These are the limits for Anthropic's plugin directory.

Under `skills/`, also never add a file that `npm pack` always leaves out, such as `.gitignore`, `.npmrc`, `.DS_Store` or `package-lock.json`. The CLI package could never contain it, so the merge gate would fail on every pull request.

## Checks

Two workflows run on every pull request. The scripts they run are in `.github/scripts/`. They are plain Node with no dependencies, and they ship to users with the rest of the repository, so keep them small.

`ci.yml` runs four checks, which are required on `main`:

- `repo-checks` runs `check-repo.mjs` and the tests. It checks that the five manifests are valid JSON and use the name `jiffy`, that the version is the same in every place listed above, that SKILL.md has a `name` and a `description`, the Cursor and Antigravity manifests' fields, the files that must never be added, and the size limits. It also checks every other `@jiffylabs/jiffy-cli@<version>` pin in the repository. It refuses a tag or a range, such as `@latest`, in place of a version, and an install command with no version at all.
- `claude-validate`, `gemini-validate` and `antigravity-validate` run each tool's own validator. `agy plugin validate` runs without `--strict`, because Antigravity always warns that it never loads `GEMINI.md`. That file is for Gemini CLI, so the warning is expected. If Google removes the pinned Antigravity build, `antigravity-validate` passes with a warning and the schema check in `repo-checks` covers for it until someone updates the build (see "Bumping a validator").

No script checks the workflows themselves, so review changes to `.github/workflows/` by hand. Every action is pinned to a full commit hash, every workflow sets `permissions: contents: read` at the top, and no workflow uses `pull_request_target`.

`merge-gate.yml` runs `merge-gate.mjs`. It downloads the CLI version that SKILL.md pins from npm and checks that its `skills/jiffy-scanner/` matches this repository's folder file for file. It compares files, never commits: pull requests are squash-merged, so the commit that jiffy-cli pinned never lands on `main`, but the files are the same. The check becomes required once CLI 1.2.1 is on npm (JIF-1599). Until then it fails on every pull request without blocking the merge.

Run the same checks on your own computer, from the repository root:

```sh
node .github/scripts/check-repo.mjs
node --test .github/scripts/*.test.mjs
node .github/scripts/merge-gate.mjs
```

`check-repo.mjs` reads the files that git tracks, so `git add` a new file before you run it.

### The release order for a skill change

1. Open a pull request here.
2. jiffy-cli pins a commit from that pull request's branch (JIF-1562).
3. The CLI release is published to npm.
4. Re-run the `merge-gate` check on the pull request. A failed result does not update by itself after the release is published.
5. Squash-merge the pull request.

### Bumping a validator

The validator versions are set once, in the `env` block at the top of `ci.yml`. Bump one at a time, and read its release notes for new rules first. Google publishes no pinned download or checksum for the Antigravity CLI, so `AGY_VERSION`, `AGY_BUILD` and `AGY_SHA256` must change together. Download the new build once, compute its sha256 yourself and check that `agy plugin validate ./` passes before you commit.
