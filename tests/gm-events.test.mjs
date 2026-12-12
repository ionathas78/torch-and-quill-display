import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ConditionLibrary, battlefieldPresets, conditionPresets } from "../condition.js";
import { readAdventure } from "../adventure.js";
import { rollDice } from "../event-data.js";
import { checkWandering, generateEncounter } from "../rules.js";
import { Session } from "../session.js";

const data = JSON.parse(await readFile(new URL("../adventures/lantern-keep/adventure.json", import.meta.url)));
const url = "https://example.test/adventure.json";
const adventure = readAdventure(data, url);
const freshSession = () => new Session(adventure, url, () => null);

test("exploration chooses the closest party and moves its roster in one undoable step", () => {
  const session = freshSession();
  const room = session.tile("east-stairs");
  assert.equal(session.actor("party").addMember({
    id: "scout", type: "pc", name: "Scout", description: "", image: null
  }), true);
  session.tile("west-stairs").reveal();
  session.tile("cross-hall").reveal();
  assert.equal(session.addMarker({ id: "near-party", type: "party", name: "Vanguard", description: "", image: null }, "cross-hall"), true);
  assert.equal(session.addMarker({ id: "other-floor", type: "party", name: "Downstairs", description: "", image: null }, "cellar-stairs"), true);
  assert.deepEqual(room.explorationParties().map(({ id, distance }) => [id, distance]),
    [["near-party", 1], ["party", 3]]);
  assert.equal(session.addMarker({ id: "rat", type: "monster", name: "Rat", description: "", image: null }, room.id), true);

  const travel = room.exploreWith(session.actor("party"));
  assert.equal(travel.ok, true);
  assert.ok(travel.events.at(-1).traps.some(trap => trap.id === "stair-trap"));
  assert.equal(session.positionOf("scout"), room.id);
  assert.equal(session.positionOf("near-party"), "cross-hall");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("scout"), "entry");
  assert.equal(session.isExplored(room.id), false);
  assert.equal(session.redo(), true);
  assert.equal(session.positionOf("scout"), room.id);
  assert.equal(room.startCombat(), true);
  assert.deepEqual(new Set(session.initiative.view.rows.map(row => row.name)), new Set(["Scout", "Rat"]));
});

test("exploration keeps party order for equal routes and cannot cross a closed door", () => {
  const session = freshSession();
  const room = session.tile("watch-room");
  session.tile("west-stairs").reveal();
  session.tile("cross-hall").reveal();
  session.moveMarker("party", "cross-hall");
  assert.equal(session.addMarker({ id: "second", type: "party", name: "Second", description: "", image: null }, "cross-hall"), true);
  assert.deepEqual(room.explorationParties().map(({ id }) => id), ["party", "second"]);
  assert.equal(session.changeConnection("cross-hall", "watch-room", "closed"), true);
  assert.equal(room.explorationParties()[0].distance, Infinity);
  assert.equal(room.exploreWith(session.actor("party")).ok, false);
  assert.equal(session.positionOf("party"), "cross-hall");
  assert.equal(session.isExplored(room.id), false);
});

test("a party follows a known stairway when exploration starts on the next floor", () => {
  const session = freshSession();
  const landing = session.tile("cellar-stairs");
  assert.equal(landing.explorationParties()[0].distance, Infinity);
  session.tile("west-stairs").reveal();
  assert.deepEqual(landing.explorationParties().map(({ id, distance }) => [id, distance]), [["party", 2]]);
  assert.ok(landing.exploreWith(session.actor("party")).ok);
  assert.equal(session.positionOf("party"), landing.id);
  assert.equal(session.isExplored(landing.id), true);
  assert.equal(session.explorationActions().at(-1).type, "traverse-stairs");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.isExplored(landing.id), false);
});

test("the GM can reposition a party to an unreachable room and undo the reveal and move together", () => {
  const session = freshSession();
  const party = session.actor("party");
  const landing = session.tile("cellar-stairs");
  assert.equal(party.addMember({ id: "scout", type: "pc", name: "Scout", description: "", image: null }), true);
  assert.deepEqual(landing.explorationParties().map(({ id, distance }) => [id, distance]), [["party", Infinity]]);
  assert.equal(landing.exploreWith(party).ok, false);
  assert.ok(landing.exploreWith(party, { reposition: true }).ok);
  assert.equal(session.positionOf("scout"), "cellar-stairs");
  assert.equal(session.isExplored("cellar-stairs"), true);
  assert.equal(session.explorationActions().at(-1).type, "move-marker");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("scout"), "entry");
  assert.equal(session.isExplored("cellar-stairs"), false);
});

test("Lantern Keep's vault starts behind a locked door", () => {
  const session = freshSession();
  session.tile("vault-hall").reveal();
  assert.ok(session.moveMarker("party", "vault-hall"));
  const vault = session.tile("vault");
  const door = session.connectionsAt("vault-hall").find(exit => exit.destination === "vault");
  assert.equal(door.state, "locked");
  assert.equal(vault.visibility, "hidden");
  assert.equal(vault.exploreWith(session.actor("party")).ok, false);
  assert.equal(session.changeConnection("vault-hall", door.id, "closed"), true);
  assert.equal(session.changeConnection("vault-hall", door.id, "open"), true);
  assert.equal(vault.exploreWith(session.actor("party")).ok, true);
  assert.equal(vault.visibility, "explored");
  assert.equal(session.positionOf("vault-silver-purse"), "vault");
});

test("the selected traveler persists and an attached PC approaches with their party", () => {
  const session = freshSession();
  const party = session.actor("party");
  assert.equal(session.activeTravelerId, "party");
  assert.equal(party.addMember({ id: "scout", type: "pc", name: "Scout", description: "", image: null }), true);
  assert.equal(session.selectActiveTraveler("scout"), true);
  session.tile("west-stairs").reveal();
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.activeTravelerId, "scout");
  assert.equal(restored.activeTraveler().id, "party");
  assert.equal(restored.tile("west-stairs").approachWith(restored.activeTraveler()).ok, true);
  assert.equal(restored.positionOf("scout"), "west-stairs");
  assert.equal(restored.positionOf("party"), "west-stairs");
  assert.equal(restored.actor("party").detachMember("scout"), true);
  assert.equal(restored.activeTraveler().id, "scout");
  assert.equal(restored.tile("entry").approachWith(restored.activeTraveler()).ok, true);
  assert.equal(restored.positionOf("scout"), "entry");
  assert.equal(restored.positionOf("party"), "west-stairs");
});

test("combat with a target includes the whole tile and optional arrivals in one undo step", () => {
  const session = freshSession();
  const targetTile = "west-room";
  session.tile(targetTile).reveal();
  for (const [id, type, tile] of [["scout", "pc", targetTile], ["local-npc", "npc", targetTile], ["ally", "npc", "entry"]]) {
    assert.equal(session.addMarker({ id, type, name: id, description: "", image: null }, tile), true);
  }

  assert.equal(session.combatSetupFor("lantern-rat").required, undefined);
  assert.equal(session.startCombatWith("lantern-rat", ["ally"]), true);
  assert.deepEqual(new Set(session.initiative.view.rows.map(row => row.name)),
    new Set(["Lantern Rat", "scout", "local-npc", "ally"]));
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.positionOf("ally"), targetTile);
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("ally"), "entry");
  assert.equal(session.initiative.view.rows.length, 0);
});

test("combat with a target brings the party when no PCs are present", () => {
  const session = freshSession();
  session.tile("west-room").reveal();
  assert.equal(session.actor("party").addMember({ id: "scout", type: "pc", name: "Scout", description: "", image: null }), true);
  const setup = session.combatSetupFor("lantern-rat");
  assert.equal(setup.required.id, "party");
  assert.equal(setup.approach.ok, false);
  assert.equal(session.startCombatWith("lantern-rat", ["missing"]), false);
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.startCombatWith("lantern-rat"), true);
  assert.equal(session.positionOf("party"), "west-room");
  assert.deepEqual(new Set(session.initiative.view.rows.map(row => row.name)), new Set(["Lantern Rat", "Scout"]));
  assert.equal(session.lastLocationEvents.at(-1).type, "arrive");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("scout"), "entry");
  assert.equal(session.initiative.view.rows.length, 0);
});

test("inspector exits identify stairs without travelers and preserve other connector types and fog", () => {
  const session = freshSession();
  assert.deepEqual(session.tile("west-stairs").exits(), []);
  for (const tile of ["west-stairs", "east-stairs", "cross-hall"]) session.changeExploration(tile, true);
  assert.deepEqual(session.stairDestinations("west-stairs"), []);
  const westernExits = session.tile("west-stairs").exits();
  const cellar = westernExits.find(exit => exit.destination === "cellar-stairs");
  assert.equal(cellar.kind, "stairway");
  assert.match(cellar.destinationName, /unexplored area/);
  assert.equal(westernExits.find(exit => exit.destination === "entry").kind, "passage");
  assert.equal(session.tile("east-stairs").exits().find(exit => exit.destination === "toll-room").kind, "stairway");
  const hallExits = session.tile("cross-hall").exits();
  assert.equal(hallExits.find(exit => exit.destination === "watch-room").kind, "door");
  assert.equal(hallExits.find(exit => exit.destination === "west-room").kind, "portcullis");
  assert.equal(session.connectionsAt("west-stairs").find(exit => exit.destination === "cellar-stairs").kind, "passage");
});

test("a sprung trap teleports every traveler on its tile atomically across floors", () => {
  const session = freshSession();
  const source = "east-stairs";
  const destination = "cellar-stairs";
  for (const [id, type] of [["guide", "pc"], ["porter", "npc"]]) {
    assert.equal(session.addMarker({ id, type, name: id, description: "", image: null }, source), true);
  }
  session.changeExploration(source, true);
  assert.equal(session.moveMarker("party", source)[0].id, "stair-trap");
  const trap = session.actor("stair-trap");
  assert.equal(trap.trigger().ok, true);
  assert.equal(trap.trigger().ok, false);
  assert.equal(session.positionOf("party"), destination);
  assert.equal(session.positionOf("guide"), destination);
  assert.equal(session.positionOf("porter"), source);
  assert.equal(session.isExplored(destination), true);
  assert.equal(session.marker("stair-trap").trapState, "sprung");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), source);
  assert.equal(session.positionOf("guide"), source);
  assert.equal(session.isExplored(destination), false);
  assert.equal(session.marker("stair-trap").trapState, "armed");

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.redo(), true);
  assert.equal(restored.positionOf("party"), destination);
  assert.equal(restored.marker("stair-trap").resolutionDC, "12");
  assert.equal(restored.teleport(destination, "vault"), true);
  assert.equal(restored.positionOf("guide"), "vault");
  assert.equal(restored.isExplored("vault-hall"), false);
});

