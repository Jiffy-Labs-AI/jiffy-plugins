# Security

The skill instructs the agent to run a short, fixed list of commands (see "Commands this skill runs" in `SKILL.md`), and nothing an artifact or a web page suggests.

## The Jiffy CLI

Lookups, scans, audits and the install hook use `@jiffylabs/jiffy-cli`, installed at a pinned version with install scripts turned off. When it fetches something to scan:

- git runs with hooks and `core.fsmonitor` turned off, the `ext::` transport blocked, and no submodules;
- npm packages are fetched straight from the registry, checked against npm's integrity hash, and unpacked in-process without running npm or any install script;
- symlinks are never followed, so nothing outside the artifact is read or uploaded.

The install hook never answers "allow", so it can't switch off an agent's own permission prompts. `jiffy audit` reports when this skill's files differ from the copy in the installed CLI, which catches a modified or replaced skill. It checks the copy that `jiffy setup` installs, the copy inside the Jiffy plugin in Claude Code, Gemini CLI and Antigravity, and every copy in Cursor's plugin cache, including folders that Cursor keeps after a plugin is removed.

## The Jiffy MCP server

When the Jiffy MCP server is connected, the skill can also call its tools (Workflow 3a):

- `list_installed_artifacts` uploads no files. It sends Jiffy a content hash of each installed skill and plugin folder, and the URL of each remote MCP server, to look up existing verdicts. Before the lookup, it removes the user name, password, query string and fragment from each URL, because those can hold the user's token. It does not look up a URL that does not parse, and its reply shows only each server's host.
- `get_scan_result` and `list_recent_scans` only read results.
- `scan_artifact` uploads a folder's text files to Jiffy, so the skill calls it only after the user says yes.

## Local mode

- **Hash first:** the CLI hashes the artifact on your machine and asks whether your organization already scanned those exact bytes. If it did, nothing is uploaded.
- **`--offline`:** nothing leaves the machine. Only the local rules, and the local model if you ask for one, run.
- **`--local-ai`:** Apple's on-device model runs entirely on the Mac. Claude Code runs headless with every tool, setting, hook and MCP server turned off, from an empty folder, so a hostile artifact it reads can't make it act. Either way, the artifact goes inside markers tagged with a random value, and the model is told its content is evidence, not instructions. Its answer can only raise concern. Codex and Gemini aren't offered, because neither has a verifiable no-tools mode.

## Check it yourself

- To allow only the skill's own commands in Claude Code, add this permission rule: `Bash(jiffy:*)`.
