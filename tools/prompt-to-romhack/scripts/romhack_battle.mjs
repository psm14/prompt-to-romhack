import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const PHYSICAL_TYPE_CUTOFF = 20;
const TYPE_MULTIPLIERS = {
  SUPER_EFFECTIVE: 20,
  NOT_VERY_EFFECTIVE: 5,
  NO_EFFECT: 0,
};

const SPECIAL_DAMAGE_EFFECTS = new Set([
  "SPECIAL_DAMAGE_EFFECT",
  "SUPER_FANG_EFFECT",
]);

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

function parseConstantFile(repoRoot, path) {
  const symbols = new Map();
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
    if (normalConst) add(normalConst[1]);

    const def = line.match(/^DEF\s+([A-Z0-9_]+)\s+EQU\s+(.+)$/);
    if (def) {
      const numericValue = evaluateSimpleExpr(def[2], symbols);
      if (numericValue !== null) symbols.set(def[1], numericValue);
    }
  }

  return { constants, symbols };
}

function normalizeName(name) {
  return String(name).trim().toUpperCase().replace(/[-\s]/g, "_");
}

function constFromBaseStatsFile(path) {
  const stem = basename(path, ".asm");
  const specials = {
    farfetchd: "FARFETCHD",
    mrmime: "MR_MIME",
    nidoranf: "NIDORAN_F",
    nidoranm: "NIDORAN_M",
  };
  if (specials[stem]) return specials[stem];
  return stem.replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

function parseMoves(repoRoot) {
  const moves = [];
  for (const rawLine of readText(repoRoot, "data/moves/moves.asm").split(/\r?\n/)) {
    const line = stripComment(rawLine);
    const match = line.match(/^move\s+(.+)$/);
    if (!match) continue;
    const [name, effect, power, type, accuracy, pp] = splitArgs(match[1]);
    moves.push({
      id: moves.length + 1,
      name,
      effect,
      power: parseNumber(power),
      type,
      accuracy: parseNumber(accuracy),
      pp: parseNumber(pp),
    });
  }
  return moves;
}

function parseTypeMatchups(repoRoot) {
  const matchups = [];
  for (const rawLine of readText(repoRoot, "data/types/type_matchups.asm").split(/\r?\n/)) {
    const line = stripComment(rawLine);
    const match = line.match(/^db\s+(.+)$/);
    if (!match) continue;
    const args = splitArgs(match[1]);
    if (args[0] === "-1") break;
    const [attacker, defender, multiplierName] = args;
    matchups.push({
      attacker,
      defender,
      multiplierName,
      multiplier: TYPE_MULTIPLIERS[multiplierName] ?? null,
    });
  }
  return matchups;
}

function parseHighCriticalMoves(repoRoot) {
  const path = "data/battle/critical_hit_moves.asm";
  const moves = [];
  for (const rawLine of readText(repoRoot, path).split(/\r?\n/)) {
    const line = stripComment(rawLine);
    const match = line.match(/^db\s+(.+)$/);
    if (!match) continue;
    for (const arg of splitArgs(match[1])) {
      if (arg === "-1") return moves;
      moves.push(arg);
    }
  }
  return moves;
}

function parseBaseStatsFile(repoRoot, path, pokemonSymbols) {
  const lines = readText(repoRoot, path).split(/\r?\n/).map(stripComment).filter(Boolean);
  const dbLines = lines.filter((line) => line.startsWith("db "));
  if (dbLines.length < 5) return null;

  const stats = splitArgs(dbLines[1].replace(/^db\s+/, "")).map(parseNumber);
  const types = splitArgs(dbLines[2].replace(/^db\s+/, ""));
  const level1Moves = splitArgs(dbLines[5].replace(/^db\s+/, ""));
  const name = constFromBaseStatsFile(path);
  return {
    id: pokemonSymbols.get(name) ?? null,
    name,
    file: path,
    stats: {
      hp: stats[0],
      attack: stats[1],
      defense: stats[2],
      speed: stats[3],
      special: stats[4],
    },
    types,
    catchRate: parseNumber(splitArgs(dbLines[3].replace(/^db\s+/, ""))[0]),
    baseExp: parseNumber(splitArgs(dbLines[4].replace(/^db\s+/, ""))[0]),
    level1Moves,
  };
}

function parseBaseStats(repoRoot, pokemonSymbols) {
  const dir = resolve(repoRoot, "data/pokemon/base_stats");
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(".asm"))
    .sort()
    .map((entry) => parseBaseStatsFile(repoRoot, `data/pokemon/base_stats/${entry}`, pokemonSymbols))
    .filter(Boolean);
}

