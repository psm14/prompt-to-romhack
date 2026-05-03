"use strict";

const params = new URLSearchParams(window.location.search);
const rom = params.get("rom") || "/pokered.gbc";
const name = params.get("name") || rom.split("/").pop()?.replace(/\.[^.]+$/, "") || "pokered";
const logo = params.get("logo");
const romhackId = params.get("romhackId") || name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-") || "pokered";
const sramEndpoint = `/api/sram/${encodeURIComponent(romhackId)}`;
const colorization = params.get("colorization") || "GBC";
const toast = document.getElementById("toast");
const debugStatus = document.getElementById("debug-status");
const gamepadStatus = document.getElementById("gamepad-status");
const inputStatus = document.getElementById("input-status");
const paletteLabel = document.getElementById("palette-label");
const nativeGetGamepads = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : null;
const inputSourceNames = ["keyboard", "touch", "gamepad", "live"];
const inputSources = new Map(inputSourceNames.map((source) => [source, new Map()]));
const buttonNames = ["a", "b", "select", "start", "up", "down", "left", "right"];
let toastTimer = null;
let emulator = null;
let sramSavePromise = Promise.resolve();
let sramSaveTimer = null;
let sramPollTimer = null;
let livePollTimer = null;
let loadedRomSha1 = null;
const liveSessionId = `${romhackId}-${Math.random().toString(36).slice(2, 10)}`;

const SCREEN_WIDTH = 160;
const SCREEN_HEIGHT = 144;
const CPU_TICKS_PER_SECOND = 4194304;
const AUDIO_FRAMES = 4096;
const AUDIO_LATENCY_SEC = 0.1;
const MAX_UPDATE_SEC = 5 / 60;
const CGB_COLOR_CURVE = 2;
const EVENT_NEW_FRAME = 1;
const EVENT_AUDIO_BUFFER_FULL = 2;
const EVENT_UNTIL_TICKS = 4;
const SRAM_SAVE_DEBOUNCE_MS = 750;
const SRAM_POLL_MS = 1000;

function detectMobileLayout() {
  const override = params.get("layout");
  if (override === "mobile") return true;
  if (override === "desktop") return false;

  if (navigator.userAgentData && typeof navigator.userAgentData.mobile === "boolean") {
    return navigator.userAgentData.mobile;
  }

  const ua = navigator.userAgent || "";
  const uaLooksMobile = /Android|iPhone|iPad|iPod|Mobile|Windows Phone|BlackBerry|Silk|Kindle/i.test(ua);
  const hasTouch = navigator.maxTouchPoints > 1;
  const smallestScreenSide = Math.min(screen.width || window.innerWidth, screen.height || window.innerHeight);
  const tabletOrPhoneSized = smallestScreenSide <= 900;
  return uaLooksMobile || (hasTouch && tabletOrPhoneSized);
}

function syncMobileMode() {
  document.documentElement.classList.toggle("mobile-preview", detectMobileLayout());
}

function hex16(value) {
  return `0x${(value & 0xffff).toString(16).padStart(4, "0")}`;
}

