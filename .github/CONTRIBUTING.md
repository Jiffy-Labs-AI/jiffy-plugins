# Contributing

These notes are for the maintainers of this repository.

## Where the skill is edited

jiffy-cli is the skill's source of truth. Edit the skill there, and never edit `skills/jiffy-scanner/` here. This repository copies that folder from a published CLI release on npm. See "Syncing the skill from a CLI release" below.

Every CLI release from 1.2.1 on bundles the skill. From CLI 1.2.1, `jiffy setup` and `jiffy audit` treat any difference between the Claude Code plugin's skill and the CLI's copy at the same version as a modified skill: setup turns the plugin off and the audit blocks it. The audit also blocks a changed copy in the Gemini CLI extension and the Antigravity plugin. The CLI does not check the plugin's copy in Cursor yet. So the copy that a CLI release bundles must match this folder file for file, with nothing left out. The `merge-gate` check (see "Checks" below) checks this before a skill change merges.

## One version everywhere

Every manifest and the skill use the same version. It is the skill's `metadata.version`, which jiffy-cli sets to the version of the CLI release that first bundles the skill. A later CLI release may bundle the same skill unchanged, so this version can be lower than the newest CLI release. The sync script sets the version in all of these places, and `repo-checks` checks that they agree:

- `.claude-plugin/plugin.json`: `version`
- `.claude-plugin/marketplace.json`: the `version` of the `jiffy` entry
- `.cursor-plugin/plugin.json`: `version`
- `.antigravity-plugin/plugin.json`: `version`
- `gemini-extension.json`: `version`
- `skills/jiffy-scanner/SKILL.md`: `metadata.version`, and the two `@jiffylabs/jiffy-cli@<version>` install pins
- `README.md`: the two `@jiffylabs/jiffy-cli@<version>` install commands under "First run"

## Syncing the skill from a CLI release

After a CLI release is published to npm, copy its skill here from the repository root:

```sh
node .github/scripts/sync-skill.mjs <version>
```

`<version>` must be an exact CLI version that is on npm. The script refuses a tag such as `latest` or a range before it downloads anything. It also refuses to run when a path it writes, or a folder above one, is a symlink. It downloads the package from the public npm registry with `npm pack`, which never runs install scripts. It never runs anything from the package and never runs git inside it. It checks the package's `skills/jiffy-scanner/` folder:

- `SKILL.md` exists, and no file is a symlink, has a CR byte or is part of a `.git` folder in any letter case.
- `metadata.version` is an exact version.
- `SKILL.md` has exactly two install pins, and every pin in the skill is at that version. No pin is a tag or a range.

It refuses a release whose skill `metadata.version` is older than the one in this repository, so a typo in `<version>` cannot take the skill back. The message names both versions, and nothing is changed. It compares the skill's version, not the CLI version you give, because a later CLI release can bundle an older skill. If this repository's `SKILL.md` has no version, for example after a sync that stopped halfway, it uses the version in `.claude-plugin/plugin.json`. To go back to an older skill on purpose, add `--allow-older`:

```sh
node .github/scripts/sync-skill.mjs <version> --allow-older
```

It also works out the new manifests and README before it writes anything. If any check fails, it changes nothing.

It compares the skill folder the way the merge gate does, from the files that git tracks, so a file that git ignores, such as `.DS_Store`, is not a change. If the folders differ, it replaces `skills/jiffy-scanner/` with the package's folder, so a file that the release no longer has is removed, and it lists every file it removes. It sets the skill's `metadata.version` in every manifest and in every install pin in the README, and changes nothing else in those files. If everything already matches, it says so and writes nothing. If a write fails halfway, it prints a command that restores only the files it writes.

The script runs on macOS and Linux only, like `merge-gate.mjs`. Both run `npm` with Node's `execFile`, which cannot start `npm.cmd` on Windows.

Then:

1. `git add -A skills/jiffy-scanner`. The merge gate and `check-repo.mjs` list this repository's files from the git index, so they see a new file only after `git add`.
2. Run the checks (see "Checks" below), including `node .github/scripts/merge-gate.mjs`.
3. Open a pull request titled `chore(skill): sync jiffy-scanner from CLI <version>`.

