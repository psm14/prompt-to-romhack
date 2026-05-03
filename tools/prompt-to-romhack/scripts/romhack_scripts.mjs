import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

function readText(repoRoot, path) {
  return readFileSync(resolve(repoRoot, path), "utf8");
}

function stripComment(line) {
  return line.replace(/;.*$/, "").trim();
}

function splitArgs(text) {
  return text.split(",").map((part) => part.trim()).filter(Boolean);
}

function camelFromConst(name) {
  return name
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function scriptPathForMap(repoRoot, mapName) {
  const wanted = camelFromConst(mapName);
  const direct = `scripts/${wanted}.asm`;
  if (existsSync(resolve(repoRoot, direct))) return direct;
  const normalized = mapName.toUpperCase();
  for (const entry of readdirSync(resolve(repoRoot, "scripts")).filter((file) => file.endsWith(".asm"))) {
    if (basename(entry, ".asm").toUpperCase() === normalized) return `scripts/${entry}`;
  }
  return direct;
}

function readScriptFiles(repoRoot) {
  return readdirSync(resolve(repoRoot, "scripts"))
    .filter((entry) => entry.endsWith(".asm"))
    .sort()
    .map((entry) => `scripts/${entry}`);
}

function parseLines(repoRoot, path) {
  return readText(repoRoot, path).split(/\r?\n/).map((raw, index) => ({
    raw,
    line: stripComment(raw),
    lineNo: index + 1,
  }));
}

function parsePointerTables(lines, suffix) {
  const tables = [];
  let current = null;
  let waitingForMacro = false;

  for (const entry of lines) {
    if (!entry.line) continue;
    const label = entry.line.match(/^([A-Za-z0-9_]+):$/);
    if (label) {
      current = null;
      waitingForMacro = label[1].endsWith(suffix) ? {
        label: label[1],
        line: entry.lineNo,
        entries: [],
      } : false;
      continue;
    }

    if (waitingForMacro && entry.line === (suffix === "_ScriptPointers" ? "def_script_pointers" : "def_text_pointers")) {
      current = waitingForMacro;
      tables.push(current);
      waitingForMacro = false;
      continue;
    }

    if (!current) continue;
    const row = entry.line.match(/^dw_const\s+(.+)$/);
    if (!row) {
      current = null;
      continue;
    }
    const [target, constant] = splitArgs(row[1]);
    current.entries.push({
      index: current.entries.length,
      target,
      constant,
      line: entry.lineNo,
    });
  }

  return tables;
}

function findBlocks(lines) {
  const blocks = new Map();
  let current = null;
  for (const entry of lines) {
    const label = entry.line.match(/^([A-Za-z0-9_.]+):$/);
    if (label && !label[1].startsWith(".")) {
      current = {
        label: label[1],
        startLine: entry.lineNo,
        endLine: entry.lineNo,
        lines: [],
      };
      blocks.set(current.label, current);
      continue;
    }
    if (current) {
      current.lines.push(entry);
      current.endLine = entry.lineNo;
    }
  }
  return blocks;
}

function analyzeBlock(block) {
  const transitions = [];
  const calls = [];
  const events = [];
  const textIds = [];
  const objectToggles = [];
  const joyIgnoreWrites = [];
  let lastLdA = null;

  for (const entry of block.lines) {
    if (!entry.line) continue;

    const ldA = entry.line.match(/^ld a,\s*(.+)$/);
    if (ldA) lastLdA = { value: ldA[1], line: entry.lineNo };
    if (entry.line === "xor a") lastLdA = { value: "0", line: entry.lineNo };

    const scriptWrite = entry.line.match(/^ld \[(w[A-Za-z0-9_]*CurScript)\], a$/);
    if (scriptWrite) {
      transitions.push({
        variable: scriptWrite[1],
        value: lastLdA?.value ?? "a",
        valueLine: lastLdA?.line ?? null,
        line: entry.lineNo,
      });
    }

    const call = entry.line.match(/^(call|predef|predef_jump|jp|jp z|jp nz)\s+([A-Za-z0-9_]+)/);
    if (call) {
      const target = call[2];
      if ([
        "MoveSprite",
        "StartSimulatingJoypadStates",
        "DecodeRLEList",
        "DisplayTextID",
        "YesNoChoice",
        "GiveItem",
        "HideObject",
        "ShowObject",
      ].includes(target)) {
        calls.push({ kind: call[1], target, line: entry.lineNo });
      }
    }

    const event = entry.line.match(/^(CheckEvent|SetEvent|ResetEvent|CheckBothEventsSet)\s+(.+)$/);
    if (event) events.push({ op: event[1], args: splitArgs(event[2]), line: entry.lineNo });

    const textId = entry.line.match(/^ld a,\s*(TEXT_[A-Z0-9_]+)$/);
    if (textId) textIds.push({ textId: textId[1], line: entry.lineNo });

    const toggle = entry.line.match(/^ld a,\s*(TOGGLE_[A-Z0-9_]+)$/);
    if (toggle) objectToggles.push({ toggle: toggle[1], line: entry.lineNo });

    const joy = entry.line.match(/^ld \[wJoyIgnore\], a$/);
    if (joy) joyIgnoreWrites.push({
      value: lastLdA?.value ?? "a",
      valueLine: lastLdA?.line ?? null,
      line: entry.lineNo,
    });
  }

  return {
    label: block.label,
    startLine: block.startLine,
    endLine: block.endLine,
    transitions,
    calls,
    events,
    textIds,
    objectToggles,
    joyIgnoreWrites,
  };
}

function parseMovementLists(lines) {
  const lists = [];
  let current = null;

  for (const entry of lines) {
    const label = entry.line.match(/^([A-Za-z0-9_]+):$/) || entry.line.match(/^(\.[A-Za-z0-9_]+)$/);
    if (label) {
      if (current) lists.push(current);
      current = { label: label[1], startLine: entry.lineNo, endLine: entry.lineNo, rows: [], terminated: false };
      continue;
    }
    if (!current) continue;

    const db = entry.line.match(/^db\s+(.+)$/);
    if (!db) {
      if (current.rows.length) lists.push(current);
      current = null;
      continue;
    }
    const args = splitArgs(db[1]);
    const looksLikeMovement = args.some((arg) =>
      arg === "-1" || arg.startsWith("NPC_MOVEMENT_") || arg.startsWith("PAD_")
    );
    if (!looksLikeMovement && !current.rows.length) {
      current = null;
      continue;
    }
    current.rows.push({ args, line: entry.lineNo });
    current.endLine = entry.lineNo;
    if (args.includes("-1")) current.terminated = true;
  }

  if (current?.rows.length) lists.push(current);
  for (let i = 0; i < lists.length - 1; i += 1) {
    if (!lists[i].terminated && lists[i + 1].terminated && lists[i].endLine + 1 === lists[i + 1].startLine) {
      lists[i].fallsThroughTo = lists[i + 1].label;
    }
  }
  return lists;
}

export function parseScriptFile(repoRoot, path) {
  const lines = parseLines(repoRoot, path);
  const blocks = findBlocks(lines);
  const scriptTables = parsePointerTables(lines, "_ScriptPointers");
  const textTables = parsePointerTables(lines, "_TextPointers");
  const blockAnalyses = Object.fromEntries([...blocks.values()].map((block) => [block.label, analyzeBlock(block)]));
  return {
    path,
    mapLabel: basename(path, ".asm"),
    scriptTables,
    textTables,
    blocks: blockAnalyses,
    movementLists: parseMovementLists(lines),
  };
}

export function buildScriptGraph(repoRoot, mapName) {
  const path = scriptPathForMap(repoRoot, mapName);
  if (!existsSync(resolve(repoRoot, path))) throw new Error(`Missing script file for ${mapName}: ${path}`);
  const parsed = parseScriptFile(repoRoot, path);
  return {
    map: mapName.toUpperCase(),
    file: path,
    scriptTables: parsed.scriptTables.map((table) => ({
      ...table,
      entries: table.entries.map((entry) => ({
        ...entry,
        analysis: parsed.blocks[entry.target] || null,
      })),
    })),
    textTables: parsed.textTables,
    movementLists: parsed.movementLists,
  };
}

export function buildCutsceneAudit(repoRoot, options = {}) {
  const paths = options.mapName ? [scriptPathForMap(repoRoot, options.mapName)] : readScriptFiles(repoRoot);
  const files = paths
    .filter((path) => existsSync(resolve(repoRoot, path)))
    .map((path) => parseScriptFile(repoRoot, path));
  const hotspots = [];
  const issues = [];

  for (const file of files) {
    const blocks = Object.values(file.blocks);
    const movementCalls = blocks.flatMap((block) => block.calls.filter((call) => call.target === "MoveSprite").map((call) => ({ block: block.label, ...call })));
    const simulatedJoypadCalls = blocks.flatMap((block) => block.calls.filter((call) => call.target === "StartSimulatingJoypadStates").map((call) => ({ block: block.label, ...call })));
    const joyWrites = blocks.flatMap((block) => block.joyIgnoreWrites.map((write) => ({ block: block.label, ...write })));
    const toggles = blocks.flatMap((block) => block.objectToggles.map((toggle) => ({ block: block.label, ...toggle })));
    const unterminatedMovement = file.movementLists.filter((list) => !list.terminated && !list.fallsThroughTo);

    if (movementCalls.length || simulatedJoypadCalls.length || joyWrites.length || toggles.length || unterminatedMovement.length) {
      hotspots.push({
        file: file.path,
        movementCalls,
        simulatedJoypadCalls,
        joyWrites,
        toggles,
        movementLists: file.movementLists,
      });
    }

    for (const list of unterminatedMovement) {
      issues.push({
        severity: "warn",
        code: "movement-list-not-terminated",
        file: file.path,
        line: list.startLine,
        message: `${list.label} does not end with -1`,
      });
    }
  }

  return {
    ok: !issues.some((issue) => issue.severity === "error"),
    counts: {
      files: files.length,
      hotspots: hotspots.length,
      issues: issues.length,
    },
    hotspots,
    issues,
  };
}

export function formatScriptGraph(graph) {
  const lines = [`${graph.map}: ${graph.file}`];
  for (const table of graph.scriptTables) {
    lines.push(`${table.label}: ${table.entries.length} states`);
    for (const entry of table.entries) {
      const transitions = entry.analysis?.transitions || [];
      const calls = entry.analysis?.calls || [];
      const suffix = [
        transitions.length ? `transitions ${transitions.map((item) => item.value).join(",")}` : null,
        calls.length ? `calls ${[...new Set(calls.map((item) => item.target))].join(",")}` : null,
      ].filter(Boolean).join("; ");
      lines.push(`  ${entry.index}: ${entry.constant} -> ${entry.target}${suffix ? ` (${suffix})` : ""}`);
    }
  }
  if (!graph.scriptTables.length) lines.push("no script pointer table found");
  if (graph.textTables.length) {
    lines.push(`text tables: ${graph.textTables.map((table) => `${table.label}(${table.entries.length})`).join(", ")}`);
  }
  if (graph.movementLists.length) {
    lines.push(`movement lists: ${graph.movementLists.map((list) => `${list.label}${list.terminated || list.fallsThroughTo ? "" : "!"}`).join(", ")}`);
  }
  return lines.join("\n");
}

export function formatCutsceneAudit(result) {
  const lines = [
    `cutscene-audit: ${result.ok ? "ok" : "failed"} (${result.counts.issues} issues)`,
    `files scanned: ${result.counts.files}`,
    `cutscene/script hotspots: ${result.counts.hotspots}`,
  ];
  for (const issue of result.issues.slice(0, 50)) {
    lines.push(`${issue.severity}: ${issue.file}:${issue.line}: ${issue.message}`);
  }
  if (result.issues.length > 50) {
    lines.push(`... ${result.issues.length - 50} more issues omitted; rerun with --json for full output`);
  }
  return lines.join("\n");
}
