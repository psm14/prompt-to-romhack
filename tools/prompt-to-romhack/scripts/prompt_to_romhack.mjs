#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, extname, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import {
  buildCatalog,
  checkCatalog,
  findCatalogMap,
  formatCatalogSummary,
  formatCheckSummary,
} from "./romhack_catalog.mjs";
import {
  assertBattleDataAvailable,
  auditBattleCatalog,
  buildBattleCatalog,
  calculateDamage,
  formatBattleAudit,
  formatDamageResult,
} from "./romhack_battle.mjs";
import {
  buildCutsceneAudit,
  buildScriptGraph,
  formatCutsceneAudit,
  formatScriptGraph,
} from "./romhack_scripts.mjs";

const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const previewAssetDir = resolve(repoRoot, "web/romhack-preview/assets");
const previewLogoExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const roms = {
  red: { target: "red", file: "pokered.gbc" },
  blue: { target: "blue", file: "pokeblue.gbc" },
  blue_debug: { target: "blue_debug", file: "pokeblue_debug.gbc" },
  yellow: { target: "yellow", file: "pokeyellow.gbc" },
  yellow_debug: { target: "yellow_debug", file: "pokeyellow_debug.gbc" },
};

const requiredTools = ["make", "rgbasm", "rgblink", "rgbfix", "rgbgfx"];
const toolConfig = loadToolConfig();
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".gb": "application/octet-stream",
  ".gbc": "application/octet-stream",
  ".wasm": "application/wasm",
};

function say(message) {
  console.log(message);
}

function loadToolConfig() {
  const configPath = resolve(repoRoot, ".prompt-to-romhack/config.json");
  if (!existsSync(configPath)) return {};
  try {
    return JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return {};
  }
}

function normalizePrefix(prefix) {
  if (!prefix) return null;
  return prefix.endsWith(sep) ? prefix : `${prefix}${sep}`;
}

function rgbdsPrefix() {
  return normalizePrefix(process.env.PROMPT_TO_ROMHACK_RGBDS || toolConfig.rgbdsPrefix || process.env.RGBDS || null);
}

function toolEnv(extra = {}) {
  const prefix = rgbdsPrefix();
  return {
    ...(prefix ? { RGBDS: prefix, PATH: `${prefix}${sep === "\\" ? ";" : ":"}${process.env.PATH || ""}` } : {}),
    ...extra,
  };
}

