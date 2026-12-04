# Outcomes

The Jiffy platform computes `block`, `review` or `pass` from the org's own policy rules for the endpoint lane, with the same evaluation the browser extension and PR checks use, and the skill reports that verdict. The CLI adds `unverified` whenever it could not get a complete answer.

| Outcome | Meaning | What to do |
| --- | --- | --- |
| `block` | The scan or the threat intel entry matched the org's blocking policy, or found critical behavior. | Do not install. Show reasons, rule ids and the scan id. |
| `review` | Findings that a person should look at before installing. | Do not install until the user says yes. |
| `pass` | The scan completed on every file and nothing matched a blocking policy. | Go ahead with what the user asked for. |
| `unverified` | No complete answer: scan failed or timed out, part of the artifact could not be uploaded, the lookup was unavailable, or the machine is not signed in. | Do not install. Say it is unverified. Offer to retry. |

A threat intel `match` describes the version in Jiffy's Threat Intelligence feed, scanned on the date in `scannedAt`. Before an install, `jiffy scanner scan` still scans the exact files that would be installed. The catalog can make that stricter (a known-bad artifact is blocked at once) but never looser.

`skippedFiles` lists what was not uploaded: binary files, files that may hold secrets (`.env`, private keys, `.npmrc`, credential stores), symlinks (never followed, so nothing outside the artifact is read), and anything over the size caps (200 files, 5 MB per file, 20 MB in total). Images and fonts whose bytes match their type are skipped without effect. Anything else skipped means the scan did not see the whole artifact, so a clean result is reported as `unverified`, never `pass`. That includes a binary file, a file that may hold secrets, and an npm tarball entry of an unknown type, since any of them could be code that runs.

## Checks on this machine

Before anything is sent to Jiffy, a short list of local rules looks for patterns that are rarely legitimate: a fetched script piped into a shell, reading SSH keys or cloud credentials, a shell handed to a remote host, hidden Unicode, instructions that try to override the agent, and a few more. Their rule ids start with `local.`, and they sit under `local.findings` in the JSON.

They only ever make the outcome stricter:

- **Critical:** a critical local finding is `block`, whatever Jiffy said, online or offline.
- **High, with a Jiffy scan:** a high local finding turns `pass` into `review`.
- **With `--offline`:** a critical finding is `block`, any other finding is `review`, and nothing flagged is still `unverified`.

With `--local-ai`, a local model reads the artifact and gives an opinion under `local.ai`. A concern turns `pass` into `review`, and nothing it says can clear an artifact. Its reasons are model text about an untrusted artifact, so treat them like finding messages.

`via: "cache"` means someone in your organization already scanned these exact files, and nothing was uploaded.

Exit codes for scripts: `jiffy scanner scan` exits `0` for pass or review, `2` for block, and `1` for unverified.
