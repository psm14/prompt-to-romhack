# Playability Tool Roadmap

These are candidate commands to add to `scripts/prompt_to_romhack.mjs` or helper
modules it imports. The goal is to make Codex check a hack before asking a
human to play through it.

## 1. `catalog`

Build a JSON model from the disassembly:

- map ids, dimensions, tilesets, block files, headers, and connections
- warp events and reverse `def_warps_to` data
- object events, visible item balls, trainers, and NPC text ids
- background events and hidden events
- toggleable objects and initial visibility
- hidden item coordinates
- key-item flags and item constants
- wild encounter tables and trainer party references

Useful output:

```sh
node scripts/prompt_to_romhack.mjs catalog --json
node scripts/prompt_to_romhack.mjs catalog --map PALLET_TOWN
```

This should be read-only and deterministic. It becomes the foundation for every
other verifier. Verifiers should rebuild this model from the current checkout on
each run; `catalog --json` is an inspection output, not a required checked-in
cache.

## 2. `map-check`

Check local map consistency:

- every `warp_event` sits on a warp/door tile for that map's tileset
- every destination warp id exists on the destination map
- every object/bg/hidden item coordinate is inside map bounds
- object counts stay under `MAX_OBJECT_EVENTS`
- bg event and object event text ids stay in the ranges enforced by
  `def_warps_to`
- connected outdoor maps agree on edge offsets and dimensions

Useful questions:

```sh
node scripts/prompt_to_romhack.mjs map-check
node scripts/prompt_to_romhack.mjs map-check --map ROUTE_1
```

## 3. `reachability`

Construct a movement graph from block maps, blocksets, collision tiles, pair
collision rules, ledges, cut trees, water/surf rules, and warps.

Useful questions:

```sh
node scripts/prompt_to_romhack.mjs reachability --from PALLET_TOWN --to OAKS_LAB
node scripts/prompt_to_romhack.mjs reachability --from PALLET_TOWN --to CINNABAR_ISLAND --state midgame
```

State presets should start simple:

- `new-game`: no badges, no HMs, no bike, no Snorlax cleared.
- `post-starter`: starter obtained, Oak flow complete.
- `cut`: Cut usable and common early blockers removed.
- `surf`: Surf usable.
- `late-game`: Surf, Strength, Poke Flute, Secret Key, and Silph progress.

This can answer "did I block point B from point A?" after map edits.

## 4. `progression-check`

Model key items and event dependencies as a directed graph:

- source nodes: item balls, NPC gifts, hidden items, shop access, scripted
  rewards, HM/TM rewards, badges
- gate nodes: guard drinks, Snorlax, Cut trees, Surf water, Strength boulders,
  Card Key doors, locked Cinnabar Gym, Silph events, Pokemon Tower ghosts
- map nodes: locations reachable under a known state

Useful questions:

```sh
node scripts/prompt_to_romhack.mjs progression-check
node scripts/prompt_to_romhack.mjs progression-check --item SECRET_KEY
node scripts/prompt_to_romhack.mjs progression-check --goal BEAT_BLAINE
```

The first version can be conservative: warn when an item is behind a gate that
appears to require that same item or an item depending on it.

## 5. `diff-audit`

Use `git diff --name-only` and targeted parsers to explain what changed in
romhack terms:

- map blocks changed
- warps moved or destinations changed
- item locations changed
- key-item sources changed
- event flags added/removed
- Pokemon stats, movesets, or encounters changed

Useful question:

```sh
node scripts/prompt_to_romhack.mjs diff-audit
```

This gives Codex a checklist before build/play verification.

## 6. `smoke`

Build the ROM, launch an emulator-driven smoke test, and fail fast on startup
or early-game regressions.

The smoke command should be backed by the
[headless emulator testing](headless-emulator-testing.md) harness: build with
symbols, run the ROM at unlimited speed, drive deterministic input, inspect
WRAM/HRAM/SRAM through labels, and capture screenshots/traces only when useful.

First smoke targets:

- title screen reaches input
- new game can start
- intro can be advanced
- bedroom loads
- stairs/house/Pallet Town/Oak flow can be reached
- first battle can start after choosing a starter

Useful question:

```sh
node scripts/prompt_to_romhack.mjs smoke --rom red --path early-game
```

Implementation status: `smoke` is an alias for the headless `binjgb` runner.
`early-game` currently reaches controllable `REDS_HOUSE_2F` bedroom state at
`(x=3, y=7)`, which proves title input, main-menu input, Oak intro advancement,
default name selection, map load, and player input. `pallet-town` continues
from there through Red's house and asserts `PALLET_TOWN` at `(x=5, y=6)`.
The runner also supports symbol-level state editing and assertions for focused
harness-only setup:

```sh
node scripts/prompt_to_romhack.mjs smoke --rom red --path early-game \
  --expect-map REDS_HOUSE_2F --expect-coord 3,7

node scripts/prompt_to_romhack.mjs headless --rom red --path pallet-town \
  --expect-map PALLET_TOWN --expect-coord 5,6
```

This is the highest-effort tool because it needs deterministic emulator input
and state observation. It should come after the static catalog and map graph,
but a minimal `boot` path is useful enough to build earlier as a proof of life.

## 7. `battle-audit` And `damage-calc`

Summarize battle-rule changes and expose the actual Gen 1 formula:

```sh
node scripts/prompt_to_romhack.mjs battle-audit
node scripts/prompt_to_romhack.mjs damage-calc --attacker PIKACHU --defender GEODUDE --move THUNDERSHOCK --level 12
```

Initial implementation status: `battle-audit` summarizes move rows, Pokemon
base stats, type chart rows, and high-critical moves; `damage-calc` evaluates
ordinary Gen 1 damage ranges from the current checkout and flags fixed/special
damage effects as formula exceptions.

Checks:

- changed move rows in `data/moves/moves.asm`
- changed type chart rows in `data/types/type_matchups.asm`
- changed high-critical move table
- changed base Speed values that alter crit rate
- moves whose effect id and power/accuracy do not make sense together

## 8. `script-graph` And `cutscene-audit`

Extract per-map script state machines and higher-risk dialogue/cutscene
patterns:

```sh
node scripts/prompt_to_romhack.mjs script-graph --map OAKS_LAB
node scripts/prompt_to_romhack.mjs cutscene-audit
```

Initial implementation status: `script-graph` lists per-map script states,
detected `w*CurScript` transitions, text ids, event ops, object toggles,
movement calls, and input locks; `cutscene-audit` summarizes global cutscene
hotspots and warns about movement lists that appear unterminated.

Checks:

- `def_script_pointers` state ids and transitions
- writes to `w*CurScript` and `wCurMapScript`
- `text_asm` blocks with event/item branches
- `MoveSprite` movement lists that do not end with `-1`
- simulated joypad movement that disables input but does not restore it
- object toggles whose constants no longer match object order

## Suggested Build Order

1. Add parser modules for constants, map headers, map objects, and map includes.
2. Add `catalog --json`.
3. Add `map-check` using only parsed assembly coordinates and bounds.
4. Add `.blk` and blockset readers, then implement `reachability` for walking
   plus warps.
5. Add progression facts for the known main-story gates.
6. Add script/text parsers for `script-graph`, `dialogue-graph`, and
   `cutscene-audit`.
7. Add battle parsers for `battle-audit` and `damage-calc`.
8. Add `diff-audit`.
9. Add emulator smoke tests.

This order gives useful safety checks early and avoids pretending the static
model understands every script branch on day one.