function usage(exitCode = 0) {
  say(`Usage:
  node scripts/prompt_to_romhack.mjs doctor
  node scripts/prompt_to_romhack.mjs catalog [--map MAP_NAME] [--json]
  node scripts/prompt_to_romhack.mjs map-check [--map MAP_NAME] [--strict-tiles] [--json]
  node scripts/prompt_to_romhack.mjs battle-audit [--json]
  node scripts/prompt_to_romhack.mjs damage-calc --attacker PIKACHU --defender GEODUDE --move THUNDERSHOCK [--level 12] [--attacker-level 12] [--defender-level 12] [--attack N] [--defense N] [--json]
  node scripts/prompt_to_romhack.mjs script-graph --map OAKS_LAB [--json]
  node scripts/prompt_to_romhack.mjs cutscene-audit [--map OAKS_LAB] [--json]
  node scripts/prompt_to_romhack.mjs build [--rom red|blue|blue_debug|yellow|yellow_debug] [--debug-symbols]
  node scripts/prompt_to_romhack.mjs live-diff [--rom red|blue|blue_debug|yellow|yellow_debug] [--debug-symbols] [--json]
  node scripts/prompt_to_romhack.mjs live session|status|read|write|press|step|screenshot|save-state|load-state|refresh-map|apply-rom-diff [ARGS...] [--server URL] [--frames 8] [--out FILE] [--json]
  node scripts/prompt_to_romhack.mjs headless [--rom red|blue|blue_debug|yellow|yellow_debug] [--path boot|main-menu|new-game|early-game|pallet-town] [--no-build] [--frames 12000] [--artifacts artifacts/headless] [--pre-set-symbol NAME=VALUE] [--set-symbol NAME=VALUE] [--expect-symbol NAME=VALUE] [--expect-map MAP] [--expect-coord X,Y] [--json]
  node scripts/prompt_to_romhack.mjs smoke [--rom red|blue|blue_debug|yellow|yellow_debug] [--path boot|main-menu|new-game|early-game|pallet-town] [--no-build] [--frames 12000] [--artifacts artifacts/headless] [--pre-set-symbol NAME=VALUE] [--set-symbol NAME=VALUE] [--expect-symbol NAME=VALUE] [--expect-map MAP] [--expect-coord X,Y] [--json]
  node scripts/prompt_to_romhack.mjs serve [--rom red|blue|blue_debug|yellow|yellow_debug] [--host 127.0.0.1] [--port 0] [--core gb] [--title "Game Title"] [--logo /path-or-url/logo.png] [--allow-missing-logo] [--romhack-id ID]
  node scripts/prompt_to_romhack.mjs preview [--rom red|blue|blue_debug|yellow|yellow_debug] [--no-build] [--debug-symbols] [--host 127.0.0.1] [--port 0] [--core gb] [--title "Game Title"] [--logo /path-or-url/logo.png] [--allow-missing-logo] [--romhack-id ID]`);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help") usage(0);
  const args = {
    command,
    rom: "red",
    host: "127.0.0.1",
    port: 0,
    core: "gb",
    noBuild: false,
    debugSymbols: false,
    title: null,
    logo: null,
    allowMissingLogo: false,
    romhackId: null,
    map: null,
    json: false,
    strictTiles: false,
    attacker: null,
    defender: null,
    move: null,
    level: null,
    attackerLevel: null,
    defenderLevel: null,
    attack: null,
    defense: null,
    path: null,
    frames: 12000,
    artifacts: "artifacts/headless",
    preSetSymbols: [],
    setSymbols: [],
    expectSymbols: [],
    expectMap: null,
    expectCoord: null,
    liveOp: null,
    liveValues: [],
    server: null,
    out: null,
  };

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (command === "live" && !arg.startsWith("-")) {
      if (!args.liveOp) args.liveOp = arg;
      else args.liveValues.push(arg);
    } else if (arg === "--rom") {
      args.rom = rest[++i];
    } else if (arg === "--host") {
      args.host = rest[++i];
    } else if (arg === "--port") {
      args.port = Number(rest[++i]);
    } else if (arg === "--core") {
      args.core = rest[++i];
    } else if (arg === "--no-build") {
      args.noBuild = true;
    } else if (arg === "--debug-symbols") {
      args.debugSymbols = true;
    } else if (arg === "--title") {
      args.title = rest[++i];
    } else if (arg === "--logo") {
      args.logo = rest[++i];
    } else if (arg === "--allow-missing-logo") {
      args.allowMissingLogo = true;
    } else if (arg === "--romhack-id") {
      args.romhackId = rest[++i];
    } else if (arg === "--map") {
      args.map = rest[++i];
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--strict-tiles") {
      args.strictTiles = true;
    } else if (arg === "--attacker") {
      args.attacker = rest[++i];
    } else if (arg === "--defender") {
      args.defender = rest[++i];
    } else if (arg === "--move") {
      args.move = rest[++i];
    } else if (arg === "--level") {
      args.level = Number(rest[++i]);
    } else if (arg === "--attacker-level") {
      args.attackerLevel = Number(rest[++i]);
    } else if (arg === "--defender-level") {
      args.defenderLevel = Number(rest[++i]);
    } else if (arg === "--attack") {
      args.attack = Number(rest[++i]);
    } else if (arg === "--defense") {
      args.defense = Number(rest[++i]);
    } else if (arg === "--path") {
      args.path = rest[++i];
    } else if (arg === "--frames") {
      args.frames = Number(rest[++i]);
    } else if (arg === "--artifacts") {
      args.artifacts = rest[++i];
    } else if (arg === "--pre-set-symbol") {
      args.preSetSymbols.push(rest[++i]);
    } else if (arg === "--set-symbol") {
      args.setSymbols.push(rest[++i]);
    } else if (arg === "--expect-symbol") {
      args.expectSymbols.push(rest[++i]);
    } else if (arg === "--expect-map") {
      args.expectMap = rest[++i];
    } else if (arg === "--expect-coord") {
      args.expectCoord = rest[++i];
    } else if (arg === "--server") {
      args.server = rest[++i];
    } else if (arg === "--out") {
      args.out = rest[++i];
    } else if (arg === "-h" || arg === "--help") {
      usage(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!["doctor", "catalog", "map-check", "battle-audit", "damage-calc", "script-graph", "cutscene-audit", "build", "live-diff", "live", "headless", "smoke", "serve", "preview"].includes(args.command)) {
    throw new Error(`Unknown command: ${args.command}`);
  }
  if (args.command === "live" && !args.liveOp) {
    throw new Error("live requires an operation: session, status, read, write, press, step, screenshot, save-state, load-state, refresh-map, or apply-rom-diff");
  }
  if (!roms[args.rom]) {
    throw new Error(`Unknown ROM: ${args.rom}`);
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
    throw new Error(`Invalid port: ${args.port}`);
  }
  if (!Number.isInteger(args.frames) || args.frames < 1) {
    throw new Error(`Invalid --frames: ${args.frames}`);
  }
  if (args.romhackId !== null && !isSafeSaveId(args.romhackId)) {
    throw new Error(`Invalid --romhack-id: ${args.romhackId}`);
  }
  if (args.expectCoord && !/^-?(?:0x[\da-f]+|\d+),-?(?:0x[\da-f]+|\d+)$/i.test(args.expectCoord)) {
    throw new Error(`Invalid --expect-coord: ${args.expectCoord}`);
  }
  for (const numeric of ["level", "attackerLevel", "defenderLevel", "attack", "defense"]) {
    if (args[numeric] !== null && (!Number.isInteger(args[numeric]) || args[numeric] < 1)) {
      throw new Error(`Invalid --${numeric.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}: ${args[numeric]}`);
    }
  }
  return args;
}

function commandExists(name) {
  const prefix = rgbdsPrefix();
  if (prefix && name !== "make") {
    const direct = resolve(prefix, name);
    if (existsSync(direct)) return direct;
  }
  return spawnSync("which", [name], {
    cwd: repoRoot,
    env: { ...process.env, ...toolEnv() },
    encoding: "utf8",
  }).stdout.trim();
}

function rel(path) {
  return relative(repoRoot, path) || ".";
}

function isRemoteUrl(value) {
  return /^https?:\/\//i.test(value);
}

function previewPathToFile(value) {
  if (!value || isRemoteUrl(value)) return null;
  if (value.startsWith("/")) return resolve(repoRoot, `.${value}`);
  return resolve(repoRoot, value);
}

function previewPathToUrl(filePath) {
  return `/${rel(filePath).split(sep).join("/")}`;
}

function previewLogoCandidates() {
  if (!existsSync(previewAssetDir)) return [];
  return readdirSync(previewAssetDir)
    .map((entry) => resolve(previewAssetDir, entry))
    .filter((filePath) => {
      if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
      if (!previewLogoExtensions.has(extname(filePath).toLowerCase())) return false;
      return !basename(filePath).startsWith("codex-red-logo");
    })
    .sort((a, b) => rel(a).localeCompare(rel(b)));
}

function resolvePreviewLogo(args) {
  if (args.logo) {
    if (isRemoteUrl(args.logo)) return args.logo;
    const logoPath = previewPathToFile(args.logo);
    if (!logoPath || !existsSync(logoPath) || !statSync(logoPath).isFile()) {
      throw new Error(`preview logo not found: ${args.logo}`);
    }
    if (!previewLogoExtensions.has(extname(logoPath).toLowerCase())) {
      throw new Error(`preview logo must be an image file: ${args.logo}`);
    }
    return args.logo.startsWith("/") ? args.logo : previewPathToUrl(logoPath);
  }

  const candidates = previewLogoCandidates();
  if (candidates.length === 1) {
    const logoUrl = previewPathToUrl(candidates[0]);
    say(`preview logo: ${rel(candidates[0])}`);
    return logoUrl;
  }
  if (candidates.length > 1) {
    throw new Error(
      `multiple preview logos found under ${rel(previewAssetDir)}; pass one explicitly with --logo:\n${candidates.map((item) => `  ${previewPathToUrl(item)}`).join("\n")}`,
    );
  }
  if (args.allowMissingLogo) {
    say("warning: starting preview without a custom title logo because --allow-missing-logo was passed");
    return null;
  }
  throw new Error(
    `missing preview title logo. Generate a unique non-official PNG under ${rel(previewAssetDir)} and rerun preview, or pass --logo /web/romhack-preview/assets/name.png. Use --allow-missing-logo only for mechanical testing.`,
  );
}

function run(command, commandArgs, options = {}) {
  say(`$ ${[command, ...commandArgs].join(" ")}`);
  const result = spawnSync(command, commandArgs, {
    cwd: repoRoot,
    env: { ...process.env, ...toolEnv(options.env) },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function expectedSha1(romName) {
  const shaPath = resolve(repoRoot, "roms.sha1");
  if (!existsSync(shaPath)) return null;
  for (const line of readFileSync(shaPath, "utf8").split(/\r?\n/)) {
    const [hash, name] = line.trim().split(/\s+/);
    if (hash && name && name.replace(/^\*/, "") === romName) return hash;
  }
  return null;
}

function actualSha1(path) {
  const hash = createHash("sha1");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

function bufferSha1(buffer) {
  const hash = createHash("sha1");
  hash.update(buffer);
  return hash.digest("hex");
}

function isSafeSaveId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id);
}

function defaultSaveId(label) {
  const safe = String(label)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return isSafeSaveId(safe) ? safe : "pokered";
}

function loopbackRequest(req) {
  const address = req.socket.remoteAddress || "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function parseSramRequest(req) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const match = url.pathname.match(/^\/api\/sram\/([^/]+)$/);
  if (!match) return null;
  const romhackId = decodeURIComponent(match[1]);
  if (!isSafeSaveId(romhackId)) return { error: "invalid romhack id" };
  const saveDir = resolve(repoRoot, "artifacts", "saves", romhackId);
  return {
    romhackId,
    savePath: resolve(saveDir, "slot0.sav"),
    metaPath: resolve(saveDir, "slot0.json"),
  };
}

function readRequestBody(req, limit) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks, size)));
    req.on("error", reject);
  });
}

async function readJsonRequest(req, limit = 64 * 1024) {
  const body = await readRequestBody(req, limit);
  if (!body.length) return {};
  return JSON.parse(body.toString("utf8"));
}

function sendJson(res, status, payload) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function sendText(res, status, message) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(message.endsWith("\n") ? message : `${message}\n`);
}

function parseSymbolsFile(symPath) {
  const symbols = new Map();
  for (const rawLine of readFileSync(symPath, "utf8").split(/\r?\n/)) {
    const parts = rawLine.split(/\s+/, 2);
    if (parts.length !== 2 || !parts[0].includes(":")) continue;
    const [bankText, addressText] = parts[0].split(":", 2);
    symbols.set(parts[1], {
      bank: Number.parseInt(bankText, 16),
      address: Number.parseInt(addressText, 16),
    });
  }
  return symbols;
}

