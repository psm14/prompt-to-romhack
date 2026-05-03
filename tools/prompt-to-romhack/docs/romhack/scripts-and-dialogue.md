# Scripts And Dialogue

Pokemon Red map logic is not a single declarative scripting language. It is a
set of assembly state machines, text command streams, object tables, and engine
helpers. This makes it flexible, but it means verifier tools need to parse
several layers.

## Map Script State Machines

Primary files:

- `scripts/*.asm`
- `macros/scripts/maps.asm`
- `macros/scripts/events.asm`
- `constants/event_constants.asm`
- `constants/toggle_constants.asm`
- `data/maps/toggleable_objects.asm`

Implemented helper commands:

```sh
node scripts/prompt_to_romhack.mjs script-graph --map OAKS_LAB
node scripts/prompt_to_romhack.mjs cutscene-audit
```

`script-graph` rebuilds a per-map state table from the current script file and
annotates each state with detected transitions, text ids, movement calls, event
ops, object toggles, and input locks. `cutscene-audit` scans script files for
movement lists, forced joypad movement, `MoveSprite`, `wJoyIgnore`, and object
toggle hotspots.

Most scripted maps start by enabling text boxes, reading a per-map script state
variable, and jumping through a pointer table:

```asm
	call EnableAutoTextBoxDrawing
	ld hl, SomeMap_ScriptPointers
	ld a, [wSomeMapCurScript]
	jp CallFunctionInTable
```

Maps with trainer battles often use `ExecuteCurMapScriptInTable`, which returns
the next script id into the same per-map state variable.

`def_script_pointers` starts a local constant list. Each `dw_const` both writes
the function pointer and defines the matching `SCRIPT_*` id. That means script
ids are local to their table and are not centrally listed in
`constants/script_constants.asm`.

Common states:

- default idle logic
- start battle
- end battle
- post-battle reward
- player moving / NPC moving
- cleanup / noop

## Text Pointers And Conversation Branches

Text tables use `def_text_pointers`, where ids start at 1. Object events,
background events, signs, hidden events, and scripts eventually feed a text id
into `DisplayTextID` in `home/text_script.asm`.

Simple text:

```asm
SomeText:
	text_far _SomeText
	text_end
```

Branching text uses `text_asm`:

```asm
SomeNPCText:
	text_asm
	CheckEvent EVENT_SOMETHING
	jr nz, .already_done
	call YesNoChoice
	ld a, [wCurrentMenuItem]
	; ...
	jp TextScriptEnd
```

Useful patterns:

- `YesNoChoice` stores the selected menu item in `wCurrentMenuItem`.
- `GiveItem` usually receives `lb bc, ITEM, quantity` and returns carry on
  success.
- `CheckEvent`, `SetEvent`, `ResetEvent`, and reuse variants manipulate
  `wEventFlags`.
- `TextScriptEnd` returns a tiny `text_end` stream to the text engine.
- `PickUpItemText` is a shared text entry that runs `predef PickUpItem`.

Example conversation branches:

- `scripts/PokemonFanClub.asm` alternates fan bragging state with event flags
  and gives the Bike Voucher from the chairman.
- `scripts/BillsHouse.asm` uses Yes/No text, sets Bill's script state, hides
  and shows Bill's Pokemon/human forms, then gives the S.S. Ticket.
- `scripts/MtMoonB2F.asm` branches on the fossil chosen and hides the other
  fossil with a toggle.

## Special Text Commands

Text macros live in `macros/scripts/text.asm`; the command interpreter is in
`home/text.asm` and `home/text_script.asm`.

Important commands:

- `text_far` references text in another bank.
- `text_asm` switches from text commands to assembly.
- `text_ram`, `text_bcd`, and `text_decimal` print runtime values.
- `text_promptbutton`, `text_waitbutton`, `text_pause`, and `text_dots` control
  pacing.
- `sound_get_item_1`, `sound_get_key_item`, and related commands play common
  reward sounds.
- `script_mart`, `script_pokecenter_nurse`, `script_bills_pc`,
  `script_players_pc`, `script_pokecenter_pc`, `script_prize_vendor`,
  `script_cable_club_receptionist`, and `script_vending_machine` dispatch to
  special UI/event handlers.

Hack implication: text is executable. A dialogue edit that looks like copy can
change event flow if it touches `text_asm` blocks or special scripts.

## Cutscenes And Forced Movement

Forced movement uses a few related mechanisms:

- `MoveSprite` copies NPC movement bytes to `wNPCMovementDirections` and sets
  `BIT_SCRIPTED_NPC_MOVEMENT`.
- Player movement is often simulated by writing joypad masks to
  `wSimulatedJoypadStatesEnd` and calling `StartSimulatingJoypadStates`.
- Longer movement scripts use RLE lists and
  `wNPCMovementScriptPointerTableNum`.
- Many scripts poll `wStatusFlags5` until movement finishes.
- `wJoyIgnore` disables player input during cutscenes.
- `predef HideObject` and `predef ShowObject` sync the visible object state.

Examples:

- `scripts/PalletTown.asm` and `engine/overworld/auto_movement.asm` escort the
  player into Oak's Lab.
- `scripts/OaksLab.asm` chains Oak entry, player entry, starter choice, rival
  movement, rival battle, and Pokedex handoff.
- `scripts/PewterCity.asm` prevents the player from leaving before Brock and
  has NPCs escort the player toward the museum or gym.
- `scripts/BillsHouse.asm` moves Bill into and out of the machine.
- `scripts/MtMoonB2F.asm` moves the Super Nerd to take the other fossil.

Verifier implication: a cutscene audit needs to track every state transition
that writes `w*CurScript`, every movement list ending in `-1`, every wait on
`BIT_SCRIPTED_NPC_MOVEMENT`, and whether input gets restored.

## Object Visibility

Objects can be present in `data/maps/objects/*.asm` but hidden by initial
toggle state in `data/maps/toggleable_objects.asm`.

Common gotchas:

- Item balls marked with `X` in `constants/toggle_constants.asm` are not
  usually toggled by map scripts; pickup handling deactivates them through the
  object list.
- NPCs and blockers such as Snorlax, Rockets, Oak, Bill, Daisy, fossils, and
  gift Pokemon often have explicit toggle constants.
- If a script hides or shows an object, the object id must still match the
  map's `object_const_def` order.

## Trainer Sight

Trainer engagement logic lives in `engine/overworld/trainer_sight.asm` and
`home/trainers.asm`.

Trainer checks depend on:

- visible on-screen sprite state
- facing direction
- line alignment with the player
- view range from the `trainer` macro
- trainer event flag
- battle text/end text/after text pointers

Moving trainers without updating their object direction, range, or surrounding
collision can create trainers who never engage, engage from unintended places,
or block narrow paths after battle.

## Tool Ideas

- `script-graph`: parse each `*_ScriptPointers` table and list state ids,
  functions, and writes to `w*CurScript`.
- `dialogue-graph`: parse text pointer tables and `text_asm` blocks to extract
  Yes/No branches, item gifts, event checks, and event writes.
- `cutscene-audit`: find movement lists, `MoveSprite`,
  `StartSimulatingJoypadStates`, `wJoyIgnore`, and object toggles; warn when a
  state can disable input without a visible reset.
- `object-toggle-audit`: verify toggle constants still match object order for
  maps that changed object tables.
- `trainer-sight-audit`: detect trainer objects whose sight lines are blocked,
  face the wrong way, or have invalid trainer headers.
