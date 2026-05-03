import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";

const MAX_WARP_EVENTS = 32;
const MAX_BG_EVENTS = 16;
const MAX_OBJECT_EVENTS = 16;

function readText(repoRoot, path) {
  return readFileSync(resolve(repoRoot, path), "utf8");
}

function stripComment(line) {
  return line.replace(/;.*$/, "").trim();
}

function splitArgs(text) {
  return text.split(",").map((part) => part.trim()).filter(Boolean);
}

function parseNumber(token) {
  if (typeof token !== "string") return null;
  const clean = token.trim();
  if (/^\$[0-9a-f]+$/i.test(clean)) return Number.parseInt(clean.slice(1), 16);
  if (/^%[01]+$/i.test(clean)) return Number.parseInt(clean.slice(1), 2);
  if (/^-?\d+$/.test(clean)) return Number.parseInt(clean, 10);
  return null;
}

function evaluateSimpleExpr(token, symbols = new Map()) {
  const clean = token.trim();
  const literal = parseNumber(clean);
  if (literal !== null) return literal;
  if (symbols.has(clean)) return symbols.get(clean);
  const subtraction = clean.match(/^([A-Z0-9_]+)\s*-\s*(-?\d+)$/);
  if (subtraction && symbols.has(subtraction[1])) {
    return symbols.get(subtraction[1]) - Number.parseInt(subtraction[2], 10);
  }
  return null;
}

