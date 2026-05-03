# ROM Hack Knowledge Base

This folder is the working catalog for turning this disassembly into a
Codex-friendly romhack workspace and, later, a Codex plugin.

## Current Baseline

- `node scripts/prompt_to_romhack.mjs doctor` passes on this machine.
- The existing helper can build, serve, and preview Red/Blue ROMs.
- The first useful plugin layer should be read-only analysis tools before
  broad generators: map graph extraction, reachability checks, progression
  audits, and smoke-test orchestration.

## Catalog

- [Edit surfaces](edit-surfaces.md) lists the main disassembly areas worth
  modifying for romhacks, with concrete file paths and data shapes.
- [Game logic](game-logic.md) catalogs battle math, move effects, encounters,
  trainer AI, menus, and other engine rules that affect hack balance.
- [Scripts and dialogue](scripts-and-dialogue.md) explains map scripts, text
  scripts, conversation branches, object toggles, and cutscene movement.
- [Playability tools](playability-tools.md) proposes Node helper commands that
  can answer questions like "can I still reach this map?" and "did moving this
  key item create a softlock?"
- [Emulator-only limits](emulator-only-limits.md) documents which cartridge,
  hardware, and engine limits can be ignored, stretched, or lifted when the
  target is an emulator instead of a physical cartridge.
- [Headless emulator testing](headless-emulator-testing.md) sketches a fast,
  symbol-driven emulator harness for runtime smoke tests, state inspection, and
  test-only state patching.
- [Live patch loop](live-patching.md) sketches the rendezvous API and ROM-diff
  overlay workflow for prompting changes into an already running preview.

## Working Rule

Every tool should preserve a simple trust ladder:

1. Parse the disassembly into an inspectable model.
2. Run static checks against that model.
3. Build the ROM.
4. Optionally launch the browser preview or an emulator smoke script.

The static model will not catch everything, but it should catch boring,
expensive mistakes before a human has to play through them.