test("event rewards and marker removal survive reload and undo together", () => {
  const session = freshSession();
  const cutscene = { id: "welcome", type: "cutscene", name: "Welcome", description: "", image: null,
    slides: [{ text: "A message from the watch." }], loot: "A map", xp: 5, next: "lantern-rat" };
  assert.equal(session.addMarker(cutscene, "entry"), true);
  const scene = session.actor(cutscene.id);
  assert.equal(scene.icon, "▤");
  assert.equal(scene.finish(), true);
  assert.equal(scene.finish(), false);
  assert.equal(session.marker(cutscene.id), undefined);
  assert.deepEqual(session.awards, [{ name: "Welcome", loot: "A map", xp: 5 }]);
  assert.equal(session.completeEvent("cellar-rat-pack"), true);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.awards.length, 2);
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker("cellar-rat-pack").next, "cellar-quiet");
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker(cutscene.id).next, "lantern-rat");
  assert.equal(restored.marker(cutscene.id).slides[0].text, "A message from the watch.");
  assert.equal(restored.awards.length, 0);
});

test("direct encounters skip the percentage roll and logged dice results survive Undo and reload", () => {
  const table = adventure.floors.get("keep").wanderingMonsters;
  let calls = 0;
  const generated = generateEncounter(table, () => { calls += 1; return 0.9; });
  assert.equal(calls, 1);
  assert.equal(generated.roll, undefined);
  assert.equal(generated.tableRoll, 3);
  assert.equal(generated.result.name, "Lantern Rat Pack");
  assert.deepEqual(checkWandering(table, 0, () => 0), { roll: 1, hit: false });
  assert.equal(rollDice("200d20"), undefined);
  assert.deepEqual(rollDice("2d6-1", () => 0.5), { rolls: [4, 4], modifier: -1, total: 7 });

  const session = freshSession();
  session.changeExploration("west-stairs", true);
  session.logRoll("GM roll", "2d6-1: [4, 4] − 1 = 7");
  session.undo();
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.rolls[0].result, "2d6-1: [4, 4] − 1 = 7");
  assert.equal(restored.canRedo, true);
});


test("fixed traps can be disarmed and restored without becoming movable", () => {
  const revised = structuredClone(data);
  revised.entities.find(entity => entity.id === "stair-trap").fixed = true;
  const prepared = readAdventure(revised, url);
  const session = new Session(prepared, url, () => null);
  assert.equal(session.actor("stair-trap").disarm().ok, true);
  const restored = new Session(prepared, url, () => session.serialize());
  assert.equal(restored.marker("stair-trap").trapState, "disarmed");
  assert.equal(restored.marker("stair-trap").fixed, true);
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker("stair-trap").trapState, "armed");
});

test("the opening is shown once, while a dungeon exit is undoable across reloads", () => {
  const session = freshSession();
  assert.equal(session.beginOpening(), true);
  assert.equal(session.beginOpening(), false);
  assert.match(adventure.opening.slides[0].image, /keep-exterior.webp$/);
  assert.equal(session.exitDungeon("west-stairs"), false);
  assert.equal(session.exitDungeon("entry"), true);
  assert.equal(session.marker("party"), undefined);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.beginOpening(), false);
  assert.equal(restored.canExit("entry"), false);
  assert.equal(restored.undo(), true);
  assert.equal(restored.positionOf("party"), "entry");
  assert.equal(restored.canExit("entry"), true);
  assert.equal(restored.redo(), true);
  assert.equal(restored.marker("party"), undefined);
  assert.deepEqual(restored.explorationActions(), [{ type: "exit-dungeon", tile: "entry", name: "The Fellowship" }]);
  assert.equal(new Session(adventure, url, () => "{}").beginOpening(), false);
});

test("stair commands follow their links, reveal arrivals and move the whole group", () => {
  const session = freshSession();
  assert.deepEqual(session.stairDestinations("west-stairs"), []);
  session.changeExploration("west-stairs", true);
  session.moveMarker("party", "west-stairs");
  assert.equal(session.addMarker({ id: "pc", type: "pc", name: "Scout", description: "", image: null }, "west-stairs"), true);
  assert.deepEqual(session.stairDestinations("west-stairs"), [{ tile: "cellar-stairs", direction: "down", floor: "Cellar" }]);
  assert.deepEqual(session.traverseStairs("west-stairs", "cellar-stairs"), []);
  assert.deepEqual(session.lastLocationEvents.map(({ type, locationId, travelers }) =>
    [type, locationId, travelers]), [
    ["leave", "west-stairs", ["party", "pc"]],
    ["arrive", "cellar-stairs", ["party", "pc"]]
  ]);
  assert.equal(session.positionOf("party"), "cellar-stairs");
  assert.equal(session.positionOf("pc"), "cellar-stairs");
  assert.equal(session.isExplored("cellar-stairs"), true);
  assert.equal(session.isExplored("vault-hall"), false);
  assert.equal(session.stairDestinations("cellar-stairs")[0].direction, "up");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("pc"), "west-stairs");
  assert.equal(session.isExplored("cellar-stairs"), false);

  session.changeExploration("east-stairs", true);
  session.moveMarker("party", "east-stairs");
  assert.deepEqual(session.stairDestinations("east-stairs"), [{ tile: "toll-room", direction: "down", floor: "Ground floor" }]);
  assert.deepEqual(session.traverseStairs("east-stairs", "toll-room"), []);
  assert.equal(session.stairDestinations("toll-room")[0].direction, "up");
});

test("the concealed postern has an exit-specific scene once explored", () => {
  const session = freshSession();
  assert.equal(session.exitAt("entry").closing, undefined);
  assert.equal(adventure.closing.title, "Leaving Lantern Keep");
  assert.equal(session.exitAt("smuggler-run"), undefined);
  assert.equal(session.canExit("smuggler-run"), false);
  session.changeExploration("vault", true);
  assert.equal(session.discoverSecret("smuggler-route", "vault"), true);
  assert.equal(session.exitAt("smuggler-run"), undefined);
  session.changeExploration("smuggler-run", true);
  assert.equal(session.exitAt("smuggler-run").closing.title, "By the Smugglers’ Postern");
  assert.match(session.exitAt("smuggler-run").closing.slides[0].image, /stone-passage.webp$/);
  session.moveMarker("party", "smuggler-run");
  assert.equal(session.exitDungeon("smuggler-run"), true);
  assert.equal(session.marker("party"), undefined);
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), "smuggler-run");
});

test("restart returns a renamed party, folds away PCs, and restores authored encounters", () => {
  const draft = structuredClone(data);
  draft.entities.find(entity => entity.id === "party").tile = "west-stairs";
  draft.entities.push({ id: "scout", name: "Scout", type: "pc", tile: "west-room", description: "" });
  const prepared = readAdventure(draft, url);
  const session = new Session(prepared, url, () => null);
  assert.equal(session.beginOpening(), true);
  session.changeExploration("cellar-stairs", true);
  session.moveMarker("scout", "cellar-stairs");
  session.moveMarker("party", "entry");
  assert.equal(session.editMarker("party", { ...session.marker("party"), name: "The Night Watch" }), true);
  assert.equal(session.addMarker({ id: "away-scout", type: "pc", name: "Away Scout", description: "", image: null },
    "cellar-stairs"), true);
  session.addMarker({ id: "guest", type: "pc", name: "Guest", description: "", image: null }, "entry");
  assert.equal(session.exitDungeon("entry"), true);
  assert.equal(session.completeEvent("cellar-rat-pack"), true);
  assert.equal(session.resolveTrap("stair-trap", "disarmed"), true);
  assert.equal(session.addMarker({ id: "local", type: "trap", name: "Local trap", description: "", image: null },
    "cellar-stairs"), true);
  assert.equal(session.resolveTrap("local", "sprung"), true);
  assert.equal(session.editNote("scout", "Keep this note"), true);

  assert.equal(session.restartAdventure(), true);
  const restored = new Session(prepared, url, () => session.serialize());
  assert.equal(restored.positionOf("party"), "entry");
  assert.equal(restored.marker("party").name, "The Night Watch");
  assert.equal(restored.marker("scout"), undefined);
  assert.equal(restored.marker("away-scout"), undefined);
  assert.equal(restored.noteFor("scout"), "Keep this note");
  assert.deepEqual(restored.rosterFor("party").map(pc => pc.id), ["scout", "away-scout", "guest"]);
  assert.equal(restored.marker("cellar-rat-pack").type, "monster");
  assert.equal(restored.marker("stair-trap").trapState, "armed");
  assert.equal(restored.marker("guest"), undefined);
  assert.equal(restored.positionOf("local"), "cellar-stairs");
  assert.equal(restored.marker("local").trapState, "sprung");
  assert.equal(restored.awards.length, 1);
  assert.equal(restored.isExplored("cellar-stairs"), true);
  assert.equal(restored.beginOpening(), false);
  assert.equal(restored.restartAdventure(), false);
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker("party"), undefined);
  assert.equal(restored.marker("cellar-rat-pack"), undefined);
  assert.equal(restored.marker("stair-trap").trapState, "disarmed");
  assert.equal(restored.positionOf("scout"), "cellar-stairs");
  assert.equal(restored.marker("away-scout").type, "pc");
  assert.equal(restored.redo(), true);
  assert.equal(restored.positionOf("party"), "entry");
});


test("restart preserves an added replacement and restores the default only when the replacement is gone", () => {
  const session = freshSession();
  session.changeExploration("cellar-stairs", true);
  assert.equal(session.removeMarker("party"), true);
  const replacement = { id: "replacement", type: "party", name: "The Lantern Bearers", description: "", image: null };
  assert.equal(session.addMarker(replacement, "cellar-stairs"), true);
  assert.equal(session.restartAdventure(), true);
  assert.equal(session.marker("party"), undefined);
  assert.equal(session.positionOf("replacement"), "entry");
  assert.equal(session.marker("replacement").name, "The Lantern Bearers");
  assert.equal(session.removeMarker("replacement"), true);
  assert.equal(session.restartAdventure(), true);
  assert.equal(session.marker("party").name, "The Fellowship");
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.marker("replacement"), undefined);
});

test("a PC rejoins a co-located party and detaches with their data after cross-floor travel and reload", () => {
  const session = freshSession();
  const pc = { id: "scout", type: "pc", name: "Scout", description: "Keeps watch", image: "https://example.test/scout.webp" };
  session.addMarker(pc, "entry");
  session.editMarker(pc.id, { ...pc, name: "Rowan" });
  session.editNote(pc.id, "Carries the spare key");
  session.changeExploration("west-stairs", true);
  session.addMarker({ id: "away-party", type: "party", name: "Away Party", description: "", image: null }, "west-stairs");

  assert.deepEqual(session.partiesToRejoin(pc.id).map(party => party.id), ["party"]);
  assert.equal(session.rejoinParty(pc.id, "away-party"), false);
  assert.equal(session.rejoinParty(pc.id, "party"), true);
  assert.equal(session.marker(pc.id), undefined);
  assert.equal(session.markers().some(entity => entity.id === pc.id), false);
  assert.deepEqual(session.travelersAt("entry").map(marker => marker.id), ["party"]);
  assert.equal(session.moveMarker(pc.id, "west-stairs"), undefined);
  session.moveMarker("party", "west-stairs");
  assert.ok(session.traverseStairs("west-stairs", "cellar-stairs"));

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.positionOf(pc.id), "cellar-stairs");
  assert.equal(restored.detachPC("away-party", pc.id), false);
  assert.equal(restored.detachPC("party", pc.id), true);
  assert.equal(restored.positionOf(pc.id), "cellar-stairs");
  assert.equal(restored.marker(pc.id).name, "Rowan");
  assert.equal(restored.marker(pc.id).description, pc.description);
  assert.equal(restored.marker(pc.id).image, pc.image);
  assert.equal(restored.noteFor(pc.id), "Carries the spare key");
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker(pc.id), undefined);

  const reloaded = new Session(adventure, url, () => restored.serialize());
  assert.equal(reloaded.redo(), true);
  assert.equal(reloaded.marker(pc.id).name, "Rowan");
  for (let step = 0; step < 4; step += 1) assert.equal(reloaded.undo(), true);
  assert.equal(reloaded.marker(pc.id).name, "Rowan");
  assert.equal(reloaded.positionOf(pc.id), "entry");
  assert.equal(reloaded.redo(), true);
  assert.equal(reloaded.marker(pc.id), undefined);
});