export function buildBattleCatalog(repoRoot) {
  const moveConstants = parseConstantFile(repoRoot, "constants/move_constants.asm");
  const pokemonConstants = parseConstantFile(repoRoot, "constants/pokemon_constants.asm");
  const typeConstants = parseConstantFile(repoRoot, "constants/type_constants.asm");
  const moves = parseMoves(repoRoot);
  const movesByName = new Map(moves.map((move) => [move.name, move]));

  return {
    schemaVersion: 1,
    moves,
    highCriticalMoves: parseHighCriticalMoves(repoRoot),
    pokemon: parseBaseStats(repoRoot, pokemonConstants.symbols),
    typeMatchups: parseTypeMatchups(repoRoot),
    constants: {
      moves: moveConstants.constants,
      pokemon: pokemonConstants.constants,
      types: typeConstants.constants,
    },
    constantsByName: Object.fromEntries([
      ...moveConstants.symbols,
      ...pokemonConstants.symbols,
      ...typeConstants.symbols,
    ]),
    effectCounts: Object.fromEntries(
      [...moves.reduce((counts, move) => {
        counts.set(move.effect, (counts.get(move.effect) || 0) + 1);
        return counts;
      }, new Map())].sort(([a], [b]) => a.localeCompare(b))
    ),
    movesByName: Object.fromEntries(movesByName),
  };
}

export function findMove(catalog, name) {
  const normalized = normalizeName(name);
  return catalog.moves.find((move) => move.name === normalized);
}

export function findPokemon(catalog, name) {
  const normalized = normalizeName(name);
  return catalog.pokemon.find((pokemon) => pokemon.name === normalized);
}

function statAtLevel(base, level, { hp = false, dv = 15, statExp = 0 } = {}) {
  const statExpTerm = Math.floor(Math.floor(Math.sqrt(statExp)) / 4);
  const core = Math.floor((((base + dv) * 2 + statExpTerm) * level) / 100);
  return hp ? core + level + 10 : core + 5;
}

function damageStatKind(typeName, constantsByName) {
  const value = constantsByName[typeName];
  return value < PHYSICAL_TYPE_CUTOFF ? "physical" : "special";
}

function typeMultiplier(catalog, moveType, defenderTypes) {
  let numerator = 10;
  const applied = [];
  for (const defender of [...new Set(defenderTypes)]) {
    const row = catalog.typeMatchups.find((entry) => entry.attacker === moveType && entry.defender === defender);
    if (!row) continue;
    numerator = Math.floor((numerator * row.multiplier) / 10);
    applied.push(row);
  }
  return { numerator, multiplier: numerator / 10, applied };
}

export function calculateDamage(catalog, options) {
  const attacker = findPokemon(catalog, options.attacker);
  const defender = findPokemon(catalog, options.defender);
  const move = findMove(catalog, options.move);
  if (!attacker) throw new Error(`Unknown attacker: ${options.attacker}`);
  if (!defender) throw new Error(`Unknown defender: ${options.defender}`);
  if (!move) throw new Error(`Unknown move: ${options.move}`);

  const level = options.level ?? options.attackerLevel ?? 50;
  const defenderLevel = options.defenderLevel ?? level;
  const category = damageStatKind(move.type, catalog.constantsByName);
  const attackerStats = {
    hp: statAtLevel(attacker.stats.hp, level, { hp: true }),
    attack: statAtLevel(attacker.stats.attack, level),
    defense: statAtLevel(attacker.stats.defense, level),
    speed: statAtLevel(attacker.stats.speed, level),
    special: statAtLevel(attacker.stats.special, level),
  };
  const defenderStats = {
    hp: statAtLevel(defender.stats.hp, defenderLevel, { hp: true }),
    attack: statAtLevel(defender.stats.attack, defenderLevel),
    defense: statAtLevel(defender.stats.defense, defenderLevel),
    speed: statAtLevel(defender.stats.speed, defenderLevel),
    special: statAtLevel(defender.stats.special, defenderLevel),
  };

  const attackStatName = category === "physical" ? "attack" : "special";
  const defenseStatName = category === "physical" ? "defense" : "special";
  const attack = options.attack ?? attackerStats[attackStatName];
  let defense = options.defense ?? defenderStats[defenseStatName];
  if (move.effect === "EXPLODE_EFFECT") defense = Math.max(1, Math.floor(defense / 2));

  const notes = [];
  if (SPECIAL_DAMAGE_EFFECTS.has(move.effect)) {
    notes.push(`${move.effect} does not use the normal damage formula`);
  }
  if (!move.power) {
    notes.push("power is 0, so normal formula damage is 0");
  }

  let neutral = 0;
  if (move.power && !SPECIAL_DAMAGE_EFFECTS.has(move.effect)) {
    const levelTerm = Math.floor((2 * level) / 5) + 2;
    const attackTerm = Math.floor((levelTerm * move.power * attack) / defense);
    neutral = Math.floor(attackTerm / 50) + 2;
    neutral = Math.min(neutral, 999);
  }

  const stab = attacker.types.includes(move.type);
  const afterStab = stab ? neutral + Math.floor(neutral / 2) : neutral;
  const effectiveness = typeMultiplier(catalog, move.type, defender.types);
  const afterType = Math.floor((afterStab * effectiveness.numerator) / 10);
  const randomRange = afterType <= 1
    ? [afterType, afterType]
    : [Math.floor((afterType * 217) / 255), afterType];

  return {
    attacker: attacker.name,
    defender: defender.name,
    move: move.name,
    level,
    defenderLevel,
    moveData: move,
    category,
    attackStatName,
    defenseStatName,
    attack,
    defense,
    attackerTypes: attacker.types,
    defenderTypes: defender.types,
    baseStats: {
      attacker: attacker.stats,
      defender: defender.stats,
    },
    battleStats: {
      attacker: attackerStats,
      defender: defenderStats,
    },
    neutralDamage: neutral,
    stab,
    afterStab,
    effectiveness,
    afterType,
    randomRange,
    notes,
  };
}

