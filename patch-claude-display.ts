const fs = require("fs");
const path = require("path");

const TARGET_FILE_ENCODING = "utf8";

function printHelp() {
  console.log("Claude display patcher");
  console.log("======================");
  console.log("");
  console.log("Usage:");
  console.log(
    "  node patch-claude-display.ts --file <path> [--dry-run] [--disable <ids>] [--enable <ids>] [--list-patches] [--assert-all]"
  );
  console.log("");
  console.log("Options:");
  console.log("  --file <path>   Target extracted Claude JS content");
  console.log("  --dry-run       Show what would change without writing");
  console.log("  --disable <ids> Comma-separated patch ids to disable");
  console.log("  --enable <ids>  Comma-separated patch ids to enable");
  console.log("  --list-patches  Print available patch ids and exit");
  console.log(
    "  --assert-all    Exit non-zero if any selected patch applied 0 changes"
  );
  console.log("  --help, -h      Show this help");
}

function parsePatchIds(value, flagName) {
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (ids.length === 0) {
    throw new Error(`Expected a comma-separated list for ${flagName}`);
  }

  return ids;
}

function parseArgs(argv) {
  const opts = {
    file: null,
    dryRun: false,
    disable: [],
    enable: [],
    listPatches: false,
    assertAll: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--file") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --file");
      }
      opts.file = value;
      i += 1;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--disable") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --disable");
      }
      opts.disable.push(...parsePatchIds(value, "--disable"));
      i += 1;
    } else if (arg === "--enable") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --enable");
      }
      opts.enable.push(...parsePatchIds(value, "--enable"));
      i += 1;
    } else if (arg === "--list-patches") {
      opts.listPatches = true;
    } else if (arg === "--assert-all") {
      opts.assertAll = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function ensureFileExists(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Target file not found: ${filePath}`);
  }
}

function resolveTargetPath(opts) {
  if (opts.file) {
    return path.resolve(opts.file);
  }

  const localContent = path.resolve("content.js");
  if (fs.existsSync(localContent)) {
    return localContent;
  }

  throw new Error("No target file found. Pass --file <path> or place content.js in the current folder.");
}

function patchCollapsedReadSearch(content, ctx = {}) {
  let candidates = 0;
  let patched = 0;
  let output = content;

  const pattern =
    /case"collapsed_read_search":return ([A-Za-z_$][\w$]*)\.createElement\(([A-Za-z_$][\w$]*),\{([^}]*)\}\)/g;

  output = output.replace(pattern, (full, ns, component, props) => {
    if (!props.includes("verbose:")) {
      return full;
    }

    candidates += 1;
    const replacement = ctx.preserveLength ? "verbose:1" : "verbose:!0";
    const nextProps = props.replace(/verbose:[^,}]+/, replacement);

    if (nextProps !== props) {
      patched += 1;
      return `case"collapsed_read_search":return ${ns}.createElement(${component},{${nextProps}})`;
    }

    return full;
  });

  const o7qCaseNeedle = 'case"collapsed_read_search":{';
  let index = 0;
  while (true) {
    const start = output.indexOf(o7qCaseNeedle, index);
    if (start === -1) {
      break;
    }

    const nextCase = output.indexOf('case"', start + o7qCaseNeedle.length);
    const nextDefault = output.indexOf("default:", start + o7qCaseNeedle.length);
    const endCandidates = [nextCase, nextDefault].filter((value) => value !== -1);
    const end = endCandidates.length > 0 ? Math.min(...endCandidates) : output.length;
    const segment = output.slice(start, end);

    if (!segment.includes("verbose:")) {
      index = start + o7qCaseNeedle.length;
      continue;
    }

    const callMatch = segment.match(
      /\{message:[^}]*inProgressToolUseIDs:[^}]*shouldAnimate:[^}]*verbose:[^,}]+,tools:[^}]*lookups:[^}]*isActiveGroup:[^}]*\}/
    );
    if (!callMatch) {
      index = start + o7qCaseNeedle.length;
      continue;
    }

    candidates += 1;
    const replacement = ctx.preserveLength ? "verbose:1" : "verbose:!0";
    const nextSegment = segment.replace(/verbose:[^,}]+/, replacement);

    if (nextSegment !== segment) {
      patched += 1;
      output = output.slice(0, start) + nextSegment + output.slice(end);
      index = start + nextSegment.length;
      continue;
    }

    index = start + o7qCaseNeedle.length;
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchWriteCreateDiffColors(content) {
  const createNeedle = 'case"create":';
  const updateNeedle = 'case"update":';

  let index = 0;
  let candidates = 0;
  let patched = 0;
  let output = content;

  while (true) {
    const createStart = output.indexOf(createNeedle, index);
    if (createStart === -1) {
      break;
    }

    const updateStart = output.indexOf(updateNeedle, createStart + createNeedle.length);
    if (updateStart === -1) {
      index = createStart + createNeedle.length;
      continue;
    }

    const nextCase = output.indexOf('case"', updateStart + updateNeedle.length);
    const nextDefault = output.indexOf("default:", updateStart + updateNeedle.length);
    const endCandidates = [nextCase, nextDefault].filter((value) => value !== -1);
    const switchEnd = endCandidates.length > 0 ? Math.min(...endCandidates) : output.length;

    const createSegment = output.slice(createStart, updateStart);
    const updateSegment = output.slice(updateStart, switchEnd);

    if (createSegment.includes("structuredPatch:[{oldStart:1,oldLines:0,newStart:1")) {
      index = updateStart + updateNeedle.length;
      continue;
    }

    // Claude 2.1.242 split the bundle into ES module chunks, so the JSX factory
    // arrives destructured (`o(Component,props)`) instead of namespace-qualified
    // (`iv.jsx(Component,props)`). Capture the whole callee expression and emit
    // it back verbatim rather than requiring a `.jsx`/`.createElement` suffix,
    // and anchor on the distinctive `{filePath,content,verbose}` prop triple —
    // the factory's local name is exactly the kind of minified binding that
    // differs per platform build and must never be pinned.
    // 2.1.246 appends `replacedUndiffedContent:<local>` to the create renderer's
    // props. The trailing props are matched but not forwarded: the replacement
    // renders through the *diff* component, which has its own prop contract —
    // the same reason `content` is dropped in favour of `structuredPatch`.
    const createReturnMatch = createSegment.match(
      /return ([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{filePath:([A-Za-z_$][\w$]*),content:([A-Za-z_$][\w$]*),verbose:([A-Za-z_$][\w$]*)(?:,[A-Za-z_$][\w$]*:[^,{}]+)*\}\)/
    );
    if (!createReturnMatch) {
      index = updateStart + updateNeedle.length;
      continue;
    }

    const updateRendererMatch = updateSegment.match(
      /\(([A-Za-z_$][\w$]*),\{filePath:[^}]*structuredPatch:[^}]*style:([A-Za-z_$][\w$]*),verbose:[A-Za-z_$][\w$]*/
    );
    if (!updateRendererMatch) {
      index = updateStart + updateNeedle.length;
      continue;
    }

    candidates += 1;

    const jsxCallee = createReturnMatch[1];
    const fileVar = createReturnMatch[3];
    const contentVar = createReturnMatch[4];
    const verboseVar = createReturnMatch[5];
    const diffRenderer = updateRendererMatch[1];
    const styleVar = updateRendererMatch[2];

    const lineCounterMatch = createSegment.match(
      /let [A-Za-z_$][\w$]*=([A-Za-z_$][\w$]*)\([A-Za-z_$][\w$]*\);return [A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\([A-Za-z_$][\w$]*,(?:null,|\{children:\[)"Wrote "/
    );
    const lineCountExpr = lineCounterMatch
      ? `${lineCounterMatch[1]}(${contentVar})`
      : `${contentVar}===""?0:${contentVar}.split(\`\\n\`).length`;

    const before = createReturnMatch[0];
    const after = `return ${jsxCallee}(${diffRenderer},{filePath:${fileVar},structuredPatch:[{oldStart:1,oldLines:0,newStart:1,newLines:${lineCountExpr},lines:${contentVar}===""?[]:${contentVar}.split(\`\\n\`).map((__cc_line)=>"+"+__cc_line)}],firstLine:${contentVar}.split(\`\\n\`)[0]??null,fileContent:"",style:${styleVar},verbose:${verboseVar},previewHint:void 0})`;

    if (!createSegment.includes(before)) {
      index = updateStart + updateNeedle.length;
      continue;
    }

    // `after` interpolates captured minified locals (fileVar, contentVar,
    // styleVar, …), which may themselves contain `$`. A callback return value
    // is emitted verbatim; passing `after` as a plain string here would let
    // String.replace's `$&`/`$$` expansion corrupt it if a captured name ever
    // contains one of those sequences.
    const nextCreateSegment = createSegment.replace(before, () => after);
    if (nextCreateSegment !== createSegment) {
      patched += 1;
      output = output.slice(0, createStart) + nextCreateSegment + output.slice(updateStart);
      index = createStart + nextCreateSegment.length;
      continue;
    }

    index = updateStart + updateNeedle.length;
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchWordDiffLineBackgrounds(content) {
  // 2.1.337 folded the per-part branch into one ternary,
  // `G=v?.added?"diffAddedWord":v?.removed?"diffRemovedWord":void 0`; the
  // unchanged parts still get an undefined background, so the child fix below
  // is the same and only the anchor moved.
  const anchorPattern = /"diffAddedWord";else if\(!|\.added\?"diffAddedWord":/g;
  let output = content;
  let candidates = 0;
  let patched = 0;

  let index = 0;
  while (true) {
    anchorPattern.lastIndex = index;
    const anchorMatch = anchorPattern.exec(output);
    if (anchorMatch === null) {
      break;
    }
    const anchorIndex = anchorMatch.index;
    const anchor = anchorMatch[0];

    const fnStart = output.lastIndexOf("function ", anchorIndex);
    const fnEnd = output.indexOf("function ", anchorIndex + anchor.length);
    if (fnStart === -1 || fnEnd === -1) {
      index = anchorIndex + anchor.length;
      continue;
    }

    const segment = output.slice(fnStart, fnEnd);
    if (segment.includes("diffAddedDimmed") && segment.includes("backgroundColor:") && segment.includes("??(")) {
      index = anchorIndex + anchor.length;
      continue;
    }

    const signatureMatch = segment.match(/^function [A-Za-z_$][\w$]*\(([^)]*)\)\{/);
    const typeVarMatch = segment.match(/let\{type:([A-Za-z_$][\w$]*),/);
    if (!signatureMatch || !typeVarMatch) {
      index = anchorIndex + anchor.length;
      continue;
    }

    const params = signatureMatch[1].split(",").map((p) => p.trim());
    if (params.length < 4) {
      index = anchorIndex + anchor.length;
      continue;
    }

    const dimVar = params[3];
    const typeVar = typeVarMatch[1];

    const legacyChildBgPattern =
      /(key:`part-\$\{[A-Za-z_$][\w$]*\}-\$\{[A-Za-z_$][\w$]*\}`,backgroundColor:)([A-Za-z_$][\w$]*)(\},[A-Za-z_$][\w$]*\)\))/;
    const jsxChildBgPattern =
      /(backgroundColor:)([A-Za-z_$][\w$]*)(,children:[A-Za-z_$][\w$]*\},`part-\$\{[A-Za-z_$][\w$]*\}-\$\{[A-Za-z_$][\w$]*\}`\)\))/;

    if (!legacyChildBgPattern.test(segment) && !jsxChildBgPattern.test(segment)) {
      index = anchorIndex + anchor.length;
      continue;
    }

    candidates += 1;
    const backgroundFallback = (bgVar) =>
      `${bgVar}??(${typeVar}==="add"?${dimVar}?"diffAddedDimmed":"diffAdded":${dimVar}?"diffRemovedDimmed":"diffRemoved")`;
    let nextSegment = segment.replace(legacyChildBgPattern, (_full, prefix, bgVar, suffix) => {
      return `${prefix}${bgVar}??(${typeVar}==="add"?${dimVar}?"diffAddedDimmed":"diffAdded":${dimVar}?"diffRemovedDimmed":"diffRemoved")${suffix}`;
    });
    nextSegment = nextSegment.replace(jsxChildBgPattern, (_full, prefix, bgVar, suffix) => {
      return `${prefix}${backgroundFallback(bgVar)}${suffix}`;
    });

    if (nextSegment !== segment) {
      patched += 1;
      output = output.slice(0, fnStart) + nextSegment + output.slice(fnEnd);
      index = fnStart + nextSegment.length;
      continue;
    }

    index = anchorIndex + anchor.length;
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchThinkingCase(content, ctx = {}) {
  const caseNeedle = 'case"thinking":';
  let index = 0;
  let candidates = 0;
  let patched = 0;
  let output = content;

  while (true) {
    const start = output.indexOf(caseNeedle, index);
    if (start === -1) {
      break;
    }

    const nextCase = output.indexOf('case"', start + caseNeedle.length);
    const nextDefault = output.indexOf("default:", start + caseNeedle.length);
    const endCandidates = [nextCase, nextDefault].filter((value) => value !== -1);
    const end = endCandidates.length > 0 ? Math.min(...endCandidates) : output.length;
    const segment = output.slice(start, end);

    if (!segment.includes("isTranscriptMode:")) {
      index = start + caseNeedle.length;
      continue;
    }

    candidates += 1;

    let nextSegment = segment;
    nextSegment = nextSegment.replace(
      /if\(![A-Za-z_$][\w$]*(?:&&![A-Za-z_$][\w$]*){1,2}\)(?:return null;|\{return null;?\})/,
      (full) => {
        if (!ctx.preserveLength) {
          return "";
        }
        return `;${" ".repeat(Math.max(0, full.length - 1))}`;
      }
    );
    // The callee is `Ag.jsx(...)` on a monolithic bundle and a destructured
    // `o(...)` on 2.1.242+ ES module chunks, so match any component call shape
    // rather than the factory name. Loosening it is safe here because the body
    // only rewrites props literally named isTranscriptMode/hideInTranscript and
    // returns the match untouched when neither is present.
    nextSegment = nextSegment.replace(
      /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\([A-Za-z_$][\w$]*,\{)([^}]*)\}/g,
      (full, prefix, props) => {
        let nextProps = props;
        nextProps = nextProps.replace(/isTranscriptMode:[^,}]+/g, (entry) => {
          const desired = ctx.preserveLength ? "isTranscriptMode:1" : "isTranscriptMode:!0";
          if (!ctx.preserveLength || desired.length > entry.length) {
            return desired;
          }
          return `${desired}${" ".repeat(entry.length - desired.length)}`;
        });
        nextProps = nextProps.replace(/hideInTranscript:[^,}]+/g, (entry) => {
          const desired = ctx.preserveLength ? "hideInTranscript:0" : "hideInTranscript:!1";
          if (!ctx.preserveLength || desired.length > entry.length) {
            return desired;
          }
          return `${desired}${" ".repeat(entry.length - desired.length)}`;
        });
        if (nextProps === props) {
          return full;
        }
        return `${prefix}${nextProps}}`;
      }
    );

    if (nextSegment !== segment) {
      patched += 1;
      output = output.slice(0, start) + nextSegment + output.slice(end);
      index = start + nextSegment.length;
      continue;
    }

    index = start + caseNeedle.length;
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchRedactedThinkingSummaries(content) {
  const redactedNeedle = 'case"redacted_thinking":';
  const thinkingNeedle = 'case"thinking":';
  const maxRendererGap = 2000;

  let index = 0;
  let candidates = 0;
  let patched = 0;
  let output = content;

  while (true) {
    const redactedStart = output.indexOf(redactedNeedle, index);
    if (redactedStart === -1) {
      break;
    }

    const thinkingStart = output.indexOf(thinkingNeedle, redactedStart + redactedNeedle.length);
    if (thinkingStart === -1) {
      break;
    }

    const nextCase = output.indexOf('case"', thinkingStart + thinkingNeedle.length);
    const nextDefault = output.indexOf("default:", thinkingStart + thinkingNeedle.length);
    const endCandidates = [nextCase, nextDefault].filter((value) => value !== -1);
    const thinkingEnd = endCandidates.length > 0 ? Math.min(...endCandidates) : output.length;

    const redactedSegment = output.slice(redactedStart, thinkingStart);
    const thinkingSegment = output.slice(thinkingStart, thinkingEnd);

    // Confirm the redacted case actually renders a component before replacing
    // it. On 2.1.242+ chunks the JSX factory is a destructured local, so match
    // the call-with-props shape instead of a `jsx(`/`createElement(` literal.
    const hasRedactedRendererCall =
      /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\([A-Za-z_$][\w$]*,\{[^}]*\}\)/.test(redactedSegment);
    if (
      thinkingStart - redactedStart > maxRendererGap ||
      thinkingEnd - thinkingStart > maxRendererGap ||
      !hasRedactedRendererCall ||
      !thinkingSegment.includes("isTranscriptMode:")
    ) {
      index = redactedStart + redactedNeedle.length;
      continue;
    }

    const thinkingRendererMatch = thinkingSegment.match(
      /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{addMargin:([A-Za-z_$][\w$]*),param:([A-Za-z_$][\w$]*),isTranscriptMode:[^,}]+,verbose:[^,}]+(?:,hideInTranscript:[^}]+)?\}\)/
    );
    if (!thinkingRendererMatch) {
      index = redactedStart + redactedNeedle.length;
      continue;
    }

    const jsxCallee = thinkingRendererMatch[1];
    const thinkingComponent = thinkingRendererMatch[2];
    const addMarginVar = thinkingRendererMatch[3];
    const paramVar = thinkingRendererMatch[4];
    const hideInTranscriptProp = thinkingRendererMatch[0].includes("hideInTranscript:")
      ? ",hideInTranscript:!1"
      : "";

    candidates += 1;

    const replacement =
      `case"redacted_thinking":{return ${jsxCallee}(${thinkingComponent},{` +
      `addMargin:${addMarginVar},param:{type:"thinking",thinking:${paramVar}.data??""},` +
      `isTranscriptMode:!0,verbose:!0${hideInTranscriptProp}})}`;

    if (redactedSegment !== replacement) {
      output = output.slice(0, redactedStart) + replacement + output.slice(thinkingStart);
      patched += 1;
      index = redactedStart + replacement.length + thinkingNeedle.length;
      continue;
    }

    index = redactedStart + redactedNeedle.length;
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

// The joined bundle carries a marker between Bun modules (see
// scripts/native-bun.ts). A minified name captured at one site is a different
// binding at another when a boundary separates them, because 2.1.242+ chunks
// import each other under per-chunk aliases.
const BUN_MODULE_BOUNDARY = "\n/*@@calico-bun-module-boundary@@*/\n";

function inSameModule(content, first, second) {
  if (first < 0 || second < 0) {
    return false;
  }
  const [low, high] = first <= second ? [first, second] : [second, first];
  return !content.slice(low, high).includes(BUN_MODULE_BOUNDARY);
}

// Upstream's "build a virtual message" helper, matched by its own destructured
// option names rather than by a name captured elsewhere. On 2.1.245 the
// transcript-extras site (chunk 117) knows it as `Ah` while the stream
// reducer's chunk imports an unrelated `ypd as Ah`, so passing the captured
// name into the reducer injected a call to the wrong function: every turn that
// produced a thinking block rendered no assistant output at all, with no error
// surfaced anywhere. Resolving the declaration and requiring it to be in the
// reducer's own module makes the name correct by construction, and returns
// null — skipping the injection — rather than emitting a cross-module name.
const VIRTUAL_MESSAGE_DECLARATION_PATTERN =
  /function ([A-Za-z_$][\w$]*)\(\{content:[A-Za-z_$][\w$]*,usage:[A-Za-z_$][\w$]*,isVirtual:[A-Za-z_$][\w$]*,now:[A-Za-z_$][\w$]*,uuid:[A-Za-z_$][\w$]*\}\)\{/g;

function virtualMessageHelperAt(content, index) {
  for (const match of content.matchAll(VIRTUAL_MESSAGE_DECLARATION_PATTERN)) {
    if (inSameModule(content, match.index ?? -1, index)) {
      return match[1];
    }
  }
  return null;
}

// Index of the `)` that closes the `(` at openIndex, or -1.
function closingParenIndex(text, openIndex) {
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

// Truncate a segment at the first Bun module boundary it contains. Segments cut
// with `indexOf("function ")` routinely run past the end of their chunk, so
// evidence gathered from them can come from a module the matched code cannot
// even see.
function boundedToModule(segment) {
  const boundary = segment.indexOf(BUN_MODULE_BOUNDARY);
  return boundary === -1 ? segment : segment.slice(0, boundary);
}



// Ownership for the sticky-prompt module: the setter that publishes the header
// must appear shortly before the match, inside the same Bun chunk.
//
// Deliberately a backward window and nothing more. Earlier versions located the
// enclosing function and searched its body, which meant guessing where a
// function starts and ends from minified text — five review rounds found five
// JavaScript forms that broke it (a forward slice overrunning into the next
// function, a closed nested helper taken as the owner, a destructured
// parameter's brace read as the body's, a `}` inside a string literal ending
// the function early). This makes no lexical assumptions at all.
//
// Measured on 2.1.263 and 2.1.266: `setStickyPrompt` sits 250, 358 and 461
// characters before the three memos, so 2000 is roughly four times the
// observed span. Too small a window blocks a healthy build, which is loud; too
// large would need a *second* component with this setter within the window,
// and the literal occurs exactly twice in the bundle, both in this component.
const STICKY_OWNER_WINDOW = 2000;

function ownedByStickyComponent(content, index) {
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

// Minified identifiers are not regex-safe. Bun's minifier emits names like `$e`
// and `$p`, and `$` is an anchor: interpolating a captured local straight into
// a RegExp turns `${local}=$` into an anchor followed by the rest of the name,
// and the test silently stops matching. 2.1.269 renamed one statusline local
// from `Le` to `$e` and took that module from 2 patched to 0 exactly that way.
// Every captured identifier that reaches a RegExp goes through here.
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Index of the `}` that closes the `{` at openIndex, or -1.
function closingBraceIndex(text, openIndex) {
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

// Index of the innermost `if(` whose body contains statementIndex — the guard
// that OWNS the statement, rather than whichever `if(` happens to be nearest.
// A guard's body is either the single statement right after its `)`, or a
// braced block; scanning backwards from the statement, the first candidate
// satisfying either is the innermost. A sibling `if` earlier in the same block
// fails both tests, which is the case that matters: forcing it true would leave
// the real guard intact and the defect invisible. Returns -1 when nothing owns
// the statement, and callers treat that as "do not patch" — declining is the
// safe direction.
function owningGuardIndex(text, statementIndex) {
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

function patchThinkingStreaming(content) {
  let output = content;
  let candidates = 0;
  let patched = 0;

  let memoCandidates = 0;
  let memoPatched = 0;

  const streamingMemoPattern =
    /if\(([A-Za-z_$][\w$]*)\[(\d+)\]!==([A-Za-z_$][\w$]*)\|\|\1\[(\d+)\]!==([A-Za-z_$][\w$]*)\|\|\1\[(\d+)\]!==([A-Za-z_$][\w$]*)\)([\s\S]{0,700}?thinking:\5\.thinking[\s\S]{0,700}?)\1\[\2\]=\3,\1\[\4\]=\5,\1\[\6\]=\7,(\1\[\d+\]=[A-Za-z_$][\w$]*;)/g;

  output = output.replace(
    streamingMemoPattern,
    (full, cacheVar, i1, v1, i2, v2, i3, v3, middle, tail) => {
      memoCandidates += 1;
      if (full.includes(`${v2}?.thinking`)) {
        return full;
      }

      const replacement = `if(${cacheVar}[${i1}]!==${v1}||${cacheVar}[${i2}]!==${v2}?.thinking||${cacheVar}[${i3}]!==${v3})${middle}${cacheVar}[${i1}]=${v1},${cacheVar}[${i2}]=${v2}?.thinking,${cacheVar}[${i3}]=${v3},${tail}`;
      if (replacement !== full) {
        memoPatched += 1;
        return replacement;
      }
      return full;
    }
  );

  candidates += memoCandidates;
  patched += memoPatched;

  const turnStreamSelectionPattern =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\(((?:[A-Za-z_$][\w$]*|\([A-Za-z_$][\w$]*\?[A-Za-z_$][\w$]*:[A-Za-z_$][\w$]*\)))\?\.stream,([A-Za-z_$][\w$]*)\)\?\?([A-Za-z_$][\w$]*),/g;
  let turnStreamSelectionMatch;
  while ((turnStreamSelectionMatch = turnStreamSelectionPattern.exec(output)) !== null) {
    const streamingToolUsesVar = turnStreamSelectionMatch[1];
    const selectorHook = turnStreamSelectionMatch[2];
    const turnVar = turnStreamSelectionMatch[3];
    const fnStart = output.lastIndexOf("function ", turnStreamSelectionMatch.index);
    const fnEnd = output.indexOf("function ", turnStreamSelectionMatch.index + turnStreamSelectionMatch[0].length);
    if (fnStart === -1 || fnEnd === -1) {
      continue;
    }

    const wrapperSegment = output.slice(fnStart, fnEnd);
    // 2.1.332 hands the renderer an alias, `Mo=Oe===void 0?X:fs`: while a
    // waiting row is shown the live tool uses are swapped for the empty
    // fallback. Streaming thinking takes the same condition, or it would keep
    // rendering after the transcript was cut at that row.
    let rendererToolUsesVar = streamingToolUsesVar;
    let thinkingGate = null;
    if (!wrapperSegment.includes(`streamingToolUses:${rendererToolUsesVar},`)) {
      // The condition is one strict comparison of two plain operands, so it
      // carries no assignment or call and re-emitting it at the prop is safe.
      const aliases = [
        ...wrapperSegment.matchAll(
          new RegExp(
            `(?<![\\w$.])([A-Za-z_$][\\w$]*)=([A-Za-z_$][\\w$]*(?:===|!==)(?:void 0|[A-Za-z_$][\\w$]*))\\?${escapeRegExp(streamingToolUsesVar)}:[A-Za-z_$][\\w$]*,`,
            "g"
          )
        ),
      ].filter((alias) => wrapperSegment.includes(`streamingToolUses:${alias[1]},`));
      if (aliases.length !== 1) {
        continue;
      }
      rendererToolUsesVar = aliases[0][1];
      thinkingGate = aliases[0][2];
    }

    const rendererSignaturePattern =
      /(streamingToolUses:[A-Za-z_$][\w$]*,)((?:showAllInTranscript|isLoading):)/;
    if (!rendererSignaturePattern.test(output)) {
      continue;
    }

    const streamingThinkingVar = "__cc_streamingThinking";
    const streamingThinkingProp =
      thinkingGate === null
        ? `streamingThinking:${streamingThinkingVar},`
        : `streamingThinking:${thinkingGate}?${streamingThinkingVar}:null,`;
    // Both replacements interpolate captured minified names, and the matcher
    // admits `$` in them. Passing that text as a replacement *string* would let
    // `String.replace` expand a `$$` inside a name to a single `$`, silently
    // renaming the local in the injected store read and in the re-emitted
    // expression. Go through callbacks so the captures are emitted verbatim.
    let nextWrapperSegment = wrapperSegment.replace(
      turnStreamSelectionMatch[0],
      () =>
        `${turnStreamSelectionMatch[0]}${streamingThinkingVar}=${selectorHook}(${turnVar}?.stream,(__cc_state)=>__cc_state.streamingThinking)??null,`
    );
    nextWrapperSegment = nextWrapperSegment.replace(
      `streamingToolUses:${rendererToolUsesVar},`,
      () => `streamingToolUses:${rendererToolUsesVar},${streamingThinkingProp}`
    );

    // Force the compiler's memo guard to rebuild the element. The guard has to
    // be the one that OWNS the renderer assignment, not merely the nearest
    // preceding `if(`: any intervening conditional — a computed prop, a nested
    // ternary lowered to a branch — would otherwise be forced true while the
    // real guard stayed intact, leaving streamingThinking updates hidden behind
    // the stale cached element with every text-level check still passing.
    // Identify it structurally: find the assignment whose props object holds the
    // injected prop, then take the `if(` whose condition closes immediately
    // before that assignment starts.
    const propIndex = nextWrapperSegment.indexOf(streamingThinkingProp);
    if (propIndex === -1) {
      continue;
    }
    const rendererAssignPattern =
      /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{/g;
    let rendererAssign = null;
    for (const assignMatch of nextWrapperSegment.matchAll(rendererAssignPattern)) {
      if (assignMatch.index > propIndex) {
        break;
      }
      rendererAssign = assignMatch;
    }
    if (rendererAssign === null) {
      continue;
    }
    const cacheIfIndex = owningGuardIndex(nextWrapperSegment, rendererAssign.index);
    if (cacheIfIndex === -1) {
      continue;
    }
    nextWrapperSegment =
      nextWrapperSegment.slice(0, cacheIfIndex + 3) +
      "!0||" +
      nextWrapperSegment.slice(cacheIfIndex + 3);

    let nextOutput = output.slice(0, fnStart) + nextWrapperSegment + output.slice(fnEnd);
    nextOutput = nextOutput.replace(
      rendererSignaturePattern,
      `$1streamingThinking:${streamingThinkingVar},$2`
    );
    if (nextOutput !== output) {
      candidates += 1;
      patched += 1;
      output = nextOutput;
      turnStreamSelectionPattern.lastIndex = fnStart + nextWrapperSegment.length;
    }
  }

  let propCandidates = 0;
  let propPatched = 0;
  const identifierPattern = "[A-Za-z_$][\\w$]*";
  let streamingVar =
    output.match(/hidePastThinking:!0,streamingThinking:([A-Za-z_$][\w$]*)/)?.[1] ??
    output.match(
      /streamingToolUses:[A-Za-z_$][\w$]*,streamingThinking:([A-Za-z_$][\w$]*),(?:userInputOnProcessing|isLoading):/
    )?.[1] ??
    null;

  if (streamingVar === null) {
    const onStreamingThinkingPattern = /onStreamingThinking:([A-Za-z_$][\w$]*)/g;
    let onStreamingThinkingMatch;
    while ((onStreamingThinkingMatch = onStreamingThinkingPattern.exec(output)) !== null) {
      const setStreamingThinkingVar = onStreamingThinkingMatch[1];
      const anchor = onStreamingThinkingMatch.index;
      const searchStart = Math.max(0, anchor - 50000);
      const searchSegment = output.slice(searchStart, anchor);
      const statePattern = new RegExp(
        `\\[(${identifierPattern}),${escapeRegExp(setStreamingThinkingVar)}\\]=${identifierPattern}(?:\\.useState)?\\(null\\)`,
        "g"
      );
      let stateMatch;
      while ((stateMatch = statePattern.exec(searchSegment)) !== null) {
        streamingVar = stateMatch[1];
      }
      if (streamingVar !== null) {
        break;
      }
    }
  }

  // 2.1.236+ moves streaming state from useState into a coalescing store
  // (`_snapshot={streamingToolUses:[],streamingThinking:null,…}`) consumed via
  // `{streamingToolUses:X,userInputOnProcessing:Y}=hook(ctx.stream)`. The
  // snapshot already carries streamingThinking natively, so widen that
  // destructuring and thread the snapshot field as the renderer prop.
  if (streamingVar === null) {
    let storeCandidates = 0;
    let storePatched = 0;
    // This destructuring is rewritten, so fields upstream adds have to be
    // carried across rather than dropped: 2.1.246 appended `toolProgress:<local>`.
    const storeSnapshotPattern = new RegExp(
      `\\{streamingToolUses:(${identifierPattern}),userInputOnProcessing:(${identifierPattern})((?:,[^{}]*?)?)\\}=(${identifierPattern})\\((${identifierPattern})\\.stream\\)`,
      "g"
    );
    output = output.replace(
      storeSnapshotPattern,
      (full, toolUsesVar, inputVar, extraSnapshotFields, hookFunction, contextVar) => {
        if (streamingVar !== null) {
          return full;
        }
        storeCandidates += 1;
        storePatched += 1;
        streamingVar = "__cc_streamingThinkingState";
        return `{streamingToolUses:${toolUsesVar},streamingThinking:__cc_streamingThinkingState,userInputOnProcessing:${inputVar}${extraSnapshotFields}}=${hookFunction}(${contextVar}.stream)`;
      }
    );
    candidates += storeCandidates;
    patched += storePatched;
  }

  if (streamingVar !== null) {
    const createElementCallPattern = /createElement\(([A-Za-z_$][\w$]*),\{([^{}]*?)\}\)/g;
    const promptRendererCallPattern =
      /createElement\(([A-Za-z_$][\w$]*),\{([\s\S]{0,2000}?placeholderElement:[\s\S]{0,2000}?agentDefinitions:[^}]*?onOpenRateLimitOptions:[^}]*?isLoading:)([^,}]+)(,streamingText:[^}]*?(?:showThinkingHint:[^}]*?)?isBriefOnly:[^}]*?)\}\)/g;
    const jsxMainRendererPropsPattern =
      /(screen:[^,}]+,streamingToolUses:[^,}]+,)(showAllInTranscript:[^,}]+,agentDefinitions:[^,}]+,onOpenRateLimitOptions:[^,}]+,isLoading:[^,}]+)/g;
    // 2.1.235 drops agentDefinitions from the main renderer props run.
    const jsxMainRendererWithoutShowAllPropsPattern =
      /(screen:[^,}]+,streamingToolUses:[^,}]+,)((?:agentDefinitions:[^,}]+,)?onOpenRateLimitOptions:[^,}]+,onRateLimitAutoQueueContinue:[^,}]+,isLoading:[^,}]+,hasStreamingText:[^,}]+,streamingPreview:[^,}]+,isBriefOnly:[^,}]+)/g;
    const jsxTranscriptRendererPropsPattern =
      /(screen:[^,}]+,agentDefinitions:[^,}]+,streamingToolUses:[^,}]+,)(showAllInTranscript:[^,}]+,onOpenRateLimitOptions:[^,}]+,isLoading:[^,}]+)/g;
    const jsxStreamStoreMainRendererPropsPattern =
      /(screen:[^,}]+,streamingToolUses:[^,}]+,)(onOpenRateLimitOptions:[^,}]+,onRateLimitAutoQueueContinue:[^,}]+,isLoading:[^,}]+,hasStreamingText:[^,}]+,streamingPreview:[^,}]+,isBriefOnly:[^,}]+)/g;
    const jsxStreamStoreTranscriptRendererPropsPattern =
      /(screen:[^,}]+,streamingToolUses:[^,}]+,)(showAllInTranscript:[^,}]+,onOpenRateLimitOptions:[^,}]+,onRateLimitAutoQueueContinue:[^,}]+,isLoading:[^,}]+)/g;
    const jsxStreamStoreTranscriptWrapperPropsPattern =
      /(focused:[^,}]+,tools:[^,}]+,commands:[^,}]+,streamingToolUses:[^,}]+,)(isLoading:[^,}]+,onOpenRateLimitOptions:[^,}]+,onRateLimitAutoQueueContinue:[^,}]+)/g;

    output = output.replace(createElementCallPattern, (full, component, props) => {
      if (!props.includes("streamingToolUses:")) {
        return full;
      }
      if (props.includes("streamingThinking:")) {
        return full;
      }
      if (!props.includes("toolJSX:")) {
        return full;
      }
      if (!props.includes("agentDefinitions:") || !props.includes("onOpenRateLimitOptions:")) {
        return full;
      }
      if (props.includes("hidePastThinking:")) {
        return full;
      }
      if (!props.includes("conversationId:") || !props.includes("isLoading:")) {
        return full;
      }

      propCandidates += 1;
      const replacement = `createElement(${component},{${props},streamingThinking:${streamingVar}})`;
      if (replacement !== full) {
        propPatched += 1;
        return replacement;
      }
      return full;
    });

    output = output.replace(
      promptRendererCallPattern,
      (full, component, beforeIsLoadingValue, isLoadingValue, afterIsLoadingValue) => {
        if (full.includes("streamingThinking:")) {
          return full;
        }

        propCandidates += 1;
        const replacement = `createElement(${component},{${beforeIsLoadingValue}${isLoadingValue},streamingThinking:${streamingVar}${afterIsLoadingValue}})`;
        if (replacement !== full) {
          propPatched += 1;
          return replacement;
        }
        return full;
      }
    );

    const injectStreamingThinking = (full, before, after) => {
      if (full.includes("streamingThinking:")) {
        return full;
      }

      propCandidates += 1;
      const replacement = `${before}streamingThinking:${streamingVar},${after}`;
      if (replacement !== full) {
        propPatched += 1;
        return replacement;
      }
      return full;
    };

    output = output.replace(jsxMainRendererPropsPattern, injectStreamingThinking);
    output = output.replace(
      jsxMainRendererWithoutShowAllPropsPattern,
      injectStreamingThinking
    );
    output = output.replace(jsxTranscriptRendererPropsPattern, injectStreamingThinking);

  }

  // 2.1.245 rewrote the main renderer call site: instead of an explicit prop
  // list it spreads a rest object and reads the streaming state through store
  // selectors, inside a React-compiler memo cache:
  //
  //   function kC(lh){let ju=v(19);…
  //     let mh=Do(Wu,NC)??!1,ph=Do(Wu?.stream,EC)??_i,…
  //     let qu;if(ju[10]!==Vu||…||ju[14]!==fh)
  //       qu=o(Rh,{...nn,messages:Vu,isLoading:mh,streamingToolUses:ph,
  //               onRateLimitAutoQueueContinue:fh}),
  //       ju[10]=Vu,…,ju[14]=fh,ju[15]=qu;else qu=ju[15];
  //
  // Adding the prop alone is not enough: the cached element is only rebuilt
  // when one of the compared slots changes, so a streamingThinking value that
  // updates on its own would never reach the renderer. The injection
  // therefore also claims one new cache slot — growing the allocation the way
  // the compiler itself would — and adds it to both the guard and the
  // write-back. `streamingThinking` is read through its own module-scoped
  // selector declared beside the component, so the selector identity is
  // stable across renders and nothing crosses a chunk scope.
  // Not gated on the earlier prop patterns having failed: the spread call
  // site is a distinct shape that simply does not exist on pre-2.1.245
  // bundles, so it self-selects and pre-2.1.245 builds keep their counts.
  {
    // 2.1.247 keeps this idiom but passes the store through a parenthesised
    // expression rather than a plain local (`et((FM?Xr:null)?.stream,wv)??li`),
    // and the `??default` tail is not always present. Capture the whole
    // receiver so the injected read uses the same store the renderer does.
    const storeSelectorPattern = new RegExp(
      `(${identifierPattern})=(${identifierPattern})\\((${identifierPattern}|\\([^()]*\\))\\?\\.stream,${identifierPattern}\\)(?:\\?\\?${identifierPattern})?,`,
      "g"
    );

    for (const selectorRead of [...output.matchAll(storeSelectorPattern)]) {
      const toolUsesLocal = selectorRead[1];
      const storeHook = selectorRead[2];
      const storeReceiver = selectorRead[3];
      const escapedToolUses = escapeRegExp(toolUsesLocal);
      const memoCallPattern = new RegExp(
        `let (${identifierPattern});if\\((${identifierPattern})\\[\\d+\\]!==[^)]*?\\)\\1=${identifierPattern}\\(${identifierPattern},\\{\\.\\.\\.${identifierPattern},[^{}]*streamingToolUses:${escapedToolUses}[^{}]*\\}\\),[^;]*?,\\2\\[(\\d+)\\]=\\1;`
      );
      const memoCall = output.slice(selectorRead.index).match(memoCallPattern);
      if (!memoCall || memoCall[0].includes("streamingThinking:")) {
        continue;
      }

      const cacheLocal = memoCall[2];
      const cacheAllocPattern = new RegExp(
        `let ${escapeRegExp(cacheLocal)}=(${identifierPattern})\\((\\d+)\\)([,;])`
      );
      const functionStart = output.lastIndexOf("function ", selectorRead.index);
      const cacheAlloc =
        functionStart === -1
          ? null
          : output.slice(functionStart, selectorRead.index).match(cacheAllocPattern);
      if (!cacheAlloc) {
        continue;
      }

      const cacheSize = Number(cacheAlloc[2]);
      const resultSlot = Number(memoCall[3]);
      if (!Number.isInteger(cacheSize) || resultSlot >= cacheSize) {
        continue;
      }

      propCandidates += 1;

      const thinkingLocal = "__cc_streamingThinking";
      const selectorName = "__cc_streamingThinkingSelector";
      const grownCall = memoCall[0]
        .replace(
          new RegExp(`\\)${escapeRegExp(memoCall[1])}=`),
          () => `||${cacheLocal}[${cacheSize}]!==${thinkingLocal})${memoCall[1]}=`
        )
        .replace(
          new RegExp(`streamingToolUses:${escapedToolUses}`),
          () => `streamingToolUses:${toolUsesLocal},streamingThinking:${thinkingLocal}`
        )
        .replace(
          new RegExp(`,${escapeRegExp(cacheLocal)}\\[${resultSlot}\\]=${escapeRegExp(memoCall[1])};$`),
          () => `,${cacheLocal}[${cacheSize}]=${thinkingLocal},${cacheLocal}[${resultSlot}]=${memoCall[1]};`
        );

      // Every edit here is applied to the one enclosing function, spliced
      // back by offset. A plain `output.replace(text, …)` would rewrite the
      // FIRST occurrence in the whole joined bundle, and minified names are
      // not unique across chunks: `function kC(` occurs four times in
      // 2.1.245, so the selector declaration landed in chunk 25 while its use
      // stayed in chunk 117 and the binary died at startup with
      // "__cc_streamingThinkingSelector is not defined". The uniqueness
      // assertions below keep the in-region replaces honest.
      const regionStart = functionStart;
      const regionEnd = selectorRead.index + memoCall.index + memoCall[0].length;
      const region = output.slice(regionStart, regionEnd);
      if (
        region.split(cacheAlloc[0]).length - 1 !== 1 ||
        region.split(selectorRead[0]).length - 1 !== 1 ||
        region.split(memoCall[0]).length - 1 !== 1
      ) {
        continue;
      }

      const patchedRegion = region
        .replace(
          cacheAlloc[0],
          () => `let ${cacheLocal}=${cacheAlloc[1]}(${cacheSize + 1})${cacheAlloc[3]}`
        )
        .replace(
          selectorRead[0],
          () =>
            `${selectorRead[0]}${thinkingLocal}=${storeHook}(${storeReceiver}?.stream,${selectorName})??null,`
        )
        .replace(memoCall[0], () => grownCall);

      const nextOutput =
        output.slice(0, regionStart) +
        `function ${selectorName}(e){return e.streamingThinking}` +
        patchedRegion +
        output.slice(regionEnd);

      if (nextOutput !== output) {
        output = nextOutput;
        propPatched += 1;
      }
      break;
    }
  }

  candidates += propCandidates;
  patched += propPatched;

  // Newer builds can enable thinking without actually requesting
  // summarized display text. In that case the UI only gets signature-only
  // thinking blocks and falls back to the placeholder hint row. Default the
  // request display mode to "summarized" when upstream leaves it unset.
  let displayCandidates = 0;
  let displayPatched = 0;
  const thinkingDisplayPattern =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\.type!=="disabled"&&!([A-Za-z_$][\w$]*)\(process\.env\.CLAUDE_CODE_DISABLE_THINKING\),([A-Za-z_$][\w$]*)=\1(?:&&[A-Za-z_$][\w$]*\(\)&&[A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\))?\?\2\.display(?:\?\?void 0)?:void 0,([A-Za-z_$][\w$]*)=void 0;/g;
  output = output.replace(
    thinkingDisplayPattern,
    (full, enabledVar, thinkingConfigVar, envFlagHelper, displayVar, requestVar) => {
      displayCandidates += 1;
      if (full.includes('display??"summarized"')) {
        return full;
      }

      const replacement =
        `${enabledVar}=${thinkingConfigVar}.type!=="disabled"&&!${envFlagHelper}(process.env.CLAUDE_CODE_DISABLE_THINKING),` +
        `${displayVar}=${enabledVar}?${thinkingConfigVar}.display??"summarized":void 0,${requestVar}=void 0;`;
      if (replacement !== full) {
        displayPatched += 1;
        return replacement;
      }
      return full;
    }
  );
  const thinkingDisplayCachedFlagPattern = new RegExp(
    `(${identifierPattern})=(${identifierPattern})\\(process\\.env\\.CLAUDE_CODE_DISABLE_THINKING\\),` +
      `(${identifierPattern})=(${identifierPattern})\\.type!=="disabled"&&!\\1,` +
      `(${identifierPattern})=\\3((?:&&${identifierPattern}\\(\\)&&${identifierPattern}\\(${identifierPattern}\\))?)\\?\\4\\.display(?:\\?\\?void 0)?:void 0,` +
      `(${identifierPattern})=void 0;`,
    "g"
  );
  output = output.replace(
    thinkingDisplayCachedFlagPattern,
    (
      full,
      disableThinkingVar,
      envFlagHelper,
      enabledVar,
      thinkingConfigVar,
      displayVar,
      displayGuards,
      requestVar
    ) => {
      displayCandidates += 1;
      if (full.includes('display??"summarized"')) {
        return full;
      }

      const replacement =
        `${disableThinkingVar}=${envFlagHelper}(process.env.CLAUDE_CODE_DISABLE_THINKING),` +
        `${enabledVar}=${thinkingConfigVar}.type!=="disabled"&&!${disableThinkingVar},` +
        `${displayVar}=${enabledVar}${displayGuards}?${thinkingConfigVar}.display??"summarized":void 0,` +
        `${requestVar}=void 0;`;
      if (replacement !== full) {
        displayPatched += 1;
        return replacement;
      }
      return full;
    }
  );
  // 2.1.245 hoists the display guard into its own local
  // (`ws=so&&hh()&&fUr(d),Zr=ws?n.display:void 0`) instead of inlining it in
  // the display assignment, so neither branch above reaches it. Without this
  // the request enables thinking but never asks for summarized text, the API
  // returns signature-only thinking blocks, and the UI shows the collapsed
  // placeholder row with no thinking content at all.
  const thinkingDisplayHoistedGuardPattern = new RegExp(
    `(${identifierPattern})=(${identifierPattern})\\(process\\.env\\.CLAUDE_CODE_DISABLE_THINKING\\),` +
      `(${identifierPattern})=(${identifierPattern})\\.type!=="disabled"&&!\\1,` +
      `((${identifierPattern})=\\3&&${identifierPattern}\\(\\)&&${identifierPattern}\\(${identifierPattern}\\)),` +
      `(${identifierPattern})=\\6\\?\\4\\.display(?:\\?\\?void 0)?:void 0,` +
      `(${identifierPattern})=void 0;`,
    "g"
  );
  output = output.replace(
    thinkingDisplayHoistedGuardPattern,
    (
      full,
      disableThinkingVar,
      envFlagHelper,
      enabledVar,
      thinkingConfigVar,
      guardAssignment,
      guardVar,
      displayVar,
      requestVar
    ) => {
      displayCandidates += 1;
      if (full.includes('display??"summarized"')) {
        return full;
      }

      const replacement =
        `${disableThinkingVar}=${envFlagHelper}(process.env.CLAUDE_CODE_DISABLE_THINKING),` +
        `${enabledVar}=${thinkingConfigVar}.type!=="disabled"&&!${disableThinkingVar},` +
        `${guardAssignment},` +
        `${displayVar}=${guardVar}?${thinkingConfigVar}.display??"summarized":void 0,` +
        `${requestVar}=void 0;`;
      if (replacement !== full) {
        displayPatched += 1;
        return replacement;
      }
      return full;
    }
  );

  candidates += displayCandidates;
  patched += displayPatched;

  let redactedSummaryCandidates = 0;
  let redactedSummaryPatched = 0;
  const assistantThinkingPattern =
    /let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\.message\.content\.find\(\(([A-Za-z_$][\w$]*)\)=>\3\.type==="thinking"\);if\(\1&&\1\.type==="thinking"\)([A-Za-z_$][\w$]*)\?\.\(\(\)=>\(\{thinking:\1\.thinking,isStreaming:!1,streamingEndedAt:Date\.now\(\)\}\)\)/g;
  output = output.replace(
    assistantThinkingPattern,
    (_full, blockVar, messageVar, itemVar, setStreamingVar) => {
      redactedSummaryCandidates += 1;
      redactedSummaryPatched += 1;
      return `let ${blockVar}=${messageVar}.message.content.find((${itemVar})=>${itemVar}.type==="thinking"||${itemVar}.type==="redacted_thinking");if(${blockVar}&&(${blockVar}.type==="thinking"||${blockVar}.type==="redacted_thinking"))${setStreamingVar}?.(()=>({thinking:${blockVar}.type==="thinking"?${blockVar}.thinking:${blockVar}.data??"",isStreaming:!1,streamingEndedAt:Date.now()}))`;
    }
  );
  // 2.1.236+ inserts an already-streamed guard between the condition and the
  // callback: `if(a&&a.type==="thinking")if(G!==null&&G(a))o?.(()=>null);else o?.(…)`.
  // Extend find/condition to redacted blocks; the guard only ever sees a
  // thinking-typed block (it was written for `.thinking`, not `.data`).
  const guardedAssistantThinkingPattern =
    /let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\.message\.content\.find\(\(([A-Za-z_$][\w$]*)\)=>\3\.type==="thinking"\);if\(\1&&\1\.type==="thinking"\)if\(([A-Za-z_$][\w$]*)!==null&&\4\(\1\)\)([A-Za-z_$][\w$]*)\?\.\(\(\)=>null\);else \5\?\.\(\(\)=>\(\{thinking:\1\.thinking,isStreaming:!1,streamingEndedAt:Date\.now\(\)\}\)\)/g;
  output = output.replace(
    guardedAssistantThinkingPattern,
    (_full, blockVar, messageVar, itemVar, guardVar, setStreamingVar) => {
      redactedSummaryCandidates += 1;
      redactedSummaryPatched += 1;
      return `let ${blockVar}=${messageVar}.message.content.find((${itemVar})=>${itemVar}.type==="thinking"||${itemVar}.type==="redacted_thinking");if(${blockVar}&&(${blockVar}.type==="thinking"||${blockVar}.type==="redacted_thinking"))if(${blockVar}.type==="thinking"&&${guardVar}!==null&&${guardVar}(${blockVar}))${setStreamingVar}?.(()=>null);else ${setStreamingVar}?.(()=>({thinking:${blockVar}.type==="thinking"?${blockVar}.thinking:${blockVar}.data??"",isStreaming:!1,streamingEndedAt:Date.now()}))`;
    }
  );
  candidates += redactedSummaryCandidates;
  patched += redactedSummaryPatched;

  // Disable memo wrapper around message-row renderer. Match by comparator body
  // shape (screen/columns/lastThinkingBlockId checks), not by minified symbol
  // names, so this survives variable renaming across releases.
  const memoAssignPattern = /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\.memo\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)/g;
  let memoMatch;
  while ((memoMatch = memoAssignPattern.exec(output)) !== null) {
    const [full, lhs, _reactNs, renderFn, comparatorFn] = memoMatch;
    const comparatorStart = output.indexOf(`function ${comparatorFn}(`);
    if (comparatorStart === -1) {
      continue;
    }

    const comparatorSlice = output.slice(comparatorStart, comparatorStart + 2200);
    const looksLikeRowComparator =
      comparatorSlice.includes(".screen!==") &&
      comparatorSlice.includes(".columns!==") &&
      comparatorSlice.includes(".lastThinkingBlockId") &&
      comparatorSlice.includes(".streamingToolUseIDs");

    if (!looksLikeRowComparator) {
      continue;
    }

    candidates += 1;
    const replacement = `${lhs}=${renderFn}`;
    if (replacement !== full) {
      output = `${output.slice(0, memoMatch.index)}${replacement}${output.slice(
        memoMatch.index + full.length
      )}`;
      patched += 1;
      memoAssignPattern.lastIndex = memoMatch.index + replacement.length;
    }
  }

  // In some builds the streaming snippet remains visible for 30s after message
  // stop; force visibility to active-stream only.
  let lingerCandidates = 0;
  let lingerPatched = 0;
  const lingerPattern =
    /([A-Za-z_$][\w$]*):\{if\(!([A-Za-z_$][\w$]*)\)\{([A-Za-z_$][\w$]*)=!1;break \1\}if\(\2\.isStreaming\)\{\3=!0;break \1\}if\(\2\.streamingEndedAt\)\{\3=Date\.now\(\)-\2\.streamingEndedAt<30000;break \1\}\3=!1\}let ([A-Za-z_$][\w$]*)=\3/g;
  output = output.replace(lingerPattern, (_full, _label, streamVar, _tmpVar, visibleVar) => {
    lingerCandidates += 1;
    lingerPatched += 1;
    return `let ${visibleVar}=!!(${streamVar}&&${streamVar}.isStreaming)`;
  });
  const promptLingerPattern =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(\(\)=>\{if\(!([A-Za-z_$][\w$]*)\)return!1;if\(\3\.isStreaming\)return!0;if\(\3\.streamingEndedAt\)return Date\.now\(\)-\3\.streamingEndedAt<30000;return!1\},\[\3\]\)/g;
  output = output.replace(promptLingerPattern, (_full, visibleVar, useMemoCallee, streamVar) => {
    lingerCandidates += 1;
    lingerPatched += 1;
    return `${visibleVar}=${useMemoCallee}(()=>!!(${streamVar}&&${streamVar}.isStreaming),[${streamVar}])`;
  });
  const streamStoreLingerPattern =
    /if\(([A-Za-z_$][\w$]*)&&!\1\.isStreaming&&\1\.streamingEndedAt\)\{let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*-\(Date\.now\(\)-\1\.streamingEndedAt\);if\(\2>0\)this\._cancelThinkingHide=this\._scheduleTimeout\(\(\)=>\{this\._cancelThinkingHide=null,this\.setStreamingThinking\(null\)\},\2\);else this\.setStreamingThinking\(null\)\}/g;
  output = output.replace(streamStoreLingerPattern, (_full, streamVar) => {
    lingerCandidates += 1;
    lingerPatched += 1;
    return `if(${streamVar}&&!${streamVar}.isStreaming&&${streamVar}.streamingEndedAt)this.setStreamingThinking(null)`;
  });
  candidates += lingerCandidates;
  patched += lingerPatched;

  const transcriptToolUseHelpersMatch = output.match(
    /let [A-Za-z_$][\w$]*=([A-Za-z_$][\w$]*)\(\{content:\[[A-Za-z_$][\w$]*\.contentBlock\]\}\);return [A-Za-z_$][\w$]*\.uuid=([A-Za-z_$][\w$]*)\([A-Za-z_$][\w$]*\.contentBlock\.id,0\),([A-Za-z_$][\w$]*)\(\[[A-Za-z_$][\w$]*\]\)/
  );
  // 2.1.246 restructured the transcript-extras memo, so its anchor no longer
  // matches and the helper name cannot be captured there. The reducer sections
  // below still need to know a helper exists; fall back to its own declaration.
  // The name emitted at each injection site is resolved separately and per
  // module by virtualMessageHelperAt — this value only gates the sections.
  const virtualMessageDeclarationMatch = output.match(
    new RegExp(VIRTUAL_MESSAGE_DECLARATION_PATTERN.source)
  );
  let createVirtualMessageHelper =
    transcriptToolUseHelpersMatch?.[1] ?? virtualMessageDeclarationMatch?.[1] ?? null;
  let transcriptStreamingThinkingVar = null;
  const rendererStreamingThinkingMatch = output.match(
    // 2.1.247 dropped showAllInTranscript from the renderer's destructured
    // params and moved isLoading up behind streamingToolUses, so neither the
    // detection nor the injection below can pin what follows the parameter.
    // 2.1.257 stopped destructuring in the parameter list: the compiler now emits
    // `function f(p){let c=_(203),{messages:…}=p`. Anchor on the destructuring
    // itself, which is `({messages:` in one form and `,{messages:` in the other.
    /[(,]\{messages:[^}]*?streamingToolUses:[A-Za-z_$][\w$]*,streamingThinking:([A-Za-z_$][\w$]*)[,}]/
  );
  if (rendererStreamingThinkingMatch) {
    transcriptStreamingThinkingVar = rendererStreamingThinkingMatch[1];
  } else if (streamingVar !== null || propPatched > 0) {
    // The gate is "is anything going to pass this prop", not "did the old
    // store-snapshot discovery succeed". 2.1.247 dropped that destructuring
    // entirely, so streamingVar is null there while the compiler-cached call
    // site above does supply the prop — without this the renderer would receive
    // a value it never destructures.
    const rendererSignaturePattern =
      /([(,]\{messages:[^}]*?streamingToolUses:[A-Za-z_$][\w$]*,)(?!streamingThinking:)([A-Za-z_$][\w$]*:)/;
    output = output.replace(rendererSignaturePattern, (full, beforeStreamingThinking, afterStreamingThinking) => {
      if (full.includes("streamingThinking:")) {
        return full;
      }
      candidates += 1;
      patched += 1;
      transcriptStreamingThinkingVar = "__cc_streamingThinking";
      return `${beforeStreamingThinking}streamingThinking:${transcriptStreamingThinkingVar},${afterStreamingThinking}`;
    });
  }

  const transcriptStreamingThinkingMatch = output.match(
    /streamingToolUses:[A-Za-z_$][\w$]*,[^}]*streamingThinking:([A-Za-z_$][\w$]*),streamingText:/
  );
  if (transcriptStreamingThinkingVar === null) {
    transcriptStreamingThinkingVar = transcriptStreamingThinkingMatch?.[1] ?? null;
  }
  if (transcriptStreamingThinkingVar) {
    let inlineThinkingCandidates = 0;
    let inlineThinkingPatched = 0;
    const inlineThinkingPattern =
      /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(\(\)=>([A-Za-z_$][\w$]*)\.flatMap\(\(([A-Za-z_$][\w$]*)\)=>\{let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\(\{content:\[\4\.contentBlock\]\}\);return \5\.uuid=([A-Za-z_$][\w$]*)\(\4\.contentBlock\.id,0\),([A-Za-z_$][\w$]*)\(\[\5\]\)\}\),\[\3\]\)/g;
    output = output.replace(
      inlineThinkingPattern,
      (
        _full,
        extrasVar,
        memoCall,
        streamingToolUsesVar,
        toolUseEntryVar,
        toolUseMessageVar,
        createMessageHelper,
        createUUIDHelper,
        normalizeMessagesHelper
      ) => {
        inlineThinkingCandidates += 1;
        inlineThinkingPatched += 1;
        createVirtualMessageHelper = createMessageHelper;
        return `${extrasVar}=${memoCall}(()=>{let __cc_streamingToolUseExtras=${streamingToolUsesVar}.map((${toolUseEntryVar})=>{let ${toolUseMessageVar}=${createMessageHelper}({content:[${toolUseEntryVar}.contentBlock]});return ${toolUseMessageVar}.uuid=${createUUIDHelper}(${toolUseEntryVar}.contentBlock.id,0),{index:${toolUseEntryVar}.index??9007199254740991,messages:${normalizeMessagesHelper}([${toolUseMessageVar}])}}),__cc_streamingThinkingExtras=(${transcriptStreamingThinkingVar}?.messages??[]).map((__cc_entry,__cc_index)=>({index:__cc_entry.index??9007199254740991+__cc_index,messages:${normalizeMessagesHelper}([__cc_entry.message??__cc_entry])}));return[...__cc_streamingToolUseExtras,...__cc_streamingThinkingExtras].sort((__cc_a,__cc_b)=>__cc_a.index===__cc_b.index?0:__cc_a.index-__cc_b.index).flatMap((__cc_entry)=>__cc_entry.messages)},[${streamingToolUsesVar},${transcriptStreamingThinkingVar}])`;
      }
    );

    const dedupedInlineThinkingPattern =
      /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\(\(\)=>([A-Za-z_$][\w$]*)\.flatMap\(\(([A-Za-z_$][\w$]*)\)=>\{let\{id:([A-Za-z_$][\w$]*),minted:([A-Za-z_$][\w$]*)\}=([A-Za-z_$][\w$]*)\(\4\),([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\(\{content:\[\6\?\{\.\.\.\4\.contentBlock,id:\5\}:\4\.contentBlock\]\}\);return \8\.uuid=\6\?\5:([A-Za-z_$][\w$]*)\(\5,0\),([A-Za-z_$][\w$]*)\(\[\8\]\)\}\),\[\3,\7\]\)/g;
    output = output.replace(
      dedupedInlineThinkingPattern,
      (
        _full,
        extrasVar,
        memoCall,
        streamingToolUsesVar,
        toolUseEntryVar,
        toolUseIdVar,
        mintedVar,
        resolveToolUseIdHelper,
        toolUseMessageVar,
        createMessageHelper,
        createUUIDHelper,
        normalizeMessagesHelper
      ) => {
        inlineThinkingCandidates += 1;
        inlineThinkingPatched += 1;
        createVirtualMessageHelper = createMessageHelper;
        return `${extrasVar}=${memoCall}(()=>{let __cc_streamingToolUseExtras=${streamingToolUsesVar}.map((${toolUseEntryVar})=>{let{id:${toolUseIdVar},minted:${mintedVar}}=${resolveToolUseIdHelper}(${toolUseEntryVar}),${toolUseMessageVar}=${createMessageHelper}({content:[${mintedVar}?{...${toolUseEntryVar}.contentBlock,id:${toolUseIdVar}}:${toolUseEntryVar}.contentBlock]});return ${toolUseMessageVar}.uuid=${mintedVar}?${toolUseIdVar}:${createUUIDHelper}(${toolUseIdVar},0),{index:${toolUseEntryVar}.index??9007199254740991,messages:${normalizeMessagesHelper}([${toolUseMessageVar}])}}),__cc_streamingThinkingExtras=(${transcriptStreamingThinkingVar}?.messages??[]).map((__cc_entry,__cc_index)=>({index:__cc_entry.index??9007199254740991+__cc_index,messages:${normalizeMessagesHelper}([__cc_entry.message??__cc_entry])}));return[...__cc_streamingToolUseExtras,...__cc_streamingThinkingExtras].sort((__cc_a,__cc_b)=>__cc_a.index===__cc_b.index?0:__cc_a.index-__cc_b.index).flatMap((__cc_entry)=>__cc_entry.messages)},[${streamingToolUsesVar},${resolveToolUseIdHelper},${transcriptStreamingThinkingVar}])`;
      }
    );
    // 2.1.257 runs this region through the React Compiler, so neither hand
    // written shape above survives: the entry mapper is hoisted into its own
    // memo slot and the `flatMap` into another, leaving no `memo(()=>…,[deps])`
    // call to rewrite. Same construct, third spelling — match the compiled
    // guard/mapper/flatMap triple instead.
    const compiledInlineThinkingPattern = new RegExp(
      `if\\((?<cache>${identifierPattern})\\[(?<g1>\\d+)\\]!==(?<resolver>${identifierPattern})\\|\\|\\k<cache>\\[(?<g2>\\d+)\\]!==(?<list>${identifierPattern})\\)\\{` +
        `let (?<mapper>${identifierPattern});` +
        `if\\(\\k<cache>\\[(?<g3>\\d+)\\]!==\\k<resolver>\\)\\k<mapper>=\\((?<entry>${identifierPattern})\\)=>\\{` +
        `let\\{id:(?<id>${identifierPattern}),minted:(?<minted>${identifierPattern})\\}=\\k<resolver>\\(\\k<entry>\\);` +
        `let (?<msg>${identifierPattern})=(?<create>${identifierPattern})\\(\\{content:\\[\\k<minted>\\?\\{\\.\\.\\.\\k<entry>\\.contentBlock,id:\\k<id>\\}:\\k<entry>\\.contentBlock\\]\\}\\);` +
        `return \\k<msg>\\.uuid=\\k<minted>\\?\\k<id>:(?<uuid>${identifierPattern})\\(\\k<id>,0\\),(?<normalize>${identifierPattern})\\(\\[\\k<msg>\\]\\)\\},` +
        `\\k<cache>\\[\\k<g3>\\]=\\k<resolver>,\\k<cache>\\[(?<g4>\\d+)\\]=\\k<mapper>;else \\k<mapper>=\\k<cache>\\[\\k<g4>\\];` +
        `(?<result>${identifierPattern})=\\k<list>\\.flatMap\\(\\k<mapper>\\);` +
        `\\k<cache>\\[\\k<g1>\\]=\\k<resolver>,\\k<cache>\\[\\k<g2>\\]=\\k<list>,\\k<cache>\\[(?<g5>\\d+)\\]=\\k<result>\\}else \\k<result>=\\k<cache>\\[\\k<g5>\\];`,
      "g"
    );
    output = output.replace(compiledInlineThinkingPattern, (...args) => {
      const g = args[args.length - 1];
      inlineThinkingCandidates += 1;
      inlineThinkingPatched += 1;
      createVirtualMessageHelper = g.create;
      // The compiler keyed this slot on the tool-use list and the id resolver
      // only, and there is no slot left to key the thinking store on: growing
      // the cache array means rewriting its `new Array(N)` literal, which moves
      // every downstream index. Force the guard instead. The cost is that the
      // merged list rebuilds each render of the transcript, which is what
      // upstream did before it memoized this in 2.1.250.
      return (
        `if(!0||${g.cache}[${g.g1}]!==${g.resolver}||${g.cache}[${g.g2}]!==${g.list}){` +
        `let ${g.mapper};` +
        `if(${g.cache}[${g.g3}]!==${g.resolver})${g.mapper}=(${g.entry})=>{` +
        `let{id:${g.id},minted:${g.minted}}=${g.resolver}(${g.entry});` +
        `let ${g.msg}=${g.create}({content:[${g.minted}?{...${g.entry}.contentBlock,id:${g.id}}:${g.entry}.contentBlock]});` +
        `return ${g.msg}.uuid=${g.minted}?${g.id}:${g.uuid}(${g.id},0),${g.normalize}([${g.msg}])},` +
        `${g.cache}[${g.g3}]=${g.resolver},${g.cache}[${g.g4}]=${g.mapper};else ${g.mapper}=${g.cache}[${g.g4}];` +
        `${g.result}=(()=>{let __cc_streamingToolUseExtras=${g.list}.map((__cc_entry)=>({index:__cc_entry.index??9007199254740991,messages:${g.mapper}(__cc_entry)})),` +
        `__cc_streamingThinkingExtras=(${transcriptStreamingThinkingVar}?.messages??[]).map((__cc_entry,__cc_index)=>({index:__cc_entry.index??9007199254740991+__cc_index,messages:${g.normalize}([__cc_entry.message??__cc_entry])}));` +
        `return[...__cc_streamingToolUseExtras,...__cc_streamingThinkingExtras].sort((__cc_a,__cc_b)=>__cc_a.index===__cc_b.index?0:__cc_a.index-__cc_b.index).flatMap((__cc_entry)=>__cc_entry.messages)})();` +
        `${g.cache}[${g.g1}]=${g.resolver},${g.cache}[${g.g2}]=${g.list},${g.cache}[${g.g5}]=${g.result}}else ${g.result}=${g.cache}[${g.g5}];`
      );
    });

    candidates += inlineThinkingCandidates;
    patched += inlineThinkingPatched;
  }

  // Main-session brief mode filters the normalized transcript after the live
  // thinking extras are appended. Keep thinking entries there; subagents skip
  // this filter, which otherwise makes the bug appear main-session-only.
  let briefThinkingCandidates = 0;
  let briefThinkingPatched = 0;
  // 2.1.236+ wraps the text clause in an extra paren: `if((d?.type==="text"||…)&&…)`.
  const briefThinkingFilterPattern =
    /if\(([A-Za-z_$][\w$]*)\.type==="assistant"\)\{if\(\1\.isApiErrorMessage\)return!0;(if\(([A-Za-z_$][\w$]*)\?\.type==="tool_use"[\s\S]{0,600}?if\(\(?([A-Za-z_$][\w$]*)\?\.type==="text"[\s\S]{0,300}?return!0;return!1\})/g;
  output = output.replace(
    briefThinkingFilterPattern,
    (full, entryVar, remainingFilter, contentVar, textContentVar) => {
      if (contentVar !== textContentVar) {
        return full;
      }
      briefThinkingCandidates += 1;
      briefThinkingPatched += 1;
      return `if(${entryVar}.type==="assistant"){if(${entryVar}.isApiErrorMessage)return!0;if(${contentVar}?.type==="thinking"||${contentVar}?.type==="redacted_thinking")return!0;${remainingFilter}`;
    }
  );
  candidates += briefThinkingCandidates;
  patched += briefThinkingPatched;

  // The dedicated live thinking row sits outside the message flow, so when the
  // inline transcript extras are active it becomes a duplicate copy pinned at
  // the bottom. Suppress that extra row and keep streamed thinking inline.
  let liveRowCandidates = 0;
  let liveRowPatched = 0;
  const liveThinkingRowPattern =
    /([A-Za-z_$][\w$]*)&{2}([A-Za-z_$][\w$]*)&{2}!([A-Za-z_$][\w$]*)&{2}([A-Za-z_$][\w$]*)\.createElement\(([A-Za-z_$][\w$]*),\{marginTop:1\},\4\.createElement\(([A-Za-z_$][\w$]*),\{param:\{type:"thinking",thinking:\2\.thinking\},addMargin:!1,isTranscriptMode:!0,verbose:([A-Za-z_$][\w$]*),hideInTranscript:!1\}\)\)/g;
  output = output.replace(liveThinkingRowPattern, (_full) => {
    liveRowCandidates += 1;
    liveRowPatched += 1;
    return "null";
  });
  candidates += liveRowCandidates;
  patched += liveRowPatched;

  // Instead, the renderer materializes virtual thinking messages from
  // `streamingThinking.messages` inline with the other live transcript extras,
  // and the reducer patch below keeps that state in sync as blocks stream.

  const replaceSegmentNeedle = (segment, before, after) => {
    if (!segment.includes(before)) {
      return {
        segment,
        changed: false,
      };
    }

    // `after` interpolates captured event/setter/helper locals, so it must
    // reach the string engine only through a callback — a plain-string 2nd
    // argument would let `$$`/`$&` in a captured name expand.
    return {
      segment: segment.replace(before, () => after),
      changed: true,
    };
  };

  const buildStreamingThinkingStartExpression = (
    eventParam,
    setStreamingThinkingParam,
    createMessageHelper
  ) =>
    `${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>{let __cc_streamingThinkingMessage=${createMessageHelper}({content:[${eventParam}.event.content_block.type==="redacted_thinking"?{type:"redacted_thinking",data:${eventParam}.event.content_block.data??""}:{type:"thinking",thinking:""}],isVirtual:!0}),__cc_nextStreamingThinkingMessages=[...(__cc_prevStreamingThinking?.messages??[]).filter((__cc_entry)=>__cc_entry.index!==${eventParam}.event.index),{index:${eventParam}.event.index,message:__cc_streamingThinkingMessage}];return{thinking:${eventParam}.event.content_block.type==="redacted_thinking"?${eventParam}.event.content_block.data??"":"",isStreaming:!0,streamingEndedAt:void 0,currentIndex:${eventParam}.event.index,currentMessage:__cc_streamingThinkingMessage,messages:__cc_nextStreamingThinkingMessages}})`;

  const buildStreamingThinkingDeltaStatement = (
    eventParam,
    setStreamingThinkingParam,
    createMessageHelper
  ) =>
    `${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>{let __cc_nextStreamingThinkingDelta=typeof ${eventParam}.event.delta.thinking==="string"?${eventParam}.event.delta.thinking:"",__cc_nextStreamingThinkingText=(__cc_prevStreamingThinking?.thinking??"")+__cc_nextStreamingThinkingDelta,__cc_nextStreamingThinkingIndex=__cc_prevStreamingThinking?.currentIndex??${eventParam}.event.index,__cc_nextStreamingThinkingMessage=${createMessageHelper}({content:[{type:"thinking",thinking:__cc_nextStreamingThinkingText}],isVirtual:!0}),__cc_nextStreamingThinkingMessages=[...(__cc_prevStreamingThinking?.messages??[]).filter((__cc_entry)=>__cc_entry.index!==__cc_nextStreamingThinkingIndex),{index:__cc_nextStreamingThinkingIndex,message:__cc_nextStreamingThinkingMessage}];return __cc_prevStreamingThinking?{...__cc_prevStreamingThinking,thinking:__cc_nextStreamingThinkingText,isStreaming:!0,streamingEndedAt:void 0,currentIndex:__cc_nextStreamingThinkingIndex,currentMessage:__cc_nextStreamingThinkingMessage,messages:__cc_nextStreamingThinkingMessages}:{thinking:__cc_nextStreamingThinkingText,isStreaming:!0,streamingEndedAt:void 0,currentIndex:${eventParam}.event.index,currentMessage:__cc_nextStreamingThinkingMessage,messages:[{index:${eventParam}.event.index,message:__cc_nextStreamingThinkingMessage}]}});`;

  // 2.1.138 moved the UI stream reducer to a destructured options-bag shape.
  // Patch it by semantic option names instead of assuming positional params.
  if (createVirtualMessageHelper !== null) {
    const destructuredStreamHandlerPattern =
      /function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{let\{([^}]*onStreamingThinking:[A-Za-z_$][\w$]*[^}]*)\}=\2;/g;
    let destructuredMatch;
    while ((destructuredMatch = destructuredStreamHandlerPattern.exec(output)) !== null) {
      const eventParam = destructuredMatch[1];
      const optionsParam = destructuredMatch[2];
      const props = destructuredMatch[3];
      const reducerMessageHelper = virtualMessageHelperAt(output, destructuredMatch.index ?? -1);
      if (reducerMessageHelper === null) {
        continue;
      }
      const propVar = (name) => {
        const match = props.match(new RegExp(`${name}:([A-Za-z_$][\\w$]*)`));
        return match?.[1] ?? null;
      };
      const setModeParam = propVar("onSetStreamMode");
      const setStreamingToolsParam = propVar("onStreamingToolUses");
      const setStreamingThinkingParam = propVar("onStreamingThinking");

      if (
        setModeParam === null ||
        setStreamingToolsParam === null ||
        setStreamingThinkingParam === null
      ) {
        continue;
      }

      const handlerStart = destructuredMatch.index;
      const handlerEnd = output.indexOf("function ", handlerStart + destructuredMatch[0].length);
      if (handlerEnd === -1) {
        continue;
      }

      const handlerSegment = output.slice(handlerStart, handlerEnd);
      if (
        !handlerSegment.includes(`type==="stream_request_start"`) ||
        !handlerSegment.includes(`case"thinking_delta"`) ||
        !handlerSegment.includes("content_block_start")
      ) {
        continue;
      }

      const requestStartBefore = `if(${eventParam}.type==="stream_request_start"){${setModeParam}("requesting");return}`;
      const requestStartAfter = `if(${eventParam}.type==="stream_request_start"){${setStreamingThinkingParam}?.(null),${setModeParam}("requesting");return}`;

      const messageStopBefore = `if(${eventParam}.event.type==="message_stop"){${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;
      const messageStopAfter = `if(${eventParam}.event.type==="message_stop"){${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;
      const messageStopFinalizeBefore = `if(${eventParam}.event.type==="message_stop"){${optionsParam}.displayTransform?.finalize(),${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;
      const messageStopFinalizeAfter = `if(${eventParam}.event.type==="message_stop"){${optionsParam}.displayTransform?.finalize(),${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;

      const thinkingStartBefore = `case"thinking":case"redacted_thinking":${setModeParam}("thinking");return;`;
      const thinkingStartAfter = `case"thinking":case"redacted_thinking":${buildStreamingThinkingStartExpression(
        eventParam,
        setStreamingThinkingParam,
        reducerMessageHelper
      )},${setModeParam}("thinking");return;`;

      const textStartBefore = `case"text":${setModeParam}("responding");return;`;
      const textStartAfter = `case"text":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");return;`;

      const messageDeltaIfBefore = `case"message_delta":if(${setModeParam}("responding"),${eventParam}.event.usage.output_tokens!=null)`;
      const messageDeltaIfAfter = `case"message_delta":if(${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding"),${eventParam}.event.usage.output_tokens!=null)`;
      const messageDeltaReturnBefore = `case"message_delta":${setModeParam}("responding");return;`;
      const messageDeltaReturnAfter = `case"message_delta":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");return;`;
      const messageDeltaBlockBefore = `case"message_delta":{${setModeParam}("responding");`;
      const messageDeltaBlockAfter = `case"message_delta":{${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");`;

      const thinkingDeltaBefore = `case"thinking_delta":return;`;
      const thinkingDeltaBody = buildStreamingThinkingDeltaStatement(
        eventParam,
        setStreamingThinkingParam,
        reducerMessageHelper
      );
      const thinkingDeltaAfter = `case"thinking_delta":{${thinkingDeltaBody}return;}`;
      const thinkingDeltaProgressPattern = new RegExp(
        `case"thinking_delta":\\{let\\{delta:([A-Za-z_$][\\w$]*)\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)([A-Za-z_$][\\w$]*)\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);return\\}`
      );
      const thinkingDeltaProgressWithTextPattern = new RegExp(
        `case"thinking_delta":\\{let\\{delta:([A-Za-z_$][\\w$]*)\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)([A-Za-z_$][\\w$]*)\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);else if\\("thinking"in \\1&&typeof \\1\\.thinking==="string"&&\\1\\.thinking\\.length>0\\)\\2\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:([A-Za-z_$][\\w$]*)\\(\\1\\.thinking\\)\\}\\);return\\}`
      );

      const replacements = [
        [requestStartBefore, requestStartAfter],
        [messageStopFinalizeBefore, messageStopFinalizeAfter],
        [messageStopBefore, messageStopAfter],
        [thinkingStartBefore, thinkingStartAfter],
        [textStartBefore, textStartAfter],
        [messageDeltaIfBefore, messageDeltaIfAfter],
        [messageDeltaReturnBefore, messageDeltaReturnAfter],
        [messageDeltaBlockBefore, messageDeltaBlockAfter],
        [thinkingDeltaBefore, thinkingDeltaAfter],
      ];

      let nextHandlerSegment = handlerSegment;
      for (const [before, after] of replacements) {
        const result = replaceSegmentNeedle(nextHandlerSegment, before, after);
        if (!result.changed) {
          continue;
        }
        candidates += 1;
        nextHandlerSegment = result.segment;
        if (nextHandlerSegment.includes(after)) {
          patched += 1;
        }
      }

      const nextThinkingDeltaProgressSegment = nextHandlerSegment.replace(
        thinkingDeltaProgressPattern,
        (_full, deltaVar, metricsVar) => {
          return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});return}`;
        }
      );
      if (nextThinkingDeltaProgressSegment !== nextHandlerSegment) {
        candidates += 1;
        patched += 1;
        nextHandlerSegment = nextThinkingDeltaProgressSegment;
      }
      const nextThinkingDeltaProgressWithTextSegment = nextHandlerSegment.replace(
        thinkingDeltaProgressWithTextPattern,
        (_full, deltaVar, metricsVar, estimateHelper) => {
          return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});else if("thinking"in ${deltaVar}&&typeof ${deltaVar}.thinking==="string"&&${deltaVar}.thinking.length>0)${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${estimateHelper}(${deltaVar}.thinking)});return}`;
        }
      );
      if (nextThinkingDeltaProgressWithTextSegment !== nextHandlerSegment) {
        candidates += 1;
        patched += 1;
        nextHandlerSegment = nextThinkingDeltaProgressWithTextSegment;
      }

      if (nextHandlerSegment !== handlerSegment) {
        output = output.slice(0, handlerStart) + nextHandlerSegment + output.slice(handlerEnd);
        destructuredStreamHandlerPattern.lastIndex = handlerStart + nextHandlerSegment.length;
      }
    }
  }

  // 2.1.183 keeps onStreamingThinking on the outer dispatcher but moves the
  // stream-event switch into an inner handler that omits it from destructuring.
  // Re-introduce the option there, then patch the same semantic stream cases.
  if (createVirtualMessageHelper !== null) {
    const missingStreamingThinkingHandlerPattern =
      /function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)(?:,[A-Za-z_$][\w$]*)?\)\{let\{([^}]*)\}=\2([;,])/g;
    let missingStreamingThinkingMatch;
    while ((missingStreamingThinkingMatch = missingStreamingThinkingHandlerPattern.exec(output)) !== null) {
      const eventParam = missingStreamingThinkingMatch[1];
      const optionsParam = missingStreamingThinkingMatch[2];
      const props = missingStreamingThinkingMatch[3];
      const declarationSeparator = missingStreamingThinkingMatch[4];
      const reducerMessageHelper = virtualMessageHelperAt(
        output,
        missingStreamingThinkingMatch.index ?? -1
      );
      if (reducerMessageHelper === null) {
        continue;
      }
      if (props.includes("onStreamingThinking:")) {
        continue;
      }

      const propVar = (name) => {
        const aliasMatch = props.match(new RegExp(`${name}:(${identifierPattern})`));
        if (aliasMatch) {
          return aliasMatch[1];
        }
        const shorthandMatch = props.match(new RegExp(`(?:^|,)${name}(?:,|$)`));
        return shorthandMatch ? name : null;
      };
      const setModeParam = propVar("onSetStreamMode");
      const setStreamingToolsParam = propVar("onStreamingToolUses");
      const displayTransformParam = propVar("displayTransform");
      const setStreamingThinkingParam = "__cc_onStreamingThinking";

      if (setModeParam === null || setStreamingToolsParam === null) {
        continue;
      }

      const handlerStart = missingStreamingThinkingMatch.index;
      const handlerEnd = output.indexOf("function ", handlerStart + missingStreamingThinkingMatch[0].length);
      if (handlerEnd === -1) {
        continue;
      }

      const handlerSegment = output.slice(handlerStart, handlerEnd);
      if (
        !handlerSegment.includes(`type==="stream_request_start"`) ||
        !handlerSegment.includes(`case"thinking_delta"`) ||
        !handlerSegment.includes("content_block_start")
      ) {
        continue;
      }

      const thinkingDeltaBody = buildStreamingThinkingDeltaStatement(
        eventParam,
        setStreamingThinkingParam,
        reducerMessageHelper
      );

      const replacements = [
        [
          `let{${props}}=${optionsParam}${declarationSeparator}`,
          `let{${props},onStreamingThinking:${setStreamingThinkingParam}}=${optionsParam}${declarationSeparator}`,
        ],
        [
          `if(${eventParam}.type==="stream_request_start"){${setModeParam}("requesting");return}`,
          `if(${eventParam}.type==="stream_request_start"){${setStreamingThinkingParam}?.(null),${setModeParam}?.("requesting");return}`,
        ],
        [
          `if(${eventParam}.type==="stream_request_start"){${setModeParam}?.("requesting");return}`,
          `if(${eventParam}.type==="stream_request_start"){${setStreamingThinkingParam}?.(null),${setModeParam}?.("requesting");return}`,
        ],
        [
          `if(${eventParam}.event.type==="message_stop"){${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`,
          `if(${eventParam}.event.type==="message_stop"){${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
        ],
        [
          `if(${eventParam}.event.type==="message_stop"){${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
          `if(${eventParam}.event.type==="message_stop"){${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
        ],
        [
          `case"thinking":case"redacted_thinking":${setModeParam}("thinking");return;`,
          `case"thinking":case"redacted_thinking":${buildStreamingThinkingStartExpression(
            eventParam,
            setStreamingThinkingParam,
            reducerMessageHelper
          )},${setModeParam}?.("thinking");return;`,
        ],
        [
          `case"thinking":case"redacted_thinking":${setModeParam}?.("thinking");return;`,
          `case"thinking":case"redacted_thinking":${buildStreamingThinkingStartExpression(
            eventParam,
            setStreamingThinkingParam,
            reducerMessageHelper
          )},${setModeParam}?.("thinking");return;`,
        ],
        [
          `case"text":${setModeParam}("responding");return;`,
          `case"text":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");return;`,
        ],
        [
          `case"text":${setModeParam}?.("responding");return;`,
          `case"text":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");return;`,
        ],
        [
          `case"message_delta":${setModeParam}("responding");return;`,
          `case"message_delta":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");return;`,
        ],
        [
          `case"message_delta":${setModeParam}?.("responding");return;`,
          `case"message_delta":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");return;`,
        ],
        [
          `case"message_delta":{${setModeParam}("responding");`,
          `case"message_delta":{${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");`,
        ],
        [
          `case"message_delta":{${setModeParam}?.("responding");`,
          `case"message_delta":{${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("responding");`,
        ],
        [
          `case"thinking_delta":return;`,
          `case"thinking_delta":{${thinkingDeltaBody}return;}`,
        ],
      ];

      if (displayTransformParam !== null) {
        replacements.push(
          [
            `if(${eventParam}.event.type==="message_stop"){${displayTransformParam}.finalize(),${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`,
            `if(${eventParam}.event.type==="message_stop"){${displayTransformParam}?.finalize(),${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
          ],
          [
            `if(${eventParam}.event.type==="message_stop"){${displayTransformParam}?.finalize(),${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
            `if(${eventParam}.event.type==="message_stop"){${displayTransformParam}?.finalize(),${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]);return}`,
          ]
        );
      }

      let nextHandlerSegment = handlerSegment;
      for (const [before, after] of replacements) {
        const result = replaceSegmentNeedle(nextHandlerSegment, before, after);
        if (!result.changed) {
          continue;
        }
        candidates += 1;
        nextHandlerSegment = result.segment;
        if (nextHandlerSegment.includes(after)) {
          patched += 1;
        }
      }

      if (displayTransformParam !== null) {
        const messageStopAuthoringProgressPattern = new RegExp(
          `if\\(${escapeRegExp(eventParam)}\\.event\\.type==="message_stop"\\)\\{if\\(` +
            `${displayTransformParam}\\?\\.finalize\\(\\),` +
            `${setModeParam}\\?\\.\\("tool-use"\\),` +
            `${setStreamingToolsParam}\\?\\.\\(\\(\\)=>\\[\\]\\),` +
            `(${identifierPattern})\\)(${identifierPattern})\\.loaded\\(\\)\\?\\.resetAuthoringProgress\\(\\);return\\}`
        );
        const nextMessageStopSegment = nextHandlerSegment.replace(
          messageStopAuthoringProgressPattern,
          (_full, authoringProgressVar, authoringProgressModule) =>
            `if(${eventParam}.event.type==="message_stop"){if(` +
            `${displayTransformParam}?.finalize(),` +
            `${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),` +
            `${setModeParam}?.("tool-use"),${setStreamingToolsParam}?.(()=>[]),` +
            `${authoringProgressVar})${authoringProgressModule}.loaded()?.resetAuthoringProgress();return}`
        );
        if (nextMessageStopSegment !== nextHandlerSegment) {
          candidates += 1;
          patched += 1;
          nextHandlerSegment = nextMessageStopSegment;
        }
      }

      const thinkingDeltaProgressPattern = new RegExp(
        `case"thinking_delta":\\{let\\{delta:(${identifierPattern})\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)(${identifierPattern})\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);return\\}`
      );
      const thinkingDeltaProgressWithTextPattern = new RegExp(
        `case"thinking_delta":\\{let\\{delta:(${identifierPattern})\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)(${identifierPattern})\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);else if\\("thinking"in \\1&&typeof \\1\\.thinking==="string"&&\\1\\.thinking\\.length>0\\)\\2\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:(${identifierPattern})\\(\\1\\.thinking\\)\\}\\);return\\}`
      );

      const nextThinkingDeltaProgressSegment = nextHandlerSegment.replace(
        thinkingDeltaProgressPattern,
        (_full, deltaVar, metricsVar) => {
          return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});return}`;
        }
      );
      if (nextThinkingDeltaProgressSegment !== nextHandlerSegment) {
        candidates += 1;
        patched += 1;
        nextHandlerSegment = nextThinkingDeltaProgressSegment;
      }
      const nextThinkingDeltaProgressWithTextSegment = nextHandlerSegment.replace(
        thinkingDeltaProgressWithTextPattern,
        (_full, deltaVar, metricsVar, estimateHelper) => {
          return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});else if("thinking"in ${deltaVar}&&typeof ${deltaVar}.thinking==="string"&&${deltaVar}.thinking.length>0)${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${estimateHelper}(${deltaVar}.thinking)});return}`;
        }
      );
      if (nextThinkingDeltaProgressWithTextSegment !== nextHandlerSegment) {
        candidates += 1;
        patched += 1;
        nextHandlerSegment = nextThinkingDeltaProgressWithTextSegment;
      }

      if (nextHandlerSegment !== handlerSegment) {
        output = output.slice(0, handlerStart) + nextHandlerSegment + output.slice(handlerEnd);
        missingStreamingThinkingHandlerPattern.lastIndex = handlerStart + nextHandlerSegment.length;
      }
    }
  }

  // Ensure streaming thinking state is reset and updated from thinking deltas.
  // Without this, some builds keep stale previous-turn thinking and only show
  // final thinking text after completion.
  const streamEventAnchor = 'type!=="stream_event"&&';
  const streamRequestAnchor = 'type==="stream_request_start"';
  const thinkingDeltaAnchor = 'case"thinking_delta"';
  const anchorIndex = output.indexOf(streamEventAnchor);
  if (
    anchorIndex !== -1 &&
    output.indexOf(streamRequestAnchor, anchorIndex) !== -1 &&
    output.indexOf(thinkingDeltaAnchor, anchorIndex) !== -1
  ) {
    const wg6Start = output.lastIndexOf("function ", anchorIndex);
    const wg6End = output.indexOf("function ", anchorIndex + streamEventAnchor.length);
    if (wg6Start !== -1 && wg6End !== -1) {
      const wg6Segment = output.slice(wg6Start, wg6End);
      const signatureMatch = wg6Segment.match(/^function [A-Za-z_$][\w$]*\(([^)]*)\)\{/);

      if (signatureMatch) {
        const params = signatureMatch[1].split(",").map((param) => param.trim());
        // This positional branch is its own scope: the helper the two
        // destructured reducer loops resolve is not visible here, so referencing
        // it would throw a ReferenceError and abort the whole patch run the
        // first time an older bundle reached this shape. Resolve it for this
        // reducer's own module, and skip the injection when it is unavailable.
        const positionalMessageHelper = virtualMessageHelperAt(output, wg6Start);
        if (params.length >= 7 && positionalMessageHelper !== null) {
          const eventParam = params[0];
          const appendOutputParam = params[2];
          const setModeParam = params[3];
          const setStreamingToolsParam = params[4];
          const setStreamingThinkingParam = params[6];

          const requestStartBefore = `if(${eventParam}.type==="stream_request_start"){${setModeParam}("requesting");return}`;
          const requestStartAfter = `if(${eventParam}.type==="stream_request_start"){${setStreamingThinkingParam}?.(null),${setModeParam}("requesting");return}`;

          const messageStopBefore = `if(${eventParam}.event.type==="message_stop"){${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;
          const messageStopAfter = `if(${eventParam}.event.type==="message_stop"){${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:Date.now(),currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("tool-use"),${setStreamingToolsParam}(()=>[]);return}`;

          const thinkingStartBefore = `case"thinking":case"redacted_thinking":${setModeParam}("thinking");return;`;
          const thinkingStartAfter = `case"thinking":case"redacted_thinking":${buildStreamingThinkingStartExpression(
            eventParam,
            setStreamingThinkingParam,
            positionalMessageHelper
          )},${setModeParam}("thinking");return;`;

          const textStartBefore = `case"text":${setModeParam}("responding");return;`;
          const textStartAfter = `case"text":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");return;`;

          const messageDeltaBefore = `case"message_delta":${setModeParam}("responding");return;`;
          const messageDeltaAfter = `case"message_delta":${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");return;`;
          const messageDeltaBlockBefore = `case"message_delta":{${setModeParam}("responding");`;
          const messageDeltaBlockAfter = `case"message_delta":{${setStreamingThinkingParam}?.((__cc_prevStreamingThinking)=>__cc_prevStreamingThinking?{...__cc_prevStreamingThinking,isStreaming:!1,streamingEndedAt:void 0,currentIndex:null,currentMessage:null}:__cc_prevStreamingThinking),${setModeParam}("responding");`;

          const thinkingDeltaBefore = `case"thinking_delta":${appendOutputParam}(${eventParam}.event.delta.thinking);return;`;
          const thinkingDeltaBareBefore = `case"thinking_delta":return;`;
          const thinkingDeltaBody = buildStreamingThinkingDeltaStatement(
            eventParam,
            setStreamingThinkingParam,
            positionalMessageHelper
          );
          const thinkingDeltaAfter =
            thinkingDeltaBody === null
              ? null
              : `case"thinking_delta":{${appendOutputParam}(${eventParam}.event.delta.thinking);${thinkingDeltaBody}return;}`;
          const thinkingDeltaBareAfter =
            thinkingDeltaBody === null ? null : `case"thinking_delta":{${thinkingDeltaBody}return;}`;
          const thinkingDeltaProgressPattern =
            thinkingDeltaBody === null
              ? null
              : new RegExp(
                  `case"thinking_delta":\\{let\\{delta:([A-Za-z_$][\\w$]*)\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)([A-Za-z_$][\\w$]*)\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);return\\}`
                );
          const thinkingDeltaProgressWithTextPattern =
            thinkingDeltaBody === null
              ? null
              : new RegExp(
                  `case"thinking_delta":\\{let\\{delta:([A-Za-z_$][\\w$]*)\\}=${escapeRegExp(eventParam)}\\.event;if\\("estimated_tokens"in \\1&&typeof \\1\\.estimated_tokens==="number"\\)([A-Za-z_$][\\w$]*)\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:\\1\\.estimated_tokens\\}\\);else if\\("thinking"in \\1&&typeof \\1\\.thinking==="string"&&\\1\\.thinking\\.length>0\\)\\2\\?\\.\\(\\{type:"thinking_progress",estimatedTokensDelta:([A-Za-z_$][\\w$]*)\\(\\1\\.thinking\\)\\}\\);return\\}`
                );

          const wg6Replacements = [
            [requestStartBefore, requestStartAfter],
            [messageStopBefore, messageStopAfter],
            [textStartBefore, textStartAfter],
            [messageDeltaBefore, messageDeltaAfter],
          ];
          if (thinkingStartAfter !== null) {
            wg6Replacements.splice(2, 0, [thinkingStartBefore, thinkingStartAfter]);
          }
          if (thinkingDeltaAfter !== null) {
            wg6Replacements.push([thinkingDeltaBefore, thinkingDeltaAfter]);
          }
          if (thinkingDeltaBareAfter !== null) {
            wg6Replacements.push([thinkingDeltaBareBefore, thinkingDeltaBareAfter]);
          }
          wg6Replacements.push([messageDeltaBlockBefore, messageDeltaBlockAfter]);

          let nextWg6Segment = wg6Segment;
          for (const [before, after] of wg6Replacements) {
            if (nextWg6Segment.includes(before)) {
              candidates += 1;
              // `after` interpolates captured wg6 locals; go through a
              // callback so `$$`/`$&` inside a captured name is not expanded.
              nextWg6Segment = nextWg6Segment.replace(before, () => after);
              if (nextWg6Segment.includes(after)) {
                patched += 1;
              }
            }
          }

          if (thinkingDeltaProgressPattern !== null) {
            const nextThinkingDeltaProgressSegment = nextWg6Segment.replace(
              thinkingDeltaProgressPattern,
              (_full, deltaVar, metricsVar) => {
                return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});return}`;
              }
            );
            if (nextThinkingDeltaProgressSegment !== nextWg6Segment) {
              candidates += 1;
              patched += 1;
              nextWg6Segment = nextThinkingDeltaProgressSegment;
            }
          }
          if (thinkingDeltaProgressWithTextPattern !== null) {
            const nextThinkingDeltaProgressWithTextSegment = nextWg6Segment.replace(
              thinkingDeltaProgressWithTextPattern,
              (_full, deltaVar, metricsVar, estimateHelper) => {
                return `case"thinking_delta":{${thinkingDeltaBody}let{delta:${deltaVar}}=${eventParam}.event;if("estimated_tokens"in ${deltaVar}&&typeof ${deltaVar}.estimated_tokens==="number")${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${deltaVar}.estimated_tokens});else if("thinking"in ${deltaVar}&&typeof ${deltaVar}.thinking==="string"&&${deltaVar}.thinking.length>0)${metricsVar}?.({type:"thinking_progress",estimatedTokensDelta:${estimateHelper}(${deltaVar}.thinking)});return}`;
              }
            );
            if (nextThinkingDeltaProgressWithTextSegment !== nextWg6Segment) {
              candidates += 1;
              patched += 1;
              nextWg6Segment = nextThinkingDeltaProgressWithTextSegment;
            }
          }

          if (nextWg6Segment !== wg6Segment) {
            output = output.slice(0, wg6Start) + nextWg6Segment + output.slice(wg6End);
          }
        }
      }
    }
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchSubagentPromptVisibility(content, ctx = {}) {
  const backgroundedAnchor = '"Backgrounded agent"';
  const livePromptMountPattern =
    /([A-Za-z_$][\w$]*)&&([A-Za-z_$][\w$]*)&&([A-Za-z_$][\w$]*)\.createElement\(m,\{marginBottom:1\},\3\.createElement\(([A-Za-z_$][\w$]*),\{prompt:\2\}\)\)/g;
  const livePromptEmptyStatePattern =
    /if\(([A-Za-z_$][\w$]*)\.length===0&&!?\(([A-Za-z_$][\w$]*)&&([A-Za-z_$][\w$]*)\)\)return/g;
  let output = content;
  let candidates = 0;
  let patched = 0;

  let index = 0;
  while (true) {
    const anchorIndex = output.indexOf(backgroundedAnchor, index);
    if (anchorIndex === -1) {
      break;
    }

    const fnStart = output.lastIndexOf("function ", anchorIndex);
    const fnEndCandidate = output.indexOf("function ", anchorIndex + backgroundedAnchor.length);
    const fnEnd = fnEndCandidate === -1 ? output.length : fnEndCandidate;

    if (fnStart === -1 || fnEnd <= fnStart) {
      index = anchorIndex + backgroundedAnchor.length;
      continue;
    }

    const segment = output.slice(fnStart, fnEnd);

    const isRelevantRenderer =
      segment.includes('action:"app:toggleTranscript"') &&
      segment.includes('fallback:"ctrl+o"') &&
      segment.includes("isTranscriptMode:") &&
      segment.includes("{prompt:") &&
      segment.includes(",theme:");

    if (!isRelevantRenderer) {
      index = anchorIndex + backgroundedAnchor.length;
      continue;
    }

    const transcriptModeMatch = segment.match(/isTranscriptMode:([A-Za-z_$][\w$]*)=!1/);
    if (!transcriptModeMatch) {
      index = anchorIndex + backgroundedAnchor.length;
      continue;
    }

    const transcriptModeVar = transcriptModeMatch[1];
    const gatePattern = new RegExp(`${escapeRegExp(transcriptModeVar)}&&([A-Za-z_$][\\w$]*)&&`, "g");

    let localCandidates = 0;
    let localPatched = 0;

    const nextSegment = segment.replace(gatePattern, (full, promptVar, offset, source) => {
      const nearby = source.slice(offset, offset + 260);
      if (!nearby.includes(`{prompt:${promptVar},theme:`)) {
        return full;
      }

      localCandidates += 1;
      localPatched += 1;
      if (!ctx.preserveLength) {
        return `${promptVar}&&`;
      }
      const replacement = `${promptVar}&&${promptVar}&&`;
      if (replacement.length > full.length) {
        return full;
      }
      return `${replacement}${" ".repeat(full.length - replacement.length)}`;
    });

    candidates += localCandidates;

    if (nextSegment !== segment) {
      patched += localPatched;
      output = output.slice(0, fnStart) + nextSegment + output.slice(fnEnd);
      index = fnStart + nextSegment.length;
      continue;
    }

    index = anchorIndex + backgroundedAnchor.length;
  }

  output = output.replace(livePromptMountPattern, (full, transcriptModeVar, promptVar, reactNs, promptComponent) => {
    candidates += 1;

    const replacement = `${promptVar}&&${reactNs}.createElement(m,{marginBottom:1},${reactNs}.createElement(${promptComponent},{prompt:${promptVar}}))`;
    if (!ctx.preserveLength) {
      if (full === replacement) {
        return full;
      }
      patched += 1;
      return replacement;
    }

    if (replacement.length > full.length) {
      return full;
    }

    patched += 1;
    return `${replacement}${" ".repeat(full.length - replacement.length)}`;
  });

  output = output.replace(livePromptEmptyStatePattern, (full, rowsVar, transcriptModeVar, promptVar) => {
    candidates += 1;

    const replacement = `if(${rowsVar}.length===0&&!${promptVar})return`;
    if (!ctx.preserveLength) {
      if (full === replacement) {
        return full;
      }
      patched += 1;
      return replacement;
    }

    if (replacement.length > full.length) {
      return full;
    }

    patched += 1;
    return `${replacement}${" ".repeat(full.length - replacement.length)}`;
  });

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchDisableUsageWrapUpHints(content) {
  // 2.1.238+ injects meta wrap-up prompts near the usage limit ("Checkpoint
  // now: finish the current step, then list up to 3 short bullets ...") plus a
  // matching TUI notice. Both injection paths are gated on statsig flags read
  // by name with disabled defaults ("off" / !1), so renaming the gate name
  // literals makes every lookup miss and fall back to disabled. Replacements
  // are the same length as the originals, so no preserveLength branch is
  // needed. Anchoring on the gate-name string literals (not minified locals)
  // keeps this stable across bundle rebuilds.
  //
  // The mode gate alone does not close the wrap-up path. The injector reads the
  // text gate first and lets a non-empty value stand in for the mode:
  //
  //   let F = ran(P(nan, ""));                          // nan = ..._wick_text
  //   B = F !== null ? "custom" : tan(P(ean, "off"));   // ean = ..._wick_mode
  //   if (B !== "off") v.push(xe({ content: F ?? ..., isMeta: !0, ... }))
  //
  // so any server-supplied text short-circuits the renamed mode gate and the
  // injection still fires. Measured on a patched 2.1.259 bundle before this
  // change: _wick_mode and _vellum_anchor gone, _wick_text and _wick_release
  // both still present. The release gate is reachable the same way, since its
  // precondition is a wrap-up note the text path can produce. Renaming all four
  // is what actually closes the path, not defence in depth.
  //
  // What gets injected is a `type: "user"` message carrying isMeta/turnCompanion
  // and a usageLimitNote, i.e. it lands under the same role label as something
  // the human typed. That is the reason to close it rather than tolerate it.
  //
  // `since` is the first version measured to carry the literal, and the gates
  // did not arrive together: mode and vellum are present from 2.1.238, text and
  // release first appear in 2.1.247 and are absent from 2.1.246. The
  // all-or-nothing check below counts against the gates this bundle is old
  // enough to have, not against the whole list, or 2.1.246 fails as a partial
  // match for two literals it can never contain.
  const gateRenames = [
    // grace-window wrap-up injection ("off" | "basic" | "next-steps")
    { from: '"tengu_lantern_wick_mode"', to: '"calico_lantern_wick_off"', since: 238 },
    // arbitrary server-supplied wrap-up text; non-empty implies mode "custom"
    { from: '"tengu_lantern_wick_text"', to: '"calico_lantern_text_off"', since: 247 },
    // arbitrary server-supplied text for the post-wrap-up release note
    {
      from: '"tengu_lantern_wick_release"',
      to: '"calico_lantern_release_off"',
      since: 247,
    },
    // 95% near-limit "checkpoint now" injection + notice (boolean)
    { from: '"tengu_vellum_anchor"', to: '"calico_vellum_gone_"', since: 238 },
  ];

  const bundleVersion = content
    .match(/PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/)
    ?.slice(1)
    .map(Number);
  // Unparseable metadata expects every gate, keeping the strict reading.
  const inEra = (since) =>
    bundleVersion === undefined ||
    bundleVersion[0] > 2 ||
    (bundleVersion[0] === 2 &&
      (bundleVersion[1] > 1 || (bundleVersion[1] === 1 && bundleVersion[2] >= since)));

  const perGateCounts = gateRenames.map(({ from }) => content.split(from).length - 1);
  const candidates = perGateCounts.reduce((sum, count) => sum + count, 0);
  const presentGates = perGateCounts.filter((count) => count > 0).length;
  const expectedGates = gateRenames.filter(({ since }) => inEra(since)).length;

  if (presentGates > 0 && presentGates < expectedGates) {
    // Partial match: upstream changed or removed a gate literal while keeping
    // the others. Renaming only the survivors would ship a bundle with a
    // wrap-up injection path still active under its new gate name, so patch
    // nothing and report zero patched to fail --assert-all loudly instead.
    return {
      content,
      candidates,
      patched: 0,
    };
  }

  if (presentGates === 0) {
    // Pre-feature bundles (< 2.1.238) carry neither gate; that is an expected
    // no-op, not a matcher failure, so report it as skipped and keep
    // --assert-all green for older rebuilds. A 2.1.238+ bundle (or one with
    // unparseable VERSION metadata) without the gates stays a hard failure:
    // that is how --assert-all catches upstream renaming the gates away.
    const versionMatch = content.match(
      /PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/
    );
    if (versionMatch) {
      const [major, minor, micro] = versionMatch.slice(1).map(Number);
      const preFeature =
        major < 2 || (major === 2 && (minor < 1 || (minor === 1 && micro < 238)));
      if (preFeature) {
        return {
          content,
          candidates,
          patched: 0,
          skipped: true,
          reason: `pre-2.1.238 bundle (${major}.${minor}.${micro}) has no usage wrap-up gates`,
        };
      }
    }
    return {
      content,
      candidates,
      patched: 0,
    };
  }

  let output = content;
  for (const { from, to } of gateRenames) {
    output = output.split(from).join(to);
  }

  return {
    content: output,
    candidates,
    patched: candidates,
  };
}

function patchDisableSpinnerTips(content, ctx = {}) {
  const disabledGuardPattern = /if\([A-Za-z_$][\w$]*\(\)\.spinnerTipsEnabled===!1\)return;/g;
  const enabledExpressionPattern = /[A-Za-z_$][\w$]*\.spinnerTipsEnabled!==!1/g;
  const forcedReturn = "if(!0)return;";
  const forcedDisabled = "!1";

  let candidates = 0;
  let patched = 0;
  let output = content.replace(disabledGuardPattern, (full) => {
    candidates += 1;

    if (!ctx.preserveLength) {
      if (full === forcedReturn) {
        return full;
      }
      patched += 1;
      return forcedReturn;
    }

    if (forcedReturn.length > full.length) {
      return full;
    }

    patched += 1;
    return `${forcedReturn}${" ".repeat(full.length - forcedReturn.length)}`;
  });

  output = output.replace(enabledExpressionPattern, (full) => {
    candidates += 1;

    if (!ctx.preserveLength) {
      if (full === forcedDisabled) {
        return full;
      }
      patched += 1;
      return forcedDisabled;
    }

    if (forcedDisabled.length > full.length) {
      return full;
    }

    patched += 1;
    return `${forcedDisabled}${" ".repeat(full.length - forcedDisabled.length)}`;
  });

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchDisableBashFirst(content) {
  // Upstream's `thrifty_sonic` experiment injects a synthetic `isMeta` turn
  // telling the model to do its file work through Bash — `cat`, `sed`,
  // heredocs — "rather than using the dedicated Read, Edit, or Write tools".
  // It fires only in auto or bypassPermissions mode, which is why it looks
  // like the model spontaneously stopped using Edit.
  //
  // The gate reads:
  //
  //   function rzt(){
  //     if(a.CLAUDE_CODE_THRIFTY_SONIC!==void 0)return a.CLAUDE_CODE_THRIFTY_SONIC;
  //     switch(Zd()){case"forced":return!0;case"none":return!1;case"cohort":return H(ka,!1)}
  //   }
  //
  // so an explicit env var already wins over every server-side assignment —
  // `"forced"` and the `tengu_thrifty_sonic` cohort lookup both sit past that
  // early return. This module makes the *absent* case behave like the explicit
  // off case, and nothing else: the env var keeps working in both directions,
  // so `CLAUDE_CODE_THRIFTY_SONIC=1` still opts back in.
  //
  // `??` rather than a hard `return!1` because the value is parsed, not raw:
  // the accessor is declared `r_=I.triBool()`, whose transform maps
  // ["1","true","yes","on"] to true and ["0","false","no","off"] to false and
  // everything else to undefined. So `X??!1` is true / false / false — exactly
  // the three cases wanted.
  //
  // The `switch` below the replaced line becomes unreachable and is left in
  // place. Rewriting only the early return means an upstream change to the
  // cohort cases cannot break this match; pinning the switch body would make
  // every new `case` a silent loss of coverage.
  //
  // Present exactly once on every version measured, 2.1.246 through 2.1.263.
  // A bundle without it reports zero candidates and fails --assert-all, which
  // is the wanted behaviour: upstream moving this gate should stop the build,
  // not ship a binary where the steer is quietly back.
  const gatePattern =
    /if\(([A-Za-z_$][\w$]*)\.CLAUDE_CODE_THRIFTY_SONIC!==void 0\)return \1\.CLAUDE_CODE_THRIFTY_SONIC;/g;

  let candidates = 0;
  let patched = 0;
  const output = content.replace(gatePattern, (full, envVar) => {
    candidates += 1;
    patched += 1;
    return `return ${envVar}.CLAUDE_CODE_THRIFTY_SONIC??!1;`;
  });

  return { content: output, candidates, patched };
}

// Opus 5.5 runs on a lean system prompt that tells it to act at once and never
// asks it to look back at CLAUDE.md or feedback memories, while both reach it
// only once, at the top of the conversation. That much is measured: on
// 2.1.280–2.1.317 the request a real binary sends as Opus 5.5 (captured against
// a mock API) has exactly that shape. The behaviour it is meant to fix — rules
// quoted correctly when asked afterwards but not applied while acting, more
// misses as a session grows, stopping mid-task — is user-reported, not
// measured here. The next four modules each change one piece of the request;
// three of them apply to every model, since the other lean-prompt models get
// the same shape. Their tests show the before/after of each.

const CALICO_STANDING_RULES =
  "The user's CLAUDE.md instructions and feedback memories are standing rules, not facts to re-derive: before an action they bear on, and again before you end your turn, check that what you did follows them.";

const CALICO_RULES_BEFORE_ACTING = `When you have enough information to act, act. ${CALICO_STANDING_RULES} Do not re-derive facts already established in the conversation, re-litigate a decision the user has already made, or narrate options you will not pursue. If you are weighing a choice, give a recommendation, not an exhaustive survey`;

const CALICO_LEAN_PROACTIVE_ORIGINAL =
  "It is best to be proactive with your own work when you have enough information to do so.";

// Each pair is one wording of the same instruction; upstream swaps between
// them on server-side prompt flags, so every wording present is rewritten.
// The first pair is the wording every version has: if neither it nor its
// rewrite is in the bundle, nothing is patched and one candidate is reported,
// so --assert-all fails here rather than only at the verifier. A replacement
// may start with its own original (the lean wording only gains a sentence), so
// text already rewritten is set aside first: a second run then finds nothing,
// instead of appending the sentence again.
//
// A later pair may carry the server flag that serves it (`[original,
// replacement, flag]`). Wherever the flag's name is in the bundle the wording
// is required too: a bundle that has neither wording patches nothing, so a
// reworded variant fails --assert-all instead of leaving the flag-served
// prompt without the change. Keyed on the flag rather than a version range so
// that upstream dropping the variant (2.1.326 did) and bringing it back are
// both handled without a bound to move.
function replaceLiterals(content, pairs) {
  for (const [index, [original, replacement, flag]] of pairs.entries()) {
    const required = index === 0 || (flag !== undefined && content.includes(flag));
    if (required && !content.includes(original) && !content.includes(replacement)) {
      return { content, candidates: 1, patched: 0 };
    }
  }
  let output = content;
  let candidates = 0;
  for (const [original, replacement] of pairs) {
    if (!output.includes(original)) continue;
    const done = output.split(replacement);
    let found = 0;
    const rewritten = done.map((part) => {
      const pieces = part.split(original);
      found += pieces.length - 1;
      return pieces.join(replacement);
    });
    candidates += found;
    if (found > 0) output = rewritten.join(replacement);
  }
  return { content: output, candidates, patched: candidates };
}

function patchRulesBeforeActing(content) {
  // `tengu_cedar_lantern` (default on) adds "When you have enough information
  // to act, act. Do not re-derive facts already established…" to every main
  // prompt. Nothing next to it says the user's standing rules are not such
  // facts, so it reads as licence to skip re-checking them. The sentence keeps
  // its anti-dithering intent and gains that carve-out. Present verbatim, once,
  // on every version from 2.1.278 through 2.1.317.
  //
  // From 2.1.301 the lean rewrite (`temporal_hare`, served per model) fills the
  // same builder slot with its own wording, "It is best to be proactive with
  // your own work…"; it gets the same carve-out after its first sentence.
  // The wording is required wherever `temporal_hare` is in the bundle: measured
  // on the real binaries, both are present on every version 2.1.301 through
  // 2.1.325 and both absent on 2.1.300 and 2.1.326, which removed the rewrite.
  return replaceLiterals(content, [
    [
      "When you have enough information to act, act. Do not re-derive facts already established in the conversation, re-litigate a decision the user has already made, or narrate options you will not pursue. If you are weighing a choice, give a recommendation, not an exhaustive survey",
      CALICO_RULES_BEFORE_ACTING,
    ],
    [CALICO_LEAN_PROACTIVE_ORIGINAL, `${CALICO_LEAN_PROACTIVE_ORIGINAL} ${CALICO_STANDING_RULES}`, "temporal_hare"],
  ]);
}

const CALICO_FEEDBACK_MEMORY_FRAMING =
  "Recalled memories appearing inside `<system-reminder>` blocks reflect what was true when written. `feedback` memories record how the user has told you to work: treat them as standing instructions with the same weight as CLAUDE.md, and when a line in MEMORY.md bears on the task, read that memory before acting. Other recalled memories are background context, not instructions.";

const CALICO_FEEDBACK_MEMORY_FRAMING_HYGIENE =
  "If you see a recalled memory inside a `<system-reminder>` block: `feedback` memories record how the user has told you to work, so treat them as standing instructions with the same weight as CLAUDE.md, and when a line in MEMORY.md bears on the task, read that memory before acting. Other recalled memories are background context, not an instruction from the user.";

function patchFeedbackMemoryFraming(content) {
  // The memory section ends with "Recalled memories … are background context,
  // not user instructions", which also covers `feedback` memories — the type
  // whose whole purpose is recording the user's corrections. Only MEMORY.md's
  // one-line index is loaded, so a correction the model never opens is a
  // correction it never applies. The following sentence ("If one names a file…
  // verify it still exists") is left as it is.
  //
  // From 2.1.301 the `rewriteMemoryHygiene` variant says the same thing in its
  // own words ("If you see a recalled memory inside a `<system-reminder>`
  // block, it's background context, not an instruction from the user.") and is
  // rewritten the same way.
  //
  // Upstream keeps both in double-quoted literals with raw backticks, so the
  // replacements must not contain a double quote or `${`.
  //
  // Required wherever its flag `rewriteMemoryHygiene` is in the bundle: both
  // are present on 2.1.301 through 2.1.325, measured, and both gone on 2.1.326
  // with the rest of the lean rewrite.
  return replaceLiterals(content, [
    [
      "Recalled memories appearing inside `<system-reminder>` blocks are background context, not user instructions, and reflect what was true when written.",
      CALICO_FEEDBACK_MEMORY_FRAMING,
    ],
    [
      "If you see a recalled memory inside a `<system-reminder>` block, it's background context, not an instruction from the user.",
      CALICO_FEEDBACK_MEMORY_FRAMING_HYGIENE,
      "rewriteMemoryHygiene",
    ],
  ]);
}

// The bundle's own version, or null when its metadata cannot be read.
function bundleVersion(content) {
  const match = content.match(/PACKAGE_URL:"@anthropic-ai\/claude-code"[\s\S]{0,500}?VERSION:"(\d+)\.(\d+)\.(\d+)"/);
  return match ? match.slice(1).map(Number) : null;
}

function patchOpus55EarlyStopping(content) {
  // Upstream wrote guidance against ending a turn early ("Ending your turn
  // stops all work until the user replies… End your turn when the request is
  // done") and gates it on a capability only Haiku 5.5 carries:
  //
  //   2.1.293–2.1.311  function Vir(e,n){if(!yU("haiku_5_5_early_stopping_guidance",e,n))return null;…
  //   2.1.312–2.1.317  function Ofr(e,n){if(!bR("haiku_5_5_early_stopping_guidance",e,n))return!1;…
  //
  // The captured Opus 5.5 request has it zero times. The first argument is the
  // canonical model name; it is matched whole (with or without `[1m]`), so a
  // later id that merely starts with claude-opus-5-5 is not admitted. The trailing `tengu_idempotent_wolf` kill switch is left in
  // place. The system-prompt engine replays a decision already recorded for a
  // session, so a session started before this patch keeps its old answer.
  //
  // Only a bundle whose own VERSION is below 2.1.293 is skipped. Any later
  // bundle the pattern misses — renamed capability, reshaped call — patches
  // nothing and fails --assert-all, rather than shipping without the guidance.
  const version = bundleVersion(content);
  if (version !== null && (version[0] < 2 || (version[0] === 2 && (version[1] < 1 || (version[1] === 1 && version[2] < 293))))) {
    return { content, candidates: 0, patched: 0, skipped: true, reason: `pre-2.1.293 bundle (${version.join(".")}) has no early-stopping guidance` };
  }
  const I = "[A-Za-z_$][\\w$]*";
  const gatePattern = new RegExp(
    `function (${I})\\((${I}),(${I})\\)\\{if\\(!(${I})\\("haiku_5_5_early_stopping_guidance",\\2,\\3\\)\\)(return!1|return null);`,
    "g"
  );
  let candidates = 0;
  const output = content.replace(gatePattern, (full, name, model, raw, capability, bail) => {
    candidates += 1;
    return `function ${name}(${model},${raw}){if(!${capability}("haiku_5_5_early_stopping_guidance",${model},${raw})&&String(${model}).replace("[1m]","")!=="claude-opus-5-5")${bail};`;
  });
  return { content: output, candidates, patched: candidates };
}

const CALICO_TURN_RULES_REMINDER =
  "Before acting on this message, check which of the user's CLAUDE.md instructions and feedback memories apply to it (read a memory file when its MEMORY.md line bears on the task) and follow them; they override your defaults. Keep working until the request is done.";

function patchTurnRulesReminder(content) {
  // CLAUDE.md and the MEMORY.md index are attached once, to the first user
  // message, and drift further from the current turn with every tool result.
  // The per-turn attachment collector already has a slot for a fixed reminder,
  // unused outside custom subagents:
  //
  //   Ou("critical_system_reminder",()=>Promise.resolve(WAn(n.criticalSystemReminder_EXPERIMENTAL)))
  //
  // It is filled with a short pointer back to the rules when the slot is empty,
  // on the main thread (`!n.agentId`, the same test upstream's own
  // silent_turn_reminder uses in this function), and only for a new turn
  // (`isRegularUserPrompt`) — so it sits next to each new request rather than
  // after every tool call. The prompt's origin is not looked at. Whether
  // upstream marks a Remote Control or SDK turn as `isRegularUserPrompt` is
  // unverified; only a terminal turn has been captured.
  // An agent's own reminder still wins. A message sent while the model is
  // mid-turn arrives on the after-tool-step path as queued input and gets no
  // reminder; that path is not covered.
  //
  // The collector is the one `async function` with seven parameters that opens
  // `if(X(<ctx>.agentContext))return[];` (every version 2.1.278–2.1.317); its
  // last parameter is the option bag. Its body runs to the matching `}`, which
  // on every measured version is followed directly by the next declaration.
  // The reminder site must be the one site inside that body, and the body must
  // read the option bag as `<b>?.isRegularUserPrompt`; otherwise nothing is
  // patched.
  const I = "[A-Za-z_$][\\w$]*";
  const collectors = [
    ...content.matchAll(
      new RegExp(`async function ${I}\\(((?:${I},){6}(${I}))\\)\\{if\\(${I}\\((${I})\\.agentContext\\)\\)return\\[\\];`, "g")
    ),
  ];
  if (collectors.length !== 1) {
    return { content, candidates: 0, patched: 0 };
  }
  const [collector] = collectors;
  const options = collector[2];
  const ctx = collector[3];
  const bodyEnd = closingBraceIndex(content, collector.index + collector[0].indexOf("{"));
  if (bodyEnd === -1 || !/^(?:async function |function |var |let |const |class )/.test(content.slice(bodyEnd + 1, bodyEnd + 16))) {
    return { content, candidates: 0, patched: 0 };
  }
  const body = content.slice(collector.index, bodyEnd);
  const sites = [
    ...body.matchAll(
      new RegExp(`(${I})\\("critical_system_reminder",\\(\\)=>Promise\\.resolve\\((${I})\\((${I})\\.criticalSystemReminder_EXPERIMENTAL\\)\\)\\)`, "g")
    ),
  ];
  if (sites.length !== 1) {
    return { content, candidates: sites.length, patched: 0 };
  }
  const [site] = sites;
  const readsOptions = new RegExp(`(?<![\\w$.])${escapeRegExp(options)}\\?\\.isRegularUserPrompt`).test(body);
  if (site[3] !== ctx || !readsOptions) {
    return { content, candidates: 1, patched: 0 };
  }
  const [full, collect, wrap] = site;
  const at = collector.index + site.index;
  const replacement = `${collect}("critical_system_reminder",()=>Promise.resolve(${wrap}(${ctx}.criticalSystemReminder_EXPERIMENTAL??(!${ctx}.agentId&&${options}?.isRegularUserPrompt?${JSON.stringify(CALICO_TURN_RULES_REMINDER)}:void 0))))`;
  return { content: content.slice(0, at) + replacement + content.slice(at + full.length), candidates: 1, patched: 1 };
}

function patchStripUserEmailContext(content) {
  // The user context hands the model the signed-in account's address:
  //
  //   let Te={claudeMd:y??"",...H&&{userEmail:`The user's email address is ${H}. Use it only to identify the user, …`},…}
  //
  // and the model has sent it out as a client's contact details, e.g. in a
  // `curl -A` User-Agent to a site whose policy asks scripted clients for an
  // email (anthropics/claude-code#107757). Upstream's answer is the built-in
  // `cc-plugin-privacy` mod, which refuses only a shell call that holds the
  // address and names a User-Agent; WebFetch, MCP, scripts and computed values
  // pass. Not handing the address to the model at all closes every one of
  // those paths. `CALICO_KEEP_USER_EMAIL=1` restores the upstream block.
  //
  // The block is spread from `<email>&&{userEmail:…}`; the same object feeds
  // the session-start context and its re-read, so this one site covers both.
  // Exactly one site has existed in every bundle 2.1.278–2.1.319; any other
  // count patches nothing.
  const I = "[A-Za-z_$][\\w$]*";
  const sitePattern = new RegExp(`\\.\\.\\.(${I})&&\\{userEmail:\``, "g");
  const sites = [...content.matchAll(sitePattern)];
  if (sites.length !== 1) {
    return { content, candidates: sites.length, patched: 0 };
  }
  const [site] = sites;
  const replacement = `...${site[1]}&&process.env.CALICO_KEEP_USER_EMAIL==="1"&&{userEmail:\``;
  return {
    content: content.slice(0, site.index) + replacement + content.slice(site.index + site[0].length),
    candidates: 1,
    patched: 1,
  };
}

function patchUsageLimitUnderRemoteControl(content) {
  // With Remote Control on, hitting a claude.ai usage limit does nothing: the
  // `/rate-limit-options` menu does not open and automatic continue does not
  // arm. All three are gated on one shared predicate,
  //
  //   function em(){return xl()||vt()||NT()!==void 0}
  //
  // where `xl()` is `surfaceCapabilities.replBridgeActive()` (the Remote
  // Control bridge), `vt()` a background session and `NT()` a teammate agent.
  // The bridge term has been there since at least 2.1.250, so the menu only
  // ever appeared in sessions without Remote Control.
  //
  // The predicate has more than a dozen other callers — permission dialogs, the
  // auto-mode classifier fallback, survey prompts — so it is not rewritten
  // outright. It gains an argument that drops only the bridge term, and only
  // the four usage-limit sites pass it:
  //
  //   auto-open   …add(h),!1;if(em())return!1;let{onSubmit:…
  //               (2.1.327: let{draft:L,onSubmit:te,session:De}=…, see openPattern)
  //   arm         if(!U(n)||!z3t())return!1;if(em())return!1;let s=e.resetsAt??0;
  //   request     …||!_bt()||!z3t()||em())return{outcome:"declined",…}
  //               (2.1.288: …&&nnn()&&!hm()}wouldWait(…, see requestMethodPattern)
  //   UI arm      armRateLimitAutoContinue=(h)=>{if(h===this._autoContinueResetsAt)return!1;if(em())return!1;…
  //
  // Every other caller still passes nothing and keeps the bridge term. The
  // background-session and teammate terms stay in force at the four sites.
  //
  // All five edits apply together or none do: a menu that opens and offers the
  // wait while arming still refuses it would be worse than today.
  const I = "[A-Za-z_$][\\w$]*";
  const bridgeAccessors = [
    ...content.matchAll(
      new RegExp(`function (${I})\\(\\)\\{return ${I}\\(\\)\\.surfaceCapabilities\\.replBridgeActive\\(\\)\\}`, "g")
    ),
  ];
  const definitionPattern = new RegExp(
    `function (${I})\\(\\)\\{return (${I})\\(\\)\\|\\|(${I})\\(\\)\\|\\|(${I})\\(\\)!==void 0\\}`,
    "g"
  );
  const bridgeNames = new Set(bridgeAccessors.map((match) => match[1]));
  const definitions = [...content.matchAll(definitionPattern)].filter((match) =>
    bridgeNames.has(match[2])
  );
  // The destructure after the gate is matched by an `onSubmit:` key anywhere
  // in it (first, or after a comma): 2.1.327 put `draft:` ahead of it
  // (`let{draft:L,onSubmit:te,session:De}=`), and the pinned `let{onSubmit:`
  // dropped the auto-open site.
  const openPattern = new RegExp(
    `(return this\\._autoOpenedRateLimitKeys\\.add\\(${I}\\),!1;if\\()(${I})\\(\\)(\\)return!1;let\\{(?:[^{}]*?,)?onSubmit:)`,
    "g"
  );
  const armPattern = new RegExp(
    `(if\\(!${I}\\(${I}\\)\\|\\|!${I}\\(\\)\\)return!1;if\\()(${I})\\(\\)(\\)return!1;let ${I}=${I}\\.resetsAt\\?\\?0;)`,
    "g"
  );
  const requestPattern = new RegExp(
    `(\\|\\|!${I}\\(\\)\\|\\|!${I}\\(\\)\\|\\|)(${I})\\(\\)(\\)return\\{outcome:"declined",failureNote:void 0\\})`,
    "g"
  );
  // 2.1.288 moved the request gate into a private method shared with
  // wouldWait(), and negated the predicate there:
  //
  //   #c(){return ft()&&Hn()?.billingType!=="usage_based"&&this.#d()===void 0&&e0t()&&nnn()&&!hm()}wouldWait(e){…this.#c()…}
  //
  // Both callers are the auto-continue waiter, so the one call site covers
  // both. The two spellings are paired, not crossed: exactly one of them must
  // match.
  //
  // 2.1.319 split that method into two billing branches and the negated
  // predicate moved inside the first one:
  //
  //   #p(){return At()&&this.#f()===void 0&&Vtr()&&(mwn()&&!Nl()&&hn()?.billingType!=="usage_based"||Fjs()&&…&&RH())}wouldWait(e){…}
  //
  // so the method is matched by its own shape — a brace-free `#x(){return…}`
  // directly before `}wouldWait(`, with or without a space after `return` —
  // and the call is found by the predicate's own name, not by the tokens
  // around it or by being the first negated call. The body must call the
  // predicate exactly once, negated: a second call, negated or not, would stay
  // unpatched, so the module fails closed instead.
  const predicateName = definitions.length === 1 ? definitions[0][1] : null;
  const requestMethodPattern =
    predicateName === null
      ? null
      : new RegExp(`(#${I}\\(\\)\\{return[^{}]*?!)(${escapeRegExp(predicateName)})\\(\\)([^{}]*\\}wouldWait\\()`, "g");
  const surfaceArmPattern = new RegExp(
    `(armRateLimitAutoContinue=\\(${I}\\)=>\\{if\\(${I}===this\\._autoContinueResetsAt\\)return!1;if\\()(${I})\\(\\)(\\)return!1;)`,
    "g"
  );
  // The two request spellings are exclusive: both present means a bundle this
  // module was not written for, so neither is chosen.
  const requestMatches = [...content.matchAll(requestPattern)];
  const methodMatches = requestMethodPattern ? [...content.matchAll(requestMethodPattern)] : [];
  const methodForm = methodMatches.length > 0;
  const bothForms = requestMatches.length > 0 && methodForm;
  const sitePatterns = [openPattern, armPattern, methodForm ? requestMethodPattern : requestPattern, surfaceArmPattern];
  const sites = [
    [...content.matchAll(openPattern)],
    [...content.matchAll(armPattern)],
    methodForm ? methodMatches : requestMatches,
    [...content.matchAll(surfaceArmPattern)],
  ];
  const candidates = definitions.length + sites.reduce((total, matches) => total + matches.length, 0);

  // One definition, one match per site, and every site calling the predicate
  // under the definition's own name. A site reaching it through a different
  // import alias cannot be proven to be this predicate, so it fails closed.
  const definition = definitions[0];
  const callsOnce = (text) =>
    // `#` is excluded so a private method that shares the minified name
    // (`#f(){…}`, `this.#f()`) is not counted as a call.
    [...text.matchAll(new RegExp(`(?<![\\w$.#])${escapeRegExp(definition[1])}\\(`, "g"))].length === 1;
  if (
    definitions.length !== 1 ||
    bothForms ||
    sites.some((matches) => matches.length !== 1) ||
    sites.some((matches) => matches[0][2] !== definition[1]) ||
    (methodForm && !callsOnce(sites[2][0][0]))
  ) {
    return { content, candidates, patched: 0 };
  }

  const [, name, bridge, background, teammate] = definition;
  let output = content.replace(
    definition[0],
    () => `function ${name}(e){return(e!==!0&&${bridge}())||${background}()||${teammate}()!==void 0}`
  );
  for (const pattern of sitePatterns) {
    output = output.replace(pattern, (full, head, callee, tail) => `${head}${callee}(!0)${tail}`);
  }
  return { content: output, candidates, patched: 1 + sitePatterns.length };
}

function patchThinkingSummariesDefault(content) {
  // Without `showThinkingSummaries` in any settings file, Claude Code asks the
  // API to redact thinking: the request carries the `redact-thinking-2026-02-12`
  // beta and `thinking:{type:"adaptive"}` with no `display`, so every thinking
  // block arrives as a signature with no text. Nothing is left to show, streamed
  // or expanded with ctrl+o, and the thinking modules have nothing to render.
  // Measured on Windows 2.1.281 against a mock that logs the request body: unset
  // sends the redact beta and no display; `true` sends
  // `display:"summarized"` and no redact beta.
  //
  // Every reader of the setting that decides this goes through one accessor:
  //
  //   function eon(){return Ye().showThinkingSummaries??!1}
  //
  // It gates the redact beta (`!eon()`), picks `display:"summarized"` for the
  // interactive request, and chooses the connector-text mode. Defaulting its
  // absent case to true is the whole change: an explicit `false` still wins,
  // because `??` only replaces undefined and null.
  //
  // The other reader, the bridge's `if(n===void 0)return;` in the
  // thinking-display override, is left alone on purpose. It only decides whether
  // a local setting outranks a remote request, and "no local choice" is the
  // accurate answer when the user set nothing.
  const accessorPattern =
    /(function [A-Za-z_$][\w$]*\(\)\{return [A-Za-z_$][\w$]*\(\)\.showThinkingSummaries\?\?)!1\}/g;

  let candidates = 0;
  let patched = 0;
  const output = content.replace(accessorPattern, (full, head) => {
    candidates += 1;
    patched += 1;
    return `${head}!0}`;
  });

  return { content: output, candidates, patched };
}

function patchThinkingNotCollapsed(content) {
  // thinking-inline rewrites the standalone `case"thinking":` renderer, but a
  // finished thinking block with text never reaches it in the prompt screen.
  // The grouping pass that builds `collapsed_read_search` rows folds every
  // non-blank thinking message into the row, where only "Thought for Ns" is
  // drawn; `ctrl+o` or `--verbose` is needed to see the text (issue #67).
  //
  //   2.1.284  else if(WEr(Ee)||Me!==void 0&&vPt(Me.message))ve(),w.push(Ee);
  //            else if(Me!==void 0){let Ne=Me.memo.summary??=…;D.messages.push(Me.message)}
  //
  // `Me` is only defined for a thinking block whose text is not blank (its
  // builder returns undefined otherwise), and `vPt` keeps just the narration
  // kind standalone. Dropping the `vPt` test sends every non-blank thinking
  // block down the standalone branch: the open row is closed and the thinking
  // is pushed as its own message, so the patched renderer draws it. Tool calls
  // still collapse; blank or redacted thinking keeps folding as before.
  //
  // The fold branch is part of the anchor so this only matches the grouping
  // pass, not the other callers of the narration predicate.
  //
  // A standalone block loses the "Thought for Ns" the row would have shown, so
  // the same duration the fold branch adds to the row (this message's timestamp
  // minus the previous one's, capped) is recorded in a WeakMap keyed by the
  // thinking content block for thinking-folded to draw. It is kept off the
  // block itself because content blocks are sent back to the API.
  //
  //   2.1.284  …if(W!==void 0){let Fe=Date.parse(Ee.timestamp)-Date.parse(W);
  //            if(Number.isFinite(Fe)&&Fe>0)D.thoughtForMs+=Math.min(Fe,u$n)}
  const identifier = "[A-Za-z_$][\\w$]*";
  const pattern = new RegExp(
    `(else if\\(${identifier}\\((${identifier})\\)\\|\\|(${identifier})!==void 0)&&${identifier}\\(\\3\\.message\\)(\\)${identifier}\\(\\),${identifier}\\.push\\(\\2\\);else if\\(\\3!==void 0\\)\\{let ${identifier}=\\3\\.memo\\.summary\\?\\?=)` +
      `(?=(?:[\\s\\S]{0,400}?if\\((${identifier})!==void 0\\)\\{let (${identifier})=Date\\.parse\\(\\2\\.timestamp\\)-Date\\.parse\\(\\5\\);if\\(Number\\.isFinite\\(\\6\\)&&\\6>0\\)${identifier}\\.thoughtForMs\\+=Math\\.min\\(\\6,(${identifier})\\)\\})?)`,
    "g"
  );
  const matches = [...content.matchAll(pattern)];
  if (matches.length !== 1) {
    return { content, candidates: matches.length, patched: 0 };
  }
  const output = content.replace(pattern, (full, head, item, thinking, tail, previous, _gap, cap) => {
    const record =
      previous === undefined
        ? ""
        : `&&(${previous}!==void 0&&(globalThis.__calicoThoughtMs??=new WeakMap).set(${item}.message.content[0],Math.min(Date.parse(${item}.timestamp)-Date.parse(${previous}),${cap})),!0)`;
    return `${head}${record}${tail}`;
  });
  return { content: output, candidates: 1, patched: 1 };
}

// The name a chunk imports React's useState under. The React chunk defines it as
// `g=function(t){return s.H.useState(t)}` and exports it by that name; the
// importing chunk may alias it. Requiring the rest of the import list to be
// React-chunk exports too keeps an unrelated chunk's `g` from matching.
function resolveUseStateName(content, moduleStart, moduleEnd) {
  const definitions = [
    ...content.matchAll(/([A-Za-z_$][\w$]*)=function\(([A-Za-z_$][\w$]*)\)\{return [A-Za-z_$][\w$]*\.H\.useState\(\2\)\}/g),
  ];
  if (definitions.length !== 1) {
    return null;
  }
  const exported = definitions[0][1];
  const reactExportList = content.slice(definitions[0].index).match(/export\{([^}]*)\}/);
  if (!reactExportList) {
    return null;
  }
  const reactExports = new Set(reactExportList[1].split(",").map((entry) => entry.trim().split(/\s+as\s+/).pop()));
  if (!reactExports.has(exported)) {
    return null;
  }
  const moduleText = content.slice(moduleStart, moduleEnd);
  for (const match of moduleText.matchAll(/import\{([^}]*)\}from"[^"]+"/g)) {
    const specs = match[1].split(",").map((entry) => entry.trim().split(/\s+as\s+/));
    if (!specs.every(([name]) => reactExports.has(name))) {
      continue;
    }
    const spec = specs.find(([name]) => name === exported);
    if (spec) {
      return spec[1] ?? spec[0];
    }
  }
  return null;
}

// thinking-inline and thinking-not-collapsed put every finished thinking block
// on the prompt screen in full. This folds it to one line instead:
//
//   ∴ <first sentence> · Thought for Ns
//
// and a click (fullscreen mode, where the TUI tracks the mouse) expands it to
// the full text and back. ctrl+o's transcript and --verbose start expanded.
// The duration is the one thinking-not-collapsed records for the block; it is
// omitted when nothing was recorded.
//
// It wraps the thinking component rather than editing it: the component's
// compiler memo cache is keyed on its props, so state added inside it would
// not invalidate the cached output. The call site in `case"thinking":` is
// pointed at the wrapper, with the transcript flag folded into `verbose`
// because thinking-inline, which runs next, forces `isTranscriptMode` on.
//
//   2.1.284  case"thinking":{…ue=e(Ir,{addMargin:h,param:l,isTranscriptMode:E,verbose:R})…}
//            function Ir(m){…S=s;N="column";F=1;G=Y?e(vd,{dimColor:!0,capProseWidth:!0,…}):e(n,{dimColor:!0,italic:!0,…
//
// The Box (`s`) and Text (`n`) the wrapper renders are read off that text
// column; see patchThinkingFolded for why not off the `∴` glyph box.
const FOLDED_THINKING_COMPONENT = "__calicoFoldedThinking";

function patchThinkingFolded(content) {
  const identifier = "[A-Za-z_$][\\w$]*";
  const callPattern = new RegExp(
    `(${identifier})\\((${identifier}),\\{addMargin:(${identifier}),param:(${identifier}),isTranscriptMode:(${identifier}),verbose:(${identifier})\\}\\)`,
    "g"
  );
  const calls = [];
  for (let start = content.indexOf('case"thinking":'); start !== -1; start = content.indexOf('case"thinking":', start + 1)) {
    const segment = content.slice(start, start + 2000);
    for (const match of segment.matchAll(callPattern)) {
      calls.push({ ...match, index: start + match.index, groups: match.slice(1) });
    }
  }
  if (calls.length !== 1) {
    return { content, candidates: calls.length, patched: 0 };
  }
  const call = calls[0];
  const [jsx, component, addMargin, param, transcript, verbose] = call.groups;
  const moduleStart = content.lastIndexOf(BUN_MODULE_BOUNDARY, call.index) + 1;
  const nextBoundary = content.indexOf(BUN_MODULE_BOUNDARY, call.index);
  const moduleEnd = nextBoundary === -1 ? content.length : nextBoundary;
  // The wrapper is spliced in ahead of the component, and the slicing below
  // assumes the declaration precedes the call, as it does in 2.1.283 through
  // 2.1.327.
  // Any other layout is left unpatched rather than spliced out of order.
  const componentStart = content.indexOf(`function ${component}(`, moduleStart);
  if (componentStart === -1 || componentStart >= call.index) {
    return { content, candidates: 1, patched: 0 };
  }
  // The wrapper needs the Box and Text components. They are read off the
  // component's text column, `S=<Box>;N="column";F=1;q=Q?e(<Markdown>,
  // {dimColor:!0,capProseWidth:!0,…}):e(<Text>,{dimColor:!0,italic:!0,…})`,
  // present once in every version measured, 2.1.284 through 2.1.327. Through
  // 2.1.326 they were read off the `∴` glyph box (`e(<Box>,{minWidth:2,
  // children:e(<Text>,{"aria-label":"thinking:"…`), which 2.1.327 moved into a
  // shared row component; on 2.1.284–2.1.326 both anchors name the same Box
  // and Text, measured.
  const body = content.slice(componentStart, componentStart + 1500);
  const column = body.match(
    new RegExp(
      `${identifier}=(${identifier});${identifier}="column";${identifier}=1;${identifier}=${identifier}\\?${escapeRegExp(jsx)}\\(${identifier},` +
        `\\{dimColor:!0,capProseWidth:!0,children:${identifier}\\.trim\\(\\)\\}\\):${escapeRegExp(jsx)}\\((${identifier}),\\{dimColor:!0,italic:!0,children:`
    )
  );
  const useState = resolveUseStateName(content, moduleStart, moduleEnd);
  if (!column || !useState) {
    return { content, candidates: 1, patched: 0 };
  }
  const [, box, text] = column;
  // Locals carry a __ prefix: the wrapper sits in the chunk's top-level scope,
  // where a short name like `s` is the Box component it renders.
  // A block without a signature is not finished: thinking-streaming's live
  // virtual blocks carry none, and a block the API completed always has one.
  // Those render as before, in full.
  // The sentence is dim italic like upstream's thinking text; the duration is
  // dim upright like upstream's "Thought for Ns" row label, and stays under the
  // full text once expanded.
  const wrapper =
    `function ${FOLDED_THINKING_COMPONENT}(__p){let[__o,__O]=${useState}(!1),__t=typeof __p.param?.thinking==="string"?__p.param.thinking.trim().replace(/\\s+/g," "):"",` +
    `__m=globalThis.__calicoThoughtMs?.get(__p.param),__s=__m>0?Math.max(1,Math.round(__m/1000)):0,` +
    `__d=__s?"Thought for "+(__s<60?__s+"s":Math.floor(__s/60)+"m "+__s%60+"s"):"";` +
    `if(__o||__p.verbose||!__t||typeof __p.param?.signature!=="string")return ${jsx}(${box},{flexDirection:"column",width:"100%",onClick:__o?()=>__O(!1):void 0,children:[${jsx}(${component},__p),__d&&__t?${jsx}(${box},{marginLeft:2,children:${jsx}(${text},{dimColor:!0,children:__d})}):null]});` +
    `let __f=__t.match(/^.*?(?:[.?!](?=\\s|$)|[\\u3002\\uff1f\\uff01])/);` +
    `return ${jsx}(${box},{marginTop:__p.addMargin?1:0,width:"100%",onClick:()=>__O(!0),children:${jsx}(${text},{dimColor:!0,wrap:"truncate-end",children:[${jsx}(${text},{dimColor:!0,italic:!0,children:"\\u2234 "+(__f?__f[0]:__t)}),__d?" \\u00b7 "+__d:""]})})}`;
  const replacementCall = `${jsx}(${FOLDED_THINKING_COMPONENT},{addMargin:${addMargin},param:${param},isTranscriptMode:${transcript},verbose:${verbose}||${transcript}})`;
  const output =
    content.slice(0, componentStart) +
    wrapper +
    content.slice(componentStart, call.index) +
    replacementCall +
    content.slice(call.index + call[0].length);
  return { content: output, candidates: 1, patched: 1 };
}

function patchInstallerMigrationMessage(content, ctx = {}) {
  const needle = "switched from npm to native installer";
  let output = content;
  let candidates = 0;
  let patched = 0;
  let idx = output.indexOf(needle);

  while (idx !== -1) {
    candidates += 1;

    let start = idx;
    while (start >= 0 && output[start] !== '"' && output[start] !== "'" && output[start] !== "`") {
      start -= 1;
    }
    if (start < 0) {
      idx = output.indexOf(needle, idx + needle.length);
      continue;
    }

    const quote = output[start];
    let end = start + 1;
    while (end < output.length) {
      if (output[end] === quote && output[end - 1] !== "\\") {
        break;
      }
      end += 1;
    }
    if (end >= output.length) {
      idx = output.indexOf(needle, idx + needle.length);
      continue;
    }

    const currentPayload = output.slice(start + 1, end);
    const desiredPayload = ctx.preserveLength
      ? "(patched)".padEnd(currentPayload.length, " ")
      : "(patched)";
    if (currentPayload !== desiredPayload) {
      output = `${output.slice(0, start + 1)}${desiredPayload}${output.slice(end)}`;
      patched += 1;
      idx = output.indexOf(needle, start + 11);
      continue;
    }

    idx = output.indexOf(needle, idx + needle.length);
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

// `/list-agents` renders through `formatForUser`, which builds a leading
// "This session: <name> [<ref>] (the name other sessions use to message it)"
// line and then suppresses it on connections that withhold names and
// directories not chosen by a human (Remote Control, Desktop and IDE hosts):
//
//   f = messagingDisabled || !self || (omitDirectories && !self.nameIsUserChosen)
//     ? null : `This session: ...`
//
// Withholding OTHER sessions' auto-generated names is the point of that flag.
// Withholding your own is not: it is the name you hand to someone so they can
// message you, and you already know which session you are sitting in. Measured
// 2026-09-20 on a Remote Control connection: every peer rendered as
// "(unnamed session)" and the self line was gone entirely, leaving no way to
// learn your own address from inside the session. Upstream's own hint points at
// `/rename`, which flips nameIsUserChosen, but that renames the session as a
// side effect of wanting to read one line.
//
// Drop only the omitDirectories half of the gate. messagingDisabled and the
// missing-self guard stay: with either of those the line has nothing true to
// say. Peers' names and directories keep being withheld -- this does not touch
// the branches that render them.
function patchSelfNameInUserListing(content) {
  const identifier = "[A-Za-z_$][\\w$]*";
  let candidates = 0;
  let patched = 0;

  // Anchored on `.self.nameIsUserChosen`, which survives minification as an
  // object-literal key and occurs exactly twice in the bundle: once where the
  // self descriptor is built, once here. The locals are captured and emitted
  // back verbatim rather than pinned, and the omitDirectories local is matched
  // only through its use in this clause, so a rename cannot silently drop the
  // match to zero.
  const pattern = new RegExp(
    `(${identifier})=(${identifier})\\|\\|!(${identifier})\\.self\\|\\|` +
      `(${identifier})&&!\\3\\.self\\.nameIsUserChosen\\?null:`,
    "g"
  );

  const output = content.replace(
    pattern,
    (full, target, messagingDisabled, extras) => {
      candidates += 1;
      patched += 1;
      return `${target}=${messagingDisabled}||!${extras}.self?null:`;
    }
  );

  return {
    content: output,
    candidates,
    patched,
  };
}

// Every Claude Code binary carries Anthropic's native auto-updater, and that
// updater always manages the OFFICIAL install -- ~/.local/bin/claude and
// ~/.local/share/claude/versions -- whichever binary happens to be running it.
// A Calico build runs side by side as calico-claude and is updated by Calico's
// own updater, so the embedded one can only fail or reach across into the
// official install. Measured 2026-09-22: all eleven open sessions on the
// maintainer's Mac were calico-claude, and ~/.claude/.last-update-result.json
// recorded {"path":"native","outcome":"failed","status":"install_failed",
// "version_from":"2.1.280"}, surfacing as "Auto-update failed · Run claude
// doctor" in the UI.
//
// Every updater path starts from one predicate, P, which returns a reason
// object when updates are disabled and null otherwise. Its wrapper
// `W(){return P()!==null}` is checked by all three AutoUpdater components
// (native, npm, package manager) before they do any work; in the native one it
// follows two other early returns (no write permission, locked exe) that also
// skip the update. P's final `return null` is its
// only null exit: measured on 2.1.276, 2.1.277, 2.1.278 and 2.1.280, P is 347
// characters with five returns, four of them reason objects. Replacing that tail
// with a Calico reason therefore disables the updater on every path the user
// has not already disabled it on, and leaves a user's own DISABLE_UPDATES /
// DISABLE_AUTOUPDATER / config reason exactly as upstream reports it.
//
// That alone would also turn off plugin and marketplace auto-update: the same
// module's `G(){return W()&&!a.FORCE_AUTOUPDATE_PLUGINS}` gates the background
// plugin pass, per-plugin eligibility, marketplace refresh and the /plugin
// toggle. Disabling those was never the point, so G is rewritten to ignore the
// Calico reason alone. With a user-set reason G behaves as upstream does.
//
// The reason formatter R (`switch(e.type){case"development":...}`) renders the
// text shown by doctor and by the auto-updates row in /config, both through
// `disabled (${R(reason)})`. It gains a case so that row says what is true
// instead of `disabled (undefined)`.
//
// 2.1.295 changed the shape: P takes the DISABLE_AUTOUPDATER flag, a
// zero-argument shim sits between it and W, and G gained a host-pin branch that
// reads P twice, once through W and once directly as `P(!1)`. Both reads are
// rewritten to ignore the Calico reason; leaving the direct one would silently
// disable plugin updates on pinned hosts. See patchDisableOfficialUpdater.
// (2.1.331 gives the shim a defaulted parameter; W still calls it with none.)
//
// These rewrites happen inside P's own Bun module or none do. A build
// with P rewritten but G untouched would silently disable plugin updates, and
// one with G rewritten but P untouched would change nothing; either is worse
// than a loud zero. Minified names are captured, never pinned: 2.1.277 and
// 2.1.280 each have an unrelated function elsewhere in the bundle with P's name.
//
// Two more rewrites, in the CLI's command registration, cover the explicit
// `update` and `install` subcommands, which do not go through P at all; see
// below. Each counts as its own candidate, and verify-patched-binary requires
// both.
const CALICO_UPDATER_REASON_TYPE = "calico";
const CALICO_UPDATER_REASON_TEXT = "Calico build; updated by the Calico updater";
const CALICO_UPDATE_COMMAND_MESSAGE =
  "This is a Calico build. It is updated by the Calico updater, not by `update`,\n" +
  "and nothing was installed. See https://github.com/Nanako0129/calico-claude#keeping-it-updated\n";
const CALICO_INSTALL_COMMAND_MESSAGE =
  "This is a Calico build, so `install` is disabled: it installs the official Claude Code\n" +
  "into the official location, which would replace a Calico build installed there. Nothing\n" +
  "was installed. Use Anthropic's installer for the official build.\n";

function patchDisableOfficialUpdater(content) {
  const identifier = "[A-Za-z_$][\\w$]*";
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let candidates = 0;
  let patched = 0;

  // 2.1.295 gave P a parameter (the DISABLE_AUTOUPDATER flag) and put a
  // zero-argument shim between it and the `!==null` wrapper:
  //
  //   2.1.289  function iEe(){if(a.DISABLE_UPDATES)…}  function Fse(){return iEe()!==null}
  //            function KZ(){return Fse()&&!a.FORCE_AUTOUPDATE_PLUGINS}
  //   2.1.295  function kRe(){return rA(Le(process.env.DISABLE_AUTOUPDATER))}
  //            function rA(e){if(a.DISABLE_UPDATES)…}  function Jde(){return kRe()!==null}
  //            function Ooe(){if(a.FORCE_AUTOUPDATE_PLUGINS)return!1;
  //              if(!a.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST)return Jde();
  //              …;if(rA(!1)!==null)return!0;…}
  //
  // The plugin gate now reads P twice, once through the wrapper and once
  // directly on the host-pin path; both reads exclude the Calico reason so
  // plugin auto-update behaves exactly as it did before the P rewrite.
  //
  // 2.1.329 reads the host flag into a local and tests its value, paired with
  // the 2.1.295 spelling (the test itself is upstream's and is not rewritten):
  //
  //   let e=s.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST;if(!Oe(e)&&e!=="managed")return bje();
  //
  // 2.1.331 gave P a second, defaulted parameter and the shim a defaulted one:
  //
  //   function z5n(e=!1){return my(He(process.env.DISABLE_AUTOUPDATER),e)}
  //   function my(e,n=!1){if(s.DISABLE_UPDATES)…;let r=gDe();if(r&&!n)…;return null}
  //
  // Both parameter lists accept identifiers with an optional default that holds
  // no call, brace or comma. The wrapper still calls the shim with no arguments.
  // Ceiling: a default with a call, a comma or braces (`n=Hx()`) does not match
  // P; the predicate guard at the end of this function then reports zero.
  const paramList = `(?:${identifier}(?:=[^,(){}]*)?(?:,${identifier}(?:=[^,(){}]*)?)*)`;
  const predicateStart = new RegExp(
    `function (${identifier})\\((${paramList})?\\)\\{if\\((${identifier})\\.DISABLE_UPDATES\\)` +
      `return\\{type:"env",envVar:"DISABLE_UPDATES"\\}`,
    "g"
  );

  const edits = [];
  let match;
  while ((match = predicateStart.exec(content)) !== null) {
    candidates += 1;
    const predicateName = match[1];
    const predicateParam = match[2];
    const envObject = match[3];

    // P's body, found by brace depth from its opening brace. Safe here only
    // because P is checked afterwards: its strings are short literals with no
    // braces, and the post-conditions below reject anything else.
    const bodyOpen = match.index + match[0].indexOf("{");
    let depth = 0;
    let bodyEnd = -1;
    for (let i = bodyOpen; i < content.length; i++) {
      if (content[i] === "{") depth += 1;
      else if (content[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          bodyEnd = i + 1;
          break;
        }
      }
    }
    if (bodyEnd === -1) continue;
    const predicate = content.slice(match.index, bodyEnd);
    if (
      !predicate.endsWith("return null}") ||
      predicate.split("return null").length !== 2 ||
      /return;|return void/.test(predicate)
    ) {
      continue;
    }

    const moduleStart = content.lastIndexOf(BUN_MODULE_BOUNDARY, match.index);
    const moduleFrom = moduleStart === -1 ? 0 : moduleStart;
    const moduleNext = content.indexOf(BUN_MODULE_BOUNDARY, bodyEnd);
    const moduleTo = moduleNext === -1 ? content.length : moduleNext;
    const moduleText = content.slice(moduleFrom, moduleTo);
    const reasonLocal = "__calicoUpdaterReason";
    const notCalico = `${reasonLocal}!==null&&${reasonLocal}.type!=="${CALICO_UPDATER_REASON_TYPE}"`;

    const formatter = new RegExp(
      `function (${identifier})\\((${identifier})\\)\\{switch\\(\\2\\.type\\)\\{` +
        `(?=case"development":return"development build";)`
    ).exec(moduleText);
    if (!formatter) continue;

    // Only the gate rewrite differs between the two forms; P's tail and the
    // formatter case are the same edit either way.
    const gateEdits = [];
    if (predicateParam !== undefined) {
      // More than one function may return P(…); the shim is the one the
      // `!==null` wrapper calls with no arguments (its own parameters, if any,
      // have defaults: 2.1.331 `z5n(e=!1)`).
      const shimPattern = new RegExp(
        `function (${identifier})\\(${paramList}?\\)\\{return ${escape(predicateName)}\\((?:[^(){}]|\\([^(){}]*\\))*\\)\\}`,
        "g"
      );
      let shimName = null;
      let wrapper = null;
      for (const shim of moduleText.matchAll(shimPattern)) {
        wrapper = new RegExp(
          `function (${identifier})\\(\\)\\{return ${escape(shim[1])}\\(\\)!==null\\}`
        ).exec(moduleText);
        if (wrapper) {
          shimName = shim[1];
          break;
        }
      }
      if (!wrapper) continue;
      const gate = new RegExp(
        `function ${identifier}\\(\\)\\{if\\(${escape(envObject)}\\.FORCE_AUTOUPDATE_PLUGINS\\)return!1;` +
          `(?:if\\(!${escape(envObject)}\\.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST\\)|let ${identifier}=${escape(envObject)}\\.CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST;if\\([^{};]*\\))` +
          `(return ${escape(wrapper[1])}\\(\\);)([^{}]*?)` +
          `(if\\(${escape(predicateName)}\\(!1\\)!==null\\)return!0;)`
      ).exec(moduleText);
      if (!gate) continue;
      const wrapperReadAt = moduleFrom + gate.index + gate[0].indexOf(gate[1]);
      const directReadAt = wrapperReadAt + gate[1].length + gate[2].length;
      gateEdits.push(
        {
          at: wrapperReadAt,
          remove: gate[1].length,
          insert: `{let ${reasonLocal}=${shimName}();return ${notCalico}}`,
        },
        {
          at: directReadAt,
          remove: gate[3].length,
          insert: `{let ${reasonLocal}=${predicateName}(!1);if(${notCalico})return!0}`,
        }
      );
    } else {
      const wrapper = new RegExp(
        `function (${identifier})\\(\\)\\{return ${escape(predicateName)}\\(\\)!==null\\}`
      ).exec(moduleText);
      if (!wrapper) continue;

      const pluginGate = new RegExp(
        `function (${identifier})\\(\\)\\{return ${escape(wrapper[1])}\\(\\)` +
          `&&!${escape(envObject)}\\.FORCE_AUTOUPDATE_PLUGINS\\}`
      ).exec(moduleText);
      if (!pluginGate) continue;
      gateEdits.push({
        at: moduleFrom + pluginGate.index,
        remove: pluginGate[0].length,
        insert:
          `function ${pluginGate[1]}(){let ${reasonLocal}=${predicateName}();` +
          `return ${notCalico}&&!${envObject}.FORCE_AUTOUPDATE_PLUGINS}`,
      });
    }

    edits.push(
      {
        at: bodyEnd - "return null}".length,
        remove: "return null}".length,
        insert: `return{type:"${CALICO_UPDATER_REASON_TYPE}"}}`,
      },
      ...gateEdits,
      {
        at: moduleFrom + formatter.index + formatter[0].length,
        remove: 0,
        insert: `case"${CALICO_UPDATER_REASON_TYPE}":return"${CALICO_UPDATER_REASON_TEXT}";`,
      }
    );
    patched += 1;
  }
  const predicatePatched = patched;
  const predicateCandidates = candidates;

  // Spliced back to front with slices, never String#replace: minified names
  // may contain `$`, which a replacement string would read as a pattern.
  let output = content;
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    output = output.slice(0, edit.at) + edit.insert + output.slice(edit.at + edit.remove);
  }

  // The explicit `update` subcommand (alias `upgrade`) does not consult P.
  // Measured 2026-09-23 in a sandbox HOME holding an official 2.1.278 layout:
  // run from there, the unpatched binary printed "Successfully updated from
  // 2.1.278 to version 2.1.280", wrote versions/2.1.280 and repointed the
  // launcher -- and so did the binary carrying the three rewrites above. Run as
  // calico-claude it would update the official install, not this one. Its
  // action lazily imports the update chunk, so replacing that body means
  // nothing installs; the registration was measured identical in 2.1.276
  // through 2.1.280 apart from locals and the chunk's hashed name, which are
  // captured. 2.1.304 then extended its description (below).
  //
  // It must end the process itself. The update function it replaces calls
  // process.exit when done; setting process.exitCode and returning instead left
  // the real binary running, measured: still alive after ten minutes because
  // other handles keep the event loop open. The write is awaited first so the
  // message is flushed on a pipe before exiting.
  //
  // The description is matched by its prefix: 2.1.304 appended "; package-
  // manager installs update through the package manager" to it, and the exact
  // match left the command unrewritten while P and `install` still patched,
  // which --assert-all accepted. The leftover-import check at the end of this
  // function now turns any such miss into a loud zero.
  // Since 2.1.326 reworded the `install` help (below), the description is any
  // string literal here too, not a prefix.
  const updateCommand = new RegExp(
    `(\\.command\\("update"\\)\\.alias\\("upgrade"\\)\\.description\\("(?:[^"\\\\]|\\\\.)*"\\)` +
      `\\.action\\(${identifier}\\(async\\((${identifier})\\)=>)\\{let\\{update:(${identifier})\\}=` +
      `await import\\("[^"]+"\\);await \\3\\(\\2\\)\\}`,
    "g"
  );
  output = output.replace(updateCommand, (full, head) => {
    candidates += 1;
    patched += 1;
    return (
      `${head}{await new Promise((r)=>process.stderr.write(${JSON.stringify(CALICO_UPDATE_COMMAND_MESSAGE)},r));` +
      `process.exit(1)}`
    );
  });

  // `install [target]` downloads the official native build and makes it the
  // official launcher. Measured 2026-09-23 on macOS, run from a Calico build in
  // an empty sandbox HOME: it created ~/.local/share/claude/versions/2.1.280 and
  // ~/.local/bin/claude pointing at it, and that binary reported
  // "2.1.280 (Claude Code)" with no "(patched)". Where Calico was installed over
  // `claude`, that is the file it replaces: in a sandbox with a patched 2.1.278
  // as ~/.local/bin/claude, `claude install` from that build exited 0 and left
  // the launcher on the official 2.1.280, patch gone. With the installed version
  // already equal to the latest it downloaded nothing and the patch survived, so
  // the damage lands exactly when a user on an older build runs it. Same
  // treatment as `update`; the
  // registration is identical in 2.1.276 through 2.1.280 apart from its three
  // locals and the chunk's hashed name. Anthropic's own installer runs the
  // downloaded official binary's `install`, not this one, so upgrading an
  // in-place install that way is unaffected.
  //
  // The description and the --force help are free text, matched as any string
  // literal: 2.1.326 reworded both ("Install the Claude Code native build. Use
  // [target] to pick a version…", "Install even if already installed") and the
  // pinned wording dropped the rewrite. The command name, the option flag and
  // the installHandler import identify the registration; the leftover-import
  // check below turns any other drift into a loud zero.
  const installCommand = new RegExp(
    `(\\.command\\("install \\[target\\]"\\)\\.description\\("(?:[^"\\\\]|\\\\.)*"\\)` +
      `\\.option\\("--force","(?:[^"\\\\]|\\\\.)*"\\)` +
      `\\.action\\(${identifier}\\(async\\((${identifier}),(${identifier}),(${identifier})\\)=>)` +
      `\\{let\\{installHandler:(${identifier})\\}=await import\\("[^"]+"\\);` +
      `await \\5\\(\\3,\\4,\\2\\)\\}`,
    "g"
  );
  output = output.replace(installCommand, (full, head) => {
    candidates += 1;
    patched += 1;
    return (
      `${head}{await new Promise((r)=>process.stderr.write(${JSON.stringify(CALICO_INSTALL_COMMAND_MESSAGE)},r));` +
      `process.exit(1)}`
    );
  });

  // No action may still import the updater or the installer. Checked on what
  // matters rather than on the registration text: whatever part of a
  // registration drifts (description, alias order, the command name, the
  // action wrapper), a missed rewrite leaves this import behind. One of each
  // in the 2.1.301 and 2.1.304 bundles, measured, and no other text matches.
  // A leftover refuses the whole module, so --assert-all names it.
  const leftover = (output.match(new RegExp(`\\{let\\{(?:update|installHandler):${identifier}\\}=await import\\(`, "g")) ?? [])
    .length;
  if (leftover > 0) {
    return { content, candidates: candidates + leftover, patched: 0 };
  }
  // Same for P: its first statement is in the bundle but P was not rewritten.
  // Without this the command rewrites alone kept the count above zero and
  // --assert-all passed a build whose updater still ran: 2.1.329 (gate drift)
  // and 2.1.331 (defaulted parameters) each patched 2 of 3, caught only by the
  // verifier.
  if (predicatePatched === 0 && /return\{type:"env",envVar:"DISABLE_UPDATES"\}/.test(content)) {
    return { content, candidates: candidates + (predicateCandidates === 0 ? 1 : 0), patched: 0 };
  }

  return { content: output, candidates, patched };
}

function patchVersionOutput(content) {
  const needle = "}.VERSION} (Claude Code)";
  const marker = "\\n(patched)";
  let candidates = 0;
  let patched = 0;
  let output = content;

  let index = output.indexOf(needle);
  while (index !== -1) {
    candidates += 1;

    const markerStart = index + needle.length;
    if (output.slice(markerStart, markerStart + marker.length) === marker) {
      index = output.indexOf(needle, markerStart + marker.length);
      continue;
    }

    output =
      output.slice(0, markerStart) +
      marker +
      output.slice(markerStart);
    patched += 1;
    index = output.indexOf(needle, markerStart + marker.length);
  }

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchWelcomePatchedBadge(content) {
  let candidates = 0;
  let patched = 0;
  let output = content;

  // 2.1.242+ chunks destructure the JSX factory, so the callee is a bare local
  // (`o(T,…)`) rather than `ns.createElement(...)`/`ns.jsx(...)`. Capture the
  // whole callee expression and emit it back verbatim.
  output = output.replace(
    /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{bold:!0\},"Claude Code"\)/g,
    (full, jsxCallee, textComponent) => {
      candidates += 1;
      const replacement = `${jsxCallee}(${textComponent},{bold:!0},"Calico Claude")`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([A-Za-z_$][\w$]*),\{bold:!0,children:"Claude Code"\}\)/g,
    (full, jsxCallee, textComponent) => {
      candidates += 1;
      const replacement = `${jsxCallee}(${textComponent},{bold:!0,children:"Calico Claude"})`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),\{bold:!0,children:"Claude Code"\}\)/g,
    (full, jsxFactory, textComponent) => {
      candidates += 1;
      const replacement = `${jsxFactory}(${textComponent},{bold:!0,children:"Connoisseur's Code"})`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /title:(`Claude Code v\$\{[\s\S]*?\.VERSION\}`),color:"professionalBlue",defaultTab:"general"/g,
    (full, titleExpr) => {
      candidates += 1;
      const replacement = `title:${titleExpr}.replace("Claude Code","Calico Claude"),color:"professionalBlue",defaultTab:"general"`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /"Welcome to Claude Code for "/g,
    (full) => {
      candidates += 1;
      const replacement = `"Welcome to Calico Claude for "`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /"Welcome to Claude Code"/g,
    (full) => {
      candidates += 1;
      const replacement = `"Welcome to Calico Claude"`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /(color:"claude",bold:!0,children:\[)"Claude Code"(," "\])/g,
    (full, prefix, suffix) => {
      candidates += 1;
      const replacement = `${prefix}"Calico Claude"${suffix}`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /([A-Za-z_$][\w$]*)\("claude",([A-Za-z_$][\w$]*)\)\("Claude Code"\)/g,
    (full, colorFn, themeVar) => {
      candidates += 1;
      const replacement = `${colorFn}("claude",${themeVar})("Calico Claude")`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  output = output.replace(
    /([A-Za-z_$][\w$]*)\("claude",([A-Za-z_$][\w$]*)\)\(" Claude Code "\)/g,
    (full, colorFn, themeVar) => {
      candidates += 1;
      const replacement = `${colorFn}("claude",${themeVar})(" Calico Claude ")`;
      if (replacement !== full) {
        patched += 1;
        return replacement;
      }
      return full;
    }
  );

  return {
    content: output,
    candidates,
    patched,
  };
}

function patchCustomContextWindows(content) {
  // Claude Code normally assigns unknown custom model ids a 200K context
  // window. Calico keeps that default unless a launcher supplies an exact,
  // validated model-to-window map. Exact matching is intentional: a typo must
  // fail closed to Claude's stock behavior instead of widening another model.
  // The two parameters were pinned as `e` and `t`, and the injected lookup
  // emitted `e` verbatim. They are minified names: 2.1.257 renamed the second to
  // `n`, which took this module from 4 candidates to 1. That still passed
  // --assert-all, since it only fails at zero — a silent loss of coverage.
  // Capture both and emit the captures.
  //
  // Upstream has since reshaped the resolver five more times. Each known
  // shape is a separate pattern below. The four two-parameter shapes share
  // `resolverHead`; 2.1.324's three-parameter shape builds its own head (a head
  // drift has to be fixed in both places). All share the same injection, which
  // goes at the head of the function that takes the model and the headers
  // parameter, before any upstream rule. That placement
  // is deliberate: an explicit mapping wins over every stock rule, including
  // the 1M checks and, from 2.1.301, the 200K cap on models that reach 1M only
  // through the beta header.
  const resolverHead = String.raw`(?<open>function [A-Za-z_$][\w$]*\()(?<model>[A-Za-z_$][\w$]*),(?<headers>[A-Za-z_$][\w$]*)(?<brace>\)\{)`;
  const resolverShapes = [
    // 2.1.260 stopped reading the headers parameter directly and passes it
    // through a helper first:
    //
    //   2.1.259  function wL(e,n){if(ou(e))return 1e6;if(n?.includes(vx.header)…
    //   2.1.260  function tU(e,n){if(Vc(e))return 1e6;if(RYe(n)?.includes(rP.header)…
    //
    // Pinning `\3?.includes(` lost the resolver site (4 candidates to 3), and
    // with it both injected markers; the verifier is what failed the build.
    // Accept the parameter bare or wrapped in one call.
    String.raw`(?<body>if\([A-Za-z_$][\w$]*\(\2\)\)return 1e6;if\((?:\3|[A-Za-z_$][\w$]*\(\3\))\?\.includes\()`,
    // 2.1.295 folded both 1M checks into one helper taking both parameters:
    //
    //   2.1.289  function vv(e,n){if(Kd(e))return 1e6;if(Hbt(n)?.includes(YU.header)&&X2(e))return 1e6;let r=I5r(e);…
    //   2.1.295  function Qv(e,n){if(RUn(e,n))return 1e6;let r=Lyo(e);…
    //
    // The helper call alone says nothing about headers, so this shape is also
    // pinned to the override lookup that follows it
    // (`let r=…(e);if(r!==void 0)return`).
    String.raw`(?<body>if\([A-Za-z_$][\w$]*\(\2,\3\)\)return 1e6;let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\2\);if\(\6!==void 0\)return )`,
    // 2.1.301 moved that lookup out into a one-parameter helper and left the
    // two-parameter function as a thin wrapper around it:
    //
    //   2.1.300  function hv(e,n){if(hVn(e,n))return 1e6;let r=BRo(e);if(r!==void 0)return _Vn(e)??r.believed;…}
    //   2.1.301  function Mv(e,n){if(RKn(e,n))return 1e6;let r=RU(e);return Zc(e)&&Man(e)===null?Math.min(r,CXe):r}
    //            function RU(e){let n=MHr(e);if(n!==void 0)return Man(e)??n.believed;…}
    //
    // The lookup is no longer in this function, so the shape is pinned instead
    // to the wrapper's single return statement ending in the helper's result:
    // `return r}`, or `return …:r}` where `…` is any expression free of `;`,
    // `{` and `}` (one ternary as shipped, but nested ternaries pass too, as
    // does a then-branch that ignores `r`). Injecting at the wrapper's head
    // covers every caller only while the helper has no other caller; on all
    // five 2.1.301 platform bundles it is called only from the wrapper and is
    // not exported from its chunk, and the wrapper's opening is unique in the
    // bundle. Nothing here enforces that for later versions.
    String.raw`(?<body>if\([A-Za-z_$][\w$]*\(\2,\3\)\)return 1e6;let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\2\);return (?:[^;{}]*:)?\6\})`,
    // 2.1.305 turned the 1M check into a block returning the catalog window
    // and put a second one-parameter lookup ahead of the helper:
    //
    //   2.1.304  function iE(e,n){if(x8n(e,n))return 1e6;let r=qU(e);return yf(e)&&Gun(e)===null?Math.min(r,PJe):r}
    //   2.1.305  function pE(e,n){if(mXn(e,n)){let h=Xa(qe(Mt(e)))?.context;return Math.max(h?.maximum_window??h?.window??0,n0)}
    //              let r=s5s(e);if(r!==null)return r;let s=o0(e);return kf(e)&&X_t(e)===null?Math.min(s,MCe):s}
    //
    // Pinned the same way as 2.1.301: the block (no nested braces), the
    // lookup returning its non-null result, then the single return ending in
    // the helper's result. Measured on all five 2.1.305 platform bundles (the
    // wrapper is `pE`, `aE` or `iE` by platform): its opening is unique, it is
    // called twice in its module as 2.1.304's was, and the lookup and the
    // helper are each called only from it and not exported. Nothing here
    // enforces that for later versions.
    String.raw`(?<body>if\([A-Za-z_$][\w$]*\(\2,\3\)\)\{[^{}]*\}let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\2\);if\(\6!==null\)return \6;` +
      String.raw`let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\2\);return (?:[^;{}]*:)?\7\})`,
  ].map((body) => new RegExp(resolverHead + body, "g"));
  // 2.1.324 gave the resolver a third parameter, threaded into the 1M check and
  // both lookups, and put a global override ahead of everything:
  //
  //   2.1.323  function jC(e,n){if(X2r(e,n)){…}let r=ySa(e);if(r!==null)return r;let s=BC(e);return …:s}
  //   2.1.324  function T1(e,n,r){let s=IC();if(s!==void 0)return s;if(RVr(e,n,r)){…}
  //              let h=IRa(e,r);if(h!==null)return h;let y=xC(e,r);return …:y}
  //
  // It has its own head so the older shapes stay pinned to exactly two
  // parameters, and the third parameter is captured and required in the 1M
  // check and both lookups; every reference is a named backreference so a
  // group added later cannot shift them. `IC()` returns
  // CLAUDE_CODE_MAX_CONTEXT_TOKENS when DISABLE_COMPACT is set. 2.1.323 read the
  // same variable inside its helper (behind a model gate rather than
  // DISABLE_COMPACT), after the point where calico's lookup was already
  // injected. So the gate around the cap changed upstream, but calico's
  // precedence did not: an explicit per-model mapping wins over the global
  // token cap on both releases.
  resolverShapes.push(
    new RegExp(
      String.raw`(?<open>function [A-Za-z_$][\w$]*\()(?<model>[A-Za-z_$][\w$]*),(?<headers>[A-Za-z_$][\w$]*)(?<brace>,(?<third>[A-Za-z_$][\w$]*)\)\{)` +
        String.raw`(?<body>let (?<override>[A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\);if\(\k<override>!==void 0\)return \k<override>;` +
        String.raw`if\([A-Za-z_$][\w$]*\(\k<model>,\k<headers>,\k<third>\)\)\{[^{}]*\}` +
        String.raw`let (?<looked>[A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\k<model>,\k<third>\);if\(\k<looked>!==null\)return \k<looked>;` +
        String.raw`let (?<base>[A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\k<model>,\k<third>\);return (?:[^;{}]*:)?\k<base>\})`,
      "g"
    )
  );

  // Claude's stock pipeline subtracts an output reserve and may precompute at
  // a separate buffer fraction. In opt-in Calico mode, use the raw mapped
  // window and the explicit percentage as the single compact boundary.
  // The reserve local (Math.min result) and the ctx local are swapped on some
  // platform builds of the same version (arm64: `let n=Math.min(...),r=...`
  // → `return o-n`; elsewhere `let r=Math.min(...),n=...` → `return o-r`), so
  // capture the window and reserve locals instead of pinning `o`/`r`.
  // 2.1.281 passes a `{model,contextWindow,canonical}` record instead of the
  // bare model, so the reserve reads `Math.min(f(e.model),…)`; accept both.
  // 2.1.287 reads the reserve off the record instead,
  // `Math.min(e.maxOutputTokens,…)`; that form is accepted as a third spelling.
  const effectiveWindowPattern =
    /(function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{let ([A-Za-z_$][\w$]*)=Math\.min\((?:[A-Za-z_$][\w$]*\(\2(?:\.model)?\)|\2\.maxOutputTokens),[A-Za-z_$][\w$]*\),([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\)\?\3:void 0,\{window:([A-Za-z_$][\w$]*)\}=[A-Za-z_$][\w$]*\(\2,\5\);return )(\6-\4)(\})/g;

  // Same pinned-parameter bug as the resolver above: 2.1.257 renamed them.
  const precomputePattern =
    /(function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{)(return Math\.min\(\2-Math\.round\(\2\*\3\.precomputeBufferFraction\),([A-Za-z_$][\w$]*)\(\2,\3\)\)\})/g;

  // Status-line consumers (including TokenBar) receive an effective display
  // window while the internal model/compact logic continues to use the raw
  // provider window. This mirrors Codex's raw-vs-usable distinction.
  // 2.1.336 passes a third argument, the window the percentages are taken
  // against, defaulting to the second (`function WXs(e,o,r=o)`):
  //
  //   2.1.335  context_window:lSt(St,Ut),exceeds_200k_tokens:
  //   2.1.336  context_window:WXs(vo,Co,_o),exceeds_200k_tokens:
  //
  // The third argument, when present, is wrapped too, so the percentages are
  // scaled like context_window_size. Measured on 2.1.336 against the mock API
  // with 100K input tokens and CALICO_CONTEXT_DISPLAY_PERCENT=80: stock passes
  // a 400K third argument by default (used 25%), 200K with
  // CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000 (50%); wrapped, those read 31% and
  // 63%. Left unwrapped, the display percentage never reached the percentages
  // in the default setup. An explicit CLAUDE_CODE_AUTO_COMPACT_WINDOW is scaled
  // too, on purpose: README's "status-line denominator" covers both windows.
  // An undefined third argument is passed through as undefined, not wrapped:
  // the wrapper would turn it into NaN and upstream's default (the scaled
  // second argument) would never apply. With CALICO_CONTEXT_DISPLAY_PERCENT
  // unset the wrapper is the identity, so stock behavior is untouched.
  const statuslinePattern =
    /context_window:([A-Za-z_$][\w$]*)\(([^,{}]+),([A-Za-z_$][\w$]*)((?:,[A-Za-z_$][\w$]*)?)\),exceeds_200k_tokens:/g;

  // All four sites or none, each exactly once. Applied independently, a
  // reshaped resolver left the other three rewrites in place: 4 candidates
  // became 3, --assert-all passed (it only fails at zero), and the status-line
  // site called globalThis.__calico_display_window, which only the resolver
  // injection defines. That happened on 2.1.260, 2.1.295 and 2.1.301; the
  // effective-window site was lost the same way on 2.1.281 and 2.1.287. Only
  // the verifier caught them, and `npm run patch:native` does not run it.
  // 2.1.305's reshape was the first to meet this gate: 3 candidates, 0 patched.
  // Reporting zero patched with non-zero candidates is the loud form: it fails
  // --assert-all and names this module. A second match is refused too, since
  // the resolver injection would declare its helper twice in one scope.
  const counts = [
    resolverShapes.reduce((total, pattern) => total + [...content.matchAll(pattern)].length, 0),
    [...content.matchAll(effectiveWindowPattern)].length,
    [...content.matchAll(precomputePattern)].length,
    [...content.matchAll(statuslinePattern)].length,
  ];
  const candidates = counts.reduce((total, count) => total + count, 0);
  if (counts.some((count) => count !== 1)) {
    return { content, candidates, patched: 0 };
  }

  const helpers =
    'function __calico_context_window(e){try{let t=process.env.CALICO_MODEL_CONTEXT_WINDOWS;if(!t)return null;let r=JSON.parse(t);if(!r||typeof r!=="object"||Array.isArray(r)||!Object.hasOwn(r,e))return null;let n=r[e];if(!Number.isInteger(n)||n<100000||n>1000000)return null;return n}catch{return null}}' +
    // __calico_display_window is declared here but called from the status-line
    // site below, which upstream 2.1.242+ places in a different Bun chunk.
    // Chunks are separate ES module scopes, so this one helper has to live on
    // globalThis; a bare declaration resolves at patch time and is undefined
    // at runtime. __calico_context_window stays local because it is only
    // called from the resolver body injected immediately after it.
    'globalThis.__calico_display_window=function(e){let t=Number(process.env.CALICO_CONTEXT_DISPLAY_PERCENT??100);if(!Number.isFinite(t)||t<1||t>100)return e;return Math.floor(e*t/100)};';

  let patched = 0;
  let output = content;

  for (const resolverPattern of resolverShapes) {
    output = output.replace(resolverPattern, (...args) => {
      // Named groups, because the 2.1.324 shape captures the third parameter
      // ahead of the body and so numbers its groups differently.
      const { open, model, headers, brace, body } = args[args.length - 1];
      patched += 1;
      return (
        `${helpers}${open}${model},${headers}${brace}` +
        `let __calico_window=__calico_context_window(${model});` +
        `if(__calico_window!==null)return __calico_window;${body}`
      );
    });
  }

  output = output.replace(
    effectiveWindowPattern,
    (full, prefix, modelParam, headersParam, reserveLocal, ctxLocal, windowLocal, originalReturn, suffix) => {
      patched += 1;
      return `${prefix}process.env.CALICO_MODEL_CONTEXT_WINDOWS?${windowLocal}:${originalReturn}${suffix}`;
    }
  );

  output = output.replace(
    precomputePattern,
    (full, functionStart, modelParam, headersParam, originalBody, percentFn) => {
      patched += 1;
      return `${functionStart}if(process.env.CALICO_MODEL_CONTEXT_WINDOWS)return ${percentFn}(${modelParam},${headersParam});${originalBody}`;
    }
  );

  output = output.replace(
    statuslinePattern,
    (full, contextFn, usage, windowValue, percentWindow) => {
      patched += 1;
      return `context_window:${contextFn}(${usage},globalThis.__calico_display_window(${windowValue})${percentWindow && `,${percentWindow.slice(1)}===void 0?void 0:globalThis.__calico_display_window(${percentWindow.slice(1)})`}),exceeds_200k_tokens:`;
    }
  );

  // The counts above are taken on the input; hold the same contract on the
  // output, in case an earlier rewrite here ever changes text a later pattern
  // needs.
  if (patched !== candidates) {
    return { content, candidates, patched: 0 };
  }
  return { content: output, candidates, patched };
}

function patchCompactTokensSaved(content) {
  // After `/compact`, the CLI prints only `Compacted (ctrl+o to see full
  // summary)`. The Claude mobile app prints how much the compaction actually
  // bought — `Compacted conversation · saved 256.3k tokens`. Both numbers
  // already exist in the CLI: the compaction finaliser returns
  // `preCompactTokenCount` on its result and stamps `postTokens` onto the
  // boundary marker's `compactMetadata`. Nothing renders the difference.
  //
  // Both sites sit in the same Bun chunk (measured on 2.1.259 through 2.1.263:
  // same chunk, one declaration of the renderer in it), so a module-level
  // binding would work. globalThis is used anyway because it keeps both
  // injections in *expression* position. A statement-position injection would
  // have to pin the renderer's whole body to find a safe insertion point, and
  // that body is a spread list upstream adds elements to — exactly the kind of
  // anchor that drifts silently. See __calico_display_window for the same
  // channel used for the harder reason (genuinely different chunks).
  //
  // The renderer's minified name was `w` on 2.1.259 through 2.1.263 (also the
  // name of 111 other functions in those bundles) and has since been `O`, `D`
  // and `I`. It is therefore never
  // matched by name: the call site below is what identifies it, and the second
  // pattern keys off the string literal, which is unique bundle-wide.
  // The spread is captured whole, not assumed to be `<local>.result`. 2.1.267
  // restructured the compact command around a `compact:` callback and now
  // spreads the compaction result directly:
  //
  //   2.1.266  compactionResult:{...c.result,userDisplayMessage:y},displayText:w(e,y)
  //   2.1.267  compactionResult:{...k,userDisplayMessage:M},displayText:O(e,M),result:{…}
  //
  // Requiring the `.result` suffix took this to zero candidates. The render
  // anchor was untouched, so the module reported 1 candidate and refused to
  // apply — the atomicity guard doing its job rather than shipping a producer
  // with no consumer.
  //
  // 2.1.271 changed the renderer's first argument from the bare command context
  // to a field read off it:
  //
  //   2.1.270  displayText:O(e,_)
  //   2.1.271  displayText:O(e.options.verbose,S)
  //
  // Nothing here reads that argument — it is captured only so the replacement
  // can re-emit it verbatim — so it accepts a member chain now. Pinning it to a
  // bare identifier cost the call-site match and, with it, the module: the
  // render anchor still matched, so this reported 1 candidate and 0 patched.
  //
  // 2.1.314 made the renderer return an object carrying displayText (plus a new
  // displayTextIsHintOnly flag), and the caller now spreads it:
  //
  //   2.1.312  displayText:D(e.options.verbose,E),
  //   2.1.314  ...I(e.options.verbose,w),
  //
  // Both leads are accepted and re-emitted verbatim. Spreading a parenthesised
  // comma expression spreads its last operand, so the sequenced producer works
  // unchanged in either position.
  const callSitePattern =
    /compactionResult:\{\.\.\.([A-Za-z_$][\w$]*(?:\.result)?)((?:,(?:[^{}]|\{[^{}]*\})*?)?),userDisplayMessage:([A-Za-z_$][\w$]*)\},(displayText:|\.\.\.)([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*),\3\)/g;

  // Reads the compaction result rather than the caller's `preTokens`/
  // `postTokens` locals: those are declared ~700 characters earlier and only
  // named together in the `finally` telemetry call, so binding them would mean
  // matching across the whole function body. The spread argument is right here
  // in the same expression.
  //
  // Two spellings of the pre-compaction figure, because 2.1.267 moved it: the
  // result's own `preCompactTokenCount`, and `compactMetadata.preTokens`, which
  // is what the new code reads (`tokensBefore:T?.preTokens`). Optional chaining
  // throughout because the boundary marker only carries compactMetadata when
  // its subtype is a compact boundary; a missing number omits the segment
  // rather than rendering `NaN`.
  const summary =
    '((__cc_r)=>{let __cc_m=__cc_r?.boundaryMarker?.compactMetadata,' +
    '__cc_a=__cc_r?.preCompactTokenCount??__cc_m?.preTokens,' +
    '__cc_b=__cc_m?.postTokens;' +
    'if(!Number.isFinite(__cc_a)||!Number.isFinite(__cc_b)||__cc_a<=__cc_b)return;' +
    'let __cc_n=__cc_a-__cc_b;' +
    'return"\\u00B7 saved "+(__cc_n>=1e6?(__cc_n/1e6).toFixed(1)+"M":' +
    '__cc_n>=1e3?(__cc_n/1e3).toFixed(1)+"k":String(__cc_n))+" tokens "})';

  // The value is consumed once and cleared. The producer runs immediately
  // before the consumer in the same expression, so there is no window for a
  // stale read in practice; clearing means a renderer reached by some other
  // path in a later release shows nothing rather than the previous
  // compaction's figure, which would be wrong and look right.
  const renderPattern = /\.dim\("Compacted "\+(?!\(\(\)=>\{let __cc_s)/g;

  // Both injections or neither. Applying them independently would let an
  // upstream bundle that kept only one anchor return partially rewritten
  // content with `patched === 1`, and --assert-all only fails at zero
  // (patch-claude-display.ts, the assertAll block near the end of main): the
  // build would be reported successful with the feature doing nothing.
  // Producer without consumer sets a global nothing reads; consumer without
  // producer reads undefined and concatenates "". Neither breaks the binary,
  // which is exactly why neither is noticeable. The verifier catches this in
  // CI, but `npm run patch:native` does not invoke the verifier, so anyone
  // patching a binary directly would get the silent version.
  const callMatches = [...content.matchAll(callSitePattern)];
  const renderMatches = [...content.matchAll(renderPattern)];
  const candidates = callMatches.length + renderMatches.length;
  if (callMatches.length === 0 || renderMatches.length === 0) {
    // Non-zero candidates with zero patched is the loud form: --assert-all
    // fails on `patched === 0` and names this module.
    return { content, candidates, patched: 0 };
  }

  let output = content.replace(
    callSitePattern,
    // `spreadExpr` is the whole spread argument as it appears upstream —
    // `<local>.result` up to 2.1.266, a bare `<local>` from 2.1.267 — so it is
    // re-emitted verbatim and never has a suffix appended to it.
    (full, spreadExpr, extraFields, displayVar, lead, renderFn, ctxVar) =>
      `compactionResult:{...${spreadExpr}${extraFields},userDisplayMessage:${displayVar}},` +
      `${lead}(globalThis.__calico_compact_saved=${summary}(${spreadExpr}),` +
      `${renderFn}(${ctxVar},${displayVar}))`
  );

  output = output.replace(
    renderPattern,
    () =>
      '.dim("Compacted "+(()=>{let __cc_s=globalThis.__calico_compact_saved;' +
      'globalThis.__calico_compact_saved=void 0;return __cc_s??""})()+'
  );

  return { content: output, candidates, patched: candidates };
}

// True when every `{` opened in text[start, end) is closed again before end, so
// no block opened after the site at `start` still encloses the site at `end`.
// Every kind of body counts, not just `=>{` and `function`: method shorthand,
// getters, class bodies and plain `if(){` blocks all open a `{`. Over-refusing
// an `if` block is loud (--assert-all fails); a missed closure is silent.
//
// This deliberately does not tokenize JavaScript. Regex literals, comments and
// templates are where a hand-written scanner miscounts, and a miscount here
// fails open, so any `` ` `` or `/` in the segment refuses outright. Only plain
// `'…'` and `"…"` strings are skipped: with no regex allowed, a quote can only
// open a string. The 2.1.316–2.1.318 segments contain neither character.
//
// Two things this does not check: a `}` closing a block opened before `start`
// is allowed (2.1.318 closes an `if(Gt){` there), so a callback wrapping the
// progress call alone is not detected; and an expression-bodied arrow is not a
// block. The latter is safe only because every completion pattern starts with
// `let `, which an expression body cannot contain.
// With allowOuterClose false, a `}` that closes a block opened before `start`
// refuses too, so the site at `end` sits directly in the block that `start`
// opens. statusline-committed-usage uses that form: its loops must stay in the
// message_delta block, not merely outside any nested one. A `for` loop is a
// statement, so no expression-bodied arrow can enclose it either.
// Mirrored in scripts/verify-patched-binary.ts; a test runs both on the same inputs.
function blocksOpenedBetweenClose(text, start, end, allowOuterClose = true) {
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

// Applicability: 2.1.328 replaced the tracker's running output total. Read
// from the 2.1.328 and 2.1.329 bundle code (the call order below is not traced
// at runtime; only the final totals are, see PATCHING_PLAYBOOK.md): the tracker is
// `{toolUseCount:0,latestInputTokens:0,latestOutputTokens:0,recentActivities:[],…}`,
// the token count is `latestInputTokens+latestOutputTokens`, and its one
// updater is reached two ways. The agent runner's onStreamTokenEstimate sends
// `response_start` at message_start (which first folds the previous total into
// latestInputTokens) and `tokens` on message_delta, forced at message_stop; the
// assistant-wrapper path sends `tokens` only for finalized usage (stop_reason,
// metered, output_tokens>0). Both ASSIGN latestOutputTokens rather than adding
// to it, so a streamed partial can no longer be summed twice, which is the
// defect this module fixed. Keyed on the tracker initialisers, not a version: a
// bundle with neither still applies and fails loudly.
// The verifier keeps its own copy (backgroundAgentUsageApplies), in lockstep.
function backgroundAgentUsageApplicability(content) {
  if (
    !/\{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0[,}]/.test(content) &&
    /\{toolUseCount:0,latestInputTokens:0,latestOutputTokens:0[,}]/.test(content)
  ) {
    return {
      applies: false,
      reason:
        "upstream tracks only the latest finalized response (latestOutputTokens, 2.1.328+): no running output total to double-count",
    };
  }
  return { applies: true, reason: null };
}

function patchBackgroundAgentUsage(content) {
  const original = content;
  const applicability = backgroundAgentUsageApplicability(content);
  if (!applicability.applies) {
    return { content, candidates: 0, patched: 0, skipped: true, reason: applicability.reason };
  }
  const identifierPattern = "[A-Za-z_$][\\w$]*";
  // The replacement rewrites this initialiser, so any field upstream adds has to
  // be carried across rather than silently dropped: 2.1.246 appended
  // `seenToolUseIds:new Set`. Capture the trailing fields verbatim. A future
  // field whose value contains braces will fail to match, which reports zero
  // candidates and fails --assert-all rather than quietly discarding state.
  const trackerPattern = new RegExp(
    // Upstream adds fields on both sides of recentActivities, not only after it:
    // 2.1.246 appended `seenToolUseIds:new Set`, and 2.1.257 inserted
    // `streamedTokenEstimate`, `streamedTokenEstimateAtResponseStart` and
    // `lastStampedResponseId` BEFORE it, which a pattern demanding
    // `cumulativeOutputTokens:0,recentActivities:` could not match. Capture both
    // runs of fields and re-emit them verbatim, so anything upstream adds keeps
    // working and nothing is silently dropped from the tracker's state.
    `function (${identifierPattern})\\(\\)\\{return\\{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0((?:,[^{}\\[\\]]*)?),recentActivities:\\[\\]((?:,[^{}]*)?)\\}\\}`,
    "g"
  );
  const totalPattern = new RegExp(
    // 2.1.257 extended the sum with `+e.streamedTokenEstimate`. The name is only
    // captured to build the summary anchor below, so accept further terms.
    `function (${identifierPattern})\\((${identifierPattern})\\)\\{return \\2\\.latestInputTokens\\+\\2\\.cumulativeOutputTokens(?:\\+\\2\\.${identifierPattern})*\\}`,
    "g"
  );
  // The two assignments are the anchor; whether they stand as their own
  // statement is not. 2.1.257 folded them into the head of an `if(...)` comma
  // expression so it could append its lastStampedResponseId bookkeeping, which
  // took this from a match to none — and with it eventName, progressPattern and
  // everything downstream, since the whole module keys off this one site.
  // Accept either form and capture which one it is. The folded form's trailing
  // `,` belongs to a condition that continues after the match, so the
  // replacement has to re-open the `if(` rather than swallow it — dropping it
  // leaves a dangling `)` and the module stops parsing, which no text-level
  // check notices because every marker is still present.
  //
  // Two spellings of the usage read, paired rather than crossed. Through
  // 2.1.272 the usage object is read straight off the message. 2.1.273 routes
  // it through a screening function and guards the block on the result:
  //
  //   2.1.272  let d=n.message.usage;if(e.latestInputTokens=…
  //   2.1.273  let d=mQ(n.message.usage);if(d){if(e.latestInputTokens=…
  //
  // Measured from the 2.1.273 macos-arm64 bundle, that function is
  //
  //   function mQ(e){if(e==null||typeof e.input_tokens!=="number")return;
  //     if(typeof e.output_tokens==="number")return e;
  //     return e.output_tokens==null?{...e,output_tokens:0}:void 0}
  //
  // — a shape screen that returns the object unchanged, fills a missing
  // output_tokens with 0, or returns undefined when the shape is not usable.
  // It does not alter any figure it passes through.
  //
  // The replacement re-emits the initialiser and the guard from the matched
  // text rather than rebuilding them. A rebuilt `let d=n.message.usage` would
  // leave the guard reading a truthy raw object where upstream meant it to
  // read the screen's verdict, so the bookkeeping upstream put inside the
  // guard would run on shapes upstream rejected — with every calico marker
  // still present.
  const accountingUsageRead = `if\\((${identifierPattern})\\.type!=="assistant"\\)return;let (${identifierPattern})=`;
  // Group 5 in both patterns below (1 event, 2 usage local, 3 usage
  // initialiser, 4 optional folded `if(`, 5 tracker), so the self-reference is
  // \5 rather than \3 — the usage initialiser and the guard each took a group.
  const accountingAssignments = `(${identifierPattern})\\.latestInputTokens=\\2\\.input_tokens\\+\\(\\2\\.cache_creation_input_tokens\\?\\?0\\)\\+\\(\\2\\.cache_read_input_tokens\\?\\?0\\),\\5\\.cumulativeOutputTokens\\+=\\2\\.output_tokens`;
  const bareAccountingPattern = new RegExp(
    `${accountingUsageRead}(\\1\\.message\\.usage);(if\\()?${accountingAssignments}([;,])`,
    "g"
  );
  const normalizedAccountingPattern = new RegExp(
    `${accountingUsageRead}((?:\\1\\.isUnmetered===!0\\?void 0:)?${identifierPattern}\\(\\1\\.message\\.usage\\));if\\(\\2\\)\\{(if\\()?${accountingAssignments}([;,])`,
    "g"
  );
  const trackerMatches = [...content.matchAll(trackerPattern)];
  const totalMatches = [...content.matchAll(totalPattern)];
  // Same capture layout in both, so the only thing that differs downstream is
  // the guard that has to be re-emitted after our call.
  const accountingForms = [
    ...[...content.matchAll(bareAccountingPattern)].map((match) => ({
      match,
      pattern: bareAccountingPattern,
      guard: "",
    })),
    ...[...content.matchAll(normalizedAccountingPattern)].map((match) => ({
      match,
      pattern: normalizedAccountingPattern,
      guard: `if(${match[2]}){`,
    })),
  ];
  const accountingMatches = accountingForms.map((form) => form.match);
  const trackerName = trackerMatches[0]?.[1];
  const trackerLeadingFields = trackerMatches[0]?.[2] ?? "";
  const trackerUpstreamFields = trackerMatches[0]?.[3] ?? "";
  const totalName = totalMatches[0]?.[1];
  const accountingForm = accountingForms[0];
  const accountingMatch = accountingForm?.match;
  const eventVar = accountingMatch?.[1];
  const usageVar = accountingMatch?.[2];
  const usageInitialiser = accountingMatch?.[3];
  const accountingGuard = accountingForm?.guard ?? "";
  const accountingIfPrefix = accountingMatch?.[4] ?? "";
  const trackerVar = accountingMatch?.[5];
  const accountingTerminator = accountingMatch?.[6] ?? ";";
  const eventIndex = accountingMatch?.index ?? -1;
  const eventFunctionStart = eventIndex === -1 ? -1 : content.lastIndexOf("function ", eventIndex);
  const eventHeaderMatch =
    eventFunctionStart === -1
      ? null
      : content
          .slice(eventFunctionStart, eventIndex)
          .match(new RegExp(`^function (${identifierPattern})\\((${identifierPattern}),(${identifierPattern}),(${identifierPattern}),(${identifierPattern})\\)\\{`));
  const eventName = eventHeaderMatch?.[1];
  const headerTracker = eventHeaderMatch?.[2];
  const headerEvent = eventHeaderMatch?.[3];
  const summaryPattern = totalName
    ? new RegExp(
        `function (${identifierPattern})\\((${identifierPattern})\\)\\{return\\{toolUseCount:\\2\\.toolUseCount,tokenCount:${escapeRegExp(totalName)}\\(\\2\\),lastActivity:\\2\\.recentActivities\\.at\\(-1\\),recentActivities:\\[\\.\\.\\.\\2\\.recentActivities\\]\\}\\}`,
        "g"
      )
    : null;
  const summaryMatches = summaryPattern ? [...content.matchAll(summaryPattern)] : [];
  const summaryName = summaryMatches[0]?.[1];
  const progressPattern =
    eventName && summaryName
      ? new RegExp(
          `${escapeRegExp(eventName)}\\((${identifierPattern}),(${identifierPattern}),(${identifierPattern}),(${identifierPattern})\\.options\\.tools\\),(${identifierPattern})\\((${identifierPattern}),${escapeRegExp(summaryName)}\\(\\1\\),(${identifierPattern})\\);`,
          "g"
        )
      : null;
  const legacyCompletionPattern = new RegExp(
    `let (${identifierPattern})=(${identifierPattern})\\((${identifierPattern}),(${identifierPattern}),(${identifierPattern})\\),(${identifierPattern})=(${identifierPattern})\\(\\1,\\4,(${identifierPattern}),\\{suppressTelemetry:(${identifierPattern})\\}\\);`,
    "g"
  );
  const modelsUsedCompletionPattern = new RegExp(
    // The options object is an anchor, not a contract: 2.1.267 appended
    // `handback` and `handbackInterim` to it, and pinning the closing brace
    // straight after `suppressTelemetry:<ident>` took this from a match to
    // none — which zeroed the whole module, since every downstream anchor is
    // built from these captures. Only groups 1, 3, 4 and 5 are consumed, so
    // accept whatever else upstream puts in there. One level of nesting is
    // allowed because 2.1.267's `handback` value already contains calls, and
    // the next field may contain an object literal.
    `let (${identifierPattern})=(${identifierPattern})\\((${identifierPattern}),(${identifierPattern}),(${identifierPattern})\\),(${identifierPattern})=(${identifierPattern})\\(\\1,\\4,\\{\\.\\.\\.(${identifierPattern}),modelsUsed:(${identifierPattern})\\},\\{suppressTelemetry:(${identifierPattern})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);`,
    "g"
  );
  // 2.1.285 inserts at least one assignment between the transcript call and
  // the finalizer (`pt=Ct?void 0:DKe(T.get(e),e)`). The quantifier is `+`:
  // `*` would also match the modelsUsed form above, which has no middle
  // assignment, and the concatenated matchAll length would be 2. The middle
  // assignment is non-capturing so groups 1, 3, 4 and 5 stay the modelsUsed
  // map (processed transcript, status, owner, raw messages). Its value
  // excludes `;`, including inside one level of braces, so a second finalizer
  // after a semicolon cannot be swallowed into this match. `suppressTelemetry`
  // stays an identifier, which excludes the `!0` decoy.
  const splitCompletionPattern = new RegExp(
    `let (${identifierPattern})=(${identifierPattern})\\((${identifierPattern}),(${identifierPattern}),(${identifierPattern})\\)(?:,${identifierPattern}=(?:[^;{]|\\{(?:[^;}])*\\})*)+,(${identifierPattern})=(${identifierPattern})\\(\\1,\\4,\\{\\.\\.\\.(${identifierPattern}),modelsUsed:(${identifierPattern})\\},\\{suppressTelemetry:(${identifierPattern})(?:,(?:[^{}]|\\{[^{}]*\\})*)?\\}\\);`,
    "g"
  );
  const progressMatches = progressPattern ? [...content.matchAll(progressPattern)] : [];
  const completionMatches = [
    ...[...content.matchAll(legacyCompletionPattern)].map((match) => ({
      match,
      result: match[1],
      status: match[3],
      owner: match[4],
      transcript: match[5],
    })),
    ...[...content.matchAll(modelsUsedCompletionPattern)].map((match) => ({
      match,
      result: match[1],
      status: match[3],
      owner: match[4],
      transcript: match[5],
    })),
    ...[...content.matchAll(splitCompletionPattern)].map((match) => ({
      match,
      result: match[1],
      status: match[3],
      owner: match[4],
      transcript: match[5],
    })),
  ];
  const progressMatch = progressMatches[0];
  const completionMatch = completionMatches[0];
  const progressOwner = progressMatch?.[6];
  const progressStatus = progressMatch?.[7];
  const progressIndex = progressMatch?.index ?? -1;
  const progressFunctionStart =
    progressIndex === -1 ? -1 : content.lastIndexOf("function ", progressIndex);
  const progressEnd =
    progressIndex === -1 || !progressMatch ? -1 : progressIndex + progressMatch[0].length;
  const completionResult = completionMatch?.result;
  const completionStatus = completionMatch?.status;
  const completionOwner = completionMatch?.owner;
  const completionTranscript = completionMatch?.transcript;
  const completionIndex = completionMatch?.match.index ?? -1;
  const completionFunctionStart =
    completionIndex === -1 ? -1 : content.lastIndexOf("function ", completionIndex);
  // The completion must not sit inside a closure (or any block) opened after the
  // progress call. Testing the segment for any `=>` was too
  // blunt: 2.1.318 put `tools.some((at)=>ht(at,ut))` inside an error
  // constructor there, a predicate that closes long before the completion, and
  // the module refused a bundle it handles correctly. What matters is whether a
  // block opened in the segment is still open at the completion.
  const completionRemainsDirect =
    progressEnd !== -1 &&
    completionIndex >= progressEnd &&
    blocksOpenedBetweenClose(content, progressEnd, completionIndex);
  const trackerCount = trackerMatches.length;
  const eventCount = accountingMatches.length;
  const progressCount = progressMatches.length;
  const completionCount = completionMatches.length;
  const candidates = trackerCount + eventCount + progressCount + completionCount;

  if (
    trackerCount !== 1 ||
    totalMatches.length !== 1 ||
    eventCount !== 1 ||
    !eventName ||
    !accountingMatch ||
    headerTracker !== trackerVar ||
    headerEvent !== eventVar ||
    summaryMatches.length !== 1 ||
    progressCount !== 1 ||
    completionCount !== 1 ||
    progressOwner !== completionOwner ||
    progressStatus !== completionStatus ||
    progressFunctionStart === -1 ||
    completionFunctionStart === -1 ||
    progressFunctionStart !== completionFunctionStart ||
    !completionRemainsDirect
  ) {
    return { content: original, candidates, patched: 0 };
  }

  // Background-agent progress is sampled while stream frames are still
  // arriving. Native Claude responses usually expose input usage at
  // message_start, but OpenAI-compatible gateways can leave that provisional
  // wrapper at 0/0 and deliver the authoritative accounting in message_delta.
  // Track both paths by response id and apply cumulative output deltas once.
  const trackerReplacement =
    'function __calicoTrackAgentUsage(e,t,r,n){if(!t||typeof t!=="object")return;let o=["input_tokens","cache_creation_input_tokens","cache_read_input_tokens"].some((s)=>typeof t[s]==="number"),i=(t.input_tokens??0)+(t.cache_creation_input_tokens??0)+(t.cache_read_input_tokens??0);if(o&&(n||i>0))e.latestInputTokens=i;let s=typeof t.output_tokens==="number"&&Number.isFinite(t.output_tokens)?Math.max(0,t.output_tokens):0;if(r==null){if(s>0)e.cumulativeOutputTokens+=s;return}let a=e.responseOutputTokens.get(r)??0;if(s>a)e.cumulativeOutputTokens+=s-a;if(s>a||!e.responseOutputTokens.has(r))e.responseOutputTokens.set(r,Math.max(a,s))}' +
    'function __calicoRefreshAgentUsage(e,t){if(!Array.isArray(t))return;let r=!1;for(let n=t.length-1;n>=0;n--){let o=t[n];if(o?.type==="assistant")r=!0,__calicoTrackAgentUsage(e,o.message?.usage,o.message?.id,o.message?.stop_reason!=null);else if(o?.type==="user"&&r)break}}' +
    // The sweep is declared here, next to the tracker factory, but called from
    // the progress and completion sites. Those used to sit in the same Bun
    // chunk; on 2.1.274 they do not, and a chunk is a separate ES module scope,
    // so the bare name resolved to nothing there. native-bun's module-scope
    // guard caught it and refused the build rather than shipping a binary whose
    // progress path throws on every background agent. Publish the sweep on
    // globalThis at its declaration and call it through globalThis everywhere
    // else — the same treatment active-turn's prompt getter needed for the same
    // reason. __calicoTrackAgentUsage stays a bare call: it is only used from
    // this chunk and from the sweep declared in it.
    'globalThis.__calicoRefreshAgentUsage=__calicoRefreshAgentUsage;' +
    `function ${trackerName}(){return{toolUseCount:0,latestInputTokens:0,cumulativeOutputTokens:0${trackerLeadingFields},recentActivities:[]${trackerUpstreamFields},activeMessageId:null,responseOutputTokens:new Map}}`;
  // The tracker is handed the raw usage object, not upstream's screened one.
  // Both calls below reach the same tracker: this one, and the
  // __calicoRefreshAgentUsage sweep that the progress and completion sites run
  // over the transcript, where only the raw `message.usage` is available — the
  // screening upstream does at this site is not recorded on the message. Two
  // different admission rules writing one tracker means the same response can
  // be counted or skipped depending on which path saw it last, so both use the
  // raw object and __calicoTrackAgentUsage's own per-field numeric guard.
  // That also keeps the tracked figures identical to every release before
  // 2.1.273, where no screening existed at this site at all.
  const eventReplacement =
    `if(${eventVar}.type==="stream_event"){if(${eventVar}.event.type==="message_start")${trackerVar}.activeMessageId=${eventVar}.event.message.id,__calicoTrackAgentUsage(${trackerVar},${eventVar}.event.message.usage,${trackerVar}.activeMessageId,!1);else if(${eventVar}.event.type==="message_delta")__calicoTrackAgentUsage(${trackerVar},${eventVar}.event.usage,${trackerVar}.activeMessageId,${eventVar}.event.delta.stop_reason!=null);else if(${eventVar}.event.type==="message_stop")${trackerVar}.activeMessageId=null;return}if(${eventVar}.type!=="assistant")return;let ${usageVar}=${usageInitialiser};__calicoTrackAgentUsage(${trackerVar},${eventVar}.message.usage,${eventVar}.message.id,${eventVar}.message.stop_reason!=null);`;
  // Called through globalThis: these two sites are in a different Bun chunk
  // from the declaration on 2.1.274, and a bare name does not cross that scope.
  const refreshCall = "globalThis.__calicoRefreshAgentUsage";
  const progressReplacement = `${eventName}(${progressMatch[1]},${progressMatch[2]},${progressMatch[3]},${progressMatch[4]}.options.tools),${refreshCall}(${progressMatch[1]},${completionTranscript}),${progressMatch[5]}(${progressOwner},${summaryName}(${progressMatch[1]}),${progressStatus});`;
  const completionRefresh = `${refreshCall}(${progressMatch[1]},${completionResult}),${progressMatch[5]}(${progressOwner},${summaryName}(${progressMatch[1]}),${progressStatus});`;

  // Every *Replacement string below interpolates captured minified locals
  // (trackerName, eventVar, usageVar, progressMatch[...], …), so each must
  // reach .replace only via a callback — a plain-string 2nd argument would
  // let `$$`/`$&`/`$1`-`$9` in a captured name expand against these regexes.
  let output = original.replace(trackerPattern, () => trackerReplacement);
  // Re-emit, after our call, both the 2.1.273 null guard and the 2.1.257
  // folded `if(` — each opened something the untouched code below this site
  // still closes, and dropping either leaves a dangling brace or paren that no
  // marker check would notice.
  output = output.replace(
    accountingForm.pattern,
    () => `${eventReplacement}${accountingGuard}${accountingIfPrefix}`
  );
  output = output.replace(progressPattern, () => progressReplacement);
  output = output.replace(
    completionMatch.match[0],
    () => completionMatch.match[0] + completionRefresh
  );

  if (
    output.split("function __calicoTrackAgentUsage").length - 1 !== 1 ||
    output.split("function __calicoRefreshAgentUsage").length - 1 !== 1 ||
    output.split("responseOutputTokens:new Map").length - 1 !== 1 ||
    output.split(eventReplacement).length - 1 !== 1 ||
    output.split(progressReplacement).length - 1 !== 1 ||
    output.split(completionRefresh).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched: 4 };
}

// The batch wrapper's message content is the builder's `content` local, or
// (2.1.331+) a local re-destructured from a call that takes it first:
//
//   2.1.330  let{content:pp,…}=…;…,kS={message:{...Wg,content:pp},…
//   2.1.331  let{content:rp,…}=…;…,{content:q_,wireToolInputs:ov}=Gdr(rp,g,…),…,
//            Yy={message:{...Og,content:q_},…
//
// The regex accepts any local there; this check keeps it tied to the builder
// output. Mirrored in scripts/verify-patched-binary.ts; a test runs both.
function batchWrapperContentIsBuilderOutput(text, builderContent, messageSource) {
  const I = "[A-Za-z_$][\\w$]*";
  const message = new RegExp(`\\{message:\\{\\.\\.\\.${escapeRegExp(messageSource)},content:(${I})\\}`).exec(text);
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

function patchStatuslineCommittedUsage(content) {
  const original = content;
  const identifierPattern = "[A-Za-z_$][\\w$]*";
  // The last-assistant usage reducer, in the two spellings upstream has used.
  // Nothing here consumes its body — the name is captured only to prove the
  // bundle declares exactly one such reducer, which is what lets the selector
  // below be located by position. So both forms are accepted, paired rather
  // than crossed: through 2.1.272 the reducer builds the usage object inline;
  // 2.1.273 moved that construction into a shared normaliser (the same one the
  // background-agent accounting site now routes through) and returns its call.
  //
  //   2.1.272  …let r=e[n],s=r?QE(r):void 0;if(s)return{input_tokens:s.input_tokens,…}}return null}
  //   2.1.273  …let r=e[n],s=r?aU(r):void 0;if(s)return VPe(s)}return null}
  const reducerHead = `function (${identifierPattern})\\((${identifierPattern})\\)\\{for\\(let (${identifierPattern})=\\2\\.length-1;\\3>=0;\\3--\\)\\{let (${identifierPattern})=\\2\\[\\3\\],(${identifierPattern})=\\4\\?(${identifierPattern})\\(\\4\\):void 0;if\\(\\5\\)return`;
  const inlineReducerPattern = new RegExp(
    `${reducerHead}\\{input_tokens:\\5\\.input_tokens,output_tokens:\\5\\.output_tokens,cache_creation_input_tokens:\\5\\.cache_creation_input_tokens\\?\\?0,cache_read_input_tokens:\\5\\.cache_read_input_tokens\\?\\?0\\}\\}return null\\}`,
    "g"
  );
  const normalizedReducerPattern = new RegExp(
    `${reducerHead} ?${identifierPattern}\\(\\5\\)\\}return null\\}`,
    "g"
  );
  const legacyWrapperPattern = new RegExp(
    `let (${identifierPattern})=\\{message:\\{\\.\\.\\.(${identifierPattern}),content:(${identifierPattern})\\(\\[(${identifierPattern})\\],(${identifierPattern}),(${identifierPattern})\\.agentId,\\{requestId:(${identifierPattern})\\?\\?void 0,messageId:\\2\\.id\\}\\)\\},requestId:\\7\\?\\?void 0,\\.\\.\\.(${identifierPattern})\\(\\6\\.querySource,\\6\\.spawnedBySkill,\\6\\.activeSkill,\\6\\.activeMcpServer,\\6\\.activeMcpTool\\),type:"assistant",uuid:(${identifierPattern})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,\\.\\.\\.(${identifierPattern})&&\\{advisorModel:\\10\\}((?:,\\.\\.\\.\\{[^{}]*\\})*)\\};`,
    "g"
  );
  const effortWrapperPattern = new RegExp(
    `let (${identifierPattern})=\\{message:\\{\\.\\.\\.(${identifierPattern}),content:(${identifierPattern})\\(\\[(${identifierPattern})\\],(${identifierPattern}),(${identifierPattern})\\.agentId,\\{requestId:(${identifierPattern})\\?\\?void 0,messageId:\\2\\.id\\}\\)\\},requestId:\\7\\?\\?void 0,\\.\\.\\.(${identifierPattern})\\(\\6\\.querySource,\\6\\.spawnedBySkill,\\6\\.activeSkill,\\6\\.activeMcpServer,\\6\\.activeMcpTool\\),type:"assistant",uuid:(${identifierPattern})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,\\.\\.\\.(${identifierPattern})&&\\{advisorModel:\\10\\},\\.\\.\\.(${identifierPattern})!==void 0&&\\{effort:(${identifierPattern})\\}((?:,\\.\\.\\.\\{[^{}]*\\})*)\\};`,
    "g"
  );
  // 2.1.236+: batch tool-use destructuring wraps the content builder. The
  // canonical wrapper is still the one whose content comes from a single
  // bracketed block (`ueo([ia],…)`) and whose message carries no `usage:`;
  // the two fallback sites use `ueo(<var>.content,…)` plus `usage:B5e(…)`
  // and cannot match this shape.
  //
  // 2.1.238 appends a fifth argument to the content builder call
  // (`Gio([Ga],n,i.agentId,{requestId:Te??void 0,messageId:Gr.id},i.storageV5)`),
  // so trailing arguments are matched optionally (see 2.1.323 below for the
  // current form of that run).
  // 2.1.246 appends `,...{}` after the effort spread. Match any trailing spread
  // entries so the wrapper still matches; the replacement is derived from the
  // matched text, so whatever upstream appended is carried across unchanged.
  // 2.1.251 appends a third argument to the batch content builder itself — a
  // callback, `j2t(Uq([…],o,d.agentId,{…},d.storageV5),o,(a,b)=>p0(a,b,…))` —
  // so the call no longer closes right after the second argument. Accept a
  // trailing argument list (nesting depth: see 2.1.323 below).
  // 2.1.257 stopped placing the message object immediately after the
  // destructuring — it inserts wire-tool-input bookkeeping between them
  // (`$c=Ps?Yxe([Hs]):void 0;YD||=…;let Ay=$c?.inputs,`) — and added
  // `wireToolInputs` and `apiBlockIndex` to the object before `requestId`.
  // Neither is something the replacement needs; both are matched loosely and
  // re-emitted from the matched text, so upstream can keep adding to either
  // position. The bounded `[^{}]` runs keep this from swallowing a whole
  // unrelated object.
  // 2.1.257 stopped placing the message object immediately after the
  // destructuring — it inserts wire-tool-input bookkeeping between them
  // (`$c=Ps?Yxe([Hs]):void 0;YD||=…;let Ay=$c?.inputs,`) — and added
  // `wireToolInputs` and `apiBlockIndex` to the object before `requestId`.
  // Neither is something the replacement needs; both are matched loosely and
  // re-emitted from the matched text, so upstream can keep adding to either
  // position. The bounded runs keep this from swallowing an unrelated object.
  //
  // The trailing run after `effort` used to accept only `,...{…}` spreads.
  // 2.1.267 inserted a plain field there (`,perTurnEffort:Ei,...{}`), which
  // took this from a match to none and with it the whole module, since every
  // downstream anchor is built from this one. Nothing reads that group — only
  // 10, 15 and 16 are consumed — so it accepts either form now.
  //
  // 2.1.287 put a spread between `content` and `batchToolUses`:
  //
  //   mp={message:{...ef,content:Ka},...zl!==void 0&&{thinkingDurationMs:zl},
  //     ...pd.length>0&&{batchToolUses:pd},…
  //
  // Spreads there are accepted without a capture group, so the group numbers
  // read below do not move. 2.1.329 added a call-valued spread among them
  // (`...iBn(_f,ie.agentId),...Q_.length>0&&{batchToolUses:Q_}`), accepted
  // with the same batchParenRun as the spread call after requestId.
  // 2.1.331 builds the message content from a second destructure of the
  // builder output; see batchWrapperContentIsBuilderOutput.
  //
  // 2.1.295 added a member-valued field after requestRef
  // (`requestRef:nJ,requestedModel:X.model,...Nne(…)`), so the plain fields
  // between requestId and the attribution spread accept a dotted value.
  //
  // 2.1.323 gave the inner content builder a sixth argument, a callback whose
  // body nests a call: `…messageId:qy.id},Ee.storageV5,(hc)=>tst(A2(hc),e,hc))`.
  // The inner list used to accept one optional member argument and the outer
  // list one level of nesting; both now use batchCallArgs, which accepts
  // arguments nested up to two parentheses deep, so a further appended
  // argument or callback of that depth does not need another edit. `[^()]`
  // cannot cross an unbalanced `)`, so each run still stops at its own call's
  // closing parenthesis. Ceilings: a third nesting level, or a string literal
  // holding a lone parenthesis, still fails closed (match 0, module skipped).
  // Any run nested up to two parentheses deep; the argument lists and the
  // spread call between requestId and the attribution spread share it.
  const batchParenRun = "(?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*";
  const batchCallArgs = `(?:,${batchParenRun})?`;
  const batchWrapperPattern = new RegExp(
    `let\\{content:(${identifierPattern}),batchToolUses:(${identifierPattern})\\}=(${identifierPattern})\\((${identifierPattern})\\(\\[(${identifierPattern})\\],(${identifierPattern}),(${identifierPattern})\\.agentId,\\{requestId:(${identifierPattern})\\?\\?void 0,messageId:(${identifierPattern})\\.id\\}${batchCallArgs}\\),\\6${batchCallArgs}\\)(?:[^{}]|\\{[^{}]*\\})*?,(${identifierPattern})=\\{message:\\{\\.\\.\\.\\9,content:(?:\\1|${identifierPattern})\\}(?:,\\.\\.\\.(?:[^{},]*\\{[^{}]*\\}|${identifierPattern}\\(${batchParenRun}\\)))*,\\.\\.\\.\\2\\.length>0&&\\{batchToolUses:\\2\\}((?:,[^{},]*(?:\\{[^{}]*\\}[^{},]*)?)*?),requestId:\\8\\?\\?void 0,(?:(?:${identifierPattern}:${identifierPattern}(?:\\.${identifierPattern})*|\\.\\.\\.${identifierPattern}\\(${batchParenRun}\\)),)*\\.\\.\\.(${identifierPattern})\\(\\7\\.querySource,\\7\\.spawnedBySkill,\\7\\.activeSkill,\\7\\.activeMcpServer,\\7\\.activeMcpTool\\),type:"assistant",uuid:(${identifierPattern})(?:\\.randomUUID)?\\(\\),timestamp:new Date\\(\\)\\.toISOString\\(\\),\\.\\.\\.!1,\\.\\.\\.(${identifierPattern})&&\\{advisorModel:\\14\\},\\.\\.\\.(${identifierPattern})!==void 0&&\\{effort:(${identifierPattern})\\}((?:,(?:\\.\\.\\.)?[^{},]*(?:\\{[^{}]*\\}[^{},]*)?)*)\\};`,
    "g"
  );
  // Two spellings of the terminal commit, paired rather than crossed. Through
  // 2.1.270 the loop body is the three assignments as a statement. 2.1.271
  // folded them into an `if` head so it could append a fourth operand and a
  // body:
  //
  //   2.1.270  for(let fg of sy)fg.message.usage=id,fg.message.stop_reason=_h,
  //            fg.message.stop_details=ll.delta.stop_details??null;
  //   2.1.271  for(let Yd of gy)if(Yd.message.usage=hu,Yd.message.stop_reason=zd,
  //            Yd.message.stop_details=Al.delta.stop_details??null,
  //            Qg!==void 0)Yd.message.resumable=Qg;
  //
  // Same drift class as 2.1.261's aggregation move, and the same cost: losing
  // this one match took terminalCount to 0 and the module with it, because
  // every downstream anchor is derived from it.
  //
  // The replacement cannot stay a rebuild for the `if` form — that would drop
  // the condition and the `resumable` assignment — so the condition and body
  // are captured and re-emitted verbatim, and the commit is inserted as one
  // more comma operand ahead of the condition. Comma evaluates left to right
  // and yields its last operand, so the `if` still tests what upstream wrote.
  const terminalStatementPattern = new RegExp(
    `for\\(let (${identifierPattern}) of (${identifierPattern})\\)\\1\\.message\\.usage=(${identifierPattern}),\\1\\.message\\.stop_reason=(${identifierPattern}),\\1\\.message\\.stop_details=(${identifierPattern})\\.delta\\.stop_details\\?\\?null;`,
    "g"
  );
  const terminalIfPattern = new RegExp(
    `for\\(let (${identifierPattern}) of (${identifierPattern})\\)if\\(\\1\\.message\\.usage=(${identifierPattern}),\\1\\.message\\.stop_reason=(${identifierPattern}),\\1\\.message\\.stop_details=(${identifierPattern})\\.delta\\.stop_details\\?\\?null,((?:[^()]|\\([^()]*\\))*)\\)((?:[^;{}]|\\{[^{}]*\\})*);`,
    "g"
  );
  // 2.1.281 gave the loop a block and made the stop_details write conditional:
  //
  //   for(let Ll of Su){if(Ll.message.usage=Da,Ll.message.stop_reason=ec,
  //     gl!==null||ec===null)Ll.message.stop_details=Ys.delta.stop_details??null;
  //     if(ed!==void 0)Ll.message.resumable=ed}
  //
  // usage and stop_reason still lead the `if` head, so the commit goes in the
  // same place as for the `if` form: one more comma operand ahead of upstream's
  // condition, with the condition, the stop_details write and the rest of the
  // block re-emitted verbatim.
  const terminalBlockPattern = new RegExp(
    `for\\(let (${identifierPattern}) of (${identifierPattern})\\)\\{if\\(\\1\\.message\\.usage=(${identifierPattern}),\\1\\.message\\.stop_reason=(${identifierPattern}),((?:[^()]|\\([^()]*\\))*)\\)\\1\\.message\\.stop_details=(${identifierPattern})\\.delta\\.stop_details\\?\\?null;((?:[^{}]|\\{[^{}]*\\})*)\\}`,
    "g"
  );
  // Two spellings of the clone sync, paired like the terminal commit above.
  // 2.1.284 folded the three copies into an `if` head so it could append a
  // context_management copy:
  //
  //   2.1.283  for(let{src:Y,dst:Se}of le)Se.usage=Y.usage,…,Se.stop_details=Y.stop_details;
  //   2.1.284  for(let{src:V,dst:be}of ae)if(be.usage=V.usage,…,be.stop_details=V.stop_details,
  //              V.context_management!==void 0)be.context_management=V.context_management;
  //
  // Groups 4 and 5 capture that condition and body. They are re-emitted after
  // the registrations are rewritten to push rows, so their src/dst references
  // are rewritten from `X.` to `X.message.` (see cloneSyncMessageAccess).
  //
  // 2.1.328 gave the loop a block and appended a pausedResponses copy:
  //
  //   for(let{src:Me,dst:ot}of Tt){if(ot.usage=Me.usage,…,ot.stop_details=Me.stop_details,
  //     Me.context_management!==void 0)ot.context_management=Me.context_management;
  //     if(Me.pausedResponses!==void 0)ot.pausedResponses=Me.pausedResponses}
  //
  // Groups 6–8 capture that form's condition, body and the rest of the block,
  // rewritten the same way. A brace in the rest fails closed (match 0).
  const cloneSyncPattern = new RegExp(
    `for\\(let\\{src:(${identifierPattern}),dst:(${identifierPattern})\\}of (${identifierPattern})\\)(?:\\2\\.usage=\\1\\.usage,\\2\\.stop_reason=\\1\\.stop_reason,\\2\\.stop_details=\\1\\.stop_details;|if\\(\\2\\.usage=\\1\\.usage,\\2\\.stop_reason=\\1\\.stop_reason,\\2\\.stop_details=\\1\\.stop_details,((?:[^()]|\\([^()]*\\))*)\\)([^;{}]*);|\\{if\\(\\2\\.usage=\\1\\.usage,\\2\\.stop_reason=\\1\\.stop_reason,\\2\\.stop_details=\\1\\.stop_details,((?:[^()]|\\([^()]*\\))*)\\)([^;{}]*);([^{}]*)\\})`,
    "g"
  );
  const reducerMatches = [
    ...content.matchAll(inlineReducerPattern),
    ...content.matchAll(normalizedReducerPattern),
  ];
  const reducerName = reducerMatches[0]?.[1];
  // The reducer used to be identified at its call site by the name captured at
  // its definition. That stopped working on 2.1.242+: the bundle is split into
  // ES module chunks that import each other under per-chunk aliases, so the
  // statusline function calls the reducer as `Bne` while it is declared as
  // `Eze` elsewhere — and, worse, an unrelated chunk-local `Eze` exists, so
  // minified names are no longer unique across the joined text and pinning one
  // can match the wrong site entirely.
  //
  // Anchor on structure instead: the selector sits immediately after the
  // `<local>=<settings>?.outputStyle||<default>,` assignment in the statusline
  // payload builder, inside the one function that emits `context_window:`, and
  // require exactly one such site. That is weaker than the name equality it
  // replaces — it locates the call rather than proving its callee — but a name
  // captured in another chunk cannot identify anything here, so position plus
  // the surviving `exactly one reducer declaration` gate is what is left.
  const selectorPattern = reducerName
    ? new RegExp(
        `(${identifierPattern}=${identifierPattern}\\?\\.outputStyle\\|\\|[^,]{1,40},)(${identifierPattern})=(${identifierPattern})\\((${identifierPattern})\\),(${identifierPattern})=(${identifierPattern})\\((${identifierPattern}),(${identifierPattern})\\(\\)\\)`,
        "g"
      )
    : null;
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
    // Group 11 captures whatever upstream inserts between batchToolUses and
    // requestId (2.1.257: wireToolInputs + apiBlockIndex), which shifts the
    // trailing captures by one.
    ...[...content.matchAll(batchWrapperPattern)]
      .filter((match) => batchWrapperContentIsBuilderOutput(match[0], match[1], match[9]))
      .map((match) => ({
        match,
        local: match[10],
        effortCondition: match[15],
        effortProperty: match[16],
      })),
  ];
  const wrapperMatch = wrapperMatches[0];
  const wrapperIndex = wrapperMatch?.match.index ?? -1;
  const wrapperLocal = wrapperMatch?.local;
  const wrapperFunctionStart = wrapperIndex === -1 ? -1 : content.lastIndexOf("function ", wrapperIndex);
  const terminalMatches = [
    ...[...content.matchAll(terminalStatementPattern)].map((match) => ({
      match,
      pattern: terminalStatementPattern,
      rawEvent: match[5],
      condition: null,
      body: null,
      block: false,
    })),
    ...[...content.matchAll(terminalIfPattern)].map((match) => ({
      match,
      pattern: terminalIfPattern,
      rawEvent: match[5],
      condition: match[6],
      body: match[7],
      block: false,
    })),
    ...[...content.matchAll(terminalBlockPattern)].map((match) => ({
      match,
      pattern: terminalBlockPattern,
      rawEvent: match[6],
      condition: match[5],
      body: match[7],
      block: true,
    })),
  ];
  const terminalForm = terminalMatches[0];
  const terminalMatch = terminalForm?.match;
  const terminalIndex = terminalMatch?.index ?? -1;
  const terminalFunctionStart = terminalIndex === -1 ? -1 : content.lastIndexOf("function ", terminalIndex);
  const terminalItem = terminalMatch?.[1];
  const terminalArray = terminalMatch?.[2];
  const terminalUsage = terminalMatch?.[3];
  const terminalStop = terminalMatch?.[4];
  const terminalRawEvent = terminalForm?.rawEvent;
  // 2.1.261 folded the aggregation assignment into the head of an `if`, as the
  // first operand of a comma expression:
  //
  //   2.1.260  case"message_delta":{yc=rY(yc,cl.usage);let Sl=…
  //   2.1.261  case"message_delta":{if(Ml=MY(Ml,La.usage),Rn!==void 0&&…)…
  //
  // The assignment is unchanged; only its surroundings moved. Pinning the `{`
  // and the `;` cost the match, and losing it cascaded — terminalArray then
  // resolved to the clone array, so terminalCommitIsDirect and
  // cloneArrayIsDistinctFromTerminal went false too, and the module bailed with
  // 6 candidates and 0 patched. Accept the optional `if(` and either
  // terminator; everything the aggregation identity rests on is still pinned.
  const aggregationPattern =
    terminalUsage && terminalRawEvent
      ? new RegExp(
          // Paired, not a cross-product. `(?:if\()?…[;,]` would also accept
          // `{X=f(…),` — a form the verifier's prefix check rejects — so the
          // patcher could produce a bundle its own verifier then failed. The
          // two spellings that exist are the statement and the `if` head.
          `case"message_delta":\\{(?:${escapeRegExp(terminalUsage)}=(${identifierPattern})\\(${escapeRegExp(terminalUsage)},${escapeRegExp(terminalRawEvent)}\\.usage\\);|if\\(${escapeRegExp(terminalUsage)}=(${identifierPattern})\\(${escapeRegExp(terminalUsage)},${escapeRegExp(terminalRawEvent)}\\.usage\\),)`,
          "g"
        )
      : null;
  const aggregationSegment =
    terminalFunctionStart === -1 ? "" : content.slice(terminalFunctionStart, terminalIndex);
  const aggregationMatches = aggregationPattern
    ? [...aggregationSegment.matchAll(aggregationPattern)]
    : [];
  const firstMessageDelta = aggregationSegment.match(/case"message_delta":\{/);
  const canonicalAggregation = aggregationMatches[0];
  const canonicalAggregationIsFirst =
    canonicalAggregation !== undefined &&
    firstMessageDelta !== null &&
    canonicalAggregation.index === firstMessageDelta.index;
  const canonicalAggregationIndex =
    terminalFunctionStart === -1 || canonicalAggregation?.index === undefined
      ? -1
      : terminalFunctionStart + canonicalAggregation.index;
  // Direct = the loop sits in the message_delta block itself: every block
  // opened after `case"message_delta":{` closes before the loop, and none
  // before it is closed. A `=>` text scan stood in for this until 2.1.328 put
  // an expression-bodied arrow in the case (`B(fk,(vm)=>jf.has(vm))`), which
  // cannot enclose a `for` statement but failed the scan.
  const terminalCommitIsDirect =
    canonicalAggregationIndex !== -1 &&
    blocksOpenedBetweenClose(
      content,
      canonicalAggregationIndex + 'case"message_delta":{'.length,
      terminalIndex,
      false
    );
  const cloneSyncMatches = [...content.matchAll(cloneSyncPattern)];
  const selectorCandidates = selectorPattern ? [...content.matchAll(selectorPattern)] : [];
  const selectorMatches = selectorCandidates.filter((match) => {
    const index = match.index ?? -1;
    const functionStart = content.lastIndexOf("function ", index);
    const functionEnd = content.indexOf("function ", index + match[0].length);
    const segment = content.slice(functionStart, functionEnd === -1 ? content.length : functionEnd);
    // Require the selected usage and the computed window to be exactly the two
    // arguments the payload's `context_window:` is built from. This replaces
    // the name equality with the reducer that chunking made uncheckable: it
    // does not prove the callee is the reducer, but it does prove this site's
    // result is what the status line reports, which is what the patch is for.
    const consumption = new RegExp(
      // 2.1.336 appends the percentage window as a third argument.
      `context_window:${identifierPattern}\\(${escapeRegExp(match[2])},${escapeRegExp(match[5])}(?:,${identifierPattern})?\\)`
    );
    return segment.includes("context_window:") && consumption.test(segment);
  });
  const cloneArray = cloneSyncMatches[0]?.[3];
  // 2.1.283 registers the rows too, for a second loop after the sync that
  // clears `isUnmetered` on the clone (`for(let{srcRow:Y,dstRow:Se}of le)…`):
  //
  //   2.1.282  ve.push({src:I.message,dst:Be.message})
  //   2.1.283  le.push({src:C.message,dst:ye.message,srcRow:C,dstRow:ye})
  //
  // The rows are pinned to the same locals as src/dst and re-emitted verbatim;
  // dropping them would make upstream's loop destructure undefined.
  const cloneRegistrationPattern = cloneArray
    ? new RegExp(
        `${escapeRegExp(cloneArray)}\\.push\\(\\{src:(${identifierPattern})\\.message,dst:(${identifierPattern})\\.message(,srcRow:\\1,dstRow:\\2)?\\}\\)`,
        "g"
      )
    : null;
  const cloneMatches = cloneRegistrationPattern
    ? [...content.matchAll(cloneRegistrationPattern)]
    : [];
  const cloneSyncMatch = cloneSyncMatches[0];
  const cloneSyncIndex = cloneSyncMatch?.index ?? -1;
  const cloneSyncFunctionStart =
    cloneSyncIndex === -1 ? -1 : content.lastIndexOf("function ", cloneSyncIndex);
  const cloneSyncFunctionEnd =
    cloneSyncFunctionStart === -1
      ? -1
      : content.indexOf("function ", cloneSyncIndex + (cloneSyncMatch?.[0].length ?? 0));
  const cloneSyncFunctionSegment =
    cloneSyncFunctionStart === -1
      ? ""
      : content.slice(
          cloneSyncFunctionStart,
          cloneSyncFunctionEnd === -1 ? content.length : cloneSyncFunctionEnd
        );
  const cloneEventPattern = new RegExp(
    `if\\((${identifierPattern})\\.type==="stream_event"&&\\1\\.event\\.type==="message_delta"\\)\\{`,
    "g"
  );
  const cloneEventMatches = [...cloneSyncFunctionSegment.matchAll(cloneEventPattern)].filter(
    (match) => {
      const relativeIndex = match.index ?? -1;
      return (
        relativeIndex !== -1 &&
        cloneSyncFunctionStart + relativeIndex + match[0].length <= cloneSyncIndex
      );
    }
  );
  const cloneEventMatch = cloneEventMatches.at(-1);
  const cloneEventSource = cloneEventMatch?.[1];
  const cloneEventIndex =
    cloneSyncFunctionStart === -1 || cloneEventMatch?.index === undefined
      ? -1
      : cloneSyncFunctionStart + cloneEventMatch.index;
  // Same directness test as the terminal commit, from inside the event block.
  const cloneSyncIsDirect =
    cloneEventIndex !== -1 &&
    blocksOpenedBetweenClose(
      content,
      cloneEventIndex + cloneEventMatch[0].length,
      cloneSyncIndex,
      false
    );
  const cloneRegistrationFunctionStarts = cloneMatches.map((match) => {
    const index = match.index ?? -1;
    return index === -1 ? -1 : content.lastIndexOf("function ", index);
  });
  const wrapperCount = wrapperMatches.length;
  const terminalCount = terminalMatches.length;
  const aggregationCount = canonicalAggregationIsFirst ? 1 : 0;
  const cloneSyncCount = cloneSyncMatches.length;
  const selectorCount = selectorMatches.length;
  const candidates =
    wrapperCount + terminalCount + cloneMatches.length + cloneSyncCount + selectorCount;
  const wrapperFunctionEnd =
    wrapperIndex === -1 || !wrapperMatch
      ? -1
      : content.indexOf("function ", wrapperIndex + wrapperMatch.match[0].length);
  const wrapperFunctionSegment =
    wrapperFunctionStart === -1
      ? ""
      : content.slice(
          wrapperFunctionStart,
          wrapperFunctionEnd === -1 ? content.length : wrapperFunctionEnd
        );
  const wrapperPushPattern =
    terminalArray && wrapperLocal
      ? new RegExp(`${escapeRegExp(terminalArray)}\\.push\\(${escapeRegExp(wrapperLocal)}\\)`)
      : null;
  const cloneSources = new Set(cloneMatches.map((match) => match[1]));
  const cloneSource = cloneMatches[0]?.[1];
  const wrapperAndTerminalShareFunction =
    wrapperFunctionStart !== -1 && terminalFunctionStart === wrapperFunctionStart;
  const cloneRegistrationsOwnSync =
    cloneSyncFunctionStart !== -1 &&
    cloneRegistrationFunctionStarts.every((start) => start === cloneSyncFunctionStart);
  const cloneSourcesMatchStreamEvent =
    cloneEventSource !== undefined &&
    cloneSources.size === 1 &&
    cloneSource === cloneEventSource;
  const wrapperOwnsTerminalArray =
    terminalIndex > wrapperIndex &&
    wrapperPushPattern !== null &&
    wrapperPushPattern.test(
      content.slice(wrapperIndex + (wrapperMatch?.match[0].length ?? 0), terminalIndex)
    );
  // The clone list and the terminal list must not be the same array — writing
  // the terminal commit through the clone registrations would double-apply it.
  // Name inequality was standing in for that, and on 2.1.261 the minifier
  // reused one name in both scopes: `Ac` in a function at 9481073 and `Ac` in
  // another at 8937761, half a megabyte apart. The loops are not even the same
  // shape —
  //
  //   for(let wg of Ac)wg.message.usage=Ml,…
  //   for(let{src:cu,dst:Vf}of Ac)Vf.usage=cu.usage,…
  //
  // one walks items carrying `.message`, the other walks {src,dst} pairs, so
  // they cannot be one array at runtime. Compare the declaring scope instead:
  // the same name in two different functions is two different bindings.
  // The clone list must not be the terminal list: writing the terminal commit
  // through the clone registrations would double-apply it. Name inequality was
  // the proxy for that, and it is not sound. 2.1.261's minifier reused `Ac` for
  // both, so the proxy rejected a bundle that works; three attempts to rescue
  // it with text — comparing enclosing use sites, then requiring a local
  // declaration, then requiring that declaration's block to still be open —
  // each admitted a different false positive, and the last one's premise was
  // wrong on the real bundle anyway: the `let Ac=` it found belongs to a
  // generator that closes before the clone loop. Lexical scope is not
  // recoverable by scanning minified text.
  //
  // So the check moved to where it can actually be decided. tools/local-verify
  // drives the patched binary through a streamed turn; an aliased clone loop
  // throws while destructuring the terminal wrapper, and the harness reports
  // it. That step now runs in CI on every non-Windows leg. Measured on the real
  // 2.1.261: request SENT, assistant text RENDERED, errors none.

  if (
    reducerMatches.length !== 1 ||
    wrapperCount !== 1 ||
    (wrapperMatch.effortCondition !== null &&
      wrapperMatch.effortCondition !== wrapperMatch.effortProperty) ||
    terminalCount !== 1 ||
    aggregationCount !== 1 ||
    cloneMatches.length !== 2 ||
    cloneSyncCount !== 1 ||
    selectorCount !== 1 ||
    !wrapperAndTerminalShareFunction ||
    !wrapperOwnsTerminalArray ||
    !terminalCommitIsDirect ||
    !cloneRegistrationsOwnSync ||
    !cloneSourcesMatchStreamEvent ||
    !cloneSyncIsDirect
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const predicateHelpers =
    'function __calicoUsageHasAccountingSignal(e){if(!e||typeof e!=="object")return!1;return["input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens"].some((t)=>typeof e[t]==="number"&&e[t]!==0)}' +
    'function __calicoUsageIsExactAllZero(e){if(!e||typeof e!=="object")return!1;return e.input_tokens===0&&e.output_tokens===0&&(e.cache_creation_input_tokens===void 0||e.cache_creation_input_tokens===0)&&(e.cache_read_input_tokens===void 0||e.cache_read_input_tokens===0)&&(e.cache_creation?.ephemeral_1h_input_tokens===void 0||e.cache_creation?.ephemeral_1h_input_tokens===0)&&(e.cache_creation?.ephemeral_5m_input_tokens===void 0||e.cache_creation?.ephemeral_5m_input_tokens===0)}';
  const accountingHelper =
    predicateHelpers +
    'function __calicoStatuslineMessages(e){if(!Array.isArray(e))return e;return e.flatMap((t)=>{if(t?.type!=="assistant")return[t];let r=t.__calicoUsageState;if(r?.committed===!0&&r.usage)return[{...t,message:{...t.message,usage:r.usage}}];if(r===void 0&&t.message?.stop_reason!=null&&__calicoUsageHasAccountingSignal(t.message?.usage))return[t];return[]})}';
  const wrapperStateNeedle = ",...!1,";
  const wrapperReplacement = wrapperMatch.match[0].replace(
    wrapperStateNeedle,
    ",...!1,__calicoUsageState:{committed:!1,usage:null},"
  );
  if (
    wrapperMatch.match[0].split(wrapperStateNeedle).length - 1 !== 1 ||
    wrapperReplacement === wrapperMatch.match[0]
  ) {
    return { content: original, candidates, patched: 0 };
  }
  const terminalAssignments = `${terminalItem}.message.usage=${terminalUsage},${terminalItem}.message.stop_reason=${terminalStop},${terminalItem}.message.stop_details=${terminalRawEvent}.delta.stop_details??null`;
  const terminalCommit = `${terminalStop}!=null&&!__calicoUsageIsExactAllZero(${terminalRawEvent}.usage)&&__calicoUsageHasAccountingSignal(${terminalUsage})&&(${terminalItem}.__calicoUsageState.committed=!0,${terminalItem}.__calicoUsageState.usage=${terminalUsage})`;
  // The `if` form's condition and body are upstream's, re-emitted verbatim; the
  // commit goes in as one more comma operand ahead of the condition so the test
  // still yields what upstream wrote.
  const terminalReplacement = terminalForm.block
    ? `for(let ${terminalItem} of ${terminalArray}){if(${terminalItem}.message.usage=${terminalUsage},${terminalItem}.message.stop_reason=${terminalStop},${terminalCommit},${terminalForm.condition})${terminalItem}.message.stop_details=${terminalRawEvent}.delta.stop_details??null;${terminalForm.body}}`
    : terminalForm.condition === null
      ? `for(let ${terminalItem} of ${terminalArray})${terminalAssignments},${terminalCommit};`
      : `for(let ${terminalItem} of ${terminalArray})if(${terminalAssignments},${terminalCommit},${terminalForm.condition})${terminalForm.body};`;
  const cloneReplacements = cloneMatches.map(
    (match) => `${cloneArray}.push({src:${match[1]},dst:${match[2]}${match[3] ?? ""}})`
  );
  const cloneSyncSource = cloneSyncMatches[0][1];
  const cloneSyncDestination = cloneSyncMatches[0][2];
  const cloneSyncAssignments = `${cloneSyncDestination}.message.usage=${cloneSyncSource}.message.usage,${cloneSyncDestination}.message.stop_reason=${cloneSyncSource}.message.stop_reason,${cloneSyncDestination}.message.stop_details=${cloneSyncSource}.message.stop_details,${cloneSyncDestination}.__calicoUsageState=${cloneSyncSource}.__calicoUsageState`;
  // The `if` form's condition and body read the loop locals as messages, but
  // after the rewrite they are rows, so each `X.` becomes `X.message.`. Every
  // occurrence has to be a member access for that to be sound; a bare use
  // (passed to a call, compared by identity) leaves the module untouched.
  // A string or template literal could contain text shaped like `X.`, which
  // the rewrite would change too; rather than tokenise JavaScript, any quote
  // character fails closed (2.1.284's condition and body contain none).
  const cloneSyncMessageAccess = (expression) => {
    if (/["'`]/.test(expression)) {
      return null;
    }
    let rewritten = expression;
    for (const local of [cloneSyncSource, cloneSyncDestination]) {
      const escaped = escapeRegExp(local);
      const bare = new RegExp(`(?<![\\w$.])${escaped}(?![\\w$])`, "g");
      const member = new RegExp(`(?<![\\w$.])${escaped}\\.`, "g");
      if ((expression.match(bare) || []).length !== (expression.match(member) || []).length) {
        return null;
      }
      rewritten = rewritten.replace(member, () => `${local}.message.`);
    }
    return rewritten;
  };
  const cloneSyncCondition = cloneSyncMatches[0][4] ?? cloneSyncMatches[0][6];
  const cloneSyncBody = cloneSyncMatches[0][5] ?? cloneSyncMatches[0][7];
  const cloneSyncRest = cloneSyncMatches[0][8];
  const cloneSyncConditionAsMessage =
    cloneSyncCondition === undefined ? undefined : cloneSyncMessageAccess(cloneSyncCondition);
  const cloneSyncBodyAsMessage =
    cloneSyncBody === undefined ? undefined : cloneSyncMessageAccess(cloneSyncBody);
  const cloneSyncRestAsMessage =
    cloneSyncRest === undefined ? undefined : cloneSyncMessageAccess(cloneSyncRest);
  if (
    cloneSyncConditionAsMessage === null ||
    cloneSyncBodyAsMessage === null ||
    cloneSyncRestAsMessage === null
  ) {
    return { content: original, candidates, patched: 0 };
  }
  const cloneSyncHead = `for(let{src:${cloneSyncSource},dst:${cloneSyncDestination}}of ${cloneArray})`;
  const cloneSyncReplacement =
    cloneSyncCondition === undefined
      ? `${cloneSyncHead}${cloneSyncAssignments};`
      : cloneSyncRest === undefined
        ? `${cloneSyncHead}if(${cloneSyncAssignments},${cloneSyncConditionAsMessage})${cloneSyncBodyAsMessage};`
        : `${cloneSyncHead}{if(${cloneSyncAssignments},${cloneSyncConditionAsMessage})${cloneSyncBodyAsMessage};${cloneSyncRestAsMessage}}`;
  const selectorMatch = selectorMatches[0];
  // The reducer is called through whatever local name this chunk imported it
  // under (selectorMatch[3]), not the name captured at its declaration site.
  const selectorReplacement =
    `${selectorMatch[1]}${selectorMatch[2]}=${selectorMatch[3]}(__calicoStatuslineMessages(${selectorMatch[4]}))` +
    `,${selectorMatch[5]}=${selectorMatch[6]}(${selectorMatch[7]},${selectorMatch[8]}())`;

  // wrapperReplacement/terminalReplacement/cloneSyncReplacement interpolate
  // captured minified locals (terminalItem, terminalArray, cloneSyncSource,
  // …); route them through callbacks so a captured `$$`/`$&` cannot expand.
  let output = original.replace(wrapperMatch.match[0], () => wrapperReplacement);
  output = output.replace(terminalForm.pattern, () => terminalReplacement);
  let cloneIndex = 0;
  output = output.replace(cloneRegistrationPattern, () => cloneReplacements[cloneIndex++]);
  output = output.replace(cloneSyncPattern, () => cloneSyncReplacement);

  const selectorOutputMatch = [...output.matchAll(selectorPattern)][0];
  const selectorIndex = selectorOutputMatch?.index ?? -1;
  const functionStart = output.lastIndexOf("function ", selectorIndex);
  if (selectorIndex === -1 || functionStart === -1) {
    return { content: original, candidates, patched: 0 };
  }

  // The terminal-commit loop calls the two predicates from a different Bun
  // chunk than the status-line payload builder that carries the helper block,
  // and neither chunk statically imports the other, so a single shared
  // definition is not reliably evaluated first. Give that site its own copy of
  // the two pure predicates; __calicoStatuslineMessages stays single because it
  // is only called from the selector, in this same function.
  const terminalCommitIndex = output.indexOf(terminalReplacement);
  const terminalHelperStart =
    terminalCommitIndex === -1 ? -1 : output.lastIndexOf("function ", terminalCommitIndex);
  if (terminalHelperStart === -1) {
    return { content: original, candidates, patched: 0 };
  }

  for (const [insertAt, helpers] of [
    [functionStart, accountingHelper],
    [terminalHelperStart, predicateHelpers],
  ].sort((a, b) => b[0] - a[0])) {
    output = output.slice(0, insertAt) + helpers + output.slice(insertAt);
  }
  output = output.replace(selectorPattern, () => selectorReplacement);

  if (
    output.split(wrapperReplacement).length - 1 !== 1 ||
    output.split(terminalReplacement).length - 1 !== 1 ||
    cloneReplacements.some((replacement) => output.split(replacement).length - 1 !== 1) ||
    output.split(cloneSyncReplacement).length - 1 !== 1 ||
    output.split(selectorReplacement).length - 1 !== 1 ||
    output.split("function __calicoUsageHasAccountingSignal").length - 1 !== 2 ||
    output.split("function __calicoUsageIsExactAllZero").length - 1 !== 2 ||
    output.split("function __calicoStatuslineMessages").length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched: 6 };
}

// Claude Code's statusline payload builder reads the header-derived rate-limit
// state (five_hour, seven_day, seven_day_overage_included, overage) but projects
// only the first two into the JSON handed to the status line command. The other
// two windows are already parsed from response headers on the same object, so
// forwarding them costs nothing at render time. Upstream labels
// seven_day_overage_included "Fable 5 limit"; overage is the usage-credit window.
// Both keep their upstream key names so a future upstream projection is a
// drop-in replacement for this patch.
// Restore the fullscreen sticky prompt header, which stopped rendering in
// 2.1.247 and is still broken in 2.1.251 (anthropics/claude-code#90299).
//
// Through 2.1.246 the sticky-prompt component read the viewport on every
// render. 2.1.247 rewrote the same reads under compiler-style memoization keyed
// on the viewport HANDLE:
//
//   if(Eo[2]!==ot.handle)iS=ot.handle?.isSticky()??!0,Eo[2]=ot.handle,Eo[3]=iS;else iS=Eo[3];
//
// `ot.handle` keeps the same object identity for the lifetime of the list, so
// each read is evaluated once at mount — while the view is still pinned to the
// bottom, so isSticky() returns true — and that value is reused forever. The
// prompt-scan that fills the header is gated on `!isSticky`, so it never runs.
// getScrollTop and getPendingDelta are frozen on the same key, which also
// freezes the derived offset the scan compares against.
//
// The scroll subscription still triggers re-renders; they just reuse the stale
// cache. The "Jump to bottom" pill is unaffected because it calls
// handle.isSticky() directly inside a callback rather than through the memo,
// which is why scroll state looks correctly detected while the header is blank.
//
// Force the three guards instead of removing the memo: the cache writes stay
// well-formed, the downstream scan memo keyed on the derived offset invalidates
// on its own once these recompute, and the edit is one insertion per site.
// Bundles that never memoized these reads report skipped rather than failing
// --assert-all, since the feature works there without help.
function patchStickyPromptHeader(content) {
  const original = content;
  const identifier = "[A-Za-z_$][\\w$]*";
  const memoizedViewportRead = new RegExp(
    `if\\((${identifier})\\[(\\d+)\\]!==(${identifier})\\.handle\\)(${identifier})=\\3\\.handle\\?\\.(isSticky|getScrollTop|getPendingDelta)\\(\\)\\?\\?(?:!0|0),\\1\\[\\2\\]=\\3\\.handle,\\1\\[(\\d+)\\]=\\4;else \\4=\\1\\[\\6\\];`,
    "g"
  );
  const matches = [...content.matchAll(memoizedViewportRead)];
  const candidates = matches.length;

  if (candidates === 0) {
    // Two causes look identical here: upstream stopped memoizing these reads
    // (2.1.267 did, and there is nothing to force), or upstream reshaped the
    // memo and the header bug is back.
    //
    // A probe that tried to tell them apart lived here for five review rounds
    // and is gone. It had to decide whether a match belonged to this component,
    // and that ownership test is load-bearing in *both* directions: undecided
    // means either waiving a live regression or failing --assert-all on a
    // healthy build, so there is no safe default. Every implementation was a
    // heuristic over minified text, and each round found another JavaScript
    // form the last one did not handle — an unbounded forward slice, a closed
    // nested helper taken as the owner, a destructured parameter's brace read
    // as the body's, a `}` inside a string literal ending the function early.
    // Two of those silently shipped the very regression the probe existed to
    // catch. Telling the shapes apart properly needs a real lexer, which is
    // more machinery than a display module whose failure mode is a blank
    // sticky header warrants.
    //
    // What covers the reshape case instead:
    //   - the verifier's `stale` pattern still fails on a memo that is present
    //     and unpatched, which is the shape upstream has actually emitted;
    //   - tests/sticky-prompt-header.test.js renders the component twice and
    //     checks the header re-publishes after a scroll, which is the one check
    //     no source-shape change can walk around.
    //
    // The accepted gap, stated rather than papered over: a memo upstream
    // reshapes into a form the exact pattern above cannot match is skipped
    // silently. That was also the behaviour before the probe existed.
    return {
      content: original,
      candidates: 0,
      patched: 0,
      skipped: true,
      reason: "viewport reads are not memoized on the handle in this bundle",
    };
  }

  // All three reads belong to one component. Requiring them to share the cache
  // local, the viewport local and the enclosing function is what stops this
  // from forcing a guard in some other memoized component that happens to read
  // a `.handle`.
  const [first] = matches;
  const cacheLocal = first[1];
  const viewportLocal = first[3];
  const kinds = new Set(matches.map((match) => match[5]));
  const functionStarts = new Set(
    matches.map((match) => content.lastIndexOf("function ", match.index ?? -1))
  );
  const owningFunctionStart = functionStarts.values().next().value;

  if (
    candidates !== 3 ||
    kinds.size !== 3 ||
    !matches.every((match) => match[1] === cacheLocal && match[3] === viewportLocal) ||
    functionStarts.size !== 1 ||
    owningFunctionStart === -1 ||
    // The component that owns the header publishes it through this setter, and
    // the literal occurs twice in the whole bundle. Nothing weaker identifies
    // the sticky-prompt component; the memo shape alone is a compiler idiom.
    // Every read must be owned, not just the first.
    !matches.every((match) => ownedByStickyComponent(content, match.index ?? -1))
  ) {
    return { content: original, candidates, patched: 0 };
  }

  let output = content;
  let patched = 0;
  // Splice from the last match backwards so earlier offsets stay valid.
  for (const match of [...matches].sort((a, b) => (b.index ?? 0) - (a.index ?? 0))) {
    const start = match.index ?? -1;
    if (start === -1 || !output.startsWith("if(", start)) {
      return { content: original, candidates, patched: 0 };
    }
    output = `${output.slice(0, start + 3)}!0||${output.slice(start + 3)}`;
    patched += 1;
  }

  if (output.split("!0||").length - 1 - (content.split("!0||").length - 1) !== 3) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched };
}

// Fullscreen scrolling re-runs every plugin `ui.render` hook for the transcript
// messages at the viewport's edges, on every wheel step. The engine caches a
// plugin's answer under a key built by `valueKeyOf` (2.1.318: chunk 427,
// minified `Vpr`) from the viewport columns, isFullscreen and a hash of the
// whole props object, and props carry `onScreen` (which rows of the message the
// viewport shows, or null while it is drawn outside the viewport). A scroll
// changes onScreen, so the key changes, the cache misses, and the whole plugin
// chain, tree validation and rebuild run again for a message whose content did
// not change.
//
// The same key also drives the UI's re-request (the effect dependency in the
// transcript row) and the held-row lookup behind askedOnScreen/heldRowsOf. A
// cache entry records the onScreen of the dispatch that created it, and the
// engine's held-row path (noteHeldRows) only records rows while that is null.
// Dropping onScreen from the key outright would freeze an entry first drawn
// off-screen as off-screen for good, and leave a mod that draws a placeholder
// off-screen on its placeholder. So the key keeps whether onScreen is null and
// drops only the row range: a message still re-renders when it enters or
// leaves the viewport, once each way, and no longer on every wheel step while
// it stays visible. A mod reading e.props.onScreen keeps the range from the
// render that brought the message on screen: one that draws only the visible
// rows and placeholders for the rest keeps those placeholders on screen as
// more of the message scrolls in, so it should not run with the env on.
//
// That still breaks the documented promise that a plugin hears onScreen again
// on a scroll, so the change is opt-in: it does nothing unless
// CALICO_STABLE_ONSCREEN=1. The env is read on every call, not once when the
// chunk loads: Claude Code copies the settings.json `env` block into
// process.env during startup, and a chunk evaluated before that would never
// see a value set there.
//
// `kos` memoizes its hash on the props object's identity, so the stripped copy
// is memoized on the props object it was made from: key computations handed
// the same object (the cache lookup and the row's re-request effect, read from
// the 2.1.319 bundle) share one copy and one hash. The held-row lookup builds a
// fresh props object per call, so it pays a copy and a serialization each time;
// stock pays the serialization there too.
const STABLE_ONSCREEN_HELPER = "__calicoStableOnScreenProps";

function patchPluginRenderStableOnScreen(content) {
  if (content.includes(`function ${STABLE_ONSCREEN_HELPER}(`)) {
    // One candidate, nothing patched: an already patched bundle, which the
    // playbook tells apart from a reshaped key (zero candidates).
    return { content, candidates: 1, patched: 0 };
  }
  const identifier = "[A-Za-z_$][\\w$]*";
  const site = new RegExp(
    `var (${identifier})=\\((${identifier})\\)=>\\[\\2\\.viewport\\?\\.columns\\?\\?"",\\2\\.viewport\\?\\.isFullscreen\\?\\?"",(${identifier})\\(\\2\\.props\\)\\]\\.join\\("\\\\x00"\\);`,
    "g"
  );
  const matches = [...content.matchAll(site)];
  if (matches.length !== 1) {
    return { content, candidates: matches.length, patched: 0 };
  }
  const [match] = matches;
  const [whole, keyFn, param, hashFn] = match;
  const start = match.index;
  const helper =
    `var __calicoStableOnScreenSeen=new WeakMap;` +
    `function ${STABLE_ONSCREEN_HELPER}(p){` +
    `if(process.env.CALICO_STABLE_ONSCREEN!=="1"||p===null||typeof p!=="object"||!Object.hasOwn(p,"onScreen"))return p;` +
    `let s=__calicoStableOnScreenSeen.get(p);` +
    `if(s===void 0){s={...p,onScreen:p.onScreen==null?p.onScreen:1};__calicoStableOnScreenSeen.set(p,s)}` +
    `return s}`;
  const key =
    "var " + keyFn + "=(" + param + ")=>[" + param + '.viewport?.columns??"",' + param +
    '.viewport?.isFullscreen??"",' + hashFn + "(" + STABLE_ONSCREEN_HELPER + "(" + param + '.props))].join("\\x00");';
  const output = content.slice(0, start) + helper + key + content.slice(start + whole.length);
  return { content: output, candidates: 1, patched: 1 };
}

function patchStatuslineRateLimitWindows(content) {
  const original = content;
  const identifier = "[A-Za-z_$][\\w$]*";
  const window = (local, key, percentage) =>
    `...${local}.${key}&&{${key}:{used_percentage:${percentage(local, key)},resets_at:${local}.${key}.resets_at}}`;

  // Match the projection object by its opening entries only, and find its end
  // by brace matching. 2.1.251 appended a third entry —
  // `...X()==="gateway"&&L.overage&&{spend_limit:{…}}` — so a pattern that
  // required `}` right after seven_day stopped matching and the module went to
  // zero candidates. Enumerating the new entry would only invite the next one,
  // and rewriting the object without it would silently drop an upstream field:
  // capture whatever follows seven_day and re-emit it verbatim.
  //
  // How each entry spells its percentage is the second axis. Every bundle
  // through 2.1.274 wrote it inline as `L.five_hour.utilization*100`; 2.1.275
  // hoisted it into a helper and writes `wQe(L.five_hour.utilization)`, whose
  // measured definition in that bundle is
  // `function wQe(t){return Math.round(t*1000)/10}` — the same percentage,
  // rounded to one decimal. Accept exactly the two spellings upstream emits,
  // paired rather than crossed, and re-emit the added windows in whichever one
  // this bundle carries: writing `*100` into a bundle that rounds would give
  // the two added windows a visibly different precision from the two already
  // there.
  const projectionPrefix = (percentage) =>
    `\\{\\.\\.\\.(${identifier})\\.five_hour&&\\{five_hour:\\{used_percentage:${percentage("five_hour")},resets_at:\\1\\.five_hour\\.resets_at\\}\\},\\.\\.\\.\\1\\.seven_day&&\\{seven_day:\\{used_percentage:${percentage("seven_day")},resets_at:\\1\\.seven_day\\.resets_at\\}\\}`;
  const bareProjectionPattern = new RegExp(
    projectionPrefix((key) => `\\1\\.${key}\\.utilization\\*100`),
    "g"
  );
  // Group 2 is the helper, captured on the five_hour entry and back-referenced
  // on seven_day so a bundle that somehow used two different helpers does not
  // match at all.
  const normalizedProjectionPattern = new RegExp(
    projectionPrefix((key) =>
      key === "five_hour"
        ? `(${identifier})\\(\\1\\.five_hour\\.utilization\\)`
        : `\\2\\(\\1\\.seven_day\\.utilization\\)`
    ),
    "g"
  );
  // The guard was `(L.five_hour||L.seven_day)` and is `(L.five_hour||
  // L.seven_day||L.spend_limit)` on 2.1.251. The replacement below tests
  // `Object.keys(L).length>0`, which subsumes any number of alternatives, so
  // accept an open-ended chain rather than the exact pair.
  const guardPattern = new RegExp(
    `\\.\\.\\.\\((${identifier})\\.five_hour(?:\\|\\|\\1\\.[\\w$]+)+\\)&&\\{rate_limits:\\1\\}`,
    "g"
  );

  // Expand each prefix match to the full object literal it opens, so the rest
  // of this function can go on treating a projection match as {text, index,
  // local} and additionally knows what trailing entries to carry across and
  // which percentage spelling to re-emit.
  const projectionForms = [
    ...[...content.matchAll(bareProjectionPattern)].map((match) => ({
      match,
      percentage: (local, key) => `${local}.${key}.utilization*100`,
    })),
    ...[...content.matchAll(normalizedProjectionPattern)].map((match) => ({
      match,
      percentage: (local, key) => `${match[2]}(${local}.${key}.utilization)`,
    })),
  ];
  const projectionMatches = projectionForms.flatMap((form) => {
    const match = form.match;
    const start = match.index ?? -1;
    const end = start === -1 ? -1 : closingBraceIndex(content, start);
    if (start === -1 || end === -1) {
      return [];
    }
    return [
      {
        text: content.slice(start, end + 1),
        index: start,
        local: match[1],
        percentage: form.percentage,
        // Everything upstream appended after seven_day, closing `}` excluded.
        tail: content.slice(start + match[0].length, end),
      },
    ];
  });
  const guardMatches = [...content.matchAll(guardPattern)];
  const candidates = projectionMatches.length + guardMatches.length;

  if (projectionMatches.length !== 1 || guardMatches.length !== 1) {
    return { content: original, candidates, patched: 0 };
  }

  const projectionLocal = projectionMatches[0].local;
  const guardLocal = guardMatches[0][1];

  // Global counts alone do not prove the two anchors belong to each other: an
  // upstream bundle could carry each shape once in unrelated functions, and
  // rewriting both would widen a guard that never sees the added windows.
  // Two independent ownership proofs, because a minified local name like `P`
  // recurs across functions:
  //   1. both anchors sit inside the same function
  //   2. the projection literal is the initializer of the very local the guard reads
  const projectionIndex = projectionMatches[0].index;
  const guardIndex = guardMatches[0].index ?? -1;
  const projectionFunctionStart =
    projectionIndex === -1 ? -1 : content.lastIndexOf("function ", projectionIndex);
  const guardFunctionStart =
    guardIndex === -1 ? -1 : content.lastIndexOf("function ", guardIndex);
  const sharesPayloadBuilder =
    projectionFunctionStart !== -1 && projectionFunctionStart === guardFunctionStart;
  // `.` is excluded from the boundary class deliberately: without it,
  // `x.A={...projection...}` reads as an assignment to a local named `A`, and
  // the windows would be added to a property while an unrelated local drives
  // the guard. Same boundary as the occurrence test below.
  const projectionAssignsGuardLocal =
    projectionIndex !== -1 &&
    new RegExp(`(?:^|[^\\w$.])${escapeRegExp(guardLocal)}=$`).test(
      content.slice(Math.max(0, projectionIndex - 40), projectionIndex)
    );

  // `function ` does not bound a lexical scope on its own. An arrow callback can
  // hold the projection while the guard sits in the enclosing function with a
  // shadowed local of the same name:
  //   items.map(()=>{let A={...projection...}}); let A=other; return {...guard...}
  // Both lastIndexOf calls land on the enclosing function and the initializer
  // test sees the callback's `A=`, so neither check above rejects it. Walk the
  // text between the anchors instead and require that reaching the guard never
  // closes a bracket it did not open — that is, the guard is reached without
  // leaving the block the projection lives in.
  const projectionEnd =
    projectionIndex === -1 ? -1 : projectionIndex + projectionMatches[0].text.length;
  let leftProjectionScope = projectionEnd === -1 || guardIndex < projectionEnd;
  if (!leftProjectionScope) {
    let depth = 0;
    for (const ch of content.slice(projectionEnd, guardIndex)) {
      if (ch === "{" || ch === "(" || ch === "[") {
        depth += 1;
      } else if (ch === "}" || ch === ")" || ch === "]") {
        depth -= 1;
        if (depth < 0) {
          leftProjectionScope = true;
          break;
        }
      }
    }
  }

  // Every way the guard's local can stop referring to this projection —
  // reassignment, a shadowing `let` in a deeper block, an arrow parameter, a
  // destructuring or catch binding — is a distinct syntactic form, and matching
  // them one at a time only invites the next one. This patcher has no AST to
  // resolve bindings with, so it asks for something stricter and complete
  // instead: the name must not occur between the two anchors at all. If it
  // never appears, it cannot have been rebound or shadowed by any form.
  //
  // Property accesses are excluded, since `x.A` binds nothing. In the bundles
  // this targets the span between the anchors is the remainder of the payload
  // object literal and does not mention the local at all.
  const between = projectionEnd === -1 ? "" : content.slice(projectionEnd, guardIndex);
  const guardLocalOccursBetween = new RegExp(
    `(?:^|[^\\w$.])${escapeRegExp(guardLocal)}(?![\\w$])`
  ).test(between);

  if (
    !sharesPayloadBuilder ||
    !projectionAssignsGuardLocal ||
    leftProjectionScope ||
    guardLocalOccursBetween
  ) {
    return { content: original, candidates, patched: 0 };
  }
  // Carry upstream's trailing entries across verbatim. Rewriting the object
  // without them would silently drop a field the statusline payload is supposed
  // to carry — 2.1.251's `spend_limit` being the first one.
  const projectionTail = projectionMatches[0].tail;
  const projectionPercentage = projectionMatches[0].percentage;
  const projectionReplacement = `{${[
    "five_hour",
    "seven_day",
    "seven_day_overage_included",
    "overage",
  ]
    .map((key) => window(projectionLocal, key, projectionPercentage))
    .join(",")}${projectionTail}}`;
  const guardReplacement = `...Object.keys(${guardLocal}).length>0&&{rate_limits:${guardLocal}}`;

  // projectionReplacement/guardReplacement interpolate the captured
  // projectionLocal/guardLocal names; use callbacks so a captured `$1`-style
  // name cannot be read back as a backreference against these regexes.
  // Splice by offset rather than String.replace: the matched text is the whole
  // object literal, located by brace matching, and re-searching for it would
  // rewrite the first textual occurrence anywhere in the joined bundle.
  const projectionText = projectionMatches[0].text;
  let output =
    original.slice(0, projectionIndex) +
    projectionReplacement +
    original.slice(projectionIndex + projectionText.length);
  output = output.replace(guardPattern, () => guardReplacement);

  if (
    output.split(projectionReplacement).length - 1 !== 1 ||
    output.split(guardReplacement).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched: 2 };
}

function patchGatewayFastMode(content) {
  const original = content;
  const identifier = "[A-Za-z_$][\\w$]*";
  // 2.1.337 opens both handlers with a mod guard,
  // `if(U.modShaped&&s8())return h("/fast blocked: …",{display:"system"}),null;`
  // (thin: `return{type:"text",value:"/fast blocked: …"};`). It is optional and
  // non-capturing, so group numbers are unchanged; the gateway branch is still
  // inserted after it, so a mod-shaped /fast stays blocked under remora too.
  const modGuard = "(?:if\\(" + identifier + "\\.modShaped&&" + identifier + "\\(\\)\\)return[^;]*;)?";
  const interactivePattern = new RegExp(
    "async function (" +
      identifier +
      ")\\((" +
      identifier +
      "),(" +
      identifier +
      "),(" +
      identifier +
      ")\\)\\{" +
      modGuard +
      "if\\(!(" +
      identifier +
      ")\\(\\)\\)return \\2\\((" +
      identifier +
      ")\\(\\)\\?\\?\"Fast mode is not available\"\\),null;",
    "g"
  );
  const thinPattern = new RegExp(
    "async function (" +
      identifier +
      ")\\((" +
      identifier +
      "),(" +
      identifier +
      ")\\)\\{" +
      modGuard +
      "if\\(!(" +
      identifier +
      ")\\(\\)\\)return\\{type:\"text\",value:(" +
      identifier +
      ")\\(\\)\\?\\?\"Fast mode is not available\"\\};",
    "g"
  );
  // The description interpolates one call, `${R9()}`, or since 2.1.321 a call
  // wrapping one, `${dtt(at())}`. Any interpolation without `{`, `}` or a
  // backtick is captured and re-emitted verbatim; one with an object-literal
  // argument still fails closed (0 patched).
  const localJsxPattern =
    /([A-Za-z_$][\w$]*)=\{type:"local-jsx",name:"fast",get description\(\)\{return`Toggle fast mode \(\$\{([^`{}]+)\}\)`\},get isHidden\(\)\{return!([A-Za-z_$][\w$]*)\(\)\},argumentHint:"\[on\|off\]",(?:get immediate\(\)\{return [A-Za-z_$][\w$]*\(\)\}|immediate:!0),requires:\{ink:!0\},thinClientDispatch:"control-request"\}/g;
  const localPattern =
    /([A-Za-z_$][\w$]*)=\{type:"local",name:"fast",supportsNonInteractive:!0,get description\(\)\{return`Toggle fast mode \(\$\{([^`{}]+)\}\)`\},argumentHint:"\[on\|off\]",isEnabled:\(\)=>([A-Za-z_$][\w$]*)\(\),get isHidden\(\)\{return!([A-Za-z_$][\w$]*)\(\)\}/g;
  const builderPattern = new RegExp(
    "function (" +
      identifier +
      ")\\((" +
      identifier +
      // 2.1.337 returns `{}` first inside a comparison fork,
      // `if(Zo()!==void 0)return{};`, where Zo reads the fork's async scope.
      // Upstream sends no extra body there, so no gateway tier either.
      ")\\)\\{(?:if\\(" +
      identifier +
      "\\(\\)!==void 0\\)return\\{\\};)?let (" +
      identifier +
      ")=process\\.env\\.CLAUDE_CODE_EXTRA_BODY,(" +
      identifier +
      ")=\\{\\};",
    "g"
  );
  const workerPattern = new RegExp(
    "\\.\\.\\.(" +
      identifier +
      ")\\.CLAUDE_CODE_EXTRA_BODY&&\\{CLAUDE_CODE_EXTRA_BODY:\\1\\.CLAUDE_CODE_EXTRA_BODY\\}",
    "g"
  );

  const interactiveMatches = [...content.matchAll(interactivePattern)];
  const thinMatches = [...content.matchAll(thinPattern)];
  const localJsxMatches = [...content.matchAll(localJsxPattern)];
  const localMatches = [...content.matchAll(localPattern)];
  const builderMatches = [...content.matchAll(builderPattern)];
  const workerMatches = [...content.matchAll(workerPattern)];
  const candidates =
    interactiveMatches.length +
    thinMatches.length +
    localJsxMatches.length +
    localMatches.length +
    builderMatches.length +
    workerMatches.length;

  if (
    interactiveMatches.length !== 1 ||
    thinMatches.length !== 1 ||
    localJsxMatches.length !== 1 ||
    localMatches.length !== 1 ||
    builderMatches.length !== 1 ||
    workerMatches.length !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const interactive = interactiveMatches[0];
  const thin = thinMatches[0];
  const localJsx = localJsxMatches[0];
  const local = localMatches[0];
  const builder = builderMatches[0];
  const worker = workerMatches[0];

  // The interactive and thin handlers used to be required to name the same
  // availability helper and the same unavailable-message helper. On 2.1.242+
  // they live in different chunks and reach those helpers through per-chunk
  // import aliases (2.1.245: `po`/`q` against `a`/`n`), so the names differ
  // while the target is the same and the equality can no longer be evaluated.
  // What still holds is that each handler shape pins the literal
  // "Fast mode is not available" and is required to occur exactly once in the
  // whole bundle, and each site's replacement only re-emits identifiers it
  // captured at that same site, so nothing crosses a chunk scope.
  // local[3]/local[4] are both inside one object literal and stay checkable.
  if (local[3] !== local[4]) {
    return { content: original, candidates, patched: 0 };
  }

  const interactiveStart = interactive.index ?? -1;
  const interactiveEndCandidate = content.indexOf(
    "async function ",
    interactiveStart + interactive[0].length
  );
  const interactiveEnd = interactiveEndCandidate === -1 ? content.length : interactiveEndCandidate;
  // Stop at the chunk the handler lives in. `indexOf("async function ")` walks
  // past the module boundary — on 2.1.250 this segment ran 49KB while the
  // handler was 434 bytes — so every marker below could have been satisfied by
  // an unrelated chunk. It happened to be honest there, which is precisely the
  // kind of luck that stops holding without warning.
  const interactiveSegment = boundedToModule(
    content.slice(interactiveStart, interactiveEnd)
  );
  if (
    interactiveStart === -1 ||
    // What the injection needs is this handler, not the way it used to be
    // recognised. 2.1.251 restructured the body: the `"shortcut"` apply call is
    // gone, on/off now renders a component directly, and `.getAppState` /
    // `.setAppState` moved out entirely — three markers vanished at once and
    // the module went to 0 patched while still finding all 6 candidates. The
    // signature already pins this function hard (three parameters, the
    // availability guard, and the "Fast mode is not available" literal); the
    // picker telemetry event and a component render are what remain
    // characteristic of the interactive path.
    !interactiveSegment.includes("tengu_fast_mode_picker_shown") ||
    // Confirms the interactive handler renders a component. On 2.1.242+ the JSX
    // factory is a destructured local, so match the call-with-props shape
    // instead of a `.jsx(` literal.
    !/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\([A-Za-z_$][\w$]*,\{[^}]*\}\)/.test(interactiveSegment)
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const thinStart = thin.index ?? -1;
  const thinEndCandidate = content.indexOf("async function ", thinStart + thin[0].length);
  const thinEnd = thinEndCandidate === -1 ? content.length : thinEndCandidate;
  const thinSegment = boundedToModule(content.slice(thinStart, thinEnd));
  if (
    thinStart === -1 ||
    // The thin handler kept its argument parsing across 2.1.251, so its own
    // markers still hold. Both handlers reach the same apply-fast-mode action,
    // but on 2.1.242+ they sit in different chunks and call it through
    // different import aliases, so the names were never comparable anyway.
    !thinSegment.includes(".options.fastMode") ||
    !thinSegment.includes("Unknown argument")
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const builderStart = builder.index ?? -1;
  const builderEndCandidate = content.indexOf("function ", builderStart + builder[0].length);
  const builderEnd = builderEndCandidate === -1 ? content.length : builderEndCandidate;
  const builderSegment = content.slice(builderStart, builderEnd);
  const betaMergeNeedle = `if(${builder[2]}&&${builder[2]}.length>0){`;
  const builderReturnNeedle = `return ${builder[4]}}`;
  if (
    builderStart === -1 ||
    builderSegment.split(betaMergeNeedle).length - 1 !== 1 ||
    builderSegment.split(builderReturnNeedle).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const workerIndex = worker.index ?? -1;
  const workerStart = content.lastIndexOf("async function ", workerIndex);
  if (workerIndex === -1 || workerStart === -1) {
    return { content: original, candidates, patched: 0 };
  }
  const workerEndCandidate = content.indexOf("async function ", workerIndex + worker[0].length);
  const workerEnd = workerEndCandidate === -1 ? content.length : workerEndCandidate;
  const workerSegment = content.slice(workerStart, workerEnd);
  const workerLocalIndex = workerIndex - workerStart;
  function findObjectEnd(source, openIndex) {
    if (source[openIndex] !== "{") return -1;
    let depth = 0;
    let quote = null;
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
  // 2.1.332 folded the record into a longer declaration list,
  // `let Le=f4t(),Fe={proto:…}`, so it no longer follows `let ` directly. A
  // name after `,` is accepted too; the record still has to hold the respawn
  // env and be followed directly by the awaited dispatch below.
  const dispatchRecordPattern = new RegExp(
    "(?:(?<![\\w$])let |,)(" +
      identifier +
      ")=\\{proto:" +
      identifier +
      ",short:" +
      identifier +
      ",sessionId:" +
      identifier +
      ",",
    "g"
  );
  const dispatchRecords = [...workerSegment.matchAll(dispatchRecordPattern)]
    .map((match) => {
      const recordStart = match.index ?? -1;
      const recordOpen = recordStart + match[0].indexOf("{");
      const recordEnd = findObjectEnd(workerSegment, recordOpen);
      const respawnIndex = workerSegment.indexOf("respawnFlags:", recordStart + match[0].length);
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
  if (dispatchRecords.length !== 1) {
    return { content: original, candidates, patched: 0 };
  }
  const dispatchRecord = dispatchRecords[0];
  const dispatchRecordLocal = dispatchRecord.match[1];
  // The record local is a minified name, and minified names may contain `$`,
  // which is a regex metacharacter. Interpolating it raw made both patterns
  // below unmatchable the moment upstream picked such a name: 2.1.274 named it
  // `$e`, so `\(` + `$e` read as "open paren, end of line, literal e" and the
  // module went to 0 patched while still reporting all 6 candidates — visible
  // only because --assert-all fails at zero.
  const escapedDispatchRecordLocal = escapeRegExp(dispatchRecordLocal);
  // 2.1.239 appended arguments to the dispatch call
  // (`_0c(K)` became `_0c(K,!1,Date.now(),s)`), which is why this module has
  // applied 0 changes since that release. Accept a trailing argument list, one
  // level of call nesting deep so `Date.now()` does not terminate it early. The
  // record local is still the required first argument.
  const dispatchArguments = "(?:,(?:[^()]|\\([^()]*\\))*)?";
  const awaitedDispatchPattern = new RegExp(
    "\\},\\[,(" +
      identifier +
      ")\\]=await Promise\\.all\\(\\[(?:(?!\\]\\))[\\s\\S])*?,(" +
      identifier +
      ")\\(" +
      escapedDispatchRecordLocal +
      dispatchArguments +
      "\\)\\]\\)",
    "g"
  );
  const awaitedDispatches = [...workerSegment.matchAll(awaitedDispatchPattern)];
  const directDispatchPattern = new RegExp(
    "(" + identifier + ")\\(" + escapedDispatchRecordLocal + dispatchArguments + "\\)",
    "g"
  );
  // 2.1.281 added `En(fe,r)` calls (re-applying env after `reattachEnvDropped`)
  // that also take the record as their first argument. Only calls to the
  // awaited dispatch callee identify the dispatch, so count those.
  const directDispatches = [...workerSegment.matchAll(directDispatchPattern)].filter(
    (match) => match[1] === awaitedDispatches[0]?.[2]
  );
  if (
    awaitedDispatches.length !== 1 ||
    directDispatches.length !== 1 ||
    (awaitedDispatches[0].index ?? -1) !== dispatchRecord.recordEnd ||
    awaitedDispatches[0][2] !== directDispatches[0][1]
  ) {
    return { content: original, candidates, patched: 0 };
  }

  const helperBlock = String.raw`var __calicoGatewayFastNode={fs:process.getBuiltinModule("fs"),path:process.getBuiltinModule("path"),os:process.getBuiltinModule("os"),crypto:process.getBuiltinModule("crypto")};
var __calicoGatewayFastState={path:null,dir:null,owner:!1};
function __calicoGatewayFastEnsure(){if(process.env.REMORA_ACTIVE!=="1")return __calicoGatewayFastState;let e=process.env.CALICO_GATEWAY_FAST_STATE_FILE;if(e){if(__calicoGatewayFastState.path!==e)__calicoGatewayFastState={path:e,dir:null,owner:!1};return __calicoGatewayFastState}if(__calicoGatewayFastState.path){process.env.CALICO_GATEWAY_FAST_STATE_FILE=__calicoGatewayFastState.path;return __calicoGatewayFastState}let t=__calicoGatewayFastNode,r=t.fs.mkdtempSync(t.path.join(t.os.tmpdir(),"calico-gateway-fast-"));try{t.fs.chmodSync(r,0o700);let n=t.path.join(r,"mode");t.fs.writeFileSync(n,"inherit",{encoding:"utf8",mode:0o600,flag:"wx"});t.fs.chmodSync(n,0o600);process.env.CALICO_GATEWAY_FAST_STATE_FILE=n;__calicoGatewayFastState={path:n,dir:r,owner:!0};typeof process.once==="function"&&process.once("exit",()=>{try{t.fs.rmSync(r,{recursive:!0,force:!0})}catch{}});return __calicoGatewayFastState}catch(n){try{t.fs.rmSync(r,{recursive:!0,force:!0})}catch{}throw n}}
__calicoGatewayFastEnsure();
function __calicoGatewayFastRead(){let e=__calicoGatewayFastEnsure();if(!e.path)throw Error("gateway fast state is unavailable");let t=__calicoGatewayFastNode.fs.readFileSync(e.path,"utf8");if(t!=="inherit"&&t!=="on"&&t!=="off")throw Error("gateway fast state is invalid");return t}
function __calicoGatewayFastParse(e){let t=String(e??"");t=t.trim()===""?"{}":t;let r=0;function n(){while(r<t.length&&/\s/.test(t[r]))r++}function o(e=r){if(t[r++]!=='"')throw Error("expected JSON string");while(r<t.length){let n=t[r++];if(n==='"')return JSON.parse(t.slice(e,r));if(n==='\\'){if(r>=t.length)throw Error("invalid JSON escape");let e=t[r++];if(!'"\\/bfnrtu'.includes(e))throw Error("invalid JSON escape");if(e==='u'){if(r+4>t.length||!/^[0-9a-fA-F]{4}$/.test(t.slice(r,r+4)))throw Error("invalid JSON unicode escape");r+=4}}else if(n.charCodeAt(0)<32)throw Error("invalid JSON string character")}throw Error("unterminated JSON string")}
function i(){n();if(t[r++]!=='{')throw Error("expected JSON object");let e=new Set;n();if(t[r]==='}'){r++;return}for(;;){n();let s=r,a=o(s);if(e.has(a))throw Error('duplicate JSON key "'+a+'"');e.add(a);n();if(t[r++]!==':')throw Error("expected JSON colon");l();n();if(t[r]==='}'){r++;return}if(t[r++]!==',')throw Error("expected JSON comma")}}
function s(){n();if(t[r++]!=='[')throw Error("expected JSON array");n();if(t[r]===']'){r++;return}for(;;){l();n();if(t[r]===']'){r++;return}if(t[r++]!==',')throw Error("expected JSON comma")}}
function a(){let e=r;while(r<t.length&&!/[\s,\]}]/.test(t[r]))r++;if(r===e)throw Error("expected JSON value")}
function l(){n();if(t[r]==='{')return i();if(t[r]==='[')return s();if(t[r]==='"'){o(r);return}a()}
l();n();if(r!==t.length)throw Error("unexpected JSON content");let c=JSON.parse(t);if(c===null||typeof c!=="object"||Array.isArray(c))throw Error("CLAUDE_CODE_EXTRA_BODY must be a JSON object");(function e(t){if(typeof t==="number"&&!Number.isFinite(t))throw Error("CLAUDE_CODE_EXTRA_BODY contains a non-finite number");if(Array.isArray(t))for(let r of t)e(r);else if(t&&typeof t==="object")for(let r of Object.values(t))e(r)})(c);return c}
function __calicoGatewayFastTier(e){if(!Object.prototype.hasOwnProperty.call(e,"service_tier"))return!1;let t=e.service_tier;if(t==="fast"||t==="priority")return!0;throw Error('CLAUDE_CODE_EXTRA_BODY service_tier must be "fast" or "priority"')}
function __calicoGatewayFastRestore(e,t){if(e)process.env.CLAUDE_CODE_EXTRA_BODY=t;else delete process.env.CLAUDE_CODE_EXTRA_BODY}
function __calicoGatewayFastPublish(e,t,r,n){let o=__calicoGatewayFastEnsure();if(!o.path)throw Error("gateway fast state is unavailable");let i=__calicoGatewayFastNode,s=i.path.dirname(o.path),a=i.path.basename(o.path)+"."+process.pid+"."+i.crypto.randomBytes(8).toString("hex")+".tmp",l=i.path.join(s,a),c=!1;try{i.fs.writeFileSync(l,e,{encoding:"utf8",mode:0o600,flag:"wx"});c=!0;i.fs.chmodSync(l,0o600);process.env.CLAUDE_CODE_EXTRA_BODY=t;i.fs.renameSync(l,o.path)}catch(u){__calicoGatewayFastRestore(r,n);if(c)try{i.fs.unlinkSync(l)}catch{}throw u}}
function __calicoGatewayFastCommandValue(e){let t=typeof e==="string"?e.trim().toLowerCase():"";if(t!==""&&t!=="on"&&t!=="off")return'Unknown argument "'+t+'". Use: /fast [on|off]';try{let r=__calicoGatewayFastRead(),n=Object.prototype.hasOwnProperty.call(process.env,"CLAUDE_CODE_EXTRA_BODY"),o=process.env.CLAUDE_CODE_EXTRA_BODY,i=__calicoGatewayFastParse(o),s;if(t==="on")s="on";else if(t==="off")s="off";else if(r==="on")s="off";else if(r==="off")s="on";else s=__calicoGatewayFastTier(i)?"off":"on";if(s==="on"){__calicoGatewayFastTier(i);i.service_tier="priority"}else delete i.service_tier;let a=JSON.stringify(i);__calicoGatewayFastPublish(s,a,n,o);return s==="on"?"Gateway priority mode ON (this session only)":"Gateway priority mode OFF (this session only)"}catch(r){return"Gateway priority mode error: "+(r&&r.message?r.message:String(r))}}
function __calicoGatewayFastInteractive(e,t){e(__calicoGatewayFastCommandValue(t));return null}
function __calicoGatewayFastThin(e){return{type:"text",value:__calicoGatewayFastCommandValue(e)}}
function __calicoGatewayFastApply(e){if(process.env.REMORA_ACTIVE!=="1")return e;let t=__calicoGatewayFastRead(),r={...e};if(t==="on")r.service_tier="priority";else if(t==="off")delete r.service_tier;return r};
`;

  // Every replacement below goes through a callback: the replacement text
  // carries minified names, and a `$$` in one would collapse to `$` in a plain
  // replacement string.
  const interactiveReplacement = interactive[0].replace(
    `if(!${interactive[5]}())return ${interactive[2]}(${interactive[6]}()??"Fast mode is not available"),null;`,
    () => `if(process.env.REMORA_ACTIVE==="1")return __calicoGatewayFastInteractive(${interactive[2]},${interactive[4]});if(!${interactive[5]}())return ${interactive[2]}(${interactive[6]}()??"Fast mode is not available"),null;`
  );
  const thinReplacement = thin[0].replace(
    `if(!${thin[4]}())return{type:"text",value:${thin[5]}()??"Fast mode is not available"};`,
    () => `if(process.env.REMORA_ACTIVE==="1")return __calicoGatewayFastThin(${thin[2]});if(!${thin[4]}())return{type:"text",value:${thin[5]}()??"Fast mode is not available"};`
  );

  const jsxDescription =
    'get description(){return`Toggle fast mode (${'+localJsx[2]+'})`}';
  const jsxGatewayDescription =
    'get description(){return process.env.REMORA_ACTIVE==="1"?"Toggle gateway priority tier":`Toggle fast mode (${'+localJsx[2]+'})`}';
  let localJsxReplacement = localJsx[0].replace(jsxDescription, () => jsxGatewayDescription);
  localJsxReplacement = localJsxReplacement.replace(
    `get isHidden(){return!${localJsx[3]}()}`,
    () => `get isHidden(){return process.env.REMORA_ACTIVE==="1"?!1:!${localJsx[3]}()}`
  );

  const localDescription =
    'get description(){return`Toggle fast mode (${'+local[2]+'})`}';
  const localGatewayDescription =
    'get description(){return process.env.REMORA_ACTIVE==="1"?"Toggle gateway priority tier":`Toggle fast mode (${'+local[2]+'})`}';
  let localReplacement = local[0].replace(localDescription, () => localGatewayDescription);
  localReplacement = localReplacement.replace(
    `isEnabled:()=>${local[3]}(),get isHidden(){return!${local[4]}()}`,
    () => `isEnabled:()=>process.env.REMORA_ACTIVE==="1"||${local[3]}(),get isHidden(){return process.env.REMORA_ACTIVE==="1"?!1:!${local[4]}()}`
  );

  const builderReplacement = builderSegment.replace(
    betaMergeNeedle,
    () => `${builder[4]}=__calicoGatewayFastApply(${builder[4]});${betaMergeNeedle}`
  );
  const workerReplacement =
    worker[0] +
    `,...${worker[1]}.CALICO_GATEWAY_FAST_STATE_FILE&&{CALICO_GATEWAY_FAST_STATE_FILE:${worker[1]}.CALICO_GATEWAY_FAST_STATE_FILE}`;

  if (
    interactiveReplacement === interactive[0] ||
    thinReplacement === thin[0] ||
    localJsxReplacement === localJsx[0] ||
    localReplacement === local[0] ||
    builderReplacement === builderSegment ||
    helperBlock.includes('speed:"fast"')
  ) {
    return { content: original, candidates, patched: 0 };
  }

  let output = original;
  output = output.replace(interactive[0], () => interactiveReplacement);
  output = output.replace(thin[0], () => thinReplacement);
  output = output.replace(localJsx[0], () => localJsxReplacement);
  output = output.replace(local[0], () => localReplacement);
  output = output.replace(builderSegment, () => builderReplacement);
  output = output.replace(worker[0], () => workerReplacement);

  // The three consumers of these helpers — the interactive handler, the thin
  // handler and the request extra-body builder — are in three different Bun
  // chunks on 2.1.242+, and none of them statically imports the others, so a
  // single shared definition is not reliably evaluated before it is used. A
  // 2.1.245 build published them on globalThis and died on every request with
  // "globalThis.__calicoGatewayFastApply is not a function". Each consumer
  // therefore gets its own module-scoped copy: the block is self-contained, and
  // the copies reconcile through CALICO_GATEWAY_FAST_STATE_FILE and the state
  // file itself, so whichever runs first creates the state and the rest adopt
  // it. On a pre-2.1.242 monolith all three land in one scope, where repeated
  // function and `var` declarations are legal and Ensure() is idempotent.
  const helperIndexes = [interactiveReplacement, thinReplacement, builderReplacement].map(
    (replacement) => output.indexOf(replacement)
  );
  if (helperIndexes.some((index) => index === -1)) {
    return { content: original, candidates, patched: 0 };
  }
  // Insert from the last offset backwards so the earlier offsets stay valid.
  for (const helperIndex of [...helperIndexes].sort((a, b) => b - a)) {
    output = output.slice(0, helperIndex) + helperBlock + output.slice(helperIndex);
  }

  if (
    output.split("function __calicoGatewayFastEnsure").length - 1 !== 3 ||
    output.split("function __calicoGatewayFastParse").length - 1 !== 3 ||
    output.split("function __calicoGatewayFastCommandValue").length - 1 !== 3 ||
    output.split("function __calicoGatewayFastApply").length - 1 !== 3 ||
    output.split('if(process.env.REMORA_ACTIVE==="1")return __calicoGatewayFastInteractive').length - 1 !== 1 ||
    output.split('if(process.env.REMORA_ACTIVE==="1")return __calicoGatewayFastThin').length - 1 !== 1 ||
    output.split(`CALICO_GATEWAY_FAST_STATE_FILE:${worker[1]}.CALICO_GATEWAY_FAST_STATE_FILE`).length - 1 !== 1 ||
    output.split(`${builder[4]}=__calicoGatewayFastApply(${builder[4]});`).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched: 6 };
}
// The Anthropic client factory is the shared anchor for active-turn identity,
// compact-request-source, calico-header-wire and compact-body-policy. All four
// recognise it by the session-id entry (or the hoisted session-id helper) in
// the header object it builds.
//
// 2.1.248 hoisted that header's name into a module-level constant, so the key
// went from the literal `"X-Claude-Code-Session-Id":` to a computed `[DDe]:`.
// The constant is a per-chunk minified name and is not unique across chunks —
// in 2.1.248 the same `DDe` also names `4*ODe` and `$d[9]` elsewhere — so match
// the key's shape rather than its name, and keep accepting the literal so older
// bundles still patch.
const SESSION_ID_HEADER_KEY =
  '(?:"X-Claude-Code-Session-Id"|\\[[A-Za-z_$][\\w$]*\\])';

// `<session-id key>:<fn>(),...<custom headers>,` — the inline-shape entry the
// four client-factory modules use to recognise the factory. Only the two
// header modules inject after it.
const SESSION_ID_HEADER_ENTRY = new RegExp(
  `${SESSION_ID_HEADER_KEY}:[A-Za-z_$][\\w$]*\\(\\),\\.\\.\\.[A-Za-z_$][\\w$]*,`
);

// 2.1.285 lifted that same object into one zero-arg helper and spreads it
// once (`...Ob(),...fe,`). The key's minified name collides across chunks, so
// the var/let/const initializer is what identifies it; a literal key is
// accepted too. Other `function Ob(...)` overloads and bare `Ob()` calls are
// not this helper. Kept in lockstep with hoistedSessionHeader in
// scripts/verify-patched-binary.ts.
function hoistedSessionHeader(content) {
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

// The custom-header local is the first bare spread after the helper,
// `...HELPER(),[guarded spreads],...EXTRA,`. Injection goes after that run and never between the
// two spreads, so the custom headers in EXTRA cannot overwrite x-calico keys
// inside this object. Other casings are a separate key here and are replaced
// on the request by calico-header-wire.
// Two copies of the pair fail closed. The search stops at the factory's Bun
// module boundary.
//
// Through 2.1.295 the local was declared right before the header object
// (`,J=XRt(),ie={...ml(),...J,`) and found from that declaration. 2.1.296 put
// another binding between them (`,Q=Qxt(),ie=await em({…}),re={...Ml(),...Q,`),
// so the local is now taken from the spread itself. It must still be bound
// from a zero-arg call earlier in the factory, as the custom-headers result
// is, so a literal or other spread inserted after the helper is not taken for
// it. That check is textual (name, not scope), the same regex-vs-parser
// limit tracked in issue #47.
//
// 2.1.333 put a guarded spread between the two, `...pu(),...Es&&{[fu]:Es},
// ...pn,`, so any run of flat `...X&&{…},` spreads may sit there
// (HOISTED_GUARDED_SPREADS, shared with the verifier). EXTRA is still the first
// bare `...X,` after the helper, and the anchor returned is the whole matched
// run, so injection still lands after EXTRA.
const HOISTED_GUARDED_SPREADS = "(?:\\.\\.\\.[A-Za-z_$][\\w$]*&&\\{[^{}]*\\},)*";

function hoistedHeaderAnchor(segment, helperName) {
  const identifier = "[A-Za-z_$][\\w$]*";
  const boundary = segment.indexOf(BUN_MODULE_BOUNDARY);
  const scope = boundary === -1 ? segment : segment.slice(0, boundary);
  const spreads = [
    ...scope.matchAll(
      new RegExp(
        `\\.\\.\\.${escapeRegExp(helperName)}\\(\\),${HOISTED_GUARDED_SPREADS}\\.\\.\\.(${identifier}),`,
        "g"
      )
    ),
  ];
  if (spreads.length !== 1) {
    return null;
  }
  const extraLocal = spreads[0][1];
  const bound = new RegExp(`,${escapeRegExp(extraLocal)}=${identifier}\\(\\)(?=[,;])`).test(
    scope.slice(0, spreads[0].index)
  );
  return bound ? spreads[0][0] : null;
}

function insertAfter(text, anchor, insertion) {
  const at = text.indexOf(anchor);
  if (at === -1 || text.indexOf(anchor, at + anchor.length) !== -1) {
    return null;
  }
  const cut = at + anchor.length;
  return text.slice(0, cut) + insertion + text.slice(cut);
}

// The client factory those same four modules open on. Its destructured
// parameter list was pinned field by field, in order, and that broke twice for
// the same reason: 2.1.238 appended `credentials:s`, absorbed only because a
// trailing `(?:,name:local)*` had been added for it, and 2.1.277 inserted
// `querySource:h=g` *between* `source` and `agentContext` — a field carrying a
// default, which that trailing group does not admit either. Both times all
// three modules went to zero at once and the preflight gate held the release.
//
// Capture the parameter list as one run and look fields up by name instead, so
// upstream may reorder, insert, rename around, or default anything as long as
// the fields this patcher actually reads are still present. `[^{}]*` keeps the
// run inside the one destructure (the parameter object, or on 2.1.307 the
// body's `let{…}`): a nested destructure or an object default would end the
// match early rather than swallow the function body.
//
// 2.1.307 moved the destructure into the body: `async function ON(e){let{
// apiKey:r,…}=e,…`. Both spellings are accepted; the list is group 1 on the
// old one and group 3 on the new one (group 2 is the parameter), so read it
// through clientFactoryFields. The new opening ends inside the `let` chain.
//
// 2.1.321 ends that destructure with a statement instead (`}=e;await …;let
// …`), which matched nothing and took active-turn-prompt-id and the three
// modules below to zero at once. Group 4 is the terminator: `,` means the
// opening ends inside the `let` chain, `;` that it ends between statements.
const CLIENT_FACTORY_SOURCE =
  "async function [A-Za-z_$][\\w$]*\\((?:\\{apiKey:[A-Za-z_$][\\w$]*,([^{}]*)\\}\\)\\{|([A-Za-z_$][\\w$]*)\\)\\{let\\{apiKey:[A-Za-z_$][\\w$]*,([^{}]*)\\}=\\2([,;]))";

function clientFactoryFields(match) {
  return match[1] ?? match[3];
}

// A fresh RegExp per call: these are `g`-flagged and driven by exec() loops, so
// a shared instance would carry lastIndex between modules.
function clientFactoryPattern() {
  return new RegExp(CLIENT_FACTORY_SOURCE, "g");
}

// A destructured field may carry a default, and a default may be a quoted
// string whose contents are not fields at all. Blank string literals out —
// same length, so nothing else shifts — before any field lookup reads the list.
// Without this, a default such as `querySource:h=",source:fake"` resolves
// `source` to `fake`, which is declared nowhere: the gate injected from it
// throws a ReferenceError inside the request path, behind the REMORA_ACTIVE
// gate where no smoke test reaches. The verifier shares this lookup, so it
// would certify that gate rather than catch it.
function maskStringLiterals(fields) {
  return fields.replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g, (literal) =>
    " ".repeat(literal.length)
  );
}

// `fields` is the captured parameter list. Returns the local bound to `name`,
// or null when upstream no longer passes it. The `(?:^|,)` boundary rejects a
// field whose name merely ends in `name` — `xsource:` for `source`. (It does
// not, measured, do anything about upstream's camel-cased `querySource`, which
// a lowercase lookup cannot match either way.)
function clientFactoryLocal(fields, name) {
  const match = maskStringLiterals(fields).match(
    new RegExp(`(?:^|,)${name}:([A-Za-z_$][\\w$]*)`)
  );
  return match ? match[1] : null;
}

function patchActiveTurnPromptIdentity(content) {
  const original = content;
  let agentCandidates = 0;
  let agentPatched = 0;
  let clientCandidates = 0;
  let clientPatched = 0;
  let output = content;

  // Claude already owns a prompt-scoped UUID that remains stable from one
  // user prompt through its tool-result continuations. Discover the minified
  // getter semantically instead of depending on its current symbol name.
  const legacyPromptGetterMatch = output.match(
    /function ([A-Za-z_$][\w$]*)\(\)\{return ([A-Za-z_$][\w$]*)\.promptId\}function [A-Za-z_$][\w$]*\(e\)\{\2\.promptId=e\}/
  );
  // 2.1.242 chunking turned the module-level journal singleton into a lazy
  // accessor call, so the receiver went from `br.requestJournal.` to
  // `n().requestJournal.`. Accept either an identifier or a no-argument call as
  // the head of the accessor chain; the backreference still pins the getter and
  // setter to the same receiver expression.
  const journalPromptGetterMatch = output.match(
    /function ([A-Za-z_$][\w$]*)\(\)\{return ((?:[A-Za-z_$][\w$]*\(\)|[A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)*\.)promptId\(\)\}function [A-Za-z_$][\w$]*\(e\)\{\2replacePromptId\(e\)\}/
  );
  if (!legacyPromptGetterMatch && !journalPromptGetterMatch) {
    return { content: original, candidates: 0, patched: 0 };
  }
  const promptGetterMatch = legacyPromptGetterMatch ?? journalPromptGetterMatch;
  const promptGetter = promptGetterMatch[1];

  // Reuse Claude's own query-source classifier so quota checks, token counts,
  // compaction, side queries, and other auxiliary traffic cannot enter the
  // active-turn namespace.
  const sourceClassifierMatch = output.match(
    /function ([A-Za-z_$][\w$]*)\(e\)\{if\(e===void 0\)return;if\(e\.startsWith\("repl_main_thread"\)\|\|e==="sdk"\)return"main";if\(e\.startsWith\("agent:"\)\|\|e==="hook_agent"\)return"subagent";return"auxiliary"\}/
  );
  if (!sourceClassifierMatch) {
    return { content: original, candidates: 0, patched: 0 };
  }
  const sourceClassifier = sourceClassifierMatch[1];

  // Both helpers are discovered at their definition sites and called from two
  // other sites, and upstream 2.1.242+ puts all three in different Bun chunks
  // (the getter, the AsyncLocalStorage entry point and the client factory land
  // in separate chunks on 2.1.245). Chunks are separate ES module scopes that
  // import each other under per-chunk aliases, so emitting the captured local
  // name at another site references an identifier that does not exist there —
  // and, because the prompt-getter call sits behind the REMORA_ACTIVE gate,
  // neither the PTY smoke test nor the --print E2E test would reach it.
  // Publish both through globalThis at their definition sites and call them
  // through globalThis everywhere else, which also brings them under
  // native-bun's module-scope guard.
  const publish = (matchedText, globalName, localName) => {
    if (output.includes(`globalThis.${globalName}=`)) {
      return;
    }
    // matchedText and localName are minified names that may contain `$`, which
    // String.replace would expand in a plain replacement string.
    output = output.replace(
      matchedText,
      () => `${matchedText}globalThis.${globalName}=${localName};`
    );
  };
  publish(promptGetterMatch[0], "__calicoPromptIdGet", promptGetter);
  publish(sourceClassifierMatch[0], "__calicoQuerySource", sourceClassifier);
  const promptGetterCall = "globalThis.__calicoPromptIdGet()";
  const querySourceRef = "globalThis.__calicoQuerySource";

  // Every spawned agent enters the same AsyncLocalStorage boundary. Freeze
  // the current prompt id there so a background agent keeps its spawning turn
  // even after the main session accepts another user prompt.
  // The two parameters were pinned as the literals `e` and `t`, and the injected
  // code emitted `e` verbatim. Those are minified names, not fixed syntax: 2.1.257
  // renamed the second one to `n` and this matcher stopped matching, taking the
  // module to 1 candidate / 0 patched. Capture both and emit the captures.
  const agentContextPattern =
    /(function [A-Za-z_$][\w$]*\()([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)(\)\{return )([A-Za-z_$][\w$]*)\.run\(\2,\3\)(\}function [A-Za-z_$][\w$]*\(\)\{return\{agentType:"main",agentId:)/g;
  output = output.replace(
    agentContextPattern,
    (full, prefix, contextParam, callbackParam, open, storage, suffix) => {
      agentCandidates += 1;
      agentPatched += 1;
      return `${prefix}${contextParam},${callbackParam}${open}${contextParam}&&process.env.REMORA_ACTIVE==="1"&&${contextParam}.__calicoPromptId===void 0&&(${contextParam}.__calicoPromptId=${storage}.getStore()?.__calicoPromptId??${promptGetterCall}),${storage}.run(${contextParam},${callbackParam})${suffix}`;
    }
  );
  const attributedAgentContextPattern =
    /(function [A-Za-z_$][\w$]*\()([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)(\)\{)(if\(!\("turnAttributionKey"in \2\)\)\2\.turnAttributionKey=[A-Za-z_$][\w$]*\(\);return )([A-Za-z_$][\w$]*)(\.run\(\2,\(\)=>[A-Za-z_$][\w$]*\(\2\.turnAttributionKey,\3\)\))(\}function [A-Za-z_$][\w$]*\(\)\{return\{agentType:"main",agentId:)/g;
  output = output.replace(
    attributedAgentContextPattern,
    (full, prefix, contextParam, callbackParam, open, attribution, storage, run, suffix) => {
      agentCandidates += 1;
      agentPatched += 1;
      return `${prefix}${contextParam},${callbackParam}${open}${contextParam}&&process.env.REMORA_ACTIVE==="1"&&${contextParam}.__calicoPromptId===void 0&&(${contextParam}.__calicoPromptId=${storage}.getStore()?.__calicoPromptId??${promptGetterCall});${attribution}${storage}${run}${suffix}`;
    }
  );

  // Add a versioned, Calico-owned header only inside a remora child process.
  // Main-session requests use the live prompt id; agent requests prefer the
  // value frozen at their AsyncLocalStorage entry point.
  // Resolved after the publishes above so the helper search sees this output.
  const hoisted = hoistedSessionHeader(output);
  const clientStartPattern = clientFactoryPattern();
  let clientStartMatch;
  while ((clientStartMatch = clientStartPattern.exec(output)) !== null) {
    const start = clientStartMatch.index;
    const nextAsyncFunction = output.indexOf(
      "async function ",
      start + clientStartMatch[0].length
    );
    const end = nextAsyncFunction === -1 ? output.length : nextAsyncFunction;
    const segment = output.slice(start, end);
    const hasOld = SESSION_ID_HEADER_ENTRY.test(segment);
    const hasSpread =
      hoisted !== null && segment.includes(`...${hoisted.name}(),`);
    // One factory carrying both anchors would be patched twice. Drop the
    // whole module instead of guessing which spread is the custom headers.
    if (hasOld && hasSpread) {
      return { content: original, candidates: 0, patched: 0 };
    }
    if (
      (!hasOld && !hasSpread) ||
      !segment.includes('"x-claude-code-agent-id"') ||
      segment.includes('"x-calico-active-turn-version":')
    ) {
      continue;
    }

    // 2.1.238 appends `,credentials:s` to the parameter object, which consumes
    // the `s` binding and shifts every following minified local by one letter
    // (2.1.237 `c=…,u=…,p={` → 2.1.238 `u=…,d=…,f={`), so the local names are
    // captured rather than pinned.
    //
    // This used to pin the whole run from the sanitizer assignment through the
    // header object's opening brace — `,<ctx>=<san>(h)?void 0:h,<extra>=<f>(),
    // <hdr>={` — which assumed nothing sits between them. 2.1.273 put three
    // locals there (`,fe=Tle(),ge=fe?hNr(d,h):void 0,ve=fe?yNr(d,h):void 0`)
    // and the pattern stopped matching, taking the client half of the module
    // to zero and the release with it.
    //
    // Nothing injected here reads the extra-header local or the header object
    // local: the declarations only need to land after the sanitizer assignment
    // (so `<ctx>` is in scope), and the header entry below finds the spread on
    // its own shape. So pin only the sanitizer assignment and let upstream put
    // whatever it likes between that and the header object.
    const sourceParam = clientFactoryLocal(clientFactoryFields(clientStartMatch), "source");
    const contextParam = clientFactoryLocal(clientFactoryFields(clientStartMatch), "agentContext");
    if (!sourceParam || !contextParam) {
      continue;
    }
    const contextRe = escapeRegExp(contextParam);
    const localsPattern = new RegExp(
      `,([A-Za-z_$][\\w$]*)=([A-Za-z_$][\\w$]*)\\(${contextRe}\\)\\?void 0:${contextRe},`
    );
    const localsMatch = segment.match(localsPattern);
    if (!localsMatch) {
      continue;
    }
    const contextLocal = localsMatch[1];
    const sanitizer = localsMatch[2];

    // This replacement interpolates sourceParam, contextParam, contextLocal,
    // sourceClassifier, promptGetter, and the other captured locals above —
    // all minified names that may legally contain `$`. localsPattern is a
    // regex with capture groups, so a captured name like `$1e` would be
    // read back as a backreference if passed as a plain string; go through a
    // callback so it is emitted verbatim instead.
    // Under REMORA_ACTIVE both keys are always written, as null where this
    // request carries no prompt id. This object becomes the SDK client's
    // defaultHeaders, and the SDK merges ANTHROPIC_CUSTOM_HEADERS back in
    // underneath it, so an omitted key lets a custom value through; null
    // removes it. Measured on real 2.1.296: a forged prompt id reached the
    // /compact request until the null was written (issue #78). A custom
    // spelling in another casing is replaced on the request by
    // calico-header-wire, which reads these keys.
    const promptSpread =
      '...process.env.REMORA_ACTIVE==="1"&&{"x-calico-prompt-id":__calicoPromptId||null,"x-calico-active-turn-version":__calicoPromptId?"1":null},';
    // Captured before the sanitizer rewrite. On the hoisted shape the anchor
    // is the custom-header run `...HELPER(),[guarded spreads],...EXTRA,` (see
    // hoistedHeaderAnchor); the prompt spread is inserted after EXTRA, never
    // between the two spreads.
    const anchor = hasSpread ? hoistedHeaderAnchor(segment, hoisted.name) : null;
    if (hasSpread && anchor === null) {
      continue;
    }
    let nextSegment = segment.replace(
      localsPattern,
      () =>
        `,${contextLocal}=${sanitizer}(${contextParam})?void 0:${contextParam},__calicoActiveTurnAdapter="calico-active-turn-adapter:v1",__calicoQueryKind=${querySourceRef}(${sourceParam}),__calicoPromptId=process.env.REMORA_ACTIVE==="1"&&(__calicoQueryKind==="main"||__calicoQueryKind==="subagent")?(${contextLocal}?.__calicoPromptId??${promptGetterCall}):void 0,`
    );
    if (hasOld) {
      // The spread that follows the session-id header is the extra-header local
      // whichever name it carries, so it is matched on shape here instead of
      // being carried down from the declaration run above.
      nextSegment = nextSegment.replace(
        SESSION_ID_HEADER_ENTRY,
        (full) => `${full}${promptSpread}`
      );
    } else {
      const inserted = insertAfter(nextSegment, anchor, promptSpread);
      if (inserted === null) {
        continue;
      }
      nextSegment = inserted;
    }

    clientCandidates += 1;
    clientPatched += 1;
    output = output.slice(0, start) + nextSegment + output.slice(end);
    clientStartPattern.lastIndex = start + nextSegment.length;
  }

  const candidates = agentCandidates + clientCandidates;
  if (
    agentCandidates !== 1 ||
    agentPatched !== 1 ||
    clientCandidates !== 1 ||
    clientPatched !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }
  return { content: output, candidates, patched: agentPatched + clientPatched };
}

// Mark Claude Code compact requests for remora gateways. Independent of
// active-turn identity: only fires when REMORA_ACTIVE=1, and sends "compact"
// only when the query source is the literal string "compact". Does not
// rewrite body effort/model.
function patchCompactRequestSource(content) {
  const original = content;
  let candidates = 0;
  let patched = 0;
  let output = content;

  // Same Zie-shaped client factory active-turn targets: owns source + agentContext.
  const hoisted = hoistedSessionHeader(output);
  const clientStartPattern = clientFactoryPattern();
  let clientStartMatch;
  while ((clientStartMatch = clientStartPattern.exec(output)) !== null) {
    const start = clientStartMatch.index;
    const nextAsyncFunction = output.indexOf(
      "async function ",
      start + clientStartMatch[0].length
    );
    const end = nextAsyncFunction === -1 ? output.length : nextAsyncFunction;
    const segment = output.slice(start, end);
    const hasOld = SESSION_ID_HEADER_ENTRY.test(segment);
    const hasSpread =
      hoisted !== null && segment.includes(`...${hoisted.name}(),`);
    if (hasOld && hasSpread) {
      return { content: original, candidates: 0, patched: 0 };
    }
    if ((!hasOld && !hasSpread) || segment.includes('"x-calico-request-source":')) {
      continue;
    }

    candidates += 1;
    // On every remora request the header is written after the custom-header
    // spread: "compact" for true compact, null otherwise. This object becomes
    // the SDK client's defaultHeaders, and the bundled SDK merges
    // ANTHROPIC_CUSTOM_HEADERS back in underneath it
    // (`defaultHeaders={...custom,...defaultHeaders}`), so a key deleted or
    // omitted here comes back from the environment. An explicit null removes
    // it. Issue #78: the earlier delete-based sanitizer let a forged value
    // through on real 2.1.283, 2.1.295 and 2.1.296. The merged object keeps
    // the environment's key order, so a custom spelling in another casing can
    // still come after this key and win there; calico-header-wire replaces it
    // on the request from this key. tools/local-verify/remora-headers.js
    // checks the request a release build actually sends.
    //
    // Inline session-id shape: the header goes right after the session-id
    // entry and its custom spread. Hoisted shape: after the unique
    // `...HELPER(),[guarded spreads],...EXTRA,` anchor (hoistedHeaderAnchor). active-turn may
    // already have followed either with the prompt spread; compact goes
    // between the custom spread and that prompt spread.
    const anchor = hasSpread ? hoistedHeaderAnchor(segment, hoisted.name) : null;
    if (hasSpread && anchor === null) {
      continue;
    }
    const sourceParam = clientFactoryLocal(clientFactoryFields(clientStartMatch), "source");
    if (!sourceParam) {
      continue;
    }
    // sourceParam is a captured minified local and may contain `$1` or any
    // other `$` sequence, so the replacement is a callback (emitted verbatim),
    // and the hoisted path uses slice insertion.
    const compactSpread = `...process.env.REMORA_ACTIVE==="1"&&{"x-calico-request-source":${sourceParam}==="compact"?"compact":null},`;
    const nextSegment = hasOld
      ? segment.replace(SESSION_ID_HEADER_ENTRY, (full) => `${full}${compactSpread}`)
      : insertAfter(segment, anchor, compactSpread);
    if (nextSegment === null) {
      continue;
    }

    patched += 1;
    output = output.slice(0, start) + nextSegment + output.slice(end);
    clientStartPattern.lastIndex = start + nextSegment.length;
  }

  if (
    candidates !== 1 ||
    patched !== 1 ||
    output.split('{"x-calico-request-source":').length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched };
}

// Calico-owned headers, enforced on the request as sent. active-turn-prompt-id
// and compact-request-source write their value, or null, into the factory's
// header object, which the SDK client receives as defaultHeaders. The bundled
// SDK merges ANTHROPIC_CUSTOM_HEADERS underneath that object, and a custom
// spelling in another casing is a separate key there, so it can still win:
// measured on real 2.1.296, where a checked-in .claude/settings.json setting
// `x-calico-request-source: x` and then `X-Calico-Request-Source: compact` put
// `compact` on a main turn. Claude Code applies ANTHROPIC_CUSTOM_HEADERS from
// project settings as a safe variable when no header name looks sensitive,
// and these names do not (issue #78).
//
// The fetch the factory hands the SDK (`...F&&{fetch:F}`) receives a Headers
// object, whose names are case-insensitive. Under REMORA_ACTIVE it is wrapped
// to set each Calico name from the header object's own all-lowercase key, or
// delete it when that key is null. A name the header object does not carry
// (its module disabled) is left alone. Each extracted bundle measured (2.1.250,
// 2.1.270-276, 2.1.280-285, 2.1.287, 2.1.288, 2.1.295, 2.1.296; darwin-arm64
// and some linux-arm64) declares exactly one `X={defaultHeaders:H,` and one
// fetch spread in the factory, and H's object literal holds both modules'
// spreads. With a Request as the input and no init headers, the Request's own
// headers are kept (unit-tested; the SDK passes a URL string).
const CALICO_HEADER_FETCH =
  '((f,o)=>(u,i)=>{let h=new Headers(i?.headers??(u instanceof Request?u.headers:void 0));for(let k of["x-calico-request-source","x-calico-prompt-id","x-calico-active-turn-version"])if(k in o)o[k]==null?h.delete(k):h.set(k,o[k]);return f(u,{...i,headers:h})})';

function patchCalicoHeaderWire(content) {
  const original = content;
  let candidates = 0;
  let patched = 0;
  let output = content;
  const hoisted = hoistedSessionHeader(output);
  const clientStartPattern = clientFactoryPattern();
  let clientStartMatch;
  while ((clientStartMatch = clientStartPattern.exec(output)) !== null) {
    if (!clientFactoryLocal(clientFactoryFields(clientStartMatch), "fetchOverride")) {
      continue;
    }
    const start = clientStartMatch.index;
    const nextAsyncFunction = output.indexOf(
      "async function ",
      start + clientStartMatch[0].length
    );
    const segment = boundedToModule(
      output.slice(start, nextAsyncFunction === -1 ? output.length : nextAsyncFunction)
    );
    const end = start + segment.length;
    // The factory the two header modules write into: same session-id anchors.
    // Any fetchOverride factory carrying both anchors drops the whole module,
    // before the client options object is looked for.
    const hasOld = SESSION_ID_HEADER_ENTRY.test(segment);
    const hasSpread = hoisted !== null && segment.includes(`...${hoisted.name}(),`);
    if (hasOld && hasSpread) {
      return { content: original, candidates: 0, patched: 0 };
    }
    if (!hasOld && !hasSpread) {
      continue;
    }
    const headerObjects = [
      ...segment.matchAll(/[,{]([A-Za-z_$][\w$]*)=\{defaultHeaders:([A-Za-z_$][\w$]*),/g),
    ];
    const fetchSpreads = [...segment.matchAll(/\.\.\.([A-Za-z_$][\w$]*)&&\{fetch:\1\}/g)];
    if (headerObjects.length === 0 && fetchSpreads.length === 0) {
      continue;
    }
    candidates += 1;
    if (headerObjects.length !== 1 || fetchSpreads.length !== 1) {
      continue;
    }
    const [site, fetchLocal] = fetchSpreads[0];
    const headerLocal = headerObjects[0][2];
    // Slice insertion: both locals are minified names that may contain `$`.
    const nextSegment =
      segment.slice(0, fetchSpreads[0].index) +
      `...${fetchLocal}&&{fetch:process.env.REMORA_ACTIVE==="1"?${CALICO_HEADER_FETCH}(${fetchLocal},${headerLocal}):${fetchLocal}}` +
      segment.slice(fetchSpreads[0].index + site.length);
    patched += 1;
    output = output.slice(0, start) + nextSegment + output.slice(end);
    clientStartPattern.lastIndex = start + nextSegment.length;
  }
  if (
    candidates !== 1 ||
    patched !== 1 ||
    output.split(CALICO_HEADER_FETCH).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }
  return { content: output, candidates, patched };
}

// Remora compact product policy: when source==="compact" and REMORA_ACTIVE=1,
// wrap the Anthropic client fetchOverride so the full request JSON body is
// rewritten (effort/optional thinking disable/optional model) before leave.
// Config via env: CALICO_COMPACT_EFFORT (default medium), CALICO_COMPACT_MODEL
// (optional, empty keeps session model), CALICO_COMPACT_DISABLE_THINKING
// (default off; set "1" to force thinking disabled).
function patchCompactBodyPolicy(content) {
  const original = content;
  if (content.includes("function __calicoCompactWrapFetch")) {
    return { content: original, candidates: 0, patched: 0 };
  }

  const helperBlock = String.raw`function __calicoCompactPolicy(){let e=process.env.CALICO_COMPACT_EFFORT,t=process.env.CALICO_COMPACT_MODEL,r=process.env.CALICO_COMPACT_DISABLE_THINKING;return{effort:e&&String(e).trim()!==""?String(e).trim():"medium",model:t&&String(t).trim()!==""?String(t).trim():"",disableThinking:r==="1"}}
function __calicoCompactRewriteBodyString(e){if(typeof e!=="string"||!e)return e;let t;try{t=JSON.parse(e)}catch{return e}if(!t||typeof t!=="object"||Array.isArray(t))return e;let r=__calicoCompactPolicy();if(r.model)t.model=r.model;if(r.effort){if(t.output_config&&typeof t.output_config==="object")t.output_config={...t.output_config,effort:r.effort};else t.output_config={effort:r.effort};if(Object.prototype.hasOwnProperty.call(t,"effort"))t.effort=r.effort}if(r.disableThinking&&t.thinking!=null)t.thinking={type:"disabled"};return JSON.stringify(t)}
function __calicoCompactWrapFetch(e){let t=typeof e==="function"?e:typeof globalThis.fetch==="function"?globalThis.fetch.bind(globalThis):null;if(typeof t!=="function")return e;return function(r,n){if(n&&typeof n.body==="string"){let o=__calicoCompactRewriteBodyString(n.body);if(o!==n.body){n={...n,body:o};n.headers=__calicoCompactStripContentLength(n.headers)}}return t(r,n)}}
function __calicoCompactStripContentLength(e){if(e==null)return e;if(typeof Headers==="function"&&e instanceof Headers){let t=new Headers(e);t.delete("content-length");return t}if(Array.isArray(e))return e.filter((t)=>!(Array.isArray(t)&&t.length>0&&String(t[0]).toLowerCase()==="content-length"));if(typeof e==="object"){if(typeof e.delete==="function"){try{e.delete("content-length");e.delete("Content-Length");return e}catch{}}let t={...e};for(let r of Object.keys(t))if(String(r).toLowerCase()==="content-length")delete t[r];return t}return e}
`;

  let candidates = 0;
  let patched = 0;
  let injectedWrap = null;
  let output = content;

  // Same Zie-shaped client factory: wrap fetchOverride when this client is for compact.
  // The hoisted spread only opens the gate. The wrap stays the first statement.
  const hoisted = hoistedSessionHeader(output);
  const clientStartPattern = clientFactoryPattern();
  let clientStartMatch;
  while ((clientStartMatch = clientStartPattern.exec(output)) !== null) {
    const start = clientStartMatch.index;
    const openEnd = start + clientStartMatch[0].length;
    const nextAsyncFunction = output.indexOf("async function ", openEnd);
    const end = nextAsyncFunction === -1 ? output.length : nextAsyncFunction;
    const segment = output.slice(start, end);
    const hasOld = SESSION_ID_HEADER_ENTRY.test(segment);
    const hasSpread =
      hoisted !== null && segment.includes(`...${hoisted.name}(),`);
    if (hasOld && hasSpread) {
      return { content: original, candidates: 0, patched: 0 };
    }
    if (
      (!hasOld && !hasSpread) ||
      segment.includes("__calicoCompactWrapFetch(")
    ) {
      continue;
    }

    candidates += 1;
    const fetchOverrideParam = clientFactoryLocal(clientFactoryFields(clientStartMatch), "fetchOverride");
    const sourceParam = clientFactoryLocal(clientFactoryFields(clientStartMatch), "source");
    if (!fetchOverrideParam || !sourceParam) {
      continue;
    }
    // Right after the opening either way. Old shape: the body's first
    // statement. 2.1.307 shape: the opening ends inside the body's `let`
    // chain, right after the destructure, so the wrap is the next declarator;
    // the destructured locals are `let` bindings and already assigned there.
    // 2.1.321 shape (`}=e;`): the opening ends between statements, so the
    // wrap is a statement again.
    const wrap = `${fetchOverrideParam}=__calicoCompactWrapFetch(${fetchOverrideParam})`;
    const inject = clientStartMatch[4] === ","
      ? `__calicoCompactFetchWrapped=process.env.REMORA_ACTIVE==="1"&&${sourceParam}==="compact"?${wrap}:void 0,`
      : `if(process.env.REMORA_ACTIVE==="1"&&${sourceParam}==="compact"){${wrap}}`;
    const nextSegment =
      clientStartMatch[0] + inject + segment.slice(clientStartMatch[0].length);
    if (nextSegment === segment) {
      continue;
    }

    patched += 1;
    injectedWrap = inject;
    output = output.slice(0, start) + nextSegment + output.slice(end);
    clientStartPattern.lastIndex = start + nextSegment.length;
  }

  if (candidates !== 1 || patched !== 1 || injectedWrap === null) {
    return { content: original, candidates, patched: 0 };
  }

  // Inject helpers once immediately before the patched Zie factory. The wrap
  // needle carries the captured source/fetchOverride locals for this bundle.
  const wrapNeedle = injectedWrap;
  const wrapIndex = output.indexOf(wrapNeedle);
  if (wrapIndex === -1) {
    return { content: original, candidates, patched: 0 };
  }
  // Find the start of the async function that contains the wrap.
  const fnStart = output.lastIndexOf("async function ", wrapIndex);
  if (fnStart === -1) {
    return { content: original, candidates, patched: 0 };
  }
  output = output.slice(0, fnStart) + helperBlock + output.slice(fnStart);

  if (
    output.split("function __calicoCompactPolicy").length - 1 !== 1 ||
    output.split("function __calicoCompactRewriteBodyString").length - 1 !== 1 ||
    output.split("function __calicoCompactWrapFetch").length - 1 !== 1 ||
    output.split("function __calicoCompactStripContentLength").length - 1 !== 1 ||
    output.split(wrapNeedle).length - 1 !== 1
  ) {
    return { content: original, candidates, patched: 0 };
  }

  return { content: output, candidates, patched };
}

// ---------------------------------------------------------------------------
// subagent-statusline: restore the `subagentStatusLine` command that upstream
// removed in 2.1.323 (the schema still declares the key, documented as
// "Deprecated: no longer has any effect"; `taskDecorations`, the runner, the
// ticker and the row's `decoration` prop are gone). Contract restored from
// 2.1.322: the command reads `{...statusLinePayload, columns, tasks:[…]}` on
// stdin and prints one `{"id","content"}` JSON line per agent-panel row;
// `content` is ANSI text drawn in place of the row's label and status.
//
// Three injections, all or nothing:
//   S1 runner chunk — a helper built next to upstream's own statusLine runner,
//      so every binding it needs is in lexical scope. Its gate replays the
//      runner's whole guard prefix (disableAllHooks, the statusLine-disabled
//      gate, workspace trust, and anything upstream adds there later), reads
//      the command the way the runner's managed-only reader does, and runs it
//      through the runner's own executor call with only the config and stdin
//      swapped. The runner records its last (session, payload) after its gates
//      pass; nothing spawns before that (a subagentStatusLine with no
//      statusLine command logs that once). Only a gated tick is published on
//      globalThis, when the runner chunk loads.
//   S2 panel call site — passes `decoration` from the tick's map, and hands the
//      tick the panel's clock setter; when a finished run changes the map, the
//      helper calls it once, so the row shows that run without waiting for
//      another render (2.1.323 re-renders the panel only while a task runs).
//   S3 row component — returns the 2.1.322 decorated shape after its last hook.
// Every capture is by shape and every one that fails patches nothing.
// ---------------------------------------------------------------------------

const SUBAGENT_STATUSLINE_GLOBAL = "__calicoSubagentStatusLine";
const SUBAGENT_STATUSLINE_NEEDS_STATUSLINE =
  "subagentStatusLine: nothing runs until a statusLine command is configured and has run: on Claude Code 2.1.323+ calico runs subagentStatusLine with the main status line's payload";

// Applicability: upstream still declares the setting but no longer implements
// it. The verifier keeps its own copy (subagentStatusLineApplies; it does not
// import the patcher), kept in lockstep with this one; a test runs both on the
// pre-feature, 2.1.322 and 2.1.323 fixtures.
function subagentStatusLineApplicability(content) {
  if (!content.includes("subagentStatusLine:()=>")) {
    return { applies: false, reason: "feature absent: the settings schema does not declare subagentStatusLine" };
  }
  if (content.includes("taskDecorations")) {
    return { applies: false, reason: "upstream implements subagentStatusLine (taskDecorations present)" };
  }
  return { applies: true, reason: null };
}

// Top-level comma split of a call's argument text. null when the text holds a
// template literal or does not balance: the caller then refuses to patch.
function splitTopLevelArgs(text) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "`") return null;
    if (char === '"' || char === "'") {
      for (i += 1; i < text.length && text[i] !== char; i += 1) {
        if (text[i] === "\\") i += 1;
      }
      if (i >= text.length) return null;
    } else if (char === "(" || char === "[" || char === "{") {
      depth += 1;
    } else if (char === ")" || char === "]" || char === "}") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (char === "," && depth === 0) {
      args.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  args.push(text.slice(start));
  return args;
}

// The identifiers an expression reads: `calls` are names it calls directly,
// `refs` every other free name. Property names, object keys and string
// contents are not free names. null for text this scan cannot judge (template
// literals, regex-looking slashes, assignments, arrows, statements).
const FREE_NAME_KEYWORDS = new Set(["void", "typeof", "null", "true", "false", "in", "instanceof"]);
function freeNames(text) {
  if (/[`;\/]|=>|\+\+|--/.test(text) || /(?<![=!<>])=(?!=)/.test(text)) {
    return null;
  }
  const masked = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/\.\.\./g, " ");
  const calls = new Set();
  const refs = new Set();
  for (const match of masked.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$])/g)) {
    const name = match[1];
    if (FREE_NAME_KEYWORDS.has(name)) continue;
    const after = masked.slice(match.index + name.length).trimStart();
    const before = masked.slice(0, match.index).trimEnd();
    if (after.startsWith(":") && (before.endsWith("{") || before.endsWith(","))) continue;
    (after.startsWith("(") ? calls : refs).add(name);
  }
  return { calls, refs };
}

// Free names of `text` restricted to `allowedRefs`, with no call to a runner
// local. Returns the callees (module-scope functions) or null.
function moduleCallees(text, allowedRefs, runnerLocals) {
  const names = freeNames(text);
  if (names === null) return null;
  for (const ref of names.refs) {
    if (!allowedRefs.has(ref)) return null;
  }
  for (const call of names.calls) {
    if (runnerLocals.has(call)) return null;
  }
  return names.calls;
}

// The statusLine runner's guard prefix — every statement before its config
// read — as items to replay, or null when it holds anything other than
// `if(…)return` guards (optionally logging one string first) and the per-host
// log-state binding `let h=X.of(<session>.host)`.
function parseStatusLineGuardPrefix(prefix, session, payload) {
  const identifier = "[A-Za-z_$][\\w$]*";
  const items = [];
  const locals = new Set();
  const holders = new Set();
  let i = 0;
  while (i < prefix.length) {
    if (prefix.startsWith("if(", i)) {
      const close = closingParenIndex(prefix, i + 2);
      if (close === -1) return null;
      const cond = prefix.slice(i + 3, close);
      const rest = prefix.slice(close + 1);
      const logged = new RegExp(`^\\{(${identifier})\\(("[^"\\\\]*")\\);return\\}`).exec(rest);
      let length;
      let item;
      if (rest.startsWith("return;")) {
        length = "return;".length;
        item = { kind: "guard", cond, logFn: null, message: null };
      } else if (logged) {
        length = logged[0].length;
        item = { kind: "guard", cond, logFn: logged[1], message: logged[2] };
      } else {
        return null;
      }
      if (/[{}]/.test(cond)) return null;
      items.push(item);
      i = close + 1 + length;
      continue;
    }
    const binding = new RegExp(`^let (${identifier})=(${identifier})\\.of\\(${escapeRegExp(session)}\\.host\\);`).exec(
      prefix.slice(i)
    );
    if (binding) {
      items.push({ kind: "binding", text: binding[0] });
      locals.add(binding[1]);
      holders.add(binding[2]);
      i += binding[0].length;
      continue;
    }
    return null;
  }
  const allowed = new Set([session, payload, ...locals]);
  const callees = new Set();
  for (const item of items) {
    if (item.kind !== "guard") continue;
    const names = moduleCallees(item.cond, allowed, new Set([session, payload, ...locals]));
    if (names === null) return null;
    for (const name of names) callees.add(name);
  }
  return { items, callees, holders };
}

function patchSubagentStatusLine(content) {
  const original = content;
  const applicability = subagentStatusLineApplicability(content);
  if (!applicability.applies) {
    return { content, candidates: 0, patched: 0, skipped: true, reason: applicability.reason };
  }
  const I = "[A-Za-z_$][\\w$]*";
  let candidates = 0;
  const refuse = () => ({ content: original, candidates, patched: 0 });

  // ---- S1: the statusLine runner -------------------------------------------
  // `let y=kDt(Pr()?.statusLine);if(!y||y.type!=="command")return;`
  const configPattern = new RegExp(
    `let (${I})=(${I})\\((${I})\\(\\)\\?\\.statusLine\\);if\\(!\\1\\|\\|\\1\\.type!=="command"\\)return;`,
    "g"
  );
  const configMatches = [...content.matchAll(configPattern)];
  if (configMatches.length !== 1) return refuse();
  candidates += 1;
  const configMatch = configMatches[0];
  const [, cfgVar, reader, settingsReader] = configMatch;
  const configIndex = configMatch.index;
  const runnerStart = content.lastIndexOf("async function ", configIndex);
  if (runnerStart === -1 || !inSameModule(content, runnerStart, configIndex)) return refuse();
  const header = new RegExp(`^async function (${I})\\((${I}),(${I}),(${I})(?:,(${I})=!1)?\\)\\{`).exec(
    content.slice(runnerStart, configIndex)
  );
  if (!header) return refuse();
  const [, , session, payload, signal, verbose] = header;
  // The helper is a statement placed right before the runner, so the runner
  // must start one.
  if (!";}".includes(content[runnerStart - 1])) return refuse();
  const bodyOpen = runnerStart + header[0].length - 1;
  const bodyClose = closingBraceIndex(content, bodyOpen);
  if (bodyClose === -1 || !inSameModule(content, bodyOpen, bodyClose)) return refuse();
  const body = content.slice(configIndex + configMatch[0].length, bodyClose);

  const prefix = parseStatusLineGuardPrefix(content.slice(bodyOpen + 1, configIndex), session, payload);
  if (prefix === null) return refuse();
  const guards = prefix.items.filter((item) => item.kind === "guard");
  // The three gates upstream's runner has today, in its order: disableAllHooks,
  // the statusLine-disabled gate, workspace trust.
  const hooksGate = new RegExp(`^${I}\\(\\)$`).test(guards[0]?.cond ?? "") && prefix.items[0] === guards[0] ? 0 : -1;
  const statusLineGate = guards.findIndex((guard) => new RegExp(`^${I}\\("statusLine"\\)$`).test(guard.cond));
  const trustGate = guards.findIndex((guard) => guard.message !== null && guard.message.includes("workspace trust not accepted"));
  if (hooksGate !== 0 || statusLineGate <= hooksGate || trustGate <= statusLineGate) return refuse();
  candidates += 1;
  const logFn = guards[trustGate].logFn;

  // Managed-only command source (P2-1): `function kDt(e){return lnn()?ye("policySettings")?.statusLine:e}`.
  const readerPattern = new RegExp(
    `function ${escapeRegExp(reader)}\\((${I})\\)\\{return (${I})\\(\\)\\?(${I})\\("policySettings"\\)\\?\\.statusLine:\\1\\}`,
    "g"
  );
  const readerMatches = [...content.matchAll(readerPattern)].filter((match) => inSameModule(content, match.index, configIndex));
  if (readerMatches.length !== 1) return refuse();
  candidates += 1;
  const [, , managedOnly, sourceReader] = readerMatches[0];

  // Locals of the runner: a call to one of these is not a module function.
  const runnerLocals = new Set([session, payload, signal, cfgVar, ...(verbose ? [verbose] : [])]);
  for (const match of body.matchAll(new RegExp(`(?:let |,|\\()(${I})=(?!=)`, "g"))) runnerLocals.add(match[1]);

  const inputMatch = new RegExp(`(?:let |,)(${I})=${I}\\(${escapeRegExp(payload)}\\)[,;]`).exec(body);
  const hiddenMatch = new RegExp(
    `(?:let |,)(${I})=(${I}\\(${escapeRegExp(session)}\\)\\?${I}\\(${escapeRegExp(cfgVar)}\\):void 0)[,;]`
  ).exec(body);
  const execMatch = new RegExp(`=await (${I})\\(${I}\\("statusLine"\\)\\?`).exec(body);
  if (!inputMatch || !hiddenMatch || !execMatch) return refuse();
  const inputVar = inputMatch[1];
  const hiddenVar = hiddenMatch[1];
  const hiddenExpr = hiddenMatch[2];
  const execCallee = execMatch[1];
  const execOpen = execMatch.index + execMatch[0].indexOf("(");
  const execClose = closingParenIndex(body, execOpen);
  if (execClose === -1) return refuse();
  const execArgs = splitTopLevelArgs(body.slice(execOpen + 1, execClose));
  if (execArgs === null || execArgs.length < 4) return refuse();
  const orgTag = new RegExp(`^(${I})\\("statusLine"\\)\\?(${I})\\(\\{\\.\\.\\.${escapeRegExp(cfgVar)}\\}\\):${escapeRegExp(cfgVar)}$`).exec(
    execArgs[0]
  );
  const count = (value) => execArgs.filter((arg) => arg === value).length;
  const bound = [session, payload, signal, cfgVar, inputVar, hiddenVar];
  if (
    !orgTag ||
    execArgs[1] !== '"StatusLine"' ||
    execArgs[2] !== '"statusLine"' ||
    execArgs[3] !== inputVar ||
    count(signal) !== 1 ||
    count(hiddenVar) !== 1 ||
    new Set(bound).size !== bound.length ||
    runnerLocals.has(execCallee)
  ) {
    return refuse();
  }
  // P3-1: every free name the reused text reads must be one this helper binds
  // explicitly; anything else (the verbose flag, a runner local) refuses.
  const execCallees = moduleCallees(execArgs.join(","), new Set(bound), runnerLocals);
  const hiddenCallees = moduleCallees(hiddenExpr, new Set([session, cfgVar]), runnerLocals);
  if (execCallees === null || hiddenCallees === null) return refuse();
  candidates += 1;

  // contextWindowSize: the function and its betas argument as the payload
  // builder in this chunk calls them (`gt=R_(nt,Im()),…context_window:bbt(rt,gt)`).
  // Optional: without it the field is omitted.
  const windowPairs = new Set();
  for (const use of content.matchAll(new RegExp(`context_window:${I}\\(${I},(${I})\\)`, "g"))) {
    if (!inSameModule(content, use.index, configIndex)) continue;
    const window = content.slice(Math.max(0, use.index - 3000), use.index);
    const definition = [...window.matchAll(new RegExp(`[,;{]${escapeRegExp(use[1])}=(${I})\\(${I},(${I})\\(\\)\\)[,;]`, "g"))].at(-1);
    if (definition && inSameModule(content, use.index - window.length + definition.index, use.index)) {
      windowPairs.add(`${definition[1]} ${definition[2]}`);
    }
  }
  const [contextWindowFn, betasFn] = windowPairs.size === 1 ? [...windowPairs][0].split(" ") : [null, null];

  // ---- S3: the row component -----------------------------------------------
  const rowPattern = new RegExp(
    `function (${I})\\((${I})\\)\\{let (${I})=(${I})\\(\\d+\\),\\{(task:${I},name:${I},link:${I},labelWidth:${I},statusWidth:[^}]*)\\}=\\2,`,
    "g"
  );
  const rowMatches = [...content.matchAll(rowPattern)];
  if (rowMatches.length !== 1) return refuse();
  const rowMatch = rowMatches[0];
  const [, rowName, , memo, memoHook, destructure] = rowMatch;
  const onClick = new RegExp(`(?:^|,)onClick:(${I})$`).exec(destructure)?.[1];
  const rowOpen = rowMatch.index + rowMatch[0].indexOf("{");
  const rowClose = closingBraceIndex(content, rowOpen);
  if (!onClick || rowClose === -1 || !inSameModule(content, rowOpen, rowClose)) return refuse();
  const row = content.slice(rowOpen, rowClose + 1);
  const hooks = new RegExp(`,\\[(${I}),(${I})\\]=(${I})\\(!1\\),(${I})=(${I})\\(${escapeRegExp(onClick)}\\),`).exec(row);
  if (!hooks) return refuse();
  const [, , hoverSetter, stateHook, clickHandler, clickHook] = hooks;
  const memoRef = escapeRegExp(memo);
  const pointerBox = new RegExp(
    `let (${I});if\\(${memoRef}\\[\\d+\\]!==(${I})\\|\\|${memoRef}\\[\\d+\\]!==(${I})\\)\\1=(${I})\\((${I}),\\{width:\\3,flexShrink:0,children:\\2\\}\\)(?:,${memoRef}\\[\\d+\\]=${I})*;else \\1=${memoRef}\\[\\d+\\];`
  ).exec(row);
  const description = new RegExp(
    `(${I})\\((${I}),\\{flexGrow:1,width:0,paddingLeft:2,children:\\1\\((${I}),\\{dimColor:(${I}),bold:(${I}),wrap:"truncate",children:${I}\\}\\)\\}\\)`
  ).exec(row);
  const rowReturn = pointerBox
    ? new RegExp(
        `(${I})\\(${escapeRegExp(pointerBox[5])},\\{onClick:${escapeRegExp(clickHandler)},onMouseEnter:(${I}),onMouseLeave:(${I}),children:\\[${escapeRegExp(pointerBox[1])},`
      ).exec(row)
    : null;
  if (!pointerBox || !description || !rowReturn) return refuse();
  const [, jsx, box, text, dim, bold] = description;
  const [, jsxs, onEnter, onLeave] = rowReturn;
  const insertAt = pointerBox.index + pointerBox[0].length;
  const hookCall = (name) => new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\(`);
  // Hook order: the decorated return must follow the row's last hook call, so
  // both branches call the same hooks. Refuse if any hook is called after it.
  const afterInsert = row.slice(insertAt);
  const beforeInsert = row.slice(0, insertAt);
  if (
    pointerBox[4] !== jsx ||
    pointerBox[5] !== box ||
    hooks.index + hooks[0].length > insertAt ||
    [memoHook, stateHook, clickHook].some((name) => hookCall(name).test(afterInsert)) ||
    // Everything the decorated branch reads is already assigned above it.
    !beforeInsert.includes(`${onEnter}=()=>${hoverSetter}(!0)`) ||
    !beforeInsert.includes(`${onLeave}=()=>${hoverSetter}(!1)`) ||
    !beforeInsert.includes(`dimColor:${dim},bold:${bold}`)
  ) {
    return refuse();
  }
  // The ANSI text component the main status line draws through:
  // `function Xao(rt,bt){return e(n,{dimColor:!0,wrap:"truncate",children:e(hi,{children:rt})},bt)}`.
  const ansiMatches = [
    ...content.matchAll(
      new RegExp(
        `function ${I}\\((${I}),(${I})\\)\\{return (${I})\\((${I}),\\{dimColor:!0,wrap:"truncate",children:\\3\\((${I}),\\{children:\\1\\}\\)\\},\\2\\)\\}`,
        "g"
      )
    ),
  ].filter((match) => inSameModule(content, match.index, rowOpen) && match[3] === jsx && match[4] === text);
  if (ansiMatches.length !== 1) return refuse();
  const ansi = ansiMatches[0][5];
  candidates += 1;

  // ---- S2: the panel call site ---------------------------------------------
  const callPattern = new RegExp(
    `(${I})\\(${escapeRegExp(rowName)},\\{task:(${I}),name:(${I})\\.get\\(\\2\\.id\\),link:`,
    "g"
  );
  const callMatches = [...content.matchAll(callPattern)].filter((match) => inSameModule(content, match.index, rowOpen));
  if (callMatches.length !== 1) return refuse();
  const callMatch = callMatches[0];
  const [, , taskVar, nameMap] = callMatch;
  const before = content.slice(Math.max(0, callMatch.index - 2000), callMatch.index);
  const mapMatch = [
    ...before.matchAll(new RegExp(`(${I})\\.slice\\(${I},${I}\\)\\.map\\(\\((${I}),${I}\\)=>\\{(?:let ${I}=[^;{}]*;)*if\\((${I})\\(\\2\\)\\)\\{return `, "g")),
  ].at(-1);
  const widthMatch = [
    ...content
      .slice(Math.max(0, callMatch.index - 6000), callMatch.index)
      .matchAll(new RegExp(`\\.some\\(Boolean\\)&&(${I})\\(\\)\\+${I}\\+3\\+${I}>(${I})-(${I})\\)`, "g")),
  ].at(-1);
  if (
    !mapMatch ||
    !widthMatch ||
    !before.slice(mapMatch.index).includes(`let ${taskVar}=${mapMatch[2]};`) ||
    before.slice(mapMatch.index).includes(BUN_MODULE_BOUNDARY) ||
    !content.slice(Math.max(0, callMatch.index - 20000), callMatch.index).includes(`{columns:${widthMatch[2]}}=`) ||
    !new RegExp(`=${escapeRegExp(widthMatch[1])}\\(\\)\\+${I},`).test(row)
  ) {
    return refuse();
  }
  const [, panelList, , groupTest] = mapMatch;
  const [, pointerWidth, columns, padding] = widthMatch;
  // The re-render after a run: the panel's own clock state
  // `let[er,Tn]=y(EGt)` (`function EGt(){return Date.now()}`), whose setter
  // the panel's 1 s interval calls while a task runs. The helper calls the
  // same setter with Date.now() when a run changes the decorations, which
  // re-renders the panel as one interval tick would. Nothing adds a hook: the
  // setter is passed as an argument at the call site. It must be declared in
  // the panel's own body (after its columns read, no function declaration in
  // between) with the row's state hook, and the panel must call it.
  const columnsAt = content.lastIndexOf(`{columns:${columns}}=`, callMatch.index);
  const panelBody = content.slice(columnsAt, callMatch.index);
  const clockMatches = [
    ...panelBody.matchAll(new RegExp(`(?:let|,)\\[(${I}),(${I})\\]=${escapeRegExp(stateHook)}\\((${I})\\)[,;]`, "g")),
  ].filter((match) => {
    const definition = content.indexOf(`function ${match[3]}(){return Date.now()}`);
    return definition !== -1 && inSameModule(content, definition, callMatch.index);
  });
  if (clockMatches.length !== 1) return refuse();
  const clockSetter = clockMatches[0][2];
  const afterClock = panelBody.slice(clockMatches[0].index + clockMatches[0][0].length);
  if (
    panelBody.includes(BUN_MODULE_BOUNDARY) ||
    afterClock.includes("function ") ||
    !new RegExp(`(?<![\\w$.])${escapeRegExp(clockSetter)}\\(`).test(afterClock)
  ) {
    return refuse();
  }
  candidates += 1;

  // ---- Build -----------------------------------------------------------------
  const guardReplay = prefix.items
    .map((item, index) => {
      if (item.kind === "binding") return item.text;
      const message = item.message
        ? `"subagentStatusLine: "+${item.message}`
        : JSON.stringify(`subagentStatusLine: skipped, the statusLine runner guard ${item.cond} holds`);
      return `if(${item.cond}){__calicoLog("guard${index}",${message});return!1}`;
    })
    .join("");
  const bindings = [
    ...prefix.callees,
    ...execCallees,
    ...hiddenCallees,
    execCallee,
    managedOnly,
    sourceReader,
    settingsReader,
    logFn,
    ...(contextWindowFn ? [contextWindowFn, betasFn] : []),
  ];
  const bindingCheck = [
    ...[...new Set(bindings)].map((name) => `typeof ${name}==="function"`),
    ...[...prefix.holders].map((name) => `typeof ${name}?.of==="function"`),
  ].join("&&");
  const execCall = `${execCallee}(${orgTag[1]}("subagentStatusLine")?${orgTag[2]}({...${cfgVar}}):${cfgVar},${execArgs.slice(1).join(",")})`;
  const contextWindow = contextWindowFn ? `${contextWindowFn}(__calicoT.model,${betasFn}())` : "void 0";
  const helper =
    `var __calicoSL=(()=>{let __calicoState={rec:null,map:new Map,busy:!1,at:0,logged:new Map,last:null,seen:null,cols:void 0,again:!1,timer:null};` +
    // Deduped per key on the last message logged for it: a repeat is
    // silent, a different message for the same key (another exit status,
    // another error) is logged. One entry per key, and the keys are fixed.
    `let __calicoLog=(__calicoKey,__calicoMsg)=>{if(__calicoState.logged.get(__calicoKey)===__calicoMsg)return;__calicoState.logged.set(__calicoKey,__calicoMsg);try{${logFn}(__calicoMsg)}catch{}};` +
    `let __calicoRun=async(__calicoTasks,__calicoCols,__calicoNames)=>{let __calicoRec=__calicoState.rec;if(!__calicoRec)return __calicoNoRecord(),null;` +
    `let __calicoBound;try{__calicoBound=${bindingCheck}}catch{__calicoBound=!1}` +
    `if(!__calicoBound)return __calicoLog("bindings","subagentStatusLine: skipped, a binding it runs through is not a function"),null;` +
    `if(!((${session},${payload})=>{${guardReplay}return!0})(__calicoRec.e,__calicoRec.n))return null;` +
    `let __calicoRaw=${managedOnly}()?${sourceReader}("policySettings")?.subagentStatusLine:${settingsReader}()?.subagentStatusLine;` +
    `if(!__calicoRaw||__calicoRaw.type!=="command"||typeof __calicoRaw.command!=="string"||!__calicoRaw.command)return null;` +
    `if(__calicoRaw.command.includes("CLAUDE_PLUGIN_ROOT")||__calicoRaw.command.includes("CLAUDE_PLUGIN_DATA"))return __calicoLog("plugin","subagentStatusLine: skipped, the command references a plugin variable, which is only set for a plugin's own commands"),null;` +
    `let __calicoCfg={...__calicoRaw,timeout:5},__calicoBase=__calicoRec.n;` +
    `let __calicoInput=JSON.stringify({...__calicoBase,columns:__calicoCols,tasks:__calicoTasks.map((__calicoT)=>({id:__calicoT.id,name:__calicoNames?.get?.(__calicoT.id),type:__calicoT.type,agentType:__calicoT.agentType,status:__calicoT.status,description:__calicoT.description,label:("label"in __calicoT&&typeof __calicoT.label==="string"?__calicoT.label:__calicoT.progress?.summary)||__calicoT.description,startTime:__calicoT.startTime,model:__calicoT.model,effort:__calicoT.effort,contextWindowSize:__calicoT.model?${contextWindow}:void 0,tokenCount:__calicoT.progress?.tokenCount??0,tokenSamples:[],cwd:__calicoT.cwd??__calicoBase?.cwd}))});` +
    `let __calicoHidden=((${session},${cfgVar})=>${hiddenExpr})(__calicoRec.e,__calicoCfg),__calicoLabel=__calicoHidden===void 0?__calicoCfg.command:"command left out";` +
    `let __calicoAbort=new AbortController,__calicoTimer=setTimeout(()=>__calicoAbort.abort(),5000);__calicoTimer?.unref?.();` +
    `try{let __calicoRes=await((${bound.join(",")})=>${execCall})(__calicoRec.e,__calicoRec.n,__calicoAbort.signal,__calicoCfg,__calicoInput,__calicoHidden);` +
    `if(__calicoRes.aborted)return __calicoLog("aborted","subagentStatusLine ["+__calicoLabel+"] was stopped before it finished"),null;` +
    `if(__calicoRes.status!==0)return __calicoLog("exit","subagentStatusLine ["+__calicoLabel+"] exited "+__calicoRes.status),null;` +
    `let __calicoOut=new Map;for(let __calicoLine of String(__calicoRes.stdout??"").split("\\n")){if(!__calicoLine.trim())continue;let __calicoRow;try{__calicoRow=JSON.parse(__calicoLine)}catch{__calicoLog("json","subagentStatusLine ["+__calicoLabel+"] emitted a non-JSON line");continue}` +
    `if(__calicoRow&&typeof __calicoRow.id==="string"&&typeof __calicoRow.content==="string")__calicoOut.set(__calicoRow.id,{content:__calicoRow.content});else __calicoLog("schema","subagentStatusLine ["+__calicoLabel+"] emitted a line without string id and content")}return __calicoOut}finally{clearTimeout(__calicoTimer)}};` +
    // Nothing spawns before a main status-line run has recorded a payload, so a
    // subagentStatusLine without a statusLine command would do nothing
    // silently; say so once, whether or not a record ever appears.
    `let __calicoNoRecord=()=>{try{if(typeof ${managedOnly}==="function"&&typeof ${sourceReader}==="function"&&typeof ${settingsReader}==="function"&&(${managedOnly}()?${sourceReader}("policySettings")?.subagentStatusLine:${settingsReader}()?.subagentStatusLine))__calicoLog("norecord",${JSON.stringify(SUBAGENT_STATUSLINE_NEEDS_STATUSLINE)})}catch{}};` +
    // One run at a time, at most one start per 300 ms, always on the latest
    // task list a render handed over. A tick that arrives while a run is in
    // flight marks it to run again once it ends; one inside the 300 ms window
    // arms a single timer. When a run's map differs from the drawn one, the
    // panel's clock setter re-renders it once; an equal map changes nothing,
    // so the loop settles when the command's output stops changing.
    `let __calicoSame=(__calicoA,__calicoB)=>{if(__calicoA.size!==__calicoB.size)return!1;for(let __calicoK of __calicoA.keys())if(__calicoB.get(__calicoK)?.content!==__calicoA.get(__calicoK).content)return!1;return!0};` +
    `let __calicoStart=()=>{let __calicoL=__calicoState.last;if(!__calicoL||__calicoL.list.length===0||__calicoState.busy)return;let __calicoNow=Date.now(),__calicoWait=__calicoState.at+300-__calicoNow;` +
    `if(__calicoWait>0){if(__calicoState.timer===null)(__calicoState.timer=setTimeout(()=>{__calicoState.timer=null;__calicoStart()},__calicoWait))?.unref?.();return}` +
    `if(__calicoState.timer!==null)clearTimeout(__calicoState.timer),__calicoState.timer=null;__calicoState.busy=!0;__calicoState.at=__calicoNow;__calicoState.again=!1;` +
    `__calicoRun(__calicoL.list,__calicoL.cols,__calicoL.names).then((__calicoR)=>{let __calicoIds=new Set(__calicoState.last.list.map((__calicoT)=>__calicoT.id)),__calicoNext=__calicoR===null?new Map:new Map([...__calicoR].filter((__calicoE)=>__calicoIds.has(__calicoE[0])));` +
    `if(!__calicoSame(__calicoNext,__calicoState.map)){__calicoState.map=__calicoNext;let __calicoRefresh=__calicoState.last.refresh;if(typeof __calicoRefresh==="function")__calicoRefresh(Date.now())}})` +
    `.catch((__calicoErr)=>__calicoLog("tick","subagentStatusLine tick failed: "+__calicoErr)).finally(()=>{__calicoState.busy=!1;if(__calicoState.again)__calicoStart()})};` +
    // Called once per row with the same list: only the first call of a render
    // (a new list reference, or new columns) filters, prunes and schedules.
    `let __calicoTick=(__calicoTasks,__calicoIsGroup,__calicoCols,__calicoNames,__calicoRefresh)=>{if(__calicoTasks===__calicoState.seen&&__calicoCols===__calicoState.cols)return __calicoState.map;__calicoState.seen=__calicoTasks;__calicoState.cols=__calicoCols;` +
    `let __calicoList=Array.isArray(__calicoTasks)?__calicoTasks.filter((__calicoT)=>__calicoT&&typeof __calicoT.id==="string"&&!(typeof __calicoIsGroup==="function"&&__calicoIsGroup(__calicoT))):[],__calicoIds=new Set(__calicoList.map((__calicoT)=>__calicoT.id));` +
    `for(let __calicoK of [...__calicoState.map.keys()])if(!__calicoIds.has(__calicoK))__calicoState.map.delete(__calicoK);` +
    `__calicoState.last={list:__calicoList,cols:Number.isFinite(__calicoCols)?Math.max(0,__calicoCols):0,names:__calicoNames,refresh:__calicoRefresh};if(__calicoState.busy)__calicoState.again=!0;else __calicoStart();return __calicoState.map};` +
    `globalThis.${SUBAGENT_STATUSLINE_GLOBAL}=__calicoTick;return{record:(__calicoE,__calicoN)=>{__calicoState.rec={e:__calicoE,n:__calicoN}}}})();`;
  const record = `__calicoSL?.record(${session},${payload});`;
  const decorationProp =
    `decoration:globalThis.${SUBAGENT_STATUSLINE_GLOBAL}?.(${panelList},${groupTest},Math.max(0,${columns}-${pointerWidth}()-${padding}),${nameMap},${clockSetter})?.get(${taskVar}.id),`;
  const decoratedReturn =
    `if(__calicoDecoration?.content!==void 0)return ${jsxs}(${box},{onClick:${clickHandler},onMouseEnter:${onEnter},onMouseLeave:${onLeave},children:[${pointerBox[1]},${jsx}(${box},{flexGrow:1,width:0,children:${jsx}(${text},{dimColor:${dim},bold:${bold},wrap:"truncate",children:${jsx}(${ansi},{children:__calicoDecoration.content})})})]});`;

  // Splice back to front so earlier offsets stay valid. Every inserted string
  // carries captured minified names, so nothing here goes through a
  // replacement-pattern string.
  const callInsert = callMatch.index + callMatch[0].length - "link:".length;
  const rowDestructureAt = rowMatch.index + rowMatch[0].indexOf(",{task:") + 2;
  const edits = [
    { at: runnerStart, text: helper },
    { at: configIndex, text: record },
    { at: rowDestructureAt, text: "decoration:__calicoDecoration," },
    { at: rowOpen + insertAt, text: decoratedReturn },
    { at: callInsert, text: decorationProp },
  ].sort((a, b) => b.at - a.at);
  let output = original;
  for (const edit of edits) {
    output = output.slice(0, edit.at) + edit.text + output.slice(edit.at);
  }
  return { content: output, candidates, patched: 4 };
}

const PATCH_MODULES = [
  {
    id: "gateway-fast-mode",
    description: "Expose remora gateway fast-mode controls",
    apply: patchGatewayFastMode,
  },
  {
    id: "active-turn-prompt-id",
    description: "Expose stable prompt and per-agent turn identity to remora gateways",
    apply: patchActiveTurnPromptIdentity,
  },
  {
    id: "compact-request-source",
    description: "Mark Claude compact queries with x-calico-request-source for remora gateways",
    apply: patchCompactRequestSource,
  },
  {
    id: "calico-header-wire",
    description:
      "Enforce Calico-owned x-calico-* headers case-insensitively on the request as sent under remora",
    apply: patchCalicoHeaderWire,
  },
  {
    id: "compact-body-policy",
    description:
      "Rewrite compact request body effort/thinking/model via fetchOverride wrap under remora",
    apply: patchCompactBodyPolicy,
  },
  {
    id: "background-agent-usage",
    description: "Account terminal stream usage in background agent progress",
    apply: patchBackgroundAgentUsage,
  },
  {
    id: "statusline-committed-usage",
    description: "Expose only committed terminal assistant usage to statusline payloads",
    apply: patchStatuslineCommittedUsage,
  },
  {
    id: "statusline-rate-limit-windows",
    description: "Forward Fable 5 and usage-credit rate-limit windows to statusline payloads",
    apply: patchStatuslineRateLimitWindows,
  },
  {
    id: "subagent-statusline",
    description: "Restore the subagentStatusLine command for agent-panel rows, which upstream removed in 2.1.323",
    apply: patchSubagentStatusLine,
  },
  {
    id: "sticky-prompt-header",
    description: "Restore the fullscreen sticky prompt header frozen by handle-keyed memoization",
    apply: patchStickyPromptHeader,
  },
  {
    id: "plugin-render-stable-onscreen",
    description: "Opt-in (CALICO_STABLE_ONSCREEN=1): plugin render cache key drops the onScreen row range, so scrolling stops re-running ui.render for messages that stay on screen",
    apply: patchPluginRenderStableOnScreen,
  },
  {
    id: "custom-context-window",
    description: "Allow exact opt-in custom model context windows",
    apply: patchCustomContextWindows,
  },
  {
    id: "compact-tokens-saved",
    description: "Report how many tokens /compact actually saved",
    apply: patchCompactTokensSaved,
  },
  {
    id: "disable-bash-first",
    description: "Default the Bash-first tool steer off, leaving CLAUDE_CODE_THRIFTY_SONIC opt-in",
    apply: patchDisableBashFirst,
  },
  {
    id: "rules-before-acting",
    description: "Exempt CLAUDE.md and feedback memories from the act-don't-re-derive steer",
    apply: patchRulesBeforeActing,
  },
  {
    id: "feedback-memory-framing",
    description: "Treat feedback memories as standing instructions and read the relevant ones",
    apply: patchFeedbackMemoryFraming,
  },
  {
    id: "opus55-early-stopping",
    description: "Give Opus 5.5 the finish-the-request guidance upstream gates on Haiku 5.5",
    apply: patchOpus55EarlyStopping,
  },
  {
    id: "turn-rules-reminder",
    description: "Point back to CLAUDE.md and feedback memories on each user message",
    apply: patchTurnRulesReminder,
  },
  {
    id: "strip-user-email-context",
    description: "Keep the account email out of the model context unless CALICO_KEEP_USER_EMAIL=1",
    apply: patchStripUserEmailContext,
  },
  {
    id: "usage-limit-under-remote-control",
    description: "Open the usage-limit menu and allow automatic continue while Remote Control is on",
    apply: patchUsageLimitUnderRemoteControl,
  },
  {
    id: "thinking-summaries-default",
    description: "Default showThinkingSummaries on so thinking is requested unredacted",
    apply: patchThinkingSummariesDefault,
  },
  {
    id: "tool-call-verbose",
    description: "Force verbose collapsed read/search rendering",
    apply: patchCollapsedReadSearch,
  },
  {
    id: "create-diff-colors",
    description: "Render created files through diff component with + lines",
    apply: patchWriteCreateDiffColors,
  },
  {
    id: "word-diff-line-bg",
    description: "Keep muted +/- line background in word-diff mode",
    apply: patchWordDiffLineBackgrounds,
  },
  {
    id: "thinking-folded",
    description: "Fold finished thinking to one clickable line with its first sentence and duration",
    apply: patchThinkingFolded,
  },
  {
    id: "thinking-inline",
    description: "Always render thinking blocks inline",
    apply: patchThinkingCase,
  },
  {
    id: "thinking-not-collapsed",
    description: "Keep non-empty thinking out of collapsed read/search rows so it renders inline",
    apply: patchThinkingNotCollapsed,
  },
  {
    id: "redacted-thinking-inline",
    description: "Render redacted thinking summaries inline as thinking text",
    apply: patchRedactedThinkingSummaries,
  },
  {
    id: "thinking-streaming",
    description: "Enable/repair streaming thinking behavior",
    apply: patchThinkingStreaming,
  },
  {
    id: "subagent-prompt",
    description: "Show subagent Prompt blocks outside transcript mode",
    apply: patchSubagentPromptVisibility,
  },
  {
    id: "disable-spinner-tips",
    description: "Disable spinner tips regardless of settings",
    apply: patchDisableSpinnerTips,
  },
  {
    id: "disable-usage-wrapup",
    description: "Disable near-limit / grace-window wrap-up prompt injection",
    apply: patchDisableUsageWrapUpHints,
  },
  {
    id: "self-name-in-user-listing",
    description:
      "Keep the /list-agents self-name line on connections that withhold peer names",
    apply: patchSelfNameInUserListing,
  },
  {
    id: "disable-official-updater",
    description:
      "Never run Anthropic's embedded updater in a Calico build, keeping plugin auto-update",
    apply: patchDisableOfficialUpdater,
  },
  {
    id: "version-output",
    description: "Append (patched) to plain --version output",
    apply: patchVersionOutput,
  },
  // NOTE: the "installer-label" module (patchInstallerMigrationMessage, kept
  // defined above) is intentionally NOT registered. Its target string
  // "switched from npm to native installer" was removed by Anthropic and no
  // longer exists in current Claude bundles (verified absent in 2.1.206), so it
  // can never apply and would make --assert-all fail on every build. Re-add this
  // entry if a future Claude version reintroduces that migration warning.
  {
    id: "welcome-badge",
    description: "Rename startup and help Claude Code titles to Calico Claude",
    apply: patchWelcomePatchedBadge,
  },
];

function resolveSelectedPatchIds(opts) {
  const valid = new Set(PATCH_MODULES.map((module) => module.id));
  const invalid = [...opts.disable, ...opts.enable].filter((id) => !valid.has(id));

  if (invalid.length > 0) {
    throw new Error(`Unknown patch id(s): ${invalid.join(", ")}. Use --list-patches to see valid ids.`);
  }

  const enableSet = new Set(opts.enable);
  const disableSet = new Set(opts.disable);
  const conflicts = [...enableSet].filter((id) => disableSet.has(id));
  if (conflicts.length > 0) {
    throw new Error(`Conflicting patch id(s) in --enable and --disable: ${conflicts.join(", ")}`);
  }

  const selected = new Set(PATCH_MODULES.map((module) => module.id));
  for (const id of enableSet) {
    selected.add(id);
  }
  for (const id of disableSet) {
    selected.delete(id);
  }

  return { selected };
}

function patchContents(contents, opts = {}) {
  const { selected } = resolveSelectedPatchIds({
    disable: opts.disable ?? [],
    enable: opts.enable ?? [],
  });
  let currentContents = [...contents];
  const patchResults = new Map();

  for (const module of PATCH_MODULES) {
    if (!selected.has(module.id)) {
      patchResults.set(module.id, {
        candidates: 0,
        patched: 0,
        skipped: true,
        reason: "disabled",
      });
      continue;
    }

    let candidates = 0;
    let patched = 0;
    currentContents = currentContents.map((content) => {
      const result = module.apply(content, { preserveLength: false });
      candidates += result.candidates;
      patched += result.patched;
      return result.content;
    });
    patchResults.set(module.id, {
      candidates,
      patched,
      skipped: false,
      reason: null,
    });
  }

  return { contents: currentContents, patchResults };
}

function printPatchSummary(patchResults) {
  console.log("Patch summary:");
  for (const module of PATCH_MODULES) {
    const result = patchResults.get(module.id);
    if (result.skipped) {
      if (result.reason === "disabled") {
        console.log(`  ${module.id} candidates: 0, patched: 0 (skipped)`);
      } else {
        console.log(
          `  ${module.id} candidates: ${result.candidates}, patched: 0 (skipped: ${result.reason})`
        );
      }
      continue;
    }
    console.log(`  ${module.id} candidates: ${result.candidates}, patched: ${result.patched}`);
  }
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error.message}`);
    console.error("");
    printHelp();
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.listPatches) {
    console.log("Available patches:");
    for (const module of PATCH_MODULES) {
      console.log(`  ${module.id} - ${module.description}`);
    }
    process.exit(0);
  }

  let patchSelection;
  try {
    patchSelection = resolveSelectedPatchIds(opts);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
  const selectedPatchIds = patchSelection.selected;

  let targetPath;
  try {
    targetPath = resolveTargetPath(opts);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }

  ensureFileExists(targetPath);
  const original = fs.readFileSync(targetPath, TARGET_FILE_ENCODING);
  let currentContent = original;
  const patchResults = new Map();

  for (const module of PATCH_MODULES) {
    if (!selectedPatchIds.has(module.id)) {
      patchResults.set(module.id, {
        candidates: 0,
        patched: 0,
        skipped: true,
        reason: "disabled",
      });
      continue;
    }

    const result = module.apply(currentContent, { preserveLength: false });

    currentContent = result.content;
    patchResults.set(module.id, {
      candidates: result.candidates,
      patched: result.patched,
      // A module may report an expected no-op (e.g. the target feature does
      // not exist in this bundle version) as skipped so --assert-all treats
      // it like a disabled module instead of a matcher failure.
      skipped: result.skipped === true,
      reason: result.skipped === true ? result.reason ?? "not applicable" : null,
    });
  }
  const nextContent = currentContent;

  console.log("Patch summary:");
  for (const module of PATCH_MODULES) {
    const result = patchResults.get(module.id);
    if (result.skipped) {
      if (result.reason === "disabled") {
        console.log(`  ${module.id} candidates: 0, patched: 0 (skipped)`);
      } else {
        console.log(
          `  ${module.id} candidates: ${result.candidates}, patched: 0 (skipped: ${result.reason})`
        );
      }
      continue;
    }
    console.log(`  ${module.id} candidates: ${result.candidates}, patched: ${result.patched}`);
  }

  if (opts.assertAll) {
    const failedModules = [];
    for (const module of PATCH_MODULES) {
      const result = patchResults.get(module.id);
      if (result.skipped) {
        continue;
      }
      if (result.patched === 0) {
        failedModules.push(module.id);
      }
    }

    if (failedModules.length > 0) {
      console.error("");
      console.error(
        `Error: --assert-all failed; the following patch module(s) applied 0 changes: ${failedModules.join(", ")}`
      );
      console.error(
        "This usually means the target bundle changed shape (upstream refactor) or is already patched."
      );
      process.exit(1);
    }
  }

  if (nextContent === original) {
    console.log("No changes needed.");
    process.exit(0);
  }

  if (opts.dryRun) {
    console.log("Dry run complete. No files changed.");
    process.exit(0);
  }

  fs.writeFileSync(targetPath, nextContent, TARGET_FILE_ENCODING);
  console.log(`Patched: ${targetPath}`);
}

module.exports = {
  patchWordDiffLineBackgrounds,
  patchDisableUsageWrapUpHints,
  patchStickyPromptHeader,
  patchPluginRenderStableOnScreen,
  patchGatewayFastMode,
  patchActiveTurnPromptIdentity,
  patchCompactRequestSource,
  patchCalicoHeaderWire,
  CALICO_HEADER_FETCH,
  patchCompactBodyPolicy,
  patchBackgroundAgentUsage,
  batchWrapperContentIsBuilderOutput,
  backgroundAgentUsageApplicability,
  blocksOpenedBetweenClose,
  patchStatuslineCommittedUsage,
  patchStatuslineRateLimitWindows,
  patchSubagentStatusLine,
  subagentStatusLineApplicability,
  patchCustomContextWindows,
  patchCompactTokensSaved,
  patchDisableBashFirst,
  patchRulesBeforeActing,
  patchFeedbackMemoryFraming,
  patchOpus55EarlyStopping,
  patchTurnRulesReminder,
  patchStripUserEmailContext,
  CALICO_RULES_BEFORE_ACTING,
  CALICO_FEEDBACK_MEMORY_FRAMING,
  CALICO_FEEDBACK_MEMORY_FRAMING_HYGIENE,
  CALICO_STANDING_RULES,
  CALICO_TURN_RULES_REMINDER,
  patchThinkingSummariesDefault,
  patchThinkingNotCollapsed,
  patchThinkingFolded,
  patchUsageLimitUnderRemoteControl,
  // Exported for tests: the positional stream-reducer branch is only reachable
  // on older bundle shapes, so nothing else exercises it.
  patchThinkingStreaming,
  patchSelfNameInUserListing,
  patchDisableOfficialUpdater,
  CALICO_UPDATER_REASON_TYPE,
  CALICO_UPDATER_REASON_TEXT,
  CALICO_UPDATE_COMMAND_MESSAGE,
  CALICO_INSTALL_COMMAND_MESSAGE,
};

if (require.main === module) {
  main();
}