test("party rosters survive exits and restart, while deleting or retyping a party frees its PCs", () => {
  const session = freshSession();
  const pc = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  const backup = { id: "backup", type: "party", name: "Backup", description: "", image: null };
  session.addMarker(pc, "entry");
  session.addMarker(backup, "entry");
  assert.deepEqual(session.partiesToRejoin(pc.id).map(party => party.id), ["party", backup.id]);
  assert.equal(session.rejoinParty(pc.id, backup.id), true);
  assert.equal(session.exitDungeon("entry"), true);
  assert.equal(session.marker(pc.id), undefined);
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.restartAdventure(), true);
  assert.equal(restored.rosterFor(backup.id)[0].id, pc.id);
  assert.equal(restored.rosterFor("party").length, 0);
  assert.equal(restored.editMarker(backup.id, { ...backup, type: "npc" }), true);
  assert.equal(restored.marker(pc.id).name, pc.name);
  assert.equal(restored.undo(), true);
  assert.equal(restored.rosterFor(backup.id)[0].id, pc.id);
  assert.equal(restored.removeMarker(backup.id), true);
  assert.equal(restored.marker(pc.id).name, pc.name);
  assert.equal(restored.positionOf(pc.id), "entry");
  const afterRemoval = new Session(adventure, url, () => restored.serialize());
  assert.equal(afterRemoval.undo(), true);
  assert.equal(afterRemoval.rosterFor(backup.id)[0].id, pc.id);
});

test("clearing tokens preserves parties, their rosters, and detached PCs through Undo and Redo", () => {
  const session = freshSession();
  const pc = id => ({ id, type: "pc", name: id, description: "", image: null });
  assert.equal(session.actor("party").addMember(pc("scout")), true);
  assert.equal(session.actor("party").addMember(pc("lookout")), true);
  assert.equal(session.detachPC("party", "lookout"), true);
  assert.equal(session.changeExploration("west-stairs", true), true);
  assert.ok(session.moveMarker("lookout", "west-stairs"));
  assert.equal(session.canClearMarkers, true);
  assert.equal(session.clearMarkers(), true);
  assert.equal(session.canClearMarkers, false);
  assert.equal(session.clearMarkers(), false);
  assert.equal(session.positionOf("party"), "entry");
  assert.deepEqual(session.rosterFor("party").map(({ id }) => id), ["scout"]);
  assert.equal(session.marker("lookout").type, "pc");
  assert.equal(session.positionOf("lookout"), "west-stairs");
  assert.equal(session.marker("tollhouse").fixed, true);
  assert.equal(session.marker("toll-purse"), undefined);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker("toll-purse").type, "sticker");
  assert.equal(restored.redo(), true);
  assert.equal(restored.marker("toll-purse"), undefined);
  assert.deepEqual(restored.rosterFor("party").map(({ id }) => id), ["scout"]);
  assert.equal(restored.positionOf("lookout"), "west-stairs");
});

test("restart recovers PCs folded by the old restart without reviving manually deleted PCs", () => {
  const draft = structuredClone(data);
  for (const id of ["deleted", "scout"]) {
    draft.entities.push({ id, name: id, type: "pc", tile: "entry", description: "" });
  }
  const prepared = readAdventure(draft, url);
  const session = new Session(prepared, url, () => null);
  session.editNote("scout", "Kept in the old save");
  session.removeMarker("deleted");
  const old = JSON.parse(session.serialize());
  delete old.partyMembership;
  old.removedMarkers.push("scout");
  old.changeLog.entries.push({
    action: { type: "restart-adventure" },
    changes: [{ field: "removedMarkers", id: null, before: ["deleted"], after: ["deleted", "scout"] }]
  });
  old.changeLog.cursor += 1;
  const restored = new Session(prepared, url, () => JSON.stringify(old));
  assert.equal(restored.restartAdventure(), true);
  assert.deepEqual(restored.rosterFor("party").map(pc => pc.id), ["scout"]);
  assert.equal(restored.detachPC("party", "scout"), true);
  assert.equal(restored.noteFor("scout"), "Kept in the old save");
  assert.equal(restored.marker("deleted"), undefined);
});

test("group teleport emits one departure and one arrival, with one warning per armed trap", () => {
  const session = freshSession();
  for (const id of ["scout", "guide"]) {
    assert.equal(session.addMarker({ id, type: "pc", name: id, description: "", image: null }, "entry"), true);
  }
  assert.equal(session.addMarker({ id: "silent-trap", type: "trap", name: "Silent trap", description: "",
    image: null, trapState: "disarmed" }, "east-stairs"), true);
  assert.equal(session.teleport("entry", "east-stairs"), true);
  const [departure, arrival] = session.lastLocationEvents;
  assert.deepEqual(departure, {
    type: "leave", locationId: "entry", travelers: ["party", "scout", "guide"]
  });
  assert.equal(arrival.type, "arrive");
  assert.equal(arrival.locationId, "east-stairs");
  assert.deepEqual(arrival.travelers, departure.travelers);
  assert.equal(arrival.reveal, true);
  assert.deepEqual(arrival.traps.map(trap => trap.id), ["stair-trap"]);
  assert.deepEqual(session.explorationActions().at(-1), {
    type: "teleport", tile: "entry", from: "entry", to: "east-stairs", name: "The Fellowship"
  });
  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastLocationEvents, []);
  assert.equal(session.isExplored("east-stairs"), false);
  for (const id of departure.travelers) assert.equal(session.positionOf(id), "entry");
  assert.equal(session.redo(), true);
  assert.deepEqual(session.lastLocationEvents, []);
  for (const id of departure.travelers) assert.equal(session.positionOf(id), "east-stairs");
});

test("walking and exiting publish the matching location events", () => {
  const session = freshSession();
  session.changeExploration("east-stairs", true);
  assert.deepEqual(session.moveMarker("party", "east-stairs").map(trap => trap.id), ["stair-trap"]);
  assert.deepEqual(session.lastLocationEvents.map(event => [event.type, event.locationId]),
    [["leave", "entry"], ["arrive", "east-stairs"]]);
  assert.equal(session.lastLocationEvents[1].reveal, false);
  assert.equal(session.resolveTrap("stair-trap", "sprung", "entry"), true);
  assert.deepEqual(session.lastLocationEvents.map(event => [event.type, event.locationId]),
    [["leave", "east-stairs"], ["arrive", "entry"]]);
  assert.equal(session.explorationActions().at(-1).type, "resolve-trap");
  assert.equal(session.exitDungeon("entry"), true);
  assert.deepEqual(session.lastLocationEvents, [{ type: "leave", locationId: "entry", travelers: ["party"] }]);
});

test("a blocked source vetoes a group teleport before any actor stages a move", () => {
  const file = structuredClone(data);
  const floor = file.floors[0];
  floor.tiles.find(tile => tile.id === "east-stairs").teleportBlockedReason = "Dimension Lock seals the stairwell.";
  const locked = new Session(readAdventure(file, url), url, () => null);
  const entry = locked.tile("entry");
  const east = locked.tile("east-stairs");
  const destination = locked.tile("cellar-stairs");
  locked.changeExploration(east.id, true);
  locked.addMarker({ id: "scout", type: "pc", name: "Scout", description: "", image: null }, east.id);
  const party = locked.actor("party");
  const scout = locked.actor("scout");
  const before = locked.serialize();
  const departures = [];
  const leave = entry.leave.bind(entry);
  entry.leave = (travelers, context) => {
    departures.push(travelers.map(({ id }) => id));
    return leave(travelers, context);
  };
  party.teleportTo = () => assert.fail("An actor staged a move before all sources allowed departure");
  assert.deepEqual(destination.teleport([party, scout]), {
    ok: false, reason: "Dimension Lock seals the stairwell."
  });
  assert.deepEqual(departures, [["party"]]);
  assert.equal(locked.serialize(), before);
  assert.deepEqual(locked.actor("stair-trap").trigger(destination.id), {
    ok: false, reason: "Dimension Lock seals the stairwell."
  });
  assert.equal(locked.serialize(), before);
  assert.equal(scout.moveTo(entry).ok, true);
  assert.equal(locked.positionOf("scout"), "entry");
});

test("tile teleport stages each actor once, runs one group arrival, and commits one Undo entry", () => {
  const session = freshSession();
  const source = session.tile("entry");
  const destination = session.tile("east-stairs");
  session.addMarker({ id: "scout", type: "pc", name: "Scout", description: "", image: null }, source.id);
  session.addMarker({ id: "folded", type: "pc", name: "Folded", description: "", image: null }, source.id, "party");
  const actors = session.travelActorsAt(source.id);
  const sequence = [];
  const leave = source.leave.bind(source);
  source.leave = (travelers, context) => {
    sequence.push(["leave", ...travelers.map(({ id }) => id)]);
    return leave(travelers, context);
  };
  for (const actor of actors) {
    const teleportTo = actor.teleportTo.bind(actor);
    actor.teleportTo = (...args) => {
      sequence.push(["stage", actor.id]);
      return teleportTo(...args);
    };
  }
  const arrive = destination.arrive.bind(destination);
  destination.arrive = (travelers, context) => {
    assert.equal(session.positionOf("party"), source.id);
    sequence.push(["arrive", ...travelers.map(({ id }) => id)]);
    return arrive(travelers, context);
  };
  const travel = destination.teleport(actors);
  assert.equal(travel.ok, true);
  assert.deepEqual(sequence, [
    ["leave", "party", "scout"], ["stage", "party"], ["stage", "scout"], ["arrive", "party", "scout"]
  ]);
  assert.deepEqual(travel.events.at(-1).traps.map(({ id }) => id), ["stair-trap"]);
  assert.equal(session.positionOf("folded"), destination.id);
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), source.id);
  assert.equal(session.positionOf("scout"), source.id);
  assert.equal(session.positionOf("folded"), source.id);
  assert.equal(session.isExplored(destination.id), false);
});

