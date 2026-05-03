# Game Logic Notes

This file tracks engine behavior that matters when a hack changes balance,
rules, move effects, or progression assumptions.

## Battle Damage

Primary files:

- `engine/battle/core.asm`
- `constants/battle_constants.asm`
- `data/moves/moves.asm`
- `data/moves/effects_pointers.asm`
- `data/types/type_matchups.asm`
- `data/battle/critical_hit_moves.asm`

Implemented helper commands:

```sh
node scripts/prompt_to_romhack.mjs battle-audit
node scripts/prompt_to_romhack.mjs damage-calc --attacker PIKACHU --defender GEODUDE --move THUNDERSHOCK --level 12
```

These commands rebuild their battle model from the current checkout. After a
hack changes move rows, type matchups, or base stats, rerun them; no checked-in
cache is required.

The player path is:

1. `PlayerCalcMoveDamage`
2. `CriticalHitTest`
3. `GetDamageVarsForPlayerAttack`
4. `CalculateDamage`
5. `AdjustDamageForMoveType`
6. `RandomizeDamage`
7. `MoveHitTest`

The enemy has a parallel path through `EnemyCalcMoveDamage`.

The neutral damage formula implemented by `CalculateDamage` is effectively:

```text
damage = (((((level * 2) / 5 + 2) * power * attack) / defense) / 50) + 2
```

Important details:

- Neutral pre-type damage is capped at `999`.
- Moves with zero base power skip ordinary damage calculation.
- `EXPLODE_EFFECT` halves the defender's defense before damage, with a minimum
  divisor of 1.
- Physical vs special is type-based: move types at or above `SPECIAL` use the
  Special stat.
- Reflect and Light Screen double the defending stat before calculation.
- Critical hits reset modified offensive and defensive stats to base values and
  double the attacker's level for damage.
- Stats too large for one byte are scaled down by dividing attacker and defender
  stats by 4, but the comments call out wraparound and divide-by-zero risks.

`AdjustDamageForMoveType` then applies:

- STAB as `floor(damage * 1.5)`.
- Type multipliers from `TypeEffects`, scaled by 10.
- Dual-type interactions by applying each matching type pair in sequence.
- A miss flag if extreme resistance reduces tiny damage to zero.

`RandomizeDamage` multiplies damage by a random value from `217` through `255`,
then divides by `255`. It returns without changing damage if damage is `0` or
`1`.

The first `damage-calc` implementation models ordinary damaging moves with
default DV 15, stat exp 0 stats. It also reports fixed/special-damage effects
as notes because moves such as SonicBoom, Dragon Rage, Seismic Toss, Night
Shade, Psywave, and Super Fang bypass some or all of the ordinary formula.

## Critical Hits

`CriticalHitTest` uses the attacker's base Speed from the species header.

Key quirks:

- Regular critical chance is based on base Speed.
- High-critical moves come from `data/battle/critical_hit_moves.asm`.
- Focus Energy has the Gen 1 bug: it shifts the crit chance down instead of up.
- High-critical moves can cap the probability at `255/256`.

This means hacks that change base Speed change both turn order and crit rate.
It also means changing the high-critical table is a large balance lever.

## Accuracy And Evasion

`MoveHitTest` and `CalcHitChance` handle accuracy:

- Swift bypasses accuracy checks.
- X Accuracy bypasses accuracy/evasion checks.
- The target being invulnerable from Fly/Dig makes most moves miss.
- Mist blocks many stat-down effects.
- Even max accuracy is checked against a random byte, so normal "100 percent"
  accuracy is still `255/256`.
- Accuracy and evasion stage ratios are applied through
  `StatModifierRatios`.

Hack implication: changing move accuracy values in `data/moves/moves.asm` is
simple, but "never miss" behavior usually belongs in move effects, not the
percentage field.

## Move Effects

Move rows in `data/moves/moves.asm` are:

```asm
move ANIMATION, EFFECT, POWER, TYPE, ACCURACY_PERCENT, PP
```

The effect id dispatches through `MoveEffectPointerTable` in
`data/moves/effects_pointers.asm`, with handlers mostly in
`engine/battle/effects.asm` and `engine/battle/move_effects/*.asm`.

Important effect families:

- status effects: sleep, poison, burn, freeze, paralysis, confusion
- stat stage changes
- drain, recoil, Pay Day, Bide, Rage, Disable, Mimic, Metronome
- multi-turn and multi-hit moves
- trapping moves
- Reflect, Light Screen, Mist, Haze, Substitute, Transform
- fixed or special damage: SonicBoom, Dragon Rage, Seismic Toss, Night Shade,
  Super Fang, Psywave, OHKO moves

Many effect handlers run their own hit test or side-effect probability. A tool
that audits move changes should inspect both the move row and the effect handler.

## Trainer Battles

Relevant files:

- `home/trainers.asm`
- `scripts/*.asm`
- `data/trainers/parties.asm`
- `data/trainers/special_moves.asm`
- `engine/battle/trainer_ai.asm`

Map scripts define trainer headers with the `trainer` macro. Visible trainer
objects in `data/maps/objects/*.asm` point to trainer class and party index
through the optional `object_event` arguments.

`TalkToTrainer`, `TrainerEngage`, and `CheckFightingMapTrainers` are common
entry points. This matters because a trainer can be triggered by direct talk or
line of sight, and both need valid event flags and text pointers.

## Encounters

Relevant files:

- `engine/battle/wild_encounters.asm`
- `engine/overworld/wild_mons.asm`
- `data/wild/grass_water.asm`
- `data/wild/maps/*.asm`
- `data/wild/good_rod.asm`

Wild data is selected by map id. Each map table defines grass and water
encounter rates plus level/species slots. Good first checks:

- maps with grass or water tiles should have intentional encounter data
- maps without encounters should point to `NothingWildMons`
- early routes should not become impossible because catchable or beatable
  species disappear

## Field Moves And Overworld Rules

Relevant files:

- `engine/overworld/cut.asm`
- `engine/overworld/cut2.asm`
- `engine/overworld/push_boulder.asm`
- `engine/overworld/ledges.asm`
- `engine/overworld/special_warps.asm`
- `engine/overworld/player_state.asm`
- `data/tilesets/cut_tree_blocks.asm`
- `data/tilesets/ledge_tiles.asm`
- `data/maps/force_bike_surf.asm`
- `data/maps/badge_maps.asm`

Progression checks need to model more than walkable tiles:

- Cut trees are block swaps, not normal object events.
- Strength boulders interact with collision and scripted switch events.
- Surf and bike restrictions can be forced by coordinate lists.
- Ledges are directional.
- Some warps are special engine behavior, not only `warp_event` rows.

## Tool Ideas

- `battle-audit`: report changed moves, changed type chart rows, changed crit
  tables, and likely balance risks.
- `damage-calc`: evaluate damage ranges using the actual Gen 1 formula and
  known quirks.
- `encounter-audit`: summarize wild encounter changes by map and flag missing
  early-game availability risks.
- `trainer-audit`: verify trainer object references, trainer header flags, and
  party indexes.
- `field-move-audit`: report Cut, Surf, Strength, ledge, and forced bike/surf
  gates relevant to reachability.