function camelFromConst(name) {
  return name
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function parseConstantFile(repoRoot, path, options = {}) {
  const symbols = new Map(options.seedSymbols || []);
  const constants = [];
  let value = 0;
  let increment = 1;

  function add(name, numericValue = value) {
    symbols.set(name, numericValue);
    constants.push({ name, value: numericValue });
    value = numericValue + increment;
  }

  for (const rawLine of readText(repoRoot, path).split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (!line) continue;

    const constDef = line.match(/^const_def(?:\s+([^,\s]+)(?:\s*,\s*([^,\s]+))?)?/);
    if (constDef) {
      value = constDef[1] ? evaluateSimpleExpr(constDef[1], symbols) ?? value : 0;
      increment = constDef[2] ? evaluateSimpleExpr(constDef[2], symbols) ?? 1 : 1;
      continue;
    }

    const constNext = line.match(/^const_next\s+(.+)$/);
    if (constNext) {
      value = evaluateSimpleExpr(constNext[1], symbols) ?? value;
      continue;
    }

    const constSkip = line.match(/^const_skip(?:\s+(.+))?$/);
    if (constSkip) {
      value += increment * (constSkip[1] ? evaluateSimpleExpr(constSkip[1], symbols) ?? 1 : 1);
      continue;
    }

    const normalConst = line.match(/^const(?:_export)?\s+([A-Z0-9_]+)\b/);
    if (normalConst) {
      add(normalConst[1]);
      continue;
    }

    const trainerConst = line.match(/^trainer_const\s+([A-Z0-9_]+)\b/);
    if (trainerConst) {
      add(trainerConst[1]);
      symbols.set(`OPP_${trainerConst[1]}`, 200 + symbols.get(trainerConst[1]));
      continue;
    }

    const hm = line.match(/^add_hm\s+([A-Z0-9_]+)\b/);
    if (hm) {
      add(`HM_${hm[1]}`);
      continue;
    }

    const tm = line.match(/^add_tm\s+([A-Z0-9_]+)\b/);
    if (tm) {
      add(`TM_${tm[1]}`);
      continue;
    }

    const def = line.match(/^DEF\s+([A-Z0-9_]+)\s+EQU\s+(.+)$/);
    if (def) {
      const numericValue = evaluateSimpleExpr(def[2], symbols);
      if (numericValue !== null) symbols.set(def[1], numericValue);
    }
  }

  return { constants, symbols };
}

function parseMapConstants(repoRoot) {
  const maps = [];
  const symbols = new Map();
  let value = 0;

  for (const rawLine of readText(repoRoot, "constants/map_constants.asm").split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (!line) continue;

    const constDef = line.match(/^const_def(?:\s+([^,\s]+))?/);
    if (constDef) {
      value = constDef[1] ? evaluateSimpleExpr(constDef[1], symbols) ?? value : 0;
      continue;
    }

    const constNext = line.match(/^const_next\s+(.+)$/);
    if (constNext) {
      value = evaluateSimpleExpr(constNext[1], symbols) ?? value;
      continue;
    }

    const mapConst = line.match(/^map_const\s+([A-Z0-9_]+)\s*,\s*([0-9]+)\s*,\s*([0-9]+)/);
    if (mapConst) {
      const map = {
        id: value,
        idHex: `$${value.toString(16).toUpperCase().padStart(2, "0")}`,
        name: mapConst[1],
        width: Number.parseInt(mapConst[2], 10),
        height: Number.parseInt(mapConst[3], 10),
      };
      maps.push(map);
      symbols.set(map.name, value);
      symbols.set(`${map.name}_WIDTH`, map.width);
      symbols.set(`${map.name}_HEIGHT`, map.height);
      value += 1;
      continue;
    }

    const plainConst = line.match(/^const\s+([A-Z0-9_]+)\b/);
    if (plainConst) {
      symbols.set(plainConst[1], value);
      value += 1;
    }
  }

  return { maps, symbols };
}

function parseMapHeaders(repoRoot) {
  const headers = new Map();
  const headersByLabel = new Map();
  const files = readFileList(repoRoot, "data/maps/headers");

  for (const path of files) {
    const text = readText(repoRoot, path);
    let header = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = stripComment(rawLine);
      if (!line) continue;

      const mapHeader = line.match(/^map_header\s+(.+)$/);
      if (mapHeader) {
        const [label, mapId, tileset, connections] = splitArgs(mapHeader[1]);
        header = {
          label,
          fileLabel: basename(path, ".asm"),
          mapId,
          tileset,
          connectionsMask: connections || "0",
          connections: [],
          file: path,
        };
        continue;
      }

      const connection = line.match(/^connection\s+(.+)$/);
      if (connection && header) {
        const [direction, label, mapId, offset] = splitArgs(connection[1]);
        header.connections.push({
          direction,
          label,
          mapId,
          offset: parseNumber(offset) ?? offset,
        });
      }
    }
    if (header) {
      headers.set(header.mapId, header);
      headersByLabel.set(header.fileLabel, header);
    }
  }

  return { headers, headersByLabel };
}

function readFileList(repoRoot, subdir) {
  const result = [];
  // Avoid depending on shell glob order. rg --files is used by callers during
  // exploration, but the tool itself should be pure Node.
  const start = resolve(repoRoot, subdir);
  function walk(dir) {
    for (const entry of readdirSync(dir).sort()) {
      const full = resolve(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        result.push(full.slice(repoRoot.length + 1));
      }
    }
  }
  if (existsSync(start)) walk(start);
  return result;
}

