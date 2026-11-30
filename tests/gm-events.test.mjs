import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { rollDice } from "../event-data.js";
import { checkWandering, generateEncounter } from "../rules.js";
import { Session } from "../session.js";

const data = JSON.parse(await readFile(new URL("../adventures/lantern-keep/adventure.json", import.meta.url)));
const url = "https://example.test/adventure.json";
const adventure = readAdventure(data, url);
const freshSession = () => new Session(adventure, url, () => null);

test("a sprung trap teleports every traveler on its tile atomically across floors", () => {
  const session = freshSession();
  const source = "east-stairs";
  const destination = "cellar-stairs";
  for (const [id, type] of [["guide", "pc"], ["porter", "npc"]]) {
    assert.equal(session.addMarker({ id, type, name: id, description: "", image: null }, source), true);
  }
  session.changeExploration(source, true);
  assert.equal(session.moveMarker("party", source)[0].id, "stair-trap");
  assert.equal(session.resolveTrap("stair-trap", "sprung", destination), true);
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
  assert.equal(session.completeEvent(cutscene.id), true);
  assert.equal(session.completeEvent(cutscene.id), false);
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
  assert.equal(session.resolveTrap("stair-trap", "disarmed"), true);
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
