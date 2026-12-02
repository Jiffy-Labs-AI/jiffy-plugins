# Contributing

These notes are for the maintainers of this repository.

## Where the skill is edited

`skills/jiffy-scanner/` is a copy of the skill in jiffy-cli for now, so make skill changes in jiffy-cli and copy them here. Once JIF-1562 lands, this repository becomes the skill's source of truth, and the skill is edited here.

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