function parseMapObjects(repoRoot) {
  const objectsByMapId = new Map();
  const files = readFileList(repoRoot, "data/maps/objects");

  for (const path of files) {
    const text = readText(repoRoot, path);
    const objectConstants = [];
    let current = null;
    let section = null;

    for (const rawLine of text.split(/\r?\n/)) {
      const line = stripComment(rawLine);
      if (!line) continue;

      const objectConst = line.match(/^const_export\s+([A-Z0-9_]+)\b/);
      if (objectConst && !current) {
        objectConstants.push(objectConst[1]);
        continue;
      }

      const label = line.match(/^([A-Za-z0-9_]+)_Object:$/);
      if (label) {
        current = {
          label: label[1],
          mapId: null,
          file: path,
          borderBlock: null,
          objectConstants,
          warps: [],
          bgEvents: [],
          objectEvents: [],
        };
        continue;
      }

      if (!current) continue;

      const border = line.match(/^db\s+([^,\s]+)$/);
      if (border && current.borderBlock === null) {
        current.borderBlock = parseNumber(border[1]) ?? border[1];
        continue;
      }

      if (/^def_warp_events\b/.test(line)) {
        section = "warps";
        continue;
      }
      if (/^def_bg_events\b/.test(line)) {
        section = "bg";
        continue;
      }
      if (/^def_object_events\b/.test(line)) {
        section = "objects";
        continue;
      }

      const warp = line.match(/^warp_event\s+(.+)$/);
      if (warp && section === "warps") {
        const [x, y, destMap, destWarp] = splitArgs(warp[1]);
        current.warps.push({
          index: current.warps.length + 1,
          x: parseNumber(x),
          y: parseNumber(y),
          destMap,
          destWarp: parseNumber(destWarp),
        });
        continue;
      }

      const bg = line.match(/^bg_event\s+(.+)$/);
      if (bg && section === "bg") {
        const [x, y, textId] = splitArgs(bg[1]);
        current.bgEvents.push({
          index: current.bgEvents.length + 1,
          x: parseNumber(x),
          y: parseNumber(y),
          textId,
        });
        continue;
      }

      const object = line.match(/^object_event\s+(.+)$/);
      if (object && section === "objects") {
        const args = splitArgs(object[1]);
        const [x, y, sprite, movement, rangeOrDirection, textId] = args;
        const entry = {
          index: current.objectEvents.length + 1,
          name: current.objectConstants[current.objectEvents.length] || null,
          x: parseNumber(x),
          y: parseNumber(y),
          sprite,
          movement,
          rangeOrDirection,
          textId,
          kind: "npc",
        };
        if (args.length === 7) {
          entry.kind = "item";
          entry.item = args[6];
        } else if (args.length >= 8) {
          entry.kind = "trainer";
          entry.trainerClass = args[6];
          entry.trainerParty = parseNumber(args[7]) ?? args[7];
        }
        current.objectEvents.push(entry);
        continue;
      }

      const warpsTo = line.match(/^def_warps_to\s+([A-Z0-9_]+)$/);
      if (warpsTo) {
        current.mapId = warpsTo[1];
        objectsByMapId.set(current.mapId, current);
      }
    }
  }

  return objectsByMapId;
}

function parseHiddenItems(repoRoot) {
  const path = "data/events/hidden_item_coords.asm";
  const hiddenItems = [];
  for (const rawLine of readText(repoRoot, path).split(/\r?\n/)) {
    const line = stripComment(rawLine);
    const match = line.match(/^hidden_item\s+(.+)$/);
    if (!match) continue;
    const [mapId, x, y] = splitArgs(match[1]);
    hiddenItems.push({
      index: hiddenItems.length + 1,
      mapId,
      x: parseNumber(x),
      y: parseNumber(y),
      file: path,
    });
  }
  return hiddenItems;
}

function parseToggleableObjects(repoRoot) {
  const path = "data/maps/toggleable_objects.asm";
  const byMap = new Map();
  let currentMap = null;
  for (const rawLine of readText(repoRoot, path).split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (!line) continue;
    const map = line.match(/^toggleable_objects_for\s+([A-Z0-9_]+)$/);
    if (map) {
      currentMap = map[1];
      if (!byMap.has(currentMap)) byMap.set(currentMap, []);
      continue;
    }
    const state = line.match(/^toggle_object_state\s+([A-Z0-9_]+)\s*,\s*(ON|OFF)$/);
    if (state && currentMap) {
      byMap.get(currentMap).push({
        object: state[1],
        initialState: state[2],
      });
    }
  }
  return byMap;
}