test("party actors own roster commands and reject PCs from another session", () => {
  const session = freshSession();
  const party = session.actor("party");
  const pc = { id: "scout", type: "pc", name: "Scout", description: "Keeps watch", image: null };
  const other = freshSession();
  assert.equal(other.addMarker(pc, "entry"), true);
  assert.equal(party.rejoinMember(other.actor(pc.id)), false);
  assert.equal(session.canUndo, false);
  assert.equal(party.addMember(pc, other.tile("entry")), false);

  assert.equal(party.addMember(pc), true);
  assert.equal(session.marker(pc.id), undefined);
  assert.equal(party.addMember(pc), false);
  assert.deepEqual(party.members.map(member => member.id), [pc.id]);
  assert.equal(session.undo(), true);
  assert.deepEqual(party.members, []);
  assert.equal(session.positionOf(pc.id), undefined);
  assert.equal(session.redo(), true);
  assert.equal(party.detachMember(pc.id), true);
  assert.equal(party.detachMember(pc.id), false);
  assert.equal(session.positionOf(pc.id), party.location.id);
  assert.equal(party.rejoinMember(session.actor(pc.id)), true);
  assert.equal(session.undo(), true);
  assert.equal(session.marker(pc.id).description, pc.description);
});

test("monster defeat removes the actor and awards rewards exactly once", () => {
  const session = freshSession();
  const monster = session.actor("cellar-rat-pack");
  assert.equal(monster.defeat(), true);
  assert.equal(monster.defeat(), false);
  assert.equal(session.awards.length, 1);
  assert.equal(session.marker(monster.id), undefined);
  assert.equal(session.undo(), true);
  assert.equal(session.awards.length, 0);
  assert.equal(monster.record.type, "monster");
  assert.equal(session.redo(), true);
  assert.equal(session.awards.length, 1);
  assert.equal(monster.record, undefined);
});

test("monster XP awards are editable, undoable and paid on defeat after reload", () => {
  const session = freshSession();
  const rat = session.actor("cellar-rat-pack");
  const { xp, loot, next } = rat.record;
  assert.equal(rat.setExperienceAward(75), true);
  assert.equal(rat.setExperienceAward(undefined), true);
  assert.equal(rat.record.xp, undefined);
  assert.equal(session.undo(), true);
  assert.equal(rat.record.xp, 75);
  assert.equal(session.undo(), true);
  assert.equal(rat.record.xp, xp);
  assert.equal(session.redo(), true);
  const restored = new Session(adventure, url, () => session.serialize());
  const reloaded = restored.actor(rat.id);
  assert.equal(reloaded.record.next, next);
  assert.equal(reloaded.record.loot, loot);
  assert.equal(reloaded.defeat(), true);
  assert.equal(restored.awards.at(-1).xp, 75);
});

test("character HP and XP are actor commands with independent, undoable fields", () => {
  const session = freshSession();
  const rat = session.actor("lantern-rat");
  assert.deepEqual(rat.stats, { hitPoints: 4, maxHitPoints: 4, experiencePoints: 0, initiativeBonus: 0 });
  assert.equal(rat.damage(10), true);
  assert.equal(rat.stats.hitPoints, 0);
  assert.ok(session.marker(rat.id));
  assert.equal(rat.damage(1), false);
  assert.equal(rat.heal(10), true);
  assert.equal(rat.stats.hitPoints, 4);
  assert.equal(rat.setHitPoints(5), false);
  assert.equal(rat.setHitPoints(3), true);
  assert.equal(rat.setMaxHitPoints(8), true);
  assert.equal(rat.stats.hitPoints, 3);
  assert.equal(rat.setMaxHitPoints(2), true);
  assert.equal(rat.stats.hitPoints, 2);
  assert.equal(rat.addExperiencePoints(12), false);
  assert.equal(session.addMarker({ id: "guide", type: "npc", name: "Guide", description: "", image: null }, "entry"), true);
  const guide = session.actor("guide");
  assert.equal(guide.addExperiencePoints(12), true);
  assert.equal(guide.subtractExperiencePoints(20), true);
  assert.equal(guide.stats.experiencePoints, 0);
  assert.equal(guide.setExperiencePoints(-1), false);
  assert.equal(guide.setExperiencePoints(16), true);
  assert.equal(guide.addExperiencePoints(Number.MAX_SAFE_INTEGER), false);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.deepEqual(restored.actor(rat.id).stats, { hitPoints: 2, maxHitPoints: 2, experiencePoints: 0, initiativeBonus: 0 });
  const reloadedGuide = restored.actor(guide.id);
  assert.equal(reloadedGuide.stats.experiencePoints, 16);
  assert.equal(restored.undo(), true);
  assert.equal(reloadedGuide.stats.experiencePoints, 0);
  assert.equal(restored.redo(), true);
  assert.equal(reloadedGuide.stats.experiencePoints, 16);
});

test("rolled and legacy PCs retain their health after storage, roster changes and marker edits", () => {
  const session = freshSession();
  const party = session.actor("party");
  const pc = { id: "scout", type: "pc", name: "Scout", description: "", image: null,
    hitPoints: 7, maxHitPoints: 9, experiencePoints: 8 };
  const oldPC = { id: "old-scout", type: "pc", name: "Old Scout", image: null,
    description: "Human Fighter 1 (AD&D 2e)\nHit points · 10\nAC · 7" };
  assert.equal(party.addMember(pc), true);
  assert.equal(party.addMember(oldPC), true);
  const restored = new Session(adventure, url, () => session.serialize());
  for (const id of [pc.id, oldPC.id]) assert.equal(restored.actor("party").detachMember(id), true);
  assert.deepEqual(restored.actor(pc.id).stats, { hitPoints: 7, maxHitPoints: 9, experiencePoints: 8, initiativeBonus: 0 });
  assert.deepEqual(restored.actor(oldPC.id).stats, { hitPoints: 10, maxHitPoints: 10, experiencePoints: 0, initiativeBonus: 0 });
  assert.equal(restored.editMarker(oldPC.id, { ...oldPC, description: "Keeps watch." }), true);
  assert.equal(restored.actor(oldPC.id).stats.hitPoints, 10);
  assert.equal(restored.actor(oldPC.id).damage(3), true);
  assert.equal(restored.actor(oldPC.id).stats.hitPoints, 7);
});

test("untracked characters can start tracking HP and XP independently", () => {
  const session = freshSession();
  const npc = { id: "guide", type: "npc", name: "Guide", description: "", image: null };
  assert.equal(session.addMarker(npc, "entry"), true);
  const guide = session.actor(npc.id);
  assert.equal(guide.damage(1), false);
  assert.equal(guide.setExperiencePoints(5), true);
  assert.equal(guide.setMaxHitPoints(6), true);
  assert.deepEqual(guide.stats, { hitPoints: 6, maxHitPoints: 6, experiencePoints: 5, initiativeBonus: 0 });
  assert.equal(session.undo(), true);
  assert.deepEqual(guide.stats, { hitPoints: undefined, maxHitPoints: undefined, experiencePoints: 5, initiativeBonus: 0 });
  assert.equal(session.actor("party").stats, undefined);
});

test("initiative includes revealed characters and folded PCs, with signed bonuses and stable ties", () => {
  const session = freshSession();
  const tracker = session.initiative;
  const actor = session.actor("party");
  const pc = { id: "scout", type: "pc", name: "Scout", description: "", image: null, initiativeBonus: 3 };
  const npc = { id: "guide", type: "npc", name: "Guide", description: "", image: null };
  assert.equal(actor.addMember(pc), true);
  assert.equal(session.addMarker(npc, "entry"), true);
  assert.equal(session.actor(npc.id).setInitiativeBonus(-2), true);
  assert.equal(tracker.add("lantern-rat"), false);
  assert.equal(tracker.add("party"), false);
  assert.equal(tracker.add(pc.id), true);
  assert.equal(tracker.add(pc.id), false);
  assert.equal(tracker.add(npc.id), true);
  assert.equal(tracker.next(), false);
  const rolls = [0, 0.25];
  assert.equal(tracker.roll(undefined, () => rolls.shift()), true);
  assert.deepEqual(tracker.view.rows.map(({ id, total }) => [id, total]), [["scout", 4], ["guide", 4]]);
  assert.equal(session.rolls.length, 2);
  assert.match(session.rolls[1].result, /− 2 = 4/);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "scout");
  assert.equal(tracker.previous(), false);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "guide");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.round, 2);
  assert.equal(tracker.previous(), true);
  assert.equal(tracker.view.round, 1);
  assert.equal(tracker.view.activeId, "guide");

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.initiative.view.activeId, "guide");
  assert.equal(restored.initiative.view.rows.find(({ id }) => id === npc.id).bonus, -2);
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.view.activeId, "scout");
  assert.equal(restored.initiative.view.round, 2);
  assert.equal(restored.redo(), true);
  assert.equal(restored.initiative.view.activeId, "guide");
});

test("initiative lets the GM set totals, change rules, and remove an active combatant", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["scout", "guard"]) {
    session.addMarker({ id, type: "pc", name: id, description: "", image: null }, "entry");
    tracker.add(id);
  }
  assert.equal(tracker.configure("bad dice", "low"), false);
  assert.equal(tracker.configure("d10", "low"), true);
  assert.equal(tracker.setTotal("scout", 20), true);
  assert.equal(tracker.roll("guard", () => 0.1), true);
  assert.deepEqual(tracker.view.rows.map(({ total }) => total), [2, 20]);
  assert.equal(tracker.takeTurn("scout"), true);
  assert.equal(tracker.remove("scout"), true);
  assert.equal(tracker.view.activeId, "guard");
  assert.equal(tracker.clear(), true);
  assert.equal(tracker.view.hasEntries, false);
  assert.equal(tracker.view.dice, "d10");
  assert.equal(session.undo(), true);
  assert.equal(tracker.view.activeId, "guard");
});

test("defeat commits rewards and the initiative handoff together for Undo and Redo", () => {
  const session = freshSession();
  const tracker = session.initiative;
  const rat = { id: "rat", name: "Rat", type: "monster", description: "", image: null, xp: 10 };
  session.addMarker(rat, "entry");
  tracker.add(rat.id);
  tracker.setTotal(rat.id, 20);
  session.addMarker({ id: "scout", type: "pc", name: "Scout", description: "", image: null }, "entry");
  tracker.add("scout");
  tracker.setTotal("scout", 10);
  tracker.takeTurn(rat.id);
  const notices = [];
  for (const type of ["combatRosterChanged", "monsterDefeated", "rewardGranted", "turnEnd", "turnBegin"]) {
    session.events.addEventListener(type, ({ detail }) => notices.push([type, detail, tracker.view.activeId]));
  }
  assert.equal(session.actor(rat.id).defeat(), true);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["scout"]);
  assert.equal(tracker.view.activeId, "scout");
  assert.equal(tracker.view.round, 1);
  assert.equal(session.awards.at(-1).xp, 10);
  assert.deepEqual(notices.map(([type]) => type), [
    "combatRosterChanged", "monsterDefeated", "rewardGranted", "turnEnd", "turnBegin"
  ]);
  assert.ok(notices.every(([, , active]) => active === "scout"));
  assert.deepEqual(notices[0][1].removed, [rat.id]);
  assert.equal(notices[3][1].completed, false);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.ok(restored.actor(rat.id));
  assert.deepEqual(restored.awards, []);
  assert.deepEqual(restored.initiative.view.rows.map(({ id }) => id), [rat.id, "scout"]);
  assert.equal(restored.initiative.view.activeId, rat.id);
  assert.equal(restored.redo(), true);
  assert.equal(restored.actor(rat.id), undefined);
  assert.equal(restored.initiative.view.activeId, "scout");
});