## Pull requests

`main` changes only through pull requests, and pull requests are squash-merged. Titles use the form `type(scope): imperative summary`, followed by the ticket key in square brackets when there is one.

## What the plugin may ship

The Claude Code marketplace entry uses `source: "./"`, so the whole repository is the plugin and every file in it ships to users. Anthropic's plugin directory is the one exception: it sees the `claude-directory` branch, which has every file except `.github/` (see "Anthropic's plugin directory and the `claude-directory` branch" below). Each tool also loads some files, folders and manifest keys on its own, such as hooks, MCP servers, commands, agents, rules, monitors, output styles and themes, and new tool releases add more. A list of names to refuse would always be one release behind, so `repo-checks` uses allow-lists instead:

- Every file that git tracks must be one of these files, or sit under `assets/`, `.github/` or `skills/jiffy-scanner/`: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.claude-plugin/icon.png`, `.cursor-plugin/plugin.json`, `.antigravity-plugin/plugin.json`, `gemini-extension.json`, `.mcp.json`, `mcp_config.json`, `mcp.json`, `GEMINI.md`, `README.md`, `LICENSE`, `SECURITY.md`, `.gitattributes` and `.gitignore`. Anything else fails, including a second skill folder such as `skills/helper/`.
- `.claude-plugin/plugin.json`, the marketplace file (its top level and its plugin entry) and `gemini-extension.json` may use only the keys on their allow-lists. These are the keys the files use today and plain listing metadata, such as `category` and `tags` in the marketplace entry. The marketplace entry's `source` must stay `"./"`. The Cursor and Antigravity manifests may use only the fields in each tool's own schema.
- `hooks`, `mcpServers`, `lspServers`, `commands`, `agents` and `rules` are refused in every manifest, including the Cursor and Antigravity ones, whose schemas allow some of them. MCP servers come only from the three files below.

Three MCP files at the repository root connect a tool to Jiffy's hosted MCP server, `https://mcp.jiffylabs.ai/mcp`. Each tool finds its own file, so no manifest names them:

| File | Tool | What the `jiffy-hosted` entry holds |
| --- | --- | --- |
| `.mcp.json` | Claude | `type` (`http`) and `url` |
| `mcp_config.json` | Antigravity | `serverUrl` |
| `mcp.json` | Cursor | `url`, and `auth` with Cursor's own public `CLIENT_ID` |

The entries are in `MCP_FILES` in `check-repo.mjs`, and `repo-checks` compares each file's text with them, character for character. So another URL, a second server, a repeated key, a command, a header or a client secret fails, and so does an MCP file anywhere else. The server is named `jiffy-hosted`, because `jiffy` is the local MCP server. To test against another server, change the URL in a copy of the plugin outside this repository, and never commit it. Gemini CLI reads MCP servers only from `gemini-extension.json`, which has none, so it does not connect to the hosted server.

`.claude-plugin/icon.png` is the only file in `.claude-plugin/` besides the manifests. It is the plugin's picture in Anthropic's directory, which looks for it there, and `icon` in `.claude-plugin/plugin.json` names it. Claude Code does not read it. Cursor and Antigravity use `assets/logo.png`, the same picture. `repo-checks` checks that `icon` names a real image inside the plugin.

The allow-lists are in `check-repo.mjs`. To ship a new file, folder or manifest key, add it to the allow-list there on purpose, after you check that no tool loads anything from it on its own.

Even inside the allowed folders, never add:

- an MCP config file (`.mcp.json`, `mcp.json` or `mcp_config.json`). Only the three at the repository root may ship.
- `node_modules/`
- OS files such as `.DS_Store`, `Thumbs.db` or `desktop.ini`
- symlinks or git submodules
- secrets of any kind

Under `skills/jiffy-scanner/`, also never add a file that `npm pack` always leaves out, such as `.gitignore`, `.npmrc`, `.DS_Store` or `package-lock.json`. The CLI package could never contain it, so the merge gate would fail on every pull request.

