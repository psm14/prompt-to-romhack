# Live Patch Loop

This note sketches a higher-ceiling romhack workflow: Codex edits source while a
human keeps playing, rebuilds the ROM, computes what changed, and pushes the
safe parts of that change into the running emulator.

The goal is not only GameShark-style state pokes. Those are useful, but the
larger shift is source-backed live iteration: make a real map, script, text, or
data change in the disassembly, rebuild, explain the ROM diff, and apply it to
the active preview when the change can be made coherent.

## Product Shape

The preview server becomes a rendezvous point between Codex and the emulator
running in the browser:

```text
Codex command or tool
  -> local preview server API
     -> active browser preview over local live channel
        -> emulator core memory / cartridge overlay / input / screenshot
     <- response, state snapshot, or failure reason
  <- structured result
```

The browser owns the live emulator instance and the human-facing canvas. The
server owns symbols, source paths, ROM build products, validation, audit logs,
and a stable local API that Codex can call without needing direct access to the
webview internals.

## Two Patch Classes

### State Pokes

State pokes write live mutable memory:

- WRAM and HRAM labels from `pokered.sym`
- SRAM-backed save data when the selected bank is known
- joypad/input commands for short scripted interactions
- save-state load/save for before-and-after checkpoints

These are the first useful live features. They support prompts such as:

```sh
node scripts/prompt_to_romhack.mjs live read wCurMap,wXCoord,wYCoord
node scripts/prompt_to_romhack.mjs live write wBattleType=1
node scripts/prompt_to_romhack.mjs live press a --frames 8
```

This mode is equivalent to a safer, symbol-aware GameShark console. It should
never pretend to be a source edit.

Before making a state poke, read the live state that identifies the current
game context. At minimum, check `live status` plus `wCurMap,wXCoord,wYCoord`
and any domain-specific symbols such as `wIsInBattle`, active monster species,
party species, HP, script ids, or current NPC/map script state. The human can
move between turns, so the live RAM state should override assumptions from an
old screenshot, an earlier route, or the source file Codex happened to inspect
first.

### ROM Overlay Patches

ROM overlay patches start from source changes:

1. Edit the disassembly.
2. Build a fresh ROM and `.sym`.
3. Compare old ROM bytes with new ROM bytes.
4. Classify changed ranges by bank, address, section, and owning source file.
5. Apply eligible ranges to the running emulator's cartridge image or reject
   them with a clear reason.

This supports prompts such as:

```sh
node scripts/prompt_to_romhack.mjs live rebuild-diff
node scripts/prompt_to_romhack.mjs live apply-rom-diff --only-map PALLET_TOWN
node scripts/prompt_to_romhack.mjs live reload-map PALLET_TOWN
```

The first dry-run foothold is available as a top-level helper:

```sh
node scripts/prompt_to_romhack.mjs live-diff --rom red
```

The first live rendezvous foothold is also available while a preview server is
running and the browser page is open:

```sh
node scripts/prompt_to_romhack.mjs live session
node scripts/prompt_to_romhack.mjs live status
node scripts/prompt_to_romhack.mjs live read wCurMap,wXCoord,wYCoord
node scripts/prompt_to_romhack.mjs live read wEnemyMonHP:2
node scripts/prompt_to_romhack.mjs live write wBattleType=1
node scripts/prompt_to_romhack.mjs live write wEnemyMonHP=0,1
node scripts/prompt_to_romhack.mjs live press a --frames 8
node scripts/prompt_to_romhack.mjs live step --frames 30
node scripts/prompt_to_romhack.mjs live screenshot --out artifacts/live/preview.png
node scripts/prompt_to_romhack.mjs live save-state --out artifacts/live/checkpoint.state
node scripts/prompt_to_romhack.mjs live load-state artifacts/live/checkpoint.state
node scripts/prompt_to_romhack.mjs live refresh-map
node scripts/prompt_to_romhack.mjs live apply-rom-diff
```

