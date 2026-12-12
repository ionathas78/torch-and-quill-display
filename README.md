# Torch & Quill Display

A browser-based GM map and session notebook. The engine lives in this repository. Adventures are data and assets that can live in separate repositories.

## Run the prototype

From the repository root, run `python3 -m http.server 8000` and open [localhost:8000](http://localhost:8000). Lantern Keep opens automatically. The site can also be served from the root of a GitHub Pages project site.

- Pick a **Dungeon floor** to see its tiles. Use the tabs to switch between Map, Initiative, Dice & Awards, Session Log, and Settings. The Map keeps its floor and selection while you use another tab. Use the Left and Right arrow keys, Home, or End from a tab header to switch views. A newly loaded adventure opens on Map. Player view shows Map and Dice. Undo, Redo, Restart Adventure, and the reset commands are below it.
- Tap or click a shadow to explore it. The party travels along open connectors through explored tiles and known stairways, and its roster arrives with it. If the floor has multiple parties, the picker starts with the shortest open route and breaks ties by party order. If no party has an open route, the GM can reveal the tile without moving anyone, move a chosen party directly there, or cancel. Movement and reveal share one Undo step. Right-click or hold an explored tile to conceal it. A tile starts invisible and appears as an unlabeled shadow when it borders an explored location. Shadows show Fog. The browser-local **Settings** option **Reveal unexplored exit and stair markers through fog of war** is off initially. Turn it on to show navigation badges on shadowed tiles in GM view.
- Tap or click an explored tile to see its description and illustration. The Inspector lists markers in the tile with their descriptions. Select a marker for its details and session notes. **Adventure GM notes** lists the authored notes for the explored tile and selected marker above **Session GM notes**. Editing or resetting session notes leaves the authored notes intact. **Edit marker** changes a movable marker’s name, type, description, or image for this session and supports Undo and Redo. The **Map entity** picker lists markers on explored tiles, including on other floors.
- Choose an **Active traveler** for entity actions such as **Investigate** or **Disarm**. An attached PC approaches with their party. Reading details leaves everyone in place. If the way is blocked, the GM can interact without moving, move the traveler directly, or cancel.
- **Start combat with actor** includes the combatants already in the room. If the room has no party or PC, the setup brings the party in. Select any additional combatants to bring them into the room when combat starts. A single Undo restores the previous positions and battle.
- Click a tile to inspect the location, or click a marker to open its notes. Use **Show players** when sharing your screen. Players see the active floor and can inspect explored locations. The view hides GM controls, notes, and markers.
- Right-click or hold a tile and choose **Add marker** to place a Party, PC, NPC, Monster, Flag, Pin, Sticker, or Trap. Right-click or hold a marker for **Inspect**, **Remove**, or **Move**. After choosing Move, select an explored destination tile. Focus a tile and press Shift+F10 to open its action menu with the keyboard. You can switch floors between those two steps. Multiple markers can share a tile.
- **Undo** and **Redo** step through the saved change log. A continuous edit in the notes field counts as one change. A new edit after Undo replaces the forward entries. The log and its current position survive reloads on the same browser. If an adventure revision invalidates a history entry, Undo and Redo mark and skip it, then continue to the next usable entry. The status reports any skipped entries. **Session Log** copies the timeline of Party moves and GM tile reveals through the current Undo/Redo position. It is available in GM view. **Restore Fog** restores starting visibility. **Clear Tokens and Flags** clears movable markers, including pins and stickers, and keeps parties, their rosters, detached PCs, and fixed landmarks. **Reset GM Notes** clears notes independently. All three can be undone.
- Fog, marker additions and removals, locations, and notes autosave in the current browser, separately for each manifest URL and adventure ID.

- Open **GM Key** to read the authored overview and keyed notes for one floor, including unexplored rooms. **Follow Map** is the default. Choose a floor in **Notes floor** to read its key without moving the map. Entries follow room number and include authored marker notes at their starting location. **Floor GM notes** and **Overall GM notes** save as you type in this browser, separately for each adventure. The tab is available in GM view.

## Where the code lives

Start with [index.html](index.html), which loads [engine.js](engine.js). The engine wires up UI events and coordinates switching adventures.

| Responsibility | Files |
| --- | --- |
| Load and validate an adventure | [adventure-loader.js](adventure-loader.js) fetches the manifest. [adventure.js](adventure.js) validates it and resolves asset URLs. |
| Track initiative | [initiative.js](initiative.js) controls turns, rounds, and condition timing. [initiative-view.js](initiative-view.js) binds the tracker, order picker, and condition dialogs. |
| Present encounter and story events | [event-dialog.js](event-dialog.js) renders event messages, dice controls, teleport destinations, and cutscene slides. |
| Run a session | [session.js](session.js) applies commands, owns Undo/Redo, and publishes events. [rules.js](rules.js) handles exploration and encounter rules. |
| Read and write saves | [session-save.js](session-save.js) encodes saves, validates loaded state and history, and migrates legacy data. [session-storage.js](session-storage.js) queues browser writes and handles recovery. |
| Offer GM commands | [gm-commands.js](gm-commands.js) defines tile, connector, and marker actions for the Inspector and context menus. |
| Draw the map and work with markers | [map-view.js](map-view.js) renders the map. [inspector.js](inspector.js) shows details. [marker-editor.js](marker-editor.js) handles marker edits. |
| Roll a Gold Box character | [character-roller.js](character-roller.js) loads when the GM chooses **Roll a character**. [character-rules.js](character-rules.js) handles eligibility and stats. [character-buildout.js](character-buildout.js) handles gear, spellbooks, and secondary items. |

Use plain relative `.js` paths by default and keep one URL per module so different callers share the same browser module. The HTML entry script and on-demand character roller use release query strings. The entry page’s import map gives shared modules one versioned URL per release when their changes require it.

## Load a separate adventure

Enter its hosted manifest in **Adventure manifest**, or link directly to the engine with a URL-encoded `?adventure=...` parameter. The host must allow cross-origin manifest requests when the engine and manifest have different origins.

Copy [the sample adventure folder](adventures/lantern-keep/) as a starting point. A version 2 manifest contains an `id`, a `title`, one or more `floors`, and optional `entities`.

| Record | Fields |
| --- | --- |
| Floor | Unique `id`, display `name`, `size` as `[width, height]`, an `ingress` tile ID on that floor, a list of `tiles`, and optional `gmNotes` text for the GM Key floor overview |
| Tile | Adventure-wide unique `id`, display `name`, `kind` of `room` or `corridor`, `bounds` as `[left, top, width, height]`, a text `description`, `image` and `imageAlt` for rooms, optional `gmNotes`, `links`, and `revealed: true` |
| Entity | Unique `id`, display `name`, `type` of `party`, `pc`, `npc`, `monster`, `flag`, `pin`, `sticker`, `trap`, `room` (fixed), or legacy `token`, starting `tile` ID, `description`, and optional `gmNotes`, `fixed`, `image`, and `imageAlt` |

Bounds are drawing coordinates measured from the top left of a floor. They can be fractional. Tiles must fit within the floor and may touch without overlapping. A fresh adventure reveals the first floor’s ingress and shows its neighbors as Fog. Other floors begin with only their ingress visible as Fog. Revealing an ingress exposes its neighbors. Older manifests without an ingress keep their authored starting reveals and use the first revealed tile or first listed tile as ingress. Tiles sharing an edge on a floor are adjacent. Optional `links` list adjacent tile IDs across gaps or floors, such as the two ends of a stairway. Links work in both directions. Every tile in the template has a description, and every room has dedicated art. Set `corridorImage` on the floor or adventure for a shared hallway image. The template uses a separate shared image on stair tiles through their `image` fields. Relative image paths resolve against the manifest. Set `fixed: true` on an authored landmark to keep it at its manifest tile and prevent moving or removing it during play. Authored `room` tokens are always fixed. Put keyed treasure, monster populations, or encounter details in the optional `gmNotes` text on a tile or entity. These notes appear only in GM view, and the hosted manifest is public.

To convert a version 1 adventure, define room and corridor tiles for each floor, replace each entity's starting coordinates with its tile ID, and set the starting fog on individual tiles. For the bundled adventure, prior saves at the same URL carry forward notes and mapped marker locations. A previously revealed square reveals the whole tile containing it. Authors converting an adventure can set `migrateGridSave: true` when the first floor's tile bounds still match the original grid coordinates.


### Build an adventure from code

Use [the dungeon constructors](tools/dungeon-builder.mjs) from Node.js 22 or newer. The constructors return plain objects. An agent can add rooms, floors, and markers as it goes, then validate and export the result in one step.

Save this as `build-dungeon.mjs` in the repository root and run `node build-dungeon.mjs`. It creates `adventures/bell-keep/adventure.json` and reuses artwork from Lantern Keep.

```js
import { mkdir, writeFile } from "node:fs/promises";
import {
  dungeon, floor, room, stairwell, link, marker, trap,
  encounter, wandering, toDungeonJSON
} from "./tools/dungeon-builder.mjs";

const draft = dungeon("Bell Keep");
const entry = room("Gatehouse", [0, 0, 3, 2], {
  description: "The road ends at a weathered stone gate.",
  image: "../lantern-keep/keep-exterior.webp",
  imageAlt: "The stone keep at dusk"
});
const stairArt = "../lantern-keep/stone-stairwell.webp";
const stairs = stairwell("Bell Stair", [3, 0, 1, 2], { image: stairArt });
const landing = stairwell("Cellar Landing", [0, 0, 1, 2], { image: stairArt });
const stores = room("Stores", [1, 0, 3, 2], {
  image: "../lantern-keep/cellar-stores.webp",
  imageAlt: "Barrels and sacks in the cellar"
});

const ground = floor("Ground Floor", [4, 2], { ingress: entry });
ground.tiles.push(entry, stairs);
draft.floors.push(ground, floor("Cellar", [4, 2], {
  ingress: landing,
  tiles: [landing, stores],
  wanderingMonsters: wandering(20, [encounter("Lantern Rat", { weight: 2 })])
}));
link(stairs, landing);
draft.entities.push(
  marker("party", "The Company", entry),
  trap("Hidden Bell", stairs, {
    trigger: "A loose tread rings the bell.",
    gmNotes: "The cellar watch comes to investigate."
  })
);

const json = toDungeonJSON(draft);
await mkdir("./adventures/bell-keep", { recursive: true });
await writeFile("./adventures/bell-keep/adventure.json", json);
```

- **IDs.** Names produce lowercase, hyphenated IDs. Set `{ id: "west-landing" }` when names repeat or need a stable reference across renames. Tile IDs must be unique across the dungeon.
- **Layout.** Bounds are `[left, top, width, height]`. Tiles sharing an edge on a floor connect automatically. Use `link(fromTile, destination)` across gaps or floors. A destination, ingress, marker location, or secret path element can be a tile object or its ID. If a floor has no explicit ingress, export uses its first tile.
- **Details.** Tile constructors include a default description. Add room art and alt text as you finish each room. Set `corridorImage` on a floor or dungeon for shared corridor art. Use `marker("room", name, tile, options)` for a fixed landmark and the `gmNotes` option for keyed encounters.
- **Connectors.** Give tiles a `number` option, import `connector`, then append `connector("gate", [entry, stairs], { state: "closed" })` to `draft.connections` before export.
- **Secrets.** Import `secretRoute` and append `secretRoute("Hidden Door", [entry, stores])` to `draft.secrets` to define a secret door. Include hidden corridor tiles between the endpoints to make a secret passage.
- **Export.** `toDungeonJSON` runs the engine’s manifest validator before returning formatted JSON. It catches errors such as overlapping tiles and unknown destinations, and keeps image references relative to the manifest. With the local server running, open [the generated adventure](http://localhost:8000/?adventure=./adventures/bell-keep/adventure.json).

### Stairways and dungeon entrances

The display adds a fixed **Entrance / Exit** token at the first floor’s ingress and fixed **Stairway** tokens at both ends of ordinary cross-floor links. The order of `floors` determines the up and down arrows. In GM view, the fog setting can also show these tokens on tiles already visible as Fog. Hidden tiles stay invisible, and automatic tokens come from ordinary links. Author landmarks on explored routes where you want a badge for another kind of connection.

For additional entrances and exits, or to mark a stairway without an ordinary cross-floor link, add an entity with `type: "entrance"` or `type: "stairway"` and the target tile ID. These types are always fixed. An authored token of the same type on the same tile takes the place of the generated token. An optional `icon` can set its badge text, such as `"↑"`. A stairway marker can name an ordinary adjacent tile in `destination` and specify `direction` as `"up"` or `"down"` for stairs drawn within a single floor.

When Party or PC markers occupy an explored stair tile, its action menu offers **Go Up Stairs** or **Go Down Stairs**. The group travels together and the destination is explored. When they occupy an entrance or exit tile, **Exit** takes that group off the map. Undo restores the group to the exit.

### Party roster

Select a PC token on the same tile as a Party token and choose **Rejoin Party**. If multiple parties share the tile, choose a party by name. The PC stays in that party’s roster while it travels and its individual token comes off the map. Select the Party token and choose **Detach [PC name]** to place that PC on the party’s current tile. Both commands are available in the GM Inspector and the right-click or long-press menu. The roster, PC details, and notes are saved in the browser, and both commands support Undo and Redo. Choose **Clear Party Roster** in either menu to remove all PCs in that party from play in one undoable step. The party token stays in place. Removing a Party token or changing its type puts its roster back on that tile.

### AD&D 2e character roller

Turn on **Gold Box Character Creation** in **Settings**. This browser-local setting is off by default. Select a Party token in GM view and choose **Roll a character** from the Inspector or action menu. Method V rolls 4d6 and drops the lowest die. Each score selector swaps two rolls so you can assign the six totals. Method I rolls 3d6 in ability order. The roller checks race requirements against the original scores, applies racial adjustments, then uses the adjusted scores to check class, multiclass, and specialist options. Qualifying warriors roll for exceptional Strength when their sheet is generated. Close the hall and choose **Resume character** to pick up that party’s draft, even if you turned the setting off in between. **Start over** clears that draft. Drafts live on the current page and clear when you load an adventure.

Enter a character name and optionally a portrait URL. Choose **Next** to review the sheet. **Reroll gear** rolls a new loadout and updates its combat values while keeping the character’s ability scores, hit points, and learned spells. The dice log records the original picks and each reroll. **Join the Party** saves the new PC’s race, class, level, ability scores, and hit points. The Recruitment Hall uses a house rule that grants maximum Hit Dice at level 1. Multiclass PCs average their class die maxima and round down before adding the Constitution adjustment. The record also lists first-level spells per day, including Wisdom bonuses for priests and a specialty slot for specialist wizards.

Select a PC, NPC, or monster in the GM Inspector to track **Hit Points** and **Experience Points**. Set a maximum to start tracking HP on an existing marker. Damage and healing stay between zero and the maximum. Lowering the maximum caps current HP, and raising it leaves current HP where it is. XP starts at zero and cannot go below zero. Each adjustment is undoable.

Authors can set optional `hitPoints`, `maxHitPoints`, `experiencePoints`, and `initiativeBonus` on character markers. A marker with only a maximum starts at full HP. A monster’s `xp` field is still the reward for defeating it.

### Initiative Tracker

Open the **Initiative** tab and add characters on explored tiles. Choose **Start combat here** from a location’s actions to begin a new tracker with everyone there. Use **Start combat with actor** in the Inspector to start with only the selected actor. Starting with a Party marker includes that party’s PCs. If the tracker already holds combatants, either start command asks before replacing the battle. Use **Create Actor** in the tracker to add a monster, NPC, or PC to combat and place their marker on the combat location in one undoable action. If you opened the tracker from its tab, the selected explored location is used. PCs in the party roster are also available. Set a character’s **Total initiative bonus** in the Inspector. Roll individually or choose **Roll all** to reroll the entire list. You can also enter a final total directly. Use **Next turn**, **Previous turn**, or **Take turn** to choose who acts. Advancing past the final combatant starts the next round. Ties follow the order in which combatants were added. Use **Move up** and **Move down** to override the order without editing initiative totals. Move the active combatant past another combatant who has a total to let that combatant take the turn. The first combatant’s condition timers stay where they are. **Sort by initiative** restores automatic sorting.

The **Manual picker** is the default initiative method. When combat starts, choose **Pick** next to each combatant in turn order or enter a numeric total. Typed totals update the preview as you enter them. Editing a picked actor’s number moves that actor into the numeric order. The preview shows any remaining picks first. **Apply order** saves the picks and totals together for Undo. Use **Begin Turn** to start and **End Turn** to pass play. To show the dice controls, choose **Dice rolling** under **Initiative rules**.

Individual initiative is the default. Turn on **Party Initiative** for a shared roll and turn per party. Folded PCs and PCs sharing a tile with a single party use that party’s turn. The shared total is separate from the PCs’ individual rolls and can be set manually.

The default is `d20`, highest total first, with **Roll once per combat**. In **Initiative rules**, choose **Roll each round** if your game calls for fresh initiative. At the round boundary, the tracker clears the previous round’s totals and manual order. Roll, enter the new totals, or pick a new order before advancing. The GM can use Undo to return to the previous round’s order. The tracker saves with the session and its changes support Undo and Redo. Rolls appear in the dice log. Choose **End Combat** to clear the combatants, reset the round and turn, and return to the map. Use **Defeat Monster** on a monster’s row to confirm its defeat and collect its rewards without leaving the tracker. Undo restores the battle.

Right-click an individual combatant or choose **Actor actions** to apply damage, healing, or a condition. In Party Initiative, a shared row offers **Conditions** for each member. Set a condition’s name, type, optional GM note, and optional duration. Conditions appear as icons beside each actor’s name. Hover, focus, or tap an icon to see the condition and any time left. Choose a preset such as **Poisoned** or **Stunned**, or enter your own. You can upload a PNG, JPEG, GIF, or WebP icon up to 128 KB and save a custom preset in this browser for reuse across adventures.

Timed conditions default to **End of actor’s round**. They count down once when the round wraps, after the affected actor has taken a turn while the condition was active. **End of actor’s turn** counts down after each completed turn, including a shared party turn. Reviewing previous turns does not spend duration. An untimed condition stays until removed or combat ends. The tracker warns when a condition has one turn or round left and when it expires. The GM applies any resulting HP changes.

At the actor’s first turn each round, the tracker reminds the GM of active conditions and shows any **Rules text**. Check **Save each round** on a condition to include a saving throw reminder. The end-of-turn summary lists the conditions that affected the outgoing actor, including any that expired. In Party Initiative, the reminders and summaries identify the affected PCs individually.

Use **Battlefield conditions** to record encounter-wide effects. Rain and smoke include visibility reminders. Smoke and reinforcements use editable countdowns, and spreading fire repeats its countdown. You can also write a custom condition with an effect and an optional reminder when its counter ends. Battlefield counters advance at the end of each combat round. The GM resolves visibility changes, fire spread, and arriving reinforcements at the table.

A combatant is automatically **Bloodied** when current HP falls below half of maximum HP. Their name turns red and a Bloodied icon appears. Exactly half HP does not count.

### Session events

Subscribe with `session.events.addEventListener(name, listener)` and read `event.detail`. `session.combatEvents` is an alias for existing integrations. Notifications run synchronously after the session commits the change and advances its Undo cursor. Their payloads are snapshots. Saving to browser storage happens separately. During delivery, a synchronous command that would change session state reports failure. To initiate a follow-up command from a listener, schedule it with `queueMicrotask` so it runs after delivery. Undo and Redo keep their existing deferred behavior.

Each session command records its state changes together. Travel can include fog, trap resolution, or a change to the current initiative turn. A marker edit, defeat, removal, or dungeon exit also records any resulting changes to initiative in the same entry. Undo and Redo restore the recorded state without rolling dice again or replaying a cutscene. The dice log keeps actual rolls as an audit trail, including when the GM undoes the initiative totals those rolls produced.

| Events | What they report |
| --- | --- |
| `locationLeave`, `locationArrive` | Committed travel, with location ID, traveler IDs, and the action. Arrival also carries armed trap notices. Departure checks still occur in `Tile.leave()` during planning. |
| `tileRevealed`, `tileConcealed`, `fogRestored` | Changes to explored tiles, including reveals caused by travel and changes made by Restore Fog. |
| `featureActivated`, `flagChanged`, `secretDiscovered` | Room feature use, boolean flag changes with before/after values, and discovery of secret routes. |
| `connectionChanged`, `connectorTrapChanged`, `trapResolved` | Door and trap changes. Before/after values are stored overrides. A null override falls back to the authored default. A false connector-trap override suppresses an authored trap. |
| `markerAdded`, `markerEdited`, `markerRemoved`, `markersCleared`, `partyMemberJoined`, `partyMemberDetached` | Marker and roster edits. Bulk clearing reports one event. |
| `characterStatsChanged`, `actorDamage`, `actorHeal` | Stat edits and actual HP changes from Damage or Heal. Damage and healing include requested and applied amounts. |
| `cutsceneFinished`, `monsterDefeated`, `rewardGranted`, `rollRecorded` | Event completion, awarded items or XP, and dice results. |
| `adventureOpening`, `adventureExited`, `adventureRestarted`, `noteChanged`, `notesReset` | Adventure and note actions. |
| `initiativeChanged`, `combatRosterChanged`, `combatBegin`, `combatEnd` | Tracker commits, entry IDs added or removed, and combat lifecycle. |
| `roundBegin`, `roundEnd`, `turnBegin`, `turnEnd`, `turnSuspended` | The first turn opens round one. Later rounds open at the forward boundary, even when fresh initiative is required. A `turnEnd` with `completed: false` leaves the turn without spending it. `turnBegin.review` marks navigation through an already visited turn. Reordering a delayed actor emits `turnSuspended`. |
| `conditionApplied`, `conditionRemoved`, `conditionTick`, `conditionWarning`, `conditionExpired`, `conditionRoundBegin`, `conditionTurnEnd` | Actor condition changes and GM reminders. |
| `battlefieldConditionAdded`, `battlefieldConditionChanged`, `battlefieldConditionRemoved`, `battlefieldConditionTick`, `battlefieldConditionDue` | Battlefield condition edits, countdowns, and notices when a timer reaches zero. |
| `historyStepped` | Undo/Redo direction, whether an entry applied, how many were skipped, and the applied action when available. History steps restore state without replaying the original notifications. If a listener calls Undo or Redo, the request runs after the entire event batch. Listen for `historyStepped` to see the result of a queued request. |

Wizard spellbooks use the *Dungeon Master Guide* [random starting-spell option](https://naggaroth.daerma.com/2e/corerule-page=DD00337.htm.php.html). Roll 3d4 for the total, capped by Intelligence, including Read Magic and Detect Magic. Specialist wizards get one school spell automatically and use their learning chances and opposition schools for the remaining picks. Diviners use lesser divination as described in *The Complete Wizard’s Handbook*.

Undo removes the new PC in one step. The dice log keeps the rolls, including rerolls. The roller draws one proficient weapon and an armor outfit from a curated set of mundane starter gear. It gives permitted racial weapon favorites an extra chance in the draw. The record shows equipped AC, base THAC0, and weapon-specific THAC0 with ability and racial adjustments. A shield gets a separate AC value. Weapon damage codes use the equipped ammunition and any Strength damage modifier, with separate Small/Medium and Large target values when they differ. Bows start with 12 flight arrows and slings with 10 sling bullets, including when they’re drawn as a backup. Both use the ammunition damage. Multiclass wizards start with gear they can cast in, and rangers and thieves start with armor that preserves their class abilities.

The fighter table gives a secondary weapon. A ranged-only primary gets a melee backup, with light melee weapons preferred when the class allows them. A melee primary can get a ranged or light off-hand weapon. The thief table gives a secondary weapon or a single-use thief’s item with equal odds. When they draw a weapon, the same pairing rules apply. Armor Class and weapon-specific THAC0 on the record are for the primary loadout.

As a house rule, the Hall rolls one single-use item for a wizard, cleric, or bard. Wizards get one already-deciphered first-level combat scroll from a d10 table, filtered for specialist opposition schools. Clerics roll d6 for holy water, a healing potion, or a priest scroll. Bards roll d6 for a potion. Each character gets at most one secondary item. When more than one class has an eligible table, the Hall rolls once to pick a class table with equal odds, then rolls on that table. The item appears on the character record, and both rolls go into the dice log.

Choose which spells to prepare and finish the rest of the sheet at the table.

Rules reference is the *AD&D 2nd Edition Player’s Handbook*, Chapters 1–3. See [character generation](https://regalgoblins.com/2erules/PHB/DD01420.htm), [race eligibility](https://regalgoblins.com/2erules/PHB/DD01439.htm), [class minimums](https://regalgoblins.com/2erules/PHB/DD02352.htm), and [specialist requirements](https://regalgoblins.com/2erules/PHB/DD01474.htm).

### Restarting an adventure

**Restart Adventure** restores adventure markers, including defeated monsters and resolved traps. The current Party returns to the first floor’s entry with its name and edits. If a party has left through an exit, it can return there as well. When no Party marker remains, the adventure’s original Party marker is restored. Movable PC markers, including ones added during play, return to a Party roster. They can be detached again at the entry with their details and notes intact. Other added markers keep their positions and states. The GM’s notes, rolls, awards, and map exploration stay in the session. The opening plays again, and Undo can reverse the marker reset in one step.

### Opening and closing sequences

Use optional top-level `opening` and `closing` objects with a `title` and a nonempty `slides` array. Each slide accepts `text`, `image`, and `imageAlt` just like a Cutscene marker. The opening plays when a fresh session begins. The closing plays when the GM chooses **Exit**. An individual `entrance` entity can supply its own `closing` object for that exit, as the Smugglers’ Postern does in Lantern Keep. Internal stair travel continues the adventure.

### Token images

Set `image` and `imageAlt` on individual tokens in `entities`. Image paths resolve relative to `adventure.json`. To supply an optional portrait by marker type, declare it in the top-level `markerImages` object.

```json
{
  "markerImages": {
    "monster": { "image": "./images/goblin.webp", "imageAlt": "A goblin scout" }
  }
}
```

Set `"useDefaultImage": true` on an entity to use its type’s default. Omit `image` or set it to `null` when opting in. For a custom image, set `image` to its URL or path. An omitted or null image without `useDefaultImage: true` leaves the portrait hidden, including for older saves.

The marker editor offers **No image**, **Use adventure default**, and **Custom image**. New markers start on **No image**. **Use adventure default** is available once the current marker type’s default portrait has loaded. If the default is unavailable, the editor shows **No image**. Preparing a wandering encounter with authored art selects **Custom image** and fills in its URL. The Inspector hides the portrait when the chosen image is unavailable.

### Secret doors and passages

Add an optional top-level `secrets` list to the adventure manifest. Each entry has a unique `id`, a display `name`, and an ordered `path` of tile IDs. Two IDs define a secret door. Put unique, initially unexplored corridor tiles between the two endpoints to make a secret passage. Passage interiors cannot be floor ingress tiles. Secret routes control their own fog connections, including where tile edges touch.

The GM can right-click or hold an explored endpoint and choose **Reveal secret door** or **Reveal secret passage**. A revealed door appears in the Inspector at either explored endpoint. A discovered passage shows Fog at the entrance used for discovery, then exposes further tiles as they are explored. **Restore Fog** closes discovered secrets too. Discovery saves with the session and supports Undo and Redo.

### Doors and passages

Ordinary tile links are open passages. Give tiles unique positive integer `number` values to keep connector IDs stable as you edit the layout. The engine assigns missing numbers in floor and tile order, skipping numbers already assigned. Tile IDs such as `hall` still identify tiles in the manifest.

Use the top-level `connections` list to configure connectors. Each connector has two or more distinct tile IDs in `between`. Its ID is the sorted room numbers followed by a sequence letter. For example, `1-2-A` is the first door between rooms 1 and 2, and `1-2-B` is a separate door with the same endpoints. Use `sequence` to set a suffix. It defaults to `A`. A two-room entry without an explicit sequence configures an existing link or secret-route segment. Use an explicit sequence to add a new link between two nonadjacent rooms.

```json
{
  "between": ["gallery", "hall", "vault"],
  "kind": "gate",
  "name": "Gallery gate",
  "state": "closed",
  "facings": {"hall": "south", "vault": "west", "gallery": "east"}
}
```

Facings are optional and relative to the named tile. Use compass directions such as `north` or `southwest`, or use `up` or `down`. A multiway connector replaces the open passages that touching room edges would otherwise create among those rooms. Use an explicit tile link or authored connector for a separate route. All endpoints share the connector’s state and trap. Select the connector by ID in the Inspector and choose a destination when traveling through it.

A door can be `open`, `closed`, `locked`, `spiked`, `bashed`, `broken`, `shattered`, or `removed`. The last four states let travelers pass. Choose **Bash** on a closed, locked, or spiked door and record the result as **Bashed open**, **Broken open**, or **Shattered**. Close the result dialog to leave the door as it was. A bashed-open door can still be closed. Broken and shattered doors can be removed, and a removed door has no door actions. A passage can be `open` or `obstructed`. An optional `blockedReason` supplies the GM’s failed-travel message. Secret routes still use `secrets` for discovery.

Use `half-door`, `portcullis`, or `gate` as the connection kind when the barrier can be seen through. A party standing in an explored tile gets a one-tile view through these barriers, even when closed or locked. The map shows the visible room’s name and the Inspector shows its art. Its occupants, trap details, and exits stay hidden until the room is explored. Secret connections still need to be discovered first.

The Inspector combines authored room prose with current occupants in GM view and known exits. Open the tile’s action menu to change a connection’s state or travel through it with the Party and detached PCs on that tile. Changes support Undo and Redo. **Move [entity] here** remains a GM repositioning command.

In the GM Inspector, **Location actions** opens the same menu as right-click or long-press. Choose a known **Connector** to see its condition, open its **Connector actions** menu, or add or edit a trap. An authored connection can contain a `trap` with `name` and optional `trigger`, `effect`, and `trapState` fields. Traps start armed. Crossing a trapped connection with the Party or a detached PC shows one warning per trap. The GM can disarm, trigger, rearm, or remove it in the Inspector. Connector traps follow the crossing, so they are shared by both endpoints and do not appear as map markers.

### Boolean adventure flags

Declare named boolean defaults in the adventure's top-level `flags` object. The GM sees the action labels in an explored tile’s right-click or long-press menu. Using an action flips its flag. The optional `activeLabel` is the label used while the flag is true.

This fragment shows a key action on a gatehouse tile and a connection that opens when the key is inserted. Merge the fields into a complete adventure.

```json
{
  "flags": { "key_inserted": false },
  "conditionalLinks": [{ "between": ["gatehouse", "vault"], "flag": "key_inserted" }]
}
```

```json
{
  "id": "gatehouse",
  "flagActions": [{ "flag": "key_inserted", "label": "Insert key", "activeLabel": "Remove key" }],
  "variants": [{
    "flag": "key_inserted",
    "description": "The vault door stands open.",
    "image": "./open-vault.webp",
    "imageAlt": "An open vault door"
  }]
}
```

- A variant can override `description`, `image`, or `imageAlt`. Unspecified fields use the base tile, or an earlier matching variant. A later match takes precedence for the fields it supplies. Set `image: null` to hide the image.
- A conditional link controls fog adjacency between its two tiles, even if their edges touch. When enabled, it connects in both directions. Closing it keeps explored tiles visible. Use `"value": false` on a variant or link to match a false flag. The default match is true.
- Give a secret route an optional `flag` to turn on when the GM reveals it. The engine records the chosen entrance alongside the flag so fog still advances from that end. **Restore Fog** returns secret route flags to their starting values.
- Flags are saved with the session. Each toggle is one Undo or Redo step. Secret discovery and its flag change share one step. The player view uses the same artwork and descriptions for explored tiles.

The dungeon constructors accept `flags` and `conditionalLinks` as dungeon options, `flagActions` and `variants` as tile options, and a `flag` option on `secretRoute()`. Lantern Keep shows alternate artwork and text in the Vault after the GM reveals the Smugglers’ Passage.

### Trap flags

Choose **Trap** when adding a marker. Give it an optional trigger and choose **Armed**, **Disarmed**, or **Sprung**. The GM Inspector lists trap names on explored tiles. Select a trap to inspect its state and trigger. Moving a Party or PC token into a tile with an armed trap shows a **Check trap trigger** alert. The GM decides what happens and can update the trap through **Edit marker**. Trap details and alerts are visible only in GM view.

In a manifest, use a marker with `type: "trap"`, an optional `trigger` string, and an optional `trapState` of `armed`, `disarmed`, or `sprung`. The default is Armed. Lantern Keep includes a sample on the East Stair.


### GM commands and scripted events

- Right-click or hold an explored tile to **Move [entity] here**. A move uses the usual entry warning. **Teleport party and PCs** moves the whole group on a tile straight to a destination, including a different floor. A `teleport` marker can suggest a destination using its `destination` tile ID. Set a tile’s optional `teleportBlockedReason` to block teleporting out of it and show that text to the GM. This also applies to trap-driven teleportation.
- On a trap, **Disarm** shows its `disarmDC` and lets the GM mark it disarmed or trigger it. **Trigger Trap** shows `resolutionDC`. **Show Effect** marks it sprung, displays `effect`, and teleports Party and PC markers when `destination` is set. Trap difficulties can be numbers or short rules text.
- Monster and cutscene markers can include `loot` text, optional integer `xp`, and `next` as another monster or cutscene marker’s ID. **Defeat Monster** and **Finish cutscene** record the awards and remove their marker in one undoable step. Follow **Continue to…** to play the next event.
- A `cutscene` marker can include `slides`, an array of objects with `text`, `image`, and optional `imageAlt`. Include text, an image, or both on each slide. Manifest image paths resolve relative to the adventure. In the live marker editor, use HTTP(S) URLs in the slide JSON.
- Event markers can suggest a dice expression using `dice`. The GM may roll it or resolve the action at the table. **Dice and awards** accepts expressions such as `d20`, `2d6+3`, and `1d8-1`. Rolled dice, modifiers, totals, encounter chance checks, and encounter table results are saved in the dice log. Undo reverses adventure changes and awards while keeping a record of rolls already made.

Lantern Keep demonstrates the False Tread chute to the cellar and the Cellar Rat Pack’s transition to **When the Cellar Falls Quiet**.

### Investigable features

Use a `feature` marker for furniture, landmarks, inscriptions, or other things the party might examine. Give it an ordinary `description`. The GM can choose **Investigate** in the Inspector or marker menu. **Add marker** and **Edit marker** support as many skill checks as the feature needs.

- `investigation` is a list of checks. Each has a `skill` such as Spot, Listen, or Empathy, an optional `difficulty` as a number or text, and an optional `finding` for success. The GM adjudicates checks and chooses what to show.
- `discovery` is an optional general finding. `loot` and `xp` are optional. **Claim loot** records the award once without removing the feature. Undo reverses both the award and the claim. Restart clears claims on authored features.
- `next` can link a marker to a Cutscene by ID. Features offer it from **Investigate**. Other ordinary markers offer it as a GM command. Monsters and Cutscenes keep their existing completion chains and can also link to a Monster.

The fixed **Guardroom Cabinet** in Lantern Keep demonstrates two checks, a discovery, claimable loot, and a linked cutscene.

### Wandering monsters

Right-click or hold an explored tile and choose **Check for wandering monsters**. Enter a percentage from 0 to 100, then roll. Use **Generate Encounter** to roll directly on the table or the suggestion list. The display rolls 1–100 and an encounter is indicated when the roll is at or below the chance. If the floor has a table, a successful check automatically picks a weighted result. You can prepare a Monster marker from that result and confirm placement on the selected tile.

An optional floor-level `wanderingMonsters` object provides a default integer `chance` and an optional `table`. Each entry has a `name` and may include a `description`, positive integer `weight` (default 1), an `image` path relative to the manifest for the prepared Monster marker, or `noEncounter: true` for a harmless result. On a floor without a table, a successful check rolls on the built-in suggestion table:

| d10 | Suggestion |
| --- | --- |
| 1 | Phenomena |
| 2–3 | NPC |
| 4–5 | Trap / Passive |
| 6–7 | Minor |
| 8–9 | Moderate |
| 10 | Serious |

### Dice checks

Choose a roller and optionally enter a description, target, and difficulty. With a difficulty, the log shows the margin and the rolled outcome. A tie is a partial success. The extremes start at a margin of 5 on d20, 3 on 2d6, and 4 on 3d6. Other dice use 5/19 of their possible spread, rounded to the nearest whole number with a minimum of one. Gold Box Character Creation makes new difficulty checks roll-under or equal.

The GM can click a successful outcome to rule a partial success or a failed outcome to rule a success at a cost. Click again to restore the rolled outcome. Both the original roll and its margin are retained. Use **Add note** on any log entry to record what happened at the table.

Player view allows public rolls and shows public log entries. **Hidden Roll** and awards are visible in GM view. Older and automatically logged rolls default to GM-only.

### Workspace state

`Session.tabs()` owns the five live tabs. Each `WorkspaceTab` holds its view state and reads current data from the Session. The page binds each tab to its controls and keeps the panel mounted, preserving form drafts during navigation. The workspace subscribes to committed combat starts to activate Initiative. History replay leaves the active tab alone.

Loading an adventure creates a fresh workspace and detaches the old view subscriptions. Restarting the adventure uses the same Session and keeps workspace drafts. Tab selection and drafts stay outside adventure saves and Undo/Redo. Device settings continue to use the existing browser settings key.

Run the automated suite with `node --test`.