test("location and actor commands start a new tracker with only their intended combatants", () => {
  const session = freshSession();
  const pc = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  const guide = { ...pc, id: "guide", type: "npc", name: "Guide" };
  assert.equal(session.actor("party").addMember(pc), true);
  assert.equal(session.addMarker(guide, "entry"), true);
  assert.equal(session.tile("west-room").startCombat(), false);
  assert.equal(session.tile("entry").startCombat(), true);
  assert.deepEqual(session.initiative.view.rows.map(({ id }) => id), [pc.id, guide.id]);
  session.initiative.setTotal(guide.id, 12);
  assert.equal(session.actor(guide.id).startCombat(), true);
  assert.deepEqual(session.initiative.view.rows.map(({ id, total }) => [id, total]), [[guide.id, null]]);
  assert.equal(session.initiative.view.tile, "entry");
  assert.equal(session.undo(), true);
  assert.deepEqual(session.initiative.view.rows.map(({ id, total }) => [id, total]), [[guide.id, 12], [pc.id, null]]);
});

test("creating combatants is atomic with marker placement and survives reload and Undo", () => {
  const session = freshSession();
  session.tile("entry").startCombat();
  for (const type of ["monster", "npc", "pc"]) {
    const entity = { id: type, name: type, type, description: "", image: null };
    assert.equal(session.createCombatant(entity, "west-room"), false);
    assert.equal(session.createCombatant(entity, "entry"), true);
    assert.equal(session.createCombatant(entity, "entry"), false);
  }
  const restored = new Session(adventure, url, () => session.serialize());
  assert.deepEqual(restored.initiative.view.rows.map(({ id }) => id), ["monster", "npc", "pc"]);
  assert.equal(restored.positionOf("pc"), "entry");
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker("pc"), undefined);
  assert.equal(restored.initiative.view.rows.some(({ id }) => id === "pc"), false);
  assert.equal(restored.redo(), true);
  assert.equal(restored.positionOf("pc"), "entry");
});

test("Party Initiative shares one score and turn while preserving individual totals", () => {
  const session = freshSession();
  const scout = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  assert.equal(session.actor("party").addMember(scout), true);
  assert.equal(session.addMarker({ ...scout, id: "shield", name: "Shield" }, "entry"), true);
  assert.equal(session.addMarker({ ...scout, id: "guard", name: "Guard", type: "npc" }, "entry"), true);
  assert.equal(session.tile("entry").startCombat(), true);
  const tracker = session.initiative;
  assert.equal(tracker.view.mode, "individual");
  tracker.setTotal("scout", 18);
  tracker.setTotal("shield", 7);
  tracker.setTotal("guard", 10);
  assert.equal(tracker.configure("d20", "high", "party"), true);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["guard", "party"]);
  assert.deepEqual(tracker.view.rows[1].members, ["Scout", "Shield"]);
  assert.equal(tracker.roll("party", () => 0.55), true);
  assert.equal(tracker.view.rows[0].total, 12);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "party");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "guard");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "party");
  assert.equal(tracker.view.round, 2);
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.initiative.view.activeId, "party");
  assert.equal(restored.initiative.configure("d20", "high", "individual"), true);
  assert.deepEqual(restored.initiative.view.rows.map(({ id, total }) => [id, total]),
    [["scout", 18], ["guard", 10], ["shield", 7]]);
});

test("combat lifecycle and HP events report committed actor damage and healing", () => {
  const session = freshSession();
  const events = [];
  for (const type of ["combatBegin", "combatEnd", "actorDamage", "actorHeal", "turnBegin", "turnEnd"]) {
    session.combatEvents.addEventListener(type, event => events.push([type, event.detail]));
  }
  session.tile("west-room").reveal();
  const rat = session.actor("lantern-rat");
  assert.equal(rat.startCombat(), true);
  const tracker = session.initiative;
  tracker.setTotal(rat.id, 12);
  assert.equal(tracker.next(), true);
  assert.equal(session.combatActor(rat.id).damage(9), true);
  assert.equal(session.combatActor(rat.id).damage(9), false);
  assert.equal(session.combatActor(rat.id).heal(2), true);
  assert.equal(tracker.clear(), true);
  assert.deepEqual(events.map(([type]) => type), ["combatBegin", "turnBegin", "actorDamage", "actorHeal", "turnEnd", "combatEnd"]);
  assert.deepEqual(events[1][1].actorIds, [rat.id]);
  assert.deepEqual(events[2][1], { actorId: rat.id, name: rat.record.name, before: 4, after: 0, amount: 4, requested: 9 });
  assert.equal(events[3][1].after, 2);
  assert.equal(session.undo(), true);
  assert.equal(tracker.view.activeId, rat.id);
  assert.equal(events.length, 6);
});

test("timed conditions decay once per round on the actor's turn and return through Undo", () => {
  const session = freshSession();
  const pc = { id: "scout", name: "Scout", type: "pc", description: "", image: null, maxHitPoints: 9 };
  assert.equal(session.actor("party").addMember(pc), true);
  session.tile("entry").startCombat();
  const tracker = session.initiative;
  assert.equal(session.combatActor(pc.id).damage(2), true);
  assert.equal(session.undo(), true);
  assert.equal(session.combatActor(pc.id).stats.hitPoints, 9);
  assert.equal(session.redo(), true);
  assert.equal(session.combatActor(pc.id).stats.hitPoints, 7);
  tracker.configure("d20", "high", "party");
  tracker.setTotal("party", 15);
  tracker.next();
  const times = [];
  for (const type of ["conditionWarning", "conditionExpired"]) {
    session.combatEvents.addEventListener(type, event => times.push([type, event.detail.round]));
  }
  assert.equal(tracker.addCondition("party", { id: "invalid", name: "Wrong target", type: "mental", remaining: 1 }), false);
  assert.equal(tracker.addCondition(pc.id, { id: "burn", name: "Burning", type: "damage", remaining: 2 }), true);
  assert.equal(tracker.addCondition(pc.id, { id: "blind", name: "Blinded", type: "status", remaining: null }), true);
  tracker.next();
  assert.deepEqual(times, [["conditionWarning", 1]]);
  assert.deepEqual(tracker.view.rows[0].characters[0].conditions.map(condition => condition.remaining), [1, null]);
  tracker.previous();
  tracker.next();
  assert.deepEqual(times, [["conditionWarning", 1]]);
  tracker.next();
  assert.deepEqual(times, [["conditionWarning", 1], ["conditionExpired", 2]]);
  assert.equal(session.combatActor(pc.id).stats.hitPoints, 7);
  const restored = new Session(adventure, url, () => session.serialize());
  assert.deepEqual(restored.initiative.view.rows[0].characters[0].conditions.map(({ id }) => id), ["blind"]);
  assert.equal(restored.undo(), true);
  assert.deepEqual(restored.initiative.view.rows[0].characters[0].conditions.map(({ id }) => id), ["burn", "blind"]);
  assert.equal(restored.initiative.removeCondition(pc.id, "blind"), true);
  assert.deepEqual(restored.initiative.view.rows[0].characters[0].conditions.map(({ id }) => id), ["burn"]);
});

test("actor-round conditions wait for the wrap while turn conditions count each completed turn", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["scout", "guard"]) {
    session.addMarker({ id, type: "pc", name: id, description: "", image: null }, "entry");
    tracker.add(id);
  }
  tracker.setTotal("scout", 15);
  tracker.setTotal("guard", 10);
  tracker.addCondition("scout", { id: "poison", name: "Poisoned", type: "damage", remaining: 2 });
  tracker.addCondition("scout", { id: "stun", name: "Stunned", type: "status", remaining: 3, timing: "turn" });
  const durations = () => tracker.view.rows.find(({ id }) => id === "scout").characters[0].conditions
    .map(({ remaining, timing }) => [remaining, timing]);
  tracker.next();
  tracker.next();
  assert.deepEqual(durations(), [[2, "round"], [2, "turn"]]);
  tracker.previous();
  tracker.next();
  assert.deepEqual(durations(), [[2, "round"], [2, "turn"]]);
  tracker.takeTurn("scout");
  tracker.takeTurn("guard");
  assert.deepEqual(durations(), [[2, "round"], [1, "turn"]]);
  tracker.next();
  assert.deepEqual(durations(), [[1, "round"], [1, "turn"]]);
  tracker.next();
  tracker.addCondition("scout", { id: "dazed", name: "Dazed", type: "mental", remaining: 1 });
  tracker.next();
  assert.deepEqual(durations(), [[1, "round"]]);
  tracker.next();
  tracker.next();
  assert.deepEqual(durations(), []);
});

test("custom condition templates and uploaded icons can be loaded from browser storage", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const library = new ConditionLibrary(storage);
  assert.ok(conditionPresets.some(({ name }) => name === "Poisoned"));
  assert.ok(conditionPresets.some(({ name }) => name === "Stunned"));
  const details = { name: "Moonbound", type: "mental", remaining: 3, timing: "round", note: "Speak softly.",
    rules: "The actor can only whisper.", saveEachRound: true };
  const iconUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  const saved = library.save(details, { template: true, iconUrl });
  assert.ok(saved.iconId);
  const restored = new ConditionLibrary(storage);
  assert.deepEqual(restored.templates, [saved]);
  assert.equal(restored.icon(saved.iconId), iconUrl);
  assert.equal(restored.save(details, { iconUrl: "data:image/svg+xml;base64,AAAA" }), undefined);
  assert.deepEqual(restored.save(details), details);
  assert.equal(new ConditionLibrary(storage).templates.length, 1);
});