async function sha1Hex(buffer) {
  if (!crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-1", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function openSramDb() {
  if (!("indexedDB" in window)) return Promise.resolve(null);
  return new Promise((resolveDb) => {
    const request = indexedDB.open("prompt-to-romhack-preview", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("sram", { keyPath: "id" });
    };
    request.onsuccess = () => resolveDb(request.result);
    request.onerror = () => resolveDb(null);
    request.onblocked = () => resolveDb(null);
  });
}

async function withSramStore(mode, callback) {
  const db = await openSramDb();
  if (!db) return null;
  return new Promise((resolveStore) => {
    const tx = db.transaction("sram", mode);
    const store = tx.objectStore("sram");
    const result = callback(store, resolveStore);
    tx.oncomplete = () => resolveStore(result ?? null);
    tx.onerror = () => resolveStore(null);
    tx.onabort = () => resolveStore(null);
  }).finally(() => db.close());
}

async function loadLocalSram() {
  return withSramStore("readonly", (store, resolveStore) => {
    const request = store.get(romhackId);
    request.onsuccess = () => resolveStore(request.result?.bytes || null);
    request.onerror = () => resolveStore(null);
  });
}

async function saveLocalSram(bytes) {
  await withSramStore("readwrite", (store) => {
    store.put({
      id: romhackId,
      bytes,
      updatedAt: new Date().toISOString(),
    });
  });
}

async function loadServerSram() {
  try {
    const response = await fetch(sramEndpoint, { cache: "no-store" });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    console.warn("SRAM server load failed", error);
    return null;
  }
}

async function saveServerSram(bytes) {
  const response = await fetch(sramEndpoint, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

async function loadPersistedSram() {
  const serverBytes = await loadServerSram();
  const localBytes = serverBytes || (await loadLocalSram());
  if (!localBytes) return null;

  try {
    emulator.loadExtRam(localBytes);
  } catch (error) {
    return `SRAM ignored: ${error.message}`;
  }

  if (serverBytes) {
    await saveLocalSram(serverBytes);
    return "loaded SRAM from server";
  } else {
    scheduleSramSave(0);
    return "loaded SRAM from browser storage";
  }
}

function scheduleSramSave(delay = SRAM_SAVE_DEBOUNCE_MS) {
  if (!emulator) return;
  if (sramSaveTimer !== null) window.clearTimeout(sramSaveTimer);
  sramSaveTimer = window.setTimeout(() => {
    sramSaveTimer = null;
    sramSavePromise = sramSavePromise.then(saveSramNow, saveSramNow);
  }, delay);
}

async function saveSramNow() {
  if (!emulator) return;
  const bytes = emulator.saveExtRam();
  await saveLocalSram(bytes);
  try {
    await saveServerSram(bytes);
    setDebugStatus("SRAM saved");
  } catch (error) {
    console.warn("SRAM server save failed", error);
    setDebugStatus("SRAM saved in browser storage");
  }
}

function startSramPersistence() {
  if (sramPollTimer !== null) window.clearInterval(sramPollTimer);
  sramPollTimer = window.setInterval(() => {
    if (emulator?.wasExtRamUpdated()) scheduleSramSave();
  }, SRAM_POLL_MS);
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function executeLiveCommand(command) {
  if (!window.promptToRomhackEmulator) throw new Error("live emulator API is not ready");
  if (command.op === "status") {
    return window.promptToRomhackEmulator.status();
  }
  if (command.op === "readMem") {
    const address = Number(command.address);
    const length = Math.max(1, Number(command.length) || 1);
    return {
      address,
      bytes: Array.from({ length }, (_, offset) => window.promptToRomhackEmulator.read8(address + offset)),
    };
  }
  if (command.op === "writeMem") {
    const address = Number(command.address);
    const bytes = Array.isArray(command.bytes) ? command.bytes : [];
    bytes.forEach((byte, offset) => window.promptToRomhackEmulator.write8(address + offset, byte));
    return { address, length: bytes.length };
  }
  if (command.op === "press") {
    const frames = Math.max(1, Number(command.frames) || 8);
    return window.promptToRomhackEmulator.press(command.button, frames);
  }
  if (command.op === "stepFrames") {
    const frames = Math.max(1, Number(command.frames) || 1);
    return window.promptToRomhackEmulator.stepFrames(frames);
  }
  if (command.op === "callRoutine") {
    return window.promptToRomhackEmulator.callRoutine({
      routineAddress: command.routineAddress,
      continueAddress: command.continueAddress,
      scratchAddress: command.scratchAddress,
      maxFrames: command.maxFrames,
      postFrames: command.postFrames,
      label: command.label,
    });
  }
  if (command.op === "screenshot") {
    return { dataUrl: window.promptToRomhackEmulator.screenshotDataUrl() };
  }
  if (command.op === "saveState") {
    return { bytes: window.promptToRomhackEmulator.saveState() };
  }
  if (command.op === "loadState") {
    const bytes = Array.isArray(command.bytes) ? command.bytes : [];
    window.promptToRomhackEmulator.loadState(bytes);
    return window.promptToRomhackEmulator.status();
  }
  if (command.op === "patchRom") {
    const result = window.promptToRomhackEmulator.patchRom(command.bank, command.offset, command.bytes || []);
    loadedRomSha1 = await sha1Hex(window.promptToRomhackEmulator.romBytes());
    setDebugStatus(`ROM overlay patched sha1=${loadedRomSha1?.slice(0, 8) || "unknown"}`);
    return { ...result, romSha1: loadedRomSha1 };
  }
  if (command.op === "patchRomRanges") {
    const result = window.promptToRomhackEmulator.patchRomRanges(command.ranges || []);
    loadedRomSha1 = await sha1Hex(window.promptToRomhackEmulator.romBytes());
    setDebugStatus(`ROM overlay patched ${result.count} ranges sha1=${loadedRomSha1?.slice(0, 8) || "unknown"}`);
    return { ...result, romSha1: loadedRomSha1 };
  }
  if (command.op === "replaceRom") {
    const result = window.promptToRomhackEmulator.replaceRom(command.bytes || []);
    loadedRomSha1 = await sha1Hex(window.promptToRomhackEmulator.romBytes());
    setDebugStatus(`ROM overlay replaced sha1=${loadedRomSha1?.slice(0, 8) || "unknown"}`);
    return { ...result, romSha1: loadedRomSha1 };
  }
  throw new Error(`unsupported live command: ${command.op}`);
}

async function registerLiveSession() {
  await postJson("/api/live/register", {
    sessionId: liveSessionId,
    romhackId,
    rom,
    romSha1: loadedRomSha1,
    engine: window.promptToRomhackEmulator?.engine || "binjgb",
    capabilities: window.promptToRomhackEmulator?.capabilities || {},
  });
}

async function pollLiveSession() {
  try {
    const response = await fetch(`/api/live/poll?sessionId=${encodeURIComponent(liveSessionId)}`, { cache: "no-store" });
    if (response.status === 204) return;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const command = await response.json();
    try {
      const result = await executeLiveCommand(command);
      await postJson("/api/live/respond", {
        sessionId: liveSessionId,
        id: command.id,
        ok: true,
        result,
      });
    } catch (error) {
      await postJson("/api/live/respond", {
        sessionId: liveSessionId,
        id: command.id,
        ok: false,
        error: error.message,
      });
    }
  } catch (error) {
    console.warn("live poll failed", error);
  } finally {
    livePollTimer = window.setTimeout(pollLiveSession, 120);
  }
}

async function startLiveRendezvous() {
  try {
    await registerLiveSession();
    if (livePollTimer !== null) window.clearTimeout(livePollTimer);
    livePollTimer = window.setTimeout(pollLiveSession, 0);
  } catch (error) {
    console.warn("live registration failed", error);
  }
}

function toTitle(value) {
  return value
    .replace(/[-_]+/g, " ")
    .replace(/\bgbc?\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase()) || "ROM Hack Preview";
}

function renderLogo(rawTitle, logoUrl) {
  const title = toTitle(rawTitle);
  const stage = document.getElementById("logo-stage");
  document.title = `${title} preview`;
  const fallback = document.createElement("div");
  fallback.className = "fallback-logo";
  fallback.textContent = title;

  if (!logoUrl) {
    stage.prepend(fallback);
    return;
  }

  const image = document.createElement("img");
  image.id = "title-logo";
  image.src = logoUrl;
  image.alt = `${title} logo`;
  image.decoding = "async";
  image.addEventListener("error", () => {
    image.replaceWith(fallback);
  });
  stage.prepend(image);
}

function setDebugStatus(message, isError = false) {
  debugStatus.textContent = message;
  debugStatus.className = isError ? "error" : "";
}

function showToast(message, isError = false, sticky = false) {
  toast.textContent = message;
  toast.className = isError ? "visible error" : "visible";
  window.clearTimeout(toastTimer);
  if (!sticky) {
    toastTimer = window.setTimeout(() => {
      toast.className = isError ? "error" : "";
    }, 1600);
  }
}

function fail(message) {
  setDebugStatus(message, true);
  showToast(message, true, true);
}

function getNativePads() {
  return nativeGetGamepads ? Array.from(nativeGetGamepads()).filter(Boolean) : [];
}

function updateGamepadStatus(eventLabel) {
  if (!nativeGetGamepads) {
    gamepadStatus.textContent = "gamepad: API unavailable";
    return;
  }

  const pads = getNativePads();
  if (!pads.length) {
    gamepadStatus.textContent = eventLabel || "gamepad: none detected";
    return;
  }

  const pad = pads[0];
  const pressed = pad.buttons
    .map((button, index) => (button.pressed ? index : null))
    .filter((index) => index !== null);
  const axes = pad.axes
    .map((axis, index) => (Math.abs(axis) > 0.25 ? `${index}:${axis.toFixed(2)}` : null))
    .filter(Boolean);
  const live = [pressed.length ? `buttons ${pressed.join(",")}` : "", axes.length ? `axes ${axes.join(",")}` : ""]
    .filter(Boolean)
    .join(" ");
  gamepadStatus.textContent = `gamepad: ${pad.id}${live ? `, ${live}` : ""}`;
}

function updateInputStatus() {
  const activeSources = inputSourceNames
    .map((sourceName) => {
      const source = inputSources.get(sourceName);
      const pressed = buttonNames.filter((name) => source?.get(name));
      return pressed.length ? `${sourceName} ${pressed.join("+")}` : "";
    })
    .filter(Boolean);
  inputStatus.textContent = activeSources.length ? `input: ${activeSources.join(" | ")}` : "input: idle";
}

function makeWasmBuffer(module, ptr, size) {
  return new Uint8Array(module.HEAP8.buffer, ptr, size);
}

class PreviewAudio {
  constructor(module, e) {
    this.started = false;
    this.module = module;
    this.buffer = makeWasmBuffer(
      this.module,
      this.module._get_audio_buffer_ptr(e),
      this.module._get_audio_buffer_capacity(e),
    );
    this.startSec = 0;
    this.boundStartPlayback = this.startPlayback.bind(this);
    window.addEventListener("keydown", this.boundStartPlayback, true);
    window.addEventListener("click", this.boundStartPlayback, true);
    window.addEventListener("touchend", this.boundStartPlayback, true);
  }

  static context() {
    if (!PreviewAudio.ctx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      PreviewAudio.ctx = AudioContext ? new AudioContext() : null;
    }
    return PreviewAudio.ctx;
  }

  startPlayback() {
    const ctx = PreviewAudio.context();
    if (!ctx) return;
    window.removeEventListener("touchend", this.boundStartPlayback, true);
    window.removeEventListener("keydown", this.boundStartPlayback, true);
    window.removeEventListener("click", this.boundStartPlayback, true);
    this.started = true;
    ctx.resume();
  }

  pushBuffer() {
    const ctx = PreviewAudio.context();
    if (!this.started || !ctx) return;
    const nowSec = ctx.currentTime;
    const nowPlusLatency = nowSec + AUDIO_LATENCY_SEC;
    this.startSec = this.startSec || nowPlusLatency;
    if (this.startSec < nowSec) this.startSec = nowPlusLatency;

    const buffer = ctx.createBuffer(2, AUDIO_FRAMES, ctx.sampleRate);
    const channel0 = buffer.getChannelData(0);
    const channel1 = buffer.getChannelData(1);
    for (let i = 0; i < AUDIO_FRAMES; i += 1) {
      channel0[i] = this.buffer[2 * i] / 255;
      channel1[i] = this.buffer[2 * i + 1] / 255;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(this.startSec);
    this.startSec += AUDIO_FRAMES / ctx.sampleRate;
  }

  pause() {
    PreviewAudio.context()?.suspend();
  }

  resume() {
    if (this.started) PreviewAudio.context()?.resume();
  }
}

class PreviewVideo {
  constructor(module, e, canvas) {
    this.module = module;
    this.canvas = canvas;
    this.context = canvas.getContext("2d", { alpha: false });
    this.imageData = this.context.createImageData(SCREEN_WIDTH, SCREEN_HEIGHT);
    this.buffer = makeWasmBuffer(
      this.module,
      this.module._get_frame_buffer_ptr(e),
      this.module._get_frame_buffer_size(e),
    );
  }

  uploadTexture() {
    this.imageData.data.set(this.buffer.subarray(0, SCREEN_WIDTH * SCREEN_HEIGHT * 4));
  }

  renderTexture() {
    this.context.putImageData(this.imageData, 0, 0);
  }
}

class CodexGameBoy {
  constructor(module, romBuffer, canvas) {
    this.module = module;
    this.canvas = canvas;
    this.romBytes = new Uint8Array(romBuffer);
    const size = (romBuffer.byteLength + 0x7fff) & ~0x7fff;
    this.romDataPtr = this.module._malloc(size);
    this.romBacking = makeWasmBuffer(this.module, this.romDataPtr, size);
    this.romBacking.fill(0);
    this.romBacking.set(this.romBytes);

    const sampleRate = PreviewAudio.context()?.sampleRate || 44100;
    this.e = this.module._emulator_new_simple(this.romDataPtr, size, sampleRate, AUDIO_FRAMES, CGB_COLOR_CURVE);
    if (this.e === 0) throw new Error("invalid ROM");

    this.joypadPtr = this.module._joypad_new();
    this.module._emulator_set_default_joypad_callback(this.e, this.joypadPtr);
    this.audio = new PreviewAudio(module, this.e);
    this.video = new PreviewVideo(module, this.e, canvas);
    this.lastRafSec = 0;
    this.leftoverTicks = 0;
    this.rafCancelToken = null;
    this.buttonState = new Map();
  }

  destroy() {
    if (this.rafCancelToken !== null) cancelAnimationFrame(this.rafCancelToken);
    this.module._joypad_delete(this.joypadPtr);
    this.module._emulator_delete(this.e);
    this.module._free(this.romDataPtr);
  }

  get ticks() {
    return this.module._emulator_get_ticks_f64(this.e);
  }

  run() {
    this.rafCancelToken = requestAnimationFrame(this.rafCallback.bind(this));
  }

  runUntil(ticks) {
    let lastEvent = 0;
    while (true) {
      const event = this.module._emulator_run_until_f64(this.e, ticks);
      lastEvent = event;
      if (event & EVENT_NEW_FRAME) this.video.uploadTexture();
      if (event & EVENT_AUDIO_BUFFER_FULL) this.audio.pushBuffer();
      if (event & EVENT_UNTIL_TICKS) break;
      if (!(event & (EVENT_NEW_FRAME | EVENT_AUDIO_BUFFER_FULL))) break;
    }
    return lastEvent;
  }

  stepFrames(frames) {
    const frameCount = Math.max(1, Math.min(600, Number(frames) || 1));
    this.runUntil(this.ticks + frameCount * (CPU_TICKS_PER_SECOND / 60));
    this.video.renderTexture();
    return {
      frames: frameCount,
      ticks: this.ticks,
    };
  }

  rafCallback(startMs) {
    this.rafCancelToken = requestAnimationFrame(this.rafCallback.bind(this));
    const startSec = startMs / 1000;
    const deltaSec = Math.max(startSec - (this.lastRafSec || startSec), 0);
    const deltaTicks = Math.min(deltaSec, MAX_UPDATE_SEC) * CPU_TICKS_PER_SECOND;
    const runUntilTicks = this.ticks + deltaTicks - this.leftoverTicks;
    this.runUntil(runUntilTicks);
    this.leftoverTicks = (this.ticks - runUntilTicks) | 0;
    this.lastRafSec = startSec;
    this.video.renderTexture();
  }

  setButton(name, pressed) {
    if (this.buttonState.get(name) === pressed) return;
    this.buttonState.set(name, pressed);
    const set = Boolean(pressed);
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
    setters[name]?.(this.e, set);
  }

  read8(address) {
    return this.module._emulator_read_mem(this.e, address) & 0xff;
  }

  write8(address, value) {
    this.module._emulator_write_mem(this.e, address, value & 0xff);
  }

  patchRom(bank, offset, bytes) {
    const patchBytes = Uint8Array.from(bytes);
    if (!Number.isInteger(bank) || bank < 0) throw new Error(`invalid ROM bank: ${bank}`);
    if (!Number.isInteger(offset) || offset < 0) throw new Error(`invalid ROM offset: ${offset}`);
    const fileOffset = bank === 0 ? offset : bank * 0x4000 + offset;
    if (fileOffset + patchBytes.length > this.romBytes.length) {
      throw new Error(`ROM patch out of bounds at ${fileOffset} length ${patchBytes.length}`);
    }
    this.romBacking.set(patchBytes, fileOffset);
    this.romBytes.set(patchBytes, fileOffset);
    return {
      fileOffset,
      length: patchBytes.length,
      liveEffect: "backing-store-updated; current core may require reload support for already-decoded cartridge data",
    };
  }

  patchRomRanges(ranges) {
    const results = [];
    let totalBytes = 0;
    for (const range of ranges) {
      const result = this.patchRom(Number(range.bank), Number(range.offset), range.bytes || []);
      results.push(result);
      totalBytes += result.length;
    }
    return {
      count: results.length,
      bytes: totalBytes,
      ranges: results,
      liveEffect: "backing-store-updated in one batch; current core may require reload support for already-decoded cartridge data",
    };
  }

  replaceRom(bytes) {
    const nextRom = Uint8Array.from(bytes);
    if (nextRom.length !== this.romBytes.length) {
      throw new Error(`replacement ROM size mismatch: got ${nextRom.length}, expected ${this.romBytes.length}`);
    }
    this.romBacking.fill(0);
    this.romBacking.set(nextRom);
    this.romBytes = nextRom;
    return {
      length: nextRom.length,
      liveEffect: "full backing-store replaced; current core may require reload support for already-decoded cartridge data",
    };
  }

  callRoutine({
    routineAddress,
    continueAddress,
    scratchAddress = 0xcc5b,
    maxFrames = 120,
    postFrames = 4,
    label = "routine",
  }) {
    const routine = Number(routineAddress);
    const continuation = Number(continueAddress);
    const scratch = Number(scratchAddress);
    const frameLimit = Math.max(1, Math.min(600, Number(maxFrames) || 120));
    if (!Number.isInteger(routine) || routine < 0 || routine > 0x3fff) {
      throw new Error(`only ROM0 routines can be called safely, got ${routineAddress}`);
    }
    if (!Number.isInteger(continuation) || continuation < 0 || continuation > 0xffff) {
      throw new Error(`invalid continuation address: ${continueAddress}`);
    }
    if (!Number.isInteger(scratch) || scratch < 0xc000 || scratch > 0xdffa) {
      throw new Error(`scratch address must be in WRAM, got ${scratchAddress}`);
    }

    const checkpoint = this.saveState();
    const oldScratch = Array.from({ length: 6 }, (_, offset) => this.read8(scratch + offset));
    const sentinelAddress = scratch + 3;
    const trampoline = [
      0xcd,
      routine & 0xff,
      routine >> 8,
      0x18,
      0xfe,
      0x00,
    ];
    const previousPc = this.module._emulator_get_PC(this.e) & 0xffff;
    let reachedContinuation = false;

    try {
      trampoline.forEach((byte, offset) => this.write8(scratch + offset, byte));
      this.module._emulator_set_PC(this.e, scratch);
      const stopTicks = this.ticks + frameLimit * (CPU_TICKS_PER_SECOND / 60);
      while (this.ticks < stopTicks) {
        const event = this.runUntil(Math.min(stopTicks, this.ticks + CPU_TICKS_PER_SECOND / 60));
        const pc = this.module._emulator_get_PC(this.e) & 0xffff;
        if (pc === sentinelAddress) {
          reachedContinuation = true;
          this.module._emulator_set_PC(this.e, continuation);
          break;
        }
        if (!(event & (EVENT_NEW_FRAME | EVENT_AUDIO_BUFFER_FULL | EVENT_UNTIL_TICKS))) {
          if (pc === sentinelAddress) {
            reachedContinuation = true;
            this.module._emulator_set_PC(this.e, continuation);
          }
          break;
        }
      }
    } finally {
      oldScratch.forEach((byte, offset) => this.write8(scratch + offset, byte));
    }

    if (!reachedContinuation) {
      this.loadState(checkpoint);
      throw new Error(`${label} did not return to ${hex16(continuation)} within ${frameLimit} frames; state restored`);
    }

    this.stepFrames(postFrames);
    this.video.uploadTexture();
    this.video.renderTexture();
    return {
      label,
      routineAddress: hex16(routine),
      continueAddress: hex16(continuation),
      previousPc: hex16(previousPc),
      scratchAddress: hex16(scratch),
      sentinelAddress: hex16(sentinelAddress),
      framesBudgeted: frameLimit,
      ticks: this.ticks,
    };
  }

  status() {
    return {
      ticks: this.ticks,
      romSha1: loadedRomSha1,
      buttons: Object.fromEntries(this.buttonState),
    };
  }

  romBytes() {
    return this.romBytes;
  }

  saveState() {
    return this.withNewFileData(this.module._state_file_data_new(this.e), (fileDataPtr, buffer) => {
      this.module._emulator_write_state(this.e, fileDataPtr);
      return new Uint8Array(buffer);
    });
  }

  loadState(bytes) {
    this.withNewFileData(this.module._state_file_data_new(this.e), (fileDataPtr, buffer) => {
      if (buffer.byteLength !== bytes.byteLength) throw new Error("save state size mismatch");
      buffer.set(bytes);
      this.module._emulator_read_state(this.e, fileDataPtr);
    });
  }

  saveExtRam() {
    return this.withNewFileData(this.module._ext_ram_file_data_new(this.e), (fileDataPtr, buffer) => {
      this.module._emulator_write_ext_ram(this.e, fileDataPtr);
      return new Uint8Array(buffer);
    });
  }

  loadExtRam(bytes) {
    this.withNewFileData(this.module._ext_ram_file_data_new(this.e), (fileDataPtr, buffer) => {
      if (buffer.byteLength !== bytes.byteLength) {
        throw new Error(`SRAM size mismatch: expected ${buffer.byteLength}, got ${bytes.byteLength}`);
      }
      buffer.set(bytes);
      this.module._emulator_read_ext_ram(this.e, fileDataPtr);
    });
  }

  wasExtRamUpdated() {
    return Boolean(this.module._emulator_was_ext_ram_updated(this.e));
  }

  withNewFileData(fileDataPtr, callback) {
    const buffer = makeWasmBuffer(
      this.module,
      this.module._get_file_data_ptr(fileDataPtr),
      this.module._get_file_data_size(fileDataPtr),
    );
    const result = callback(fileDataPtr, buffer);
    this.module._file_data_delete(fileDataPtr);
    return result;
  }
}

const keyboardButtons = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  KeyZ: "b",
  KeyX: "a",
  Enter: "start",
  ShiftLeft: "select",
  ShiftRight: "select",
};

function setButton(name, pressed) {
  emulator?.setButton(name, pressed);
}

function isButtonPressed(name) {
  for (const source of inputSources.values()) {
    if (source.get(name)) return true;
  }
  return false;
}

function setSourceButton(sourceName, name, pressed) {
  if (!buttonNames.includes(name)) return;
  const source = inputSources.get(sourceName);
  if (!source) return;
  const wasPressed = source.get(name) === true;
  if (Boolean(pressed) === wasPressed) return;
  if (pressed) {
    source.set(name, true);
  } else {
    source.delete(name);
  }
  setButton(name, isButtonPressed(name));
  updateInputStatus();
}

function clearInputSource(sourceName) {
  const source = inputSources.get(sourceName);
  if (!source || !source.size) return;
  const changed = Array.from(source.keys());
  source.clear();
  for (const name of changed) {
    setButton(name, isButtonPressed(name));
  }
  updateInputStatus();
}

function bindKeyboard() {
  window.addEventListener("keydown", (event) => {
    const button = keyboardButtons[event.code];
    if (!button || event.repeat) return;
    setSourceButton("keyboard", button, true);
    event.preventDefault();
  });
  window.addEventListener("keyup", (event) => {
    const button = keyboardButtons[event.code];
    if (!button) return;
    setSourceButton("keyboard", button, false);
    event.preventDefault();
  });
}

function bindTouchControls() {
  for (const button of document.querySelectorAll("[data-key]")) {
    const key = button.dataset.key;
    const press = (event) => {
      event.preventDefault();
      button.setPointerCapture?.(event.pointerId);
      button.classList.add("pressed");
      setSourceButton("touch", key, true);
    };
    const release = (event) => {
      event.preventDefault();
      button.classList.remove("pressed");
      setSourceButton("touch", key, false);
    };
    button.addEventListener("pointerdown", press);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("lostpointercapture", release);
    button.addEventListener("contextmenu", (event) => event.preventDefault());
  }
}

function pollNativeGamepad() {
  const nativePad = getNativePads()[0];
  const buttons = nativePad?.buttons || [];
  const axes = nativePad?.axes || [];
  const pressed = (index) => Number(buttons[index]?.value || 0) > 0.5;
  const axis = (index) => Number(axes[index] || 0);

  if (nativePad) {
    setSourceButton("gamepad", "a", pressed(0));
    setSourceButton("gamepad", "b", pressed(1));
    setSourceButton("gamepad", "select", pressed(8));
    setSourceButton("gamepad", "start", pressed(9));
    setSourceButton("gamepad", "up", pressed(12) || axis(1) < -0.45);
    setSourceButton("gamepad", "down", pressed(13) || axis(1) > 0.45);
    setSourceButton("gamepad", "left", pressed(14) || axis(0) < -0.45);
    setSourceButton("gamepad", "right", pressed(15) || axis(0) > 0.45);
  } else {
    clearInputSource("gamepad");
  }

  window.requestAnimationFrame(pollNativeGamepad);
}

function installLiveApi() {
  window.promptToRomhackEmulator = {
    engine: "binjgb",
    capabilities: {
      readMem: true,
      writeMem: true,
      saveState: true,
      loadState: true,
      saveExtRam: true,
      loadExtRam: true,
      patchRom: true,
      patchRomRanges: true,
      replaceRom: true,
      screenshot: true,
      status: true,
      stepFrames: true,
      callRoutine: true,
    },
    status() {
      return emulator.status();
    },
    read8(address) {
      return emulator.read8(address);
    },
    write8(address, value) {
      emulator.write8(address, value);
    },
    patchRom(bank, offset, bytes) {
      return emulator.patchRom(bank, offset, Uint8Array.from(bytes));
    },
    patchRomRanges(ranges) {
      return emulator.patchRomRanges(ranges);
    },
    replaceRom(bytes) {
      return emulator.replaceRom(bytes);
    },
    romBytes() {
      return emulator.romBytes;
    },
    saveState() {
      return Array.from(emulator.saveState());
    },
    loadState(bytes) {
      emulator.loadState(Uint8Array.from(bytes));
    },
    saveExtRam() {
      return Array.from(emulator.saveExtRam());
    },
    loadExtRam(bytes) {
      emulator.loadExtRam(Uint8Array.from(bytes));
    },
    screenshotDataUrl() {
      return emulator.canvas.toDataURL("image/png");
    },
    press(button, frames = 8) {
      if (!buttonNames.includes(button)) throw new Error(`invalid button: ${button}`);
      const frameCount = Math.max(1, Math.min(600, Number(frames) || 8));
      setSourceButton("live", button, true);
      try {
        emulator.stepFrames(frameCount);
      } finally {
        setSourceButton("live", button, false);
      }
      emulator.stepFrames(2);
      return { button, frames: frameCount, releaseFrames: 2, ticks: emulator.ticks };
    },
    stepFrames(frames = 1) {
      return emulator.stepFrames(frames);
    },
    callRoutine(options) {
      return emulator.callRoutine(options);
    },
  };
}

async function startPreview() {
  if (window.location.protocol === "file:") {
    fail("serve this page over http so the ROM can be fetched");
    return;
  }

  if (typeof Binjgb !== "function") {
    fail("binjgb core did not load");
    return;
  }

  setDebugStatus("loading ROM");
  const response = await fetch(rom, { cache: "no-store" });
  if (!response.ok) throw new Error(`${rom} returned HTTP ${response.status}`);

  setDebugStatus("loading emulator core");
  const module = await Binjgb({
    locateFile(path) {
      return `/web/romhack-preview/vendor/${path}`;
    },
  });

  const canvas = document.createElement("canvas");
  canvas.id = "game-canvas";
  canvas.width = SCREEN_WIDTH;
  canvas.height = SCREEN_HEIGHT;
  document.getElementById("game").replaceChildren(canvas);

  const romBuffer = await response.arrayBuffer();
  loadedRomSha1 = await sha1Hex(romBuffer);
  emulator = new CodexGameBoy(module, romBuffer, canvas);
  const sramStatus = await loadPersistedSram();
  installLiveApi();
  await startLiveRendezvous();
  emulator.run();
  startSramPersistence();
  setDebugStatus(sramStatus || "emulator ready");
}

syncMobileMode();
window.addEventListener("orientationchange", syncMobileMode);
renderLogo(name, logo);
paletteLabel.textContent = `binjgb core, ${colorization} color curve`;
window.addEventListener("gamepadconnected", () => updateGamepadStatus("gamepad: connected"));
window.addEventListener("gamepaddisconnected", () => updateGamepadStatus("gamepad: disconnected"));
window.addEventListener("pagehide", () => {
  if (emulator) scheduleSramSave(0);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && emulator) scheduleSramSave(0);
});
window.setInterval(() => updateGamepadStatus(), 250);
updateGamepadStatus();
updateInputStatus();
bindKeyboard();
bindTouchControls();
window.requestAnimationFrame(pollNativeGamepad);
startPreview().catch((error) => fail(error.message));
