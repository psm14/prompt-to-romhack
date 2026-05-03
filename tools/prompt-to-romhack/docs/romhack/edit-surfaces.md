# Useful Romhack Edit Surfaces

This is an initial map of the disassembly areas that are likely to matter for
prompt-driven romhacks.

## World And Maps

The world is spread across several file families:

- `constants/map_constants.asm` defines map ids and dimensions with
  `map_const NAME, width, height`.
- `data/maps/headers/*.asm` defines each map's tileset and edge connections
  with `map_header`, `connection`, and `end_map_header`.
- `maps/*.blk` stores the block layout for each map. These are binary block
  maps, not assembly.
- `data/maps/objects/*.asm` defines border blocks, warps, background events,
  visible object events, item balls, trainers, and `def_warps_to`.
- `scripts/*.asm` contains per-map behavior, text pointer tables, trainers,
  event checks, item rewards, forced movement, and battle triggers.
- `maps.asm` includes those pieces into ROM sections and is the easiest place
  to see whether a map has header, script, object, and block data.

Important macros live in `macros/scripts/maps.asm`.

Map layout edits should be treated as a four-part edit:

- Change the block layout in `maps/*.blk`.
- Check passability through tileset collision data in
  `data/tilesets/collision_tile_ids.asm` and
  `data/tilesets/pair_collision_tile_ids.asm`.
- Keep `warp_event` coordinates aligned with actual warp tiles from
  `data/tilesets/warp_tile_ids.asm` and door tiles from
  `data/tilesets/door_tile_ids.asm`.
- Keep the destination side consistent through `def_warps_to`.

Overworld edge movement is not stored as normal warps. Outdoor maps use
`connection` rows in the map headers, such as Pallet Town connecting north to
Route 1 and south to Route 21.

## Events And Progression

Progress is driven by flags, script variables, item checks, and object toggles:

- `constants/event_constants.asm` names persistent event bits.
- `constants/script_constants.asm` names per-map script states.
- `constants/toggle_constants.asm` names toggleable object ids.
- `data/maps/toggleable_objects.asm` maps object visibility to event-driven
  state, including item balls, Snorlax, legendary encounters, Rockets, Oak,
  starters, and one-time gifts.
- `data/events/hidden_events.asm` handles PCs, posters, bookshelves, gym
  statues, special hidden interactions, and some minigame logic.
- `data/events/hidden_item_coords.asm` lists hidden item coordinates.

Useful progression examples already visible in the disassembly:

- Oak's opening flow spans `scripts/PalletTown.asm`, `scripts/OaksLab.asm`,
  `data/maps/objects/PalletTown.asm`, and `data/maps/objects/OaksLab.asm`.
- Saffron guards check for drink items in route gate scripts such as
  `scripts/Route5Gate.asm`.
- Snorlax blockers are object toggles plus battle events in
  `scripts/Route12.asm`, `scripts/Route16.asm`, and matching object files.
- Cinnabar Gym is blocked by `SECRET_KEY` in `scripts/CinnabarIsland.asm`.
- Surf comes from `scripts/SafariZoneSecretHouse.asm`.
- Strength depends on `GOLD_TEETH` in `scripts/WardensHouse.asm`.
- Silph Co. card doors depend on `CARD_KEY` handling in
  `engine/events/card_key.asm` and floor scripts such as `scripts/SilphCo5F.asm`.

These are the surfaces most likely to softlock a hack if an item, warp, or map
block is moved without updating the dependency graph.

## Items

Item identity and behavior are split across:

- `constants/item_constants.asm` for ids, TMs, and HMs.
- `data/items/key_items.asm` for whether an item is treated as a key item.
- `data/items/prices.asm`, `data/items/marts.asm`, and
  `data/items/use_overworld.asm` for economy and item-use behavior.
- `data/maps/objects/*.asm` for visible item balls. In `object_event`, the
  optional seventh argument is the item id.
- `data/events/hidden_item_coords.asm` plus `data/events/hidden_events.asm`
  for hidden pickups.
- Map scripts for NPC gifts and conditional item rewards via `GiveItem`.

Key progression items to model early:

- `OAKS_PARCEL`
- `S_S_TICKET`
- `HM_CUT`
- `BIKE_VOUCHER` and `BICYCLE`
- `CARD_KEY`
- `SILPH_SCOPE`
- `POKE_FLUTE`
- `GOLD_TEETH`
- `HM_SURF`
- `HM_STRENGTH`
- `SECRET_KEY`
- Badge flags that unlock field move use.

## Pokemon, Moves, Trainers, Encounters

Battle and encounter edits have clean data surfaces:

- `data/pokemon/base_stats/*.asm` defines stats, types, catch rate, base exp,
  sprite pointers, level-1 moves, growth rate, and TM/HM compatibility.
- `data/pokemon/evos_moves.asm` defines evolution methods and level-up moves.
- `data/moves/moves.asm`, `data/moves/names.asm`,
  `data/moves/effects_pointers.asm`, and `constants/move_effect_constants.asm`
  define moves and effects.
- `data/wild/grass_water.asm` maps each map id to wild encounter data.
- `data/wild/maps/*.asm` contains encounter rates and level/species slots.
- `data/trainers/parties.asm` contains trainer party data by trainer class.
- `scripts/*.asm` binds map object trainers to trainer classes and party
  indexes through `object_event` arguments and `trainer` headers.

Good early hack targets:

- Starter choices in Oak's Lab.
- Route 1 and Viridian Forest wild encounters.
- Gym leader parties and TM rewards.
- Trade evolutions in `data/pokemon/evos_moves.asm`.
- TM/HM compatibility in base stats.

## Text, Graphics, Audio

- Main text is in `text/`, `data/text/`, and per-map `scripts/*.asm` files.
- Character encoding constraints are in `constants/charmap.asm`.
- Source images are mostly PNGs under `gfx/`; build outputs such as `.2bpp`,
  `.pic`, and tilemaps are generated artifacts.
- Tilesets use `gfx/tilesets/*.png` and `gfx/blocksets/*.bst`.
- Music and SFX live under `audio/`, with ids in `constants/music_constants.asm`.

Text edits are low risk when they stay within the existing charmap and text
macros. Map graphics are higher risk because block layout, collision, and warp
tiles must keep agreeing with each other.
