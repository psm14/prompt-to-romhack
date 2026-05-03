# Headless Emulator Testing Harness

A browser preview is good for human review. A headless emulator is good for
repeatable confidence. For this repo, the most useful next layer is a scripted
emulator runner that can boot the current ROM, fast-forward through known
paths, inspect memory through symbols, edit state when a test needs setup, and
emit concise pass/fail reports for Codex.

This harness does not need to pretend to be a real cartridge. It should still
run the real ROM CPU/PPU code, but the test environment can add host-only
superpowers: unlimited speed, save-state checkpoints, symbolic memory reads,
direct WRAM/SRAM edits, screenshots, traces, and higher-level assertions.

## Why This Is Useful

Static tools can catch boring structural problems. They cannot prove the title
screen reaches input, Oak's intro still advances, a warp actually lands in a
usable state, or a battle starts without hanging. A headless emulator closes
that gap.

Good tests should answer questions like:

- does the ROM boot and reach the title screen?
- can a scripted input path start a new game?
- did the bedroom/Pallet Town/Oak flow still load?
- does a changed trainer or encounter start a valid battle?
- did a script regain input after a cutscene?
- did a save/load round trip preserve expected flags and party data?
- did a map edit leave the player outside bounds or stuck in collision?

## Current Core: binjgb

The headless harness now uses the repo-vendored `binjgb` WebAssembly core, the
same core as the browser preview. That gives the preview, smoke tests, and live
patching roadmap one owned adapter surface:

- frame stepping at unlimited host speed
- deterministic joypad press/release
- memory reads and writes through `.sym` labels
- save-state checkpoint files
- JSON traces and terse CLI summaries
- the same ROM-loading behavior as the web preview

The harness should stay boring and useful:

```sh
node scripts/prompt_to_romhack.mjs headless --rom red --path boot
node scripts/prompt_to_romhack.mjs headless --rom red --path new-game
node scripts/prompt_to_romhack.mjs smoke --rom red --path early-game
node scripts/prompt_to_romhack.mjs headless --rom red --path pallet-town
```

Implementation status: `headless` and `smoke` are wired through
`scripts/prompt_to_romhack.mjs` to `scripts/headless/runner.cjs`. No Python or
PyBoy install is required:

```sh
node scripts/prompt_to_romhack.mjs headless --rom red --path boot
node scripts/prompt_to_romhack.mjs smoke --rom red --path early-game
```

The current paths are:

- `boot`: reaches a title-screen-ready checkpoint and saves state.
- `main-menu`: presses Start from the title screen and reaches the main menu.
- `new-game`/`early-game`: presses Start, chooses New Game, advances Oak's
  intro with deterministic input, chooses default names, and asserts
  controllable `REDS_HOUSE_2F` bedroom state at `(x=3, y=7)`.
- `pallet-town`: continues from `new-game`, walks down the stairs and out of
  Red's house, and asserts `PALLET_TOWN` at `(x=5, y=6)`.

The runner writes ignored local artifacts under `artifacts/headless/`, including
save-state checkpoints and JSON traces. It also exposes harness-only state
inspection and edits:

```sh
node scripts/prompt_to_romhack.mjs headless --rom red --path boot \
  --set-symbol wBattleType=1 --expect-symbol wBattleType=1 --json

node scripts/prompt_to_romhack.mjs smoke --rom red --path early-game \
  --expect-map REDS_HOUSE_2F --expect-coord 3,7

node scripts/prompt_to_romhack.mjs headless --rom red --path pallet-town \
  --expect-map PALLET_TOWN --expect-coord 5,6
```

`--set-symbol` edits state after the selected path reaches its checkpoint.
`--pre-set-symbol` applies setup before the path begins. Values accept decimal,
`0x` hex, `$` hex, or map constants such as `REDS_HOUSE_2F`.

## Accuracy Reference Cores

`binjgb` is the current owned preview and headless integration layer. SameBoy
and Gambatte should remain useful as mature accuracy references for "does this
behave in a normal player emulator?" checks.

mGBA also has a Lua scripting API with memory/register access, save states,
input updates, callbacks, frame advance, screenshots, and other inspection
features. Its official scripting note has historically called out headless
background scripting as absent, so it is a better secondary option unless a
current local build proves easy to run headlessly.

## Harness Contract

The harness should expose a small semantic API instead of making every test
poke raw addresses by hand.

Core primitives:

- `buildRom(rom, debugSymbols)` builds with `.sym` output.
- `boot(rom, symbols)` starts the emulator at unlimited speed.
- `press(button, frames)` sends input for a fixed number of frames.
- `advance(frames)` ticks without rendering unless a screenshot is requested.
- `saveCheckpoint(name)` and `loadCheckpoint(name)` wrap save states.
- `readSymbol(name, width)` reads a WRAM/HRAM/SRAM symbol.
- `writeSymbol(name, bytes)` patches state for setup.
- `screenshot(name)` captures a frame only when needed.
- `assertTextBoxOpen`, `assertMap`, `assertPlayerCoord`, `assertBattle`,
  `assertInputEnabled`, and `assertNoCrash` are semantic assertions.