test("round reminders list conditions and rules while turn summaries include expired conditions", () => {
  const session = freshSession();
  const tracker = session.initiative;
  const scout = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  const guard = { ...scout, id: "guard", name: "Guard" };
  session.addMarker(scout, "entry");
  session.addMarker(guard, "entry");
  tracker.add(scout.id);
  tracker.add(guard.id);
  tracker.setTotal(scout.id, 15);
  tracker.setTotal(guard.id, 10);
  tracker.addCondition(scout.id, { id: "charm", name: "Charmed", type: "mental",
    timing: "turn", remaining: 1, saveEachRound: true, rules: "Cannot attack the charmer." });
  tracker.addCondition(scout.id, { id: "poison", name: "Poisoned", type: "damage",
    remaining: null, saveEachRound: false, rules: "Disadvantage on attack rolls." });

  const starts = [];
  const summaries = [];
  session.combatEvents.addEventListener("conditionRoundBegin", ({ detail }) => starts.push(detail));
  session.combatEvents.addEventListener("conditionTurnEnd", ({ detail }) => summaries.push(detail));
  tracker.next();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].groups[0].name, "Scout");
  assert.deepEqual(starts[0].groups[0].conditions.map(({ saveEachRound, rules }) => [saveEachRound, rules]),
    [[true, "Cannot attack the charmer."], [false, "Disadvantage on attack rolls."]]);
  tracker.next();
  assert.deepEqual(summaries[0].groups[0].conditions.map(({ name, expired }) => [name, expired]),
    [["Charmed", true], ["Poisoned", undefined]]);
  tracker.previous();
  tracker.next();
  assert.equal(summaries.length, 1);
  tracker.takeTurn(scout.id);
  assert.equal(starts.length, 1);
  tracker.next();
  assert.equal(summaries.length, 2);

  const restored = new Session(adventure, url, () => session.serialize());
  restored.combatEvents.addEventListener("conditionRoundBegin", ({ detail }) => starts.push(detail));
  restored.initiative.takeTurn(scout.id);
  assert.equal(starts.length, 1);
  restored.initiative.next();
  restored.initiative.next();
  assert.equal(starts.length, 2);
  assert.equal(starts[1].round, 2);
  assert.deepEqual(starts[1].groups[0].conditions.map(({ name, saveEachRound }) => [name, saveEachRound]),
    [["Poisoned", false]]);
});

test("shared party turns emit reminders and summaries for each affected PC", () => {
  const session = freshSession();
  const party = session.actor("party");
  for (const id of ["scout", "guard"]) {
    party.addMember({ id, type: "pc", name: id, description: "", image: null });
  }
  session.tile("entry").startCombat();
  const tracker = session.initiative;
  tracker.configure("d20", "high", "party");
  tracker.setTotal("party", 12);
  tracker.addCondition("scout", { id: "poison", name: "Poisoned", type: "damage", remaining: null });
  tracker.addCondition("guard", { id: "stun", name: "Stunned", type: "status", remaining: null, saveEachRound: true });
  const reminders = [];
  const summaries = [];
  session.combatEvents.addEventListener("conditionRoundBegin", ({ detail }) => reminders.push(detail.groups));
  session.combatEvents.addEventListener("conditionTurnEnd", ({ detail }) => summaries.push(detail.groups));
  tracker.next();
  tracker.next();
  assert.deepEqual(reminders[0].map(({ actorId }) => actorId), ["scout", "guard"]);
  assert.deepEqual(summaries[0].map(({ actorId }) => actorId), ["scout", "guard"]);
  assert.deepEqual(reminders[1].map(({ actorId }) => actorId), ["scout", "guard"]);
});

test("battlefield timers tick at round boundaries and warn when due", () => {
  const session = freshSession();
  const tracker = session.initiative;
  const alerts = [];
  session.combatEvents.addEventListener("battlefieldConditionDue", ({ detail }) => alerts.push(detail.condition.name));
  for (const preset of battlefieldPresets) tracker.addBattlefieldCondition({ ...preset, id: preset.name });
  tracker.addBattlefieldCondition({ id: "invalid", name: "Invalid", effect: "", due: "", rounds: null, repeat: true });
  assert.equal(tracker.view.battlefield.length, 4);
  session.tile("entry").startCombat();
  assert.equal(tracker.view.battlefield.length, 4);
  session.createCombatant({ id: "monster", name: "Monster", type: "monster", description: "", image: null }, "entry");
  tracker.setTotal("party", 18);
  tracker.setTotal("monster", 8);
  tracker.setBattlefieldRounds("Smoke", 2);
  tracker.setBattlefieldRounds("Reinforcements", 1);
  tracker.next();
  tracker.next();
  assert.equal(tracker.view.round, 1);
  assert.deepEqual(alerts, []);
  tracker.next();
  assert.deepEqual(alerts, ["Spreading fire", "Reinforcements"]);
  assert.deepEqual(tracker.view.battlefield.map(({ name, remaining }) => [name, remaining]),
    [["Rain", null], ["Spreading fire", 1], ["Smoke", 1]]);
  tracker.previous();
  tracker.next();
  assert.deepEqual(alerts, ["Spreading fire", "Reinforcements"]);
  tracker.next();
  tracker.next();
  assert.deepEqual(alerts, ["Spreading fire", "Reinforcements", "Spreading fire", "Smoke"]);
  assert.deepEqual(tracker.view.battlefield.map(({ name }) => name), ["Rain", "Spreading fire"]);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.view.battlefield.find(({ name }) => name === "Smoke").remaining, 1);
  assert.equal(restored.initiative.clear(), true);
  assert.deepEqual(restored.initiative.view.battlefield, []);
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.removeBattlefieldCondition("Rain"), true);
  assert.deepEqual(restored.initiative.view.battlefield.map(({ name }) => name), ["Spreading fire", "Smoke"]);
});

test("Bloodied is derived from current and maximum HP with a strict half-HP threshold", () => {
  const session = freshSession();
  const tracker = session.initiative;
  assert.equal(session.actor("party").addMember({
    id: "scout", name: "Scout", type: "pc", description: "", image: null, maxHitPoints: 10
  }), true);
  session.tile("entry").startCombat();
  const pc = session.combatActor("scout");
  const bloodied = () => tracker.view.rows[0].characters[0].bloodied;
  assert.equal(bloodied(), false);
  pc.damage(5);
  assert.equal(bloodied(), false);
  pc.damage(1);
  assert.equal(bloodied(), true);
  tracker.configure("d20", "high", "party");
  assert.equal(tracker.view.rows[0].id, "party");
  assert.equal(bloodied(), true);
  pc.heal(1);
  assert.equal(bloodied(), false);
  session.undo();
  assert.equal(bloodied(), true);
  pc.setMaxHitPoints(7);
  assert.equal(bloodied(), false);
});

test("manually moving the active combatant does not spend a turn or condition duration", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const [id, total] of [["scout", 15], ["guard", 10], ["mage", 5]]) {
    session.addMarker({ id, name: id, type: "pc", description: "", image: null }, "entry");
    tracker.add(id);
    tracker.setTotal(id, total);
  }
  tracker.addCondition("scout", { id: "slow", name: "Slowed", type: "movement", remaining: 2, timing: "turn" });
  tracker.next();
  const events = [];
  for (const type of ["turnBegin", "turnEnd", "conditionWarning"]) {
    session.combatEvents.addEventListener(type, event => events.push([type, event.detail]));
  }
  assert.equal(tracker.moveRow("scout", -1), false);
  assert.equal(tracker.moveRow("scout", 1), true);
  assert.deepEqual(tracker.view.rows.map(({ id, total }) => [id, total]), [["guard", 10], ["scout", 15], ["mage", 5]]);
  assert.equal(tracker.view.activeId, "guard");
  assert.equal(tracker.view.round, 1);
  assert.equal(tracker.view.rows[1].characters[0].conditions[0].remaining, 2);
  assert.deepEqual(events.map(([type, detail]) => [type, detail.reason]), [["turnBegin", "reorder"]]);
  assert.equal(tracker.moveRow("scout", 1), true);
  tracker.next();
  assert.equal(tracker.view.activeId, "mage");
  tracker.next();
  assert.equal(tracker.view.activeId, "scout");
  tracker.next();
  assert.equal(tracker.view.rows[2].characters[0].conditions[0].remaining, 1);
  assert.equal(session.undo(), true);
  assert.equal(tracker.view.rows[2].characters[0].conditions[0].remaining, 2);
});

test("manual order persists across rolls, reload, and Undo, independently in Party Initiative", () => {
  const session = freshSession();
  const tracker = session.initiative;
  const scout = { id: "scout", name: "Scout", type: "pc", description: "", image: null };
  session.actor("party").addMember(scout);
  session.addMarker({ ...scout, id: "ogre", name: "Ogre", type: "monster" }, "entry");
  session.tile("entry").startCombat();
  tracker.setTotal("scout", 20);
  tracker.setTotal("ogre", 5);
  tracker.moveRow("ogre", -1);
  tracker.setTotal("scout", 25);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["ogre", "scout"]);

  tracker.configure("d20", "high", "party");
  tracker.setTotal("party", 15);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["party", "ogre"]);
  assert.equal(tracker.view.manuallyOrdered, false);
  tracker.moveRow("ogre", -1);
  const restored = new Session(adventure, url, () => session.serialize());
  const loaded = restored.initiative;
  assert.deepEqual(loaded.view.rows.map(({ id }) => id), ["ogre", "party"]);
  assert.equal(loaded.sortByInitiative(), true);
  assert.deepEqual(loaded.view.rows.map(({ id }) => id), ["party", "ogre"]);
  assert.equal(restored.undo(), true);
  assert.deepEqual(loaded.view.rows.map(({ id }) => id), ["ogre", "party"]);
  loaded.configure("d20", "high", "individual");
  assert.deepEqual(loaded.view.rows.map(({ id }) => id), ["ogre", "scout"]);
});

test("roll-each-round starts a fresh initiative order after resolving round-end effects", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["scout", "guard"]) {
    session.addMarker({ id, name: id, type: "npc", description: "", image: null }, "entry");
    tracker.add(id);
  }
  assert.equal(tracker.view.cadence, "once");
  assert.equal(tracker.configure("d20", "high", "individual", "round"), true);
  tracker.setTotal("scout", 15);
  tracker.setTotal("guard", 10);
  tracker.moveRow("guard", -1);
  tracker.addCondition("guard", { id: "stun", name: "Stunned", type: "status", remaining: 2 });
  tracker.addBattlefieldCondition({ ...battlefieldPresets[2], id: "smoke", rounds: 2 });
  const starts = [];
  session.combatEvents.addEventListener("turnBegin", ({ detail }) => starts.push(detail.actorIds));
  tracker.next();
  tracker.next();
  assert.equal(tracker.view.activeId, "scout");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.round, 2);
  assert.equal(tracker.view.activeId, null);
  assert.equal(tracker.view.manuallyOrdered, false);
  assert.ok(tracker.view.rows.every(({ total }) => total === null));
  assert.deepEqual(starts, [["guard"], ["scout"]]);
  assert.equal(tracker.view.battlefield[0].remaining, 1);
  assert.equal(tracker.view.rows.find(({ id }) => id === "guard").characters[0].conditions[0].remaining, 1);
  assert.equal(tracker.next(), false);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.initiative.view.cadence, "round");
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.view.activeId, "scout");
  assert.equal(restored.initiative.view.manuallyOrdered, true);
  assert.equal(restored.initiative.view.battlefield[0].remaining, 2);
  assert.equal(restored.redo(), true);
  restored.initiative.setTotal("guard", 21);
  restored.initiative.setTotal("scout", 4);
  restored.initiative.next();
  assert.equal(restored.initiative.view.activeId, "guard");
  assert.equal(restored.initiative.previous(), false);
});

