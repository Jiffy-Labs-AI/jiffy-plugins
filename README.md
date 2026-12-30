# Jiffy

Jiffy checks AI tools for malicious or risky behavior before you install them. This plugin adds the Jiffy Skill (`jiffy-scanner`) to your AI agent. The skill teaches the agent to check Agent Skills, Claude Code plugins and MCP servers with Jiffy before it installs them, and to audit what is already installed on your computer.

There are two ways to run a check, and the skill picks the one that fits:

- **Jiffy's hosted MCP server** checks public GitHub repositories, with nothing to install. The plugin connects Claude Code, Cursor and Antigravity to it.
- **The `jiffy` CLI** runs on your own computer and checks everything else: local folders, private repositories, npm packages and what is already installed.

A check that the skill can read ends in one of four results: block, review, pass or unverified.

## Requirements

- A Jiffy account. Only a guest Quickstart works without one (see "Hosted MCP server" below).
- For the CLI: Node.js 20 or newer, and the `jiffy` CLI (`@jiffylabs/jiffy-cli`). The skill offers to install the CLI the first time it needs it.

## Install

### Claude Code

```text
/plugin marketplace add Jiffy-Labs-AI/jiffy-plugins
/plugin install jiffy@jiffy-labs
```

The plugin connects Claude Code to the hosted MCP server. You sign in in your browser the first time a scan needs your account. If the sign-in page does not open, run `/mcp` and choose `jiffy-hosted`.

Jiffy is also coming soon to Anthropic's plugin directory.

### Cursor

Install Jiffy from the Cursor Marketplace (coming soon).

The plugin connects Cursor to the hosted MCP server. Cursor offers sign-in only after a scan has failed once:

1. Ask the agent for a signed-in scan. It fails with "Unauthorized".
2. Open **Customize**, find `jiffy-hosted` and select **Sign In**.
3. Ask the agent again.

### Gemini CLI

```sh
gemini extensions install https://github.com/Jiffy-Labs-AI/jiffy-plugins
```

Gemini CLI does not connect to the hosted MCP server yet, so the skill uses the CLI there.

### Antigravity

```sh
agy plugin install https://github.com/Jiffy-Labs-AI/jiffy-plugins
```

The plugin connects Antigravity to the hosted MCP server. To sign in:

- **In the app:** open **Plugins > Installed > MCP Servers** and select **Authenticate** next to `jiffy-hosted`. Then copy the code from your browser into the app.
- **In the `agy` CLI:** open `/plugin`, expand `jiffy` under **Installed** and choose **Sign in**.

### Any agent, through skills.sh

```sh
npx skills add Jiffy-Labs-AI/jiffy-plugins
```

The `skills` CLI itself needs Node.js 22.20 or newer. It installs only the skill, not the connection to the hosted MCP server.

## Hosted MCP server

`jiffy-hosted` is Jiffy's own MCP server, at `https://mcp.jiffylabs.ai/mcp`. For a public GitHub repository, the skill offers two checks and asks which one you want before it sends anything:

- **Guest Quickstart** needs no account. You get a link, paste the repository's URL and see the result of a static scan in your browser. The agent cannot see that result, so it does not install anything because of it.
- **A signed-in scan** uses your Jiffy account. You sign in through your browser, and never by pasting a Jiffy token into the chat. The agent reads the result, which follows your organization's policy.

The server reads a repository's default branch, and only the files it recognizes: skills, READMEs, package manifests, MCP configs and agent instruction files. It does not read an MCP server's source code, or a plugin's hooks, commands or agents. So the skill reports a clean result for one of those as unverified, and offers a CLI scan.

## First run

When a check needs the `jiffy` CLI and it is missing, the skill asks you before it installs the CLI. It runs the npm command below, or the pnpm command if pnpm is installed. Both pin the exact CLI version the skill was built for:

```sh
npm install -g --ignore-scripts @jiffylabs/jiffy-cli@1.2.1
pnpm add -g @jiffylabs/jiffy-cli@1.2.1
```

Then it asks you to sign in with `jiffy setup` or `jiffy login`. Both open a sign-in page in your browser. `jiffy setup` also adds Jiffy's install hooks to Claude Code, Codex and Cursor, and runs a first audit of what is already installed (see "Audits" below). Gemini CLI and Antigravity get no hooks, so in those tools only the skill checks installs.

## What is sent to Jiffy

The skill sends nothing by itself. Your AI tool sends what the first item below describes to the hosted MCP server. Everything else is sent to Jiffy at https://app.jiffylabs.ai, together with your sign-in token, by the `jiffy` CLI or, if you connect it, by the Jiffy MCP server.