The runner should write JSON plus a terse text summary. Codex needs the text
summary; future tools may want the JSON trace.

## Symbol-Driven State

The build artifacts are the bridge from assembly to emulator:

- `.sym` resolves labels such as `wCurMap`, `wXCoord`, `wYCoord`,
  `wJoyIgnore`, `wBattleType`, and map script state variables.
- `.map` explains bank placement and section growth.
- docs/parser output can map constants like `PALLET_TOWN` or `OAKS_LAB` back
  to numeric ids for assertions.

This keeps tests resilient when WRAM shifts. A test should say "expect
`wCurMap == PALLET_TOWN`", not "expect `$D35E == 0`".

## Host-Only Superpowers

Because this is a test harness, not a cartridge, it can use capabilities the
player release never exposes:

- skip intros by loading a checkpoint or writing setup state
- create a party, key item, badge, or event flag directly
- warp the player to a map/coordinate for focused tests
- force RNG seeds for deterministic battles
- add breakpoint hooks in a future custom `binjgb` build for routines such as
  map load, text display, battle start, warp handling, save, and script dispatch
- detect hangs by "no watched symbol changed for N frames"
- run at unlimited speed with rendering disabled
- capture a screenshot only on failure
- emit an execution trace around the failure window

These should be marked as harness-only. They are not gameplay features, and
they should not leak into production ROM behavior unless we intentionally build
a custom emulator-wrapper product.

## Test Paths

Start with short deterministic paths:

### `boot`

- build ROM with symbols
- boot and advance until the title loop or a known title-screen symbol
- assert no illegal stop/crash state
- optionally capture one screenshot

### `new-game`

- load the `boot` checkpoint
- press Start/A through the menu
- advance Oak's intro text with deterministic A presses
- choose default names without opening the custom keyboard
- assert the first bedroom map is reachable and player input can move Red

### `oak-flow`

- load a checkpoint near bedroom/Pallet Town
- walk to Oak's trigger
- choose a starter
- assert the rival battle starts
- assert the player regains control afterward

### `warp-smoke`

- for each changed warp, patch player state near the source
- step onto the warp
- assert destination map and coordinate
- assert the player is not in solid collision

### `battle-smoke`

- patch a known party and map state
- trigger a wild or trainer battle
- assert enemy species, move menu availability, and a safe exit path

## Integration With Existing Tools

The current playability ladder should become:

1. `catalog` and static parsers explain the hack.
2. `map-check`, `script-graph`, and `cutscene-audit` catch structural risks.
3. `headless --path ...` proves selected runtime paths.
4. Browser preview remains the final human review loop.

`diff-audit` should decide which headless paths are relevant. For example:

- map object or warp changes trigger `warp-smoke`
- Oak/Lab/Pallet edits trigger `oak-flow`
- trainer, encounter, move, or base-stat changes trigger `battle-smoke`
- text-engine or menu changes trigger `new-game` and menu open/close tests

## Failure Reports

A failure should be useful without opening an emulator:

```text
headless: failed oak-flow at frame 18492
last action: press A for 8 frames
state: map=OAKS_LAB x=5 y=6 battle=none input=locked
watch: wJoyIgnore stayed nonzero for 900 frames
artifacts:
  screenshot: artifacts/headless/oak-flow-fail.png
  trace: artifacts/headless/oak-flow-trace.json
  state: artifacts/headless/oak-flow-fail.state
```

That is the difference between "the smoke test failed" and "go inspect the one
thing that changed."

## Implementation Plan

1. Add `scripts/headless/runner.cjs` using the vendored `binjgb` core.
2. Add a tiny Node wrapper command to `scripts/prompt_to_romhack.mjs`.
3. Build with `--debug-symbols` by default for headless runs.
4. Load the generated `.sym` file and define a small symbol helper.
5. Implement `boot` first; it should reach a title-screen checkpoint and save
   a state.
6. Add `new-game` using scripted button input and coarse symbol assertions.
7. Add direct state patch helpers for focused setup and assertions.
8. Add screenshot-on-failure.
9. Let `diff-audit` recommend smoke paths but keep explicit path selection.

## Open Questions

- Do we want tests to use `.sym` labels directly, or generate a normalized
  `symbols.json` for shared tooling?
- Should the default smoke target build `red`, `blue`, or the current hack
  target only?
- Do we want a custom emulator mailbox later, or should test-only direct memory
  patching stay enough?

## Sources

- `binjgb`, the current preview and headless core:
  https://github.com/binji/binjgb
- mGBA scripting API documentation: https://mgba.io/docs/scripting.html
- mGBA scripting feature note, including current/initial scripting capabilities
  and headless-mode caveat: https://mgba.io/2022/05/29/scripting/
- SameBoy libretro core documentation for accurate emulator reference features:
  https://docs.libretro.com/library/sameboy/
