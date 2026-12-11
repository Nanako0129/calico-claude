# Calico Claude

> [!WARNING]
> **Frozen at Claude Code 2.1.337.** From 2.1.339 the official native binary no longer carries
> JavaScript source (measured on darwin-arm64 and linux-x64 for 2.1.339, 2.1.341 and 2.1.345):
> every module record is empty and `BUN_OPTIONS` preloads are ignored, so none of the patches
> below has anything to apply to (the upstream patcher and tweakcc stop at the same point). The
> last calico release is `v2.1.337-*`; the watcher keeps checking each new version and resumes
> releases automatically if source comes back. It no longer rebuilds 2.1.337 by itself: a fix
> for that build needs a manual `patch-claude.yml` dispatch with `native_version=2.1.337` and
> `force=true`. On the official build (measured on 2.1.345 darwin-arm64),
> `"showThinkingSummaries": true` in `~/.claude/settings.json` makes requests ask for
> `display: "summarized"`, the real API returned summary text, and ctrl+o shows it in the
> transcript view while the prompt screen keeps "Thought for Ns".

> **Calico Claude** is a self-hosted, verifiable supply chain for patched native Claude Code binaries.
> It is a fork of [`a-connoisseur/patch-claude-code`](https://github.com/a-connoisseur/patch-claude-code)
> (reviewed at upstream commit `729494e`). The display patches are unchanged in intent; this fork adds
> its own branding, patch-integrity assertions, dependency pinning, and a CI pipeline that publishes
> SHA-256 checksums plus build provenance attestations. Releases live at
> [`Nanako0129/calico-claude`](https://github.com/Nanako0129/calico-claude).

## Contents

- [What this does](#what-this-does)
- [Install](#install)
- [Keeping it updated](#keeping-it-updated)
- [Trust and security](#trust-and-security)
- [Verify the installed binary](#verify-the-installed-binary)
- [Patch modules in detail](#patch-modules-in-detail)
- [Related research](#related-research)
- [Questions and answers](#questions-and-answers)

---

## What this does

This repo publishes patched native Claude binaries that make output more transparent without verbose
mode, and adds a set of adapters that stay completely dormant unless a launcher such as
[remora](https://github.com/Nanako0129/remora-cc) turns them on. Every change is a local patch to the
binary's own rendering and request-building code; nothing is proxied, and no protocol is modified.

### Display patches (always active)

| Module | Effect |
|---|---|
| `thinking-inline` | Renders thinking blocks inline instead of hiding them behind transcript mode |
| `thinking-streaming` | Streams thinking live, so a 10-minute think shows progress instead of a silent spinner |
| `thinking-not-collapsed` | Keeps finished, non-empty thinking out of collapsed read/search rows, so it renders inline instead of as `Thought for Ns` |
| `thinking-folded` | Draws each finished thinking block as one line, `∴ <first sentence> · Thought for Ns`; clicking it (fullscreen mode) expands the full text, and `ctrl+o` or `--verbose` shows it expanded |
| `redacted-thinking-inline` | Renders redacted thinking summaries inline as thinking text |
| `subagent-prompt` | Shows subagent `Prompt:` blocks outside transcript mode |
| `tool-call-verbose` | Forces verbose rendering of collapsed read/search tool calls |
| `create-diff-colors` | Renders created files through the diff component with `+` lines |
| `word-diff-line-bg` | Keeps the muted `+`/`-` line background in word-diff mode |
| `disable-spinner-tips` | Disables spinner tips regardless of settings |
| `compact-tokens-saved` | Reports how many tokens `/compact` actually saved, as the Claude mobile app does |
| `disable-bash-first` | Defaults upstream's Bash-first tool steer off; `CLAUDE_CODE_THRIFTY_SONIC=1` opts back in |
| `rules-before-acting` | (All models) Keeps upstream's "act, don't re-derive" steer but adds that CLAUDE.md instructions and feedback memories are standing rules to check before acting and before ending the turn |
| `feedback-memory-framing` | (All models) Frames `feedback` memories as standing instructions with CLAUDE.md's weight, and asks the model to read a memory when its `MEMORY.md` line bears on the task; upstream calls every recalled memory "background context, not user instructions" |
| `opus55-early-stopping` | Gives Opus 5.5 upstream's finish-the-request guidance ("Ending your turn stops all work…"), which upstream gates on Haiku 5.5 only |
| `turn-rules-reminder` | (All models) Adds a one-line pointer back to CLAUDE.md and feedback memories next to each new user turn on the main thread (it does not check where the turn came from; only a terminal turn has been captured, so Remote Control and SDK turns are unverified), not after tool calls; CLAUDE.md itself is attached only once, at the top of the conversation. A message sent while the model is mid-turn arrives as queued input and gets no pointer |
| `strip-user-email-context` | (All models) Leaves the signed-in account's email out of the model context, so the model cannot send it to a third party (for example in a `curl` User-Agent, [anthropics/claude-code#107757](https://github.com/anthropics/claude-code/issues/107757)); `CALICO_KEEP_USER_EMAIL=1` restores the upstream block |
| `thinking-summaries-default` | Defaults `showThinkingSummaries` on, so thinking is requested unredacted and shows up; `"showThinkingSummaries": false` opts out |
| `usage-limit-under-remote-control` | With Remote Control on, a claude.ai usage limit still opens the `/rate-limit-options` menu and lets automatic continue arm; upstream silences both whenever the Remote Control bridge is active |
| `background-agent-usage` | Accounts terminal stream usage in the background agent progress row. Skipped on 2.1.328+, where upstream reads that usage from the stream itself |
| `statusline-committed-usage` | Exposes only committed terminal assistant usage to status-line payloads |
| `statusline-rate-limit-windows` | Forwards the Fable 5 and usage-credit rate-limit windows to status-line payloads |
| `subagent-statusline` | Restores the `subagentStatusLine` setting, which upstream removed in 2.1.323: your command draws the agent-panel rows, as in 2.1.322. It runs under the main status line's gates (hooks disabled, `statusLine` disabled, workspace trust, managed-only settings). On 2.1.323+ it needs a `statusLine` command too: nothing runs until the main status line has run once (a `subagentStatusLine`-only setup logs that once in the debug log). Skipped on 2.1.322 and older, where upstream still implements it |
| `version-output` | Appends `(patched)` to plain `--version` output |
| `disable-official-updater` | Never runs Anthropic's embedded updater, in the background or through `claude update`, and disables `claude install`, which would put the official build over a Calico one; plugin and marketplace auto-update keep working |
| `welcome-badge` | Renames the startup and help titles to `Calico Claude` |

> **Note:** `tool-call-verbose` is **disabled in published releases** (thinking-only expansion, by
> maintainer preference). The CI workflow and the verifier read the same `DISABLED_MODULES` value, so
> the two never drift apart.

### Opt-in adapters (dormant by default)

Each of these changes nothing at all unless its trigger is present in the process environment.

| Module | Trigger | Effect |
|---|---|---|
| `custom-context-window` | `CALICO_MODEL_CONTEXT_WINDOWS` | Uses an exact model-to-window map instead of the stock 200K assumption |
| `active-turn-prompt-id` | `REMORA_ACTIVE=1` | Exposes Claude's own prompt UUID to a compatible gateway as `x-calico-prompt-id` |
| `compact-request-source` | `REMORA_ACTIVE=1` | Sends `x-calico-request-source: compact` on compact requests so a gateway can apply class-level stream guards, and removes the header from the others |
| `calico-header-wire` | `REMORA_ACTIVE=1` | Applies the two modules above to the request as sent, whatever casing `ANTHROPIC_CUSTOM_HEADERS` uses for their header names |
| `compact-body-policy` | `REMORA_ACTIVE=1` + `CALICO_COMPACT_*` | Rewrites the full outbound compact JSON body before it leaves the process |
| `gateway-fast-mode` | `REMORA_ACTIVE=1` | Applies `service_tier: "priority"` from remora's shared request-time worker state |
| `plugin-render-stable-onscreen` | `CALICO_STABLE_ONSCREEN=1` | Keeps a mod's cached `ui.render` answer for a transcript message while it stays on screen, instead of re-running every render hook on each wheel step; it still re-renders when the message enters or leaves the viewport, and a mod reading `onScreen` keeps the row range from that render, so leave it off with a mod that draws only the visible rows |

> The startup banner reflects the **branding** patch only. An older build can print `Calico Claude`
> while lacking a newer adapter entirely — see [Verify the installed binary](#verify-the-installed-binary).

---

## Install

### macOS and Linux

```bash
curl -fsSL https://raw.githubusercontent.com/Nanako0129/calico-claude/main/install-patched-claude.sh | bash
```

This installs Calico **side by side** as `calico-claude` and keeps it updated. The official `claude`
is never written: it stays under Anthropic's own installer and updater, and the two never touch each
other's files. Run Calico by the new name, or point a launcher at it (remora's
`runtime.claude_binary`, a shell alias):

```toml
[runtime]
claude_binary = "/absolute/path/to/.local/bin/calico-claude"
```

What the installer creates, all under your home directory:

| Path | What it is |
|---|---|
| `~/.local/bin/calico-claude` | The launcher, a symlink to the current build |
| `~/.local/share/calico-claude/versions/` | Installed builds (the newest three are kept) |
| `~/.claude/calico/update.sh` | The updater ([`examples/local-auto-update/`](./examples/local-auto-update/)) |
| `~/.claude/calico/config` | `repo=<owner>/<name>`, the only place the hook and the timer read the repo from |
| `~/.claude/calico/source-commit` | The commit the installer and updater were fetched from |
| `~/.claude/settings.json` | One `SessionStart` hook entry, added to what is already there |
| `~/.claude/settings.json.calico-bak` | The file as it was before the hook was added (mode `0600`) |
| `~/Library/LaunchAgents/com.calico.auto-update.plist` | macOS only: the hourly timer, loaded as `gui/<uid>/com.calico.auto-update` |
| `~/Library/Logs/calico-auto-update.log` | macOS only: the timer's log |

The installer prints this list with your paths when it finishes, together with the exact uninstall
command.

How it runs:

1. It refuses to run as root or under `sudo`, and under Git Bash on Windows.
2. It resolves `main` to one commit SHA with a single GitHub API call, then downloads the updater
   (and on macOS the launchd template) from `raw.githubusercontent.com/<repo>/<sha>/`. Every file
   comes from that one commit, even if `main` moves during the run.
3. It writes the config and the updater, then runs the updater once with `--force`, which downloads
   the latest release for your platform and verifies it before installing (see
   [Keeping it updated](#keeping-it-updated)).
4. It adds the `SessionStart` hook to `~/.claude/settings.json`, and on macOS loads the launchd timer.

To track a fork, set `PATCH_CLAUDE_REPO` (or `CALICO_REPO`) to `<owner>/<name>` when you run the
installer. It is written to `~/.claude/calico/config`; the hook and the timer ignore the variable
itself.

The installer makes one GitHub API call. It takes the first credential available, in this order:
`GITHUB_TOKEN`, then `GH_TOKEN`, then an authenticated `gh` (`gh auth token`). With none, the request
is anonymous and shares GitHub's limit of 60 an hour per address, which a VPN or office NAT can
exhaust for everyone behind it. The token reaches `curl` on stdin rather than on its command line,
where other local users could read it through `ps`.

Requirements: `bash`, `curl`, `python3`, and `shasum` (macOS) or `sha256sum` (Linux). `gh` is optional
but recommended; see [Keeping it updated](#keeping-it-updated) for what changes without it.

> **Prefer not to pipe a script from the internet?** Use the manual path below. The binaries are built
> in GitHub Actions and the patcher is readable and modifiable, so convenience is the only reason to
> trust this repo's release builds over your own.

#### Uninstall

```bash
curl -fsSL https://raw.githubusercontent.com/Nanako0129/calico-claude/main/install-patched-claude.sh | bash -s -- --uninstall
```

The installer prints the same command pinned to the commit it installed from. It removes only what
the installer created: the hook entry (other hooks and settings are left as they were), the launchd
timer and its plist and log, the launcher, the installed builds, and `~/.claude/calico/`. The
official `claude` is not touched, and `settings.json.calico-bak` is left in place.

#### Restoring the official build after an earlier in-place install

Earlier versions of this installer wrote the Calico build over `claude` itself. The current one does
not touch it, but it does check: if `claude --version` prints `(patched)`, it says so. To put the
official build back, run Anthropic's installer, which downloads the official build and runs its own
`install`, then check that `claude --version` no longer prints `(patched)`:

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude --version
```

### Windows

From a normal PowerShell window (not "Run as administrator"):

```powershell
irm https://raw.githubusercontent.com/Nanako0129/calico-claude/main/install-patched-claude.ps1 | iex
```

This installs Calico **side by side** as `calico-claude.exe` and keeps it updated, as on macOS and
Linux. The official `claude.exe` is never written. Run Calico by the new name, or point a launcher at
`%USERPROFILE%\.local\bin\calico-claude.exe`.

What the installer creates, all under your profile and running as you:

| Path or item | What it is |
|---|---|
| `%USERPROFILE%\.local\bin\calico-claude.exe` | The launcher, a copy of the current build (Windows cannot overwrite a running `.exe`, so updates swap it by renaming) |
| `%USERPROFILE%\.local\share\calico-claude\versions\` | Installed builds (the newest three are kept) |
| `%USERPROFILE%\.claude\calico\update.ps1` | The updater ([`examples/local-auto-update/`](./examples/local-auto-update/#windows)) |
| `%USERPROFILE%\.claude\calico\config` | `repo=<owner>/<name>`, the only place the hook and the task read the repo from |
| `%USERPROFILE%\.claude\calico\source-commit` | The commit the updater was fetched from |
| `%USERPROFILE%\.claude\settings.json` | One `SessionStart` hook entry, added to what is already there |
| `%USERPROFILE%\.claude\settings.json.calico-bak` | The file as it was before the hook was added, readable by you only |
| Task Scheduler `\calico\auto-update-<your SID>` | The hourly timer: runs as you, only while you are signed in, not elevated, no stored password, and without a window (see [Keeping it updated](#keeping-it-updated)) |

The installer prints this list with your paths when it finishes, together with the exact uninstall
command.

How it runs:

1. It refuses to run from an elevated ("Run as administrator") PowerShell. Everything it installs
   belongs to your profile and runs as you.
2. It resolves `main` to one commit SHA with a single GitHub API call, made in-process with the same
   credential order as above (`GITHUB_TOKEN`, `GH_TOKEN`, then `gh auth token`), and downloads the
   updater from `raw.githubusercontent.com/<repo>/<sha>/`.
3. It writes the config and the updater, then runs the updater once with `-Mode force` under Windows
   PowerShell, which downloads the latest release for your CPU and verifies it before installing (see
   [Keeping it updated](#keeping-it-updated)).
4. It adds the `SessionStart` hook to `settings.json` and registers the scheduled task.

To track a fork, set `PATCH_CLAUDE_REPO` (or `CALICO_REPO`) to `<owner>/<name>` before running it.
The installer works under Windows PowerShell 5.1 and PowerShell 7.

`settings.json` is read and written by a small strict JSON parser in the installer rather than
`ConvertFrom-Json`, which accepts comments, duplicate keys and `NaN` depending on the PowerShell
version, and on 5.1 turns some strings into dates. A file that is not strict JSON, or nests deeper than
100 levels, is left untouched and the installer stops, printing the entry to add by hand. Key order,
non-ASCII text and number spellings are kept, and a re-run that changes nothing does not rewrite the
file.

#### Uninstall on Windows

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Nanako0129/calico-claude/main/install-patched-claude.ps1))) -Uninstall
```

The installer prints the same command pinned to the commit it installed from. It removes only what
the installer created: the hook entry (other hooks and settings are left as they were), the scheduled
task and its `\calico\` folder when nothing else is in it, the launcher, the installed builds, and
`%USERPROFILE%\.claude\calico\`. A launcher whose hash does not match the updater's install record is
left in place. The official `claude.exe` is not touched, and `settings.json.calico-bak` is kept. If a
`calico-claude` session is still running, the launcher cannot be deleted: close it and run the
command again.

#### Restoring the official build on Windows

Earlier versions of this installer wrote the Calico build over `claude.exe` itself. The current one
does not touch it, but if `claude --version` prints `(patched)`, it says so. To put the official build
back, run Anthropic's installer, then check that `claude --version` no longer prints `(patched)`:

```powershell
irm https://claude.ai/install.ps1 | iex
claude --version
```

Files named `claude.exe.calico-old.*` next to `claude.exe` were left by that older installer; delete
them once no session is running them.

### Manual, from releases

| Platform | Release tag suffix | Asset |
|---|---|---|
| macOS arm64 | `macos-arm64` | `claude.native.macos.patched` |
| Linux x64 | `linux-x64` | `claude.native.patched` |
| Linux arm64 | `linux-arm64` | `claude.native.patched` |
| Windows x64 | `win32-x64` | `claude.native.windows.patched.exe` |
| Windows arm64 | `win32-arm64` | `claude.native.windows.patched.exe` |

On macOS and Linux, install it under its own name so the official `claude` stays under Anthropic's
updater:

```bash
# Linux
install -m 0755 ./claude.native.patched ~/.local/bin/calico-claude
~/.local/bin/calico-claude --version
```

```bash
# macOS
install -m 0755 ./claude.native.macos.patched ~/.local/bin/calico-claude
xattr -d com.apple.quarantine ~/.local/bin/calico-claude 2>/dev/null
~/.local/bin/calico-claude --version
```

A binary installed this way does not update itself; the updater in
[`examples/local-auto-update/`](./examples/local-auto-update/) can take it over.

On Windows, install it under its own name the same way:

```powershell
# Windows
New-Item -ItemType Directory -Force "$env:USERPROFILE\.local\bin" | Out-Null
Copy-Item .\claude.native.windows.patched.exe "$env:USERPROFILE\.local\bin\calico-claude.exe"
& "$env:USERPROFILE\.local\bin\calico-claude.exe" --version
```

`update.ps1` does not take over a launcher it did not install, because it has no record of it; move the
file aside first if you want the updater to manage it.

---

## Keeping it updated

### macOS and Linux

The installer wires this up; there is nothing to do by hand. Two triggers run the updater:

| Trigger | Mode | When |
|---|---|---|
| `SessionStart` hook in `~/.claude/settings.json` | `--hook` | When a Claude Code session starts, at most once an hour. It starts a detached update and returns at once, so it never delays startup. |
| launchd timer (macOS only) | `--unattended-run` | Every hour, and once when it is loaded. Without it, a release published while you are not starting sessions waits until you next do. |

Linux gets the hook only.

The hook entry the installer writes is:

```json
{"type": "command", "command": "/bin/bash \"/Users/you/.claude/calico/update.sh\" --hook", "timeout": 10, "async": true}
```

Re-running the installer updates that entry in place rather than adding a second one; an entry from
the earlier manual setup (`bash ~/.claude/calico/update.sh --hook`) is replaced the same way.

Before anything is installed, the updater verifies the release checksum and, when an authenticated
`gh` is available, the build provenance attestation, pinned to this repo's release workflow on `main`.
The downloaded build is then run and must report the exact expected version plus `(patched)`; only
after that does the launcher symlink move. A build that fails leaves the launcher untouched, so there
is nothing to roll back. An updated build is picked up by the next session, not the running one.

> **Without `gh`, provenance is not checked.** When `gh` is missing or not logged in, the updater logs
> `WARNING: gh unavailable or not authenticated; skipping attestation verification` and installs on
> the checksum alone. The checksum is published in the same release as the build, so anyone able to
> publish a release can publish a matching checksum with it: in that configuration a compromised
> release is installed. This is an accepted risk, not an oversight. Install `gh` and run
> `gh auth login` to close it. The launchd timer starts with a clean environment, so for the timer
> the login must be stored by `gh auth login`; a `GH_TOKEN` exported in your shell does not reach it.

The updater's own reference, including its logs and every mode, is
[`examples/local-auto-update/README.md`](./examples/local-auto-update/README.md).

### Windows

The installer wires this up the same way:

| Trigger | Mode | When |
|---|---|---|
| `SessionStart` hook in `%USERPROFILE%\.claude\settings.json` | `-Mode hook` | When a Claude Code session starts, at most once an hour. It starts a hidden, detached update and returns at once. |
| Task Scheduler `\calico\auto-update-<your SID>` | `-Mode unattended-run` | Every hour, first an hour after the install, while you are signed in. It runs `%SystemRoot%\System32\conhost.exe --headless` around Windows PowerShell, so no window appears. |

The hook entry the installer writes is:

```json
{"type": "command", "command": "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"C:/Users/you/.claude/calico/update.ps1\" -Mode hook", "timeout": 10, "async": true}
```

A task that starts `powershell.exe` directly opens a console window on your desktop for the whole
run, in Windows Terminal when that is the default terminal, and `-WindowStyle Hidden` does not stop
it; `conhost.exe --headless` does (measured on Windows 11 build 26200). The installer uses
`--headless` on build 17763 (Windows 10 1809) and later; on an older build it registers plain
`powershell.exe` and says that the hourly run will show a window. One consequence: through
`conhost --headless` the task's Last Run Result is `0` even when the update fails (measured: a child
exiting `3` showed `3` when started directly and `0` through conhost), so check
`%USERPROFILE%\.claude\calico\update.log` rather than Task Scheduler to see how a run went.

Claude Code runs hook commands on Windows under Git Bash. The path is written with forward slashes,
which `powershell.exe -File` accepts, so the entry carries the same `.claude/calico/update.` marker the
installers use to find their own entry: re-running the installer updates it in place rather than
adding a second one.

The updater checks the same things as on macOS and Linux, and swaps the launcher by two renames,
because Windows cannot overwrite a running `.exe`: sessions that are already open keep the build they
started with, and the next session gets the new one. Calico builds never run Anthropic's embedded
updater, and the Calico updater never writes `claude.exe`, so the official build and Calico no longer
replace each other.

> **Without `gh`, provenance is not checked on Windows either.** The updater logs
> `WARNING: gh not found; skipping build attestation verification and trusting checksums.txt alone`
> and installs on the checksum alone, with the same consequence as above. This is the same accepted
> risk. Install `gh` and run `gh auth login` to close it. The scheduled task starts from your user
> environment rather than from a shell, so a `GH_TOKEN` set in one PowerShell window does not reach it.

---

## Trust and security

Calico replaces the native Claude Code executable, so installing it is a supply-chain decision rather
than a normal configuration change. Every release passes the same gates:

```mermaid
flowchart TD
    INST["Anthropic native installer
claude.ai/install.sh"] --> PATCH["Patch suite + pinned tweakcc
run with --assert-all"]
    PATCH --> VERIFY["Structural verifier
every enabled module must match"]
    VERIFY --> SMOKE["PTY / Windows smoke test
banner and --version"]
    SMOKE --> SIGN["SHA-256 checksums
+ build provenance attestation"]
    SIGN --> REL["Per-platform GitHub release"]
    PATCH -.->|"anchor no longer matches"| FAIL["Build fails"]
    VERIFY -.->|"module missing"| FAIL
    SMOKE -.->|"binary does not start"| FAIL
```

| Gate | What it guarantees |
|---|---|
| `--assert-all` during patching | A patch whose upstream anchor no longer matches fails the build instead of silently applying nothing |
| Structural verifier | Every enabled module is present in the produced binary, by symbol and shape |
| PTY / Windows smoke test | The patched binary actually starts and renders the expected banner |
| Pinned dependencies | The patcher version is fixed per build and recorded in the release metadata |
| SHA-256 + attestation | The published asset matches its checksum and provably came out of this repo's CI |

> ⚠️ **Before installing:** review the workflow and patch source, verify the release checksum and
> attestation, and keep a reinstall path for the official Claude binary. remora's approval-gated
> installer deliberately does not install Calico on your behalf.

The context adapter is dormant by default. It never contacts a server and never reads credentials; it
only accepts a child-process environment map. Exact model matching, bounded integer validation,
malformed-input fallback, and remora's binary capability check together prevent a broad or silent
context increase.

---

## Verify the installed binary

Check the release SHA-256 and the GitHub attestation first. Then, from a source checkout, run the
structural verifier against the exact binary you intend to use:

```bash
node scripts/verify-patched-binary.ts \
  --input "$(command -v calico-claude)" \
  --disable tool-call-verbose
```

> **A `(patched)` version label alone is not sufficient.** The banner comes from one module; the
> adapters are separate ones. Treat the verifier's per-module report as the capability check —
> `active-turn-prompt-id`, `background-agent-usage`, `statusline-committed-usage` and
> `custom-context-window` must all report `ok` (`background-agent-usage` reports `skip … not
> applicable` on 2.1.328+, where upstream does that accounting itself).

remora users can run `remora doctor --online` instead.

### Live thinking in the UI

Without `showThinkingSummaries` set, stock Claude Code asks the API to redact
thinking, so thinking blocks arrive with no text and nothing shows, streamed or
expanded. Calico defaults that setting on (`thinking-summaries-default`), so no
setting is needed. To opt out, set it explicitly in `~/.claude/settings.json`,
`.claude/settings.json`, or `.claude/settings.local.json`:

```json
"showThinkingSummaries": false
```

---

## Patch modules in detail

### Background-agent token usage

Claude Code's native background tracker samples assistant usage as stream messages arrive.
OpenAI-compatible gateways can create the assistant wrapper with provisional `0/0` usage and then
deliver authoritative accounting later — in a terminal `message_delta`, or by mutating that same
wrapper after the tracker already sampled it. The foreground summary reads the finalized wrapper
eventually, but the live background row would show elapsed time with no token count.

Calico tracks usage by response ID across three sources and refreshes at both the progress and the
completion seam, deduplicating output tokens seen through more than one path.

| Source | Role |
|---|---|
| `message_start` | Opens the response record, usually provisional |
| Terminal `message_delta` | Authoritative accounting for the response |
| Completed assistant wrapper | Covers gateways that mutate the wrapper in place |

The displayed total preserves Claude Code's native semantics: latest response input and cache tokens,
plus cumulative output across the background agent's turns. This changes local accounting only.

2.1.328 rebuilt the tracker: the agent runner feeds `message_start` and the terminal `message_delta`
into it directly and forces an update at `message_stop`, and the total became latest input plus
latest output. The module skips itself there. Measured on 2.1.329 with the mock's gateway-style
usage (`MOCK_AGENT_USAGE=gateway`, 0/0 at `message_start`, 1234/56 only in `message_delta`): the
agent row's `tokenCount` reached 1290 while the stream was still open, with no Calico code
involved.

| Verifier requires | Regression tests cover |
|---|---|
| `__calicoTrackAgentUsage` | Provisional `0/0` |
| `__calicoRefreshAgentUsage` | Terminal accounting |
| Response-output deduplication map | Late wrapper mutation |
| Both refresh seams | Repeated deltas, direct completed wrappers, multi-turn totals |

### Committed status-line usage

The canonical query-stream assistant wrapper starts with a shared mutable commit cell:

```js
__calicoUsageState: { committed: false, usage: null }
```

> **Why an object rather than a boolean:** Claude Code shallow-copies the provisional wrapper into app
> state before the terminal event arrives. A primitive top-level flag would stay stale in those copies
> even after the canonical wrapper commits; the shallow copies retain the *cell reference*.

A trusted terminal `message_delta` writes both `committed: true` and the exact aggregated usage
snapshot into that cell. Downstream tool-input and fallback transforms synchronize the same cell, and
the status-line selector projects the saved snapshot instead of trusting later mutations.

**When is a terminal event trusted?** Both conditions must hold:

| Condition | Requirement |
|---|---|
| Raw usage is not the all-zero sentinel | See the sentinel table below |
| Aggregated usage has real accounting | Any non-zero `input_tokens`, `output_tokens`, cache creation, or cache read |

**What counts as the all-zero sentinel:**

| Field | Sentinel requirement |
|---|---|
| `input_tokens` | Explicit numeric `0` — a *missing* field disqualifies |
| `output_tokens` | Explicit numeric `0` — a *missing* field disqualifies |
| Flat cache creation / read | May be omitted or zero |
| `cache_creation.ephemeral_1h_input_tokens` | May be omitted or zero |
| `cache_creation.ephemeral_5m_input_tokens` | May be omitted or zero |
| Any of the above non-zero | Not a sentinel |

The raw guard is required because Claude's `xAe` aggregation can retain positive message-start or
previous-turn values when a synthetic terminal event reports all zeros.

**How each wrapper is classified:**

| Wrapper origin | Classification |
|---|---|
| Terminal `message_delta`, trusted | **Committed** — projected to the status line |
| `message_start` | Provisional |
| Content-block cleanup | Provisional |
| UI-only thinking / responding virtual message | Ignored |
| `message_stop` cleanup | Ignored |
| Direct stream-error synthesized stop reason | Ignored |
| Exact all-zero `[DONE]` fallback | Ignored |

**What the status line shows:**

| State | Display |
|---|---|
| Before the first committed response | Unknown |
| A later turn still provisional | Previous committed usage |
| A later untrusted all-zero delta arrives | Previous committed usage — the snapshot is monotonic |
| Partial-zero but valid (`input > 0`, `output = 0`) | Committed normally |

The selector only projects committed snapshots from the already-sliced message array Claude Code
supplies, so compaction boundaries stay owned by the existing `kb()` slice and are never searched
across by the new helper.

The verifier checks the shared commit cell, terminal snapshot mutation, downstream clone
synchronization, selector replacement, and the *absence* of message-stop and UI-reducer commits.

### Fable 5 and usage-credit rate-limit windows

Claude Code parses four rate-limit windows from response headers into one internal state object, then
projects only two of them into the status-line payload:

| Window | Upstream key | Stock Claude Code | With this patch |
|---|---|---|---|
| Session | `five_hour` | Projected | Projected |
| Weekly | `seven_day` | Projected | Projected |
| "Fable 5 limit" | `seven_day_overage_included` | Parsed, then dropped | Projected |
| Usage credit | `overage` | Parsed, then dropped | Projected |

The patch appends the two missing windows in the same shape and under their upstream key names, and
widens the payload guard so a payload carrying only a Fable or credit window still emits
`rate_limits`. There is no extra request and no extra per-render work — the data is already parsed by
the time the payload is built.

Windows appear only when the server sends the corresponding headers for that account; otherwise the
payload is unchanged. Because upstream key names are preserved, a status line written against this
patch keeps working if Anthropic later forwards the same windows itself.

The verifier requires all four forwarded windows, the widened `rate_limits` guard, and the absence of
the original two-window guard.

### Optional custom-model context windows

Stock Claude Code safely treats an unknown custom model id as a 200K model. Calico can instead use an
exact model-to-window map when the gateway advertises a larger operational ceiling:

```bash
export CALICO_MODEL_CONTEXT_WINDOWS='{"gpt-5.6-sol":372000}'
export CALICO_CONTEXT_DISPLAY_PERCENT=95
export CLAUDE_CODE_AUTO_COMPACT_WINDOW=372000
export CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=90
claude --model gpt-5.6-sol
```

| Property | Behavior |
|---|---|
| Parsing | Local; no network |
| Accepted keys | Exact model ids only |
| Accepted values | Integer windows from 100K through 1M |
| Malformed input | Falls back to stock Claude Code behavior |
| `CALICO_CONTEXT_DISPLAY_PERCENT` | Affects the status-line denominator only: `context_window_size` and, from 2.1.336, the window `used_percentage` is taken against (including an explicit `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) |
| Output reserve / precompute buffer | Bypassed in this mode, so the compact percentage applies once to the raw mapped window |

With the values above, status-line consumers see 353.4K usable tokens and compaction starts at 334.8K.

> **remora users:** select its `calico` context mode instead of exporting these manually. The default
> remora `stock` mode does not require Calico and stays capped at Claude Code's native 200K.

### Optional active-turn identity

Claude Code already maintains a prompt UUID across the initial model request and its tool-result
continuations. With `REMORA_ACTIVE=1`, Calico exposes it to a compatible gateway:

| Header | Value |
|---|---|
| `x-calico-prompt-id` | Claude's own prompt UUID for the active turn |
| `x-calico-active-turn-version` | `1` |

| Query source | Receives the headers? |
|---|---|
| `main` | Yes |
| `subagent` | Yes |
| Quota checks | No |
| Token counting | No |
| Compaction | No |
| Side queries | No |

Excluding auxiliary traffic is deliberate: those requests must not read or overwrite agentic turn
state. Spawned agents freeze the prompt UUID in their async context and nested agents inherit the
frozen parent value, so a background agent keeps its original turn identity even if the main session
accepts a later user prompt.

| Property | Behavior |
|---|---|
| Adapter marker | `calico-active-turn-adapter:v1` |
| Patch gate | Requires **both** the AsyncLocalStorage capture and the HTTP header anchors |
| If either upstream shape changes | The module applies nothing and the release build fails |
| `ANTHROPIC_CUSTOM_HEADERS` override | Blocked on model requests, in any casing — Calico writes both headers after custom headers, as its value or as an explicit removal, and `calico-header-wire` applies them to the request as sent. This includes a value set by a checked-in `.claude/settings.json`, which Claude Code applies as a safe variable. Requests Claude Code builds outside its model client, such as gateway model discovery, are not covered |
| Codex backend state | Not stored, not forwarded |
| Plain Calico launch (no `REMORA_ACTIVE`) | Neither header is emitted |

A compatible gateway must still capture and replay the server-issued `x-codex-turn-state`; the Calico
header only provides the Claude-side turn boundary.

### Optional remora compact policy

When `REMORA_ACTIVE=1` and Claude's query source is `compact`, Calico sends
`x-calico-request-source: compact` so a gateway can apply class-level stream guards (absolute
duration, no retry) without rewriting product fields, and wraps the Anthropic client `fetchOverride`
so the **full** outbound JSON body is rewritten before the request leaves the process. On other
model requests it removes any `x-calico-request-source` set through `ANTHROPIC_CUSTOM_HEADERS`, with
the same coverage as the active-turn headers.

Body policy comes from the remora child process environment, not from the gateway:

| Variable | Default | Effect |
|---|---|---|
| `CALICO_COMPACT_EFFORT` | `medium` | Sets `output_config.effort` and top-level `effort` when present |
| `CALICO_COMPACT_MODEL` | empty | When non-empty, overrides top-level `model`; empty keeps the session model |
| `CALICO_COMPACT_DISABLE_THINKING` | off | Set `1` to force `thinking: { "type": "disabled" }` when present; unset keeps session thinking |

Main, subagent, quota and side-query traffic is never rewritten. Plain Calico launches without
`REMORA_ACTIVE=1` keep stock compact behavior.

---

## Related research

[`HIDDEN_SETTINGS.md`](./HIDDEN_SETTINGS.md) maps the environment variables and `settings.json` keys
the native binary accepts but the public reference does not document, pinned to `2.1.239` and
re-verified against `2.1.240`. It matters here because a patch is the expensive way to change
behavior: the document separates the controls that genuinely switch something off from the codenames
that only force things on, so anything already reachable from configuration does not need a patch
that has to be re-applied every release.

The comparison inputs are committed alongside it, so the counts can be re-derived rather than taken
on trust. A Traditional Chinese version is at
[`HIDDEN_SETTINGS.zh-TW.md`](./HIDDEN_SETTINGS.zh-TW.md).

---

## Questions and answers

### Does Calico send prompts or credentials anywhere?

No. Calico is a patched native Claude Code executable, not a gateway or hosted service. The build
pipeline downloads Anthropic's native binary, applies reviewable local patches, and publishes the
result. Claude Code still sends data to whichever provider or gateway its runtime configuration
selects.

### Does Calico itself route Claude Code to OpenAI models?

No. OpenAI routing comes from a launcher such as remora plus an Anthropic-compatible gateway. Calico
contributes UI transparency, optional custom-model context handling, and a stable prompt identity for
compatible active-turn bridges.

### Will Claude Code updates remove the patches?

No. Calico is installed as `calico-claude` (`calico-claude.exe` on Windows), a name Anthropic's
updater does not manage, and the Calico updater never writes `claude`.

### Why can the startup banner say Calico while a newer adapter is missing?

The branding patch and the functional adapters are separate modules. An older Calico build can still
print the patched banner while lacking a later `custom-context-window` or `active-turn-prompt-id`
module. Use the [verifier](#verify-the-installed-binary), not the banner.

### Does the active-turn adapter bypass Codex quota limits?

No. It only exposes Claude's existing prompt boundary to a compatible gateway. The gateway must
preserve the server-issued Codex state, and OpenAI still decides whether a recognized turn may
continue under fair-use policy.
