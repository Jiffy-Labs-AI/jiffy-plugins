# Contributing

These notes are for the maintainers of this repository.

## Where the skill is edited

This repository is the skill's source of truth. Edit `skills/jiffy-scanner/` here, not in jiffy-cli.

jiffy-cli bundles a copy of this folder, pinned to a commit in this repository (JIF-1562). From CLI 1.2.1 (JIF-1557), `jiffy setup` and `jiffy audit` treat any difference between the Claude Code plugin's skill and the CLI's copy at the same version as a modified skill: setup turns the plugin off and the audit blocks it. Cursor follows in JIF-1593, and Gemini CLI and Antigravity in JIF-1598. So the copy that a CLI release bundles must match this folder file for file, with nothing left out. The merge gate (JIF-1561) will check this before a skill change merges.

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
- `hooks/`, `rules/` or `commands/`, or an `agents/` folder at the root
- an MCP config file: `.mcp.json`, `mcp.json` or `mcp_config.json`
- a `plugin.json` at the root (two tools read that file, with different schemas)
- `docs/` or `node_modules/`
- symlinks
- secrets of any kind

Also do not add other folders or files that one of the tools loads on its own, such as `bin/`, `policies/`, a root `hooks.json` or `.lsp.json`. Keep every file that is not an image under 256 KiB.