function parseKeyItems(repoRoot, itemConstants) {
  const path = "data/items/key_items.asm";
  const byName = new Map(itemConstants.map((item) => [item.name, item]));
  const flags = [];
  for (const rawLine of readText(repoRoot, path).split(/\r?\n/)) {
    const match = rawLine.match(/dbit\s+(TRUE|FALSE)\s*;\s*([A-Z0-9_]+)/);
    if (!match) continue;
    const item = byName.get(match[2]) || null;
    flags.push({
      item: match[2],
      value: item?.value ?? null,
      isKeyItem: match[1] === "TRUE",
    });
  }
  return flags;
}

function parseBlockPaths(repoRoot) {
  const paths = new Map();
  const pending = [];

  for (const rawLine of readText(repoRoot, "maps.asm").split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (!line) continue;

    const labelMatch = line.match(/^([A-Za-z0-9_]+)_Blocks:/);
    if (labelMatch) pending.push(labelMatch[1]);

    const incbin = line.match(/INCBIN\s+"([^"]+)"/);
    if (incbin && pending.length) {
      for (const label of pending) paths.set(label, incbin[1]);
      pending.length = 0;
    }
  }

  return paths;
}

function parseBlocksetPaths(repoRoot) {
  const paths = new Map();
  const pending = [];

  for (const rawLine of readText(repoRoot, "gfx/tilesets.asm").split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (!line) continue;

    const labelMatch = line.match(/^([A-Za-z0-9_]+)_Block::/);
    if (labelMatch) pending.push(labelMatch[1]);

    const incbin = line.match(/INCBIN\s+"([^"]+)"/);
    if (incbin && pending.length) {
      for (const label of pending) paths.set(label, incbin[1]);
      pending.length = 0;
    }
  }

  return paths;
}

function parseWarpTileIds(repoRoot) {
  const lines = readText(repoRoot, "data/tilesets/warp_tile_ids.asm").split(/\r?\n/);
  const labels = [];

  lines.forEach((rawLine, index) => {
    const line = stripComment(rawLine);
    const match = line.match(/^\.([A-Za-z0-9_]+)WarpTileIDs:/);
    if (match) labels.push({ label: match[1], index });
  });

  const byLabel = new Map();
  for (const { label, index } of labels) {
    const tiles = [];
    for (let i = index + 1; i < lines.length; i += 1) {
      const line = stripComment(lines[i]);
      if (!line) continue;
      const warpTiles = line.match(/^warp_tiles(?:\s+(.+))?$/);
      if (warpTiles) {
        if (warpTiles[1]) {
          for (const arg of splitArgs(warpTiles[1])) {
            const value = parseNumber(arg);
            if (value !== null) tiles.push(value);
          }
        }
        break;
      }
      const db = line.match(/^db\s+(.+)$/);
      if (db) {
        let terminated = false;
        for (const arg of splitArgs(db[1])) {
          const value = parseNumber(arg);
          if (value === -1) {
            terminated = true;
          } else if (value !== null) {
            tiles.push(value);
          }
        }
        if (terminated) break;
      }
    }
    byLabel.set(label, [...new Set(tiles)]);
  }

  return byLabel;
}

function mergeConstants(groups) {
  const symbols = new Map();
  for (const group of groups) {
    for (const [name, value] of group.symbols) symbols.set(name, value);
  }
  return symbols;
}

function attachMapData(map, headerData, objects, hiddenItems, toggles, blockPaths) {
  const header = headerData.headers.get(map.name) || headerData.headersByLabel.get(camelFromConst(map.name)) || null;
  const objectData = objects.get(map.name) || null;
  return {
    ...map,
    tileWidth: map.width * 2,
    tileHeight: map.height * 2,
    files: {
      header: header?.file ?? null,
      object: objectData?.file ?? null,
      block: header ? blockPaths.get(header.label) || null : null,
    },
    header,
    objects: objectData,
    hiddenItems: hiddenItems.filter((item) => item.mapId === map.name),
    toggles: toggles.get(map.name) || [],
  };
}

