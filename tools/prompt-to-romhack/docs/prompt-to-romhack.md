# Prompt to Romhack Loop

This repo can be driven as a "prompt a Pokemon romhack" workspace by keeping the first loop small:

1. Change the disassembly.
2. Build a ROM with RGBDS.
3. Load the ROM in the local browser with a web emulator.
4. Play enough of the result to catch breakage before moving on.

Pokemon Red and Blue are monochrome Game Boy ROMs with Super Game Boy support,
not native Game Boy Color games. The preview uses the repo-vendored `binjgb`
WebAssembly core with a GBC-style color curve for the browser play loop.

## Quick start

Check local tools:

```sh
node scripts/prompt_to_romhack.mjs doctor
```

Build vanilla Red and start a local preview server:

```sh
node scripts/prompt_to_romhack.mjs preview --rom red --allow-missing-logo
```

Open the printed `http://127.0.0.1:.../web/romhack-preview/` URL in the local browser. The server serves the repo root so the preview page can fetch `pokered.gbc` directly after each build. For visual review of an actual hack, generate a custom non-official title logo under `web/romhack-preview/assets/` and pass it with `--logo` instead of using `--allow-missing-logo`.

The preview page is designed to fit the viewport without scrolling. Status is hidden by default; hover the small status control in the lower-right corner to see emulator, palette, and Gamepad API state. The desktop layout keeps the hack title in a reserved header area above the emulator. On mobile/coarse-pointer devices, the emulator stays at the top inside the safe area and a virtual gamepad appears over the title area.

Controller input uses the browser Gamepad API on localhost. If you use Codex's in-app browser on macOS, Codex needs to be enabled in System Settings -> Privacy & Security -> Input Monitoring before the browser can see native controllers. After changing that permission, restart Codex or reconnect the controller, then press a controller button while the preview has focus. If the browser sees a controller, the status panel prints the controller id plus live button/axis changes; if it stays at `none detected`, the controller is not reaching the browser layer.

The preview maps native gamepad buttons directly into the owned emulator
adapter. There is no synthetic keyboard bridge in the normal path.

For a themed romhack preview, you may generate a unique title logo with an image generation workflow, save the final PNG under `web/romhack-preview/assets/`, then pass it through the helper:

```sh
node scripts/prompt_to_romhack.mjs preview --rom red --title "Hack Title" --logo /web/romhack-preview/assets/hack-title-logo.png --romhack-id hack-title
```

Keep each hack's preview logo distinct from official Pokemon branding: monster-catching and handheld RPG energy are fine, but avoid official logo lettering, ball emblems, character art, or mascots.

The preview helper enforces this by default. `doctor` warns when no generated
preview title logo is present under `web/romhack-preview/assets/`, and
`preview`/`serve` fail before opening the browser unless a single local image is
available there or an explicit `--logo` is passed. `--allow-missing-logo` exists
only for mechanical testing where visual review is not part of the loop.

The preview persists cartridge SRAM across page reloads. The `--romhack-id`
value is the stable save identity, so keep it the same across rebuilds for a
single playthrough. The browser mirrors saves in IndexedDB and the local helper
stores the authoritative copy under `artifacts/saves/<romhack-id>/slot0.sav`.

While that preview is open, the agent can also reach the running emulator through
the local live rendezvous API:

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

The helper reads the current preview server from `artifacts/live/session.json`
or accepts `--server http://127.0.0.1:PORT`. Live button presses advance the
emulator for the requested number of frames while the button is held, so scripted
input does not depend on browser timer jitter. `apply-rom-diff` writes an
automatic save-state checkpoint before patching and keeps the active overlay
SHA-1 aligned with repeated source-build-apply cycles when every changed byte
is live-applicable. `refresh-map` is the no-disassembly path for visible map
updates: it checkpoints the emulator, calls the existing ROM0 `LoadMapData`
routine through a temporary WRAM trampoline, then resumes at `OverworldLoop`.

For controller-only debugging, open:

```text
http://127.0.0.1:<port>/web/gamepad-test/
```

That page polls `navigator.getGamepads()` directly, independent of the preview
adapter. It is the quickest way to separate a macOS/browser permission problem
from an emulator input-mapping problem.

For a build-only verification:

```sh
node scripts/prompt_to_romhack.mjs build --rom red
```

The helper prints the ROM SHA-1. A vanilla build should match `roms.sha1`; edited hacks are expected to differ.

## What is scaffolded

- `scripts/prompt_to_romhack.mjs` checks RGBDS, builds ROM targets through the existing `Makefile`, and serves the preview.
- `web/romhack-preview/index.html` loads the selected `.gbc`, displays the
  hack title or an explicitly supplied title-logo PNG above the emulator, and
  hosts the preview shell.
- `web/romhack-preview/preview.js` adapts the vendored `binjgb` WebAssembly
  core to canvas rendering, direct keyboard/touch/gamepad input, save-state
  helpers, SRAM persistence, memory reads/writes, screenshot capture, and the
  future live patch control surface.
- `.codex/skills/prompt-to-romhack/SKILL.md` and `.claude/skills/prompt-to-romhack/SKILL.md` give agents the repeatable edit/build/play loop for future prompts.

## Next instrumentation targets

The useful next layer is not a giant generator. It is a set of narrow, trustworthy references and scripts that turn common romhack requests into inspectable edits:

- A map-editing guide that points from route/town names to `maps/`, object events, warps, scripts, and text.
- A Pokemon data guide for stats, learnsets, evolutions, wild encounters, trainer parties, and move effects.
- Text and charmap notes for safe dialogue edits.
- Sprite and tileset notes for the PNG to `2bpp`/`pic` build pipeline.
- Smoke-test save states or browser checklists for title screen, new game, first map load, first battle, and menu open.

The growing catalog for those notes lives under `docs/romhack/`.

For now, the vanilla flow is deliberately simple so every later automation can be judged against the same standard: did it build, did it load, and can a person play the changed ROM in the browser?