function requireSymbol(symbols, name) {
  const symbol = symbols.get(name);
  if (!symbol) throw new Error(`missing symbol: ${name}`);
  return symbol;
}

function parseByteValue(value) {
  const text = String(value).trim();
  const number = text.startsWith("$") ? Number.parseInt(text.slice(1), 16) : Number.parseInt(text, 0);
  if (!Number.isInteger(number) || number < 0 || number > 0xff) {
    throw new Error(`byte value out of range: ${value}`);
  }
  return number;
}

function parseLiveAssignment(raw) {
  if (!raw.includes("=")) throw new Error(`expected SYMBOL=VALUE, got ${raw}`);
  const [symbol, valueText] = raw.split("=", 2);
  const name = symbol.trim();
  if (!name) throw new Error(`missing symbol in assignment: ${raw}`);
  return {
    name,
    bytes: valueText.split(",").map(parseByteValue),
  };
}

function parseAddressValue(value) {
  const text = String(value).trim();
  if (!text) throw new Error("missing address value");
  const number = text.startsWith("$") ? Number.parseInt(text.slice(1), 16) : Number.parseInt(text, 0);
  if (!Number.isInteger(number) || number < 0 || number > 0xffff) {
    throw new Error(`address out of range: ${value}`);
  }
  return number;
}

function parseLiveReadSpec(raw) {
  const text = String(raw).trim();
  if (!text) throw new Error("empty live read spec");
  const parts = text.split(":");
  if (parts.length > 2) throw new Error(`invalid live read spec: ${raw}`);
  const targetText = parts[0].trim();
  const length = parts[1] === undefined ? 1 : Number.parseInt(parts[1], 0);
  if (!targetText) throw new Error(`missing target in live read spec: ${raw}`);
  if (!Number.isInteger(length) || length < 1 || length > 256) {
    throw new Error(`live read length must be 1-256 bytes: ${raw}`);
  }

  const offsetMatch = targetText.match(/^([^+]+)\+(.+)$/);
  const target = (offsetMatch ? offsetMatch[1] : targetText).trim();
  const offset = offsetMatch ? parseAddressValue(offsetMatch[2]) : 0;
  if (!target) throw new Error(`missing target in live read spec: ${raw}`);
  return {
    raw: text,
    target,
    offset,
    length,
  };
}

function bytesToBigEndian(bytes) {
  return bytes.reduce((value, byte) => value * 256 + byte, 0);
}

function formatByteList(bytes) {
  return bytes.map((byte) => hex(byte, 2)).join(" ");
}

function hex(value, width = 4) {
  return `0x${value.toString(16).padStart(width, "0")}`;
}

function romAddressToOffset(kind, bank, address) {
  if (kind === "ROM0") return address;
  return bank * 0x4000 + (address - 0x4000);
}

function offsetToRomAddress(offset) {
  if (offset < 0x4000) {
    return { kind: "ROM0", bank: 0, address: offset };
  }
  const bank = Math.floor(offset / 0x4000);
  return { kind: "ROMX", bank, address: 0x4000 + (offset % 0x4000) };
}