export function buildCatalog(repoRoot) {
  const mapConstants = parseMapConstants(repoRoot);
  const tilesetConstants = parseConstantFile(repoRoot, "constants/tileset_constants.asm");
  const itemConstants = parseConstantFile(repoRoot, "constants/item_constants.asm");
  const spriteConstants = parseConstantFile(repoRoot, "constants/sprite_constants.asm");
  const trainerConstants = parseConstantFile(repoRoot, "constants/trainer_constants.asm");
  const pokemonConstants = parseConstantFile(repoRoot, "constants/pokemon_constants.asm");
  const moveConstants = parseConstantFile(repoRoot, "constants/move_constants.asm");
  const headerData = parseMapHeaders(repoRoot);
  const objects = parseMapObjects(repoRoot);
  const hiddenItems = parseHiddenItems(repoRoot);
  const toggles = parseToggleableObjects(repoRoot);
  const blockPaths = parseBlockPaths(repoRoot);
  const blocksetPaths = parseBlocksetPaths(repoRoot);
  const warpTileIds = parseWarpTileIds(repoRoot);

  const maps = mapConstants.maps.map((map) =>
    attachMapData(map, headerData, objects, hiddenItems, toggles, blockPaths)
  );

  const constants = {
    maps: mapConstants.maps,
    tilesets: tilesetConstants.constants,
    items: itemConstants.constants,
    sprites: spriteConstants.constants,
    trainers: trainerConstants.constants,
    pokemon: pokemonConstants.constants,
    moves: moveConstants.constants,
  };

  return {
    schemaVersion: 1,
    counts: {
      maps: maps.length,
      mapHeaders: headerData.headersByLabel.size,
      mapObjects: objects.size,
      hiddenItems: hiddenItems.length,
      toggleMaps: toggles.size,
      items: itemConstants.constants.length,
    },
    constants,
    constantsByName: Object.fromEntries(
      mergeConstants([
        { symbols: mapConstants.symbols },
        tilesetConstants,
        itemConstants,
        spriteConstants,
        trainerConstants,
        pokemonConstants,
        moveConstants,
      ])
    ),
    assets: {
      blocksets: Object.fromEntries(blocksetPaths),
      warpTileIds: Object.fromEntries(warpTileIds),
    },
    keyItems: parseKeyItems(repoRoot, itemConstants.constants),
    maps,
  };
}

export function findCatalogMap(catalog, mapName) {
  const normalized = mapName.toUpperCase();
  return catalog.maps.find((map) => map.name === normalized || map.header?.label?.toUpperCase() === normalized);
}

function issue(severity, code, message, details = {}) {
  return { severity, code, message, ...details };
}

function coordinateInsideMap(map, entry) {
  return Number.isInteger(entry.x) && Number.isInteger(entry.y)
    && entry.x >= 0 && entry.y >= 0
    && entry.x < map.tileWidth && entry.y < map.tileHeight;
}

function checkCoordinate(issues, map, entry, kind, index, file) {
  if (!coordinateInsideMap(map, entry)) {
    const severity = kind === "hidden_item" ? "warn" : "error";
    issues.push(issue(severity, "coord-out-of-bounds", `${kind} ${index} is outside ${map.name} bounds`, {
      map: map.name,
      file,
      x: entry.x,
      y: entry.y,
      width: map.tileWidth,
      height: map.tileHeight,
    }));
  }
}

function blockIncludesAnyTile(repoRoot, blocksetPath, blockId, tileIds) {
  if (!blocksetPath || !tileIds.length) return null;
  const full = resolve(repoRoot, blocksetPath);
  if (!existsSync(full)) return null;
  const bytes = readFileSync(full);
  const start = blockId * 16;
  if (start < 0 || start + 16 > bytes.length) return null;
  const wanted = new Set(tileIds);
  for (let i = start; i < start + 16; i += 1) {
    if (wanted.has(bytes[i])) return true;
  }
  return false;
}