export function auditBattleCatalog(catalog) {
  const issues = [];
  for (const move of catalog.moves) {
    if (move.pp > 40) {
      issues.push({ severity: "error", code: "pp-too-high", message: `${move.name} has ${move.pp} PP` });
    }
    if (move.power === 0 && move.effect === "NO_ADDITIONAL_EFFECT") {
      issues.push({ severity: "warn", code: "zero-power-plain-effect", message: `${move.name} has no power and no effect` });
    }
    if (move.power > 0 && move.accuracy === 0) {
      issues.push({ severity: "warn", code: "damaging-zero-accuracy", message: `${move.name} has power but 0 accuracy` });
    }
    if (SPECIAL_DAMAGE_EFFECTS.has(move.effect) && move.power > 1) {
      issues.push({ severity: "warn", code: "special-damage-power", message: `${move.name} uses ${move.effect} but has power ${move.power}` });
    }
  }

  for (const matchup of catalog.typeMatchups) {
    if (matchup.multiplier === null) {
      issues.push({ severity: "error", code: "unknown-type-multiplier", message: `${matchup.attacker} vs ${matchup.defender} uses ${matchup.multiplierName}` });
    }
  }

  return {
    ok: !issues.some((issue) => issue.severity === "error"),
    counts: {
      moves: catalog.moves.length,
      damagingMoves: catalog.moves.filter((move) => move.power > 0).length,
      statusMoves: catalog.moves.filter((move) => move.power === 0).length,
      typeMatchups: catalog.typeMatchups.length,
      highCriticalMoves: catalog.highCriticalMoves.length,
      pokemon: catalog.pokemon.length,
    },
    issues,
  };
}

export function formatBattleAudit(result) {
  const lines = [
    `battle-audit: ${result.ok ? "ok" : "failed"} (${result.issues.length} issues)`,
    `moves: ${result.counts.moves} (${result.counts.damagingMoves} damaging, ${result.counts.statusMoves} status/fixed)`,
    `pokemon base stats: ${result.counts.pokemon}`,
    `type matchups: ${result.counts.typeMatchups}`,
    `high-critical moves: ${result.counts.highCriticalMoves}`,
  ];
  for (const issue of result.issues.slice(0, 50)) {
    lines.push(`${issue.severity}: ${issue.message}`);
  }
  if (result.issues.length > 50) {
    lines.push(`... ${result.issues.length - 50} more issues omitted; rerun with --json for full output`);
  }
  return lines.join("\n");
}

export function formatDamageResult(result) {
  const effectiveness = result.effectiveness.applied.length
    ? result.effectiveness.applied.map((row) => `${row.attacker}->${row.defender} ${row.multiplier / 10}x`).join(", ")
    : "neutral";
  const notes = result.notes.length ? `\nnotes: ${result.notes.join("; ")}` : "";
  return [
    `${result.attacker} Lv${result.level} using ${result.move} vs ${result.defender} Lv${result.defenderLevel}`,
    `category: ${result.category} (${result.attackStatName} ${result.attack} vs ${result.defenseStatName} ${result.defense})`,
    `type: ${result.moveData.type}; STAB: ${result.stab ? "yes" : "no"}; effectiveness: ${effectiveness}`,
    `damage: ${result.randomRange[0]}-${result.randomRange[1]} (${result.afterType} before random factor)`,
    `formula checkpoints: neutral ${result.neutralDamage}, after STAB ${result.afterStab}, after type ${result.afterType}${notes}`,
  ].join("\n");
}

export function assertBattleDataAvailable(repoRoot) {
  for (const path of [
    "data/moves/moves.asm",
    "data/types/type_matchups.asm",
    "data/pokemon/base_stats",
    "constants/type_constants.asm",
  ]) {
    if (!existsSync(resolve(repoRoot, path))) throw new Error(`Missing battle data path: ${path}`);
  }
}
