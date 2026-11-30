# Jiffy

Jiffy checks AI tools for malicious or risky behavior before you install them. This plugin adds the Jiffy Skill (`jiffy-scanner`) to your AI agent. The skill teaches the agent to check Agent Skills, Claude Code plugins and MCP servers with Jiffy before it installs them, and to audit what is already installed on your computer.

The checks run through the `jiffy` CLI on your own computer. It signs in to your Jiffy account, sends the files to Jiffy, and returns one of four results: block, review, pass or unverified.

## Requirements

- Node.js 20 or newer
- The `jiffy` CLI (`@jiffylabs/jiffy-cli`). The skill offers to install it the first time it needs it.
- A Jiffy account

## Install

### Claude Code

```text
/plugin marketplace add Jiffy-Labs-AI/jiffy-plugins
/plugin install jiffy@jiffy-labs
```

Jiffy is also coming soon to Anthropic's plugin directory.

### Cursor

Install Jiffy from the Cursor Marketplace (coming soon).

### Gemini CLI

```sh
gemini extensions install https://github.com/Jiffy-Labs-AI/jiffy-plugins
```

### Antigravity

```sh
agy plugin install https://github.com/Jiffy-Labs-AI/jiffy-plugins
```

### Any agent, through skills.sh

```sh
npx skills add Jiffy-Labs-AI/jiffy-plugins
```

The `skills` CLI itself needs Node.js 22.20 or newer.

## First run

When the skill needs Jiffy and the `jiffy` CLI is missing, the skill asks you before it installs the CLI. It uses one of these commands, with the exact CLI version it was built for:

```sh
pnpm add -g @jiffylabs/jiffy-cli
npm install -g --ignore-scripts @jiffylabs/jiffy-cli
```

Then it asks you to sign in with `jiffy setup` or `jiffy login`. Both open a sign-in page in your browser. `jiffy setup` also adds Jiffy's install hooks to your AI tools.

## What is sent to Jiffy

- **Hash first.** Before a scan uploads anything, the CLI hashes the files on your computer and asks Jiffy whether your organization has already scanned those exact bytes. If it has, nothing is uploaded.
- **Never uploaded.** Binary files and files that may hold secrets, such as `.env` files, private keys, `.npmrc` and credential stores, are never uploaded. Symlinks are never followed, so nothing outside the scanned files is read.
- **Audit reports.** `jiffy audit --report` sends each installed skill's `SKILL.md`, and each MCP server's launch command and arguments, to your organization's Jiffy Inventory. It leaves out environment values and headers, cuts every URL down to its scheme, host and port, and drops the values of flags that look like keys, tokens, secrets or passwords. Config files such as `~/.claude.json` are never uploaded.
- **Offline mode.** With `--offline`, nothing is sent to Jiffy. Only the checks on your computer run, so the best possible result is unverified.

Read the [Jiffy privacy policy](https://jiffylabs.ai/privacy-policy) for how Jiffy handles your data.

## Example prompts

- "Is the vercel-labs/agent-skills web-design skill safe?"
- "Install the filesystem MCP server" (the skill scans it with Jiffy first)
- "Audit my AI tools and fix what you find"

## Support

Open an issue on [GitHub Issues](https://github.com/Jiffy-Labs-AI/jiffy-plugins/issues), or email hello@jiffylabs.ai.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