Keep every file that is not an image at 256 KiB or less, and keep the whole repository at 512 files or fewer. These are the limits for Anthropic's plugin directory.

## Checks

Two workflows run on every pull request. The scripts they run are in `.github/scripts/`. They are plain Node with no dependencies, and they ship to users with the rest of the repository, so keep them small.

`ci.yml` runs four checks. The `main` ruleset should require all four, and a maintainer adds each one to the ruleset in the repository settings. A check blocks a merge only after it is added there. The four checks are:

- `repo-checks` runs `check-repo.mjs` and the tests. It checks that the five manifests are valid JSON, that the plugin is named `jiffy` in the four plugin manifests and in the marketplace's plugin entry, that the marketplace itself is named `jiffy-labs`, that the version is the same in every place listed above, that SKILL.md has a `name` and a `description`, that SKILL.md names the lowest CLI version it needs once ("This skill needs `jiffy` <version> or newer."), no newer than the skill's own version, the Cursor and Antigravity manifests' fields, the three MCP files, the allow-lists of files and manifest keys (see "What the plugin may ship"), and the size limits. It also checks every other `@jiffylabs/jiffy-cli@<version>` pin in the repository. It refuses a tag or a range, such as `@latest`, in place of a version, and an install command with no version at all.
- `claude-validate`, `gemini-validate` and `antigravity-validate` run each tool's own validator. `agy plugin validate` runs without `--strict`, because Antigravity always warns that it never loads `GEMINI.md`, `.mcp.json` and `mcp.json`. Those files are for Gemini CLI, Claude and Cursor, so the warnings are expected. If Google removes the pinned Antigravity build, `antigravity-validate` passes with a warning and the schema check in `repo-checks` covers for it until someone updates the build (see "Bumping a validator").

No script checks the workflows themselves, so review changes to `.github/workflows/` by hand. Every action is pinned to a full commit hash, every workflow sets `permissions: contents: read` at the top, and no workflow uses `pull_request_target`.

`merge-gate.yml` runs `merge-gate.mjs`. It downloads the CLI version that SKILL.md pins from npm and checks that its `skills/jiffy-scanner/` matches this repository's folder file for file. It compares files with the npm package, not with jiffy-cli's repository, because jiffy-cli is private and the npm package is what users get. The check becomes required once CLI 1.2.1 is on npm. Until then it fails on every pull request without blocking the merge.

Run the same checks on your own computer, from the repository root:

```sh
node .github/scripts/check-repo.mjs
node --test .github/scripts/*.test.mjs
node .github/scripts/merge-gate.mjs
```

`check-repo.mjs` and `merge-gate.mjs` read the files that git tracks, so `git add` a new file before you run them.

### The release order for a skill change

1. Change the skill in jiffy-cli. A skill that differs from the npm release at its `metadata.version` needs the next unreleased version, set the same in `metadata.version`, both install pins and jiffy-cli's `package.json`.
2. Publish that CLI release to npm.
3. Here, run `node .github/scripts/sync-skill.mjs <version>` with that release's version, and open a pull request (see "Syncing the skill from a CLI release").
4. When every check passes, including `merge-gate`, squash-merge the pull request. If another pull request changes files that ship, such as an MCP file or the README, and belongs in the same release, wait until it is approved and tested too. Then merge it straight after this one. Claude Code sends users new files only when the version changes, so anyone who updates between the two merges misses the second one until the next version.
5. Tag the merge commit of the release's last pull request with the skill's version and push the tag. That is the sync pull request, or the one you merged straight after it in step 4. An earlier commit would leave the later files out of Anthropic's directory. Only maintainers can push the tag, through the bypass of the "release tags" ruleset. Find the merge commit with `git log --oneline origin/main`, and tag it by its hash, because a pull request that is not part of the release may have been merged after it:

   ```sh
   git fetch origin
   git log --oneline -5 origin/main
   git tag vX.Y.Z <merge commit>
   git push origin vX.Y.Z
   ```