These commands go through the local preview server into the active browser
emulator. Live `press` commands advance the emulator for the requested number of
frames while the button is held, and `step` advances without input. `apply-rom-diff`
checkpoints the active emulator state, snapshots the active ROM, rebuilds from
source, classifies changed ranges, applies
`safe-rom-data` and `reload-map-required` ranges, and skips reset-required or
unsupported changes. The browser reports the patched overlay SHA-1 after every
ROM write so the next diff can validate against the actual live cartridge image.

`refresh-map` does not modify the disassembly or ROM. The server resolves
`LoadMapData`, `OverworldLoop`, and a saved WRAM scratch buffer from the active
`.sym` file. The browser temporarily writes a six-byte trampoline into WRAM,
calls the existing ROM0 map loader, restores the scratch bytes, and resumes at
the overworld loop. The command is gated to loaded, non-battle, non-mid-step
states and writes a save-state checkpoint before attempting the call.

The live emulator must treat the patched bytes as an overlay over the loaded
ROM. A custom emulator adapter should expose an explicit operation like:

```text
patch_rom(bank, offset, bytes)
```

The browser preview now runs through the repo-owned `binjgb` adapter, which
exposes memory reads/writes, save states, screenshots, input, and an initial
ROM backing-store patch hook. True ROM overlays still need validation because
already-decoded cartridge data may require a core reload or explicit mapper
support before every changed byte has live effect.

## Why Map Changes Are Harder Than Cheats

Many map edits are not just passive bytes. Pokemon Red caches and derives state
when a map loads:

- map header pointers are resolved through banked ROM data
- block data is copied/decompressed into working buffers
- tiles, collision, sprites, warps, bg events, and object events are loaded
- scripts may set per-map state before the player gains control

If the player is already standing on a map, patching the backing ROM bytes will
not automatically update all of those cached runtime structures. The live loop
therefore needs one of these strategies:

- apply the ROM overlay, then trigger a normal map reload or warp
- apply a matching set of WRAM updates for the currently loaded map buffers
- reject the patch as requiring a reset/reload when it crosses risky surfaces

The first implementation should prefer "overlay then reload map" because it
uses existing game code to rebuild runtime state.

The current `live refresh-map` command implements that first no-disassembly
reload path by calling the existing `LoadMapData` routine from emulator state.
This is intentionally narrower than arbitrary routine calls: it only targets
ROM0 map reload while the player is outside battle and not mid-step.

## Text Layout For Live Patches

Dialogue edits can be deceptively expensive. Shortening one text block may move
every later label in the same text bank, which changes downstream pointer bytes
and forces `live apply-rom-diff` to patch thousands of shifted ROM bytes. The
browser emulator can often handle those relocation-heavy overlays cleanly, so
padding is not a hard requirement. It is still useful when we want smaller,
faster, easier-to-review patches with fewer unmapped trailing ranges.

This project does not need to optimize for real cartridge size during live
iteration. When it is convenient, prefer ROM layouts that trade a little space
for stable addresses:

- Use fixed-size text slots for volatile NPC or route dialogue. Reserve enough
  bytes for the expected edit surface, terminate the actual text normally, and
  fill the remaining bytes with harmless padding.
- When doing a quick live text tweak, prefer same-length or shorter in-place
  changes only if the unused tail remains valid padding and later labels do not
  move.
- For larger injected text, prefer a reserved live text pool: write the new text
  into padded free space, then patch the relevant text pointer or script pointer
  to that stable address.
- Add padding between per-map or per-route text groups when the area is expected
  to receive lots of live edits.
- Check `live-diff` before applying. Large `bytesChanged` or `rangeCount`
  values after a small dialogue edit usually mean labels moved instead of an
  isolated text slot changing. That does not automatically make the patch bad;
  it is a cue to mention the cost and decide whether live speed or source
  simplicity matters more for the moment.

