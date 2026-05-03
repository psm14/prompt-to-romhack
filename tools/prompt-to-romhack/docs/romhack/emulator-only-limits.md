# Emulator-Only Limit Expansion Notes

This note answers a practical romhack question: if the release target is an
emulator, not a physical Game Boy cartridge, which limits can we loosen and
what would it take to make those loosened limits useful in this repo?

The short version: emulator-only targeting lets us ignore cartridge production
constraints, flash-cart compatibility, retail save-chip sizes, battery life,
and "will this fit on a real board?" pressure. It does not automatically remove
the Game Boy CPU, PPU, memory map, timing, or the engine's one-byte table and
save-format assumptions. Those limits can be lifted too, but only by either
retargeting to CGB hardware features or defining a custom emulator contract.

## Current Baseline

This checkout currently builds Red with:

```make
RGBFIXFLAGS += -jsv -n 0 -k 01 -l 0x33 -m MBC3+RAM+BATTERY -r 03
```

That produces a normal MBC3 cartridge profile with 32 KiB SRAM. The linker
layout currently names ROM banks through `$2C`, so the vanilla-sized ROM is far
below the usual emulator-supported ceiling.

The preview uses the repo-vendored `binjgb` WebAssembly core, so a good default
target is still a normal `.gb`/`.gbc` image that mainstream emulator cores
understand.

## Limits We Can Mostly Ignore

### Cartridge board availability

If there is no cartridge, we do not need an available donor board, a particular
MBC chip, a compatible flash cart, ROM mask size, SRAM package size, battery
life, or manufacturing cost. This makes large ROMs, large SRAM, and mapper
choices a design decision instead of a sourcing decision.

### Conservative retail mapper choice

Pokemon Red uses an MBC3-style setup here, but emulator support for MBC5 is
common. MBC5 is the best first expansion target because it is still a normal
Game Boy mapper while raising the comfortable ROM ceiling to 8 MiB and SRAM to
128 KiB. That is enough space for lots of new maps, scripts, trainers, music,
graphics, extra text, optional postgame regions, and alternate campaigns.

### Boot/branding hardware strictness

Emulators often run without an official boot ROM, but the ROM header still
matters because emulator cores use it to choose mapper, color mode, and save
handling. Keep `rgbfix -v` in the build unless we intentionally own a custom
loader path. The global checksum is less important for ordinary emulators than
for special compatibility targets such as Stadium-style validation.

### Exact physical display behavior

If the hack is emulator-first, we can choose brighter palettes, color
correction settings, scaling, overlays, borders, and preview UI without caring
whether the image matches a DMG LCD, GBC LCD, or SGB on a CRT. That does not
change in-ROM PPU limits, but it gives the release presentation more room.

### Real link cable and accessory timing

If the hack does not support real hardware, link cable, printer, IR, rumble,
and RTC behavior can be narrowed to "whatever the selected emulator supports."
Or they can be repurposed as emulator-side features if we control the preview
runtime.

## Limits That Still Exist Without A Custom Emulator

### The 16-bit address space

The CPU still sees fixed windows: 16 KiB fixed ROM, 16 KiB switchable ROM,
8 KiB VRAM, 8 KiB external RAM window, 8 KiB WRAM on DMG, 127 bytes HRAM, and
OAM. More cartridge ROM or SRAM means more banks, not a flat address space.

### PPU shape

The display is still 160x144. VRAM is tile-based. The normal object system is
still limited by OAM size and scanline timing. Large portraits, richer UI, and
animation are possible, but they need banked asset streaming and careful VRAM
loading rather than just larger source PNGs.

### Engine data widths

Many Pokemon Red limits are engine/data-format limits, not cartridge limits:

- Map ids fit under `$ff`; `LAST_MAP` is `$ff`.
- Species, moves, items, trainers, text ids, map ids, and many indexes are
  byte-sized.
- Party length is 6, move count is 4, box size is 20, and the save format is
  built around those constants.
- Map object events are capped at 16 in `constants/map_data_constants.asm`.
- Sprite state tables reserve 16 sprite state structs.
- Bag and PC item capacity are fixed in `constants/menu_constants.asm`.

These can be changed, but each one is a schema migration. The hard part is not
adding a constant; it is finding every save, UI, battle, transfer, and table
iteration path that assumes the old width.

## Expansion Path 1: MBC5 Within Normal Emulator Support

This is the best first move if we want more creative room without building a
custom emulator.

### What It Gives Us

