# Notices

This repository's own source code, documentation, and plugin metadata are released under the MIT License in `LICENSE`.

This plugin does not include Pokemon game ROMs, generated ROM outputs, or the `pokered` or `pokeyellow` disassemblies. The bootstrap script clones disassembly workspaces from the configured Git URL at setup time.

Bundled preview and headless emulator assets are under `tools/prompt-to-romhack/web/romhack-preview/vendor/`. They are from `binjgb` by Ben Smith, licensed under MIT; see `LICENSE.binjgb` in that directory.

RGBDS is not committed to this repository. `scripts/prompt-to-romhack.mjs vendor-rgbds` downloads RGBDS 1.0.1 release assets from `https://github.com/gbdev/rgbds/releases/tag/v1.0.1` into the ignored `vendor/rgbds/` directory and stores the upstream MIT license text as `LICENSE.rgbds` beside the downloaded binaries.

Pokemon, Game Boy, and related names are used descriptively for compatibility with user-provided disassembly checkouts. This project is not affiliated with, endorsed by, or sponsored by Nintendo, Game Freak, Creatures, or The Pokemon Company.