- **Hosted MCP server.** Once the plugin is installed in Claude Code, Cursor or Antigravity, the tool connects to `https://mcp.jiffylabs.ai/mcp` to list the server's tools, without signing in. A guest Quickstart or a signed-in scan sends the repository's URL. Jiffy then fetches the files it recognizes from GitHub. For a signed-in scan, it runs static, sandboxed and model analysis on them, and keeps a record of the scan with your account, your organization, the URL and the revision. Reading a result sends the scan's ID. The server never receives local files or the list of what you have installed. Its sign-in is separate from the CLI's, and your AI tool keeps it.
- **Sign-in.** `jiffy setup` and `jiffy login` send your computer's name, which Jiffy uses as the label of your sign-in token. `jiffy status` sends only the token.
- **Lookup.** `jiffy scanner lookup`, and the first step of every scan unless you pass `--no-lookup`, send the artifact's public name: the GitHub owner and repository, or the npm package name.
- **Fetching the source.** To scan a remote source, the CLI first downloads it to a temporary folder on your computer and deletes the folder afterwards. It clones git sources with your own git setup and downloads npm packages from your configured registry. Your login details for those sites are never sent to Jiffy.
- **Hash first.** Before a scan or an audit uploads anything, the CLI hashes the files on your computer and asks Jiffy whether your organization has already scanned those exact bytes. If it has, nothing is uploaded.
- **Scan uploads.** Otherwise, `jiffy scanner scan` uploads the artifact's text files with their paths inside the artifact: up to 200 files, 5 MB per file and 20 MB in total. An MCP server that runs on a remote URL has no files to upload; the lookup gets only its scheme, host and port.
- **Audits.** `jiffy audit` checks every installed skill, plugin and MCP server in the same way, so it uploads the text files of each one that your organization has not scanned yet. This includes the first audit that `jiffy setup` runs and the daily background audit described under "Install hooks". With `--offline`, an audit uploads nothing.
- **Never uploaded.** Binary files and files that may hold secrets, such as `.env` files, private keys, `.npmrc` and credential stores, are never uploaded. Symlinks are never followed, so nothing outside the scanned files is read.
- **Audit reports.** `jiffy audit --report` sends each installed skill's `SKILL.md`, and each MCP server's launch command and arguments, to your organization's Jiffy Inventory. It leaves out environment values and headers, cuts every URL down to its scheme, host and port, and drops the values of flags that look like keys, tokens, secrets or passwords. Config files such as `~/.claude.json` are never uploaded. Under `~/.gemini`, only the folders that hold installed extensions, plugins and skills are read. The report also includes each file's path relative to your home folder, and your computer's hostname and operating system.
- **Install hooks.** `jiffy setup` adds Jiffy's hooks to Claude Code, Codex and Cursor, and runs a first `jiffy audit --report` (`--no-audit` skips it). After that, the hook checks the skill and MCP server install commands it recognizes, in the same way as a scan. When an agent session starts and you are signed in, the hook also runs `jiffy audit --report` in the background if the last audit was more than a day ago.
- **Jiffy MCP server.** If you connect the Jiffy MCP server, the skill can also use its tools. `list_installed_artifacts` uploads no files. It sends a content hash of each installed skill and plugin folder, and the URL of each remote MCP server with its user name, password, query string and fragment removed, to look up existing results. `scan_artifact` uploads a folder's text files, so the skill calls it only after you say yes. `get_scan_result` and `list_recent_scans` only read results.
- **On Jiffy's side.** Jiffy's scanner analyzes uploaded files with Google's Gemini models on Vertex AI, and runs the artifact in a test environment that has internet access. It sends web search queries, which can include package or author names, to Tavily. Before scanning an audit report file of 8 KB or less, Jiffy masks secrets in it and sends it to OpenAI to find personal information.
- **Local AI.** With `--local-ai apple`, Apple's on-device model reviews the files on your computer. With `--local-ai claude`, the CLI runs your own Claude Code, which sends up to 120,000 characters of the artifact to Anthropic under your own Claude account, not through Jiffy. Both are off unless you choose them.
- **Offline mode.** With `--offline`, nothing is sent to Jiffy. Only the checks on your computer run, so the best possible result is unverified.

Read the [Jiffy privacy policy](https://jiffylabs.ai/privacy-policy) for how Jiffy handles your data.

## Example prompts

- "Is the vercel-labs/agent-skills web-design-guidelines skill safe?"
- "Install the filesystem MCP server" (the skill scans it with Jiffy first)
- "Audit my AI tools and fix what you find" (the audit covers Claude Code, Codex, Cursor, Claude Desktop, VS Code, Gemini CLI and Antigravity)

## Support

Open an issue on [GitHub Issues](https://github.com/Jiffy-Labs-AI/jiffy-plugins/issues), or email hello@jiffylabs.ai.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