- Up to 8 MiB ROM in the standard header size table.
- Up to 128 KiB SRAM using the standard RAM size table.
- Compatibility with mainstream GB/GBC emulators is much more likely than with
  a custom mapper.
- Enough space to stop playing bank-Tetris for text, maps, graphics, music,
  and tooling metadata.

### Repo Work

1. Change the header profile in `Makefile` from:

   ```make
   -m MBC3+RAM+BATTERY -r 03
   ```

   to something like:

   ```make
   -m MBC5+RAM+BATTERY -r 04
   ```

   `-r 04` means 128 KiB SRAM in the standard header table.

2. Extend `layout.link` with additional `ROMX` banks or move expandable
   content into floating `ROMX` sections and let `rgblink` place them.

3. Update bankswitch helpers before using banks above 255. MBC5 uses a 9-bit
   ROM bank number: the low 8 bits are written to `$2000`, and bit 8 is written
   to `$3000`. The current code mostly writes `BANK(...)` to `rROMB`/`$2000`,
   which is fine only while reachable banks stay under 256.

4. Audit save code before using SRAM banks beyond the current 4-bank design.
   `ram/sram.asm` currently uses one bank for sprite/Hall of Fame buffers, one
   for main save/current box data, and two for the twelve PC boxes.

5. Add tooling checks:

   - warn if any referenced ROM bank is above `$ff` but the MBC5 high-bit path
     is not enabled
   - report SRAM bank usage by section
   - fail if save sections exceed declared header RAM size

### Creative Payoff

- More regional maps without deleting existing content.
- New monster/trainer graphics without constantly recompressing around bank
  pressure.
- Longer dialogue and alternate story routes.
- Multiple campaign variants in one ROM selected by save data or menu choice.
- Richer Hall of Fame, replay logs, encounter history, or optional challenge
  modes in extra SRAM.

## Expansion Path 2: CGB-Only Or CGB-Enhanced Build

This keeps the Game Boy family target but stops being a monochrome Red/Blue
compatibility hack.

### What It Gives Us

- CGB color palettes instead of SGB/DMG colorization.
- A second VRAM bank. Bank 1 can hold tile data, and its tilemap range stores
  tile attributes for bank 0 maps.
- Banked WRAM in the `$D000-$DFFF` region.
- Optional double-speed CPU mode.
- CGB DMA paths that make larger visual updates easier.

### Repo Work

1. Add a CGB target in `Makefile`, probably separate from `red`, using
   `rgbfix -c` for CGB-compatible or `rgbfix -C` for CGB-only.

2. Decide whether the hack should still boot in DMG mode. If not, prefer
   CGB-only so code can assume CGB registers exist.

3. Add explicit palette, VRAM-bank, and WRAM-bank management instead of relying
   on emulator colorization.

4. Expand the preview helper to pass the intended hardware mode to the emulator
   and document that the hack is CGB-targeted.

### Creative Payoff

- Real color areas, not just palette tinting.
- More expressive UI and battle presentation.
- More temporary RAM for world simulation, procedural generation, or richer
  menu state.
- Faster decompression and script processing if double speed is adopted
  carefully.

## Expansion Path 3: Custom Mapper Or Custom Emulator Contract

This is where emulator-only targeting becomes genuinely unconstrained, but it
also becomes a platform project.

### TPP1-Style Mapper

RGBDS already documents TPP1 as a homebrew mapper that is intended as a
superset of common MBCs. The public TPP1 spec describes sizes up to 1 GiB ROM
and 2 MiB SRAM, plus optional RTC and rumble-style features.

This is attractive for huge content archives, but it is not a mainstream
compatibility path. We would need to confirm or implement support in the exact
emulator core used by the preview and by players.

### Host-Assisted Emulator Features

If we control the emulator wrapper, the ROM can treat selected addresses,
serial messages, SRAM pages, or unused mapper registers as a mailbox to the
host. The host can then provide features that a Game Boy never had:

- high-resolution title art, maps, codex pages, achievements, and overlays
- streamed music or ambient audio mixed outside the APU
- large external save JSON for quest logs, flags, screenshots, or seeds
- seeded randomizers and daily challenges
- debug menus and live inspectors for development builds
- accessibility features such as expanded text, alternate fonts, and input
  remapping

The ROM should still remain playable if these host features are missing unless
the hack is explicitly branded as "for this emulator wrapper only."

### Repo Work

1. Choose the host protocol: serial bytes, SRAM mailbox, mapper registers, or a
   patched emulator API.

