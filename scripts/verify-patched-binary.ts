#!/usr/bin/env node

const path = require("node:path") as typeof import("node:path");
const fs = require("node:fs") as typeof import("node:fs");
const vm = require("node:vm") as typeof import("node:vm");

type NativeContentHandle = {
  content: string;
  write(patchedContent: string): Promise<void>;
};

type NativeContentModule = {
  readNativeContent(binaryPath: string): Promise<NativeContentHandle>;
};

const nativeContent = require("./native-content.ts") as NativeContentModule;

type VerifyOptions = {
  input: string;
  disable: string[];
};

// Each module's expected post-patch signature. `presence` markers must be found
// in the extracted bundle; `absence` markers assert the original (unpatched)
// construct is gone. These mirror the injection strings in patch-claude-display.ts;
// when upstream refactors the bundle, one or more of these will fail, which is the
// intended supply-chain gate.
type Check = {
  id: string;
  kind: "presence" | "absence" | "custom";
  // For presence/absence: a RegExp or a literal string to search for.
  marker?: RegExp | string;
  // For custom checks: a marker that must be absent when the module is disabled.
  disabledMarker?: RegExp | string;
  // For custom checks: return null on success, or a failure detail string.
  run?: (content: string) => string | null;
  // When present and false for a bundle, the module does not apply to it: the
  // check is reported as skipped and only the disabled marker's absence is
  // asserted, exactly as for --disable.
  applies?: (content: string) => boolean;
  describe: string;
};

// A minified name captured at one site is only comparable at another when both
// sites are in the same Bun module: 2.1.242+ splits the bundle into ES module
// chunks that import each other under per-chunk aliases, so the same helper is
// `po` in one chunk and `a` in the next. The joined text carries the module
// boundaries, so cross-site name equalities stay enforced wherever they are
// still meaningful and are skipped only where the names cannot match by
// construction. On a pre-2.1.242 monolith every gateway site is in the cli
// module, so every equality below applies exactly as it did before.
const { BUN_MODULE_BOUNDARY } = require("./native-bun.ts") as { BUN_MODULE_BOUNDARY: string };

// Truncate a segment at the first Bun module boundary it contains. Segments cut
// with `indexOf("async function ")` routinely run past the end of their chunk,
// so a marker required of one handler can be satisfied by an entirely different
// module. Mirrors boundedToModule in patch-claude-display.ts — the patcher
// bounding its segments while the verifier did not is how a handler missing a
// required invariant could still verify clean.
function boundedToModule(segment: string): string {
  const boundary = segment.indexOf(BUN_MODULE_BOUNDARY);
  return boundary === -1 ? segment : segment.slice(0, boundary);
}



// Ownership for the sticky-prompt check; kept in lockstep with
// patch-claude-display.ts. A backward window and nothing more: locating the
// enclosing function meant guessing where one starts and ends from minified
// text, and five review rounds found five JavaScript forms that broke it.
// Measured on 2.1.263 and 2.1.266: `setStickyPrompt` sits 250, 358 and 461
// characters before the three memos.
const STICKY_OWNER_WINDOW = 2000;

function ownedByStickyComponent(content: string, index: number): boolean {
  if (index < 0) {
    return false;
  }
  const moduleStart = content.lastIndexOf(BUN_MODULE_BOUNDARY, index);
  const floor = Math.max(moduleStart === -1 ? 0 : moduleStart, index - STICKY_OWNER_WINDOW);
  const setter = content.lastIndexOf("setStickyPrompt", index);
  if (setter < floor) {
    return false;
  }
  // Proximity alone reads through a closing brace: an unrelated function
  // placed after this component, carrying the same three memos, would see the
  // setter that belongs to the component before it and be patched instead —
  // reported as success, with the real header left frozen. A `function ` token
  // between the two means the match is in some later function. Measured on
  // 2.1.263 and 2.1.266: no such token separates the setter from any of the
  // three memos. A nested helper declared before the setter is unaffected; one
  // declared between them would be rejected, which blocks the build loudly
  // rather than patching the wrong component.
  return !content.slice(setter, index).includes("function ");
}

// Minified identifiers are not regex-safe: Bun emits names like `$e`, and `$`
// is an anchor. Kept in lockstep with patch-claude-display.ts, where 2.1.269
// renamed a statusline local from `Le` to `$e` and silently took that module
// from 2 patched to 0.
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Guarded spreads 2.1.333 put between the session-id helper spread and the
// custom-header spread. Kept in lockstep with HOISTED_GUARDED_SPREADS in
// patch-claude-display.ts.
const HOISTED_GUARDED_SPREADS = "(?:\\.\\.\\.[A-Za-z_$][\\w$]*&&\\{[^{}]*\\},)*";

function inSameModule(content: string, first: number, second: number): boolean {
  if (first < 0 || second < 0) {
    return false;
  }
  const [low, high] = first <= second ? [first, second] : [second, first];
  return !content.slice(low, high).includes(BUN_MODULE_BOUNDARY);
}

// The session-id entry in the Anthropic client's header object is the anchor
// the active-turn and compact-request-source injections sit behind. 2.1.248
// hoisted the header's name into a module-level constant, turning the literal
// key `"X-Claude-Code-Session-Id":` into a computed `[DDe]:`; that constant is
// a per-chunk minified name that means something else in other chunks, so match
// the key's shape, not its name. Kept in lockstep with SESSION_ID_HEADER_KEY in
// patch-claude-display.ts.
const SESSION_ID_HEADER_KEY =
  '(?:"X-Claude-Code-Session-Id"|\\[[A-Za-z_$][\\w$]*\\])';

// Kept in lockstep with CLIENT_FACTORY_SOURCE in patch-claude-display.ts. Both
// checks below used to pin the factory's destructured fields in order, which
// broke on 2.1.277's inserted `querySource:h=g` for the same reason the patcher
// did — and this copy is the reason "both halves fixed" would have been wrong
// here: the contract is shared by the patcher's four client-factory modules
// (each calls clientFactoryPattern()) and the verifier checks that call
// clientFactorySegments().
// 2.1.307 moved the destructure into the body (`async function ON(e){let{
// apiKey:r,…}=e,`): group 1 is the old list, group 2 the parameter and group 3
// the new list.
// 2.1.321 may end it with `;` instead (`}=e;await …`); group 4 is that
// terminator, which decides whether the compact wrap is a declarator or a
// statement.
const CLIENT_FACTORY_SOURCE =
  "async function [A-Za-z_$][\\w$]*\\((?:\\{apiKey:[A-Za-z_$][\\w$]*,([^{}]*)\\}\\)\\{|([A-Za-z_$][\\w$]*)\\)\\{let\\{apiKey:[A-Za-z_$][\\w$]*,([^{}]*)\\}=\\2([,;]))";

// Kept in lockstep with maskStringLiterals/clientFactoryLocal in
// patch-claude-display.ts. Sharing the lookup is what makes the masking matter
// here: an unmasked quoted default would resolve the same fake local in both,
// so the verifier would certify the undeclared gate instead of rejecting it.
function maskStringLiterals(fields: string): string {
  return fields.replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g, (literal) =>
    " ".repeat(literal.length)
  );
}

function clientFactoryLocal(fields: string, name: string): string | null {
  const match = maskStringLiterals(fields).match(
    new RegExp(`(?:^|,)${name}:([A-Za-z_$][\\w$]*)`)
  );
  return match ? match[1] : null;
}

// Kept in lockstep with hoistedSessionHeader in patch-claude-display.ts.
// Exactly one zero-arg session-id helper, and exactly one `...NAME(),` spread.
// A computed key counts only when its single var/let/const initializer is the
// session-id string. Other overloads and non-spread calls do not qualify.
function hoistedSessionHeader(content: string): { name: string } | null {
  const identifier = "[A-Za-z_$][\\w$]*";
  const helpers = [
    ...content.matchAll(
      new RegExp(
        `function (${identifier})\\(\\)\\{return\\{"x-app":${identifier}\\(\\)\\?"cli-bg":"cli","User-Agent":${identifier}\\(\\),(?:\\[(${identifier})\\]|"X-Claude-Code-Session-Id"):${identifier}\\(\\)\\}\\}`,
        "g"
      )
    ),
  ].filter((match) => {
    const key = match[2];
    if (!key) {
      return true;
    }
    const bindings = [
      ...content.matchAll(
        new RegExp(
          `(?:var|let|const) ${escapeRegExp(key)}="X-Claude-Code-Session-Id"`,
          "g"
        )
      ),
    ];
    return bindings.length === 1;
  });
  if (helpers.length !== 1) {
    return null;
  }
  const name = helpers[0][1];
  // Only spreads in the helper's own Bun module are calls to it. On
  // linux-arm64 2.1.288 an unrelated chunk-local `xw` (a schema) is spread
  // twice in another module, which a whole-bundle count took for this helper.
  const declaredAt = helpers[0].index;
  const spreads = [
    ...content.matchAll(new RegExp(`\\.\\.\\.${escapeRegExp(name)}\\(\\),`, "g")),
  ].filter((match) => inSameModule(content, declaredAt, match.index));
  if (spreads.length !== 1) {
    return null;
  }
  return { name };
}

// Each factory in the bundle, as {index, opening, fields, body}, so a check can
// resolve the locals it needs by name and then assert on the body.
//
// `index` is the factory's own offset and is what callers must use to locate
// it again: `opening` is minified text that another chunk may repeat verbatim,
// so searching for it would silently resolve the wrong factory.
//
// The body is cut at the next `async function ` and then bounded to its Bun
// module, for the reason boundedToModule exists: a segment cut that way
// routinely runs past the end of its chunk, and an unbounded one would let a
// factory near a chunk's end be proved "owned" by injection text belonging to
// the next module entirely.
function clientFactorySegments(
  content: string
): { index: number; opening: string; fields: string; param: string | null; terminator: string | null; segment: string }[] {
  const pattern = new RegExp(CLIENT_FACTORY_SOURCE, "g");
  const segments: {
    index: number;
    opening: string;
    fields: string;
    param: string | null;
    terminator: string | null;
    segment: string;
  }[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const start = match.index;
    const next = content.indexOf("async function ", start + match[0].length);
    segments.push({
      index: start,
      opening: match[0],
      fields: match[1] ?? match[3],
      param: match[2] ?? null,
      terminator: match[4] ?? null,
      segment: boundedToModule(
        content.slice(start, next === -1 ? content.length : next)
      ),
    });
  }
  return segments;
}

