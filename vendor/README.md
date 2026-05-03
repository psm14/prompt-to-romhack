# Vendor Directory

`scripts/prompt-to-romhack.mjs vendor-rgbds` downloads RGBDS 1.0.1 release assets here at runtime.

The generated `vendor/rgbds/` tree is ignored by git so the plugin repository stays small while still giving the plugin a repeatable, pinned local toolchain.

RGBDS is MIT licensed. The downloader writes the upstream license text into each platform cache as `LICENSE.rgbds`; keep that file with the binaries if you redistribute a populated cache.
