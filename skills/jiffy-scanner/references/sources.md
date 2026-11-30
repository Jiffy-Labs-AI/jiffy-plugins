# Sources `jiffy scanner scan` accepts

The same sources the `skills` CLI installs from, plus MCP server packages and local paths.

| Target | Example | What is scanned |
| --- | --- | --- |
| GitHub shorthand | `acme/skills` | The whole repository |
| One skill by name | `acme/skills@review`, or `acme/skills --skill review` | That skill's folder |
| A path in a repository | `acme/skills/tools/review` | That folder |
| A ref | `acme/skills#v1.2.0`, `acme/skills#v1.2.0@review` | The tag, branch or full commit SHA |
| GitHub or GitLab URL | `https://github.com/acme/skills/tree/main/skills/review` | The ref and folder in the URL |
| Other git remotes | `git@github.com:acme/private.git`, `https://dev.azure.com/org/p/_git/repo` | Cloned with the user's own git credentials |
| MCP server on npm | `npm:@modelcontextprotocol/server-filesystem`, `npm:task-master-ai@1.2.0` | The published package, integrity-checked against npm |
| Local path | `./my-skill`, `~/.claude/skills/foo`, `/path/to/mcp-server` | Those files |

Registry listings are not sources themselves. skills.sh and skills.mp list skills hosted on GitHub, so pass the `owner/repo` or GitHub URL the listing links to. An entry in the MCP Registry or GitHub's MCP registry names a package: pass `npm:<package>` for an npm one. `jiffy scanner lookup` also accepts a listing URL.

Not supported yet, reported as `unverified`: direct links to an archive file, skills hosted on a plain web page, Python (`uvx`), container images and remote (HTTP) MCP servers. Remote servers can still be looked up with `jiffy scanner lookup`.

Remote sources are fetched into a temporary folder that is deleted afterwards. git runs with hooks disabled and without submodules. npm packages are fetched directly and unpacked without running npm or any install script.