// Kept in lockstep with the identically named helpers in
// patch-claude-display.ts: the guard that owns a statement is the `if(` whose
// condition closes immediately before it, not whichever `if(` is nearest.
function closingParenIndex(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text[i];
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function closingBraceIndex(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text[i];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

// Mirrors blocksOpenedBetweenClose in patch-claude-display.ts (a test runs both
// on the same inputs; the reasoning is documented there): true when every `{`
// opened in text[start, end) closes before end. Any `` ` `` or `/` refuses,
// because templates, regexes and comments are where a scanner miscounts and a
// miscount fails open; only plain quoted strings are skipped.
function blocksOpenedBetweenClose(
  text: string,
  start: number,
  end: number,
  allowOuterClose = true
): boolean {
  let open = 0;
  for (let i = start; i < end; i += 1) {
    const char = text[i];
    if (char === "`" || char === "/") {
      return false;
    }
    if (char === '"' || char === "'") {
      for (i += 1; i < end && text[i] !== char; i += 1) {
        if (text[i] === "\\") i += 1;
      }
      if (i >= end) return false;
    } else if (char === "{") {
      open += 1;
    } else if (char === "}") {
      if (open > 0) open -= 1;
      else if (!allowOuterClose) return false;
    }
  }
  return open === 0;
}

function owningGuardIndex(text: string, statementIndex: number): number {
  let search = text.lastIndexOf("if(", statementIndex);
  while (search !== -1) {
    const close = closingParenIndex(text, search + 2);
    if (close !== -1) {
      if (close + 1 === statementIndex) {
        return search;
      }
      if (text[close + 1] === "{") {
        const blockEnd = closingBraceIndex(text, close + 1);
        if (blockEnd > statementIndex) {
          return search;
        }
      }
    }
    search = search === 0 ? -1 : text.lastIndexOf("if(", search - 1);
  }
  return -1;
}

// Cross-chunk references through globalThis are only safe when the chunk doing
// the reading statically imports (transitively) the chunk doing the writing:
// only then is the publisher guaranteed to have been evaluated first. Of 1,384
// modules in 2.1.245, exactly 8 are statically reachable from the cli entry —
// everything else arrives through dynamic import — so "it will have been
// evaluated by then" is never a safe assumption. A build that published the
// gateway helpers from an unreachable chunk threw
// "globalThis.__calicoGatewayFastApply is not a function" on every request and
// produced no output at all, while every other check here passed.
function unreachableGlobalPublications(content: string, moduleNames: string[]): string[] {
  const modules = content.split(BUN_MODULE_BOUNDARY);
  if (modules.length < 2 || modules.length !== moduleNames.length) {
    return [];
  }

  const indexByName = new Map(moduleNames.map((name, index) => [name, index]));
  const staticImportPattern = /import\s*(?:[^"';]*?from\s*)?"([^"]+\.js)"/g;
  const dynamicImportPattern = /import\("([^"]+\.js)"\)/g;

  const staticEdges = modules.map((module) => {
    const dynamic = new Set(
      Array.from(module.matchAll(dynamicImportPattern), (match) => match[1])
    );
    return Array.from(
      new Set(Array.from(module.matchAll(staticImportPattern), (match) => match[1]))
    )
      .filter((target) => !dynamic.has(target))
      .map((target) => indexByName.get(target))
      .filter((index): index is number => index !== undefined);
  });

  const closures = new Map<number, Set<number>>();
  const closureOf = (start: number): Set<number> => {
    const cached = closures.get(start);
    if (cached) {
      return cached;
    }
    const seen = new Set([start]);
    const stack = [start];
    while (stack.length > 0) {
      for (const next of staticEdges[stack.pop() as number]) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    closures.set(start, seen);
    return seen;
  };

  const publisherPattern = /globalThis\.((?:__calico|__cc_)[\w$]*)\s*=/g;
  const publishers = new Map<string, number>();
  modules.forEach((module, index) => {
    for (const match of module.matchAll(publisherPattern)) {
      publishers.set(match[1], index);
    }
  });

  const problems: string[] = [];
  for (const [name, publisher] of publishers) {
    modules.forEach((module, index) => {
      const uses = countOccurrences(module, `globalThis.${name}`);
      const declares = countOccurrences(module, `globalThis.${name}=`);
      if (uses - declares <= 0 || closureOf(index).has(publisher)) {
        return;
      }
      problems.push(
        `${name} is read in ${moduleNames[index]} but published in ${moduleNames[publisher]}, ` +
          "which that module does not statically import, so it may not be evaluated first"
      );
    });
  }
  return problems;
}

function countOccurrences(content: string, needle: string): number {
  let count = 0;
  let index = content.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = content.indexOf(needle, index + needle.length);
  }
  return count;
}

function markerPresent(content: string, marker: RegExp | string): boolean {
  if (typeof marker === "string") {
    return content.includes(marker);
  }
  return marker.test(content);
}

function disabledMarkerForCheck(check: Check): RegExp | string | undefined {
  return check.disabledMarker ?? (check.kind === "presence" ? check.marker : undefined);
}

// subagent-statusline applies when upstream still declares the setting (2.1.323
// marks it deprecated) but removed its own implementation. Kept in lockstep
// with subagentStatusLineApplicability in patch-claude-display.ts (this script
// does not import the patcher); a test runs both on the same fixtures.
function subagentStatusLineApplies(content: string): boolean {
  return content.includes("subagentStatusLine:()=>") && !content.includes("taskDecorations");
}

// background-agent-usage stops applying once upstream's tracker keeps only the
// latest finalized response (2.1.328+). Kept in lockstep with
// backgroundAgentUsageApplicability in patch-claude-display.ts; a test runs both.
function backgroundAgentUsageApplies(content: string): boolean {
  return (
    /\{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0[,}]/.test(content) ||
    !/\{toolUseCount:0,latestInputTokens:0,latestOutputTokens:0[,}]/.test(content)
  );
}

// The batch wrapper's message content is the builder's `content` local, or
// (2.1.331+) a local re-destructured from a call that takes it first:
//
//   2.1.330  let{content:pp,…}=…;…,kS={message:{...Wg,content:pp},…
//   2.1.331  let{content:rp,…}=…;…,{content:q_,wireToolInputs:ov}=Gdr(rp,g,…),…,
//            Yy={message:{...Og,content:q_},…
//
// The regex accepts any local there; this check keeps it tied to the builder
// output. Kept in lockstep with the copy in patch-claude-display.ts.
function batchWrapperContentIsBuilderOutput(
  text: string,
  builderContent: string,
  messageSource: string
): boolean {
  const I = "[A-Za-z_$][\\w$]*";
  const message = new RegExp(
    `\\{message:\\{\\.\\.\\.${escapeRegExp(messageSource)},content:(${I})\\}`
  ).exec(text);
  if (!message) return false;
  const local = message[1];
  if (local === builderContent) return true;
  // `content:X` anywhere in the pattern, the builder content as the call's
  // first argument. Between there and the message X may not appear at all:
  // every way to rebind it (`X=`, `X+=`, `[X]=`, `{...X}=`, a nested pattern)
  // has to name it, so refusing any mention covers them without listing
  // forms. A harmless read of X there also refuses, which is a loud zero, not
  // a wrong patch (2.1.331 has none: `…=Gdr(rp,…),Bg=…,GM=…,nb=…,Yy={message:`).
  const before = text.slice(0, message.index);
  const destructure = new RegExp(
    `\\{(?:[^{}]*,)?content:${escapeRegExp(local)}(?:,[^{}]*)?\\}=${I}\\(${escapeRegExp(builderContent)}[,)]`,
    "g"
  );
  const found = [...before.matchAll(destructure)].at(-1);
  if (!found) return false;
  const after = before.slice((found.index ?? 0) + found[0].length);
  // Any mention counts except a member read (`o.X`); a spread (`...X`) counts.
  return !new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)${escapeRegExp(local)}(?![\\w$])`).test(after);
}

const CHECKS: Check[] = [
  {
    id: "gateway-fast-mode",
    kind: "custom",
    describe: "remora gateway priority mode with shared request-time worker state",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const nodeDeclaration =
        'var __calicoGatewayFastNode={fs:process.getBuiltinModule("fs"),path:process.getBuiltinModule("path"),os:process.getBuiltinModule("os"),crypto:process.getBuiltinModule("crypto")};';
      const stateDeclaration =
        "var __calicoGatewayFastState={path:null,dir:null,owner:!1};";
      const applyHelper =
        'function __calicoGatewayFastApply(e){if(process.env.REMORA_ACTIVE!=="1")return e;let t=__calicoGatewayFastRead(),r={...e};if(t==="on")r.service_tier="priority";else if(t==="off")delete r.service_tier;return r};';

      // One self-contained copy per consuming chunk. The interactive handler,
      // the thin handler and the request extra-body builder are in three Bun
      // chunks that do not import one another, so a single shared definition is
      // not reliably evaluated before it is used: a 2.1.245 build that shared
      // them through globalThis threw "globalThis.__calicoGatewayFastApply is
      // not a function" on every request. The copies reconcile at runtime
      // through CALICO_GATEWAY_FAST_STATE_FILE.
      const blockCount = 3;
      const blockStarts: number[] = [];
      for (let at = content.indexOf(nodeDeclaration); at !== -1; ) {
        blockStarts.push(at);
        at = content.indexOf(nodeDeclaration, at + nodeDeclaration.length);
      }
      if (
        blockStarts.length !== blockCount ||
        countOccurrences(content, stateDeclaration) !== blockCount ||
        countOccurrences(content, applyHelper) !== blockCount
      ) {
        return `expected ${blockCount} gateway helper blocks, one per consuming chunk`;
      }

      const blocks = blockStarts.map((at) => {
        const applyAt = content.indexOf(applyHelper, at);
        return applyAt === -1 ? "" : content.slice(at, applyAt + applyHelper.length);
      });
      if (blocks.some((block) => block === "")) {
        return "a gateway helper block is missing its request helper";
      }
      if (blocks.some((block) => block !== blocks[0])) {
        return "gateway helper blocks are not identical copies";
      }
      // Each block must sit immediately before the function that uses it, so a
      // detached or commented-out copy fails here.
      for (const [index, at] of blockStarts.entries()) {
        const after = content.slice(at + blocks[index].length).replace(/^\n/, "");
        if (!after.startsWith("function ") && !after.startsWith("async function ")) {
          return "a gateway helper block is commented, detached, or followed by alternate code";
        }
      }
      const helperBlock = blocks[0];

      // Per-block reference counts, plus the one external call site each of the
      // three entry points has. Deriving the totals this way keeps the original
      // no-stray-reference strength while staying copy-count agnostic.
      const expectedReferences: Array<[string, number, number]> = [
        ["__calicoGatewayFastNode", 4, 0],
        ["__calicoGatewayFastState", 10, 0],
        ["__calicoGatewayFastEnsure", 4, 0],
        ["__calicoGatewayFastRead", 3, 0],
        ["__calicoGatewayFastParse", 2, 0],
        ["__calicoGatewayFastTier", 3, 0],
        ["__calicoGatewayFastRestore", 2, 0],
        ["__calicoGatewayFastPublish", 2, 0],
        ["__calicoGatewayFastCommandValue", 3, 0],
        ["__calicoGatewayFastInteractive", 1, 1],
        ["__calicoGatewayFastThin", 1, 1],
        ["__calicoGatewayFastApply", 1, 1],
      ];
      for (const [name, perBlock, external] of expectedReferences) {
        if (countOccurrences(helperBlock, name) !== perBlock) {
          return `expected ${perBlock} reference(s) to ${name} inside the helper block, found ${countOccurrences(helperBlock, name)}`;
        }
        const expected = perBlock * blockCount + external;
        const actual = countOccurrences(content, name);
        if (actual !== expected) {
          return `expected ${expected} total references to ${name}, found ${actual}`;
        }
      }

      for (const name of expectedReferences.map(([n]) => n)) {
        if (countOccurrences(content, `function ${name}`) !== blockCount) {
          continue;
        }
      }
      for (const name of [
        "__calicoGatewayFastEnsure",
        "__calicoGatewayFastRead",
        "__calicoGatewayFastParse",
        "__calicoGatewayFastTier",
        "__calicoGatewayFastRestore",
        "__calicoGatewayFastPublish",
        "__calicoGatewayFastCommandValue",
        "__calicoGatewayFastInteractive",
        "__calicoGatewayFastThin",
        "__calicoGatewayFastApply",
      ]) {
        if (countOccurrences(content, `function ${name}`) !== blockCount) {
          return `expected ${blockCount} ${name} declarations, one per consuming chunk`;
        }
        const alternateBinding = new RegExp(
          `(?:var|let|const)\\s+${name}\\b|(?:^|[;,])${name}=`,
          "m"
        );
        if (alternateBinding.test(content)) {
          return `${name} has an unexpected alternate binding`;
        }
      }

      const requiredHelperMarkers = [
        'writeFileSync(n,"inherit",{encoding:"utf8",mode:0o600,flag:"wx"})',
        'writeFileSync(l,e,{encoding:"utf8",mode:0o600,flag:"wx"})',
        "process.env.CLAUDE_CODE_EXTRA_BODY=t;i.fs.renameSync(l,o.path)",
        "__calicoGatewayFastRestore(r,n)",
        "JSON.parse(t.slice(e,r))",
        "duplicate JSON key",
        "Number.isFinite",
        'Object.prototype.hasOwnProperty.call(e,"service_tier")',
        'i.service_tier="priority"',
        "delete i.service_tier",
        "__calicoGatewayFastPublish(s,a,n,o)",
      ];
      const missingHelperMarkers = requiredHelperMarkers.filter(
        (marker) => !helperBlock.includes(marker)
      );
      if (missingHelperMarkers.length > 0) {
        return `gateway helper semantics missing marker(s): ${missingHelperMarkers.join(", ")}`;
      }
      if (
        countOccurrences(helperBlock, "CALICO_GATEWAY_FAST_STATE_FILE") !== 3 ||
        countOccurrences(helperBlock, "writeFileSync(") !== 2 ||
        countOccurrences(helperBlock, "readFileSync(") !== 1 ||
        countOccurrences(helperBlock, "renameSync(") !== 1
      ) {
        return "gateway mode-file ownership or atomic publish structure is invalid";
      }
      if (
        helperBlock.includes('speed:"fast"') ||
        helperBlock.includes("writeFileSync(l,t") ||
        helperBlock.includes("writeFileSync(n,process.env.CLAUDE_CODE_EXTRA_BODY")
      ) {
        return "gateway helper injects Anthropic speed or persists the full extra body";
      }

      // 2.1.337's optional mod guard opens both handlers; the remora branch
      // follows it and still precedes the native availability gate.
      const modGuard = `(?:if\\(${identifier}\\.modShaped&&${identifier}\\(\\)\\)return[^;]*;)?`;
      const interactivePattern = new RegExp(
        `async function (${identifier})\\((${identifier}),(${identifier}),(${identifier})\\)\\{${modGuard}if\\(process\\.env\\.REMORA_ACTIVE==="1"\\)return __calicoGatewayFastInteractive\\(\\2,\\4\\);if\\(!(${identifier})\\(\\)\\)return \\2\\((${identifier})\\(\\)\\?\\?"Fast mode is not available"\\),null;`,
        "g"
      );
      // Each consumer must be immediately preceded by its own helper block, so
      // a copy that drifted away from the code that needs it fails here.
      const precededByHelperBlock = (index: number): boolean =>
        content
          .slice(0, index)
          .replace(/\n$/, "")
          .endsWith(helperBlock);

      const interactiveMatches = [...content.matchAll(interactivePattern)];
      if (
        interactiveMatches.length !== 1 ||
        !precededByHelperBlock(interactiveMatches[0].index ?? -1)
      ) {
        return "interactive remora branch is missing, duplicated, or not before the native gate";
      }
      const interactive = interactiveMatches[0];
      const interactiveEnd = content.indexOf(
        "async function ",
        (interactive.index ?? -1) + interactive[0].length
      );
      const interactiveSegment = boundedToModule(
        content.slice(
          interactive.index ?? -1,
          interactiveEnd === -1 ? content.length : interactiveEnd
        )
      );
      // 2.1.251 restructured this handler: the `"shortcut"` apply call is gone,
      // on/off renders a component directly, and `.getAppState`/`.setAppState`
      // moved out. Those were evidence that the segment is the fast-mode
      // interactive handler, not properties of the injection — and the
      // signature matched above already pins the function far harder. Kept in
      // lockstep with the gate in patch-claude-display.ts.
      //
      // Still captured, because when both handlers live in one module and both
      // still call an apply action, requiring them to call the SAME one is a
      // real ownership proof. It is now conditional on both being present
      // rather than required.
      const interactiveAction = interactiveSegment.match(
        /await ([A-Za-z_$][\w$]*)\([^;]*?"shortcut"/
      )?.[1];
      if (
        !interactiveSegment.includes("tengu_fast_mode_picker_shown") ||
        // 2.1.242+ destructures the JSX factory, so match a component call
        // shape rather than a `.jsx(` literal.
        !/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\([A-Za-z_$][\w$]*,\{[^}]*\}\)/.test(
          interactiveSegment
        )
      ) {
        return "interactive native Fast picker or component render is missing";
      }

      const thinPattern = new RegExp(
        `async function (${identifier})\\((${identifier}),(${identifier})\\)\\{${modGuard}if\\(process\\.env\\.REMORA_ACTIVE==="1"\\)return __calicoGatewayFastThin\\(\\2\\);if\\(!(${identifier})\\(\\)\\)return\\{type:"text",value:(${identifier})\\(\\)\\?\\?"Fast mode is not available"\\};`,
        "g"
      );
      const thinMatches = [...content.matchAll(thinPattern)];
      if (thinMatches.length !== 1 || !precededByHelperBlock(thinMatches[0].index ?? -1)) {
        return "thin-client remora branch is missing, duplicated, or not before the native gate";
      }
      const thin = thinMatches[0];
      const thinEnd = content.indexOf(
        "async function ",
        (thin.index ?? -1) + thin[0].length
      );
      const thinSegment = boundedToModule(
        content.slice(thin.index ?? -1, thinEnd === -1 ? content.length : thinEnd)
      );
      const thinAction = thinSegment.match(
        /await ([A-Za-z_$][\w$]*)\([^;]*?"bridge"/
      )?.[1];
      const handlersShareModule = inSameModule(
        content,
        interactive.index ?? -1,
        thin.index ?? -1
      );
      if (
        !thinAction ||
        (handlersShareModule &&
          (interactive[5] !== thin[4] ||
            interactive[6] !== thin[5] ||
            (interactiveAction !== undefined && thinAction !== interactiveAction))) ||
        !/\.options\.fastMode(?![A-Za-z0-9_$])/.test(thinSegment) ||
        !thinSegment.includes("Unknown argument") ||
        !thinSegment.includes(".getAppState") ||
        !thinSegment.includes(".setAppState")
      ) {
        return "thin-client native toggle path no longer shares the native Fast fallback";
      }

      const localJsxPattern =
        /([A-Za-z_$][\w$]*)=\{type:"local-jsx",name:"fast",get description\(\)\{return process\.env\.REMORA_ACTIVE==="1"\?"Toggle gateway priority tier":`Toggle fast mode \(\$\{([^`{}]+)\}\)`\},get isHidden\(\)\{return process\.env\.REMORA_ACTIVE==="1"\?!1:!([A-Za-z_$][\w$]*)\(\)\},argumentHint:"\[on\|off\]",(?:get immediate\(\)\{return [A-Za-z_$][\w$]*\(\)\}|immediate:!0),requires:\{ink:!0\},thinClientDispatch:"control-request"\}/g;
      const localPattern =
        /([A-Za-z_$][\w$]*)=\{type:"local",name:"fast",supportsNonInteractive:!0,get description\(\)\{return process\.env\.REMORA_ACTIVE==="1"\?"Toggle gateway priority tier":`Toggle fast mode \(\$\{([^`{}]+)\}\)`\},argumentHint:"\[on\|off\]",isEnabled:\(\)=>process\.env\.REMORA_ACTIVE==="1"\|\|([A-Za-z_$][\w$]*)\(\),get isHidden\(\)\{return process\.env\.REMORA_ACTIVE==="1"\?!1:!([A-Za-z_$][\w$]*)\(\)\}/g;
      const localJsxMatches = [...content.matchAll(localJsxPattern)];
      const localMatches = [...content.matchAll(localPattern)];
      if (localJsxMatches.length !== 1 || localMatches.length !== 1) {
        return "gateway-aware Fast command registrations are missing or duplicated";
      }
      const registrationSharesInteractiveModule = inSameModule(
        content,
        localJsxMatches[0].index ?? -1,
        interactive.index ?? -1
      );
      if (
        localJsxMatches[0][2] !== localMatches[0][2] ||
        (registrationSharesInteractiveModule && localJsxMatches[0][3] !== interactive[5]) ||
        localMatches[0][3] !== localMatches[0][4]
      ) {
        return "Fast registrations changed native description or visibility gate ownership";
      }

      const builderPattern = new RegExp(
        `function (${identifier})\\((${identifier})\\)\\{(?:if\\(${identifier}\\(\\)!==void 0\\)return\\{\\};)?let (${identifier})=process\\.env\\.CLAUDE_CODE_EXTRA_BODY,(${identifier})=\\{\\};`,
        "g"
      );
      const builderMatches = [...content.matchAll(builderPattern)];
      if (builderMatches.length !== 1) {
        return `expected one request extra-body builder, found ${builderMatches.length}`;
      }
      const builder = builderMatches[0];
      const builderStart = builder.index ?? -1;
      if (!precededByHelperBlock(builderStart)) {
        return "request extra-body builder is not preceded by its gateway helper block";
      }
      const builderEndCandidate = content.indexOf("function ", builderStart + builder[0].length);
      const builderEnd = builderEndCandidate === -1 ? content.length : builderEndCandidate;
      const builderSegment = content.slice(builderStart, builderEnd);
      const applyNeedle = `${builder[4]}=__calicoGatewayFastApply(${builder[4]});`;
      const betaNeedle = `if(${builder[2]}&&${builder[2]}.length>0){`;
      const parseErrorIndex = builderSegment.indexOf(
        "Error parsing CLAUDE_CODE_EXTRA_BODY:"
      );
      const parseCompletionNeedle = ',{level:"error"})}';
      const parseCompletionIndex = builderSegment.indexOf(
        parseCompletionNeedle,
        parseErrorIndex
      );
      const applyIndex = builderSegment.indexOf(applyNeedle);
      const betaIndex = builderSegment.indexOf(betaNeedle);
      if (
        countOccurrences(builderSegment, applyNeedle) !== 1 ||
        countOccurrences(builderSegment, betaNeedle) !== 1 ||
        parseErrorIndex === -1 ||
        parseCompletionIndex === -1 ||
        applyIndex <= parseCompletionIndex ||
        applyIndex > betaIndex ||
        builderSegment.includes('speed:"fast"') ||
        builderSegment.includes('.speed="fast"') ||
        !builderSegment.includes("CLAUDE_CODE_EXTRA_BODY env var must be a JSON object") ||
        !builderSegment.includes(`return ${builder[4]}}`)
      ) {
        return "request-time mode application is not between native parsing and beta merge";
      }

      // Locator only. What proves the injection landed correctly is the
      // structural work below: this offset has to sit inside the `env:{…}` of a
      // dispatch record carrying proto/short/sessionId and respawnFlags, with
      // the env object nested inside the record. The patcher guarantees the
      // CALICO entry follows CLAUDE_CODE_EXTRA_BODY and reads the same source
      // object, so those two are the anchor.
      //
      // This used to require `...X.PATH&&{PATH:X.PATH}` immediately after as
      // well. That neighbour proved nothing the containment check did not, and
      // 2.1.259 broke it by emitting `...{},` between the CALICO entry and PATH
      // — a cosmetic empty spread. The patch was correct and the verifier
      // failed it. A redundant check can still be wrong, and this one was.
      const workerPattern = new RegExp(
        `\\.\\.\\.(${identifier})\\.CLAUDE_CODE_EXTRA_BODY&&\\{CLAUDE_CODE_EXTRA_BODY:\\1\\.CLAUDE_CODE_EXTRA_BODY\\},\\.\\.\\.\\1\\.CALICO_GATEWAY_FAST_STATE_FILE&&\\{CALICO_GATEWAY_FAST_STATE_FILE:\\1\\.CALICO_GATEWAY_FAST_STATE_FILE\\}`,
        "g"
      );
      const workerMatches = [...content.matchAll(workerPattern)];
      if (workerMatches.length !== 1) {
        return "worker dispatch does not propagate exactly one shared-state locator";
      }
      const worker = workerMatches[0];
      const workerIndex = worker.index ?? -1;
      const workerStart = content.lastIndexOf("async function ", workerIndex);
      const workerEndCandidate = content.indexOf(
        "async function ",
        workerIndex + worker[0].length
      );
      const workerEnd = workerEndCandidate === -1 ? content.length : workerEndCandidate;
      const workerSegment = content.slice(workerStart, workerEnd);
      const workerLocalIndex = workerIndex - workerStart;
      function findObjectEnd(source: string, openIndex: number): number {
        if (source[openIndex] !== "{") return -1;
        let depth = 0;
        let quote: string | null = null;
        let escaped = false;
        for (let index = openIndex; index < source.length; index += 1) {
          const character = source[index];
          if (quote !== null) {
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === quote) quote = null;
            continue;
          }
          if (character === '"' || character === "'" || character === "`") {
            quote = character;
          } else if (character === "{") {
            depth += 1;
          } else if (character === "}") {
            depth -= 1;
            if (depth === 0) return index;
          }
        }
        return -1;
      }
      const dispatchRecordPattern = new RegExp(
        // `let X={proto:…` or, since 2.1.332, `let a=b(),X={proto:…`.
        `(?:(?<![\\w$])let |,)(${identifier})=\\{proto:${identifier},short:${identifier},sessionId:${identifier},`,
        "g"
      );
      const dispatchRecords = [...workerSegment.matchAll(dispatchRecordPattern)]
        .map((match) => {
          const recordStart = match.index ?? -1;
          const recordOpen = recordStart + match[0].indexOf("{");
          const recordEnd = findObjectEnd(workerSegment, recordOpen);
          const respawnIndex = workerSegment.indexOf(
            "respawnFlags:",
            recordStart + match[0].length
          );
          const envIndex = workerSegment.indexOf("env:{", respawnIndex);
          const envEnd = findObjectEnd(workerSegment, envIndex + "env:".length);
          return { match, recordStart, recordEnd, respawnIndex, envIndex, envEnd };
        })
        .filter(
          ({ recordStart, recordEnd, respawnIndex, envIndex, envEnd }) =>
            recordStart !== -1 &&
            recordStart < respawnIndex &&
            respawnIndex < envIndex &&
            envIndex < workerLocalIndex &&
            workerLocalIndex < envEnd &&
            envEnd < recordEnd
        );
      if (workerStart === -1 || dispatchRecords.length !== 1) {
        return "shared locator is detached from the worker/respawn dispatch record";
      }
      const dispatchRecord = dispatchRecords[0];
      // Object spreads are last-write-wins, and the containment checks above
      // only establish where the injection sits — not that it survives to the
      // end of the object. A later spread assigning the same key, e.g.
      // `...{CALICO_GATEWAY_FAST_STATE_FILE:void 0}`, would silently win and
      // every worker would come up without the shared locator. Requiring the
      // key to be written exactly once inside this env object is the property
      // itself rather than a proxy for it; the injection writes it once.
      const envObject = workerSegment.slice(
        dispatchRecord.envIndex,
        dispatchRecord.envEnd + 1
      );
      //
      // Count the bare name, not `NAME:`. A quoted key — `{"CALICO_GATEWAY_
      // FAST_STATE_FILE":void 0}` — puts a quote between the name and the
      // colon and slips past a `NAME:` count while overwriting the value just
      // the same. The locator pattern above pins the injection to
      // `...X.NAME&&{NAME:X.NAME}`, which mentions it three times, and the name
      // is ours: nothing upstream has any reason to write it in this object, so
      // anything beyond those three means something else is touching the key.
      //
      // A computed key holding the name in a variable would still pass. No scan
      // of the text can see that one; it is named here rather than implied away.
      const locatorMentions = envObject.split("CALICO_GATEWAY_FAST_STATE_FILE").length - 1;
      if (locatorMentions !== 3) {
        return `expected the worker env to mention the shared locator 3 times, found ${locatorMentions}`;
      }
      const dispatchRecordLocal = dispatchRecord.match[1];
      // 2.1.239 appended arguments to the dispatch call; accept a trailing
      // argument list one level of call nesting deep, matching the patcher.
      const dispatchArguments = "(?:,(?:[^()]|\\([^()]*\\))*)?";
      const awaitedDispatchPattern = new RegExp(
        `\\},\\[,(${identifier})\\]=await Promise\\.all\\(\\[(?:(?!\\]\\))[\\s\\S])*?,(${identifier})\\(${escapeRegExp(dispatchRecordLocal)}${dispatchArguments}\\)\\]\\)`,
        "g"
      );
      const awaitedDispatches = [...workerSegment.matchAll(awaitedDispatchPattern)];
      const directDispatchPattern = new RegExp(
        `(${identifier})\\(${escapeRegExp(dispatchRecordLocal)}${dispatchArguments}\\)`,
        "g"
      );
      // 2.1.281's `En(fe,r)` env re-apply calls also take the record first;
      // only calls to the awaited dispatch callee count, matching the patcher.
      const directDispatches = [...workerSegment.matchAll(directDispatchPattern)].filter(
        (match) => match[1] === awaitedDispatches[0]?.[2]
      );
      if (
        awaitedDispatches.length !== 1 ||
        directDispatches.length !== 1 ||
        (awaitedDispatches[0].index ?? -1) !== dispatchRecord.recordEnd ||
        awaitedDispatches[0][2] !== directDispatches[0][1]
      ) {
        return "worker record is not directly dispatched once through awaited Promise.all";
      }

      return null;
    },
  },
  {
    id: "active-turn-prompt-id",
    kind: "custom",
    describe: "remora-scoped prompt identity header with per-agent frozen turn id",
    run: (content: string): string | null => {
      const requiredStrings = ['"calico-active-turn-adapter:v1"'];
      const missing = requiredStrings.filter((marker) => !content.includes(marker));
      if (missing.length > 0) {
        return `missing marker(s): ${missing.join(", ")}`;
      }
      const frozenAgentContext =
        /process\.env\.REMORA_ACTIVE==="1"&&[A-Za-z_$][\w$]*\.__calicoPromptId===void 0&&\([A-Za-z_$][\w$]*\.__calicoPromptId=([A-Za-z_$][\w$]*)\.getStore\(\)\?\.__calicoPromptId\?\?globalThis\.__calicoPromptIdGet\(\)\),\1\.run\(/;
      // The parameter names are minified and were pinned as `e`/`t` here as well;
      // 2.1.257 renamed the second to `n`. Capture them and backreference.
      const frozenJournalContext =
        /function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{\1&&process\.env\.REMORA_ACTIVE==="1"&&\1\.__calicoPromptId===void 0&&\(\1\.__calicoPromptId=([A-Za-z_$][\w$]*)\.getStore\(\)\?\.__calicoPromptId\?\?globalThis\.__calicoPromptIdGet\(\)\);if\(!\("turnAttributionKey"in \1\)\)\1\.turnAttributionKey=[A-Za-z_$][\w$]*\(\);return \3\.run\(\1,\(\)=>[A-Za-z_$][\w$]*\(\1\.turnAttributionKey,\2\)\)/;
      if (!frozenAgentContext.test(content) && !frozenJournalContext.test(content)) {
        return "missing nested-agent prompt inheritance at AsyncLocalStorage boundary";
      }
      const sourceGate =
        /__calicoQueryKind==="main"\|\|__calicoQueryKind==="subagent"/;
      if (!sourceGate.test(content)) {
        return "missing main/subagent query-source gate";
      }
      // Compact request-source may inject between custom headers and active-turn
      // Calico-owned headers when both modules apply (default module order).
      // 2.1.285 spreads a hoisted helper and then the custom-header local.
      // Calico headers have to follow that custom spread, never sit between
      // `...HELPER(),` and `...EXTRA,`. The helper is the unique session-id
      // helper above, not an arbitrary call. Under REMORA_ACTIVE both keys are
      // written, null when there is no prompt id: the SDK merges
      // ANTHROPIC_CUSTOM_HEADERS back underneath, and calico-header-wire only
      // enforces names this object carries (issue #78).
      const calicoHeaders =
        `(?:\\.\\.\\.process\\.env\\.REMORA_ACTIVE==="1"&&\\{"x-calico-request-source":[A-Za-z_$][\\w$]*==="compact"\\?"compact":null\\},)?\\.\\.\\.process\\.env\\.REMORA_ACTIVE==="1"&&\\{"x-calico-prompt-id":__calicoPromptId\\|\\|null,"x-calico-active-turn-version":__calicoPromptId\\?"1":null\\}`;
      const oldOrder = new RegExp(
        `${SESSION_ID_HEADER_KEY}:[A-Za-z_$][\\w$]*\\(\\),\\.\\.\\.[A-Za-z_$][\\w$]*,${calicoHeaders}`
      );
      const hoisted = hoistedSessionHeader(content);
      const newOrder = hoisted
        ? new RegExp(
            `\\.\\.\\.${escapeRegExp(hoisted.name)}\\(\\),${HOISTED_GUARDED_SPREADS}\\.\\.\\.[A-Za-z_$][\\w$]*,${calicoHeaders}`
          )
        : null;
      return oldOrder.test(content) || (newOrder !== null && newOrder.test(content))
        ? null
        : "Calico-owned headers are missing or can be overridden by custom headers";
    },
  },
  {
    id: "compact-request-source",
    kind: "custom",
    describe: "remora-scoped compact request source header for gateway guards",
    run: (content: string): string | null => {
      // The header must be live code inside the Zie factory, after the custom
      // spread, not merely present as string/comment text elsewhere in the
      // bundle. Resolve the factory's locals by name first, then assert the
      // injected spread against those exact locals: the ownership proof is that
      // the header reads the factory's own `source` binding, which a single
      // regex can only express by pinning where that field sits.
      const hoisted = hoistedSessionHeader(content);
      const owned = clientFactorySegments(content).some(({ fields, param, segment }) => {
        const fetchOverrideLocal = clientFactoryLocal(fields, "fetchOverride");
        const sourceLocal = clientFactoryLocal(fields, "source");
        if (!fetchOverrideLocal || !sourceLocal) {
          return false;
        }
        const source = escapeRegExp(sourceLocal);
        const fetchOverride = escapeRegExp(fetchOverrideLocal);
        const head = param
          ? `^async function [A-Za-z_$][\\w$]*\\(${escapeRegExp(param)}\\)\\{let\\{[\\s\\S]*?`
          : `^async function [A-Za-z_$][\\w$]*\\([\\s\\S]*?\\)\\{(?:if\\(process\\.env\\.REMORA_ACTIVE==="1"&&${source}==="compact"\\)\\{${fetchOverride}=__calicoCompactWrapFetch\\(${fetchOverride}\\)\\})?let [\\s\\S]*?`;
        // Written on every remora request, null unless compact: the SDK
        // merges ANTHROPIC_CUSTOM_HEADERS back underneath, and
        // calico-header-wire only enforces names this object carries (#78).
        const compactHeader = `\\.\\.\\.process\\.env\\.REMORA_ACTIVE==="1"&&\\{"x-calico-request-source":${source}==="compact"\\?"compact":null\\}`;
        // Inline session-id entry: the compact header follows its `...EXTRA,`
        // spread.
        const inline = new RegExp(
          `${head}${SESSION_ID_HEADER_KEY}:[A-Za-z_$][\\w$]*\\(\\),\\.\\.\\.[A-Za-z_$][\\w$]*,${compactHeader}`
        );
        // Hoisted helper: the compact header follows the first bare operand
        // spread after the helper, past any guarded `...X&&{…},` spreads
        // (2.1.333). Which local that operand is, the patcher decides
        // (hoistedHeaderAnchor); this only checks the shape it produced.
        const hoistedForm = hoisted
          ? new RegExp(
              `${head}\\.\\.\\.${escapeRegExp(hoisted.name)}\\(\\),${HOISTED_GUARDED_SPREADS}\\.\\.\\.[A-Za-z_$][\\w$]*,${compactHeader}`
            )
          : null;
        return inline.test(segment) || (hoistedForm !== null && hoistedForm.test(segment));
      });
      if (!owned) {
        return "compact request-source header inject is not owned by Zie factory";
      }
      return null;
    },
  },
  {
    id: "calico-header-wire",
    kind: "custom",
    describe: "remora x-calico-* headers set or deleted case-insensitively on the fetch the SDK uses",
    disabledMarker: "(f,o)=>(u,i)=>{let h=new Headers(i?.headers",
    run: (content: string): string | null => {
      // Kept in lockstep with CALICO_HEADER_FETCH in patch-claude-display.ts.
      const wrapper =
        '((f,o)=>(u,i)=>{let h=new Headers(i?.headers??(u instanceof Request?u.headers:void 0));for(let k of["x-calico-request-source","x-calico-prompt-id","x-calico-active-turn-version"])if(k in o)o[k]==null?h.delete(k):h.set(k,o[k]);return f(u,{...i,headers:h})})';
      if (countOccurrences(content, wrapper) !== 1) {
        return "expected exactly one Calico header fetch wrapper";
      }
      // The wrapper must sit in the factory the header modules write into,
      // selected by the same session-id anchors as the patcher, read the header
      // object that factory passes as defaultHeaders, and wrap the fetch spread
      // of that same client options object. When the bundle carries a Calico
      // key at all, the wrapped factory must carry one too; that check is
      // independent of the patcher's selection. With both header modules
      // disabled there is none, and the anchors alone decide.
      const calicoKey = /"x-calico-(?:request-source|prompt-id)":/;
      const requireKey = calicoKey.test(content);
      const hoisted = hoistedSessionHeader(content);
      const sessionEntry = new RegExp(
        `${SESSION_ID_HEADER_KEY}:[A-Za-z_$][\\w$]*\\(\\),\\.\\.\\.[A-Za-z_$][\\w$]*,`
      );
      const owned = clientFactorySegments(content).some(({ fields, segment }) => {
        if (
          !clientFactoryLocal(fields, "fetchOverride") ||
          (!sessionEntry.test(segment) &&
            !(hoisted !== null && segment.includes(`...${hoisted.name}(),`))) ||
          (requireKey && !calicoKey.test(segment))
        ) {
          return false;
        }
        return new RegExp(
          `[,{][A-Za-z_$][\\w$]*=\\{defaultHeaders:([A-Za-z_$][\\w$]*),[^;]*?\\.\\.\\.([A-Za-z_$][\\w$]*)&&\\{fetch:process\\.env\\.REMORA_ACTIVE==="1"\\?${escapeRegExp(wrapper)}\\(\\2,\\1\\):\\2\\}`
        ).test(segment);
      });
      return owned ? null : "Calico header fetch wrapper is not on the client factory's own fetch";
    },
  },
  {
    id: "compact-body-policy",
    kind: "custom",
    describe: "remora compact body effort/thinking/model rewrite via fetchOverride wrap",
    run: (content: string): string | null => {
      const policyHelper =
        'function __calicoCompactPolicy(){let e=process.env.CALICO_COMPACT_EFFORT,t=process.env.CALICO_COMPACT_MODEL,r=process.env.CALICO_COMPACT_DISABLE_THINKING;return{effort:e&&String(e).trim()!==""?String(e).trim():"medium",model:t&&String(t).trim()!==""?String(t).trim():"",disableThinking:r==="1"}}';
      const rewriteHelper =
        'function __calicoCompactRewriteBodyString(e){if(typeof e!=="string"||!e)return e;let t;try{t=JSON.parse(e)}catch{return e}if(!t||typeof t!=="object"||Array.isArray(t))return e;let r=__calicoCompactPolicy();if(r.model)t.model=r.model;if(r.effort){if(t.output_config&&typeof t.output_config==="object")t.output_config={...t.output_config,effort:r.effort};else t.output_config={effort:r.effort};if(Object.prototype.hasOwnProperty.call(t,"effort"))t.effort=r.effort}if(r.disableThinking&&t.thinking!=null)t.thinking={type:"disabled"};return JSON.stringify(t)}';
      const wrapHelper =
        'function __calicoCompactWrapFetch(e){let t=typeof e==="function"?e:typeof globalThis.fetch==="function"?globalThis.fetch.bind(globalThis):null;if(typeof t!=="function")return e;return function(r,n){if(n&&typeof n.body==="string"){let o=__calicoCompactRewriteBodyString(n.body);if(o!==n.body){n={...n,body:o};n.headers=__calicoCompactStripContentLength(n.headers)}}return t(r,n)}}';
      const stripHelper =
        'function __calicoCompactStripContentLength(e){if(e==null)return e;if(typeof Headers==="function"&&e instanceof Headers){let t=new Headers(e);t.delete("content-length");return t}if(Array.isArray(e))return e.filter((t)=>!(Array.isArray(t)&&t.length>0&&String(t[0]).toLowerCase()==="content-length"));if(typeof e==="object"){if(typeof e.delete==="function"){try{e.delete("content-length");e.delete("Content-Length");return e}catch{}}let t={...e};for(let r of Object.keys(t))if(String(r).toLowerCase()==="content-length")delete t[r];return t}return e}';
      const helperEntries = [
        ["__calicoCompactPolicy", policyHelper],
        ["__calicoCompactRewriteBodyString", rewriteHelper],
        ["__calicoCompactWrapFetch", wrapHelper],
        ["__calicoCompactStripContentLength", stripHelper],
      ] as const;
      for (const [name, body] of helperEntries) {
        if (countOccurrences(content, `function ${name}`) !== 1) {
          return `expected exactly one ${name} declaration`;
        }
      }
      // Require the four helpers as one executable contiguous block immediately
      // before the Zie factory that owns the wrap inject (rejects comment-only
      // or string-only copies of the helper text). Patch injects helpers with a
      // single newline separator and a trailing newline before the factory.
      const helperBlock =
        [policyHelper, rewriteHelper, wrapHelper, stripHelper].join("\n") + "\n";
      // Minified locals differ per platform build of the same version (e.g.
      // 2.1.238 macos-arm64 destructures fetchOverride into `n`, linux/windows
      // arm64 into `r`), so the inject is matched by shape with the source and
      // fetchOverride locals captured, never pinned.
      const wrapInjectPattern =
        /if\(process\.env\.REMORA_ACTIVE==="1"&&[A-Za-z_$][\w$]*==="compact"\)\{([A-Za-z_$][\w$]*)=__calicoCompactWrapFetch\(\1\)\}|__calicoCompactFetchWrapped=process\.env\.REMORA_ACTIVE==="1"&&[A-Za-z_$][\w$]*==="compact"\?([A-Za-z_$][\w$]*)=__calicoCompactWrapFetch\(\2\):void 0,/g;
      // The wrap must directly follow a factory's opening (its first statement,
      // or on the 2.1.307 shape the declarator after the destructure), gated on that same
      // factory's own `source` binding and rewriting its own `fetchOverride` —
      // resolved by name so an inserted or defaulted field cannot hide them.
      const ownedFactories = clientFactorySegments(content).filter(
        ({ opening, fields, terminator, segment }) => {
          const fetchOverrideLocal = clientFactoryLocal(fields, "fetchOverride");
          const sourceLocal = clientFactoryLocal(fields, "source");
          if (!fetchOverrideLocal || !sourceLocal) {
            return false;
          }
          // Kept in lockstep with patchCompactBodyPolicy: on the 2.1.307
          // shape the wrap is the declarator right after the destructure.
          const assign = `${fetchOverrideLocal}=__calicoCompactWrapFetch(${fetchOverrideLocal})`;
          const wrap = terminator === ","
            ? `__calicoCompactFetchWrapped=process.env.REMORA_ACTIVE==="1"&&${sourceLocal}==="compact"?${assign}:void 0,`
            : `if(process.env.REMORA_ACTIVE==="1"&&${sourceLocal}==="compact"){${assign}}`;
          return segment.startsWith(opening + wrap);
        }
      );
      if (ownedFactories.length !== 1) {
        return "compact fetch wrap is not owned by the Zie client factory";
      }
      const wrapInjectMatches = content.match(wrapInjectPattern) ?? [];
      if (wrapInjectMatches.length !== 1) {
        return "expected exactly one compact fetch wrap inject at Zie factory";
      }
      // The wrapped factory's own offset, not a search for its opening text:
      // that text is minified and another chunk may repeat it, which would
      // anchor the adjacency proof below to the wrong factory and reject a
      // correctly patched bundle.
      const factoryIndex = ownedFactories[0].index;
      const blockIndex = content.lastIndexOf(helperBlock, factoryIndex);
      if (blockIndex === -1 || blockIndex + helperBlock.length !== factoryIndex) {
        return "compact helper block is not executable and adjacent to its Zie factory";
      }
      // Reject a block-comment enclosure immediately before the helper block.
      const prefix = content.slice(Math.max(0, blockIndex - 2), blockIndex);
      if (prefix === "/*" || prefix.endsWith("//")) {
        return "compact helper block appears commented out";
      }
      return null;
    },
  },
  {
    id: "background-agent-usage",
    kind: "custom",
    disabledMarker: /__calicoTrackAgentUsage|__calicoRefreshAgentUsage/,
    describe: "background agent tracker accounts terminal stream usage by response id",
    applies: backgroundAgentUsageApplies,
    run: (content: string): string | null => {
      const trackHelper =
        'function __calicoTrackAgentUsage(e,t,r,n){if(!t||typeof t!=="object")return;let o=["input_tokens","cache_creation_input_tokens","cache_read_input_tokens"].some((s)=>typeof t[s]==="number"),i=(t.input_tokens??0)+(t.cache_creation_input_tokens??0)+(t.cache_read_input_tokens??0);if(o&&(n||i>0))e.latestInputTokens=i;let s=typeof t.output_tokens==="number"&&Number.isFinite(t.output_tokens)?Math.max(0,t.output_tokens):0;if(r==null){if(s>0)e.cumulativeOutputTokens+=s;return}let a=e.responseOutputTokens.get(r)??0;if(s>a)e.cumulativeOutputTokens+=s-a;if(s>a||!e.responseOutputTokens.has(r))e.responseOutputTokens.set(r,Math.max(a,s))}';
      const refreshHelper =
        'function __calicoRefreshAgentUsage(e,t){if(!Array.isArray(t))return;let r=!1;for(let n=t.length-1;n>=0;n--){let o=t[n];if(o?.type==="assistant")r=!0,__calicoTrackAgentUsage(e,o.message?.usage,o.message?.id,o.message?.stop_reason!=null);else if(o?.type==="user"&&r)break}}';
      const helperEntries = [
        ["__calicoTrackAgentUsage", trackHelper],
        ["__calicoRefreshAgentUsage", refreshHelper],
      ] as const;
      for (const [name, helper] of helperEntries) {
        const exactCount = countOccurrences(content, helper);
        const declarationCount = countOccurrences(content, `function ${name}`);
        const alternateBinding = new RegExp(
          `(?:var|let|const)\\s+${name}\\b|(?:^|[;,])${name}=`,
          "m"
        );
        if (exactCount !== 1 || declarationCount !== 1 || alternateBinding.test(content)) {
          return `expected 1 exact executable ${name} declaration without alternate bindings`;
        }
      }
      if (countOccurrences(content, trackHelper + refreshHelper) !== 1) {
        return "background usage helpers are not one adjacent executable injection block";
      }
      // The sweep is published on globalThis at its declaration so the progress
      // and completion sites can reach it from another Bun chunk (2.1.274 split
      // them apart). That publish line names it twice, so the total went from
      // 3 — declaration plus two call sites — to 5.
      for (const [name, expected] of [
        ["__calicoTrackAgentUsage", 5],
        ["__calicoRefreshAgentUsage", 5],
      ] as const) {
        const actual = countOccurrences(content, name);
        if (actual !== expected) {
          return `expected ${expected} total references to ${name}, found ${actual}`;
        }
      }
      const identifier = "[A-Za-z_$][\\w$]*";
      const trackerPattern = new RegExp(
        // Upstream adds fields on both sides of recentActivities (2.1.246 after,
        // 2.1.257 before). Kept in lockstep with trackerPattern in
        // patch-claude-display.ts.
        `function (${identifier})\\(\\)\\{return\\{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0(?:,[^{}\\[\\]]*?)?,recentActivities:\\[\\](?:,[^{}]*?)?,activeMessageId:null,responseOutputTokens:new Map\\}\\}`,
        "g"
      );
      const trackerMatches = [...content.matchAll(trackerPattern)];
      if (trackerMatches.length !== 1) {
        return `expected 1 semantic background tracker state, found ${trackerMatches.length}`;
      }
      // The globalThis publish sits between the sweep and the tracker factory,
      // and it is required here rather than merely tolerated: without it the
      // progress and completion sites cannot reach the sweep once upstream puts
      // them in another Bun chunk, which is what 2.1.274 did.
      const refreshPublish =
        "globalThis.__calicoRefreshAgentUsage=__calicoRefreshAgentUsage;";
      if (
        countOccurrences(
          content,
          trackHelper + refreshHelper + refreshPublish + trackerMatches[0][0]
        ) !== 1
      ) {
        return "background helper block is not executable code adjacent to tracker construction";
      }

      // Two spellings of the usage read, in lockstep with the paired
      // accounting patterns in patch-claude-display.ts: bare through 2.1.272,
      // and 2.1.273's shape-screen call followed by the guard that the patcher
      // re-emits after our tracking call.
      //
      // The tracking call takes the raw `message.usage` in both, not the
      // screened local — the same object the __calicoRefreshAgentUsage sweep
      // can reach from the transcript. Asserting on the raw read here is what
      // keeps the two paths that write this tracker from drifting apart.
      const eventHead = `if\\((${identifier})\\.type==="stream_event"\\)\\{if\\(\\1\\.event\\.type==="message_start"\\)(${identifier})\\.activeMessageId=\\1\\.event\\.message\\.id,__calicoTrackAgentUsage\\(\\2,\\1\\.event\\.message\\.usage,\\2\\.activeMessageId,!1\\);else if\\(\\1\\.event\\.type==="message_delta"\\)__calicoTrackAgentUsage\\(\\2,\\1\\.event\\.usage,\\2\\.activeMessageId,\\1\\.event\\.delta\\.stop_reason!=null\\);else if\\(\\1\\.event\\.type==="message_stop"\\)\\2\\.activeMessageId=null;return\\}if\\(\\1\\.type!=="assistant"\\)return;let (${identifier})=`;
      const eventTail = `__calicoTrackAgentUsage\\(\\2,\\1\\.message\\.usage,\\1\\.message\\.id,\\1\\.message\\.stop_reason!=null\\);`;
      const bareEventPattern = new RegExp(
        `${eventHead}\\1\\.message\\.usage;${eventTail}`,
        "g"
      );
      const normalizedEventPattern = new RegExp(
        `${eventHead}(?:\\1\\.isUnmetered===!0\\?void 0:)?${identifier}\\(\\1\\.message\\.usage\\);${eventTail}if\\(\\3\\)\\{`,
        "g"
      );
      const eventMatches = [
        ...content.matchAll(bareEventPattern),
        ...content.matchAll(normalizedEventPattern),
      ];
      if (eventMatches.length !== 1) {
        return `expected 1 semantic background event accounting path, found ${eventMatches.length}`;
      }
      const event = eventMatches[0];
      const eventLocal = event[1];
      const trackerLocal = event[2];
      const eventIndex = event.index ?? -1;
      const eventFunctionStart = content.lastIndexOf("function ", eventIndex);
      const eventHeader =
        eventFunctionStart === -1
          ? null
          : content
              .slice(eventFunctionStart, eventIndex)
              .match(
                new RegExp(
                  `^function (${identifier})\\((${identifier}),(${identifier}),(${identifier}),(${identifier})\\)\\{`
                )
              );
      if (!eventHeader || eventHeader[2] !== trackerLocal || eventHeader[3] !== eventLocal) {
        return "background accounting block is detached from its tracker/event function parameters";
      }
      const eventFunction = eventHeader[1];

      const progressPattern = new RegExp(
        `(${identifier})\\((${identifier}),(${identifier}),(${identifier}),(${identifier})\\.options\\.tools\\),globalThis\\.__calicoRefreshAgentUsage\\(\\2,(${identifier})\\),(${identifier})\\((${identifier}),(${identifier})\\(\\2\\),(${identifier})\\);`,
        "g"
      );
      const progressMatches = [...content.matchAll(progressPattern)];
      if (progressMatches.length !== 1) {
        return `expected 1 semantic background progress refresh, found ${progressMatches.length}`;
      }
      const progress = progressMatches[0];
      if (progress[1] !== eventFunction) {
        return "background progress refresh calls a different event-accounting function";
      }

      const legacyCompletionPattern = new RegExp(
        `let (${identifier})=(${identifier})\\((${identifier}),(${identifier}),(${identifier})\\),(${identifier})=(${identifier})\\(\\1,\\4,(${identifier}),\\{suppressTelemetry:(${identifier})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);globalThis\\.__calicoRefreshAgentUsage\\((${identifier}),\\1\\),(${identifier})\\((${identifier}),(${identifier})\\((${identifier})\\),(${identifier})\\);`,
        "g"
      );
      const modelsUsedCompletionPattern = new RegExp(
        `let (${identifier})=(${identifier})\\((${identifier}),(${identifier}),(${identifier})\\),(${identifier})=(${identifier})\\(\\1,\\4,\\{\\.\\.\\.(${identifier}),modelsUsed:(${identifier})\\},\\{suppressTelemetry:(${identifier})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);globalThis\\.__calicoRefreshAgentUsage\\((${identifier}),\\1\\),(${identifier})\\((${identifier}),(${identifier})\\((${identifier})\\),(${identifier})\\);`,
        "g"
      );
      // Same statement as splitCompletionPattern in patch-claude-display.ts,
      // plus the refresh suffix. The middle-assignment quantifier is `+` here
      // too: `*` would also match the modelsUsed form above. Groups stay on
      // the modelsUsed map because the middle assignment is non-capturing.
      const splitCompletionPattern = new RegExp(
        `let (${identifier})=(${identifier})\\((${identifier}),(${identifier}),(${identifier})\\)(?:,${identifier}=(?:[^;{]|\\{(?:[^;}])*\\})*)+,(${identifier})=(${identifier})\\(\\1,\\4,\\{\\.\\.\\.(${identifier}),modelsUsed:(${identifier})\\},\\{suppressTelemetry:(${identifier})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);globalThis\\.__calicoRefreshAgentUsage\\((${identifier}),\\1\\),(${identifier})\\((${identifier}),(${identifier})\\((${identifier})\\),(${identifier})\\);`,
        "g"
      );
      const completionMatches = [
        ...[...content.matchAll(legacyCompletionPattern)].map((match) => ({
          match,
          result: match[1],
          status: match[3],
          owner: match[4],
          transcript: match[5],
          refreshTracker: match[10],
          refreshFunction: match[11],
          refreshOwner: match[12],
          summaryFunction: match[13],
          summaryTracker: match[14],
          refreshStatus: match[15],
        })),
        ...[...content.matchAll(modelsUsedCompletionPattern)].map((match) => ({
          match,
          result: match[1],
          status: match[3],
          owner: match[4],
          transcript: match[5],
          refreshTracker: match[11],
          refreshFunction: match[12],
          refreshOwner: match[13],
          summaryFunction: match[14],
          summaryTracker: match[15],
          refreshStatus: match[16],
        })),
        ...[...content.matchAll(splitCompletionPattern)].map((match) => ({
          match,
          result: match[1],
          status: match[3],
          owner: match[4],
          transcript: match[5],
          refreshTracker: match[11],
          refreshFunction: match[12],
          refreshOwner: match[13],
          summaryFunction: match[14],
          summaryTracker: match[15],
          refreshStatus: match[16],
        })),
      ];
      if (completionMatches.length !== 1) {
        return `expected 1 semantic background completion refresh, found ${completionMatches.length}`;
      }
      const completion = completionMatches[0];
      const progressIndex = progress.index ?? -1;
      const completionIndex = completion.match.index ?? -1;
      const progressEnd =
        progressIndex === -1 ? -1 : progressIndex + progress[0].length;
      const progressFunctionStart = content.lastIndexOf("function ", progressIndex);
      const completionFunctionStart = content.lastIndexOf("function ", completionIndex);
      if (
        progressFunctionStart === -1 ||
        progressFunctionStart !== completionFunctionStart ||
        progressEnd === -1 ||
        completionIndex < progressEnd ||
        !blocksOpenedBetweenClose(content, progressEnd, completionIndex) ||
        completion.refreshTracker !== progress[2] ||
        completion.refreshOwner !== completion.owner ||
        completion.summaryTracker !== progress[2] ||
        completion.refreshStatus !== completion.status ||
        progress[6] !== completion.transcript ||
        progress[7] !== completion.refreshFunction ||
        progress[8] !== completion.owner ||
        progress[9] !== completion.summaryFunction ||
        progress[10] !== completion.status
      ) {
        return "background progress/completion refresh seams do not share tracker ownership";
      }

      const oldAssistantOnlyTracker =
        // 2.1.257 folds these two assignments into the head of an `if(...)` comma
        // expression, so the trailing `;` is a `,` there. Match the assignments,
        // not the statement boundary.
        /if\([A-Za-z_$][\w$]*\.type!=="assistant"\)return;let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\.message\.usage;(?:if\()?[A-Za-z_$][\w$]*\.latestInputTokens=\1\.input_tokens\+\(\1\.cache_creation_input_tokens\?\?0\)\+\(\1\.cache_read_input_tokens\?\?0\),[A-Za-z_$][\w$]*\.cumulativeOutputTokens\+=\1\.output_tokens[;,]/;
      // .test, not .includes: a RegExp handed to includes() is stringified and
      // never matches, which would silently disable this guard.
      return oldAssistantOnlyTracker.test(content)
        ? "original assistant-only usage tracker is still present"
        : null;
    },
  },
  {
    id: "statusline-committed-usage",
    kind: "custom",
    describe: "terminal-only usage snapshot preserved through shallow state copies",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const accountingSignalHelper =
        'function __calicoUsageHasAccountingSignal(e){if(!e||typeof e!=="object")return!1;return["input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens"].some((t)=>typeof e[t]==="number"&&e[t]!==0)}';
      const exactZeroHelper =
        'function __calicoUsageIsExactAllZero(e){if(!e||typeof e!=="object")return!1;return e.input_tokens===0&&e.output_tokens===0&&(e.cache_creation_input_tokens===void 0||e.cache_creation_input_tokens===0)&&(e.cache_read_input_tokens===void 0||e.cache_read_input_tokens===0)&&(e.cache_creation?.ephemeral_1h_input_tokens===void 0||e.cache_creation?.ephemeral_1h_input_tokens===0)&&(e.cache_creation?.ephemeral_5m_input_tokens===void 0||e.cache_creation?.ephemeral_5m_input_tokens===0)}';
      const statuslineHelper =
        'function __calicoStatuslineMessages(e){if(!Array.isArray(e))return e;return e.flatMap((t)=>{if(t?.type!=="assistant")return[t];let r=t.__calicoUsageState;if(r?.committed===!0&&r.usage)return[{...t,message:{...t.message,usage:r.usage}}];if(r===void 0&&t.message?.stop_reason!=null&&__calicoUsageHasAccountingSignal(t.message?.usage))return[t];return[]})}';
      const stateCell = "__calicoUsageState:{committed:!1,usage:null}";
      const helperMarkers: Array<[string, number]> = [
        [stateCell, 1],
        // One copy per consuming chunk; see the patcher for why a single
        // shared definition is not reliably evaluated first.
        [accountingSignalHelper, 2],
        [exactZeroHelper, 2],
        [statuslineHelper, 1],
        ["function __calicoUsageHasAccountingSignal", 2],
        ["function __calicoUsageIsExactAllZero", 2],
        ["function __calicoStatuslineMessages", 1],
      ];
      for (const [marker, expected] of helperMarkers) {
        const actual = countOccurrences(content, marker);
        if (actual !== expected) {
          return `expected ${expected} occurrence(s) of ${marker}, found ${actual}`;
        }
      }
      for (const name of [
        "__calicoUsageHasAccountingSignal",
        "__calicoUsageIsExactAllZero",
        "__calicoStatuslineMessages",
      ]) {
        const alternateBinding = new RegExp(
          `(?:var|let|const)\\s+${name}\\b|(?:^|[;,])${name}=`,
          "m"
        );
        if (alternateBinding.test(content)) {
          return `${name} has an unexpected alternate binding`;
        }
      }
      const statuslineHelperBlock =
        accountingSignalHelper + exactZeroHelper + statuslineHelper;
      if (countOccurrences(content, statuslineHelperBlock) !== 1) {
        return "statusline helpers are not one adjacent executable injection block";
      }
      if (countOccurrences(content, statuslineHelperBlock + "function ") !== 1) {
        return "statusline helper block is not executable code adjacent to its payload function";
      }
      for (const [name, expected] of [
        // 2 declarations + 1 use inside __calicoStatuslineMessages + 1 at the
        // terminal commit; 2 declarations + 1 at the terminal commit; and
        // 1 declaration + 1 at the selector.
        ["__calicoUsageHasAccountingSignal", 4],
        ["__calicoUsageIsExactAllZero", 3],
        ["__calicoStatuslineMessages", 2],
      ] as const) {
        const actual = countOccurrences(content, name);
        if (actual !== expected) {
          return `expected ${expected} total references to ${name}, found ${actual}`;
        }
      }

      const legacyWrapperPattern = new RegExp(
        `let (${identifier})=\\{message:\\{\\.\\.\\.(${identifier}),content:(${identifier})\\(\\[(${identifier})\\],(${identifier}),(${identifier})\\.agentId,\\{requestId:(${identifier})\\?\\?void 0,messageId:\\2\\.id\\}\\)\\},requestId:\\7\\?\\?void 0,\\.\\.\\.(${identifier})\\(\\6\\.querySource,\\6\\.spawnedBySkill,\\6\\.activeSkill,\\6\\.activeMcpServer,\\6\\.activeMcpTool\\),type:"assistant",uuid:(${identifier})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,__calicoUsageState:\\{committed:!1,usage:null\\},\\.\\.\\.(${identifier})&&\\{advisorModel:\\10\\}((?:,\\.\\.\\.\\{[^{}]*\\})*)\\};`,
        "g"
      );
      const effortWrapperPattern = new RegExp(
        `let (${identifier})=\\{message:\\{\\.\\.\\.(${identifier}),content:(${identifier})\\(\\[(${identifier})\\],(${identifier}),(${identifier})\\.agentId,\\{requestId:(${identifier})\\?\\?void 0,messageId:\\2\\.id\\}\\)\\},requestId:\\7\\?\\?void 0,\\.\\.\\.(${identifier})\\(\\6\\.querySource,\\6\\.spawnedBySkill,\\6\\.activeSkill,\\6\\.activeMcpServer,\\6\\.activeMcpTool\\),type:"assistant",uuid:(${identifier})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,__calicoUsageState:\\{committed:!1,usage:null\\},\\.\\.\\.(${identifier})&&\\{advisorModel:\\10\\},\\.\\.\\.(${identifier})!==void 0&&\\{effort:(${identifier})\\}((?:,(?:\\.\\.\\.)?[^{},]*(?:\\{[^{}]*\\}[^{},]*)?)*)\\};`,
        "g"
      );
      // 2.1.236+ batch tool-use destructured wrapper; see the matching
      // pattern in patch-claude-display.ts for the canonical/fallback split.
      // 2.1.238 appends a fifth argument to the content builder call
      // (`…messageId:Gr.id},i.storageV5)`), matched optionally so the patched
      // 2.1.237 and 2.1.238 binaries both verify.
      const batchParenRun = "(?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*";
      const batchCallArgs = `(?:,${batchParenRun})?`;
      const batchWrapperPattern = new RegExp(
        // 2.1.257 inserts statements between the destructuring and the message
        // object, and adds fields to the object before `requestId`. Kept in
        // lockstep with batchWrapperPattern in patch-claude-display.ts.
        // 2.1.287 adds a spread between `content` and `batchToolUses`.
        // 2.1.323 adds a callback argument to the inner content builder; both
        // argument lists accept arguments nested two parentheses deep
        // (batchCallArgs, same string as the patcher's).
        // 2.1.331 re-destructures the content (batchWrapperContentIsBuilderOutput).
        `let\\{content:(${identifier}),batchToolUses:(${identifier})\\}=(${identifier})\\((${identifier})\\(\\[(${identifier})\\],(${identifier}),(${identifier})\\.agentId,\\{requestId:(${identifier})\\?\\?void 0,messageId:(${identifier})\\.id\\}${batchCallArgs}\\),\\6${batchCallArgs}\\)(?:[^{}]|\\{[^{}]*\\})*?,(${identifier})=\\{message:\\{\\.\\.\\.\\9,content:(?:\\1|${identifier})\\}(?:,\\.\\.\\.(?:[^{},]*\\{[^{}]*\\}|${identifier}\\(${batchParenRun}\\)))*,\\.\\.\\.\\2\\.length>0&&\\{batchToolUses:\\2\\}(?:,[^{},]*(?:\\{[^{}]*\\}[^{},]*)?)*?,requestId:\\8\\?\\?void 0,(?:(?:${identifier}:${identifier}(?:\\.${identifier})*|\\.\\.\\.${identifier}\\(${batchParenRun}\\)),)*\\.\\.\\.(${identifier})\\(\\7\\.querySource,\\7\\.spawnedBySkill,\\7\\.activeSkill,\\7\\.activeMcpServer,\\7\\.activeMcpTool\\),type:"assistant",uuid:(${identifier})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,__calicoUsageState:\\{committed:!1,usage:null\\},\\.\\.\\.(${identifier})&&\\{advisorModel:\\13\\},\\.\\.\\.(${identifier})!==void 0&&\\{effort:(${identifier})\\}((?:,(?:\\.\\.\\.)?[^{},]*(?:\\{[^{}]*\\}[^{},]*)?)*)\\};`,
        "g"
      );
      const wrapperMatches = [
        ...[...content.matchAll(legacyWrapperPattern)].map((match) => ({
          match,
          local: match[1],
          effortCondition: null,
          effortProperty: null,
        })),
        ...[...content.matchAll(effortWrapperPattern)].map((match) => ({
          match,
          local: match[1],
          effortCondition: match[11],
          effortProperty: match[12],
        })),
        ...[...content.matchAll(batchWrapperPattern)]
          .filter((match) => batchWrapperContentIsBuilderOutput(match[0], match[1], match[9]))
          .map((match) => ({
            match,
            local: match[10],
            effortCondition: match[14],
            effortProperty: match[15],
          })),
      ];
      if (wrapperMatches.length !== 1) {
        return `expected 1 canonical wrapper-owned usage cell, found ${wrapperMatches.length}`;
      }
      const wrapper = wrapperMatches[0];
      if (
        wrapper.effortCondition !== null &&
        wrapper.effortCondition !== wrapper.effortProperty
      ) {
        return "statusline effort condition and property use different locals";
      }
      const modelsUsedCompletionSignalPattern = new RegExp(
        `let (${identifier})=(${identifier})\\((${identifier}),(${identifier}),(${identifier})\\),(${identifier})=(${identifier})\\(\\1,\\4,\\{\\.\\.\\.(${identifier}),modelsUsed:(${identifier})\\},\\{suppressTelemetry:(${identifier})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);globalThis\\.__calicoRefreshAgentUsage\\((${identifier}),\\1\\),(${identifier})\\((${identifier}),(${identifier})\\((${identifier})\\),(${identifier})\\);`,
        "g"
      );
      const modelsUsedCompletionSignals = [
        ...content.matchAll(modelsUsedCompletionSignalPattern),
      ].filter(
        (match) =>
          match[13] === match[4] &&
          match[15] === match[11] &&
          match[16] === match[3]
      );
      if (modelsUsedCompletionSignals.length > 1) {
        return "ambiguous 2.1.212 background modelsUsed completion signal";
      }
      if (
        modelsUsedCompletionSignals.length === 1 &&
        wrapper.effortCondition === null
      ) {
        return "2.1.212 modelsUsed completion requires an effort-bearing statusline wrapper";
      }
      const wrapperLocal = wrapper.local;
      const wrapperIndex = wrapper.match.index ?? -1;
      const wrapperFunctionStart = content.lastIndexOf("function ", wrapperIndex);

      // The commit is the same expression in both spellings of the loop body:
      // a statement through 2.1.270, an `if` head from 2.1.271, where it sits
      // ahead of upstream's own condition. Accept either and nothing else — a
      // `if(`-prefixed statement form or a bare form with a trailing condition
      // are shapes the patcher cannot emit.
      const terminalCommit = `\\1\\.message\\.usage=(${identifier}),\\1\\.message\\.stop_reason=(${identifier}),\\1\\.message\\.stop_details=(${identifier})\\.delta\\.stop_details\\?\\?null,\\4!=null&&!__calicoUsageIsExactAllZero\\(\\5\\.usage\\)&&__calicoUsageHasAccountingSignal\\(\\3\\)&&\\(\\1\\.__calicoUsageState\\.committed=!0,\\1\\.__calicoUsageState\\.usage=\\3\\)`;
      const terminalStatementPattern = new RegExp(
        `for\\(let (${identifier}) of (${identifier})\\)${terminalCommit};`,
        "g"
      );
      const terminalIfPattern = new RegExp(
        `for\\(let (${identifier}) of (${identifier})\\)if\\(${terminalCommit},(?:[^()]|\\([^()]*\\))*\\)(?:[^;{}]|\\{[^{}]*\\})*;`,
        "g"
      );
      // 2.1.281's block form: usage and stop_reason lead the `if` head, the
      // commit follows them, and the stop_details write became the `if` body.
      // Groups line up with the two forms above (5 is the raw event).
      const terminalBlockPattern = new RegExp(
        `for\\(let (${identifier}) of (${identifier})\\)\\{if\\(\\1\\.message\\.usage=(${identifier}),\\1\\.message\\.stop_reason=(${identifier}),\\4!=null&&!__calicoUsageIsExactAllZero\\((${identifier})\\.usage\\)&&__calicoUsageHasAccountingSignal\\(\\3\\)&&\\(\\1\\.__calicoUsageState\\.committed=!0,\\1\\.__calicoUsageState\\.usage=\\3\\),(?:[^()]|\\([^()]*\\))*\\)\\1\\.message\\.stop_details=\\5\\.delta\\.stop_details\\?\\?null;(?:[^{}]|\\{[^{}]*\\})*\\}`,
        "g"
      );
      const terminalMatches = [
        ...content.matchAll(terminalStatementPattern),
        ...content.matchAll(terminalIfPattern),
        ...content.matchAll(terminalBlockPattern),
      ];
      if (terminalMatches.length !== 1) {
        return `expected 1 semantic terminal commit, found ${terminalMatches.length}`;
      }
      const terminal = terminalMatches[0];
      const terminalLoopLocal = terminal[1];
      const terminalArray = terminal[2];
      const usageLocal = terminal[3];
      const stopReasonLocal = terminal[4];
      const rawEventLocal = terminal[5];
      const terminalIndex = terminal.index ?? -1;
      const canonicalStart = content.lastIndexOf("function ", terminalIndex);
      if (
        canonicalStart === -1 ||
        wrapperFunctionStart === -1 ||
        canonicalStart !== wrapperFunctionStart
      ) {
        return "canonical wrapper and terminal commit are in different functions";
      }
      const wrapperToTerminal = content.slice(wrapperIndex, terminalIndex);
      if (!wrapperToTerminal.includes(`${terminalArray}.push(${wrapperLocal})`)) {
        return "canonical wrapper is not registered in the terminal mutation array";
      }

      const escapedUsageLocal = usageLocal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const escapedRawEventLocal = rawEventLocal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Kept in lockstep with patch-claude-display.ts: 2.1.261 folded this
      // assignment into the head of an `if` as the first operand of a comma
      // expression, so the `{` no longer sits against it and the statement ends
      // in `,` rather than `;`. The assignment itself is unchanged.
      const aggregationPattern = new RegExp(
        `case"message_delta":\\{(?:${escapedUsageLocal}=(${identifier})\\(${escapedUsageLocal},${escapedRawEventLocal}\\.usage\\);|if\\(${escapedUsageLocal}=(${identifier})\\(${escapedUsageLocal},${escapedRawEventLocal}\\.usage\\),)`,
        "g"
      );
      const canonicalSegment = content.slice(canonicalStart, terminalIndex);
      const aggregationMatches = [...canonicalSegment.matchAll(aggregationPattern)];
      const firstMessageDelta = canonicalSegment.match(/case"message_delta":\{/);
      if (
        aggregationMatches.length !== 1 ||
        firstMessageDelta === null ||
        aggregationMatches[0].index !== firstMessageDelta.index
      ) {
        return `expected first message_delta path to own the canonical aggregation, found ${aggregationMatches.length}`;
      }
      // Paired alternatives, so exactly one of the two groups is set.
      const aggregationFunction = aggregationMatches[0][1] ?? aggregationMatches[0][2];
      const escapedAggregationFunction = aggregationFunction.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );
      if (!new RegExp(`function ${escapedAggregationFunction}\\(`).test(content)) {
        return "aggregation target is not an identifier-backed function";
      }
      const aggregationIndex = canonicalStart + (aggregationMatches[0].index ?? -1);

      // Statement form, 2.1.284's `if` form, or 2.1.328's block form, with
      // upstream's condition and body re-emitted after the copies.
      const cloneSyncCopies = `\\2\\.message\\.usage=\\1\\.message\\.usage,\\2\\.message\\.stop_reason=\\1\\.message\\.stop_reason,\\2\\.message\\.stop_details=\\1\\.message\\.stop_details,\\2\\.__calicoUsageState=\\1\\.__calicoUsageState`;
      const cloneSyncPattern = new RegExp(
        `for\\(let\\{src:(${identifier}),dst:(${identifier})\\}of (${identifier})\\)(?:${cloneSyncCopies};|if\\(${cloneSyncCopies},(?:[^()]|\\([^()]*\\))*\\)[^;{}]*;|\\{if\\(${cloneSyncCopies},(?:[^()]|\\([^()]*\\))*\\)[^;{}]*;[^{}]*\\})`,
        "g"
      );
      const cloneSyncMatches = [...content.matchAll(cloneSyncPattern)];
      if (cloneSyncMatches.length !== 1) {
        return `expected 1 wrapper clone-sync loop, found ${cloneSyncMatches.length}`;
      }
      const cloneSync = cloneSyncMatches[0];
      const cloneSource = cloneSync[1];
      const cloneDestination = cloneSync[2];
      const cloneArray = cloneSync[3];
      // The loop walks rows after the rewrite, so upstream's condition, body and
      // block rest must reach the message through `.message.`; one left as `X.`
      // reads the row and silently copies nothing (2.1.284 context_management,
      // 2.1.328 pausedResponses). The head `for(…)` is the only bare use.
      const cloneSyncLoopBody = cloneSync[0].slice(
        cloneSync[0].indexOf(")", cloneSync[0].indexOf("}of ")) + 1
      );
      const cloneLocals = [cloneSource, cloneDestination].map(escapeRegExp).join("|");
      if (
        new RegExp(
          `(?<![\\w$.])(?:${cloneLocals})(?![\\w$])(?!\\.(?:message\\.|__calicoUsageState(?![\\w$])))`
        ).test(cloneSyncLoopBody)
      ) {
        return "clone-sync loop reads a row local other than through .message or __calicoUsageState";
      }
      // No name-based aliasing check here. It was a proxy for "the clone list
      // is not the terminal list", it is not sound across a minified bundle
      // (2.1.261 reuses one name for both), and lexical scope cannot be
      // recovered by scanning. The property is decided behaviourally instead:
      // tools/local-verify drives the patched binary through a streamed turn,
      // where an aliased clone loop throws, and CI runs it on every
      // non-Windows leg. Kept in lockstep with patch-claude-display.ts.
      const cloneRegistrationPattern = new RegExp(
        `${cloneArray.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.push\\(\\{src:(${identifier}),dst:(${identifier})(?:,srcRow:\\1,dstRow:\\2)?\\}\\)`,
        "g"
      );
      const cloneMatches = [...content.matchAll(cloneRegistrationPattern)];
      if (cloneMatches.length !== 2) {
        return `expected 2 wrapper clone registrations, found ${cloneMatches.length}`;
      }
      if (cloneSource === cloneDestination) {
        return "clone-sync loop aliases its wrapper source and destination locals";
      }
      const registeredSources = new Set(cloneMatches.map((match) => match[1]));
      const registeredDestinations = new Set(cloneMatches.map((match) => match[2]));
      if (registeredSources.size !== 1 || registeredDestinations.size !== 2) {
        return "clone registrations do not preserve one wrapper source and two distinct destinations";
      }
      const registeredSource = cloneMatches[0][1];
      if (registeredDestinations.has(registeredSource)) {
        return "clone registration aliases its wrapper source as a destination";
      }
      const cloneFunctionStarts = new Set(
        cloneMatches.map((match) => content.lastIndexOf("function ", match.index ?? -1))
      );
      // Still needed by the co-location check below, which only asks whether
      // the registrations and the sync loop resolve to the same preceding
      // `function ` token — a relative comparison that does not depend on that
      // token really being the enclosing function.
      const cloneSyncFunctionStart = content.lastIndexOf("function ", cloneSync.index ?? -1);
      if (
        cloneFunctionStarts.size !== 1 ||
        cloneSyncFunctionStart === -1 ||
        !cloneFunctionStarts.has(cloneSyncFunctionStart)
      ) {
        return "clone registrations and sync loop are in different functions";
      }

      // Inline object through 2.1.272, shared normaliser call from 2.1.273.
      // Paired with inlineReducerPattern / normalizedReducerPattern in
      // patch-claude-display.ts.
      const usageReducerHead = `function (${identifier})\\((${identifier})\\)\\{for\\(let (${identifier})=\\2\\.length-1;\\3>=0;\\3--\\)\\{let (${identifier})=\\2\\[\\3\\],(${identifier})=\\4\\?(${identifier})\\(\\4\\):void 0;if\\(\\5\\)return`;
      const inlineUsageReducerPattern = new RegExp(
        `${usageReducerHead}\\{input_tokens:\\5\\.input_tokens,output_tokens:\\5\\.output_tokens,cache_creation_input_tokens:\\5\\.cache_creation_input_tokens\\?\\?0,cache_read_input_tokens:\\5\\.cache_read_input_tokens\\?\\?0\\}\\}return null\\}`,
        "g"
      );
      const normalizedUsageReducerPattern = new RegExp(
        `${usageReducerHead} ?${identifier}\\(\\5\\)\\}return null\\}`,
        "g"
      );
      const usageReducerMatches = [
        ...content.matchAll(inlineUsageReducerPattern),
        ...content.matchAll(normalizedUsageReducerPattern),
      ];
      if (usageReducerMatches.length !== 1) {
        return `expected 1 semantic statusline usage reducer, found ${usageReducerMatches.length}`;
      }
      // The reducer is called through a per-chunk import alias on 2.1.242+, so
      // it cannot be pinned by the name captured at its declaration. Mirror the
      // patcher: anchor on the `?.outputStyle||` assignment that precedes the
      // selector, inside the function that emits `context_window:`.
      const selectorPattern = new RegExp(
        `${identifier}=${identifier}\\?\\.outputStyle\\|\\|[^,]{1,40},(${identifier})=${identifier}\\(__calicoStatuslineMessages\\((${identifier})\\)\\),(${identifier})=(${identifier})\\((${identifier}),(${identifier})\\(\\)\\)`,
        "g"
      );
      const selectorCandidates = [...content.matchAll(selectorPattern)];
      const selectorMatches = selectorCandidates.filter((match) => {
        const index = match.index ?? -1;
        const functionStart = content.lastIndexOf("function ", index);
        const functionEnd = content.indexOf("function ", index + match[0].length);
        const segment = content.slice(
          functionStart,
          functionEnd === -1 ? content.length : functionEnd
        );
        // The selected usage and the computed window must be the two arguments
        // the payload's `context_window:` is built from. custom-context-window
        // runs after this module and wraps the window argument, so tolerate
        // that wrapper here.
        const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const consumption = new RegExp(
          `context_window:${identifier}\\(${escape(match[1])},(?:globalThis\\.__calico_display_window\\()?${escape(match[3])}(?:,${identifier})?\\)`
        );
        return segment.includes("context_window:") && consumption.test(segment);
      });
      if (selectorMatches.length !== 1) {
        return `expected 1 reducer-bound statusline selector projection, found ${selectorMatches.length}`;
      }

      const commitText = terminal[0];
      if (countOccurrences(content, commitText) !== 1) {
        return "terminal commit marker is not unique";
      }
      if (content.includes("__calicoUsageCommitted")) {
        return "obsolete wrapper-level boolean marker is still present";
      }

      const terminalSegment = content.slice(
        aggregationIndex,
        terminalIndex + commitText.length
      );
      if (
        aggregationIndex < canonicalStart ||
        // Third statement of the same contract, and the third to be pinned to
        // the pre-2.1.261 punctuation. Upstream moved the assignment into an
        // `if` head, so the prefix is `{if(` and it ends in `,`. Accept both;
        // the assignment between them is still matched exactly.
        !(
          terminalSegment.startsWith(
            `case"message_delta":{${usageLocal}=${aggregationFunction}(${usageLocal},${rawEventLocal}.usage);`
          ) ||
          terminalSegment.startsWith(
            `case"message_delta":{if(${usageLocal}=${aggregationFunction}(${usageLocal},${rawEventLocal}.usage),`
          )
        ) ||
        !terminalSegment.includes(`for(let ${terminalLoopLocal} of ${terminalArray})`) ||
        !terminalSegment.includes(`${terminalLoopLocal}.message.usage=${usageLocal}`) ||
        !terminalSegment.includes(`${terminalLoopLocal}.message.stop_reason=${stopReasonLocal}`) ||
        !terminalSegment.includes(`${terminalLoopLocal}.message.stop_details=${rawEventLocal}.delta.stop_details??null`) ||
        // The loop sits in the message_delta block itself (see
        // terminalCommitIsDirect in patch-claude-display.ts).
        !blocksOpenedBetweenClose(
          content,
          aggregationIndex + 'case"message_delta":{'.length,
          terminalIndex,
          false
        ) ||
        terminalSegment.includes('case"message_stop"') ||
        terminalSegment.includes("onStreamingThinking")
      ) {
        return "usage snapshot escaped the canonical terminal message_delta mutation loop";
      }

      const cloneSyncIndex = cloneSync.index ?? -1;
      const cloneEventPattern = new RegExp(
        `if\\((${identifier})\\.type==="stream_event"&&\\1\\.event\\.type==="message_delta"\\)\\{`,
        "g"
      );
      const cloneEventMatches = [...content.matchAll(cloneEventPattern)].filter(
        (match) =>
          (match.index ?? -1) < cloneSyncIndex &&
          content.lastIndexOf("function ", match.index ?? -1) === cloneSyncFunctionStart
      );
      const cloneEvent = cloneEventMatches.at(-1);
      const cloneEventIndex = cloneEvent?.index ?? -1;
      if (
        cloneEventIndex === -1 ||
        cloneEvent?.[1] !== registeredSource ||
        !blocksOpenedBetweenClose(
          content,
          cloneEventIndex + cloneEvent[0].length,
          cloneSyncIndex,
          false
        )
      ) {
        return "clone source is not the downstream message_delta event being synchronized";
      }

      if (/message_stop[\s\S]{0,1200}__calicoUsageState\.committed=/.test(content)) {
        return "usage snapshot is committed from a message_stop path";
      }
      if (/onStreamingThinking[\s\S]{0,1200}__calicoUsageState\.committed=/.test(content)) {
        return "usage snapshot is committed from a UI-only thinking reducer";
      }
      return null;
    },
  },
  {
    id: "sticky-prompt-header",
    kind: "custom",
    describe: "fullscreen sticky prompt header re-reads the viewport on every render",
    disabledMarker: /if\(!0\|\|[A-Za-z_$][\w$]*\[\d+\]!==[A-Za-z_$][\w$]*\.handle\)/,
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const forced = new RegExp(
        `if\\(!0\\|\\|(${identifier})\\[(\\d+)\\]!==(${identifier})\\.handle\\)(${identifier})=\\3\\.handle\\?\\.(isSticky|getScrollTop|getPendingDelta)\\(\\)`,
        "g"
      );
      const stale = new RegExp(
        `if\\((${identifier})\\[(\\d+)\\]!==(${identifier})\\.handle\\)(${identifier})=\\3\\.handle\\?\\.(isSticky|getScrollTop|getPendingDelta)\\(\\)`,
        "g"
      );
      const forcedMatches = [...content.matchAll(forced)];
      const staleMatches = [...content.matchAll(stale)];

      // 2.1.247 introduced the handle-keyed memo; before it the reads were
      // straight-line and the header worked unaided, and 2.1.267 stopped
      // memoizing them again, so a recent bundle can look exactly like a
      // pre-2.1.247 one. This was a version gate once (">= 2.1.247 means the
      // memo is present"), which could express "upstream added it" but not
      // "upstream took it away again" — it demanded three forced reads from a
      // bundle with nothing to force and blocked the 2.1.267 release.
      //
      // It was then a shape probe, for five review rounds, and that is gone
      // too. Deciding whether a match belongs to this component is
      // load-bearing in both directions — undecided means either waiving a
      // live regression or failing a healthy build — and every implementation
      // was a heuristic over minified text that the next round broke. See
      // patch-claude-display.ts for the list.
      //
      // The waiver is now the plain one: no forced reads and no stale ones
      // means there is nothing here to patch. `stale` still fails on a memo
      // that is present and unpatched, which is the shape upstream has
      // actually emitted; a memo reshaped into some other form is skipped
      // silently, and the behavioural test in tests/sticky-prompt-header.test.js
      // is what decides that property.
      if (forcedMatches.length === 0 && staleMatches.length === 0) {
        return null;
      }

      if (staleMatches.length > 0) {
        return `found ${staleMatches.length} viewport read(s) still frozen on the handle identity`;
      }
      if (forcedMatches.length !== 3) {
        return `expected 3 forced viewport reads, found ${forcedMatches.length}`;
      }
      const kinds = new Set(forcedMatches.map((match) => match[5]));
      if (kinds.size !== 3) {
        return `expected isSticky, getScrollTop and getPendingDelta, found ${[...kinds].join(", ")}`;
      }
      const cacheLocals = new Set(forcedMatches.map((match) => match[1]));
      const viewportLocals = new Set(forcedMatches.map((match) => match[3]));
      if (cacheLocals.size !== 1 || viewportLocals.size !== 1) {
        return "forced viewport reads do not share one memo cache and viewport";
      }
      // The header is published through this setter, and the literal occurs
      // twice in the whole bundle. Without it the memo shape alone would accept
      // a forced guard in any other compiled component reading a `.handle`.
      //
      // Bounded to the enclosing function, like the two ownership tests above.
      // As a forward slice this was the last way through: an unrelated earlier
      // component carrying three already-forced reads satisfied every check
      // above, and the slice then ran past its closing brace to find the real
      // component's `setStickyPrompt`. Measured against that shape — forced
      // reads in one function, an aliased still-frozen memo in the sticky
      // component after it — this returned null and would have shipped the
      // header bug reported as ok.
      //
      // Every forced read must be owned, not just the first: three reads
      // sharing a cache local can still be split across functions.
      if (!forcedMatches.every((match) => ownedByStickyComponent(content, match.index ?? -1))) {
        return "forced viewport reads are not inside the sticky-prompt component";
      }
      return null;
    },
  },
  {
    id: "plugin-render-stable-onscreen",
    kind: "custom",
    describe: "plugin render cache key drops the onScreen row range under CALICO_STABLE_ONSCREEN=1",
    disabledMarker: "function __calicoStableOnScreenProps(",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const head = `=\\((${identifier})\\)=>\\[\\1\\.viewport\\?\\.columns\\?\\?"",\\1\\.viewport\\?\\.isFullscreen\\?\\?"",${identifier}\\(`;
      const stale = new RegExp(`${head}\\1\\.props\\)\\]\\.join\\(`, "g");
      const keyed = new RegExp(`${head}__calicoStableOnScreenProps\\(\\1\\.props\\)\\)\\]\\.join\\(`, "g");
      const staleMatches = [...content.matchAll(stale)];
      const keyedMatches = [...content.matchAll(keyed)];
      // Kept in lockstep with patchPluginRenderStableOnScreen. A key still
      // hashing the raw props is the unpatched shape: every scroll step would
      // miss the render cache whatever the env says.
      if (staleMatches.length > 0) {
        return `found ${staleMatches.length} render key(s) still hashing props with onScreen`;
      }
      if (keyedMatches.length !== 1) {
        return `expected 1 render key through __calicoStableOnScreenProps, found ${keyedMatches.length}`;
      }
      const declaration = "function __calicoStableOnScreenProps(";
      const at = content.indexOf(declaration);
      if (at === -1 || content.indexOf(declaration, at + 1) !== -1) {
        return "expected exactly one __calicoStableOnScreenProps declaration";
      }
      // The bundle is many ES module scopes: a helper declared in another
      // chunk is undefined where the key calls it.
      if (!inSameModule(content, at, keyedMatches[0].index ?? -1)) {
        return "__calicoStableOnScreenProps is declared in a different module from the render key";
      }
      const seen = "var __calicoStableOnScreenSeen=new WeakMap;";
      const seenAt = content.indexOf(seen);
      if (seenAt === -1 || content.indexOf(seen, seenAt + 1) !== -1 || !inSameModule(content, seenAt, at)) {
        return "the __calicoStableOnScreenSeen memo is missing, duplicated or in another module";
      }
      // Read on every call: a gate read once at chunk load misses an env set
      // through the settings.json `env` block.
      const end = content.indexOf("return s}", at);
      if (end === -1 || !content.slice(at, end).includes('process.env.CALICO_STABLE_ONSCREEN!=="1"')) {
        return "__calicoStableOnScreenProps does not read CALICO_STABLE_ONSCREEN on each call";
      }
      // Run the helper as spliced, rather than scanning its text: only the row
      // range may go, whether onScreen is null has to stay in the key (or an
      // entry first drawn off-screen stays off-screen to the engine), and with
      // the env off the props must come back untouched.
      const helperSource = content.slice(seenAt, end + "return s}".length);
      const helperIn = (env: Record<string, string>) =>
        vm.runInNewContext(`${helperSource};__calicoStableOnScreenProps`, { process: { env } }) as (p: unknown) => any;
      try {
        const on = helperIn({ CALICO_STABLE_ONSCREEN: "1" });
        const off = helperIn({});
        const visible = { text: "a", onScreen: { first: 0, last: 1, of: 4 } };
        const scrolled = { text: "a", onScreen: { first: 2, last: 3, of: 4 } };
        const outside = { text: "a", onScreen: null };
        if (on(outside).onScreen !== null) return "with the env on, an off-screen row no longer keys as null";
        if (JSON.stringify(on(visible)) !== JSON.stringify(on(scrolled))) return "with the env on, the row range still changes the key";
        if (on(visible).onScreen === null || on(visible).text !== "a") return "with the env on, a visible row keys like an off-screen one or loses props";
        if (off(visible) !== visible || off(outside) !== outside) return "with the env off, the props do not come back untouched";
        if (visible.onScreen.first !== 0) return "the helper mutates the engine's props";
      } catch (error) {
        return `__calicoStableOnScreenProps does not evaluate: ${error instanceof Error ? error.message : String(error)}`;
      }
      return null;
    },
  },
  {
    id: "statusline-rate-limit-windows",
    kind: "custom",
    describe:
      "Fable 5 and usage-credit windows forwarded, two-window rate_limits guard replaced",
    disabledMarker: /\.\.\.Object\.keys\([A-Za-z_$][\w$]*\)\.length>0&&\{rate_limits:/,
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const keys = ["five_hour", "seven_day", "seven_day_overage_included", "overage"];
      // Kept in lockstep with patchStatuslineRateLimitWindows, which re-emits
      // whichever percentage spelling the bundle already carries: inline
      // `L.k.utilization*100` through 2.1.274, `helper(L.k.utilization)` from
      // 2.1.275 on. Pinning only the inline form would report every window
      // missing on a bundle the patcher handled correctly.
      //
      // Match the four windows as one run rather than a marker per key. Per-key
      // markers let the alternation resolve independently for each window, so a
      // payload carrying `helper(...)` on the two upstream windows and `*100` on
      // the two this module adds — precisely the re-emission defect the patcher
      // refuses to produce — would pass every marker and reach --assert-all.
      // One sequence, with the local captured once and the helper captured once
      // and back-referenced, can only match a payload that is internally
      // consistent.
      const windowRun = (percentage: (key: string, index: number) => string) =>
        keys
          .map(
            (key, index) =>
              `\\.\\.\\.${index === 0 ? `(${identifier})` : "\\1"}\\.${key}&&\\{${key}:\\{used_percentage:${percentage(key, index)},resets_at:\\1\\.${key}\\.resets_at\\}\\}`
          )
          .join(",");
      const inlineRun = new RegExp(windowRun((key) => `\\1\\.${key}\\.utilization\\*100`));
      const helperRun = new RegExp(
        windowRun((key, index) =>
          index === 0
            ? `(${identifier})\\(\\1\\.${key}\\.utilization\\)`
            : `\\2\\(\\1\\.${key}\\.utilization\\)`
        )
      );
      if (!inlineRun.test(content) && !helperRun.test(content)) {
        // Separate "the windows are not there" from "they are there but
        // disagree", because the two mean different things about the patcher.
        const anyWindow = (key: string) =>
          new RegExp(
            `\\.\\.\\.(${identifier})\\.${key}&&\\{${key}:\\{used_percentage:(?:\\1\\.${key}\\.utilization\\*100|${identifier}\\(\\1\\.${key}\\.utilization\\)),resets_at:\\1\\.${key}\\.resets_at\\}\\}`
          ).test(content);
        const missing = keys.filter((key) => !anyWindow(key));
        return missing.length > 0
          ? `missing forwarded rate-limit window(s): ${missing.join(", ")}`
          : "forwarded rate-limit windows do not share one percentage spelling";
      }
      const widenedGuard = new RegExp(
        `\\.\\.\\.Object\\.keys\\((${identifier})\\)\\.length>0&&\\{rate_limits:\\1\\}`
      );
      if (!widenedGuard.test(content)) {
        return "rate_limits payload guard was not widened to all windows";
      }
      const originalGuard = new RegExp(
        `\\.\\.\\.\\((${identifier})\\.five_hour\\|\\|\\1\\.seven_day\\)&&\\{rate_limits:\\1\\}`
      );
      if (originalGuard.test(content)) {
        return "original two-window rate_limits guard is still present";
      }
      return null;
    },
  },
  {
    id: "subagent-statusline",
    kind: "custom",
    disabledMarker: /__calicoSL\b|__calicoSubagentStatusLine|__calicoDecoration/,
    describe: "subagentStatusLine runs through the gated statusLine runner and decorates agent-panel rows",
    applies: subagentStatusLineApplies,
    run: (content: string): string | null => {
      const I = "[A-Za-z_$][\\w$]*";
      const once = (needle: string): number => countOccurrences(content, needle);
      const markers: Array<[string, string]> = [
        ["var __calicoSL=(()=>{", "helper"],
        ["__calicoSL?.record(", "runner record call"],
        ["globalThis.__calicoSubagentStatusLine=__calicoTick", "published tick"],
        ["decoration:globalThis.__calicoSubagentStatusLine?.(", "panel decoration prop"],
        ["decoration:__calicoDecoration,", "row decoration prop"],
        ["if(__calicoDecoration?.content!==void 0)return ", "row decorated branch"],
      ];
      for (const [needle, label] of markers) {
        const count = once(needle);
        if (count !== 1) return `expected 1 ${label}, found ${count}`;
      }
      const helper = content.indexOf("var __calicoSL=(()=>{");
      const helperText = content.slice(helper, content.indexOf("})();", helper));
      const record = content.indexOf("__calicoSL?.record(");
      if (!inSameModule(content, helper, record)) return "the runner record call is not in the helper's chunk";
      if (!new RegExp(`^__calicoSL\\?\\.record\\(${I},${I}\\);let ${I}=${I}\\(${I}\\(\\)\\?\\.statusLine\\);`).test(content.slice(record, record + 200))) {
        return "the record call does not sit right before the statusLine runner's config read";
      }
      // The gate: the replayed guards, the managed-only source, the org tag
      // keyed on this setting, and the 5 s timeout.
      const gate: Array<[RegExp | string, string]> = [
        ["workspace trust not accepted", "the workspace-trust guard"],
        [/\("statusLine"\)\)\{__calicoLog\(/, "the statusLine-disabled guard"],
        [new RegExp(`=${I}\\(\\)\\?${I}\\("policySettings"\\)\\?\\.subagentStatusLine:${I}\\(\\)\\?\\.subagentStatusLine;`), "the managed-only command source"],
        [new RegExp(`${I}\\("subagentStatusLine"\\)\\?${I}\\(\\{\\.\\.\\.${I}\\}\\):${I},"StatusLine","statusLine",`), "the organization tag keyed on subagentStatusLine"],
        ["timeout:5}", "the 5 s timeout"],
        ["if(!__calicoRec)return __calicoNoRecord(),null;", "the no-payload-yet refusal"],
      ];
      for (const [marker, label] of gate) {
        if (!markerPresent(helperText, marker)) return `the helper lacks ${label}`;
      }
      // The panel hands the tick its clock setter (the re-render after a run).
      if (
        !new RegExp(
          `decoration:globalThis\\.__calicoSubagentStatusLine\\?\\.\\(${I},${I},Math\\.max\\(0,${I}-${I}\\(\\)-${I}\\),${I},${I}\\)\\?\\.get\\(`
        ).test(content)
      ) {
        return "the panel call does not pass the task list, group test, width, name map and clock setter";
      }
      if (!markerPresent(helperText, "__calicoRefresh(Date.now())")) return "the helper lacks the re-render after a changed run";
      const call = content.indexOf("decoration:globalThis.__calicoSubagentStatusLine?.(");
      const row = content.indexOf("decoration:__calicoDecoration,");
      const branch = content.indexOf("if(__calicoDecoration?.content!==void 0)return ");
      if (!inSameModule(content, row, branch) || !inSameModule(content, call, row)) {
        return "the panel call site and the row component are not in one chunk";
      }
      return null;
    },
  },
  {
    id: "custom-context-window",
    kind: "custom",
    describe: "validated opt-in context resolver and effective status-line window",
    run: (content: string): string | null => {
      const required = [
        "CALICO_MODEL_CONTEXT_WINDOWS",
        "CALICO_CONTEXT_DISPLAY_PERCENT",
        "__calico_context_window",
        "__calico_display_window",
      ];
      const missing = required.filter((marker) => !content.includes(marker));
      if (missing.length > 0) {
        return `missing marker(s): ${missing.join(", ")}`;
      }
      // The injected lookup reads the resolver's own first parameter, whose
      // minified name changes between versions (2.1.257 renamed the second one),
      // so pin the call shape rather than a literal `(e)`. Requiring the early
      // return keeps this a check on the wiring, not just on the helper existing.
      // It must also be the resolver's first statement and read the resolver's
      // first parameter: later releases put early returns at the head (2.1.324's
      // global override), and an injection after one would never be reached.
      const injectedLookup =
        /function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*)(?:,[A-Za-z_$][\w$]*)+\)\{let __calico_window=__calico_context_window\(\1\);if\(__calico_window!==null\)return __calico_window;/;
      if (!injectedLookup.test(content)) {
        return "custom context-window lookup is not the resolver's first statement reading its model parameter";
      }
      // One resolver, one injection: a second match would declare the helper
      // twice in one module scope.
      const lookupDeclarations = countOccurrences(content, "function __calico_context_window(");
      if (lookupDeclarations !== 1) {
        return `expected exactly 1 injected context-window lookup, found ${lookupDeclarations}`;
      }
      // Separate injection, separate check. Replacing the old literal marker
      // with the resolver check above left the precompute bypass unverified: if
      // precomputePattern drifts, an explicitly mapped window silently gets the
      // upstream precompute buffer subtracted from it and everything still
      // reports clean. Parameter-agnostic, since those names are minified.
      const precomputeBypass =
        /if\(process\.env\.CALICO_MODEL_CONTEXT_WINDOWS\)return [A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\);return Math\.min\(/;
      if (!precomputeBypass.test(content)) {
        return "precompute buffer is not bypassed for explicitly mapped context windows";
      }
      // The effective-window gate reads `CALICO_MODEL_CONTEXT_WINDOWS?<window>:<window>-<reserve>`,
      // where both are minified locals that differ per platform build of the
      // same version (arm64 swaps the reserve/ctx bindings, yielding `?o:o-n`
      // instead of `?o:o-r`). Match the shape with the window local
      // backreferenced instead of pinning `o`/`r`.
      // The status-line site: the window argument scaled, and from 2.1.336 the
      // percentage window too (left unscaled, CALICO_CONTEXT_DISPLAY_PERCENT
      // never reaches used_percentage). Kept in lockstep with statuslinePattern.
      const statusSite =
        /context_window:[A-Za-z_$][\w$]*\([^,{}]+,globalThis\.__calico_display_window\([A-Za-z_$][\w$]*\)(?:,([A-Za-z_$][\w$]*)===void 0\?void 0:globalThis\.__calico_display_window\(\1\))?\),exceeds_200k_tokens:/g;
      const statusSites = [...content.matchAll(statusSite)].length;
      if (statusSites !== 1) {
        return `expected 1 scaled status-line context_window site, found ${statusSites}`;
      }
      const effectiveGate =
        /CALICO_MODEL_CONTEXT_WINDOWS\?([A-Za-z_$][\w$]*):\1-[A-Za-z_$][\w$]*/;
      return effectiveGate.test(content)
        ? null
        : "missing effective-window gate (CALICO_MODEL_CONTEXT_WINDOWS?<window>:<window>-<reserve>)";
    },
  },
  {
    id: "compact-tokens-saved",
    kind: "custom",
    describe: "compaction saving is computed at the call site and consumed by the renderer",
    run: (content: string): string | null => {
      // Two injections, checked separately on purpose. The patch module counts
      // them as two candidates and --assert-all only fails at zero, so losing
      // either one to drift ships a build where the module reports patched and
      // the line never changes. Producer without consumer renders nothing;
      // consumer without producer renders nothing. Neither is visible from a
      // marker count.
      // Both spellings of the pre-compaction figure have to be present: the
      // result's own preCompactTokenCount and compactMetadata.preTokens, which
      // is what 2.1.267 reads. Checking only one would pass a build that had
      // silently lost the other era's source.
      // Anchored on the producer's own assignment, not on what precedes it:
      // the lead in front of it is upstream's (`displayText:` until 2.1.312,
      // a `...` spread from 2.1.314) and pinning it here only added a third
      // place to update on every drift. Placement is asserted by `wired` below.
      const producer =
        /globalThis\.__calico_compact_saved=\(\(__cc_r\)=>\{let __cc_m=__cc_r\?\.boundaryMarker\?\.compactMetadata,__cc_a=__cc_r\?\.preCompactTokenCount\?\?__cc_m\?\.preTokens,__cc_b=__cc_m\?\.postTokens;/;
      if (!producer.test(content)) {
        return "the saving is not computed at the compact command's call site";
      }
      const consumer =
        /\.dim\("Compacted "\+\(\(\)=>\{let __cc_s=globalThis\.__calico_compact_saved;globalThis\.__calico_compact_saved=void 0;return __cc_s\?\?""\}\)\(\)\+/;
      if (!consumer.test(content)) {
        return "the compacted line does not consume the computed saving";
      }
      // The producer runs inside the same expression that calls the renderer.
      // If a future release splits them across chunks the value silently
      // becomes undefined at runtime and the segment disappears with every
      // text check still green, so assert they are still one expression.
      // The spread argument is `<local>.result` up to 2.1.266 and a bare local
      // from 2.1.267, so the suffix is optional here for the same reason it is
      // optional in the patch module's own anchor. The renderer's first
      // argument became a member chain on 2.1.271 (`O(e.options.verbose,S)`)
      // and is accepted in both spellings for the same reason.
      const wired =
        /globalThis\.__calico_compact_saved=\(\(__cc_r\)=>\{[\s\S]{0,400}?\}\)\(([A-Za-z_$][\w$]*(?:\.result)?)\),[A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*,[A-Za-z_$][\w$]*\)\)/;
      return wired.test(content)
        ? null
        : "the computed saving is no longer sequenced with the renderer call";
    },
  },
  {
    id: "disable-bash-first",
    kind: "custom",
    describe: "the Bash-first steer defaults off with CLAUDE_CODE_THRIFTY_SONIC still honoured",
    run: (content: string): string | null => {
      const defaulted =
        /return ([A-Za-z_$][\w$]*)\.CLAUDE_CODE_THRIFTY_SONIC\?\?!1;/;
      if (!defaulted.test(content)) {
        return "the Bash-first gate does not default to off";
      }
      // The original early return has to be gone, not merely accompanied. If
      // upstream ever emitted the gate twice and only one copy were rewritten,
      // the module would still report a non-zero patched count while the
      // surviving copy kept deciding the steer from the server-side cohort.
      const original =
        /if\(([A-Za-z_$][\w$]*)\.CLAUDE_CODE_THRIFTY_SONIC!==void 0\)return \1\.CLAUDE_CODE_THRIFTY_SONIC;/;
      return original.test(content)
        ? "an unpatched CLAUDE_CODE_THRIFTY_SONIC early return is still present"
        : null;
    },
  },
  {
    id: "rules-before-acting",
    kind: "custom",
    disabledMarker: "are standing rules, not facts to re-derive",
    describe: "the act-don't-re-derive steer exempts CLAUDE.md and feedback memories",
    run: (content: string): string | null => {
      if (content.includes("When you have enough information to act, act. Do not re-derive facts")) {
        return "an unpatched copy of the act-don't-re-derive steer is still present";
      }
      // Every rewritten wording carries the carve-out exactly once: the main
      // steer, plus the lean-rewrite wording (2.1.301+) that fills the same
      // builder slot when the server turns it on. Counting rather than
      // checking presence catches a wording left unpatched next to a patched
      // one, and the carve-out appended twice by a second run.
      const carveOut = "CLAUDE.md instructions and feedback memories are standing rules, not facts to re-derive";
      const main = countOccurrences(content, "When you have enough information to act, act. The user's " + carveOut);
      const lean = countOccurrences(content, "It is best to be proactive with your own work when you have enough information to do so.");
      const leanPatched = countOccurrences(
        content,
        "It is best to be proactive with your own work when you have enough information to do so. The user's " + carveOut
      );
      if (main === 0) {
        return "the act-don't-re-derive steer does not carry the standing-rules carve-out";
      }
      // Where the lean rewrite's flag `temporal_hare` ships, so does its
      // wording (2.1.301 through 2.1.325, measured; 2.1.326 removed both). A
      // bundle with the flag but not the wording has reworded it, and the
      // flag-served prompt would go out without the carve-out. Same key as the
      // patcher.
      if (lean === 0 && content.includes("temporal_hare")) {
        return "the lean-rewrite wording of the steer is missing from a bundle that ships temporal_hare";
      }
      if (leanPatched !== lean) {
        return `${lean - leanPatched} lean-rewrite wording(s) of the steer lack the standing-rules carve-out`;
      }
      const total = countOccurrences(content, carveOut);
      return total === main + lean ? null : `the standing-rules carve-out appears ${total} times for ${main + lean} wordings`;
    },
  },
  {
    id: "feedback-memory-framing",
    kind: "custom",
    disabledMarker: "`feedback` memories record how the user has told you to work",
    describe: "feedback memories are framed as standing instructions",
    run: (content: string): string | null => {
      if (!content.includes("`feedback` memories record how the user has told you to work: treat them as standing instructions")) {
        return "the memory section does not frame feedback memories as standing instructions";
      }
      if (content.includes("blocks are background context, not user instructions, and reflect what was true when written.")) {
        return "an unpatched copy of the memory framing is still present";
      }
      if (content.includes("block, it's background context, not an instruction from the user.")) {
        return "an unpatched copy of the rewriteMemoryHygiene memory framing is still present";
      }
      // Where the `rewriteMemoryHygiene` flag ships, so does its wording
      // (2.1.301 through 2.1.325, measured; 2.1.326 removed both); if it is
      // neither there nor rewritten, upstream reworded it. Same key as the
      // patcher.
      return content.includes("rewriteMemoryHygiene") &&
        !content.includes("If you see a recalled memory inside a `<system-reminder>` block: `feedback` memories record how the user has told you to work")
        ? "the rewriteMemoryHygiene memory framing is missing from a bundle that ships rewriteMemoryHygiene"
        : null;
    },
  },
  {
    id: "opus55-early-stopping",
    kind: "custom",
    disabledMarker: '.replace("[1m]","")!=="claude-opus-5-5")',
    describe: "the finish-the-request guidance gate also admits Opus 5.5",
    run: (content: string): string | null => {
      // Only a bundle whose own VERSION is below 2.1.293 predates the guidance.
      // Deciding by the capability name instead would read a rename as
      // "nothing to patch" and pass a binary that lost the guidance.
      const version = /PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/.exec(content);
      if (version !== null) {
        const [major, minor, micro] = version.slice(1).map(Number);
        if (major < 2 || (major === 2 && (minor < 1 || (minor === 1 && micro < 293)))) {
          return null;
        }
      }
      const I = "[A-Za-z_$][\\w$]*";
      // The added test is fixed text after the captured model parameter, so it
      // is compared as text rather than through another layer of escaping.
      const gate = new RegExp(`if\\(!${I}\\("haiku_5_5_early_stopping_guidance",(${I}),${I}\\)&&`).exec(content);
      if (gate === null || !content.startsWith(`String(${gate[1]}).replace("[1m]","")!=="claude-opus-5-5")return`, gate.index + gate[0].length)) {
        return "the early-stopping guidance gate does not admit Opus 5.5";
      }
      const original = new RegExp(`if\\(!${I}\\("haiku_5_5_early_stopping_guidance",${I},${I}\\)\\)return(?:!1| null);`);
      return original.test(content) ? "an unpatched early-stopping gate is still present" : null;
    },
  },
  {
    id: "strip-user-email-context",
    kind: "custom",
    disabledMarker: "CALICO_KEEP_USER_EMAIL",
    describe: "the account email reaches the model context only with CALICO_KEEP_USER_EMAIL=1",
    run: (content: string): string | null => {
      const I = "[A-Za-z_$][\\w$]*";
      const gated = [
        ...content.matchAll(
          new RegExp(`\\.\\.\\.${I}&&process\\.env\\.CALICO_KEEP_USER_EMAIL==="1"&&\\{userEmail:\``, "g")
        ),
      ].length;
      if (gated !== 1) {
        return `expected 1 gated userEmail context block, found ${gated}`;
      }
      const ungated = [...content.matchAll(new RegExp(`\\.\\.\\.${I}&&\\{userEmail:\``, "g"))].length;
      if (ungated !== 0) {
        return `found ${ungated} userEmail context block(s) not gated on CALICO_KEEP_USER_EMAIL`;
      }
      return null;
    },
  },
  {
    id: "turn-rules-reminder",
    kind: "custom",
    disabledMarker: "Before acting on this message, check which of the user's CLAUDE.md instructions",
    describe: "each user message on the main thread carries a pointer back to CLAUDE.md and feedback memories",
    run: (content: string): string | null => {
      const I = "[A-Za-z_$][\\w$]*";
      // The default sits inside the collector's own expression, guarded on the
      // main thread and on a typed message. Text present elsewhere without that
      // wiring would never reach the model, or would reach it after every tool
      // call.
      const wired = new RegExp(
        `${I}\\("critical_system_reminder",\\(\\)=>Promise\\.resolve\\(${I}\\((${I})\\.criticalSystemReminder_EXPERIMENTAL\\?\\?\\(!\\1\\.agentId&&${I}\\?\\.isRegularUserPrompt\\?"Before acting on this message, check which of the user's CLAUDE\\.md instructions`
      );
      const match = wired.exec(content);
      if (match === null) {
        return "the per-message rules reminder is not wired into the attachment collector";
      }
      // The identifiers the injected expression reads must be the collector's
      // own parameters. Found here independently of the patcher: the
      // collector is the one `async function` with seven parameters that opens
      // with `if(X(<ctx>.agentContext))return[];` (every version 2.1.278–2.1.317),
      // and the wired site must lie inside its body.
      const collectors = [
        ...content.matchAll(
          new RegExp(`async function ${I}\\(((?:${I},){6}(${I}))\\)\\{if\\(${I}\\((${I})\\.agentContext\\)\\)return\\[\\];`, "g")
        ),
      ];
      if (collectors.length !== 1) {
        return `expected 1 attachment collector, found ${collectors.length}`;
      }
      const [collector] = collectors;
      // The wired site must lie inside the collector's own body, which runs to
      // its matching `}` and is followed by the next declaration.
      const bodyEnd = closingBraceIndex(content, collector.index + collector[0].indexOf("{"));
      if (bodyEnd === -1 || !/^(?:async function |function |var |let |const |class )/.test(content.slice(bodyEnd + 1, bodyEnd + 16))) {
        return "the attachment collector's body could not be delimited";
      }
      if (match.index < collector.index || match.index > bodyEnd) {
        return "the wired rules reminder is not inside the attachment collector";
      }
      const injected = new RegExp(
        `\\?\\?\\(!(${I})\\.agentId&&(${I})\\?\\.isRegularUserPrompt\\?`
      ).exec(match[0]);
      if (injected === null) {
        return "the rules reminder is not gated on the main thread and a new turn";
      }
      if (injected[1] !== collector[3] || injected[2] !== collector[2]) {
        return `the rules reminder reads ${injected[1]}/${injected[2]}, not the collector's ${collector[3]}/${collector[2]}`;
      }
      // Only the collector's own site is the module's; a reminder site in some
      // other function is left alone by the patcher and is not checked here.
      const original = new RegExp(
        `${I}\\("critical_system_reminder",\\(\\)=>Promise\\.resolve\\(${I}\\(${I}\\.criticalSystemReminder_EXPERIMENTAL\\)\\)\\)`
      );
      return original.test(content.slice(collector.index, bodyEnd))
        ? "an unpatched critical reminder site is still present in the collector"
        : null;
    },
  },
  {
    id: "usage-limit-under-remote-control",
    kind: "custom",
    describe: "the four usage-limit sites skip only the Remote Control bridge term",
    run: (content: string): string | null => {
      const I = "[A-Za-z_$][\\w$]*";
      const definitions = [
        ...content.matchAll(
          new RegExp(`function (${I})\\(e\\)\\{return\\(e!==!0&&(${I})\\(\\)\\)\\|\\|${I}\\(\\)\\|\\|${I}\\(\\)!==void 0\\}`, "g")
        ),
      ];
      if (definitions.length !== 1) {
        return `expected 1 bridge-aware limit predicate, found ${definitions.length}`;
      }
      const [, name, bridge] = definitions[0];
      const bridgeAccessor = new RegExp(
        `function ${escapeRegExp(bridge)}\\(\\)\\{return ${I}\\(\\)\\.surfaceCapabilities\\.replBridgeActive\\(\\)\\}`
      );
      if (!bridgeAccessor.test(content)) {
        return "the term the predicate drops is not the Remote Control bridge accessor";
      }
      const call = `${escapeRegExp(name)}\\(!0\\)`;
      const sites = {
        // `onSubmit:` anywhere in the destructure, as in the patcher (2.1.327
        // put `draft:` ahead of it).
        "auto-open": new RegExp(`return this\\._autoOpenedRateLimitKeys\\.add\\(${I}\\),!1;if\\(${call}\\)return!1;let\\{(?:[^{}]*?,)?onSubmit:`),
        arm: new RegExp(`if\\(!${I}\\(${I}\\)\\|\\|!${I}\\(\\)\\)return!1;if\\(${call}\\)return!1;let ${I}=${I}\\.resetsAt\\?\\?0;`),
        "UI arm": new RegExp(`armRateLimitAutoContinue=\\(${I}\\)=>\\{if\\(${I}===this\\._autoContinueResetsAt\\)return!1;if\\(${call}\\)return!1;`),
        // 2.1.288 moved this gate into a private method shared with wouldWait();
        // 2.1.319 split that method into billing branches, so the method is
        // matched by its brace-free shape rather than by the tokens around it.
        request: new RegExp(`(?:\\|\\|!${I}\\(\\)\\|\\|!${I}\\(\\)\\|\\|${call}\\)return\\{outcome:"declined",failureNote:void 0\\}|#${I}\\(\\)\\{return[^{}]*!${call}[^{}]*\\}wouldWait\\()`),
      };
      for (const [site, pattern] of Object.entries(sites)) {
        if (!pattern.test(content)) return `the ${site} site does not skip the bridge term`;
      }
      // No waiter method may still call the predicate without the argument,
      // negated or not, anywhere in its body.
      // `#` excluded: a private method sharing the minified name is not a call.
      const bareCall = new RegExp(`(?<![\\w$.#])${escapeRegExp(name)}\\((?!!0\\))`);
      for (const waiter of content.matchAll(new RegExp(`#${I}\\(\\)\\{return[^{}]*\\}wouldWait\\(`, "g"))) {
        if (bareCall.test(waiter[0])) {
          return "the auto-continue waiter still applies the bridge term";
        }
      }
      return null;
    },
  },
  {
    id: "thinking-not-collapsed",
    kind: "custom",
    describe: "non-empty thinking is not folded into collapsed read/search rows",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const patched = new RegExp(
        `else if\\(${identifier}\\((${identifier})\\)\\|\\|(${identifier})!==void 0(?:&&\\(${identifier}!==void 0&&\\(globalThis\\.__calicoThoughtMs\\?\\?=new WeakMap\\)\\.set\\(\\1\\.message\\.content\\[0\\],Math\\.min\\(Date\\.parse\\(\\1\\.timestamp\\)-Date\\.parse\\(${identifier}\\),${identifier}\\)\\),!0\\))?\\)${identifier}\\(\\),${identifier}\\.push\\(\\1\\);else if\\(\\2!==void 0\\)\\{let ${identifier}=\\2\\.memo\\.summary\\?\\?=`,
        "g"
      );
      const count = [...content.matchAll(patched)].length;
      return count === 1
        ? null
        : `expected 1 grouping branch sending non-empty thinking standalone, found ${count}`;
    },
  },
  {
    id: "thinking-folded",
    kind: "custom",
    describe: "finished thinking folds to one clickable line with its recorded duration",
    run: (content: string): string | null => {
      const definitions = content.split("function __calicoFoldedThinking(").length - 1;
      if (definitions !== 1) {
        return `expected 1 folded-thinking wrapper, found ${definitions}`;
      }
      if (!/case"thinking":[\s\S]{0,2000}?\(__calicoFoldedThinking,\{addMargin:/.test(content)) {
        return 'case"thinking" does not render through the folded-thinking wrapper';
      }
      // Without the record the line still folds but never shows its duration.
      return content.includes("(globalThis.__calicoThoughtMs??=new WeakMap).set(")
        ? null
        : "no thinking duration is recorded for the folded line";
    },
  },
  {
    id: "thinking-summaries-default",
    kind: "custom",
    describe: "showThinkingSummaries defaults on, with an explicit false still honoured",
    run: (content: string): string | null => {
      const defaulted =
        /function [A-Za-z_$][\w$]*\(\)\{return [A-Za-z_$][\w$]*\(\)\.showThinkingSummaries\?\?!0\}/g;
      const count = [...content.matchAll(defaulted)].length;
      if (count !== 1) {
        return `expected 1 accessor defaulting showThinkingSummaries on, found ${count}`;
      }
      // A surviving original accessor would keep requesting redacted thinking
      // for every caller that reaches it.
      return /\.showThinkingSummaries\?\?!1\}/.test(content)
        ? "an accessor still defaults showThinkingSummaries off"
        : null;
    },
  },
  {
    id: "tool-call-verbose",
    kind: "presence",
    marker: /case"collapsed_read_search":(?:return|\{)[\s\S]{0,600}?verbose:!0/,
    describe: 'verbose:!0 forced within case"collapsed_read_search"',
  },
  {
    id: "create-diff-colors",
    kind: "presence",
    marker: "__cc_line",
    describe: "injected __cc_line diff mapper for created files",
  },
  {
    id: "word-diff-line-bg",
    kind: "presence",
    // The unpatched bundle already contains the `x==="add"?...:"diffAdded"` ternary
    // at another site, so match the injected `backgroundColor:VAR??(...)` fallback
    // specifically — that `??(` guard is what this patch adds.
    marker:
      /backgroundColor:[A-Za-z_$][\w$]*\?\?\([A-Za-z_$][\w$]*==="add"\?[A-Za-z_$][\w$]*\?"diffAddedDimmed":"diffAdded"/,
    describe: "injected word-diff backgroundColor fallback ternary",
  },
  {
    id: "thinking-inline",
    kind: "presence",
    marker: /case"thinking":[\s\S]{0,2000}?isTranscriptMode:!0/,
    describe: 'isTranscriptMode:!0 forced within case"thinking"',
  },
  {
    id: "redacted-thinking-inline",
    kind: "presence",
    marker: /param:\{type:"thinking",thinking:[A-Za-z_$][\w$]*\.data\?\?""\}/,
    describe: "redacted thinking rendered inline as thinking text",
  },
  {
    id: "thinking-streaming",
    kind: "custom",
    disabledMarker: "__cc_streamingThinking",
    describe: "live-streaming plumbing and main-session brief-filter preservation",
    run: (content) => {
      if (!content.includes("__cc_streamingThinking")) {
        return "expected __cc_streamingThinking live-streaming plumbing";
      }
      const versionMatch = content.match(
        /PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/
      );
      const version = versionMatch?.slice(1).map(Number);
      if (version === undefined) {
        return "expected parseable Claude Code VERSION metadata";
      }
      const requiresBriefFilter =
        version[0] > 2 ||
        (version[0] === 2 &&
          (version[1] > 1 || (version[1] === 1 && version[2] >= 216)));
      if (
        requiresBriefFilter &&
        !/if\(([A-Za-z_$][\w$]*)\?\.type==="thinking"\|\|\1\?\.type==="redacted_thinking"\)return!0;if\(\1\?\.type==="tool_use"/.test(
          content
        )
      ) {
        return "expected main-session brief filter to preserve thinking entries";
      }
      // The bare __cc_streamingThinking containment above is satisfied by the
      // reducer-side __cc_streamingThinkingMessage plumbing alone (substring
      // coincidence), which let 2.1.236/237 builds pass with the renderer side
      // silently un-patched. From 2.1.234 (earliest bundle verified for these
      // anchors) require the renderer threading and inline-extras markers too.
      const requiresRendererThreading =
        version[0] > 2 ||
        (version[0] === 2 &&
          (version[1] > 1 || (version[1] === 1 && version[2] >= 234)));
      if (requiresRendererThreading) {
        // The renderer must declare the streamingThinking parameter…
        const rendererSignaturePattern =
          // 2.1.257 moved the destructuring out of the parameter list
          // (`function f(p){let c=_(203),{messages:…}=p`), so the opener is a
          // comma there and a paren before. Kept in lockstep with the anchors in
          // patch-claude-display.ts.
          /[(,]\{messages:[^}]*?streamingToolUses:[A-Za-z_$][\w$]*,streamingThinking:[A-Za-z_$][\w$]*,/;
        if (!rendererSignaturePattern.test(content)) {
          return "expected renderer signature to declare a streamingThinking parameter";
        }
        // …and exactly one call site must actually pass it. The signature also
        // matches the `screen:…,streamingToolUses:…,streamingThinking:` shape,
        // so exclude its own __cc_streamingThinking param; the 2.1.236+ store
        // destructure has no preceding `screen:` and cannot match. A marker
        // existing (signature injected, store local declared) is not proof the
        // renderer receives the value — broken-2.1.235-class bundles carry the
        // signature and the inline extras with no caller prop, and must fail
        // here.
        const rendererCallSitePattern =
          /screen:[^,}]+,streamingToolUses:[A-Za-z_$][\w$]*,streamingThinking:([A-Za-z_$][\w$]*)[,}]/g;
        const rendererCallSites = [...content.matchAll(rendererCallSitePattern)].filter(
          (match) => match[1] !== "__cc_streamingThinking"
        );
        // 2.1.245 replaced the explicit prop list at the main call site with a
        // rest spread inside a React-compiler memo cache, so that shape is the
        // second accepted form.
        // 2.1.332 gates the value on the same condition as the tool uses
        // (`streamingThinking:Oe===void 0?__cc_streamingThinking:null` next to
        // `streamingToolUses:Mo`, `Mo=Oe===void 0?X:fs`); the gate has the
        // patcher's grammar and is the condition of that alias, declared in the
        // call site's function.
        const compilerCallSitePattern =
          /\{\.\.\.[A-Za-z_$][\w$]*,[^{}]*streamingToolUses:([A-Za-z_$][\w$]*),streamingThinking:(?:([A-Za-z_$][\w$]*(?:===|!==)(?:void 0|[A-Za-z_$][\w$]*))\?__cc_streamingThinking:null|__cc_streamingThinking)[,}]/;
        const compilerCallSiteMatch = content.match(compilerCallSitePattern);
        const usesCompilerCallSite = compilerCallSiteMatch !== null;
        if (
          compilerCallSiteMatch?.[2] !== undefined &&
          !content
            .slice(
              content.lastIndexOf("function ", compilerCallSiteMatch.index ?? 0),
              compilerCallSiteMatch.index
            )
            .includes(`${compilerCallSiteMatch[1]}=${compilerCallSiteMatch[2]}?`)
        ) {
          return "expected the gated streamingThinking prop to share the tool-use alias condition";
        }
        if (rendererCallSites.length !== 1 && !usesCompilerCallSite) {
          return `expected 1 renderer call-site streamingThinking prop, found ${rendererCallSites.length}`;
        }

        // Upstream patch-claude-code solves the same compiler-cache problem a
        // second way, and that path now runs first: it reads the store through
        // an inline arrow selector and forces the cached element to rebuild by
        // short-circuiting the guard to `if(!0||…)` instead of claiming a cache
        // slot. Both wirings are legitimate — the slot-growing one below is
        // still what fires on bundles this shape does not match — so recognise
        // it here rather than demanding a selector declaration it never emits.
        //
        // Both halves have to sit in the same function as the compiler call
        // site. A bare `content.includes("if(!0||")` would let an unrelated
        // short-circuit anywhere in a 33MB bundle — or one the patcher spliced
        // into the wrong nearby `if` — satisfy this branch, and the cache-slot
        // checks below would then be skipped for a binary whose renderer memo
        // is still stale.
        const forcedRebuildWiring = (() => {
          const callSiteIndex = compilerCallSiteMatch?.index ?? -1;
          if (callSiteIndex < 0) {
            return false;
          }
          const functionStart = content.lastIndexOf("function ", callSiteIndex);
          if (functionStart === -1) {
            return false;
          }
          const storeRead = content.match(
            /__cc_streamingThinking=[A-Za-z_$][\w$]*\((?:[A-Za-z_$][\w$]*|\([^()]*\))\?\.stream,\(__cc_state\)=>__cc_state\.streamingThinking\)\?\?null,/
          );
          const storeReadIndex = storeRead?.index ?? -1;
          if (storeReadIndex < functionStart || storeReadIndex > callSiteIndex) {
            return false;
          }
          // The guard has to be the one that owns the renderer assignment, not
          // the nearest `if(` before the call site: an intervening conditional
          // would let a forced-true branch elsewhere stand in for the real memo
          // guard, and the element would keep coming back stale. Locate the
          // assignment whose props object carries the injected prop, then
          // require the guard whose condition closes immediately before it to
          // be the short-circuited one.
          const assignPattern =
            /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{/g;
          let rendererAssignIndex = -1;
          for (const assignMatch of content.slice(functionStart, callSiteIndex + 1).matchAll(assignPattern)) {
            rendererAssignIndex = functionStart + (assignMatch.index ?? 0);
          }
          if (rendererAssignIndex === -1) {
            return false;
          }
          const guardIndex = owningGuardIndex(content, rendererAssignIndex);
          return guardIndex > functionStart && content.startsWith("if(!0||", guardIndex);
        })();

        if (usesCompilerCallSite && !forcedRebuildWiring) {
          // Passing the prop is not sufficient at a compiler-cached call site:
          // the element is only rebuilt when one of the compared cache slots
          // changes, so an injected value that occupies no slot would leave the
          // renderer showing a stale element forever while every text-level
          // check still passed. Pin the whole wiring — stable selector, one
          // store read, and a guard slot that is written back and that lives
          // inside a cache allocation grown to hold it.
          if (
            countOccurrences(
              content,
              "function __cc_streamingThinkingSelector(e){return e.streamingThinking}"
            ) !== 1
          ) {
            return "expected exactly one stable __cc_streamingThinkingSelector declaration";
          }
          // The store receiver is a plain local on 2.1.245/246 and a
          // parenthesised expression on 2.1.247.
          const storeReadPattern =
            /__cc_streamingThinking=[A-Za-z_$][\w$]*\((?:[A-Za-z_$][\w$]*|\([^()]*\))\?\.stream,__cc_streamingThinkingSelector\)\?\?null,/g;
          if ([...content.matchAll(storeReadPattern)].length !== 1) {
            return "expected exactly one streamingThinking store read at the renderer call site";
          }
          const guards = [
            ...content.matchAll(/([A-Za-z_$][\w$]*)\[(\d+)\]!==__cc_streamingThinking\)/g),
          ];
          if (guards.length !== 1) {
            return `expected 1 memo-cache guard on __cc_streamingThinking, found ${guards.length}`;
          }
          const cacheLocal = guards[0][1];
          const slot = Number(guards[0][2]);
          if (countOccurrences(content, `${cacheLocal}[${slot}]=__cc_streamingThinking`) !== 1) {
            return "expected the __cc_streamingThinking memo-cache slot to be written back";
          }
          const guardFunctionStart = content.lastIndexOf("function ", guards[0].index ?? -1);
          const allocPattern = new RegExp(
            `let ${cacheLocal.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}=[A-Za-z_$][\\w$]*\\((\\d+)\\)[,;]`
          );
          const alloc =
            guardFunctionStart === -1
              ? null
              : content.slice(guardFunctionStart, guards[0].index).match(allocPattern);
          if (!alloc || Number(alloc[1]) <= slot) {
            return `expected the memo cache to be grown past slot ${slot} for __cc_streamingThinking`;
          }
        }
        // The inline extras memo materialises streamed thinking into the
        // transcript. 2.1.246 restructured that memo away entirely, so the site
        // no longer exists to patch there. Every version before it still has the
        // site and still needs the marker: relaxing on the absence of an exact
        // unpatched-shape regex would let a bundle whose shape merely drifted
        // pass, approving a binary whose reducer updates state the UI never
        // consumes. So the relaxation is version-gated, and even on 2.1.246+ a
        // site that is still present un-patched is a failure.
        const allowsMissingExtras =
          version[0] > 2 ||
          (version[0] === 2 &&
            (version[1] > 1 || (version[1] === 1 && version[2] >= 246)));
        // Pinned to the memo's full 2.1.245 spelling, this regex missed both
        // later ones — the deduped `{id,minted}` shape and 2.1.257's
        // React-Compiler output, where the mapper and the flatMap sit in
        // separate cache slots and no `memo(()=>…)` call remains. Each time,
        // the site was still there and still unpatched, and each time this
        // waived it: 2.1.257 and 2.1.258 shipped with live thinking dead and
        // every module reported ok. Match only the message construction at the
        // core of the site, which all three spellings share and which nothing
        // else in the bundle builds. This text also survives in patched output,
        // which is harmless — the check is reached only when the extras marker
        // is absent, i.e. only when the patch did not fire.
        const unpatchedExtrasMemo =
          /\(\{content:\[(?:[A-Za-z_$][\w$]*\?\{\.\.\.[A-Za-z_$][\w$]*\.contentBlock,id:[A-Za-z_$][\w$]*\}:)?[A-Za-z_$][\w$]*\.contentBlock\]\}\)/;
        let extrasWaived = false;
        if (!content.includes("__cc_streamingThinkingExtras")) {
          if (!allowsMissingExtras) {
            return "expected inline streaming-thinking transcript extras";
          }
          if (unpatchedExtrasMemo.test(content)) {
            return "inline streaming-thinking transcript extras site is present but was not patched";
          }
          // 2.1.246+ with the site genuinely gone. Nothing above then requires
          // any stream-reducer injection, so the reducer check below stops being
          // optional: without it a renderer-only build passes while no stream
          // event ever populates the state it reads.
          extrasWaived = true;
        }
        // The stream reducer builds virtual thinking messages through
        // upstream's create-message helper. That helper's name is a per-chunk
        // import alias on 2.1.242+, so a name captured elsewhere resolves to a
        // different function here: a 2.1.245 build called the wrong one and
        // every turn with a thinking block rendered no assistant output, with
        // no error surfaced. Require the called name to be declared in the
        // reducer's own module.
        const reducerCalls = [
          ...content.matchAll(/__cc_streamingThinkingMessage=([A-Za-z_$][\w$]*)\(\{content:/g),
        ];
        // When the extras marker was waived this is the only thing left that
        // proves the reducer was patched at all, so presence becomes mandatory.
        // Otherwise presence is covered above and this only checks resolution.
        if (extrasWaived && reducerCalls.length === 0) {
          return "expected the stream reducer to build virtual thinking messages when inline extras are absent";
        }
        for (const call of reducerCalls) {
          const declaration = new RegExp(
            `function ${escapeRegExp(call[1])}\\(\\{content:[A-Za-z_$][\\w$]*,usage:`,
            "g"
          );
          const declared = [...content.matchAll(declaration)].some((match) =>
            inSameModule(content, match.index ?? -1, call.index ?? -1)
          );
          if (!declared) {
            return `stream reducer calls ${call[1]} to build virtual thinking messages, but that name is not the create-message helper declared in its own module`;
          }
        }
      }
      return null;
    },
  },
  {
    id: "subagent-prompt",
    kind: "absence",
    // Original empty-state gate: `if(rows.length===0&&!(transcriptMode&&prompt))return`.
    // The patch drops the transcript-mode conjunct, leaving `!prompt`, so the
    // `!(X&&Y))return` grouping must be gone. Verified present in the unpatched
    // 2.1.206 bundle and absent after patching.
    marker: /\.length===0&&!\([A-Za-z_$][\w$]*&&[A-Za-z_$][\w$]*\)\)return/,
    describe: "original transcript-gated subagent Prompt empty-state must be gone",
  },
  {
    id: "disable-spinner-tips",
    kind: "absence",
    marker: "spinnerTipsEnabled===!1)return;",
    describe: "original spinner-tips disabled guard must be gone",
  },
  {
    id: "disable-usage-wrapup",
    kind: "custom",
    // When this module is disabled, neither renamed calico gate may exist —
    // matching either one catches partially patched or transitional bundles.
    disabledMarker:
      /"calico_lantern_wick_off"|"calico_lantern_text_off"|"calico_lantern_release_off"|"calico_vellum_gone_"/,
    describe:
      "usage-limit wrap-up statsig gate names renamed to dead calico gates",
    run: (content: string): string | null => {
      // All four gates, not just the mode one. The injector reads the text gate
      // first and treats a non-empty value as mode "custom", so leaving that
      // literal live keeps the whole wrap-up path reachable no matter what the
      // mode gate is called; the release gate follows from a wrap-up the text
      // path can produce. Shipped bundles through 2.1.259 carried both live.
      //
      // Eras are per gate because they did not arrive together. Measured on
      // macos-arm64 originals: the mode and vellum gates are present from
      // 2.1.238, while the text and release gates first appear in 2.1.247 and
      // are absent from 2.1.246. One shared threshold would fail 2.1.246 for
      // renames it can never carry.
      const gates = [
        { original: "tengu_lantern_wick_mode", renamed: "calico_lantern_wick_off", since: 238 },
        { original: "tengu_lantern_wick_text", renamed: "calico_lantern_text_off", since: 247 },
        {
          original: "tengu_lantern_wick_release",
          renamed: "calico_lantern_release_off",
          since: 247,
        },
        { original: "tengu_vellum_anchor", renamed: "calico_vellum_gone_", since: 238 },
      ];

      const problems: string[] = [];
      for (const { original } of gates) {
        if (content.includes(`"${original}"`)) {
          problems.push(`found residual usage wrap-up gate "${original}"`);
        }
      }
      // Bundles older than a gate carry neither its original nor its rename;
      // that is a pass. From its era the rename is mandatory, so a bundle where
      // upstream moved the literal and the patcher renamed only the survivors
      // cannot pass as "nothing to neutralize" with a path left live under a
      // name this check never looked for.
      const versionMatch = content.match(
        /PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/
      );
      if (versionMatch) {
        const [major, minor, micro] = versionMatch.slice(1).map(Number);
        for (const { renamed, since } of gates) {
          const inEra =
            major > 2 ||
            (major === 2 && (minor > 1 || (minor === 1 && micro >= since)));
          if (inEra && !content.includes(`"${renamed}"`)) {
            problems.push(
              `expected renamed usage wrap-up gate "${renamed}" in a 2.1.${since}+ bundle`
            );
          }
        }
      }
      return problems.length > 0 ? problems.join("; ") : null;
    },
  },
  {
    id: "self-name-in-user-listing",
    kind: "custom",
    describe:
      "/list-agents self-name gate no longer keyed off omitDirectories, and still guards the same branch",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const problems: string[] = [];

      // Assert the rewritten gate sits directly in front of the branch it
      // guards, so the check fails if the clause is relocated away from the
      // self line rather than merely if some text disappeared. The self
      // descriptor local is captured once and back-referenced, so a gate
      // testing one object while the branch reads another does not pass.
      const injected = new RegExp(
        `${identifier}=${identifier}\\|\\|!(${identifier})\\.self\\?null:` +
          `\\1\\.self\\.callerIsSubagent\\?`,
        "g"
      );
      const injectedCount = (content.match(injected) ?? []).length;
      if (injectedCount !== 1) {
        problems.push(
          `expected exactly 1 rewritten self-name gate adjacent to its branch, found ${injectedCount}`
        );
      }

      // The omitDirectories half must be gone from this clause. Deliberately
      // not paired with a count of `nameIsUserChosen` bundle-wide: the two
      // assertions above already pin what this module changes, and a count
      // would also fail the day upstream reads that field somewhere unrelated.
      if (content.includes("nameIsUserChosen?null:")) {
        problems.push("residual omitDirectories clause in the self-name gate");
      }

      return problems.length > 0 ? problems.join("; ") : null;
    },
  },
  {
    id: "disable-official-updater",
    kind: "custom",
    describe:
      "embedded updater predicate returns the Calico reason, and plugin auto-update ignores exactly that reason",
    run: (content: string): string | null => {
      const identifier = "[A-Za-z_$][\\w$]*";
      const problems: string[] = [];

      // P located by its first statement, then read by brace depth. The tail
      // must be the Calico reason and P must keep no null exit at all: a second
      // `return null` would be a path on which the updater still runs, which a
      // count of rewritten tails alone would not see.
      // 2.1.331 defaults a second parameter of P and the shim's one; same
      // parameter-list pattern as the patcher's paramList.
      const paramList = `(?:${identifier}(?:=[^,(){}]*)?(?:,${identifier}(?:=[^,(){}]*)?)*)`;
      const starts = [
        ...content.matchAll(
          new RegExp(
            `function (${identifier})\\((${paramList})?\\)\\{if\\(${identifier}\\.DISABLE_UPDATES\\)` +
              `return\\{type:"env",envVar:"DISABLE_UPDATES"\\}`,
            "g"
          )
        ),
      ];
      if (starts.length !== 1) {
        problems.push(`expected exactly 1 updater-disabled predicate, found ${starts.length}`);
        return problems.join("; ");
      }
      const start = starts[0];
      const predicateName = start[1];
      const open = (start.index ?? 0) + start[0].indexOf("{");
      let depth = 0;
      let end = -1;
      for (let i = open; i < content.length; i++) {
        if (content[i] === "{") depth += 1;
        else if (content[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      const predicate = end === -1 ? "" : content.slice(start.index ?? 0, end);
      if (!predicate.endsWith('return{type:"calico"}}')) {
        problems.push("predicate does not end with the Calico reason");
      }
      if (/return null|return;|return void/.test(predicate)) {
        problems.push("predicate still has a null or undefined exit");
      }

      // G must call the same P and exclude only the Calico reason, and the
      // unmodified gate must be gone (measured: exactly one in each unpatched
      // bundle from 2.1.276 to 2.1.280).
      const escapedPredicate = predicateName.replace(/\$/g, "\\$");
      const gate = new RegExp(
        `function ${identifier}\\(\\)\\{let (${identifier})=${escapedPredicate}\\(\\);` +
          `return \\1!==null&&\\1\\.type!=="calico"&&!${identifier}\\.FORCE_AUTOUPDATE_PLUGINS\\}`,
        "g"
      );
      const gateCount = (content.match(gate) ?? []).length;
      // 2.1.295 form: P takes a parameter, the gate reads it through a shim
      // called with no arguments (from 2.1.331 its parameter has a default) and
      // again directly on the host-pin path. Both reads
      // must exclude the Calico reason, and neither original read may remain.
      // P's minified name collides with unrelated functions in other modules
      // (2.1.295: a path helper named `rA`), so the host-form counts read only
      // P's own Bun module, the scope the patcher edits.
      const pModuleStart = content.lastIndexOf(BUN_MODULE_BOUNDARY, start.index ?? 0);
      const pModuleNext = content.indexOf(BUN_MODULE_BOUNDARY, start.index ?? 0);
      const pModule = content.slice(
        pModuleStart === -1 ? 0 : pModuleStart,
        pModuleNext === -1 ? content.length : pModuleNext
      );
      // The wrapper read must go through P's shim, the function returning P(…)
      // that a `!==null` wrapper calls with no arguments (2.1.331: the shim's
      // own parameter has a default).
      const shimNames = [
        ...pModule.matchAll(
          new RegExp(
            `function (${identifier})\\(${paramList}?\\)\\{return ${escapedPredicate}\\((?:[^(){}]|\\([^(){}]*\\))*\\)\\}`,
            "g"
          )
        ),
      ]
        .map((m) => m[1])
        .filter((name) => pModule.includes(`(){return ${name}()!==null}`));
      const shimAlternatives = shimNames.map((name) => name.replace(/\$/g, "\\$")).join("|") || "(?!)";
      // 2.1.295 tests the host flag inline; 2.1.329 reads it into a local and
      // tests that (`let e=s.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST;if(!Oe(e)&&e!=="managed")`).
      // Paired with the gate pattern in patchDisableOfficialUpdater.
      const hostTest = `(?:if\\(!${identifier}\\.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST\\)|let ${identifier}=${identifier}\\.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST;if\\([^{};]*\\))`;
      const shimReads = (
        pModule.match(
          new RegExp(
            `\\.FORCE_AUTOUPDATE_PLUGINS\\)return!1;${hostTest}` +
              `\\{let (${identifier})=(?:${shimAlternatives})\\(\\);return \\1!==null&&\\1\\.type!=="calico"\\}`,
            "g"
          )
        ) ?? []
      ).length;
      const directReads = (
        pModule.match(
          new RegExp(
            `\\{let (${identifier})=${escapedPredicate}\\(!1\\);if\\(\\1!==null&&\\1\\.type!=="calico"\\)return!0\\}`,
            "g"
          )
        ) ?? []
      ).length;
      const residualHostReads = (
        pModule.match(
          new RegExp(
            `\\.FORCE_AUTOUPDATE_PLUGINS\\)return!1;${hostTest}return ${identifier}\\(\\);|` +
              `if\\(${escapedPredicate}\\(!1\\)!==null\\)return!0;`,
            "g"
          )
        ) ?? []
      ).length;
      const hostForm = shimReads === 1 && directReads === 1 && residualHostReads === 0;
      // The gate form follows P's signature, as measured: P took a parameter
      // in 2.1.295, in the same release that added the host-pin gate; through
      // 2.1.289 it took none and the gate was the single-expression form. A
      // direct P read left unrewritten fails either form.
      const formOk = (start[2] !== undefined ? hostForm : gateCount === 1) && residualHostReads === 0;
      if (!formOk) {
        problems.push(
          start[2] !== undefined
            ? `host-pin plugin gate not rewritten: ${shimReads} wrapper read, ${directReads} direct read, ` +
                `${residualHostReads} unmodified (each expected 1, 1, 0)`
            : `expected exactly 1 plugin gate excluding the Calico reason, found ${gateCount}` +
                (residualHostReads > 0 ? `, and ${residualHostReads} unmodified direct read(s)` : "")
        );
      }
      // Only a gate whose callee is a `!==null` wrapper around P or P's shim,
      // declared in P's own module, is the plugin gate. The patcher takes the
      // same wrapper from that module (the shim's when P has a parameter);
      // accepting either callee here is a superset of it. 2.1.333 added
      // `function l9t(){return YMn()&&!s.FORCE_AUTOUPDATE_PLUGINS}`, where YMn
      // tests the host for "managed"/"managed-v2"; upstream leaves it as is.
      const wrapperCallees = [escapedPredicate, ...shimNames.map((name) => name.replace(/\$/g, "\\$"))].join("|");
      const wrapperNames = [
        ...pModule.matchAll(
          new RegExp(`function (${identifier})\\(\\)\\{return (?:${wrapperCallees})\\(\\)!==null\\}`, "g")
        ),
      ].map((m) => m[1].replace(/\$/g, "\\$"));
      const residualGate = new RegExp(
        `function ${identifier}\\(\\)\\{return (?:${wrapperNames.join("|") || "(?!)"})\\(\\)&&!${identifier}\\.FORCE_AUTOUPDATE_PLUGINS\\}`,
        "g"
      );
      if ((content.match(residualGate) ?? []).length !== 0) {
        problems.push("residual unmodified plugin gate: plugin auto-update would be disabled");
      }

      const formatterCase = new RegExp(
        `\\{switch\\(${identifier}\\.type\\)\\{case"calico":return"[^"]+";` +
          `case"development":return"development build";`,
        "g"
      );
      const formatterCount = (content.match(formatterCase) ?? []).length;
      if (formatterCount !== 1) {
        problems.push(`expected exactly 1 reason formatter with the Calico case, found ${formatterCount}`);
      }

      // The explicit `update` subcommand bypasses P, so it is held separately:
      // its action must print instead of importing the update chunk. The
      // description is any string literal, as in the patcher: 2.1.304 extended
      // it and 2.1.326 reworded the `install` help next to it.
      const rewrittenUpdate = new RegExp(
        `\\.command\\("update"\\)\\.alias\\("upgrade"\\)\\.description\\("(?:[^"\\\\]|\\\\.)*"\\)` +
          `\\.action\\(${identifier}\\(async\\(${identifier}\\)=>` +
          `\\{await new Promise\\(\\(r\\)=>process\\.stderr\\.write\\("This is a Calico build\\.[^"]*",r\\)\\);` +
          `process\\.exit\\(1\\)\\}`,
        "g"
      );
      const rewrittenUpdateCount = (content.match(rewrittenUpdate) ?? []).length;
      if (rewrittenUpdateCount !== 1) {
        problems.push(`expected exactly 1 rewritten update command, found ${rewrittenUpdateCount}`);
      }
      // The import itself, not the registration around it: the old scan from
      // `.alias("upgrade")` over `[^;]` stopped at the `;` that 2.1.304 put in
      // the description, so it never fired. Exactly one such import exists in
      // the 2.1.301 and 2.1.304 bundles, measured, as for `installHandler`.
      if (content.includes("{let{update:")) {
        problems.push("residual update command that still imports the updater");
      }

      // `install [target]` would put the official build at the official
      // launcher, over a Calico build installed there; held the same way.
      const rewrittenInstall = new RegExp(
        `\\.command\\("install \\[target\\]"\\)\\.description\\("(?:[^"\\\\]|\\\\.)*"\\)` +
          `\\.option\\("--force","(?:[^"\\\\]|\\\\.)*"\\)` +
          `\\.action\\(${identifier}\\(async\\(${identifier},${identifier},${identifier}\\)=>` +
          `\\{await new Promise\\(\\(r\\)=>process\\.stderr\\.write\\("This is a Calico build, so \`install\` is disabled[^"]*",r\\)\\);` +
          `process\\.exit\\(1\\)\\}`,
        "g"
      );
      const rewrittenInstallCount = (content.match(rewrittenInstall) ?? []).length;
      if (rewrittenInstallCount !== 1) {
        problems.push(`expected exactly 1 rewritten install command, found ${rewrittenInstallCount}`);
      }
      if (content.includes("{let{installHandler:")) {
        problems.push("residual install command that still imports the installer");
      }

      return problems.length > 0 ? problems.join("; ") : null;
    },
  },
  {
    id: "version-output",
    kind: "presence",
    // The literal marker; \n here is a backslash + n (two chars) inside the bundle's
    // template literal, not a newline.
    marker: "}.VERSION} (Claude Code)\\n(patched)",
    describe: "(patched) appended to --version output",
  },
  // NOTE: the "installer-label" module was retired from patch-claude-display.ts
  // because its target string ("switched from npm to native installer") no longer
  // exists in current Claude bundles. Its verify check is dropped in lockstep.
  {
    id: "welcome-badge",
    kind: "custom",
    describe: '"Calico Claude" branding present, no "Claude Code" title left in any branded shape, and no "Welcome to Claude Code" line',
    run: (content: string): string | null => {
      // Checked on what is left over, not on a site count: the count of titles
      // is upstream's to change, and 2.1.327 merged the version row's truncate
      // and wrap branches into one, taking three bold titles to two. The
      // residual scan is wider than the patcher's own patterns so that a title
      // which drifted out of them (an extra prop, a moved `bold`) still fails
      // here: any prop object carrying `bold:!0` with a "Claude Code" child, in
      // either JSX spelling or as the head of a `["Claude Code"," "]` array,
      // and the chalk-coloured `("claude",T)("Claude Code")`. Measured: the
      // unpatched 2.1.326 / 2.1.327 bundles match 3 / 2 titles and 5 / 5
      // welcome lines; the patched ones match none.
      const calicoCount = countOccurrences(content, '"Calico Claude"');
      const residualTitles = [
        /\{[^{}]*bold:!0[^{}]*children:"Claude Code"\}/g,
        /\{[^{}]*bold:!0[^{}]*\},"Claude Code"\)/g,
        /\{[^{}]*bold:!0[^{}]*children:\["Claude Code"," "\]/g,
        /\("claude",[A-Za-z_$][\w$]*\)\(" ?Claude Code ?"\)/g,
      ].reduce((total, pattern) => total + (content.match(pattern) ?? []).length, 0);
      const oldWelcome = content.includes('"Welcome to Claude Code');
      const problems: string[] = [];
      if (calicoCount < 1) {
        problems.push('no "Calico Claude" branding found');
      }
      if (residualTitles > 0) {
        problems.push(`found ${residualTitles} residual "Claude Code" title(s)`);
      }
      if (oldWelcome) {
        problems.push('found residual "Welcome to Claude Code"');
      }
      return problems.length > 0 ? problems.join("; ") : null;
    },
  },
];

function parsePatchIds(value: string): string[] {
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (ids.length === 0) {
    throw new Error("Expected a comma-separated list for --disable");
  }

  return ids;
}

function parseArgs(argv: string[]): VerifyOptions {
  const opts: VerifyOptions = { input: "", disable: [] };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--input") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --input");
      }
      opts.input = value;
      i += 1;
      continue;
    }

    if (arg === "--disable") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --disable");
      }
      opts.disable.push(...parsePatchIds(value));
      i += 1;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }

    throw new Error(`Unknown option: ${arg}`);
  }

  if (!opts.input) {
    throw new Error("--input is required");
  }

  const validIds = new Set(CHECKS.map((check) => check.id));
  const invalid = opts.disable.filter((id) => !validIds.has(id));
  if (invalid.length > 0) {
    throw new Error(`Unknown --disable patch id(s): ${invalid.join(", ")}`);
  }

  return opts;
}

function printHelp(): void {
  console.log("Verify a patched native Claude binary contains all expected patches");
  console.log("");
  console.log("Usage:");
  console.log(
    "  node scripts/verify-patched-binary.ts --input <patched-binary> [--disable <ids>]"
  );
  console.log("");
  console.log("  --disable <ids>  Comma-separated patch ids that were intentionally");
  console.log("                   NOT applied. Their normal check is skipped; for");
  console.log("                   presence-type modules the marker is reverse-asserted");
  console.log("                   to be ABSENT, confirming the patch really is missing.");
}

function evaluateCheck(check: Check, content: string): string | null {
  if (check.kind === "custom") {
    return check.run ? check.run(content) : "no check implementation";
  }

  const marker = check.marker;
  if (marker === undefined) {
    return "no marker configured";
  }

  const present = markerPresent(content, marker);
  if (check.kind === "presence") {
    return present ? null : `expected marker not found (${check.describe})`;
  }
  // absence
  return present ? `unexpected marker still present (${check.describe})` : null;
}

async function main(): Promise<void> {
  let opts: VerifyOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    console.error("");
    printHelp();
    process.exit(1);
  }

  const inputPath = path.resolve(opts.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`Error: input binary not found: ${inputPath}`);
    process.exit(1);
  }

  let content: string;
  try {
    const handle = await nativeContent.readNativeContent(inputPath);
    content = handle.content;
  } catch (error) {
    console.error(
      `Error: failed to extract bundle from ${inputPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    process.exit(1);
  }

  console.log(`Verifying patched bundle extracted from: ${inputPath}`);

  const disableSet = new Set(opts.disable);

  const failures: { id: string; detail: string }[] = [];

  // Evaluation-order check for every globalThis handoff the patcher installed.
  // Runs once over the whole bundle rather than per module, because a helper
  // published by one module and read by another is not any single module's
  // property.
  let moduleNames: string[] = [];
  try {
    moduleNames = (
      require("./native-bun.ts") as { readClaudeJsModuleNames(path: string): string[] }
    ).readClaudeJsModuleNames(inputPath);
  } catch {
    // Older container formats have no module table; the check is a no-op there.
  }
  const unreachable = unreachableGlobalPublications(content, moduleNames);
  if (unreachable.length > 0) {
    for (const problem of unreachable) {
      console.log(`  FAIL cross-module-globals: ${problem}`);
    }
    failures.push({
      id: "cross-module-globals",
      detail: unreachable.join("; "),
    });
  }
  let verifiedCount = 0;
  let skippedCount = 0;
  for (const check of CHECKS) {
    if (disableSet.has(check.id)) {
      // This module was intentionally not applied. Skip its normal check, and
      // when a disabled marker exists, reverse-assert it is ABSENT so the
      // disable is proven (the patch really isn't in the bundle), not merely
      // ignored.
      const disabledMarker = disabledMarkerForCheck(check);
      if (disabledMarker !== undefined) {
        if (markerPresent(content, disabledMarker)) {
          console.log(`  FAIL ${check.id}`);
          failures.push({
            id: check.id,
            detail: `disabled module marker unexpectedly present (${check.describe})`,
          });
        } else {
          console.log(`  skip ${check.id} (disabled; marker confirmed absent)`);
          skippedCount += 1;
        }
      } else {
        console.log(`  skip ${check.id} (disabled)`);
        skippedCount += 1;
      }
      continue;
    }

    if (check.applies && !check.applies(content)) {
      const detail = evaluateDisabledPatchModule(check.id, content);
      if (detail === null) {
        console.log(`  skip ${check.id} (not applicable to this bundle; marker confirmed absent)`);
        skippedCount += 1;
      } else {
        console.log(`  FAIL ${check.id}`);
        failures.push({ id: check.id, detail: `not applicable to this bundle, but ${detail}` });
      }
      continue;
    }

    const detail = evaluateCheck(check, content);
    if (detail === null) {
      console.log(`  ok   ${check.id}`);
      verifiedCount += 1;
    } else {
      console.log(`  FAIL ${check.id}`);
      failures.push({ id: check.id, detail });
    }
  }

  if (failures.length > 0) {
    console.error("");
    console.error(`Verification failed for ${failures.length} module(s):`);
    for (const failure of failures) {
      console.error(`  - ${failure.id}: ${failure.detail}`);
    }
    process.exit(1);
  }

  console.log("");
  if (skippedCount > 0) {
    console.log(
      `${verifiedCount} patch module(s) verified, ${skippedCount} disabled/skipped.`
    );
  } else {
    console.log(`All ${CHECKS.length} patch modules verified.`);
  }
}

function evaluatePatchModule(id: string, content: string): string | null {
  const check = CHECKS.find((candidate) => candidate.id === id);
  if (!check) {
    return `unknown patch module: ${id}`;
  }
  return check.applies && !check.applies(content)
    ? evaluateDisabledPatchModule(id, content)
    : evaluateCheck(check, content);
}

function evaluateDisabledPatchModule(id: string, content: string): string | null {
  const check = CHECKS.find((candidate) => candidate.id === id);
  if (!check) {
    return `unknown patch module: ${id}`;
  }
  const disabledMarker = disabledMarkerForCheck(check);
  return disabledMarker !== undefined && markerPresent(content, disabledMarker)
    ? `disabled module marker unexpectedly present (${check.describe})`
    : null;
}

module.exports = {
  blocksOpenedBetweenClose,
  boundedToModule,
  evaluateDisabledPatchModule,
  evaluatePatchModule,
  subagentStatusLineApplies,
  backgroundAgentUsageApplies,
  batchWrapperContentIsBuilderOutput,
};

if (require.main === module) {
  void main();
}
