# Claude Native Patching Playbook

This file is for maintainers, not end users.

Its job is to explain:

- what the native patching pipeline actually does
- how `patch-claude-display.ts` is structured
- what each patch is trying to change semantically
- what old upstream bundle shapes we currently depend on
- how to debug and repair a patch when a Claude update breaks it

## Repo Mental Model

This repo does not rebuild Claude Code from source. It patches the embedded JavaScript modules inside Anthropic's native binary.

The current flow is:

1. Download or locate a native Claude binary.
   Use `bash scripts/download-native-from-installer.sh` when you want the exact upstream native download path used by CI.
2. Use `scripts/native-bun.ts` to extract the embedded JS bundle from the Bun container.
3. Write that bundle to a temporary `content.js` file.
4. Run `patch-claude-display.ts` against that extracted JS.
5. Use `scripts/native-bun.ts` to write the patched JS back into the binary.
6. Re-sign on macOS.
7. Publish the patched binary.

The important consequence: almost all real behavior lives in `patch-claude-display.ts`. If a release regresses, that file is usually where the fix belongs.

## Important Files

- `patch-claude-display.ts`: ordered patch pipeline for extracted bundle text
- `scripts/download-native-from-installer.sh`: exact upstream binary download flow via Anthropic's installer bucket
- `scripts/patch-native.ts`: native patch orchestration
- `scripts/native-bun.ts`: Bun module extraction and native binary rewriting via `node-lief`
- `scripts/patch-native-with-tweakcc.ts`: compatibility entrypoint for the native patcher
- `.github/workflows/patch-claude.yml`: CI download, patch, sign, release path
- `install-patched-claude.sh`: macOS/Linux bootstrapper that installs `calico-claude` side by side through `examples/local-auto-update/update.sh` and wires its SessionStart hook and (macOS) launchd timer
- `install-patched-claude.ps1`: Windows bootstrapper that installs `calico-claude.exe` side by side through `examples/local-auto-update/update.ps1` and wires its SessionStart hook and hourly scheduled task

## How The Patcher Is Structured

`patch-claude-display.ts` is a string-rewrite pipeline.

- Every patch function takes bundle text and returns `{ content, candidates, patched }`.
- `PATCH_MODULES` defines the patch order.
- Patches run sequentially, so later patches see earlier rewrites.
- `patchContents()` applies that ordered pipeline to one or more module contents and aggregates the counts.
- The native patch flow requires every supported patch to match unless it was explicitly disabled.
- `main()` writes the file only when the final content differs from the original.

That last point matters: `No changes needed.` is a successful exit, not a failure.

## Matcher Design Rules

These rules are not style preferences. They are what keeps the patcher alive across upstream rebuilds.

- Never anchor on minified locals like `A_`, `mET`, `w`, `wg6`, or similar.
- Prefer stable string literals, switch case labels, prop names, control-flow shape, or unique neighboring tokens.
- If you have to match a function body, match the semantic shape of that body, not its symbol names.
- Only widen a matcher as much as needed to survive bundle churn.
- When a patch has multiple known upstream shapes, keep them as separate targeted branches instead of one giant regex.
- **Injected code must never name a minified local literally.** Use a captured group, or a name this
  repo invents (`__calico*`, `__cc*`). A pinned local in a matcher merely fails to match; a pinned
  local in an injection is worse, because it can match and then operate on the wrong binding. In
  2.1.238 `compact-body-policy` injected around a hardcoded `n`, which is `fetchOverride` on
  macos/linux-x64/windows-x64 and `model` on the arm64 Linux and Windows builds — had the matcher
  succeeded there, it would have wrapped the model string as if it were a fetch function. The matcher
  failing was luck, not protection.
- **A captured identifier must never be interpolated into a replacement string.** `$` sequences
  expand there — `$1`-`$9` and `$&`/`$$`/`` $` ``/`$'` against a regex searchValue, and `$&`/`$$`/
  `` $` ``/`$'` even against a plain string one — and this bundle's identifier grammar
  (`[A-Za-z_$][\w$]*`) admits `$`, so a minified name can carry `$$` or `$1`-`$9`; it cannot carry
  the others, since `&`, `` ` `` and `'` are not identifier characters. A source local named
  `$1e` turned an injected classifier call into a reference to the wrong capture group instead of the
  real parameter. Build the replacement text as usual, then pass it to `.replace` through a callback
  (`.replace(pattern, () => text)`) so it is emitted verbatim; a callback's return value never goes
  through `$` substitution.
- **Minified locals differ across platforms for the same version.** The same rule that protects
  against upstream rebuilds also has to hold across the five release platforms; a matcher validated
  on one bundle proves nothing about the others. Verify against every platform's bundle before
  claiming a module is fixed. Extracting a bundle is static — no need to run the binary — so any
  platform can be checked from any machine.
- **A falling candidate count is silent.** `--assert-all` only fails a module at `patched == 0`, so a
  matcher that quietly stops matching one of its sites still ships. Four separate defects have hidden
  this way. When a count changes, find out why before assuming the bundle changed rather than the
  matcher. In 2.1.245 two of these turned out to be real breakage that only
  `scripts/verify-patched-binary.ts` caught: `thinking-streaming` at 11/11 with the renderer prop
  missing entirely, and `welcome-badge` at 8/8 with the branding gone.
- **The bundle is many ES module scopes, not one.** From 2.1.242 upstream ships `/$bunfs/root/cli`
  as a loader over ~1,380 `chunk-*.js` modules. `scripts/native-bun.ts` joins them into the single
  text the patcher sees, but they are still separate scopes when the binary runs. Three consequences,
  each of which produced a defect that every text-level check reported as success:
  - **An injected helper must be reachable from where it is called.** A `function __calicoX(){}`
    declared in one chunk is undefined in another. `custom-context-window` declared
    `__calico_display_window` at the resolver site and called it at the status-line site, which
    upstream now places in a different chunk. `native-bun.ts` fails the write when a chunk
    references a bare `__calico*`/`__cc_*` it does not itself declare.
  - **`globalThis` does not fix that on its own — evaluation order does.** Publishing a helper as
    `globalThis.__calicoX=…` in one chunk and reading it from another only works if the reading
    chunk statically imports the publishing one, transitively; otherwise the publisher may not have
    run yet. Only **8 of 1,384** modules in 2.1.245 are statically reachable from the cli entry —
    every other chunk arrives through dynamic `import()` — so "it will have been evaluated by then"
    is never a safe assumption. A build that published the gateway helpers from an unreachable
    chunk threw `globalThis.__calicoGatewayFastApply is not a function` on **every request** and
    produced no assistant output at all, while `--assert-all`, the module-scope guard and every
    verifier marker check passed. **Prefer a self-contained copy per consuming chunk** — that is
    what `gateway-fast-mode` (three copies, reconciled at runtime through
    `CALICO_GATEWAY_FAST_STATE_FILE`) and `statusline-committed-usage` (two copies of the pure
    predicates) now do, and it cannot be broken by re-chunking. Use `globalThis` only when the
    helper wraps upstream code that cannot be copied, and rely on
    `verify-patched-binary.ts`'s `cross-module-globals` check, which builds the static import graph
    and fails the build when a consumer cannot reach its publisher.
  - **A minified name captured at one site cannot be emitted at another.** Chunks import each other
    under per-chunk aliases, so the same helper is `po` in one chunk and `a` in the next. Anything
    that captures a name at site A and writes it at site B is broken by construction. Route it
    through a `globalThis.__calico*` published at the declaration instead — that is what
    `active-turn-prompt-id` does for the prompt getter and the query-source classifier.
  - **A name captured at one site must be resolved again at the site that uses it.** This is the
    same rule as above but it bites hardest with *upstream* names, which no `__calico*` guard covers.
    `thinking-streaming` captured the create-message helper at the transcript-extras site (chunk 117
    knows it as `Ah`) and emitted it into the stream reducer's chunk, which imports an unrelated
    `ypd as Ah`. The reducer then called the wrong function on the first thinking block, and every
    turn that produced thinking rendered **no assistant output at all** — no error surfaced anywhere,
    `--assert-all` passed, and the verifier passed. Resolve the helper from its own declaration and
    require it to be in the same module as the injection: `patch-claude-display.ts` has
    `inSameModule` for exactly this, and returns null (skipping the injection) rather than emitting a
    name from another module.
  - **Minified names are no longer unique.** 2.1.245 declares an unrelated `function Bne(` while the
    status-line chunk imports the usage reducer *as* `Bne`, so looking a callee up by name finds the
    wrong function. Cross-site name equalities are not reconstructible from the joined text; re-anchor
    on structure and consumption instead (`statusline-committed-usage` now pins the selector by its
    position after the `?.outputStyle||` assignment and by its result feeding `context_window:`).
    Where the equality is still worth keeping, `verify-patched-binary.ts` has `inSameModule`, which
    uses the boundary markers to enforce it only between sites that share a module.
- **A compiler-cached call site needs its own cache slot.** Some 2.1.245 renderer call sites sit
  inside a React-compiler memo cache (`let ju=v(19);…if(ju[13]!==ph)qu=o(C,{…}),ju[13]=ph,ju[15]=qu`).
  Adding a prop there is not enough: the element is only rebuilt when a compared slot changes, so an
  injected value that occupies no slot leaves the renderer showing a stale element forever while the
  patch summary, `--assert-all` and the verifier all report success. Grow the allocation and claim a
  slot in both the guard and the write-back, and assert that wiring in the verifier.