2. Add a feature-detection handshake so the ROM can show a clear message if the
   emulator wrapper is missing.

3. Keep the emulator fork or wrapper in the repo, versioned with the hack, so
   the ROM and runtime cannot drift apart.

4. Add automated smoke tests that boot the ROM in the custom runtime and verify
   the handshake, save, load, and fallback paths.

### Creative Payoff

- A "Game Boy soul, modern shell" release with optional modern presentation.
- Huge data-driven campaigns where the ROM is the core engine and the host is
  the content/service layer.
- Better creator tools: live quest-state inspection, replay capture, scripted
  smoke tests, and screenshotable debug overlays.

## Expansion Path 4: Engine Schema Lifts

These are possible with or without MBC5, but larger ROM/SRAM makes them more
worthwhile.

### More Species

Hard because species ids, Pokedex bitfields, names, base stats, evolutions,
cries, palettes, dex order, icons, encounters, trainers, and save data all
assume byte-sized species ids. Adding species inside the existing unused holes
is much cheaper than exceeding `$ff`.

Recommendation: first reclaim unused Gen 1 index holes; then, if more are
needed, design a full extended-species table rather than widening every
species id in place.

### More Moves

Hard for the same reason: move ids are bytes, party structs store four moves
and PP slots, battle UI assumes four choices, AI loops over `NUM_MOVES`, and
TM/HM compatibility is bit-packed.

Recommendation: adding new moves within the byte id space is manageable. More
than four moves per Pokemon is a separate battle UI/save-format project.

### More Maps

Moderate until `$ff`. `constants/map_constants.asm` already asserts that map
ids do not overlap `LAST_MAP`. There are unused map ids, and MBC5 gives enough
ROM room for more map headers/scripts/objects/block data.

Recommendation: add maps inside the current byte id space first. A true
multi-world model can be built by treating a "region id" as script/save state
while keeping active map ids byte-sized.

### More Objects Per Map

Moderate-to-hard. `MAX_OBJECT_EVENTS` is 16 and sprite state tables also
reserve 16 structs. Raising it touches WRAM layout, object loading, collision,
sprite updates, OAM staging, and on-screen sprite pressure.

Recommendation: prefer scripted object paging for dense scenes. Raise the hard
limit only if a hack really needs many simultaneous interactive objects.

### Larger Inventory And Storage

Moderate. Bag capacity, PC item capacity, PC boxes, and Hall of Fame capacity
are all stored in RAM/SRAM structures with UI assumptions.

Recommendation: extra SRAM is useful here. Add new optional storage pages
rather than widening the first save format blindly.

## Suggested Roadmap

1. Add an emulator-target matrix to docs: `DMG-compatible`, `CGB-only`,
   `MBC5-expanded`, and `custom-wrapper`.

2. Make an MBC5 branch target that still builds and boots vanilla Red.

3. Add static audits for ROM bank count, SRAM bank count, banks above `$ff`,
   and save section sizes.

4. Move one low-risk content family, such as extra text or optional maps, into
   new high banks to prove the workflow.

5. Decide whether CGB-only is a product goal. If yes, build a separate CGB
   rendering/palette slice instead of mixing it into every ordinary hack.

6. Only after MBC5/CGB are comfortable, consider a custom mapper or host
   protocol. That is the fun moonshot, but it should not be the first tool we
   reach for.

## Sources

- Pan Docs, cartridge header, mapper types, ROM size, and RAM size:
  https://gbdev.io/pandocs/The_Cartridge_Header.html
- Pan Docs, Game Boy memory map and CGB VRAM/WRAM bank notes:
  https://gbdev.io/pandocs/Memory_Map.html
- Pan Docs, CGB VRAM banks and double speed:
  https://gbdev.io/pandocs/CGB_Registers.html
- Pan Docs, rendering modes and VRAM/OAM accessibility:
  https://gbdev.io/pandocs/Rendering.html
- RGBDS `rgbfix` options for mapper, RAM size, CGB flags, padding, and TPP1:
  https://rgbds.gbdev.io/docs/v1.0.0/rgbfix.1
- RGBDS `rgblink` ROM0/ROMX/WRAM placement behavior:
  https://rgbds.gbdev.io/docs/v1.0.0/rgblink.1
- `binjgb`, the current preview core:
  https://github.com/binji/binjgb
- Libretro SameBoy core docs for mainstream accurate-emulator feature support:
  https://docs.libretro.com/library/sameboy/
- TPP1 mapper specification:
  https://github.com/aaaaaa123456789/tpp1