function parseMapSections(mapPath) {
  if (!existsSync(mapPath)) return [];
  const sections = [];
  let currentBank = null;
  let currentKind = null;

  for (const line of readFileSync(mapPath, "utf8").split(/\r?\n/)) {
    const bank = line.match(/^(ROM0|ROMX) bank #(\d+):$/);
    if (bank) {
      currentKind = bank[1];
      currentBank = Number.parseInt(bank[2], 10);
      continue;
    }

    if (currentKind === null || currentBank === null) continue;
    const section = line.match(/^\s+SECTION: \$([0-9a-f]+)(?:-\$([0-9a-f]+))? \(\$([0-9a-f]+) bytes?\) \["(.+)"\]$/i);
    if (!section) continue;

    const start = Number.parseInt(section[1], 16);
    const byteLength = Number.parseInt(section[3], 16);
    if (byteLength === 0) continue;
    const end = section[2] ? Number.parseInt(section[2], 16) : start + byteLength - 1;
    const startOffset = romAddressToOffset(currentKind, currentBank, start);
    const endOffset = romAddressToOffset(currentKind, currentBank, end);
    sections.push({
      kind: currentKind,
      bank: currentBank,
      start,
      end,
      startOffset,
      endOffset,
      name: section[4],
    });
  }

  return sections.sort((a, b) => a.startOffset - b.startOffset);
}

function findSectionsForRange(sections, startOffset, endOffset) {
  return sections.filter((section) => section.startOffset <= endOffset && section.endOffset >= startOffset);
}

function classifyDiffRisk(sections, startOffset, endOffset) {
  if (!sections.length) return "unsupported";
  const names = sections.map((section) => section.name.toLowerCase());
  if (names.some((name) => /header/.test(name)) && startOffset >= 0x014d && endOffset <= 0x014f) {
    return "safe-rom-data";
  }
  if (names.some((name) => /header|rst|interrupt|home|bank.*switch|bankswitch|joypad/.test(name))) {
    return "reset-required";
  }
  if (names.some((name) => /map|script|object|warp|tileset|block|collision/.test(name))) {
    return "reload-map-required";
  }
  return "safe-rom-data";
}

function buildRomDiffWarnings(ranges, bytesChanged) {
  const warnings = [];
  const textRanges = ranges.filter((range) => range.sections.some((section) => /text/i.test(section)));
  const textBytes = textRanges.reduce((sum, range) => sum + range.length, 0);
  const unsupportedBytes = ranges
    .filter((range) => range.risk === "unsupported")
    .reduce((sum, range) => sum + range.length, 0);

  if (textBytes > 0 && (bytesChanged >= 1024 || ranges.length >= 80)) {
    warnings.push({
      type: "text-relocation-heavy",
      message: "Large text-bank diff detected. This can still live-patch, but fixed-size padded text slots, same-length edits, or a reserved live text pool can keep small dialogue edits faster and easier to review.",
      bytesChanged,
      rangeCount: ranges.length,
      textBytes,
    });
  }

  if (unsupportedBytes > 0) {
    warnings.push({
      type: "unsupported-ranges",
      message: "Some changed bytes are outside mapped sections and will be skipped by live apply-rom-diff.",
      unsupportedBytes,
    });
  }

  return warnings;
}

function shouldReplaceRomForLiveDiff(report, baseMismatch) {
  return Boolean(
    baseMismatch ||
    report.bytesChanged >= 64 * 1024 ||
    report.rangeCount >= 128 ||
    (report.warnings || []).some((warning) => warning.type === "text-relocation-heavy"),
  );
}

function buildRomDiffReport(oldBytes, newBytes, sections, metadata) {
  const ranges = [];
  const limit = Math.max(oldBytes.length, newBytes.length);
  let bytesChanged = 0;

  for (let offset = 0; offset < limit;) {
    if (oldBytes[offset] === newBytes[offset]) {
      offset += 1;
      continue;
    }

    const startOffset = offset;
    while (offset < limit && oldBytes[offset] !== newBytes[offset]) {
      offset += 1;
    }
    const endOffset = offset - 1;
    const startAddress = offsetToRomAddress(startOffset);
    const endAddress = offsetToRomAddress(endOffset);
    const spannedSections = findSectionsForRange(sections, startOffset, endOffset);
    const sampleStart = startOffset;
    const sampleEnd = Math.min(endOffset + 1, startOffset + 16);
    const length = endOffset - startOffset + 1;
    bytesChanged += length;
    ranges.push({
      fileOffsetStart: startOffset,
      fileOffsetEnd: endOffset,
      length,
      bank: startAddress.bank,
      start: hex(startAddress.address),
      end: startAddress.bank === endAddress.bank ? hex(endAddress.address) : `${hex(endAddress.address)} bank ${endAddress.bank}`,
      kind: startAddress.kind,
      sections: spannedSections.map((section) => section.name),
      risk: classifyDiffRisk(spannedSections, startOffset, endOffset),
      oldSample: Array.from(oldBytes.subarray(sampleStart, sampleEnd)),
      newSample: Array.from(newBytes.subarray(sampleStart, sampleEnd)),
    });
  }

  const warnings = buildRomDiffWarnings(ranges, bytesChanged);
  return {
    ...metadata,
    oldSize: oldBytes.length,
    newSize: newBytes.length,
    bytesChanged,
    rangeCount: ranges.length,
    ranges,
    warnings,
  };
}

function formatRomDiffReport(report) {
  const lines = [
    `old: ${report.oldRom} sha1=${report.oldSha1}`,
    `new: ${report.newRom} sha1=${report.newSha1}`,
    `changed: ${report.bytesChanged} bytes in ${report.rangeCount} ranges`,
  ];

  for (const warning of report.warnings || []) {
    lines.push(`warning: ${warning.message}`);
  }

  if (!report.ranges.length) {
    lines.push("no ROM byte changes detected");
    return lines.join("\n");
  }

  const shown = report.ranges.slice(0, 40);
  for (const range of shown) {
    const section = range.sections.length ? range.sections.join(", ") : "(no mapped section)";
    lines.push(
      `- bank ${range.bank} ${range.start}-${range.end} (${range.length} bytes, ${range.risk}): ${section}`,
    );
  }
  if (shown.length < report.ranges.length) {
    lines.push(`... ${report.ranges.length - shown.length} more ranges omitted; rerun with --json for the full report`);
  }
  return lines.join("\n");
}

function doctor() {
  let ok = true;
  say(`repo: ${repoRoot}`);
  if (rgbdsPrefix()) say(`rgbds prefix: ${rgbdsPrefix()}`);
  for (const tool of requiredTools) {
    const location = commandExists(tool);
    if (location) {
      say(`ok: ${tool} -> ${location}`);
    } else {
      ok = false;
      say(`missing: ${tool}`);
    }
  }

  const preview = resolve(repoRoot, "web/romhack-preview/index.html");
  if (existsSync(preview)) {
    say(`ok: preview page -> ${rel(preview)}`);
  } else {
    ok = false;
    say(`missing: ${rel(preview)}`);
  }

  const binjgbJs = resolve(repoRoot, "web/romhack-preview/vendor/binjgb.js");
  const binjgbWasm = resolve(repoRoot, "web/romhack-preview/vendor/binjgb.wasm");
  if (existsSync(binjgbJs) && existsSync(binjgbWasm)) {
    say(`ok: headless core -> ${rel(binjgbJs)} + ${rel(binjgbWasm)}`);
  } else {
    ok = false;
    say("missing: vendored binjgb core for headless/smoke");
  }

  const logos = previewLogoCandidates();
  if (logos.length === 0) {
    say(`warning: no generated preview title logo found under ${rel(previewAssetDir)}`);
  } else {
    say(`ok: preview title logo${logos.length === 1 ? "" : "s"} -> ${logos.map((item) => rel(item)).join(", ")}`);
  }

  process.exit(ok ? 0 : 1);
}

function catalogCommand(args) {
  const catalog = buildCatalog(repoRoot);
  if (args.map) {
    const map = findCatalogMap(catalog, args.map);
    if (!map) throw new Error(`Unknown map: ${args.map}`);
    if (args.json) {
      say(JSON.stringify(map, null, 2));
    } else {
      say(formatCatalogSummary(catalog, map));
    }
    return;
  }

  if (args.json) {
    say(JSON.stringify(catalog, null, 2));
  } else {
    say(formatCatalogSummary(catalog));
  }
}

function mapCheckCommand(args) {
  const catalog = buildCatalog(repoRoot);
  const mapName = args.map ? args.map.toUpperCase() : null;
  if (mapName && !findCatalogMap(catalog, mapName)) {
    throw new Error(`Unknown map: ${args.map}`);
  }
  const result = checkCatalog(repoRoot, catalog, {
    mapName,
    strictTiles: args.strictTiles,
  });
  if (args.json) {
    say(JSON.stringify(result, null, 2));
  } else {
    say(formatCheckSummary(result));
  }
  if (!result.ok) process.exit(1);
}

function battleAuditCommand(args) {
  assertBattleDataAvailable(repoRoot);
  const catalog = buildBattleCatalog(repoRoot);
  const result = auditBattleCatalog(catalog);
  if (args.json) {
    say(JSON.stringify(result, null, 2));
  } else {
    say(formatBattleAudit(result));
  }
  if (!result.ok) process.exit(1);
}

function damageCalcCommand(args) {
  if (!args.attacker || !args.defender || !args.move) {
    throw new Error("damage-calc requires --attacker, --defender, and --move");
  }
  assertBattleDataAvailable(repoRoot);
  const catalog = buildBattleCatalog(repoRoot);
  const result = calculateDamage(catalog, args);
  if (args.json) {
    say(JSON.stringify(result, null, 2));
  } else {
    say(formatDamageResult(result));
  }
}

function scriptGraphCommand(args) {
  if (!args.map) throw new Error("script-graph requires --map");
  const result = buildScriptGraph(repoRoot, args.map);
  if (args.json) {
    say(JSON.stringify(result, null, 2));
  } else {
    say(formatScriptGraph(result));
  }
}

function cutsceneAuditCommand(args) {
  const result = buildCutsceneAudit(repoRoot, {
    mapName: args.map ? args.map.toUpperCase() : null,
  });
  if (args.json) {
    say(JSON.stringify(result, null, 2));
  } else {
    say(formatCutsceneAudit(result));
  }
  if (!result.ok) process.exit(1);
}

function buildRom(args) {
  const rom = roms[args.rom];
  run("make", [rom.target], { env: args.debugSymbols ? { DEBUG: "1" } : {} });

  const romPath = resolve(repoRoot, rom.file);
  if (!existsSync(romPath)) {
    throw new Error(`Build finished but ${rom.file} was not created`);
  }

  const expected = expectedSha1(rom.file);
  if (expected) {
    const actual = actualSha1(romPath);
    if (actual === expected) {
      say(`sha1: ${actual} matches vanilla ${rom.file}`);
    } else {
      say(`sha1: ${actual} (modified from vanilla ${expected})`);
    }
  }
  say(`built: ${rel(romPath)}`);
  return romPath;
}

function buildLiveDiff(args) {
  const rom = roms[args.rom];
  const romPath = resolve(repoRoot, rom.file);
  if (!existsSync(romPath)) {
    throw new Error(`${rel(romPath)} does not exist; run build or preview once before live-diff`);
  }

  const before = readFileSync(romPath);
  const artifactDir = resolve(repoRoot, "artifacts/live");
  mkdirSync(artifactDir, { recursive: true });
  const artifactBase = rom.file.replace(/\.[^.]+$/, "");
  const beforePath = resolve(artifactDir, `${artifactBase}.before.gbc`);
  const afterPath = resolve(artifactDir, `${artifactBase}.after.gbc`);
  writeFileSync(beforePath, before);

  buildRom(args);

  const after = readFileSync(romPath);
  writeFileSync(afterPath, after);
  const mapPath = resolve(repoRoot, rom.file.replace(/\.[^.]+$/, ".map"));
  const sections = parseMapSections(mapPath);
  const report = buildRomDiffReport(before, after, sections, {
    oldRom: rel(beforePath),
    newRom: rel(afterPath),
    map: existsSync(mapPath) ? rel(mapPath) : null,
    oldSha1: bufferSha1(before),
    newSha1: bufferSha1(after),
  });
  return { report, before, after };
}

function liveDiffCommand(args) {
  const { report } = buildLiveDiff(args);
  if (args.json) {
    say(JSON.stringify(report, null, 2));
  } else {
    say(formatRomDiffReport(report));
  }
}

function readLiveSessionMetadata() {
  const path = resolve(repoRoot, "artifacts/live/session.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

function liveServerUrl(args) {
  const raw = args.server || readLiveSessionMetadata()?.baseUrl;
  if (!raw) throw new Error("no live preview server found; run `node scripts/prompt_to_romhack.mjs preview --rom red --no-build` first or pass --server URL");
  return raw.replace(/\/+$/, "");
}

function formatApplyRomDiffResult(result) {
  const lines = [
    `old: ${result.diff.oldRom} sha1=${result.diff.oldSha1}`,
    `new: ${result.diff.newRom} sha1=${result.diff.newSha1}`,
    `changed: ${result.diff.bytesChanged} bytes in ${result.diff.rangeCount} ranges`,
    result.strategy === "replace-rom"
      ? `applied: full ROM replace, ${result.bytesApplied} bytes`
      : `applied: ${result.applied.length} ranges, ${result.bytesApplied} bytes`,
  ];
  if (result.checkpoint) lines.push(`checkpoint: ${result.checkpoint}`);
  if (result.overlaySha1) lines.push(`overlay sha1: ${result.overlaySha1}`);
  if (result.baseMismatch) {
    lines.push(`base mismatch: live sha1 ${result.baseMismatch.liveSha1} replaced with rebuilt ROM`);
  }
  for (const warning of result.diff.warnings || []) {
    lines.push(`warning: ${warning.message}`);
  }
  if (result.skipped.length) {
    lines.push(`skipped: ${result.skipped.length} ranges`);
    for (const range of result.skipped.slice(0, 20)) {
      lines.push(`- ${range.reason}: bank ${range.bank} ${range.start}-${range.end} ${range.sections.join(", ") || "(no mapped section)"}`);
    }
  }
  for (const range of result.applied.slice(0, 20)) {
    lines.push(`- applied ${range.risk}: bank ${range.bank} ${range.start}-${range.end} (${range.length} bytes) ${range.sections.join(", ") || "(no mapped section)"}`);
  }
  if (result.needsReload.length) {
    lines.push(`reload needed: ${result.needsReload.join(", ")}`);
  }
  return lines.join("\n");
}

async function postLiveCommand(args, payload) {
  const response = await fetch(`${liveServerUrl(args)}/api/live/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(result?.error || `live command failed with HTTP ${response.status}`);
  }
  return result;
}

function liveArtifactName(prefix, ext) {
  return resolve(repoRoot, "artifacts/live", `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`);
}

async function liveCommand(args) {
  const op = args.liveOp;
  if (op === "session") {
    const response = await fetch(`${liveServerUrl(args)}/api/live/session`, { cache: "no-store" });
    const text = await response.text();
    if (!response.ok) throw new Error(text.trim() || `session failed with HTTP ${response.status}`);
    if (args.json) say(text.trim());
    else {
      const session = JSON.parse(text);
      say(`server: ${session.baseUrl}`);
      say(`active sessions: ${session.sessions.length}`);
      for (const item of session.sessions) {
        say(`- ${item.sessionId} ${item.engine || "unknown"} ${item.romhackId || ""} lastSeen=${item.lastSeenAt}`);
      }
    }
    return;
  }

  if (op === "status") {
    const result = await postLiveCommand(args, { op: "status" });
    if (args.json) say(JSON.stringify(result, null, 2));
    else {
      const status = result.result;
      say(`ticks: ${Math.floor(status.ticks || 0)}`);
      say(`rom sha1: ${status.romSha1 || "unknown"}`);
      const pressed = Object.entries(status.buttons || {})
        .filter(([, value]) => value)
        .map(([name]) => name);
      say(`buttons: ${pressed.length ? pressed.join(", ") : "none"}`);
    }
    return;
  }

  if (op === "read") {
    const requests = args.liveValues
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean)
      .map(parseLiveReadSpec);
    if (!requests.length) throw new Error("live read requires at least one symbol name");
    const result = await postLiveCommand(args, { op: "readSymbols", requests });
    if (args.json) say(JSON.stringify(result, null, 2));
    else {
      for (const item of result.result.values) {
        const suffix = item.bytes.length > 1 ? `be=${item.bigEndian}` : `${item.value}`;
        say(`${item.name} (${hex(item.address)}:${item.bytes.length}): ${formatByteList(item.bytes)} / ${suffix}`);
      }
    }
    return;
  }

  if (op === "write") {
    if (!args.liveValues.length) throw new Error("live write requires SYMBOL=VALUE");
    const assignments = args.liveValues.map(parseLiveAssignment);
    const result = await postLiveCommand(args, { op: "writeSymbols", assignments });
    if (args.json) say(JSON.stringify(result, null, 2));
    else {
      for (const item of result.result.writes) {
        const suffix = item.bytes.length > 1 ? `be=${bytesToBigEndian(item.bytes)}` : `value=${item.bytes[0]}`;
        say(`${item.name} (${hex(item.address)}:${item.bytes.length}): ${formatByteList(item.bytes)} / ${suffix}`);
      }
    }
    return;
  }

  if (op === "press") {
    const button = args.liveValues[0];
    if (!button) throw new Error("live press requires a button name");
    const result = await postLiveCommand(args, { op: "press", button, frames: args.frames });
    if (args.json) say(JSON.stringify(result, null, 2));
    else say(`pressed ${button} for ${args.frames} frames`);
    return;
  }

  if (op === "step") {
    const result = await postLiveCommand(args, { op: "stepFrames", frames: args.frames });
    if (args.json) say(JSON.stringify(result, null, 2));
    else say(`advanced ${result.result.frames} frames`);
    return;
  }

  if (op === "screenshot") {
    const result = await postLiveCommand(args, { op: "screenshot" });
    const dataUrl = result.result.dataUrl;
    if (args.out) {
      const match = dataUrl.match(/^data:image\/png;base64,(.+)$/);
      if (!match) throw new Error("live screenshot did not return a PNG data URL");
      writeFileSync(resolve(repoRoot, args.out), Buffer.from(match[1], "base64"));
      say(`wrote ${args.out}`);
    } else if (args.json) {
      say(JSON.stringify(result, null, 2));
    } else {
      say(dataUrl);
    }
    return;
  }

  if (op === "save-state") {
    const result = await postLiveCommand(args, { op: "saveState" });
    const outPath = resolve(repoRoot, args.out || args.liveValues[0] || liveArtifactName("manual-state", "state"));
    mkdirSync(resolve(outPath, ".."), { recursive: true });
    writeFileSync(outPath, Buffer.from(result.result.bytes || []));
    if (args.json) say(JSON.stringify({ ...result, path: rel(outPath) }, null, 2));
    else say(`wrote ${rel(outPath)}`);
    return;
  }

  if (op === "load-state") {
    const statePath = args.liveValues[0] || args.out;
    if (!statePath) throw new Error("live load-state requires a state file path");
    const bytes = Array.from(readFileSync(resolve(repoRoot, statePath)));
    const result = await postLiveCommand(args, { op: "loadState", bytes });
    if (args.json) say(JSON.stringify(result, null, 2));
    else say(`loaded ${statePath}`);
    return;
  }

  if (op === "refresh-map") {
    const result = await postLiveCommand(args, { op: "refreshMap", frames: args.frames });
    if (args.json) say(JSON.stringify(result, null, 2));
    else {
      const refresh = result.result;
      say(`refreshed map ${refresh.map.value} via ${refresh.routine.name} (${refresh.routine.address})`);
      say(`checkpoint: ${refresh.checkpoint}`);
      say(`continued at: ${refresh.continue.name} (${refresh.continue.address})`);
    }
    return;
  }

  if (op === "apply-rom-diff") {
    const result = await postLiveCommand(args, { op: "applyRomDiff", rom: args.rom, debugSymbols: args.debugSymbols });
    if (args.json) say(JSON.stringify(result, null, 2));
    else say(formatApplyRomDiffResult(result.result));
    return;
  }

  throw new Error(`unknown live operation: ${op}`);
}

function headlessCommand(args) {
  const rom = roms[args.rom];
  const romPath = args.noBuild ? resolve(repoRoot, rom.file) : buildRom({ ...args, debugSymbols: true });
  const symPath = resolve(repoRoot, rom.file.replace(/\.[^.]+$/, ".sym"));
  if (!existsSync(romPath)) {
    throw new Error(`${rel(romPath)} does not exist; rerun without --no-build`);
  }
  if (!existsSync(symPath)) {
    throw new Error(`${rel(symPath)} does not exist; rerun without --no-build`);
  }

  const path = args.path || (args.command === "smoke" ? "early-game" : "boot");
  const commandArgs = [
    resolve(repoRoot, "scripts/headless/runner.cjs"),
    "--repo-root",
    repoRoot,
    "--rom",
    romPath,
    "--symbols",
    symPath,
    "--path",
    path,
    "--artifacts",
    resolve(repoRoot, args.artifacts),
    "--max-frames",
    String(args.frames),
  ];
  if (args.json) commandArgs.push("--json");
  for (const assignment of args.preSetSymbols) {
    commandArgs.push("--pre-set-symbol", assignment);
  }
  for (const assignment of args.setSymbols) {
    commandArgs.push("--set-symbol", assignment);
  }
  for (const assignment of args.expectSymbols) {
    commandArgs.push("--expect-symbol", assignment);
  }
  if (args.expectMap) commandArgs.push("--expect-map", args.expectMap);
  if (args.expectCoord) commandArgs.push("--expect-coord", args.expectCoord);
  run(process.execPath, commandArgs);
}

function findPort(host, requested) {
  if (requested) return Promise.resolve(requested);
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.on("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const normalized =
    decoded === "/"
      ? "/web/romhack-preview/index.html"
      : decoded.endsWith("/")
        ? `${decoded}index.html`
        : decoded;
  const candidate = resolve(repoRoot, `.${normalized}`);
  if (candidate !== repoRoot && !candidate.startsWith(repoRoot + sep)) return null;
  return candidate;
}

async function serve(args, romPath = null) {
  const logo = resolvePreviewLogo(args);
  const port = await findPort(args.host, args.port);
  const romName = romPath ? rel(romPath) : roms[args.rom].file;
  const resolvedRomPath = resolve(repoRoot, romName);
  const symPath = resolve(repoRoot, romName.replace(/\.[^.]+$/, ".sym"));
  const romUrl = `/${romName.split(sep).join("/")}`;
  const romhackId = args.romhackId || defaultSaveId(args.title || romName.replace(/\.[^.]+$/, ""));
  const baseUrl = `http://${args.host}:${port}`;
  const previewParams = new URLSearchParams({
    rom: romUrl,
    core: args.core,
    name: args.title || romName.replace(/\.[^.]+$/, ""),
    romhackId,
  });
  if (logo) previewParams.set("logo", logo);
  const previewUrl = `${baseUrl}/web/romhack-preview/?${previewParams.toString()}`;
  const liveSessions = new Map();
  const livePending = new Map();
  let liveCommandId = 0;
  const liveArtifactDir = resolve(repoRoot, "artifacts/live");
  const liveSessionPath = resolve(liveArtifactDir, "session.json");
  const liveAuditPath = resolve(liveArtifactDir, "audit.jsonl");

  function auditLive(event) {
    mkdirSync(liveArtifactDir, { recursive: true });
    appendFileSync(liveAuditPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }

  function liveSessionList() {
    return Array.from(liveSessions.values())
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .map(({ queue, ...session }) => ({ ...session, queued: queue.length }));
  }

  function getActiveLiveSession() {
    const cutoff = Date.now() - 3000;
    return Array.from(liveSessions.values())
      .filter((session) => session.lastSeenMs >= cutoff)
      .sort((a, b) => b.lastSeenMs - a.lastSeenMs)[0] || null;
  }

  function enqueueLiveCommand(command, timeoutMs = 5000) {
    const session = getActiveLiveSession();
    if (!session) throw new Error("no active browser preview session");
    const id = String(++liveCommandId);
    const queued = { id, ...command };
    session.queue.push(queued);
    auditLive({ type: "queued", sessionId: session.sessionId, command: queued });
    return new Promise((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        livePending.delete(id);
        rejectCommand(new Error(`live command timed out: ${command.op}`));
      }, timeoutMs);
      livePending.set(id, {
        sessionId: session.sessionId,
        resolve(value) {
          clearTimeout(timer);
          resolveCommand(value);
        },
        reject(error) {
          clearTimeout(timer);
          rejectCommand(error);
        },
      });
    });
  }

  async function runLiveCommand(payload) {
    if (!existsSync(symPath) && ["readSymbols", "writeSymbols"].includes(payload.op)) {
      throw new Error(`${rel(symPath)} does not exist; rebuild with symbols before symbolic live commands`);
    }
    if (payload.op === "status") {
      return enqueueLiveCommand({ op: "status" });
    }
    if (payload.op === "readSymbols") {
      const symbols = parseSymbolsFile(symPath);
      const requests = Array.isArray(payload.requests)
        ? payload.requests
        : (Array.isArray(payload.names) ? payload.names.map((name) => ({ target: name, offset: 0, length: 1, raw: name })) : []);
      const values = [];
      for (const request of requests) {
        const target = String(request.target || "").trim();
        const offset = Number(request.offset) || 0;
        const length = Math.max(1, Math.min(256, Number(request.length) || 1));
        const directAddress = /^(?:0x[0-9a-f]+|\$[0-9a-f]+|\d+)$/i.test(target) ? parseAddressValue(target) : null;
        const symbol = directAddress === null ? symbols.get(target) : null;
        if (directAddress === null && !symbol) throw new Error(`missing symbol: ${target}`);
        const address = (directAddress ?? symbol.address) + offset;
        if (address < 0 || address + length - 1 > 0xffff) throw new Error(`read out of address range: ${request.raw || target}`);
        const result = await enqueueLiveCommand({ op: "readMem", address, length });
        const bytes = result.bytes.map(parseByteValue);
        values.push({
          name: request.raw || (offset ? `${target}+${hex(offset)}` : target),
          target,
          bank: symbol?.bank ?? null,
          address,
          length,
          bytes,
          value: bytes[0],
          bigEndian: bytesToBigEndian(bytes),
        });
      }
      return { values };
    }
    if (payload.op === "writeSymbols") {
      const symbols = parseSymbolsFile(symPath);
      const assignments = Array.isArray(payload.assignments) ? payload.assignments : [];
      const writes = [];
      for (const assignment of assignments) {
        const symbol = symbols.get(assignment.name);
        if (!symbol) throw new Error(`missing symbol: ${assignment.name}`);
        const bytes = assignment.bytes.map(parseByteValue);
        await enqueueLiveCommand({ op: "writeMem", address: symbol.address, bytes });
        writes.push({ name: assignment.name, bank: symbol.bank, address: symbol.address, bytes });
      }
      return { writes };
    }
    if (payload.op === "press") {
      const button = String(payload.button || "");
      if (!/^(a|b|start|select|up|down|left|right)$/i.test(button)) throw new Error(`invalid button: ${button}`);
      return enqueueLiveCommand({ op: "press", button: button.toLowerCase(), frames: Number(payload.frames) || 8 });
    }
    if (payload.op === "stepFrames") {
      return enqueueLiveCommand({ op: "stepFrames", frames: Number(payload.frames) || 1 });
    }
    if (payload.op === "screenshot") {
      return enqueueLiveCommand({ op: "screenshot" });
    }
    if (payload.op === "saveState") {
      return enqueueLiveCommand({ op: "saveState" }, 10000);
    }
    if (payload.op === "loadState") {
      const bytes = Array.isArray(payload.bytes) ? payload.bytes.map(parseByteValue) : [];
      return enqueueLiveCommand({ op: "loadState", bytes }, 10000);
    }
    if (payload.op === "refreshMap") {
      if (!existsSync(symPath)) {
        throw new Error(`${rel(symPath)} does not exist; rebuild with symbols before live refresh-map`);
      }
      const symbols = parseSymbolsFile(symPath);
      const loadMapData = requireSymbol(symbols, "LoadMapData");
      const overworldLoop = requireSymbol(symbols, "OverworldLoop");
      const scratch = requireSymbol(symbols, "wVermilionDockTileMapBuffer");
      const wCurMap = requireSymbol(symbols, "wCurMap");
      const wIsInBattle = requireSymbol(symbols, "wIsInBattle");
      const wWalkCounter = requireSymbol(symbols, "wWalkCounter");

      const [mapRead, battleRead, walkRead] = await Promise.all([
        enqueueLiveCommand({ op: "readMem", address: wCurMap.address, length: 1 }),
        enqueueLiveCommand({ op: "readMem", address: wIsInBattle.address, length: 1 }),
        enqueueLiveCommand({ op: "readMem", address: wWalkCounter.address, length: 1 }),
      ]);
      const mapValue = mapRead.bytes[0];
      const battleValue = battleRead.bytes[0];
      const walkCounter = walkRead.bytes[0];
      if (mapValue === 0xff) throw new Error("refresh-map requires a loaded overworld map");
      if (battleValue !== 0) throw new Error(`refresh-map is only allowed outside battle, wIsInBattle=${battleValue}`);
      if (walkCounter !== 0) throw new Error(`refresh-map is only allowed while the player is not mid-step, wWalkCounter=${walkCounter}`);

      const checkpoint = await enqueueLiveCommand({ op: "saveState" }, 10000);
      const checkpointPath = resolve(
        liveArtifactDir,
        `refresh-map-${getActiveLiveSession()?.sessionId || "session"}-${new Date().toISOString().replace(/[:.]/g, "-")}.state`,
      );
      writeFileSync(checkpointPath, Buffer.from(checkpoint.bytes || []));
      const result = await enqueueLiveCommand(
        {
          op: "callRoutine",
          label: "LoadMapData",
          routineAddress: loadMapData.address,
          continueAddress: overworldLoop.address,
          scratchAddress: scratch.address,
          maxFrames: Number(payload.frames) || 120,
          postFrames: 4,
        },
        15000,
      );
      auditLive({
        type: "refresh-map",
        checkpoint: rel(checkpointPath),
        map: mapValue,
        routine: "LoadMapData",
        continuedAt: "OverworldLoop",
      });
      return {
        checkpoint: rel(checkpointPath),
        map: { name: "wCurMap", address: hex(wCurMap.address), value: mapValue },
        checks: {
          wIsInBattle: battleValue,
          wWalkCounter: walkCounter,
        },
        routine: { name: "LoadMapData", address: hex(loadMapData.address) },
        continue: { name: "OverworldLoop", address: hex(overworldLoop.address) },
        scratch: { name: "wVermilionDockTileMapBuffer", address: hex(scratch.address) },
        result,
      };
    }
    if (payload.op === "patchRom") {
      return enqueueLiveCommand({
        op: "patchRom",
        bank: Number(payload.bank),
        offset: Number(payload.offset),
        bytes: Array.isArray(payload.bytes) ? payload.bytes.map(parseByteValue) : [],
      });
    }
    if (payload.op === "patchRomRanges") {
      const ranges = Array.isArray(payload.ranges) ? payload.ranges : [];
      return enqueueLiveCommand({
        op: "patchRomRanges",
        ranges: ranges.map((range) => ({
          bank: Number(range.bank),
          offset: Number(range.offset),
          bytes: Array.isArray(range.bytes) ? range.bytes.map(parseByteValue) : [],
        })),
      }, 30000);
    }
    if (payload.op === "replaceRom") {
      const bytes = Array.isArray(payload.bytes) ? payload.bytes.map(parseByteValue) : [];
      return enqueueLiveCommand({ op: "replaceRom", bytes }, 30000);
    }
    if (payload.op === "applyRomDiff") {
      const { report, after } = buildLiveDiff({
        ...args,
        rom: payload.rom || args.rom,
        debugSymbols: Boolean(payload.debugSymbols),
      });
      const activeSession = getActiveLiveSession();
      if (!activeSession) throw new Error("no active browser preview session");
      const baseMismatch = activeSession.romSha1 && activeSession.romSha1 !== report.oldSha1
        ? { liveSha1: activeSession.romSha1, diffBaseSha1: report.oldSha1 }
        : null;
      const replaceRom = shouldReplaceRomForLiveDiff(report, Boolean(baseMismatch));
      const checkpoint = await enqueueLiveCommand({ op: "saveState" }, 10000);
      const checkpointPath = resolve(
        liveArtifactDir,
        `checkpoint-${activeSession.sessionId}-${new Date().toISOString().replace(/[:.]/g, "-")}.state`,
      );
      writeFileSync(checkpointPath, Buffer.from(checkpoint.bytes || []));
      if (replaceRom) {
        const result = await enqueueLiveCommand({ op: "replaceRom", bytes: Array.from(after) }, 30000);
        const needsReload = Array.from(
          new Set(report.ranges.filter((range) => range.risk === "reload-map-required").flatMap((range) => range.sections)),
        );
        auditLive({
          type: "apply-rom-diff",
          strategy: "replace-rom",
          oldSha1: report.oldSha1,
          newSha1: report.newSha1,
          overlaySha1: result.romSha1 || activeSession.romSha1,
          checkpoint: rel(checkpointPath),
          baseMismatch,
          appliedRanges: report.ranges.length,
          skippedRanges: 0,
        });
        return {
          diff: report,
          strategy: "replace-rom",
          applied: [],
          skipped: [],
          bytesApplied: after.length,
          needsReload,
          checkpoint: rel(checkpointPath),
          overlaySha1: result.romSha1 || activeSession.romSha1 || null,
          baseMismatch,
          liveResult: result,
        };
      }
      const allowedRisks = new Set(["safe-rom-data", "reload-map-required"]);
      const applied = [];
      const skipped = [];
      const patches = [];
      for (const range of report.ranges) {
        if (!allowedRisks.has(range.risk)) {
          skipped.push({ ...range, reason: `risk ${range.risk} is not live-applicable` });
          continue;
        }
        const bytes = Array.from(after.subarray(range.fileOffsetStart, range.fileOffsetEnd + 1));
        const cpuAddress = Number.parseInt(range.start, 16);
        patches.push({
          bank: range.bank,
          offset: range.kind === "ROM0" ? cpuAddress : cpuAddress - 0x4000,
          bytes,
        });
        applied.push({ ...range });
      }
      const batchResult = patches.length
        ? await enqueueLiveCommand({ op: "patchRomRanges", ranges: patches }, 30000)
        : null;
      if (batchResult?.ranges) {
        for (let i = 0; i < applied.length; i += 1) {
          applied[i].liveResult = batchResult.ranges[i] || null;
        }
      }
      const needsReload = Array.from(
        new Set(applied.filter((range) => range.risk === "reload-map-required").flatMap((range) => range.sections)),
      );
      auditLive({
        type: "apply-rom-diff",
        oldSha1: report.oldSha1,
        newSha1: report.newSha1,
        overlaySha1: batchResult?.romSha1 || activeSession.romSha1,
        checkpoint: rel(checkpointPath),
        strategy: "patch-rom-ranges",
        appliedRanges: applied.length,
        skippedRanges: skipped.length,
      });
      return {
        diff: report,
        applied,
        skipped,
        bytesApplied: applied.reduce((sum, range) => sum + range.length, 0),
        needsReload,
        checkpoint: rel(checkpointPath),
        strategy: "patch-rom-ranges",
        overlaySha1: batchResult?.romSha1 || activeSession.romSha1 || null,
        liveResult: batchResult,
      };
    }
    throw new Error(`unsupported live op: ${payload.op}`);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", baseUrl);
    if (url.pathname.startsWith("/api/live/")) {
      if (!loopbackRequest(req)) {
        sendText(res, 403, "live API is loopback-only");
        return;
      }
      try {
        if (req.method === "GET" && url.pathname === "/api/live/session") {
          sendJson(res, 200, {
            baseUrl,
            previewUrl,
            rom: romName,
            romhackId,
            sessions: liveSessionList(),
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/live/register") {
          const body = await readJsonRequest(req);
          const sessionId = String(body.sessionId || "");
          if (!isSafeSaveId(sessionId)) throw new Error("invalid session id");
          const now = Date.now();
          const previous = liveSessions.get(sessionId);
          const session = {
            sessionId,
            romhackId: body.romhackId || romhackId,
            rom: body.rom || romUrl,
            romSha1: body.romSha1 || null,
            engine: body.engine || "unknown",
            capabilities: body.capabilities || {},
            connectedAt: previous?.connectedAt || new Date(now).toISOString(),
            lastSeenAt: new Date(now).toISOString(),
            lastSeenMs: now,
            queue: previous?.queue || [],
          };
          liveSessions.set(sessionId, session);
          auditLive({ type: "register", sessionId, engine: session.engine, romhackId: session.romhackId, romSha1: session.romSha1 });
          sendJson(res, 200, { ok: true, sessionId });
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/live/poll") {
          const sessionId = url.searchParams.get("sessionId") || "";
          const session = liveSessions.get(sessionId);
          if (!session) {
            sendJson(res, 404, { error: "unknown live session" });
            return;
          }
          session.lastSeenMs = Date.now();
          session.lastSeenAt = new Date(session.lastSeenMs).toISOString();
          const command = session.queue.shift();
          if (!command) {
            res.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
            res.end();
            return;
          }
          sendJson(res, 200, command);
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/live/respond") {
          const body = await readJsonRequest(req, 2 * 1024 * 1024);
          const pending = livePending.get(String(body.id));
          if (!pending || pending.sessionId !== body.sessionId) {
            sendJson(res, 404, { error: "unknown pending command" });
            return;
          }
          livePending.delete(String(body.id));
          auditLive({ type: "response", sessionId: body.sessionId, id: String(body.id), ok: Boolean(body.ok), error: body.error || null });
          const session = liveSessions.get(body.sessionId);
          if (session && body.ok && body.result?.romSha1) {
            session.romSha1 = body.result.romSha1;
            session.overlaySha1 = body.result.romSha1;
          }
          if (body.ok) pending.resolve(body.result ?? {});
          else pending.reject(new Error(body.error || "live command failed"));
          sendJson(res, 200, { ok: true });
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/live/command") {
          const body = await readJsonRequest(req, 16 * 1024 * 1024);
          const result = await runLiveCommand(body);
          sendJson(res, 200, { ok: true, result });
          return;
        }
        sendText(res, 404, "not found");
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message });
      }
      return;
    }

    const sramRequest = parseSramRequest(req);
    if (sramRequest) {
      if (sramRequest.error) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end(`${sramRequest.error}\n`);
        return;
      }
      if (!loopbackRequest(req)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("SRAM persistence is loopback-only\n");
        return;
      }
      if (req.method === "GET") {
        if (!existsSync(sramRequest.savePath)) {
          res.writeHead(204, { "Cache-Control": "no-store" });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": statSync(sramRequest.savePath).size,
          "Cache-Control": "no-store",
        });
        createReadStream(sramRequest.savePath).pipe(res);
        return;
      }
      if (req.method === "PUT") {
        try {
          const body = await readRequestBody(req, 256 * 1024);
          mkdirSync(resolve(repoRoot, "artifacts", "saves", sramRequest.romhackId), { recursive: true });
          writeFileSync(sramRequest.savePath, body);
          writeFileSync(
            sramRequest.metaPath,
            `${JSON.stringify(
              {
                romhackId: sramRequest.romhackId,
                rom: romName,
                romSha1: existsSync(resolvedRomPath) ? actualSha1(resolvedRomPath) : null,
                ramSize: body.length,
                updatedAt: new Date().toISOString(),
              },
              null,
              2,
            )}\n`,
          );
          res.writeHead(204, { "Cache-Control": "no-store" });
          res.end();
        } catch (error) {
          res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end(`${error.message}\n`);
        }
        return;
      }
      res.writeHead(405, {
        "Allow": "GET, PUT",
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("method not allowed\n");
      return;
    }

    const pathname = safePath(req.url || "/");
    if (!pathname || !existsSync(pathname) || !statSync(pathname).isFile()) {
      res.writeHead(404, {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end("not found\n");
      return;
    }

    res.writeHead(200, {
      "Content-Type": mimeTypes[extname(pathname)] || "application/octet-stream",
      "Content-Length": statSync(pathname).size,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });

    if (req.method === "HEAD") {
      res.end();
    } else {
      createReadStream(pathname).pipe(res);
    }
  });

  await new Promise((resolveListen) => server.listen(port, args.host, resolveListen));
  mkdirSync(liveArtifactDir, { recursive: true });
  writeFileSync(
    liveSessionPath,
    `${JSON.stringify(
      {
        baseUrl,
        previewUrl,
        rom: romName,
        romhackId,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  say(`preview: ${previewUrl}`);
  say("press Ctrl-C to stop");

  process.on("SIGINT", () => {
    server.close(() => {
      say("\nstopped preview server");
      process.exit(0);
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "doctor") doctor();
  if (args.command === "catalog") {
    catalogCommand(args);
    return;
  }
  if (args.command === "map-check") {
    mapCheckCommand(args);
    return;
  }
  if (args.command === "battle-audit") {
    battleAuditCommand(args);
    return;
  }
  if (args.command === "damage-calc") {
    damageCalcCommand(args);
    return;
  }
  if (args.command === "script-graph") {
    scriptGraphCommand(args);
    return;
  }
  if (args.command === "cutscene-audit") {
    cutsceneAuditCommand(args);
    return;
  }
  if (args.command === "build") {
    buildRom(args);
    return;
  }
  if (args.command === "live-diff") {
    liveDiffCommand(args);
    return;
  }
  if (args.command === "live") {
    await liveCommand(args);
    return;
  }
  if (args.command === "headless" || args.command === "smoke") {
    headlessCommand(args);
    return;
  }
  if (args.command === "serve") {
    await serve(args);
    return;
  }
  if (args.command === "preview") {
    const romPath = args.noBuild ? null : buildRom(args);
    await serve(args, romPath);
  }
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exit(1);
});
