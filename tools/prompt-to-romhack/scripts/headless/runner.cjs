#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");

const WATCH_SYMBOLS = ["wCurMap", "wYCoord", "wXCoord", "wJoyIgnore", "wBattleType", "wCurMapScript"];
const PATH_ALIASES = new Map([["early-game", "new-game"]]);
const CPU_TICKS_PER_SECOND = 4194304;
const AUDIO_FRAMES = 4096;
const CGB_COLOR_CURVE = 2;
const EVENT_NEW_FRAME = 1;
const EVENT_AUDIO_BUFFER_FULL = 2;
const EVENT_UNTIL_TICKS = 4;

class HeadlessFailure extends Error {}

function requireCommonJsFile(file) {
  const mod = new Module(file, module.parent);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  mod._compile(fs.readFileSync(file, "utf8"), file);
  return mod.exports;
}

function parseArgs(argv) {
  const args = {
    repoRoot: null,
    rom: null,
    symbols: null,
    path: "boot",
    artifacts: "artifacts/headless",
    maxFrames: 12000,
    preSetSymbol: [],
    setSymbol: [],
    expectSymbol: [],
    expectMap: null,
    expectCoord: null,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo-root") args.repoRoot = argv[++i];
    else if (arg === "--rom") args.rom = argv[++i];
    else if (arg === "--symbols") args.symbols = argv[++i];
    else if (arg === "--path") args.path = argv[++i];
    else if (arg === "--artifacts") args.artifacts = argv[++i];
    else if (arg === "--max-frames") args.maxFrames = Number(argv[++i]);
    else if (arg === "--pre-set-symbol") args.preSetSymbol.push(argv[++i]);
    else if (arg === "--set-symbol") args.setSymbol.push(argv[++i]);
    else if (arg === "--expect-symbol") args.expectSymbol.push(argv[++i]);
    else if (arg === "--expect-map") args.expectMap = argv[++i];
    else if (arg === "--expect-coord") args.expectCoord = argv[++i];
    else if (arg === "--json") args.json = true;
    else throw new HeadlessFailure(`unknown argument: ${arg}`);
  }

  for (const key of ["repoRoot", "rom", "symbols"]) {
    if (!args[key]) throw new HeadlessFailure(`missing required --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  }
  if (!Number.isFinite(args.maxFrames) || args.maxFrames <= 0) {
    throw new HeadlessFailure("--max-frames must be a positive number");
  }
  return args;
}

function parseSymbols(symbolPath) {
  const symbols = new Map();
  for (const rawLine of fs.readFileSync(symbolPath, "utf8").split(/\r?\n/)) {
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

function parseMapConstants(constantsPath) {
  const maps = new Map();
  let value = 0;
  for (const rawLine of fs.readFileSync(constantsPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.split(";", 1)[0].trim();
    if (line.startsWith("const_def")) {
      value = 0;
    } else if (line.startsWith("const_next")) {
      value = Number.parseInt(line.split(/\s+/)[1].replace("$", "0x"), 0);
    } else if (line.startsWith("map_const")) {
      const name = line.split(/\s+/, 2)[1].split(",", 1)[0].trim();
      maps.set(value, name);
      value += 1;
    } else if (line.startsWith("const_skip")) {
      const parts = line.split(/\s+/);
      value += parts.length > 1 ? Number(parts[1]) : 1;
    } else if (line.startsWith("const ")) {
      value += 1;
    }
  }
  return maps;
}

function parseScalar(value, mapValues) {
  const text = value.trim();
  const upper = text.toUpperCase();
  if (mapValues.has(upper)) return mapValues.get(upper);
  if (text.startsWith("$")) return Number.parseInt(text.slice(1), 16);
  return Number.parseInt(text, 0);
}

function parseAssignment(raw, mapValues) {
  if (!raw.includes("=")) throw new HeadlessFailure(`expected SYMBOL=VALUE, got ${JSON.stringify(raw)}`);
  const [rawName, valueText] = raw.split("=", 2);
  const name = rawName.trim();
  if (!name) throw new HeadlessFailure(`missing symbol in assignment ${JSON.stringify(raw)}`);
  const values = valueText.split(",").map((part) => parseScalar(part, mapValues));
  return { name, values };
}

function makeWasmBuffer(module, ptr, size) {
  return new Uint8Array(module.HEAP8.buffer, ptr, size);
}

class BinjgbEmulator {
  constructor(module, romBytes) {
    this.module = module;
    this.frameCount = 0;
    const size = (romBytes.byteLength + 0x7fff) & ~0x7fff;
    this.romDataPtr = this.module._malloc(size);
    this.romBacking = makeWasmBuffer(this.module, this.romDataPtr, size);
    this.romBacking.fill(0);
    this.romBacking.set(romBytes);
    this.e = this.module._emulator_new_simple(this.romDataPtr, size, 44100, AUDIO_FRAMES, CGB_COLOR_CURVE);
    if (this.e === 0) throw new HeadlessFailure("invalid ROM");
    this.joypadPtr = this.module._joypad_new();
    this.module._emulator_set_default_joypad_callback(this.e, this.joypadPtr);
    this.buttonState = new Map();
  }

  stop() {
    if (this.joypadPtr) this.module._joypad_delete(this.joypadPtr);
    if (this.e) this.module._emulator_delete(this.e);
    if (this.romDataPtr) this.module._free(this.romDataPtr);
    this.joypadPtr = 0;
    this.e = 0;
    this.romDataPtr = 0;
  }

  get ticks() {
    return this.module._emulator_get_ticks_f64(this.e);
  }

  runUntil(ticks) {
    while (true) {
      const event = this.module._emulator_run_until_f64(this.e, ticks);
      if (event & EVENT_NEW_FRAME) this.frameCount += 1;
      if (event & EVENT_UNTIL_TICKS) return event;
      if (!(event & (EVENT_NEW_FRAME | EVENT_AUDIO_BUFFER_FULL))) return event;
    }
  }

  tick(frames = 1) {
    for (let i = 0; i < frames; i += 1) {
      this.runUntil(this.ticks + CPU_TICKS_PER_SECOND / 60);
    }
    return 0;
  }

  read8(address) {
    return this.module._emulator_read_mem(this.e, address) & 0xff;
  }

  write8(address, value) {
    this.module._emulator_write_mem(this.e, address, value & 0xff);
  }

  setButton(button, pressed) {
    if (this.buttonState.get(button) === pressed) return;
    this.buttonState.set(button, pressed);
    const setters = {
      up: this.module._set_joyp_up,
      down: this.module._set_joyp_down,
      left: this.module._set_joyp_left,
      right: this.module._set_joyp_right,
      a: this.module._set_joyp_A,
      b: this.module._set_joyp_B,
      start: this.module._set_joyp_start,
      select: this.module._set_joyp_select,
    };
    const setter = setters[button];
    if (!setter) throw new HeadlessFailure(`unknown button: ${button}`);
    setter(this.e, Boolean(pressed));
  }

  saveState() {
    const fileDataPtr = this.module._state_file_data_new(this.e);
    try {
      this.module._emulator_write_state(this.e, fileDataPtr);
      const buffer = makeWasmBuffer(
        this.module,
        this.module._get_file_data_ptr(fileDataPtr),
        this.module._get_file_data_size(fileDataPtr),
      );
      return Buffer.from(buffer);
    } finally {
      this.module._file_data_delete(fileDataPtr);
    }
  }
}

class RunContext {
  constructor({ emulator, symbols, mapNames, mapValues, artifacts, maxFrames }) {
    this.emulator = emulator;
    this.symbols = symbols;
    this.mapNames = mapNames;
    this.mapValues = mapValues;
    this.artifacts = artifacts;
    this.maxFrames = maxFrames;
    this.trace = [];
    this.checkpoints = [];
  }

  get frame() {
    return this.emulator.frameCount;
  }

  record(event, data = {}) {
    this.trace.push({ frame: this.frame, event, ...data });
  }

  symbol(name) {
    const symbol = this.symbols.get(name);
    if (!symbol) throw new HeadlessFailure(`missing symbol: ${name}`);
    return symbol;
  }

  readSymbol(name) {
    return this.emulator.read8(this.symbol(name).address);
  }

  writeSymbol(name, values) {
    const { address } = this.symbol(name);
    values.forEach((value, offset) => {
      if (!Number.isInteger(value) || value < 0 || value > 0xff) {
        throw new HeadlessFailure(`${name} byte value out of range: ${value}`);
      }
      this.emulator.write8(address + offset, value);
    });
    this.record("write-symbol", { symbol: name, values });
  }

  mapValue(name) {
    const value = this.mapValues.get(name.toUpperCase());
    if (value === undefined) throw new HeadlessFailure(`unknown map: ${name}`);
    return value;
  }

  snapshot() {
    const values = {};
    for (const name of WATCH_SYMBOLS) {
      if (this.symbols.has(name)) values[name] = this.readSymbol(name);
    }
    const curMap = values.wCurMap;
    return {
      frame: this.frame,
      map: curMap === undefined ? null : this.mapNames.get(curMap) || `$${curMap.toString(16).padStart(2, "0")}`,
      symbols: values,
    };
  }

  advance(frames) {
    this.record("advance", { frames });
    this.emulator.tick(frames);
  }

  press(button, frames = 8, releaseFrames = 4) {
    this.record("press", { button, frames });
    this.emulator.setButton(button, true);
    this.advance(frames);
    this.emulator.setButton(button, false);
    this.advance(releaseFrames);
  }

  waitForState(label, frames, predicate, step = null) {
    const start = this.frame;
    this.record("wait-state", { label, frames });
    while (this.frame - start < frames) {
      if (predicate()) {
        this.record("state-hit", { label, state: this.snapshot() });
        return;
      }
      if (step) step();
      else this.emulator.tick(1);
    }
    throw new HeadlessFailure(`timed out waiting for ${label} after ${frames} frames`);
  }

  assertSymbol(name, expected) {
    const actual = this.readSymbol(name);
    if (actual !== expected) throw new HeadlessFailure(`expected ${name} == ${expected}, got ${actual}`);
    this.record("assert-symbol", { symbol: name, value: actual });
  }

  assertMap(name) {
    const expected = this.mapValue(name);
    const actual = this.readSymbol("wCurMap");
    if (actual !== expected) {
      const actualName = this.mapNames.get(actual) || `$${actual.toString(16).padStart(2, "0")}`;
      throw new HeadlessFailure(`expected map ${name}, got ${actualName}`);
    }
    this.record("assert-map", { map: name });
  }

  assertCoord(x, y) {
    const actualX = this.readSymbol("wXCoord");
    const actualY = this.readSymbol("wYCoord");
    if (actualX !== x || actualY !== y) {
      throw new HeadlessFailure(`expected coord x=${x} y=${y}, got x=${actualX} y=${actualY}`);
    }
    this.record("assert-coord", { x, y });
  }

  saveState(name) {
    fs.mkdirSync(this.artifacts, { recursive: true });
    const statePath = path.join(this.artifacts, `${name}.state`);
    fs.writeFileSync(statePath, this.emulator.saveState());
    this.checkpoints.push(statePath);
    this.record("save-state", { path: statePath });
    return statePath;
  }
}

function pathBoot(ctx) {
  ctx.record("wait-title", { frames: 900 });
  ctx.advance(Math.min(ctx.maxFrames, 900));
  ctx.saveState("boot");
}

function pathMainMenu(ctx) {
  pathBoot(ctx);
  ctx.advance(10);
  ctx.press("start", 10);
  ctx.advance(90);
  ctx.saveState("main-menu");
}

function pathNewGame(ctx) {
  pathBoot(ctx);
  ctx.advance(10);
  ctx.press("start", 10);
  ctx.advance(90);
  ctx.press("a", 10);
  const presses = { count: 0 };
  const bedroom = ctx.mapValue("REDS_HOUSE_2F");

  const driveIntro = () => {
    presses.count += 1;
    ctx.press("a", 6);
    if (presses.count % 8 === 0) {
      ctx.press("down", 6);
      ctx.press("a", 6);
    }
    if (presses.count % 27 === 0) ctx.press("start", 6);
  };

  const bedroomControlReached = () =>
    ctx.readSymbol("wCurMap") === bedroom &&
    ctx.readSymbol("wXCoord") === 3 &&
    ctx.readSymbol("wYCoord") === 7 &&
    ctx.readSymbol("wJoyIgnore") === 0;

  ctx.waitForState("controllable REDS_HOUSE_2F bedroom", ctx.maxFrames, bedroomControlReached, driveIntro);
  ctx.assertMap("REDS_HOUSE_2F");
  ctx.assertCoord(3, 7);
  ctx.saveState("new-game");
}

function walk(ctx, button, steps, frames = 20) {
  for (let i = 0; i < steps; i += 1) ctx.press(button, frames, 4);
}

function pathPalletTown(ctx) {
  pathNewGame(ctx);
  walk(ctx, "right", 2);
  walk(ctx, "up", 5);
  walk(ctx, "right", 2);
  walk(ctx, "down", 6);
  walk(ctx, "left", 4);
  walk(ctx, "down", 1);

  const palletTown = ctx.mapValue("PALLET_TOWN");
  const palletTownLoaded = () =>
    ctx.readSymbol("wCurMap") === palletTown &&
    ctx.readSymbol("wXCoord") === 5 &&
    ctx.readSymbol("wYCoord") === 6 &&
    ctx.readSymbol("wJoyIgnore") === 0;

  ctx.waitForState("PALLET_TOWN outside Red's house", 1000, palletTownLoaded);
  ctx.assertMap("PALLET_TOWN");
  ctx.assertCoord(5, 6);
  ctx.saveState("pallet-town");
}

const PATHS = new Map([
  ["boot", pathBoot],
  ["main-menu", pathMainMenu],
  ["new-game", pathNewGame],
  ["pallet-town", pathPalletTown],
]);

async function run(args) {
  const repoRoot = path.resolve(args.repoRoot);
  const requestedPath = PATH_ALIASES.get(args.path) || args.path;
  const pathFunction = PATHS.get(requestedPath);
  if (!pathFunction) {
    throw new HeadlessFailure(`unknown path ${JSON.stringify(args.path)}; expected one of ${Array.from(PATHS.keys()).sort().join(", ")}`);
  }

  const symbols = parseSymbols(path.resolve(args.symbols));
  const mapNames = parseMapConstants(path.join(repoRoot, "constants/map_constants.asm"));
  const mapValues = new Map(Array.from(mapNames.entries()).map(([value, name]) => [name, value]));
  const artifacts = path.resolve(args.artifacts);
  const start = Date.now();
  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), "pokered-headless-"));
  const tempRom = path.join(tmpdir, path.basename(args.rom));
  fs.copyFileSync(path.resolve(args.rom), tempRom);

  const Binjgb = requireCommonJsFile(path.join(repoRoot, "web/romhack-preview/vendor/binjgb.js"));
  const module = await Binjgb({
    wasmBinary: fs.readFileSync(path.join(repoRoot, "web/romhack-preview/vendor/binjgb.wasm")),
    print() {},
    printErr() {},
  });
  const emulator = new BinjgbEmulator(module, fs.readFileSync(tempRom));
  const ctx = new RunContext({
    emulator,
    symbols,
    mapNames,
    mapValues,
    artifacts,
    maxFrames: args.maxFrames,
  });

  let status = "passed";
  let error = null;
  let finalState = null;
  try {
    for (const assignment of args.preSetSymbol) {
      const { name, values } = parseAssignment(assignment, mapValues);
      ctx.writeSymbol(name, values);
    }
    pathFunction(ctx);
    for (const assignment of args.setSymbol) {
      const { name, values } = parseAssignment(assignment, mapValues);
      ctx.writeSymbol(name, values);
    }
    if (args.setSymbol.length) ctx.saveState(`${requestedPath}-patched`);
    if (args.expectMap) ctx.assertMap(args.expectMap);
    if (args.expectCoord) {
      const [xText, yText] = args.expectCoord.split(",", 2);
      ctx.assertCoord(Number.parseInt(xText, 0), Number.parseInt(yText, 0));
    }
    for (const assignment of args.expectSymbol) {
      const { name, values } = parseAssignment(assignment, mapValues);
      if (values.length !== 1) throw new HeadlessFailure("--expect-symbol accepts one byte value");
      ctx.assertSymbol(name, values[0]);
    }
  } catch (exc) {
    status = "failed";
    error = exc instanceof Error ? exc.message : String(exc);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, `${requestedPath}-fail.state`), emulator.saveState());
  } finally {
    finalState = ctx.snapshot();
    ctx.record("stop", { status });
    emulator.stop();
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }

  const result = {
    status,
    path: requestedPath,
    requestedPath: args.path,
    elapsedSeconds: Math.round(((Date.now() - start) / 1000) * 1000) / 1000,
    state: finalState,
    checkpoints: ctx.checkpoints,
    trace: ctx.trace,
    error,
  };
  fs.mkdirSync(artifacts, { recursive: true });
  const tracePath = path.join(artifacts, `${requestedPath}-trace.json`);
  fs.writeFileSync(tracePath, `${JSON.stringify(result, null, 2)}\n`);
  result.tracePath = tracePath;
  if (status !== "passed") throw new HeadlessFailure(JSON.stringify(result));
  return result;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
    const result = await run(args);
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const state = result.state;
      const coord = state.symbols;
      console.log(
        `headless: passed ${result.path} at frame ${state.frame} map=${state.map} ` +
          `x=${coord.wXCoord} y=${coord.wYCoord} trace=${result.tracePath}`,
      );
    }
    return 0;
  } catch (exc) {
    const message = exc instanceof Error ? exc.message : String(exc);
    let result = null;
    try {
      result = JSON.parse(message);
    } catch {
      console.error(`headless: failed (${message})`);
      return 2;
    }
    if (args?.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.error(`headless: failed ${result.path} at frame ${result.state.frame}`);
      console.error(`error: ${result.error}`);
      console.error(`trace: ${result.tracePath}`);
    }
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