test("roll cadence works with shared Party Initiative and survives ending a battle", () => {
  const session = freshSession();
  const tracker = session.initiative;
  session.tile("entry").startCombat();
  tracker.configure("d10", "low", "party", "round");
  tracker.setTotal("party", 5);
  tracker.next();
  tracker.next();
  assert.equal(tracker.view.cadence, "round");
  assert.equal(tracker.view.rows[0].total, null);
  assert.equal(tracker.roll("party", () => 0.3), true);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "party");
  tracker.clear();
  assert.equal(tracker.view.cadence, "round");
  session.tile("entry").startCombat();
  assert.equal(tracker.view.cadence, "round");
  assert.equal(tracker.view.round, 1);
});

test("the initiative picker orders combatants with no scores and keeps unpicked numeric turns", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["guard", "scout", "mage", "porter"]) {
    session.addMarker({ id, name: id, type: "npc", description: "", image: null }, "entry");
    tracker.add(id);
  }
  tracker.setTotal("guard", 17);
  assert.equal(tracker.pickOrder(["mage", "mage"]), false);
  assert.equal(tracker.pickOrder(["missing"]), false);
  assert.equal(tracker.pickOrder(["mage", "scout"]), true);
  assert.deepEqual(tracker.view.rows.map(({ id, total, ready }) => [id, total, ready]),
    [["mage", null, true], ["scout", null, true], ["guard", 17, true], ["porter", null, false]]);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "mage");
  assert.equal(tracker.takeTurn("porter"), false);
  assert.equal(tracker.moveRow("mage", 1), true);
  assert.equal(tracker.view.activeId, "scout");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "mage");

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.initiative.view.activeId, "mage");
  assert.equal(restored.initiative.sortByInitiative(), true);
  assert.equal(restored.initiative.view.activeId, null);
  assert.equal(restored.initiative.view.rows.find(({ id }) => id === "mage").ready, false);
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.view.activeId, "mage");
});

test("manual initiative works for party turns and clears at per-round rollover", () => {
  const session = freshSession();
  const tracker = session.initiative;
  session.tile("entry").startCombat();
  session.createCombatant({ id: "ogre", name: "Ogre", type: "monster", description: "", image: null }, "entry");
  tracker.configure("d10", "low", "party", "round");
  assert.equal(tracker.pickOrder(["ogre", "party"]), true);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "ogre");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "party");
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.round, 2);
  assert.equal(tracker.view.activeId, null);
  assert.ok(tracker.view.rows.every(({ ready }) => !ready));
  assert.equal(tracker.pickOrder(["party", "ogre"]), true);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.activeId, "party");
});

test("manual initiative is the default and applies picked order and signed totals in one step", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["scout", "guard", "mage", "ogre"]) {
    session.addMarker({ id, name: id, type: "npc", description: "", image: null }, "entry");
    tracker.add(id);
  }
  assert.equal(tracker.view.method, "manual");
  assert.equal(tracker.pickOrder(["scout"], [["guard", Infinity]]), false);
  assert.ok(tracker.view.rows.every(row => !row.ready));
  assert.equal(tracker.pickOrder(["scout"], [["guard", -2], ["mage", 0], ["ogre", 18]]), true);
  assert.deepEqual(tracker.view.rows.map(({ id, total, ready }) => [id, total, ready]),
    [["scout", null, true], ["ogre", 18, true], ["mage", 0, true], ["guard", -2, true]]);
  assert.equal(session.undo(), true);
  assert.ok(tracker.view.rows.every(row => !row.ready));
  assert.equal(session.redo(), true);
  assert.equal(tracker.pickOrder([], [["guard", 20]]), true);
  assert.deepEqual(tracker.view.rows.map(({ id, ready }) => [id, ready]),
    [["guard", true], ["ogre", true], ["mage", true], ["scout", false]]);
});

test("dice can be opted into and picker totals on shared turns stay separate", () => {
  const session = freshSession();
  const tracker = session.initiative;
  session.tile("entry").startCombat();
  assert.equal(tracker.configure("d10", "low", "party", "round", "dice"), true);
  assert.equal(tracker.pickOrder([], [["party", 6]]), true);
  assert.equal(tracker.view.rows[0].total, 6);
  assert.equal(tracker.configure("d10", "low", "individual"), true);
  assert.equal(tracker.view.rows[0].total, null);
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.initiative.view.method, "dice");
  assert.equal(restored.initiative.clear(), true);
  session.tile("entry").startCombat();
  assert.equal(tracker.view.method, "dice");
});

test("editing a picked combatant's total moves that actor into numeric initiative order", () => {
  const session = freshSession();
  const tracker = session.initiative;
  for (const id of ["scout", "guard", "mage"]) {
    session.addMarker({ id, name: id, type: "npc", description: "", image: null }, "entry");
    tracker.add(id);
  }
  tracker.pickOrder(["scout", "guard"], [["mage", 15]]);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["scout", "guard", "mage"]);
  assert.equal(tracker.setTotal("scout", 10), true);
  assert.deepEqual(tracker.view.pickedIds, ["guard"]);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["guard", "mage", "scout"]);
  assert.equal(tracker.setTotal("scout", 20), true);
  assert.deepEqual(tracker.view.rows.map(({ id }) => id), ["guard", "scout", "mage"]);
  assert.equal(session.undo(), true);
  assert.equal(session.undo(), true);
  assert.deepEqual(tracker.view.pickedIds, ["scout", "guard"]);
});

test("teleport markers use the current source, support a chosen destination and expose their icon", () => {
  const session = freshSession();
  assert.equal(session.addMarker({
    id: "portal", type: "teleport", name: "Portal", description: "", image: null,
    tile: "entry", destination: "cellar-stairs", icon: "◎"
  }, "entry"), true);
  const portal = session.actor("portal");
  assert.equal(portal.icon, "◎");
  assert.equal(session.actor("party").icon, "⚔");
  assert.equal(portal.activate("no-such-tile").ok, false);
  assert.equal(portal.activate().ok, true);
  assert.equal(session.positionOf("party"), "cellar-stairs");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(portal.activate("west-stairs").ok, true);
  assert.equal(session.positionOf("party"), "west-stairs");
  assert.equal(session.removeMarker(portal.id), true);
  assert.equal(portal.activate().ok, false);
});

test("session events report committed travel, trap resolution, and history without replay", () => {
  const session = freshSession();
  const { events } = session;
  assert.equal(events, session.combatEvents);
  session.tile("east-stairs").reveal();
  session.moveMarker("party", "east-stairs");
  const received = [];
  for (const type of ["locationLeave", "locationArrive", "tileRevealed", "trapResolved", "historyStepped"]) {
    events.addEventListener(type, event => {
      received.push([type, event.detail, session.positionOf("party"), session.canUndo]);
    });
  }
  assert.equal(session.actor("stair-trap").trigger().ok, true);
  assert.deepEqual(received.map(([type]) => type), ["locationLeave", "locationArrive", "tileRevealed", "trapResolved"]);
  assert.ok(received.every(([, , position, canUndo]) => position === "cellar-stairs" && canUndo));
  assert.equal(received[3][1].after, "sprung");
  assert.equal(session.undo(), true);
  assert.equal(session.redo(), true);
  assert.deepEqual(received.slice(4).map(([type, detail, position]) => [type, detail.direction, detail.applied, position]),
    [["historyStepped", "undo", true, "east-stairs"], ["historyStepped", "redo", true, "cellar-stairs"]]);
});

test("combat round events distinguish finishing, reviewing, and ending combat", () => {
  const session = freshSession();
  const tracker = session.initiative;
  session.tile("entry").startCombat();
  tracker.setTotal("party", 10);
  const notices = [];
  for (const type of ["roundBegin", "roundEnd", "turnBegin", "turnEnd"]) {
    session.events.addEventListener(type, ({ detail }) => notices.push([type, detail.round, detail.completed ?? detail.review]));
  }
  tracker.next();
  tracker.next();
  tracker.previous();
  tracker.next();
  tracker.clear();
  assert.deepEqual(notices, [
    ["roundBegin", 1, undefined], ["turnBegin", 1, false],
    ["turnEnd", 1, true], ["roundEnd", 1, undefined], ["roundBegin", 2, undefined], ["turnBegin", 2, false],
    ["turnEnd", 2, false], ["turnBegin", 1, true],
    ["turnEnd", 1, false], ["turnBegin", 2, true],
    ["turnEnd", 2, false]
  ]);
});

test("Undo and Redo requested by listeners wait for the full command event batch", () => {
  const session = freshSession();
  session.tile("entry").startCombat();
  session.initiative.setTotal("party", 15);
  const seen = [];
  session.events.addEventListener("initiativeChanged", () => {
    seen.push(["initiativeChanged", session.initiative.view.activeId]);
    session.undo();
  });
  session.events.addEventListener("turnBegin", ({ detail }) => {
    seen.push(["turnBegin", detail.turnId, session.initiative.view.activeId]);
  });
  session.events.addEventListener("historyStepped", ({ detail }) => {
    seen.push([detail.direction, session.initiative.view.activeId]);
    if (detail.direction === "undo") session.redo();
  });
  assert.equal(session.initiative.next(), true);
  assert.deepEqual(seen, [
    ["initiativeChanged", "party"], ["turnBegin", "party", "party"], ["undo", null], ["redo", "party"]
  ]);
});

test("removing the last actor clears its active turn in the marker removal entry", () => {
  const session = freshSession();
  const actor = { id: "opponent", name: "Opponent", type: "npc", description: "", image: null };
  session.addMarker(actor, "entry");
  session.actor(actor.id).startCombat();
  session.initiative.setTotal(actor.id, 12);
  session.initiative.next();
  assert.equal(session.removeMarker(actor.id), true);
  assert.equal(session.initiative.view.activeId, null);
  assert.deepEqual(session.initiative.view.rows, []);
  assert.equal(session.undo(), true);
  assert.ok(session.actor(actor.id));
  assert.equal(session.initiative.view.activeId, actor.id);
});

test("exiting with a folded PC removes their active turn in the same command", () => {
  const session = freshSession();
  const member = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  session.actor("party").addMember(member);
  session.tile("entry").startCombat();
  session.initiative.setTotal(member.id, 12);
  session.initiative.next();

  assert.equal(session.exitDungeon("entry"), true);
  assert.equal(session.marker("party"), undefined);
  assert.equal(session.initiative.view.activeId, null);
  assert.deepEqual(session.initiative.view.rows, []);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.rosterFor("party")[0].id, member.id);
  assert.equal(restored.initiative.view.activeId, member.id);
  assert.equal(restored.redo(), true);
  assert.equal(restored.marker("party"), undefined);
  assert.deepEqual(restored.initiative.view.rows, []);
});

test("retagging a combatant as a nonactor restores selection and conditions with one Undo", () => {
  const session = freshSession();
  const actor = { id: "guard", type: "npc", name: "Guard", description: "", image: null };
  session.addMarker(actor, "entry");
  session.actor(actor.id).startCombat();
  session.initiative.setTotal(actor.id, 12);
  session.initiative.next();
  assert.equal(session.initiative.addCondition(actor.id, { id: "poison", name: "Poisoned", type: "damage", remaining: null }), true);

  assert.equal(session.editMarker(actor.id, { ...actor, type: "flag" }), true);
  assert.deepEqual(session.initiative.view.rows, []);
  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.marker(actor.id).type, "npc");
  assert.equal(restored.initiative.view.activeId, actor.id);
  assert.equal(restored.initiative.view.rows[0].characters[0].conditions[0].name, "Poisoned");
  assert.equal(restored.redo(), true);
  assert.equal(restored.marker(actor.id).type, "flag");
  assert.deepEqual(restored.initiative.view.rows, []);
});