The goal is not perfect packing. The goal is predictable live overlays with
small byte ranges and fewer follow-up turns when that predictability is worth
the extra padding.

## Diff Classification

The ROM diff layer should produce a semantic report before it applies anything:

```json
{
  "oldRom": "pokered.gbc",
  "newRom": "artifacts/live/pokered-live.gbc",
  "ranges": [
    {
      "bank": 3,
      "start": "0x52a1",
      "end": "0x52c7",
      "kind": "romx",
      "section": "Map Objects",
      "sources": ["data/maps/objects/PalletTown.asm"],
      "risk": "reload-map-required"
    }
  ]
}
```

Useful categories:

- `safe-rom-data`: static data not currently cached, or data that can be
  re-read by entering a menu/map/battle naturally
- `reload-map-required`: map blocks, objects, warps, or scripts for the active
  map
- `reset-required`: bank layout changes, vector code, map header table shape,
  or broad pointer movement
- `unsupported`: changed bytes cannot be mapped back to a known source/section

The report is as important as the patch. Codex should be able to tell the user
what is about to change and what kind of reload is needed.

## Server API

The preview server should expose local-only endpoints:

```text
GET  /api/live/session
POST /api/live/register
GET  /api/live/poll?sessionId=...
POST /api/live/respond
POST /api/live/command
```

All live endpoints are loopback-only. Mutating commands require an active
preview connection, validate payload sizes, and append a JSONL audit entry under
`artifacts/live/`. The first implementation uses HTTP polling so the repo does
not need a WebSocket dependency; the public contract can later move to
WebSockets without changing the CLI shape.

The server should resolve symbolic writes. The browser should receive only
validated low-level commands:

```json
{ "id": "42", "op": "writeMem", "address": 53325, "bytes": [1] }
{ "id": "43", "op": "patchRom", "bank": 3, "offset": 4771, "bytes": [0, 1, 2] }
{ "id": "44", "op": "press", "button": "a", "frames": 8 }
```

## Emulator Contract

A custom core wrapper should expose the same operations in browser and headless
contexts:

```text
load_rom(bytes)
step_frame(count)
set_buttons(mask)
read_u8(address)
write_u8(address, value)
read_range(address, length)
write_range(address, bytes)
patch_rom(bank, offset, bytes)
save_state()
load_state(bytes)
framebuffer_rgba()
```

Headless smoke tests now use the same vendored `binjgb` core as the browser
preview. The next step is to expose the exact same live-control contract through
both the browser rendezvous API and the headless runner.

## Implementation Sequence

1. Add a live-session server scaffold to `scripts/prompt_to_romhack.mjs`:
   loopback API, browser session registry, request/response forwarding, and
   audit logging.
2. Add a browser-side live client in `web/romhack-preview/` for status,
   screenshots, input, and capability reporting.
3. Keep symbol-aware state pokes in the headless `binjgb` path and mirror the
   API shape that the browser will use later.
4. Add `rebuild-diff` as a dry-run command that builds a new ROM into
   `artifacts/live/`, compares it with the preview ROM, and reports changed
   ranges.
5. Teach the diff reporter to map changed ranges back to `.map`/`.sym` section
   names and likely source files.
6. Harden the browser `binjgb` adapter into the stable live-control surface,
   then decide whether to keep it or replace the core behind the adapter with
   SameBoy.
7. Enable validated `patch_rom` for narrow data ranges, then add the map reload
   path.
8. Promote the shared adapter contract so browser preview, live patching, and
   automation expose one emulator surface.

## First Vertical Slice

The smallest convincing demo is:

1. Start the preview and reach Pallet Town.
2. Edit a Pallet Town map/object source file.
3. Build a new ROM.
4. Report the exact changed ROM ranges and classify them as map data.
5. Apply the overlay to the live core.
6. Trigger a map reload or warp so the user sees the changed map without
   manually restarting the preview.

If this works, the workflow has crossed from "Codex can make ROM hacks" to
"Codex can collaborate inside a running ROM."