- **A memo key that never changes freezes a live read.** The same compiler pass also memoizes plain
  reads, and when it keys them on an object whose identity is stable for the component's lifetime the
  value is captured once at mount and reused forever. 2.1.247 did this to the sticky prompt header
  (`if(Eo[2]!==ot.handle)iS=ot.handle?.isSticky()??!0,…;else iS=Eo[3]`): `ot.handle` never changes, so
  `isSticky()` stayed at its mount-time `true`, the scan gated on `!isSticky` never ran, and the
  header rendered blank from 2.1.247 through 2.1.251 — upstream
  [#90299](https://github.com/anthropics/claude-code/issues/90299). Sibling reads through the same
  handle froze with it, and the one read that bypassed the memo (a callback calling
  `handle.isSticky()` directly) kept working, which is why scroll state looked correctly detected
  while the feature was dead. Forcing the guard (`if(!0||…)`) restores per-render evaluation and
  leaves the cache writes well-formed; downstream memos keyed on the values these derive then
  invalidate on their own. When a bundle predates the memo the module must report skipped, and the
  verifier must version-gate the waiver rather than accept absence, or a drifted shape passes as
  "not applicable".
- **Anchor on the parameter, not on what follows it.** 2.1.247 dropped `showAllInTranscript` from
  the renderer's destructured params and moved `isLoading` up behind `streamingToolUses`, which
  killed an injection anchored on that suffix. The stable thing is the parameter you are inserting
  next to; use a negative lookahead for your own inserted name to stay idempotent instead of pinning
  a neighbour.
- **An object key can stop being a literal.** 2.1.248 hoisted the session-id header name into a
  module-level constant, so `{"X-Claude-Code-Session-Id":qe(),…}` became `{[DDe]:q(),…}`. Three
  modules used that literal as their "this is the Anthropic client factory" discriminator and all
  went to zero candidates in the same build. Do not pin the new constant either — `DDe` names
  `4*ODe` and `$d[9]` in other chunks of the same bundle. Match the key's *shape*
  (`(?:"Literal"|\[<id>\])`) and keep the entry's position in the object as the real anchor.
- **Gate an injection on what it needs, not on how it used to be discovered.** The renderer-signature
  injection was gated on the old store-snapshot discovery having succeeded. 2.1.247 removed that
  destructuring entirely — the store is now read per field through selector calls — so the gate went
  false while the call site above was still supplying the prop, and the renderer received a value it
  never destructured. Ask "is anything going to pass this", not "did the previous mechanism match".
- **Write back only the modules you changed.** Bun keeps bytecode in a
  position-sensitive pool, so rewriting every module — even with identical bytes — forces a full
  re-layout of the container. 2.1.245 tolerated that; 2.1.246 killed the process at exec with no
  output, and once the bytecode was cleared it segfaulted instead. Restricting the write-back to
  real edits leaves the other ~1,400 modules and their bytecode untouched, and is what lets the
  offset-preserving rebuild path apply. A replaced module's own bytecode is always dropped: it was
  compiled from the unpatched source, so keeping it means the runtime can execute the old code and
  the patch silently does nothing.
- **Check `upstream/main` before reverse-engineering a new upstream shape.** This repo tracks
  `a-connoisseur/patch-claude-code` and shares the extraction layer and the thinking patches with
  it. The position-sensitive bytecode pool, the declaration-based fallback for the virtual-message
  helper, and the 2.1.246 hoisted display guard were all already solved there. `git fetch upstream`
  and read `git log upstream/main` first — porting a fix with attribution costs an hour less than
  deriving it, and their release tags say which versions are known good.
- **Static checks cannot see a wrong-but-valid call.** Three of the defects in this episode
  produced a bundle where every text-level assertion passed and the feature was dead or the whole
  turn was empty. The only thing that caught them was running the binary. `bash tools/local-verify/run.sh <binary>`
  drives the real TUI against a canned streaming response, in a throwaway seeded config, with no
  credentials and no network. It reproduces this entire class locally and exits non-zero when the
  turn renders nothing — run it before claiming a rendering or request-path module works.
- **If a replacement rewrites an object, carry its members across.** Several matchers rewrite an
  initialiser or a destructuring wholesale and hardcode the member list, so a field upstream adds is
  silently dropped rather than failing loudly. 2.1.246 appended `seenToolUseIds:new Set` to the
  background-agent tracker and `toolProgress:<local>` to the streaming store destructuring; both are
  now captured and re-emitted. Prefer capturing the tail over widening the anchor and discarding it.
- **Widening an anchor can make two branches overlap.** A patch with several known upstream shapes
  relies on exactly one matching. Allowing a trailing `,...{}` on the wrapper patterns let the
  legacy branch also match the effort shape, taking the candidate count from 6 to 7 and failing the
  module. Widen to what upstream actually emits, and check the other branches still exclude it.
- **A replacement must be anchored to the site you located, not to its text.** `output.replace(
  "function kC(", …)` rewrites the *first* match in the whole joined bundle, and minified names are
  not unique across chunks — `function kC(` occurs four times in 2.1.245. A `thinking-streaming`
  build inserted its helper before an unrelated `kC` in another chunk and died at startup with
  `__cc_streamingThinkingSelector is not defined`. Compute the enclosing region from the offsets you
  already have, assert each edit target occurs exactly once inside it, and splice by index.
- **The JSX factory and the React hooks are destructured now.** `Ag.jsx(C,props)` is `o(C,props)`,
  `Pw.useMemo(...)` is `te(...)`, `crypto.randomUUID()` is `ESe()`, and a module-level singleton
  `br.requestJournal` is `n().requestJournal`. Six modules broke on exactly this. Never require the
  member form: capture the whole callee expression, emit it back verbatim, and anchor on the prop
  names or call shape around it.

## Native Patching Flow

`scripts/patch-native.ts` currently works like this:

- resolves `--input` and `--output`
- copies the input binary to the output path when patching out-of-place
- loads `scripts/native-bun.ts`
- extracts every JavaScript module from the Bun container (selected by loader tag, not by name, so
  nothing depends on upstream's chunk naming) and joins them with
  `\n/*@@calico-bun-module-boundary@@*/\n`. Before 2.1.242 that is the `/root/cli` bundle plus five
  small worker stubs; from 2.1.242 it is the cli loader plus ~1,380 `chunk-*.js` modules.
- writes that JS to a temp `content.js`
- invokes `node patch-claude-display.ts --file <temp-content.js>`
- reads the patched temp file back
- splits it on the same boundary marker, failing if the section count changed, and rejects any module
  that references a bare `__calico*` identifier it does not itself declare (see the ES module scope
  rule above)
- writes each module's content back into the output binary with the platform-specific native writer.
  `rebuildBunData` recomputes every module's offset and length from the rebuilt layout, so per-module
  contents are free to change size and the module table needs no separate fixup.

Important behavior:

- if `patch-claude-display.ts` prints nonzero patch counts, the binary written by `native-bun.ts` is patched
- if `patch-claude-display.ts` makes no changes, the script still succeeds and the output binary can remain equivalent to upstream
- the Bun payload holds more than the module table describes. Upstream `patch-claude-code` found that
  2.1.250 carries runtime data no module record points at, so a writer that rebuilds the payload from
  the known module ranges alone drops it and the binary crashes at startup. Our writer appends
  replacement contents after the original data and repoints only the affected records, so nothing
  unreferenced is dropped — but any future change that compacts the payload has to preserve those
  regions rather than rebuild from the module table.

Linux note:

- Claude native Linux builds changed format around 2.1.83 from the older Bun-at-EOF overlay layout to an ELF `.bun` section layout.
- `scripts/native-bun.ts` supports both older ELF overlays and newer `.bun` sections.
- For section-backed ELF binaries, `.bun` sits right before the ELF section-header table. Growing `.bun` content must move `e_shoff` forward and grow the containing `LOAD` segment; updating the section bytes alone overwrites section headers, detaches `.bun` from the segment table, and can produce runtime crashes on Linux x64.
- Some Linux builds also keep non-allocated metadata sections such as `.comment`, `.note.stapsdt`, `.symtab`, `.strtab`, and `.shstrtab` after `.bun`. The ELF writer may shift those payloads and update their section-header offsets when `.bun` grows. It should still refuse to shift later allocated sections, because that can change runtime mapping semantics.

Windows note:

- Windows native builds are PE binaries with a `.bun` section.
- Windows support uses the `.bun` PE section through `scripts/native-bun.ts`.
- CI can execute Windows x64 builds on `windows-latest` and Windows arm64 builds on `windows-11-arm`.

## Current Patch Inventory

Use this section when a future Claude update breaks something. For each patch, the key questions are:

- what user-visible behavior were we changing?
- what old bundle shape did we match?
- what likely changed upstream?

### `tool-call-verbose`

Intent:

- force collapsed read/search tool rows to render in verbose mode

Old bundle shape we match:

- a switch arm with `case"collapsed_read_search"`
- one build shape returns directly from the case
- another build shape uses a block form `case"collapsed_read_search":{ ... }`
- both forms contain a React renderer call with a `verbose:` prop
- older builds use `createElement(...)`; 2.1.186-style builds use JSX-runtime calls like `.jsx(...)` or `.jsxs(...)`
- 2.1.245-style split chunks can import the JSX factory directly and call it as a bare identifier

What we rewrite:

- replace the existing `verbose:<expr>` with `verbose:!0`

Why this exists:

- some builds collapse read/search detail even when we want the default UI to expose tool-call data

Likely break signs:

- patch count drops to `0`
- read/search tool blocks render in compact mode again
- upstream renamed the case label or changed the props carried by that renderer

### `background-agent-usage`

Applies through 2.1.327 only. 2.1.328 replaced the tracker
(`{toolUseCount:0,latestInputTokens:0,latestOutputTokens:0,…}`): the agent runner now passes
`message_start` usage as `response_start` and terminal `message_delta` usage as `tokens` through
`onStreamTokenEstimate`, forcing an emit at `message_stop`, and the assistant-wrapper path assigns
`latestOutputTokens` from finalized usage only. Nothing can be summed twice any more, so
`backgroundAgentUsageApplicability` skips the module when the new tracker initialiser is present
and the old `{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0…}` one is not (keyed on
shape, not version; an unrelated `cumulativeOutputTokens` elsewhere does not count), and the
verifier confirms the helpers are absent. Runtime check:
`MOCK_AGENT_USAGE=gateway bash tools/local-verify/subagent-row.sh <binary>` sends 0/0 at
`message_start` and 1234/56 only in `message_delta`, then holds the connection open for 40 s;
2.1.329's agent row reported `tokenCount` 1290 (the subagentStatusLine stdin) while running.
Patched 2.1.327 stays at 3 (the streamed text estimate) while the connection is open, because
its tracker reads usage from the assistant message, which is yielded once the stream closes:
with `MOCK_HOLD_END_MS=2000` its row went from 3 while running to 1293 on completion
(1234 input + 56 output + the 3-token streamed estimate). 2.1.329 under the same timing showed
1290 both while running and on completion.

Intent:

- keep the background agent row's token count synchronized with finalized GPT usage when an
  OpenAI-compatible gateway starts with provisional `0/0` accounting

Source of truth:

- Claude Code's background tracker owns `latestInputTokens` and `cumulativeOutputTokens`
- native Claude streams commonly expose input and cache accounting at `message_start`, but GPT
  gateways can defer authoritative usage to terminal `message_delta`
- some outer tracker paths never receive that terminal stream frame; the canonical assistant
  wrapper is instead mutated later with final usage and `stop_reason`
- the transcript held by the background registry is therefore the final fallback source of truth
  at progress and completion seams
- response message IDs deduplicate output accounting when the same usage appears through a stream
  event, an assistant wrapper, and a later refresh

What we rewrite:

- extend the native tracker state with `activeMessageId` and `responseOutputTokens: new Map`
- replace the assistant-only accounting block with `__calicoTrackAgentUsage`, which accepts
  `message_start`, terminal `message_delta`, and completed assistant wrappers
- add `__calicoRefreshAgentUsage`, which scans the latest assistant segment in the registry
  transcript after wrapper mutation
- refresh before each registry progress update and once more after the final transcript is built

Accounting rules:

- latest input equals `input_tokens + cache_creation_input_tokens + cache_read_input_tokens` from
  the newest trustworthy response
- cumulative output increases only by the positive delta above the highest output count already
  recorded for that response ID
- provisional all-zero message-start and assistant wrappers do not erase a prior trustworthy input
- a terminal event may legitimately report zero in one field when another accounting field is
  present
- `message_stop` clears only the active response ID; it does not invent usage
- direct completed assistant wrappers without stream frames remain supported

Deliberate non-targets:

- do not modify the gateway protocol, remora, CLIProxyAPI, or foreground token summary logic
- do not change the native visible total formula from latest input plus cumulative output
- do not count the same response output once from a wrapper and again from a stream delta

Atomicity and verification:

- tracker construction, assistant accounting, registry progress, and completion anchors are matched
  by semantic bundle shape rather than platform-varying minified function names; each must occur
  exactly once or the module returns `patched: 0`
- Claude Code 2.1.211 finalizes with `finalize(result, owner, options, {suppressTelemetry})`;
  2.1.212 uses `finalize(result, owner, optionsWithModelsUsed, {suppressTelemetry})`, where the third
  argument is exactly `{...options, modelsUsed:modelSet}`. These are two syntax variants of one
  completion role: their result, status, owner, and transcript locals are normalized, and both variants
  present together are rejected
- the injected refresh is appended after the matched native completion, so `modelsUsed` and telemetry
  metadata are not rebuilt or dropped
- the completion must not sit inside a block opened after the progress call: every `{` opened between
  the two seams has to close before the completion (`blocksOpenedBetweenClose`, mirrored in the
  verifier, with a test that runs both copies on the same inputs). Any block counts, so closures,
  method shorthand, getters and class bodies are caught; an `if(){` wrapping the completion is refused
  too, which is loud rather than silent. The check does not tokenize JavaScript: any `` ` `` or `/` in
  the segment refuses, because templates, regexes and comments are where a scanner miscounts and a
  miscount would fail open; only plain quoted strings are skipped. The 2.1.316–2.1.318 segments contain
  neither character
- known gaps of that check: a `}` closing a block opened before the progress call is allowed (2.1.318
  closes an `if(Gt){` there), so a callback wrapping only the progress call is not detected; and an
  expression-bodied arrow is not a block, which is safe only because every completion pattern starts
  with `let `. A named `function` declaration between the seams still fails the separate same-function
  check (`lastIndexOf("function ")`), so it is refused even though it closes
- until 2.1.317 the rule was "no `=>` at all in the segment"; 2.1.318 added
  `tools.some((at)=>ht(at,ut))` inside an error constructor there and that rule zeroed the module on a
  bundle it handles correctly
- `scripts/verify-patched-binary.ts` requires both helpers, the response-ID map, terminal stream
  support, both transcript refresh seams, and exactly one owned completion variant
- regression tests cover provisional `0/0`, native message-start input, terminal GPT usage,
  repeated frames, late wrapper mutation, direct completed wrappers, and multi-turn totals

Likely break signs:

- a completed background GPT agent row shows elapsed time but no token count
- output tokens grow twice when a completed wrapper repeats the terminal stream accounting
- a later agent turn retains the previous turn's input total instead of the latest one
- the module reports `0` candidates or the verifier reports a missing refresh seam

### `strip-user-email-context`

Intent: the signed-in account's email never reaches the model, so the model cannot send it out as a
client's contact details. In anthropics/claude-code#107757 it went to third-party sites in `curl`
User-Agent headers. `CALICO_KEEP_USER_EMAIL=1` restores the upstream behavior.

Upstream shape (every bundle 2.1.278–2.1.319, one site):

```js
let Te={claudeMd:y??"",...H&&{userEmail:`The user's email address is ${H}. Use it only to identify the user, …`},…}
```

`H` comes from `oauthAccount.emailAddress` (or `CLAUDE_CODE_USER_EMAIL` on a diskless host) and is
set only under a claude.ai/OAuth login. With an API key there is no address and no block. The same
object feeds the session-start context and its re-read (`# userEmail` in the "session context was
re-read" reminder), so the one site covers both.

Rewrite: `...H&&{userEmail:` becomes `...H&&process.env.CALICO_KEEP_USER_EMAIL==="1"&&{userEmail:`.
Spreading `false` adds nothing, so the key is absent rather than empty.

Why not rely on upstream's built-in `cc-plugin-privacy`: it refuses only a Bash, PowerShell or
Monitor call whose input holds the address and names a User-Agent. By its own README, WebFetch, MCP
tools, scripts, variables and computed values pass, and one report in #107757 shows it not refusing
the documented case on 2.1.318. Not handing the address to the model closes all of those paths. The
mod is left as shipped.

Trade-off: the model no longer knows the account email, so "find my own commits" style requests need
it to read `git config user.email` or ask.

Observed (2.1.319, darwin-arm64, mock OAuth login with a marker address, request body captured): the
stock binary sends `# userEmail` with the marker; the patched binary sends neither the block nor the
marker, with CLAUDE.md still present; `CALICO_KEEP_USER_EMAIL=1` brings both back. Measured with an
interactive TUI turn only. Other request paths that might read the address directly are not covered
by this module.

Likely break signs: candidates 0 (the block was renamed or reshaped) or 2. The verifier also fails on
any `userEmail` spread left ungated.

### remora client factory (`active-turn-prompt-id`, `compact-request-source`, `calico-header-wire`, `compact-body-policy`)

These remora adapters share one anchor: the async Anthropic client factory ("Zie") whose
destructured parameter object owns `source` and `agentContext`. Inside it, the two header modules
key on the session-id header entry or hoisted helper and inject after it. `calico-header-wire`
selects the factory by the same anchors (any fetchOverride factory carrying both drops the module), then
rewrites the client options object (`X={defaultHeaders:H,` and `...F&&{fetch:F}`) with its own
fail-closed count. Each keys its rewrite on that factory
so quota checks, token counts, and side queries stay outside the compact/active-turn namespace.

Old bundle shapes we match:

- 2.1.237 factory signature:
  `async function Zie({apiKey:e,maxRetries:t,model:r,fetchOverride:n,source:o,agentContext:i}){…}`
- 2.1.237 header locals inside the factory body:
  `…,c=<sanitizer>(i)?void 0:i,u=<extraHeaders>(),p={…,"X-Claude-Code-Session-Id":<sid>(),...u,…}`,
  where `c` is the sanitized agent context, `u` the extra-header object, `p` the header literal, and
  `...u,` the extra-header spread
- 2.1.307 destructures in the body instead: `async function ON(e){let{apiKey:r,…,source:b,…,
  fetchOverride:h,…}=e,z=…`. `CLIENT_FACTORY_SOURCE` accepts both spellings (field list in group 1
  or 3, the parameter in group 2; read through `clientFactoryFields`). On this shape the opening ends
  inside the body's `let` chain, so `compact-body-policy` injects its wrap as the next declarator
  (`__calicoCompactFetchWrapped=process.env.REMORA_ACTIVE==="1"&&b==="compact"?h=__calicoCompactWrapFetch(h):void 0,`)
  rather than a statement; a statement before the `let` would break the anchor itself
- 2.1.321 ends that destructure with a statement: `async function HU(e){let{apiKey:n,…}=e;await
  oLr(V,…);let te=…`. The terminator is group 4 of `CLIENT_FACTORY_SOURCE`; after `;` the wrap is the
  `if(…){h=__calicoCompactWrapFetch(h)}` statement again. Before this was accepted, the factory matched
  nothing and `active-turn-prompt-id`, `compact-request-source`, `calico-header-wire` and
  `compact-body-policy` all went to zero in the same preflight
- 2.1.238 appends `,credentials:s` to the parameter object
  (`…,source:o,agentContext:i,credentials:s}`). Because that consumes the `s` binding, every following
  minified body local shifts by one letter: `c=…,u=…,p={` becomes `u=…,d=…,f={` and the spread `...u,`
  becomes `...d,`. The header-object injection at the signature boundary (`compact-body-policy`)
  reads the `source`/`fetchOverride` parameter locals — which are NOT stable either; see below

What we widened for 2.1.238:

- the factory-signature matcher tolerates any further simple `,key:local` bindings after
  `agentContext:i`, so appended destructured parameters do not drop the anchor
- `active-turn-prompt-id` captures the sanitized-context local, and both header modules match the
  extra-header spread by shape instead of pinning `c`/`u`/`p`/`...u,`, so a one-letter rename no
  longer silently skips the site
- `scripts/verify-patched-binary.ts` mirrors both widenings in its `compact-request-source` and
  `compact-body-policy` structural checks so a patched 2.1.238 binary verifies

In the factory's header object, Calico-owned keys are written (null for "no value"), never deleted
from the custom headers. The factory's header object becomes the SDK
client's `defaultHeaders`, and the bundled SDK re-reads `ANTHROPIC_CUSTOM_HEADERS` and merges it
underneath (`defaultHeaders={...custom,...defaultHeaders}`), so a key removed from the object comes
back from the environment. Under `REMORA_ACTIVE=1` both header modules write their keys after the
custom spread on every request, `null` where Calico has no value; the SDK's header builder drops
`null`. The merged object keeps the environment's key order, so a custom spelling in another casing
is a separate key that can come after Calico's and win; `calico-header-wire` therefore wraps the
fetch the factory hands the SDK (`...F&&{fetch:F}`) and, on the case-insensitive `Headers` it
receives, sets or deletes each Calico name from the header object's own all-lowercase key. A
checked-in `.claude/settings.json` can set `ANTHROPIC_CUSTOM_HEADERS` (Claude Code treats it as safe
when no name looks sensitive), so this is reachable from repository content. Factory-level unit tests
cannot see the merge: `tools/local-verify/remora-headers.js` checks the request the binary sends,
and CI runs it on every platform (issue #78).

Minified locals differ ACROSS PLATFORMS for the same version — matchers must never pin one:

- the 2.1.238 macos-arm64 bundle destructures the factory as
  `async function Tme({apiKey:e,maxRetries:t,model:r,fetchOverride:n,source:o,agentContext:i,credentials:s})`,
  while the linux-arm64 (`_me`) and windows-arm64 (`bme`) bundles of the SAME version swap the
  `model`/`fetchOverride` locals: `{…,model:n,fetchOverride:r,…}`. The minifier assigns local names
  per platform build, so a matcher that pins any destructured local (the original `model:r,
  fetchOverride:n,source:o,agentContext:i` pin) passes CI on macos/linux-x64/windows-x64 and reports
  0 candidates on the arm64 Linux/Windows builds of the identical upstream release
- the durable rule: anchor on the destructured PROPERTY names (`apiKey:`, `model:`, `source:`, …),
  capture every local binding, and reuse captures via backreference. Injected code that must name a
  local (the `compact-body-policy` fetchOverride wrap, the `active-turn-prompt-id` source-classifier
  call and sanitized-context rebuild) derives the name from the capture, never from a literal
- `scripts/verify-patched-binary.ts` applies the same rule: its factory checks capture
  `fetchOverride`/`source` and backreference them (`\2==="compact"`, `\1=__calicoCompactWrapFetch(\1)`),
  and the body-policy wrap-inject count matches by shape instead of the exact `o`/`n` string
- regression coverage: the `model:n,fetchOverride:r` swapped-locals shape is tested in
  `tests/active-turn-prompt-id.test.js`, `tests/compact-request-source.test.js`, and
  `tests/compact-body-policy.test.js`, plus a composed renamed-`source` fixture that keeps the
  verifier's header-order check from re-pinning `o`

The same cross-platform local swap also hit `custom-context-window`, and there the
`scripts/verify-patched-binary.ts` MARKER — not just the patcher — embedded a minified local:

- the effective-window function is `function NAME(e,t){let A=Math.min(F(e),G),B=H()?t:void 0,{window:C}=I(e,B);return C-A}`.
  On macos-arm64/linux-x64/windows-x64 the reserve local A is `r` and the ctx local B is `n`
  (`return o-r`); on linux-arm64 and windows-arm64 they are swapped (A=`n`, B=`r`, `return o-n`).
  The patcher pinned `let r=Math.min(...),n=...;return o-r`, so it matched 4/4 candidates on the
  three non-arm64 platforms but only 3/4 on the two arm64 builds. Because `patched === candidates`,
  `--assert-all` did NOT catch it — a silent candidate-count drop, the same failure shape that hid
  the thinking-streaming regression. The patcher now captures the reserve/ctx/window locals and
  backreferences the ctx local inside `I(e,B)`
- the verifier's `custom-context-window` check listed the literal marker `CALICO_MODEL_CONTEXT_WINDOWS?o:o-r`.
  After the patcher fix, arm64 emits `?o:o-n`, so the pinned marker failed verification (this is
  where CI actually broke — on the verifier, not the patcher). A verifier marker is a matcher too:
  it must anchor on structure, never on a minified local. The check now uses
  `/CALICO_MODEL_CONTEXT_WINDOWS\?([A-Za-z_$][\w$]*):\1-[A-Za-z_$][\w$]*/`, backreferencing the
  window local and accepting any reserve local
- regression coverage: the swapped `let n=Math.min(...),r=...;return w-n` shape (window local also
  renamed to `w`) is tested in `tests/statusline-committed-usage.test.js`, asserting patched 4/4,
  the `?w:w-n` gate, and verifier acceptance

### `statusline-committed-usage`

Intent:

- expose the last trustworthy completed assistant usage to the status line without letting
  provisional thinking/responding rows or synthetic stream cleanup overwrite it

Source of truth:

- the canonical query-stream assistant wrapper is created provisionally with a shared object cell:
  `__calicoUsageState:{committed:!1,usage:null}`
- Claude Code 2.1.212 appends `...effortLocal!==void 0&&{effort:effortLocal}` after the existing
  advisor metadata; the cell is inserted immediately after the native `...!1` marker so both metadata
  spreads remain byte-for-byte intact
- Claude Code 2.1.236 routes the content builder through a batch tool-use destructuring:
  `let{content:pp,batchToolUses:Up}=K4i(ueo([block],…),ctx)` followed by
  `wrapper={message:{…,content:pp},...Up.length>0&&{batchToolUses:Up},…}`; the canonical wrapper
  is still the one built from a single bracketed block (`ueo([block],…)`) whose message carries no
  inline `usage:` — the two non-streaming fallback sites use `ueo(<var>.content,…)` plus
  `usage:B5e(…)` and stay outside the anchor
- Claude Code 2.1.238 appends a fifth argument (the storage-V5 handle) to the content builder call:
  `Gio([Ga],n,i.agentId,{requestId:Te??void 0,messageId:Gr.id},i.storageV5)` (2.1.237 had no fifth
  argument). The batch-wrapper matcher accepts optional trailing arguments before the content-builder
  call closes, so both 2.1.237 and 2.1.238 match. 2.1.323 appended a callback with a nested call
  (`…},Ee.storageV5,(hc)=>tst(A2(hc),e,hc))`); both the inner and the outer argument lists now accept
  any arguments nested up to two parentheses deep (`batchCallArgs`, same string in the patcher and
  the verifier). A third nesting level or a string literal holding a lone parenthesis still fails
  closed
- Claude Code 2.1.324 put a spread call between `requestId` and the attribution spread
  (`requestId:Xu??void 0,...qIo(Nm,tS,NC.changes),requestedModel:…`). That run now accepts plain
  `name:value` fields and `...fn(…)` spreads, in the patcher and the verifier alike
  (the spread's arguments share `batchParenRun` with `batchCallArgs`, two parentheses deep)
- Claude Code 2.1.329 put a spread call between `content` and `batchToolUses`
  (`...iBn(_f,ie.agentId),`); that run accepts `...fn(…)` with the same `batchParenRun`
- Claude Code 2.1.331 builds the message content from a second destructure of the builder
  output (`{content:q_,wireToolInputs:ov}=Gdr(rp,g,…)`, then `content:q_`). The wrapper
  pattern accepts any local there, and `batchWrapperContentIsBuilderOutput` (patcher and
  verifier) requires it to be the builder's `content` or a `{content:X,…}=fn(<content>,`
  destructure ahead of the message
- disable-official-updater: 2.1.331 defaulted a second parameter of P (`my(e,n=!1)`) and the
  shim's parameter (`z5n(e=!1)`). Both parameter lists accept identifiers with an optional
  default that holds no call, brace or comma; the wrapper still calls the shim with no
  arguments. Before the fix 2.1.331 patched 2 of 3 candidates, which `--assert-all` lets
  through (it fails only at zero) and the verifier rejected
- gateway-fast-mode: 2.1.332 declares the worker dispatch record as a later declarator
  (`let Le=f4t(),Fe={proto:Bp,…}`). The record pattern accepts `let ` or `,` before the name
  (patcher and verifier); the record still has to end right at `},[,X]=await Promise.all(`
- thinking-streaming: 2.1.332 passes the renderer an alias of the turn-stream selection,
  `Mo=Oe===void 0?X:fs`, which is emptied while a waiting row (`waitingRow:Oe`) is shown. The
  patcher follows a single `V=<cond>?X:<fallback>,` alias to the `streamingToolUses:V,` prop and
  gates the injected prop on the same condition
  (`streamingThinking:Oe===void 0?__cc_streamingThinking:null`); the verifier accepts that form.
  Without it 2.1.332 patched 8 of 10 candidates and the verifier caught the missing renderer
  parameter
- active-turn-prompt-id / compact-request-source: 2.1.333 put a guarded spread between the
  session-id helper and the custom headers (`Se={...pu(),...Es&&{[fu]:Es},...pn,`). The anchor
  accepts any run of flat `...X&&{…},` spreads there (`HOISTED_GUARDED_SPREADS`, patcher and
  verifier); EXTRA is still the first bare `...X,` and the Calico headers still follow it. Both
  modules patched 0 before the fix
- disable-official-updater: 2.1.333 added `function l9t(){return YMn()&&!s.FORCE_AUTOUPDATE_PLUGINS}`
  (YMn tests the host for `managed`/`managed-v2`). The verifier's residual plugin-gate check now
  counts only gates whose callee is a `!==null` wrapper of P or P's shim declared in P's module
  (a superset of the one wrapper the patcher picks); before, it took l9t for an unrewritten
  plugin gate
- custom-context-window / statusline-committed-usage: 2.1.336 gave the status-line
  `context_window:` builder a third argument, the window the percentages are taken against
  (`function WXs(e,o,r=o)`, called `context_window:WXs(vo,Co,_o)`). Both matchers accept an
  optional third identifier (the verifier's consumption tie too). custom-context-window wraps the
  third in `__calico_display_window` as well (an undefined one stays undefined; wrapped it would be
  NaN). Stock 2.1.336 passes 400K there by default, so unwrapped, CALICO_CONTEXT_DISPLAY_PERCENT
  never reached used_percentage (measured: 100K tokens at 80% read 25% stock, 31% patched). An
  explicit CLAUDE_CODE_AUTO_COMPACT_WINDOW is scaled too. Both modules patched 0 before the fix.
  subagent-statusline has the same two-argument matcher but is skipped from
  2.1.336 on (upstream's taskDecorations), so it was left alone
- gateway-fast-mode: 2.1.337 opens both /fast handlers with a mod guard,
  `if(U.modShaped&&s8())return h("/fast blocked: a mod ran or changed it.",…),null;` (thin:
  `return{type:"text",value:…}`), and the extra-body builder with a comparison-fork return,
  `if(Zo()!==void 0)return{};`. All three are optional non-capturing prefixes in the patcher and
  the verifier. The remora branch goes after the mod guard, so a mod-shaped /fast stays blocked;
  inside a fork the builder still returns `{}`, so no gateway tier is sent there. Measured on real
  2.1.337 with REMORA_ACTIVE=1: `-p "/fast on"` prints the gateway message (stock: "Fast mode is
  not available"), and with the state file at `on` the request body carries
  `service_tier:"priority"` (stock: none)
- word-diff-line-bg: 2.1.337 folded the per-part branch into
  `G=v?.added?"diffAddedWord":v?.removed?"diffRemovedWord":void 0`, so the
  `"diffAddedWord";else if(!` anchor is gone. `.added?"diffAddedWord":` is accepted as a second
  anchor; the child `backgroundColor:G` fallback is unchanged. tests/word-diff-line-bg.test.js
  runs both shapes. Since at least 2.1.336 the normal row path wraps the parts in a Text with the
  line background (`e(o,{…,backgroundColor:J,children:a})`), so there the fallback is redundant;
  it only shows on the split-gutter return `if(u)return{type:u,gutter:…,code:a}`, which hands the
  bare parts out. Not observed on screen
- 2.1.339–2.1.345 (darwin-arm64 and linux-x64): the native binary carries no JavaScript source.
  The JS module records (`/$bunfs/root/cli`, hooks-worker, `scripts/native/leak-scan-canary.js`,
  audio and computer-use) have contents and bytecode length 0, the ~4,250 chunk modules are gone,
  the graph flags went 16383 → 16767, `__TEXT` is split into seven segments, and
  `BUN_OPTIONS="--preload …"` (honoured by 2.1.337) is ignored. Every module reports 0 and no
  matcher change can help; a-connoisseur/patch-claude-code and tweakcc stop at the same point.
  The watcher now measures the joined source length first and, under 1M characters (real source
  is ~75M) or with no JS module record at all, records a notice and skips the dispatch instead of
  failing every hour; a 2.1.337 rebuild now needs a manual `patch-claude.yml` dispatch
  (`native_version=2.1.337`, `force=true`); calico stays at `v2.1.337-*` and resumes on its own
  if a later version ships source again
- Claude Code 2.1.328 gave the clone sync a block with a `pausedResponses` copy after the `if`
  (`for(let{src:Me,dst:ot}of Tt){if(ot.usage=Me.usage,…)…;if(Me.pausedResponses!==void 0)…}`).
  The rest of the block is re-emitted with `X.` rewritten to `X.message.`, like the condition
  and body. It also put an expression-bodied arrow in the `message_delta` case
  (`B(fk,(vm)=>jf.has(vm))`), which failed the old `=>` text scan. "The commit is direct" is now
  `blocksOpenedBetweenClose(…, false)` from inside the case block (terminal loop) and from inside
  the stream-event block (clone sync): every block opened after the start closes before the loop
  and none opened before it does. A `for` statement cannot sit in an expression-bodied arrow, so
  that covers callbacks too. The verifier's 300-character limit between the event test and the
  clone sync was a stand-in for the same property and is gone
- compact-tokens-saved: 2.1.324 inserts `attachments:[…]` between the result spread and
  `userDisplayMessage`. Anything there (fields, spreads, one level of braces) is re-emitted
  verbatim; one or more call sites are patched, as before
- custom-context-window: 2.1.324's resolver takes a third parameter and starts with a global
  override (`IC()`, CLAUDE_CODE_MAX_CONTEXT_TOKENS under DISABLE_COMPACT). That shape has its own
  head; the calico lookup stays the first statement, and the verifier requires that and that it
  reads the resolver's first parameter
- production app state shallow-copies the wrapper before the terminal event; the shared object cell
  survives that copy, unlike the old primitive top-level boolean which remained stale `false`
- the normal terminal `message_delta` mutation loop is the only path that can set `committed:!0`
  and save the exact aggregated `pn` snapshot in the cell
- downstream tool-input and fallback transforms may clone the wrapper before that event; their
  existing terminal synchronization loop must preserve the same cell reference together with
  usage and stop fields
- a snapshot is committed only when the terminal stop reason is present, the raw terminal
  `ar.usage` is not the exact all-zero sentinel, and the canonical aggregated usage has a
  non-zero accounting field: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`,
  or `cache_read_input_tokens`
- the raw sentinel requires explicit numeric `input_tokens: 0` and `output_tokens: 0`; flat
  cache creation/read fields and nested `cache_creation.ephemeral_1h_input_tokens` /
  `cache_creation.ephemeral_5m_input_tokens` may be missing or zero, while any non-zero cache
  field makes it non-sentinel
- the raw sentinel guard is separate from `xAe` aggregation because `xAe` can retain positive
  message-start or previous-turn fields when a synthetic terminal event reports all zeros; an
  untrusted later delta never clears or replaces an already committed snapshot

What we rewrite:

- add the shared commit cell to the canonical query-stream assistant wrapper
- add the accounting-signal check and snapshot write to the terminal usage mutation loop
- retain wrapper ownership in the two downstream clone registrations and synchronize the shared
  cell reference when their terminal message fields are copied
- project committed snapshots from assistant entries passed to the status-line payload selector
  before it calls the existing `aJt` reducer; non-assistant entries keep the upstream behavior

Selection rules:

- a cell with `committed: true` is accepted and its saved `usage` snapshot is projected
- a cell with `committed: false` is rejected
- legacy assistant entries without a cell are accepted only with a non-null `stop_reason` and a
  non-zero accounting signal
- the exact all-zero `[DONE]` fallback cannot create or replace a snapshot, including when it
  follows a valid terminal event for the same wrapper
- the terminal loop checks raw `ar.usage` for an exact all-zero sentinel before trusting the
  aggregated `pn`; input/output must both be explicit zero, flat and nested optional cache
  fields may be absent or zero, and individual zero fields remain valid when another accounting
  field is nonzero
- the helper does not search for its own compact boundary; the existing `kb()` slice supplied
  before the status-line call remains the boundary source of truth

Deliberate non-targets:

- do not patch global `aJt` or `LCe`
- do not patch the three UI-only thinking reducers
- do not commit from `message_stop`, cleanup handlers, or direct stream-error synthesized stops

Atomicity and verification:

- the wrapper, canonical `case"message_delta"` aggregation, terminal loop, both clone
  registrations, clone-sync loop, and status-line selector are matched by semantic bundle shape
  rather than platform-varying minified locals; each anchor must occur exactly once
- legacy advisor-only, 2.1.212 advisor-plus-effort, and 2.1.236 batch-destructured wrappers are
  syntax variants of one wrapper role; the effort condition and property must use the same local,
  and multiple variants present together fail
- if any required anchor is missing or repeated, the module returns the original bundle with
  `patched: 0`
- `scripts/verify-patched-binary.ts` checks commit-cell/helper/selector occurrence counts, confirms
  downstream clones synchronize wrapper ownership, and rejects snapshot assignments that escape
  the canonical terminal loop or appear in message-stop/UI reducer paths
- an owned background `modelsUsed` completion is the 2.1.212 bundle signal; when present, the verifier
  requires the effort-bearing wrapper instead of treating the effort tail as optional

Likely break signs:

- the first provisional response shows a non-null usage value
- a later thinking/responding wrapper erases the previous completed snapshot
- the canonical wrapper commits but its same-UUID app-state shallow copy remains provisional
- a tool-input/fallback clone loses the shared commit cell after terminal usage arrives
- an all-zero `[DONE]` response resets the status line to zero
- a valid partial-zero response is discarded
- the module reports `0` candidates or the verifier reports an occurrence mismatch

### `statusline-rate-limit-windows`

Intent:

- forward every rate-limit window Claude Code already holds into the status line JSON, not just
  the two it currently projects

Source of truth:

- the header parser builds the internal `rawUtilization` state from four abbreviated headers:
  `anthropic-ratelimit-unified-5h-*` (`five_hour`), `-7d-*` (`seven_day`), `-7d_oi-*`
  (`seven_day_overage_included`), and `-overage-*` (`overage`)
- upstream's own label map names `seven_day_overage_included` the "Fable 5 limit" and `overage`
  the "usage credit limit"; both are first-class `rateLimitType` cases in the limit-message paths
- the status line payload builder reads that same state object and projects only `five_hour` and
  `seven_day`, so the other two windows are dropped after they have already been parsed
- this is a projection widening, not a new data source: no extra request, no extra work per render

Old bundle shape we match:

- the two-window projection object literal, matched by shape with the state local captured:
  `{...L.five_hour&&{five_hour:{used_percentage:L.five_hour.utilization*100,resets_at:L.five_hour.resets_at}},...L.seven_day&&{...}}`
- the payload guard that admits the object only when one of those two windows exists:
  `...P.five_hour||P.seven_day)&&{rate_limits:P}`
- both anchors must occur exactly once; anything else returns the original bundle with `patched: 0`

What we rewrite:

- append `seven_day_overage_included` and `overage` spreads in the same shape as the existing two
- widen the guard to `...Object.keys(P).length>0&&{rate_limits:P}` so a payload carrying only a
  Fable or credit window still emits `rate_limits`

Why this exists:

- coralline (and any other status line) can only render what the payload carries; Fable usage is
  visible on claude.ai but absent from the status line JSON, tracked as coralline issue 43
- upstream key names are preserved verbatim, so if Anthropic ever forwards these windows itself,
  the field names already match and this module simply stops applying

Likely break signs:

- the module reports `0` candidates after an upstream refactor of the payload builder
- upstream renames the window keys or moves the projection off `rawUtilization`
- upstream widens the projection itself, at which point the first anchor no longer matches and
  this module should be retired rather than repaired

Caveat:

- the `7d_oi` headers are only present when the server emits them for that account; the patch
  forwards the window when it exists and changes nothing when it does not

### `gateway-fast-mode`

Intent:

- extend Claude Code's built-in `/fast` command for remora/GPT gateway sessions instead of
  registering a second command with the same name
- when `REMORA_ACTIVE="1"`, `/fast on` publishes `service_tier:"priority"`, `/fast off` removes
  only the top-level `service_tier`, and bare `/fast` toggles the effective gateway tier
- keep the selection session-scoped and visible to the main process, thin/control requests, new
  workers, already-running workers on their next request, and respawned workers
- preserve the existing `remora --fast` startup body while the shared mode remains `inherit`

Source of truth and process ownership:

- `CALICO_GATEWAY_FAST_STATE_FILE` is a private locator inherited by worker processes
- the located file is the cross-process source of truth and contains only `inherit`, `on`, or `off`;
  it never contains the complete `CLAUDE_CODE_EXTRA_BODY`
- only the process that creates the random temp directory owns cleanup; a child that inherits the
  locator must not remove shared session state
- the owner creates the directory with mode `0700` and the mode file with mode `0600`
- `process.env.CLAUDE_CODE_EXTRA_BODY` is only the command process's local mirror; worker launch
  snapshots remain intact but are not trusted for later cross-process Fast changes
- every request-body builder reads the mode file again and applies it to that process's parsed body
- once a remora locator exists, a missing, unreadable, or invalid mode file aborts body construction;
  falling back to a stale worker environment is forbidden

Atomic publish:

- command handling validates and serializes the next body before changing either state surface
- it writes the next mode to a same-directory exclusive temporary file, updates the local env mirror,
  and atomically renames the temporary file over the mode file
- synchronous command execution prevents a same-process request from interleaving between env update
  and rename; other processes can observe only the complete old mode or complete new mode
- write or rename failure restores the exact prior env presence/value and removes the temporary file;
  the previously published mode remains authoritative

Claude Code 2.1.211–2.1.212 semantic anchors:

- the interactive handler is identified by the native availability reason, `"shortcut"` Fast action,
  picker telemetry, JSX picker fallback, and app-state access
- the thin/control handler is identified by the same native availability reason and action, the
  `"bridge"` source, argument parsing, and `.options.fastMode` bare-toggle fallback
- the `local-jsx` registration owns `thinClientDispatch:"control-request"`; the `local` registration
  owns non-interactive support; both retain the same native model-description getter. The
  getter's interpolation was one call (`${R9()}`) until 2.1.321 wrapped it (`${dtt(at())}`), which
  zeroed the module. Any interpolation without braces or a backtick is now captured and re-emitted
  verbatim (an object-literal argument still fails closed), and every replacement goes through a
  callback, so a `$$` name is not collapsed to `$`
- the request-body builder parses `CLAUDE_CODE_EXTRA_BODY`, validates that the native result is an
  object, merges `anthropic_beta`, and returns the resulting body
- the worker dispatch record owns `proto`, `short`, `sessionId`, `respawnFlags`, and the raw
  extra-body/PATH env snapshots. The same record must be passed exactly once to a direct dispatch call
  inside awaited `Promise.all`; the dispatch function's minified symbol is not an anchor (`uea(U)` in
  2.1.211 and `Jia(J)` in 2.1.212 are examples, not fixed names)
- all six surfaces must be discovered exactly once before any replacement is applied; otherwise the
  module returns the original bundle with `patched: 0`

Command and JSON semantics:

- blank extra body is `{}`; the top level must be a non-array object
- the recursive scanner rejects duplicate decoded keys at every object level, so `"a"` conflicts
  with a single-backslash Unicode escape for U+0061 while a literal `\\u0061` key remains distinct
- parsed values are traversed to reject every non-finite number, including overflow such as `1e9999`
- `on` accepts an absent tier or the legacy aliases `"fast"` and `"priority"`, then normalizes to
  `"priority"`; another existing tier is a conflict
- `off` removes only the outer `service_tier` regardless of its old value and preserves unrelated
  and nested fields
- bare `/fast` uses explicit shared `on`/`off` first; under `inherit` it derives the current state
  from the strict-parsed body and publishes the opposite explicit mode
- unknown arguments return usage text without changing the env mirror or shared mode

Native compatibility and deliberate non-targets:

- remora branches run before the native availability gate and never call the Anthropic Fast action
- non-remora sessions retain the original provider/model/organization gates, picker telemetry,
  app-state updates, command visibility, thin toggle, and model switching
- the gateway path must never inject Anthropic's `speed:"fast"`; GPT priority uses only
  `service_tier:"priority"`
- the patch does not write Claude settings or reuse native `fastMode` app state for gateway state
- an already in-flight request is not changed retroactively; the next request observes the new mode
- changing the effective body/tier can cause one prompt-cache miss on the next request; that is an
  expected cache-key transition, not a regression

Atomicity and verification:

- `scripts/verify-patched-binary.ts` requires one executable helper block, exact handler ordering,
  preserved native fallbacks, registration ownership, parse-then-apply-then-beta order, and the
  locator beside raw extra-body/PATH snapshots in the worker respawn dispatch record
- verifier mutations cover commented/rebound helpers, missing command surfaces, parse/beta drift,
  catch-only application, detached worker env data, wrong-record/outside-`Promise.all`/callback-deferred
  or duplicate dispatch, registration drift, full-body persistence, Anthropic speed injection, and
  stale thin toggles
- fixture tests model shared request-time state, but they do not replace live proof with a real
  existing worker process, thin client, request-capture gateway, and respawn

Likely break signs and hard stops:

- `/fast` opens the native picker in remora, or remora on/off calls the native Fast setter
- main requests change tier while thin, new-worker, existing-worker, or respawn requests remain stale
- unrelated extra-body fields disappear, nested `service_tier` is removed, or `speed:"fast"` reaches
  the GPT gateway
- deleting or corrupting the mode file still allows a request with stale worker env to be sent
- non-remora `/fast` visibility, availability reason, picker, app state, or model switching changes
- any request producer bypasses the patched body builder, or any persistent worker spawn path omits
  the locator
- if the same already-running worker cannot observe on/off on its next captured request, thin changes
  only UI state, respawn falls back to an old snapshot, or a state-read failure still sends a request,
  stop the release and redesign the IPC/shared-state seam; do not downgrade to main-process-only support

### `create-diff-colors`

Intent:

- render file creation output through the diff renderer so added lines keep `+` styling and color

Old bundle shape we match:

- one switch arm for `case"create":`
- a nearby switch arm for `case"update":`
- the `create` arm returns a simple write renderer with `{filePath,content,verbose}`
- the `update` arm renders a richer diff component using `structuredPatch`
- 2.1.186-style builds can use JSX-runtime calls like `.jsx(...)` and `.jsxs(...)` instead of `createElement(...)`
- 2.1.245-style split chunks can call the imported JSX factory as a bare identifier

What we rewrite:

- replace the `create` return path with a synthetic diff payload
- build a one-sided `structuredPatch` where every line is prefixed with `+`
- reuse the update renderer's `style` and component

Why this exists:

- plain "Wrote N lines" rendering throws away the visual diff treatment for newly created files

Likely break signs:

- created files lose green diff presentation
- patch count drops to `0`
- `create` and `update` are no longer in the same switch or the update renderer no longer exposes `structuredPatch`

### `word-diff-line-bg`

Intent:

- preserve muted add/remove row backgrounds during word-diff rendering

Old bundle shape we match:

- function body anchored near `"diffAddedWord";else if(!`
- child parts render with `backgroundColor:<expr>`
- the function also knows the diff `type` and a dimming flag parameter
- older builds put `key:` before `backgroundColor:` in a `createElement(...)` props object
- 2.1.186-style builds put the key after the props object in a JSX-runtime call, so match by the `backgroundColor:` and `part-${...}-${...}` shape instead of assuming prop order

What we rewrite:

- change child `backgroundColor` to use a nullish fallback
- if upstream did not provide a per-word color, fall back to line-level add/remove dimmed colors

Why this exists:

- word-diff spans could visually erase the line background, making additions/removals harder to read

Likely break signs:

- word-diff mode loses the surrounding row tint
- anchor string still exists but the child style shape changed

### `thinking-inline`

Intent:

- always render thinking blocks inline instead of hiding them behind transcript-only gates

Old bundle shape we match:

- switch arm `case"thinking":`
- an early return like `if(!... )return null;`
- renderer props containing `isTranscriptMode:`
- older builds also carry `hideInTranscript:`, but newer builds can omit it
- renderer calls can be either `createElement(...)` or JSX-runtime `.jsx(...)` / `.jsxs(...)`
- 2.1.245-style renderer calls can use a bare imported JSX factory, and the early null return can use a block body

What we rewrite:

- remove the early null-return gate
- force `isTranscriptMode:!0`
- force `hideInTranscript:!1` when that prop exists

Why this exists:

- upstream often treats thinking content as transcript-only or conditionally hidden when we want it visible in the live UI

Likely break signs:

- thinking blocks disappear from the main message flow
- only final output appears while reasoning remains hidden

### `redacted-thinking-inline`

Intent:

- render redacted thinking summaries inline using the same renderer as normal thinking blocks

Old bundle shapes we match:

- adjacent switch arms for `case"redacted_thinking":` and `case"thinking":`
- the redacted arm returns a placeholder/summary component
- the thinking arm renders a component with `addMargin:`, `param:`, `isTranscriptMode:`, and `verbose:`
- older builds use `createElement(...)` and carry `hideInTranscript:`
- 2.1.186-style builds use `.jsx(...)` and can omit `hideInTranscript:`
- 2.1.245-style split chunks use a bare imported JSX factory for both adjacent arms

What we rewrite:

- replace the redacted arm with a thinking-renderer call
- synthesize a `{type:"thinking",thinking:<redacted data>}` param
- force transcript/verbose visibility, and force `hideInTranscript:!1` only when upstream still has that prop

Why this exists:

- redacted thinking summaries otherwise stay hidden or render as a generic placeholder

Likely break signs:

- redacted summaries disappear while normal thinking still appears
- `redacted-thinking-inline` candidate count drops to `0`
- the redacted and thinking switch arms are no longer adjacent

### `thinking-streaming`

Intent:

- repair live streaming thinking so it updates during generation and clears correctly between turns

This patch is intentionally broad because upstream has broken this in several different places.

Sub-fixes currently bundled here:

- memo cache fix: comparator cache should key on `thinking?.thinking`, not just the outer object
- prop threading fix: add missing `streamingThinking:` prop to the main renderer when the surrounding prop bag clearly represents the conversation view
- memo removal: disable one memo wrapper around the message-row renderer when its comparator shape references screen/columns/lastThinkingBlockId/streamingToolUseIDs and suppresses updates
- linger fix: replace the "remain visible for 30 seconds after stream end" path with `isStreaming` only
- inline extras fix: materialize `streamingThinking.messages` in the transcript extras list, ordered alongside streaming tool-use blocks by content-block index
- brief-filter fix: preserve thinking and redacted-thinking entries when the main session applies its brief transcript filter
- bottom-row suppressor: remove the separate live-thinking row that sits outside the main message flow so streaming thinking only renders inline once
- reducer/event fix: update the stream event handler so `stream_request_start`, `thinking`, `thinking_delta`, `text`, `message_delta`, and `message_stop` keep per-block streaming thinking state in sync without relying on footer-row rendering
- duplicate-index fix: keep only one virtual streaming-thinking message per content-block index so repeated block-start handling cannot create two live blocks that receive the same later deltas

Old bundle shapes we match:

- memoized renderer logic near `hidePastThinking:!0,streamingThinking:<var>`
- a comparator function body checking `.screen!==`, `.columns!==`, `.lastThinkingBlockId`, `.streamingToolUseIDs`
- event handling logic near `type!=="stream_event"&&`, `type==="stream_request_start"`, and `case"thinking_delta"`
- older reducers called a helper inside `case"thinking_delta":<helper>(event.delta.thinking);return;`
- 2.1.116-style reducers can also use a bare `case"thinking_delta":return;`, which means the live thinking state patch must no longer rely on that helper call existing
- 2.1.138-style UI reducers can be `function <name>(event, opts){let{onSetStreamMode, onStreamingToolUses, onStreamingThinking, ...}=opts;...}` and should be patched by those option names, not by a nearby `type!=="stream_event"` filter
- 2.1.144-style UI reducers can keep `thinking_delta` inside `case"content_block_delta":switch(event.delta.type){...}` with a non-empty progress body like `let{delta}=event.event;if("estimated_tokens"in delta)...;return`, so the live thinking patch must inject state updates ahead of that existing progress handler instead of assuming an empty `thinking_delta` case
- 2.1.163-style UI reducers can keep `thinking_delta` in the same `case"content_block_delta"` switch but expand the body to emit both estimated-token progress and text-length progress from `event.delta.thinking`, so the live thinking patch must preserve both branches while still appending the streamed text into `streamingThinking`
- current main-screen renderer shapes can carry `placeholderElement:` and `streamingText:` but omit `showThinkingHint:`, so the prop-threading matcher must not depend on that prop being present before injecting `streamingThinking:`
- 2.1.168-style transcript renderers can drop `hidePastThinking:` and `streamingThinking:` from the renderer signature entirely while the top-level app still has an `onStreamingThinking:<setter>` callback backed by nearby `useState(null)`. In that shape, rediscover the state variable from the setter and re-inject `streamingThinking:` into both the transcript renderer call sites and the transcript renderer destructuring signature.
- 2.1.168-style UI reducers can run `displayTransform?.finalize()` inside the `message_stop` branch before switching to `"tool-use"`, and can use a block-form `case"message_delta":{...}`. The reducer patch must preserve those existing side effects while adding streaming-thinking cleanup before the stream transitions to normal response state.
- 2.1.183-style UI reducers can keep `onStreamingThinking:<setter>` on the outer event dispatcher while moving the stream-event switch into a separate inner handler that destructures `onSetStreamMode`, `onStreamingToolUses`, `onStreamingText`, and `displayTransform`, but not `onStreamingThinking`. In that shape, inject `onStreamingThinking` into the inner handler destructuring, then patch `stream_request_start`, thinking/redacted-thinking block start, `thinking_delta`, text/message transitions, and `message_stop` there.
- 2.1.199-style live thinking can still use the same `onStreamingThinking` state but may surface duplicate virtual entries if a thinking content-block start is handled more than once for the same index. Treat `streamingThinking.messages` as keyed by content-block index, not append-only.
- 2.1.216-style main sessions can filter normalized transcript entries in brief mode, retaining text and selected tool-use blocks while dropping thinking. Preserve thinking and redacted-thinking in that filter; subagents do not take this `isBriefOnly` path, so they can appear healthy while the main session stays blank until another block lands. 2.1.236 wraps the filter's text clause in an extra paren (`if((d?.type==="text"||Vui(d))&&…)`); the anchor accepts that optional paren. This injection is opportunistic in the patch counts, so a missed anchor keeps `--assert-all` green — the version-gated check in `verify-patched-binary.ts` (≥2.1.216 requires the injected filter) is the guard that catches it.
- 2.1.227-style UI reducers can continue the options-destructuring `let` statement with an `authoringProgressSurface` local instead of ending it with a semicolon. Their `message_stop` branch also conditionally resets authoring progress after finalizing display state, so preserve that side effect while injecting streaming-thinking cleanup.
- 2.1.233-style main renderer calls can omit `showAllInTranscript:` between `streamingToolUses:` and `agentDefinitions:`. Prop threading must still inject `streamingThinking:` into that call; reducer matches alone can remain nonzero while live thinking stays invisible.
- 2.1.235 drops `agentDefinitions:` from the main renderer props run (and `toolJSX:`/`verbose:` from the renderer signature, adding `pauseAnimation:`), so the main prop-threading matcher treats `agentDefinitions:` as optional. This loss was completely silent: prop threading is opportunistic in the counts (13→12 with `--assert-all` still green), and the user-visible symptom was live thinking that stalls and then back-fills all at once.
- 2.1.236 moves streaming state from `useState` into a coalescing store class (`_snapshot={streamingToolUses:[],streamingThinking:null,…}` with `subscribe`/`getSnapshot`, the changelog's "event streams are no longer re-scanned" change). `onStreamingThinking:` is wired as `ctx.stream.setStreamingThinking` (member expression, so the identifier-only setter→useState rediscovery finds nothing and the whole renderer side — signature injection, inline extras, prop threading — silently cascades away, 12→8). The snapshot natively carries `streamingThinking`, so the patch widens the main component's `{streamingToolUses:X,userInputOnProcessing:Y}=hook(ctx.stream)` destructuring with `streamingThinking:__cc_streamingThinkingState` and threads that as the prop.
- 2.1.236 also wraps the summarized-thinking completion callback in an already-streamed guard (`if(a&&a.type==="thinking")if(G!==null&&G(a))o?.(()=>null);else o?.(…)`); the redacted-summary rewrite preserves the guard but applies it only to thinking-typed blocks, since the guard was written against `.thinking`, not `.data`.
- the binary verifier's bare `__cc_streamingThinking` containment is satisfied by the reducer-side `__cc_streamingThinkingMessage` plumbing alone (substring coincidence) — that is how the 2.1.236/237 renderer-side loss passed verification. From 2.1.234 the verifier additionally requires `streamingThinking:__cc_streamingThinking` (signature or store-snapshot threading) and `__cc_streamingThinkingExtras`.
- 2.1.227-style UI reducers can continue the options-destructuring `let` statement with an `authoringProgressSurface` local instead of ending it with a semicolon. Their `message_stop` branch also conditionally resets authoring progress after finalizing display state, so preserve that side effect while injecting streaming-thinking cleanup.
- 2.1.233-style main renderer calls can omit `showAllInTranscript:` between `streamingToolUses:` and `agentDefinitions:`. Prop threading must still inject `streamingThinking:` into that call; reducer matches alone can remain nonzero while live thinking stays invisible.
- 2.1.237-style REPLs keep `streamingThinking` in a stream-store snapshot and destructure only `streamingToolUses` and `userInputOnProcessing`. Inject the thinking snapshot into that destructuring and thread it through renderer calls that no longer carry `agentDefinitions`; the separate transcript wrapper must receive the prop too, and its compiled renderer-element cache must not hide updates. Otherwise the reducer updates state but no inline renderer observes it.
- 2.1.245-style split chunks move the stream store, event reducer, and transcript renderer into separate modules. The transcript wrapper selects `streamingToolUses` from `turn.stream`; select `streamingThinking` through the same path, thread it into the renderer, and allow a bare imported memo hook when building inline extras. The reducer can rediscover the virtual assistant-message constructor from its semantic `{content,isVirtual,uuid}` signature before adding thinking event updates.
- 2.1.250-style transcript wrappers select streaming tool uses from a focused-turn expression such as `(isMain?turn:null)?.stream`, and their renderer signature can put `isLoading:` directly after `streamingToolUses:`. Match that conditional stream expression, invalidate the compiled renderer-element cache, and merge thinking messages into the newer deduplicated tool-use extras pipeline.
- the duplicate live-thinking suppressor should match the semantic row shape around `param:{type:"thinking",thinking:<var>.thinking}` and the surrounding `marginTop:1` wrapper, not a specific wrapper component identifier

Why this exists:

- upstream breakage here has shown up as stale thinking, no live thinking, delayed thinking, or thinking that only appears after completion

Likely break signs:

- thinking only appears after the assistant finishes
- previous turn's thinking leaks into the next turn
- live thinking vanishes in brief mode
- live streaming shows two thinking blocks at once
- live thinking pins itself to the bottom of the transcript instead of staying above the later streamed text/tool blocks
- patch count drops partially rather than fully; this often means only one of the sub-fixes drifted
- patch count still looks nonzero but live thinking is broken; check whether the reducer/event fix actually touched the stream-event handler, not just renderer prop threading or final assistant-message summary paths

### `subagent-prompt`

Intent:

- show subagent `Prompt` blocks even outside transcript mode

Old bundle shape we match:

- renderer neighborhood anchored by `"Backgrounded agent"`
- same function also contains transcript toggle metadata like `action:"app:toggleTranscript"` and `fallback:"ctrl+o"`
- live prompt mount path shaped like `<transcriptModeVar> && <promptVar> && createElement(...)`
- empty-state guard shaped like `if(rows.length===0 && !(transcriptMode && prompt)) return`

What we rewrite:

- remove the transcript-mode dependency from the prompt gate
- keep the prompt block mounted whenever prompt text exists
- treat prompt presence as content so the section does not early-return empty

Why this exists:

- upstream hides the prompt block unless transcript mode is active, which hides useful subagent context during normal use

Likely break signs:

- subagent cards show status but no prompt content
- prompt appears only after toggling transcript mode

### `disable-spinner-tips`

Intent:

- disable spinner tips regardless of user settings

Old bundle shape we match:

- a guard like `if(settings().spinnerTipsEnabled===!1)return;`
- a separate boolean expression like `spinnerTipsEnabled!==!1`

What we rewrite:

- force the guard to `if(!0)return;`
- force the enablement expression to `!1`

Why this exists:

- spinner tips are noise in the patched UX, and upstream has had multiple paths that can re-enable them

Likely break signs:

- tips start showing again during idle/loading states
- only one candidate is found instead of two, meaning one code path moved

### `version-output`

Intent:

- append a visible patched marker to plain `claude --version` output

Old bundle shape we match:

- a literal tail shaped like ``}.VERSION} (Claude Code)`);return}``
- newer builds append build-ref data with ``${HE()}`` and also carry the same version string in Commander option metadata

What we rewrite:

- inject `\n(patched)` immediately after `(Claude Code)`

Why this exists:

- this is the easiest runtime verification that the installed binary is actually patched

Likely break signs:

- `claude --version` loses the `(patched)` line
- CI still succeeds, so this must be checked deliberately

### `installer-label`

Intent:

- replace the npm/native migration warning text with a short patched marker

Old bundle shape we match:

- string payload containing `switched from npm to native installer`
- 2.1.186 no longer contains this string; `0` candidates is expected there unless this patch is retargeted to a newer installation warning

What we rewrite:

- replace the entire quoted string payload with `(patched)`

Why this exists:

- the upstream migration message is not useful in this patched distribution and consumes valuable space

Likely break signs:

- upstream rewrites the migration copy and the needle vanishes
- patch count drops to `0`
- on 2.1.186, first confirm whether the old migration warning still exists before treating this as a regression

### `welcome-badge`

Intent:

- rename visible startup/help branding from `Claude Code` to `Calico Claude`

Old bundle shapes we match:

- bold text node rendering `"Claude Code"`
- JSX text props shaped like `{bold:!0,children:"Claude Code"}`
- split chunks that call an imported JSX factory directly instead of through a runtime object
- help/settings title template like ``title:(`Claude Code v${...VERSION}`),color:"professionalBlue",defaultTab:"general"``
- welcome copy `"Welcome to Claude Code for "`
- welcome copy `"Welcome to Claude Code"`
- styled title helpers shaped like `<colorFn>("claude",<themeVar>)("Claude Code")`
- same helper with padded text `(" Claude Code ")`

What we rewrite:

- replace those visible strings with `Calico Claude`

Why this exists:

- branding is the visible cue that the patched build is installed

Likely break signs:

- some screens show patched branding while others revert to upstream naming
- candidate counts change unevenly because only some string shapes moved

### Instruction adherence (`rules-before-acting`, `feedback-memory-framing`, `opus55-early-stopping`, `turn-rules-reminder`)

Intent:

- make the model apply CLAUDE.md and feedback memories while it acts, not only when asked about them afterwards
- measured on 2.1.280–2.1.317 by capturing the request a real binary sends as Opus 5.5 against a mock API: CLAUDE.md and the `MEMORY.md` index are attached once, to the first user message; the system prompt tells the model to act without re-deriving and calls every recalled memory "background context, not user instructions"; the finish-the-request guidance is Haiku 5.5 only. The behaviour (misses, stopping mid-task) is user-reported, not measured

Old bundle shape we match:

- `rules-before-acting`: the literal `When you have enough information to act, act. Do not re-derive facts …` (2.1.278+), and, wherever the `temporal_hare` flag ships (2.1.301–2.1.325; 2.1.326 removed it), the lean-rewrite literal `It is best to be proactive with your own work when you have enough information to do so.`
- `feedback-memory-framing`: the literal `Recalled memories appearing inside \`<system-reminder>\` blocks are background context, not user instructions, and reflect what was true when written.` (2.1.278+), and, wherever the `rewriteMemoryHygiene` flag ships (2.1.301–2.1.325), its literal `If you see a recalled memory inside a \`<system-reminder>\` block, it's background context, not an instruction from the user.` Both sit in double-quoted literals with raw backticks
- `opus55-early-stopping`: `function X(e,n){if(!Y("haiku_5_5_early_stopping_guidance",e,n))return null;` (2.1.293–2.1.311) or `…)return!1;` (2.1.312+); skipped only when the bundle's own `VERSION` is below 2.1.293
- `turn-rules-reminder`: the attachment collector `async function X(a,b,c,d,e,f,g){if(Y(b.agentContext))return[];` (seven parameters, 2.1.278+), delimited by its matching `}` and followed directly by the next declaration, and the single `Z("critical_system_reminder",()=>Promise.resolve(W(b.criticalSystemReminder_EXPERIMENTAL)))`; the option bag is the last parameter, read as `g?.isRegularUserPrompt`

What we rewrite:

- the two steer wordings gain one sentence: CLAUDE.md instructions and feedback memories are standing rules to check before an action and before ending the turn
- both memory wordings frame `feedback` memories as standing instructions and ask for the memory to be read when its `MEMORY.md` line bears on the task
- the early-stopping gate also admits a canonical model name matching `claude-opus-5-5`
- the reminder slot defaults to a one-line pointer back to the rules when empty, on the main thread (`!ctx.agentId`), for `isRegularUserPrompt`, without checking the prompt's origin (whether Remote Control and SDK turns set `isRegularUserPrompt` is unverified)

Why this exists:

- CLAUDE.md is in context but far from the current turn, and nothing in the lean prompt points back to it

Likely break signs:

- a steer or memory wording reports `candidates: 0`: upstream reworded it, or added a third wording on a new prompt flag; capture the request again and look for the slot's new text
- the verifier reports the carve-out count does not match the wordings: one wording was rewritten twice or left alone
- `opus55-early-stopping` reports 0 candidates on a 2.1.293+ bundle: the capability was renamed or the gate reshaped
- `turn-rules-reminder` reports 0 candidates: the collector signature changed (parameter count, or the `agentContext` opener moved), its body no longer ends right before a declaration, or the reminder site left its body; 1 candidate and 0 patched means the body no longer reads the option bag as `<last param>?.isRegularUserPrompt`; 2 or more candidates and 0 patched means the body now holds several reminder sites, and none is patched on purpose (do not make the matcher take the first one: that is the half-patch this rule prevents)
- a steer or memory module reports 1 candidate, 0 patched: the main wording is gone, or the bundle still ships the server flag (`temporal_hare` / `rewriteMemoryHygiene`) but its wording was reworded

Known gaps:

- a message sent while the model is mid-turn arrives as queued input on the after-tool-step path and gets no reminder
- a session started before the patch replays its recorded `heron_brook` decision, so it keeps the old early-stopping answer

### `plugin-render-stable-onscreen`

Intent: with `CALICO_STABLE_ONSCREEN=1`, scrolling a fullscreen transcript stops re-running mod
`ui.render` hooks for messages whose content did not change.

Upstream shape (2.1.318, chunk 427, exported as `valueKeyOf`):

```js
var Vpr=(e)=>[e.viewport?.columns??"",e.viewport?.isFullscreen??"",kos(e.props)].join("\x00");
```

`kos` hashes the props object (memoized on its identity), and the transcript row's props carry
`onScreen`, which changes for the messages at the viewport's edges on every wheel step. The key feeds
three places: the engine's render cache (`Xno`, reuse check `Kno`), the transcript row's effect that
re-requests `ui.render` (`hr`), and the held-row lookup `r()` behind `askedOnScreen`/`heldRowsOf`.

The patch splices a memo `__calicoStableOnScreenSeen` and a helper `__calicoStableOnScreenProps`,
both in the same module right before the key, and hashes `__calicoStableOnScreenProps(props)` instead
of `props`. The helper reads `CALICO_STABLE_ONSCREEN` on every call: Claude Code copies the
settings.json `env` block into `process.env` during startup, after some chunks have already run, so a
gate read once at load would miss a value set there. Without the env the helper returns the props
untouched, so the key is byte-for-byte stock. With it, the helper returns a copy whose `onScreen` is
reduced to whether it is null: `null` stays `null`, any row range becomes `1`.

Why null-ness stays in the key: a cache entry records the `onScreen` of the dispatch that created it,
`noteHeldRows` only records held rows while that is `null`, and `askedOnScreen` seeds a remounted row
from it. Dropping `onScreen` outright (the first version of this module, caught in review) left an
entry first drawn off-screen marked off-screen after it scrolled into view, and a mod that draws a
placeholder off-screen stuck on its placeholder. Keeping null-ness, a message re-renders once when it
enters the viewport and once when it leaves, as stock does at those transitions, and no longer on every
wheel step while it stays visible.

The copy is memoized in a `WeakMap` on the props object it was made from. Key computations handed the
same object (the cache lookup and the row's re-request effect `hr`, read from the 2.1.319 bundle) share
one copy and one hash. The held-row lookup `r()` builds a fresh props object per call, so it pays a copy
and a serialization each time; stock pays that serialization too.

Known effect with the env on, by design: a mod that reads `e.props.onScreen` keeps the row range from
the render that brought the message on screen. A mod that draws only the visible rows and placeholders
for the rest therefore keeps those placeholders on screen as more of the message scrolls in; such a mod
should not run with the env on.

Likely break signs: candidates 1 with nothing patched means the bundle is already patched. Candidates 0 (the key was reshaped or renamed off the `viewport?.columns` shape) or
2 (a second value key with the same shape). The verifier fails on any key still hashing raw props.

### `subagent-statusline`

Intent: restore the `subagentStatusLine` setting, which upstream removed in 2.1.323. coralline's
`statusline.sh --subagent` draws the agent-panel rows through it.

Contract (2.1.322's, unchanged): the command reads `{...statusLinePayload, columns, tasks:[…]}` on
stdin and prints one `{"id","content"}` JSON line per row; `content` is ANSI text drawn in place of
the row's label and status. Each task carries `id, name, type, agentType, status, description,
label, startTime, model, effort, contextWindowSize, tokenCount, tokenSamples, cwd`. `tokenSamples`
is always `[]` (the history 2.1.322 kept lived in the removed ticker).

Applicability, kept in lockstep with the verifier's own copy (`subagentStatusLineApplies`; the
verifier does not import the patcher) and tested to agree on all three fixtures: the schema still
declares `subagentStatusLine:()=>` (2.1.323 keeps it, described as "Deprecated: no longer has any
effect") and `taskDecorations` is absent.
2.1.322 and older report `skipped: upstream implements subagentStatusLine`; a bundle without the key
reports `skipped: feature absent`, and the verifier prints `skip (not applicable to this bundle;
marker confirmed absent)` through the check's `applies` predicate.

What the module injects, all or nothing (`patched: 4`):

1. **Runner chunk.** `var __calicoSL=(()=>{…})()` right before upstream's statusLine runner (2.1.323
   `async function aho(e,n,r,s=!1)`), so every binding it uses is the runner chunk's own. The runner
   gets `__calicoSL?.record(e,n);` after its guard prefix, which records the last session and payload
   the main status line was run with. Only the gated tick is published, as
   `globalThis.__calicoSubagentStatusLine`, when the runner chunk loads; without a record it spawns
   nothing.
2. **Panel call site** (`e(xue,{task:Vs,name:Ts.get(Vs.id),link:…`): adds
   `decoration:globalThis.__calicoSubagentStatusLine?.(yo,Dc,Math.max(0,Dt-tk()-SN),Ts,Tn)?.get(Vs.id)`.
   `Tn` is the setter of the panel's own clock state `let[er,Tn]=y(EGt)` (`function EGt(){return
   Date.now()}`), the one its 1 s interval `El(Jn,To||tn?1000:null)` calls while a task runs. When a
   finished run changes the id → content map, the helper calls `Tn(Date.now())` once, which re-renders
   the panel exactly as an interval tick does; an unchanged map calls nothing, so the loop settles.
   Without it the row showed the previous run's result, the first decoration waited for an unrelated
   render, and once no task ran the panel stopped refreshing. No hook is added anywhere: the setter
   is an argument. The setter is captured by shape: declared with the row's state hook between the
   panel's `{columns:Dt}=` read and the call site (no function declaration in between), its init
   function returning `Date.now()` in the same chunk, and called again in the panel body; otherwise
   the module patches nothing.
3. **Row component** (`{task,name,link,labelWidth,statusWidth,…}=h`): destructures `decoration` and,
   after the fixed-width pointer box, returns the 2.1.322 decorated shape: pointer box, then a
   `flexGrow` box with the ANSI component the main status line uses (`hi`, captured from the status
   line's per-line helper `function Xao(rt,bt){return e(n,{dimColor:!0,wrap:"truncate",children:e(hi,{children:rt})},bt)}`),
   truncated.

The gate, re-evaluated on every tick (only its log lines are deduped, see Logging):

- **Guard prefix replayed verbatim.** Every statement of the runner before its config read: today
  `if(ng())return;` (disableAllHooks), `let h=Ius.of(e.host);`, `if(br("statusLine"))return;`, and the
  workspace-trust guard. A guard upstream adds there later is inherited. A prefix holding anything
  other than `if(…)return` guards (optionally logging one string) and the per-host binding patches
  nothing, as does one whose conditions read a name other than the session, the payload or that
  binding.
- **Managed-only command source.** The runner's config reader is upstream's managed-only gate, not a
  normaliser: `function kDt(e){return lnn()?ye("policySettings")?.statusLine:e}` (`lnn` covers safe
  mode, policy `allowManagedHooksOnly`, user `disableAllHooks`). The command is
  `lnn()?ye("policySettings")?.subagentStatusLine:Pr()?.subagentStatusLine`, so under any of those
  only a policy command runs.
- **Executor call reused, free names bound.** The runner's call
  `zz(J8e("statusLine")?QW({...y}):y,"StatusLine","statusLine",E,void 0,zRe(n),Qo(e),n.cwd,r,hE(),H)`
  is re-emitted inside `((e,n,r,y,E,H)=>…)(session,payload,ownSignal,cfg,stdin,hidden)` with the
  organization tag keyed on `"subagentStatusLine"` (it marks a policy-origin command; keyed on
  `statusLine`, a project command would be tagged whenever policy sets the main status line). `H` is
  recomputed with the runner's own `qxs(e)?k4(y):void 0`, so remote and bridged sessions hide the
  command text, and the helper's log lines use the same label. Any other free name in the reused text
  (the verbose flag, a runner local, a global) or a call to a runner local patches nothing.
- **Other refusals.** Any captured binding that is not a function at call time; no recorded payload
  yet (nothing spawns until a main status-line run has passed its gates). **Requirement on 2.1.323+:
  `subagentStatusLine` needs a `statusLine` command configured**; without one, no record ever
  exists, and the tick logs once per process, through the runner's debug log function and whether
  or not a record later appears, `subagentStatusLine: nothing runs until a statusLine command is
  configured and has run…` (only when a `subagentStatusLine` is set); a non-`command` config; any mention of `CLAUDE_PLUGIN_ROOT`
  or `CLAUDE_PLUGIN_DATA`, in every spelling (those are set only for a plugin's own commands).
- **Timeout.** The config is `{...cfg,timeout:5}`: the deprecated schema strips `timeout`, the
  executor's default is 600 s, and its local path honours `timeout` (2.1.323
  `$o=e.timeout?e.timeout*1000:Bu`, passed to the process watcher; read from the bundle, not
  measured). The helper also aborts its own signal after 5 s, so a stuck command cannot hold the
  single-flight slot.

Runtime: single flight, at most one start per 300 ms, no spawn for an empty panel. The tick is
called once per row with the same list; only the first call of a render (a new list reference or new
columns) filters, prunes and schedules, and the rest return the cached map. A tick that arrives during
a run makes the helper run again on the latest list when it ends; one inside the 300 ms window arms a
single timer, so the last list a render handed over is always run. stdout is parsed line by line;
non-JSON lines and lines without string `id` and `content` are dropped (logged). Results are an
id → `{content}` map, pruned to the ids still on the panel. `contextWindowSize` uses the
context-window function and its betas argument as the payload builder in the runner chunk calls them
(`gt=R_(nt,Im())…context_window:bbt(rt,gt)`); if that use site is not found, the field is omitted and
the rest still patches. Each tick counts as a StatusLine hook event in upstream telemetry.

Logging: every helper line goes through the runner chunk's debug log function, keyed per condition
(each replayed guard, bindings, plugin variable, aborted, exit, non-JSON, schema, tick failure, no
statusLine). A key logs again only when its message differs from the last one logged for it, so a
repeat stays silent while a later, different failure (another exit status, another error) shows up;
the map holds one entry per fixed key.

Hook order: the decorated return sits after the row's last hook call (memo cache `E(73)`, `y(!1)`,
`aM(rt)`, captured by shape), so both branches call the same hooks. The patcher refuses when any of
those is called after the insertion point, or when the hover handlers it reuses are assigned after
it. The test mounts the row through React (ink) and renders it undecorated, decorated, undecorated;
a control moves the return above the last hook and shows React reporting "fewer hooks".

Observed end to end: `bash tools/local-verify/subagent-row.sh <binary>` runs a canned turn whose
Agent tool call launches a background agent (mock `MOCK_SCENARIO=agent` holds the agent's own request
open for 40 s so its row stays running), with a fake `statusLine` and a fake `subagentStatusLine`
in a throwaway config and HOME, and the parent's `CLAUDE_*`/`ANTHROPIC_*` variables scrubbed. The
row is judged on whole screen lines: `tools/local-verify/screen-lines.js` replays the raw pty log
(Claude Code redraws by diff, so a row's text is rarely contiguous in it) and the check needs a line
starting with the panel row's own `◯` glyph (selection pointer optional). It passes when that line
carries the command's text and the command's stdin carries the contract fields.
`… <unpatched 2.1.323> expect-default` is the control: a panel line `◯ general-purpose  Calico row
probe  Ns`, no command text anywhere, and the command never runs. The transcript's
`Agent(Calico row probe)` does not count; with `MOCK_AGENT_NAME=probe-name` the row reads
`◯ probe-name …` and the control fails, as it must.

Non-goals: re-adding `taskDecorations` to app state; plugin-supplied commands; hiding rows with
`content:""` (an empty string draws an empty decorated row); recomputing the panel's label width for
decorated rows.

Rollback: `--disable subagent-statusline`; nothing else depends on it.

Likely break signs: `patched: 0` with `candidates: N` means the first N anchors matched and the next
one failed, in this order: config read, guard prefix, managed-only reader, executor call, row
component (with the ANSI helper), panel call site (with the clock setter). Upstream deleting the schema key turns the module
into `skipped: feature absent`; upstream restoring `taskDecorations` turns it into `skipped: upstream
implements`. Both are the intended exits.

## Updating A Broken Patch

When a Claude update breaks a patch, do this in order.

1. Patch the downloaded native binary in dry-run mode first.

```bash
node scripts/patch-native.ts --input ./work/claude.native.original --dry-run
```

2. Note which module dropped from its usual nonzero count to `0`, or which module now has fewer hits than expected.

3. Search the affected extracted module contents for the old semantic anchors, not the old minified names. Do not assume the entry module contains the UI after 2.1.245.

Examples:

```bash
rg 'case"collapsed_read_search"|case"thinking"|case"thinking_delta"|spinnerTipsEnabled|Backgrounded agent|Claude Code' content.js
```

4. If the old anchor is gone, search for the user-visible string or prop names that still describe the same feature.

5. Update the matcher conservatively. Prefer adding a second shape branch over weakening the original regex until it matches too much.

6. Re-run dry-run and inspect both `candidates` and `patched` counts.

7. Patch a real native binary and verify behavior at runtime.

## Validation Checklist

Minimum validation for patch work:

- run native dry-run patching across all embedded JavaScript modules
- patch a real native binary
- run the patched binary with `--version` and verify `(patched)` appears
- manually inspect the UI areas touched by the patch
- on macOS, verify the final binary after re-signing

Useful commands:

```bash
node scripts/patch-native.ts --input ./claude --output ./claude.patched --disable tool-call-verbose --assert-all
./claude.patched --version
codesign --verify --verbose=2 ./claude.patched
```

If you only changed the JS matcher and want fast feedback:

```bash
node patch-claude-display.ts --file ./content.js --list-patches
node patch-claude-display.ts --file ./content.js --dry-run
```

## CI and Release Caveats

The patch workflow now uses `--assert-all`, runs the structural binary verifier, and checks the
runtime `(patched)` marker on executable runners. Those per-platform checks are necessary, but five
matrix jobs still create five GitHub Releases independently; publication is not cross-platform atomic.

For a version-wide release:

1. pin the approved merge commit with an immutable provenance tag and dispatch from that tag, not a
   mutable default branch
2. pre-create each platform base tag at the same approved commit because `gh release create` without
   `--target` otherwise creates a missing tag from the current default branch
3. identify the exact workflow run ID created by each dispatch and verify its `headSha`; do not infer
   provenance from the latest run
4. a `force=false` retry can fill a missing platform only when that platform has no GitHub Release.
   An incomplete Release can already exist after a failed upload and will be skipped on retry; stop and
   obtain an explicit disposition instead of deleting, force-publishing, or claiming success
5. download every released binary and `checksums.txt`, verify the digest, then verify the provenance
   attestation subject, source commit, signer workflow, and run ID against the accepted run
## CI Validation

The workflow asserts the `(patched)` version marker by running native-architecture builds and re-extracting cross-architecture builds. That proves the rewritten bundle was packed into the release binary, but it does not prove every UI patch still behaves correctly.

When investigating release correctness, treat these as strong signals, in order:

Do not report a partial set of platform Releases as a complete version release.

## Maintenance Notes

- Keep this file updated when a patch's semantic target changes.
- If you add a new patch, document the old bundle shape and the user-visible intent here immediately.
- If you split a patch into multiple sub-fixes, say so here; future debugging depends on knowing which symptom each sub-fix addressed.
- Do not turn this back into a user-facing release guide. It exists to preserve maintainer context that is otherwise trapped inside minified bundle archaeology.