test("moving a PC away from the shared Party turn updates initiative as part of travel", () => {
  const session = freshSession();
  const pc = { id: "scout", type: "pc", name: "Scout", description: "", image: null };
  session.addMarker(pc, "entry");
  session.changeExploration("west-stairs", true);
  const tracker = session.initiative;
  tracker.configure("d20", "high", "party");
  session.tile("entry").startCombat();
  tracker.setTotal("party", 12);
  tracker.next();
  assert.equal(tracker.view.activeId, "party");
  assert.equal(session.actor(pc.id).moveTo(session.tile("west-stairs")).ok, true);
  assert.equal(tracker.view.activeId, null);
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf(pc.id), "entry");
  assert.equal(tracker.view.activeId, "party");
  assert.equal(session.redo(), true);
  assert.equal(session.positionOf(pc.id), "west-stairs");
  assert.equal(tracker.view.activeId, null);
});

test("rolling initiative commits the scores before roll notifications and keeps the audit log through replay", () => {
  const session = freshSession();
  session.tile("entry").startCombat();
  const seen = [];
  session.events.addEventListener("initiativeChanged", () => session.undo());
  session.events.addEventListener("rollRecorded", ({ detail }) => {
    seen.push([session.initiative.view.rows[0].total, detail.roll.result]);
  });
  assert.equal(session.initiative.roll(undefined, () => 0.5), true);
  assert.deepEqual(seen, [[11, "d20 [11] = 11 + 0 = 11"]]);
  assert.equal(session.initiative.view.rows[0].total, null);
  assert.equal(session.rolls.length, 1);
  assert.equal(session.redo(), true);
  assert.equal(session.initiative.view.rows[0].total, 11);
  assert.equal(session.rolls.length, 1);
  assert.equal(seen.length, 1);
});

test("restarting publishes the first opening before a queued Undo and Redo does not replay it", () => {
  const session = freshSession();
  session.changeExploration("west-stairs", true);
  session.moveMarker("party", "west-stairs");
  const seen = [];
  session.events.addEventListener("adventureRestarted", () => session.undo());
  session.events.addEventListener("adventureOpening", () => seen.push(session.positionOf("party")));
  assert.equal(session.restartAdventure(), true);
  assert.deepEqual(seen, ["entry"]);
  assert.equal(session.positionOf("party"), "west-stairs");
  const restored = new Session(adventure, url, () => session.serialize());
  restored.events.addEventListener("adventureOpening", () => seen.push("replayed"));
  assert.equal(restored.redo(), true);
  assert.equal(restored.positionOf("party"), "entry");
  assert.deepEqual(seen, ["entry"]);
  assert.equal(restored.beginOpening(), false);
});

test("an encounter or character roll batch publishes every result before a listener can undo", () => {
  const session = freshSession();
  session.tile("west-stairs").reveal();
  const seen = [];
  session.events.addEventListener("rollRecorded", ({ detail: { roll } }) => {
    seen.push([roll.label, session.isExplored("west-stairs"), session.rolls.length]);
    if (roll.label === "Chance") session.undo();
  });
  session.logRolls([{ label: "Chance", result: "Hit" }, { label: "Table", result: "Rat" }]);
  assert.deepEqual(seen, [["Chance", true, 2], ["Table", true, 2]]);
  assert.equal(session.isExplored("west-stairs"), false);
  assert.equal(session.redo(), true);
  assert.equal(session.rolls.length, 2);
});

test("defeating the last actor in a round runs round effects in the defeat history entry", () => {
  for (const cadence of ["once", "round"]) {
    const session = freshSession();
    const tracker = session.initiative;
    const scout = { id: "scout", name: "Scout", type: "pc", description: "", image: null };
    const monster = { id: "test-rat", name: "Test rat", type: "monster", description: "", image: null, loot: "A key" };
    session.addMarker(scout, "entry");
    session.addMarker(monster, "entry");
    tracker.configure("d20", "high", "individual", cadence);
    session.tile("entry").startCombat();
    tracker.addCondition(scout.id, { id: "poison", name: "Poisoned", type: "damage", remaining: 2 });
    tracker.addBattlefieldCondition({ ...battlefieldPresets[2], id: "smoke", rounds: 2 });
    tracker.setTotal(scout.id, 15);
    tracker.setTotal(monster.id, 10);
    tracker.next();
    tracker.next();
    assert.equal(tracker.view.activeId, monster.id);

    const lifecycle = [];
    for (const type of ["turnEnd", "roundEnd", "roundBegin", "turnBegin"]) {
      session.events.addEventListener(type, ({ detail }) => lifecycle.push([type, detail.round, detail.completed]));
    }
    assert.equal(session.actor(monster.id).defeat(), true);
    const expected = [
      ["turnEnd", 1, false], ["roundEnd", 1, undefined], ["roundBegin", 2, undefined]
    ];
    if (cadence === "once") expected.push(["turnBegin", 2, undefined]);
    assert.deepEqual(lifecycle, expected);
    assert.equal(tracker.view.round, 2);
    assert.equal(tracker.view.activeId, cadence === "round" ? null : scout.id);
    assert.equal(tracker.view.rows[0].total, cadence === "round" ? null : 15);
    assert.equal(tracker.view.rows[0].characters[0].conditions[0].remaining, 1);
    assert.equal(tracker.view.battlefield[0].remaining, 1);
    assert.equal(session.awards[0].loot, "A key");

    const restored = new Session(adventure, url, () => session.serialize());
    assert.equal(restored.undo(), true);
    assert.equal(restored.initiative.view.activeId, monster.id);
    assert.equal(restored.initiative.view.round, 1);
    assert.equal(restored.initiative.view.battlefield[0].remaining, 2);
    assert.deepEqual(restored.awards, []);
    assert.equal(restored.redo(), true);
    assert.equal(restored.marker(monster.id), undefined);
    assert.equal(restored.initiative.view.round, 2);
    assert.equal(restored.initiative.view.battlefield[0].remaining, 1);
    assert.equal(restored.awards[0].loot, "A key");
  }
});

test("session listeners cannot interrupt a committed event batch with a second mutation", () => {
  const session = freshSession();
  const destination = session.tile("west-stairs");
  destination.reveal();
  session.tile("entry").startCombat();
  session.editNote("party", "Original note");
  const party = session.actor("party");
  const results = [];
  session.events.addEventListener("locationLeave", () => {
    results.push(
      party.moveTo(session.tile("entry")).ok,
      destination.conceal(),
      session.editNote("party", "Nested edit"),
      session.logRoll("Nested roll", "1"),
      session.initiative.roll("party", () => 0.5)
    );
  }, { once: true });
  const arrivals = [];
  session.events.addEventListener("locationArrive", ({ detail }) => {
    arrivals.push([detail.locationId, session.positionOf("party")]);
  });
  assert.equal(party.moveTo(destination).ok, true);
  assert.deepEqual(results, [false, false, false, false, false]);
  assert.deepEqual(arrivals, [["west-stairs", "west-stairs"]]);
  assert.equal(session.noteFor("party"), "Original note");
  assert.deepEqual(session.rolls, []);
  assert.equal(session.initiative.view.rows[0].total, null);
  assert.equal(party.moveTo(session.tile("entry")).ok, true);
  assert.deepEqual(arrivals.at(-1), ["entry", "entry"]);
});

test("emptying combat started from the tracker clears the round and battlefield until Undo", () => {
  const session = freshSession();
  const tracker = session.initiative;
  assert.equal(tracker.configure("2d6", "low", "individual"), true);
  assert.equal(tracker.add("party"), true);
  assert.equal(tracker.addBattlefieldCondition({ ...battlefieldPresets[2], id: "smoke", rounds: 3 }), true);
  assert.equal(tracker.setTotal("party", 8), true);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.next(), true);
  assert.equal(tracker.view.round, 2);
  assert.equal(tracker.view.battlefield[0].remaining, 2);

  const endings = [];
  session.events.addEventListener("combatEnd", ({ detail }) => endings.push(detail.reason));
  assert.equal(tracker.remove("party"), true);
  assert.deepEqual(endings, ["rosterEmpty"]);
  assert.equal(tracker.view.hasEntries, false);
  assert.deepEqual(tracker.view.battlefield, []);
  assert.equal(tracker.view.round, 1);
  assert.equal(tracker.view.dice, "2d6");

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.initiative.view.activeId, "party");
  assert.equal(restored.initiative.view.round, 2);
  assert.equal(restored.initiative.view.battlefield[0].remaining, 2);
  assert.equal(restored.redo(), true);
  assert.equal(restored.initiative.add("party"), true);
  assert.equal(restored.initiative.view.round, 1);
  assert.deepEqual(restored.initiative.view.battlefield, []);
});

test("feature loot is claimed once, survives reload, and can be undone without removing the feature", () => {
  const session = freshSession();
  const id = "guardroom-cabinet";
  const tile = "west-room";
  assert.equal(session.claimFeatureLoot(id), false);
  session.tile(tile).reveal();
  const cabinet = session.marker(id);
  assert.equal(cabinet.investigation[1].skill, "Listen");
  assert.equal(cabinet.next, "watch-tally");
  assert.equal(session.removeMarker(id), false);
  assert.equal(session.claimFeatureLoot(id), true);
  assert.equal(session.claimFeatureLoot(id), false);
  const saved = new Session(adventure, url, () => session.serialize());
  assert.equal(saved.marker(id).lootClaimed, true);
  assert.equal(saved.awards[0].loot, cabinet.loot);
  assert.equal(saved.undo(), true);
  assert.notEqual(saved.marker(id).lootClaimed, true);
  assert.deepEqual(saved.awards, []);
  assert.equal(saved.redo(), true);
  assert.equal(saved.awards.length, 1);
  assert.equal(saved.completeEvent(cabinet.next), true);
  assert.ok(saved.marker(id));
  assert.equal(saved.restartAdventure(), true);
  assert.notEqual(saved.marker(id).lootClaimed, true);
});

test("features validate skill checks and ordinary markers can link to a cutscene", () => {
  const manifest = structuredClone(data);
  const watch = manifest.entities.find(entity => entity.id === "watch");
  watch.next = "watch-tally";
  assert.equal(readAdventure(manifest, url).entities.get("watch").next, "watch-tally");
  watch.next = "lantern-rat";
  assert.throws(() => readAdventure(manifest, url), /Invalid transition/);
  watch.next = "watch-tally";
  manifest.entities.find(entity => entity.id === "guardroom-cabinet").investigation[0].difficulty = -1;
  assert.throws(() => readAdventure(manifest, url), /Invalid map entity/);
});