6. Refresh the `claude-directory` branch, check the commit, and push it with the bypass of the `claude-directory` ruleset (see "Anthropic's plugin directory and the `claude-directory` branch" below):

   ```sh
   git fetch origin +claude-directory:claude-directory
   node .github/scripts/refresh-claude-directory.mjs vX.Y.Z
   git show --stat claude-directory
   git push origin claude-directory
   ```

7. Anthropic's directory picks up the new commit, about every 6 hours, or within minutes once the Claude GitHub App is connected after the first publish.
8. An Anthropic reviewer checks the new version and publishes it. Auto-publish is off, so every version waits for a reviewer.

### Bumping a validator

The validator versions are set once, in the `env` block at the top of `ci.yml`. Bump one at a time, and read its release notes for new rules first. Google publishes no pinned download or checksum for the Antigravity CLI, so `AGY_VERSION`, `AGY_BUILD` and `AGY_SHA256` must change together. Download the new build once, compute its sha256 yourself and check that `agy plugin validate ./` passes before you commit.

## Anthropic's plugin directory and the `claude-directory` branch

Anthropic's plugin directory validates the whole branch it tracks as the plugin, and the CI tooling in `.github/` fails that validation: scripts are accepted only from Verified organizations, and host names in the scripts read as possible credential use. So the directory tracks the `claude-directory` branch instead of `main`. That branch holds the newest release's files without `.github/`, and nothing else. Every commit pushed there starts a new scan and review at Anthropic, so it moves only for a release, never for each merge to `main`.

Only Anthropic's directory uses `claude-directory`. Gemini CLI, `/plugin marketplace add`, Cursor, Antigravity and skills.sh install from `main`, so the checks on `main` stay their protection.

Never edit `claude-directory` by hand. Only `refresh-claude-directory.mjs` changes it. The `claude-directory` ruleset refuses deletion, force pushes and every update except from repository admins and Maintain roles, who push the refresh with its bypass. The ruleset requires no status checks: the branch has no `.github/`, so no workflow runs on it, and a required check could never pass.

A change on `main` outside `.github/`, such as a README edit or a new icon, reaches the directory only with the next release tag. A tag comes only with a new skill version, because the tag must equal the version in every place that "One version everywhere" lists.

### The refresh script

Run it after `git fetch origin --tags` and `git fetch origin +claude-directory:claude-directory`. The second command makes the local branch equal to `origin/claude-directory`, and drops any refresh here that was never pushed, which you can make again. It fails while `claude-directory` is checked out, and so does the script.

```sh
node .github/scripts/refresh-claude-directory.mjs vX.Y.Z
```

It commits the tag's files without `.github/` on top of the local `claude-directory` branch, with the message `chore(claude-directory): sync from vX.Y.Z (<short sha>)`. The whole tree comes from the tag, so a file that the tag no longer has is removed too. If the branch already matches the tag, it says so and commits nothing. It uses only local git, never the network, and it never changes the working tree or the index. It never pushes: it prints the next steps and a command that undoes the commit before you push it.

It checks everything before it commits, and refuses:

- anything other than one release tag `vX.Y.Z`, such as a branch name, a range or a pre-release
- a tag that does not exist here. It looks only at tags, so a branch with the same name is never used.
- a tag that is not on `origin/main`, because only `main` has passed the required checks
- a tag whose version is missing or different in any place that "One version everywhere" lists
- a missing local `claude-directory` branch, a `claude-directory` branch that is checked out in any worktree, and a local branch that does not have every commit of `origin/claude-directory`

### The drift check

The `claude-directory` workflow runs every day and can be run by hand. It runs `node .github/scripts/refresh-claude-directory.mjs --check`, which fails when `origin/claude-directory` differs from the newest `vX.Y.Z` tag without `.github/`, or when that tag would be refused. It fails between pushing a new tag and pushing the refresh. It is not a required check and does not run on pull requests.

GitHub turns off scheduled workflows in a public repository after 60 days without activity in it. If that happens, turn the workflow back on in the Actions tab.