function readMapBlockAt(repoRoot, map, x, y) {
  const blockPath = map.files.block;
  if (!blockPath) return null;
  const full = resolve(repoRoot, blockPath);
  if (!existsSync(full)) return null;
  const bytes = readFileSync(full);
  const blockX = Math.floor(x / 2);
  const blockY = Math.floor(y / 2);
  const offset = blockY * map.width + blockX;
  if (offset < 0 || offset >= bytes.length) return null;
  return bytes[offset];
}

function tilesetLabel(tilesetName) {
  return camelFromConst(tilesetName);
}

function checkWarpTiles(repoRoot, catalog, issues, map, warp) {
  const header = map.header;
  if (!header || !map.files.block) return;
  const blockId = readMapBlockAt(repoRoot, map, warp.x, warp.y);
  if (blockId === null) return;
  const label = tilesetLabel(header.tileset);
  const blocksetPath = catalog.assets.blocksets[label];
  const warpTiles = catalog.assets.warpTileIds[label] || [];
  const containsWarpTile = blockIncludesAnyTile(repoRoot, blocksetPath, blockId, warpTiles);
  if (containsWarpTile === false) {
    issues.push(issue("warn", "warp-not-on-warp-block", `warp ${warp.index} on ${map.name} is not on a block containing a known ${header.tileset} warp tile`, {
      map: map.name,
      file: map.files.object,
      x: warp.x,
      y: warp.y,
      blockId,
      tileset: header.tileset,
    }));
  }
}

export function checkCatalog(repoRoot, catalog, options = {}) {
  const issues = [];
  const maps = options.mapName
    ? catalog.maps.filter((map) => map.name === options.mapName || map.header?.label?.toUpperCase() === options.mapName)
    : catalog.maps;
  const mapsByName = new Map(catalog.maps.map((map) => [map.name, map]));

  for (const map of maps) {
    if (!map.header && !map.objects) continue;
    if (!map.header) {
      issues.push(issue("error", "missing-header", `${map.name} has object data but no parsed header`, {
        map: map.name,
        file: map.files.object,
      }));
    }
    if (!map.objects) {
      issues.push(issue("error", "missing-objects", `${map.name} has a header but no parsed object data`, {
        map: map.name,
        file: map.files.header,
      }));
      continue;
    }

    if (map.objects.warps.length > MAX_WARP_EVENTS) {
      issues.push(issue("error", "too-many-warps", `${map.name} has ${map.objects.warps.length} warps`, {
        map: map.name,
        max: MAX_WARP_EVENTS,
        file: map.files.object,
      }));
    }
    if (map.objects.bgEvents.length > MAX_BG_EVENTS) {
      issues.push(issue("error", "too-many-bg-events", `${map.name} has ${map.objects.bgEvents.length} bg events`, {
        map: map.name,
        max: MAX_BG_EVENTS,
        file: map.files.object,
      }));
    }
    if (map.objects.objectEvents.length > MAX_OBJECT_EVENTS) {
      issues.push(issue("error", "too-many-object-events", `${map.name} has ${map.objects.objectEvents.length} object events`, {
        map: map.name,
        max: MAX_OBJECT_EVENTS,
        file: map.files.object,
      }));
    }

    if (map.files.block) {
      const full = resolve(repoRoot, map.files.block);
      if (!existsSync(full)) {
        issues.push(issue("error", "missing-block-file", `${map.name} block file is missing`, {
          map: map.name,
          file: map.files.block,
        }));
      } else {
        const size = statSync(full).size;
        const expected = map.width * map.height;
        if (size !== expected) {
          issues.push(issue("warn", "block-size-mismatch", `${map.name} block file is ${size} bytes; expected ${expected}`, {
            map: map.name,
            file: map.files.block,
            size,
            expected,
          }));
        }
      }
    }

    for (const warp of map.objects.warps) {
      checkCoordinate(issues, map, warp, "warp", warp.index, map.files.object);
      if (options.strictTiles && coordinateInsideMap(map, warp)) {
        checkWarpTiles(repoRoot, catalog, issues, map, warp);
      }

      if (warp.destMap && warp.destMap !== "LAST_MAP") {
        const dest = mapsByName.get(warp.destMap);
        if (!dest) {
          issues.push(issue("error", "unknown-warp-destination", `${map.name} warp ${warp.index} points to unknown map ${warp.destMap}`, {
            map: map.name,
            file: map.files.object,
            destMap: warp.destMap,
          }));
        } else if (warp.destWarp && dest.objects && warp.destWarp > dest.objects.warps.length) {
          issues.push(issue("error", "missing-destination-warp", `${map.name} warp ${warp.index} points to ${warp.destMap} warp ${warp.destWarp}, but only ${dest.objects.warps.length} exist`, {
            map: map.name,
            file: map.files.object,
            destMap: warp.destMap,
            destWarp: warp.destWarp,
          }));
        }
      }
    }

    for (const bgEvent of map.objects.bgEvents) {
      checkCoordinate(issues, map, bgEvent, "bg_event", bgEvent.index, map.files.object);
    }

    for (const objectEvent of map.objects.objectEvents) {
      checkCoordinate(issues, map, objectEvent, "object_event", objectEvent.index, map.files.object);
    }

    for (const hiddenItem of map.hiddenItems) {
      checkCoordinate(issues, map, hiddenItem, "hidden_item", hiddenItem.index, hiddenItem.file);
    }

    for (const connection of map.header?.connections || []) {
      if (!mapsByName.has(connection.mapId)) {
        issues.push(issue("error", "unknown-connection-map", `${map.name} connection ${connection.direction} points to unknown map ${connection.mapId}`, {
          map: map.name,
          file: map.files.header,
          destMap: connection.mapId,
        }));
      }
    }
  }

  return {
    ok: !issues.some((item) => item.severity === "error"),
    issueCount: issues.length,
    errorCount: issues.filter((item) => item.severity === "error").length,
    warningCount: issues.filter((item) => item.severity === "warn").length,
    issues,
  };
}

export function formatCatalogSummary(catalog, map = null) {
  if (map) {
    const objectCounts = map.objects
      ? `${map.objects.warps.length} warps, ${map.objects.bgEvents.length} bg events, ${map.objects.objectEvents.length} objects`
      : "no object data";
    return [
      `${map.name}: ${map.width}x${map.height} blocks (${map.tileWidth}x${map.tileHeight} walk coords)`,
      `header: ${map.files.header || "missing"}`,
      `objects: ${map.files.object || "missing"} (${objectCounts})`,
      `block: ${map.files.block || "missing"}`,
      `tileset: ${map.header?.tileset || "unknown"}`,
      `connections: ${(map.header?.connections || []).map((item) => `${item.direction}:${item.mapId}`).join(", ") || "none"}`,
      `hidden items: ${map.hiddenItems.length}`,
      `toggles: ${map.toggles.length}`,
    ].join("\n");
  }

  return [
    `maps: ${catalog.counts.maps}`,
    `map headers: ${catalog.counts.mapHeaders}`,
    `map objects: ${catalog.counts.mapObjects}`,
    `hidden items: ${catalog.counts.hiddenItems}`,
    `toggle maps: ${catalog.counts.toggleMaps}`,
    `items: ${catalog.counts.items}`,
  ].join("\n");
}

export function formatCheckSummary(result) {
  if (result.issueCount === 0) return "map-check: ok (0 issues)";
  const lines = [
    `map-check: ${result.ok ? "ok" : "failed"} (${result.errorCount} errors, ${result.warningCount} warnings)`,
  ];
  for (const item of result.issues.slice(0, 50)) {
    const where = item.map ? `${item.map}: ` : "";
    lines.push(`${item.severity}: ${where}${item.message}`);
  }
  if (result.issues.length > 50) {
    lines.push(`... ${result.issues.length - 50} more issues omitted; rerun with --json for full output`);
  }
  return lines.join("\n");
}
