import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { formatSessionRecap } from "../recap.js";
import { readAdventure } from "../adventure.js";
import { Session } from "../session.js";

const manifest = new URL("../adventures/lantern-keep/adventure.json", import.meta.url);
const manifestURL = "https://example.test/adventures/lantern-keep/adventure.json";
const adventure = readAdventure(JSON.parse(await readFile(manifest, "utf8")), manifestURL);
const emptyStorage = () => null;

test("party movement reports armed traps and remains reversible after reload", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  assert.equal(session.moveMarker("party", "east-stairs"), undefined);
  assert.equal(session.canUndo, false);
  session.changeExploration("east-stairs", true);
  assert.deepEqual(session.moveMarker("party", "east-stairs").map(trap => trap.id), ["stair-trap"]);
  assert.equal(session.positionOf("party"), "east-stairs");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), "entry");

  const reloaded = new Session(adventure, manifestURL, key => key === session.storageKey ? session.serialize() : null);
  assert.equal(reloaded.canRedo, true);
  assert.equal(reloaded.redo(), true);
  assert.equal(reloaded.positionOf("party"), "east-stairs");
  assert.equal(reloaded.canRedo, false);
});

test("a version 2 save made before Session can replay the same movement entry", () => {
  const oldLog = [{
    action: { type: "move-marker", marker: "party", category: "party", name: "The Company",
      from: "entry", to: "east-stairs" },
    changes: [{ field: "positions", id: "party", before: "entry", after: "east-stairs" }]
  }];
  const storageKey = `torch-and-quill:v2:${JSON.stringify([manifestURL, adventure.id])}`;
  const oldSave = JSON.stringify({
    revealed: ["entry", "east-stairs"],
    positions: { party: "entry" },
    notes: { party: "Keep the group together." },
    changeLog: { version: 1, cursor: 0, entries: oldLog }
  });
  const session = new Session(adventure, manifestURL, key => key === storageKey ? oldSave : null);
  assert.equal(session.redo(), true);
  assert.equal(session.noteFor("party"), "Keep the group together.");
  assert.equal(session.positionOf("party"), "east-stairs");
  assert.deepEqual(JSON.parse(session.serialize()).changeLog.entries, oldLog);
});

test("a version 1 grid save is read from the legacy key and serialized with tile IDs", () => {
  const currentKey = `torch-and-quill:v2:${JSON.stringify([manifestURL, adventure.id])}`;
  const legacyKey = `torch-and-quill:v1:${JSON.stringify([manifestURL, adventure.id])}`;
  const keysRead = [];
  const session = new Session(adventure, manifestURL, key => {
    keysRead.push(key);
    return key === legacyKey ? JSON.stringify({
      revealed: ["1,5", "3,4", "30,40"],
      addedMarkers: [{ id: "guide", type: "npc", name: "Guide", description: "" }],
      positions: { party: [3, 4], guide: [1, 5] },
      notes: { party: "Meet at the stairs.", guide: "Wait at the gate." }
    }) : null;
  });

  assert.deepEqual(keysRead, [currentKey, legacyKey]);
  assert.equal(session.storageKey, currentKey);
  assert.deepEqual([...session.revealedTiles], ["entry", "west-stairs"]);
  assert.equal(session.positionOf("party"), "west-stairs");
  assert.equal(session.noteFor("party"), "Meet at the stairs.");
  assert.equal(session.marker("guide").name, "Guide");
  assert.equal(session.positionOf("guide"), "entry");
  assert.equal(session.noteFor("guide"), "Wait at the gate.");
  assert.equal(session.canUndo, false);

  const restored = new Session(adventure, manifestURL, key => {
    assert.equal(key, currentKey);
    return session.serialize();
  });
  assert.equal(restored.serialize(), session.serialize());
});

test("an invalid history cursor leaves the rest of the saved session usable", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  session.editNote("party", "Keep this note.");
  const saved = JSON.parse(session.serialize());
  saved.changeLog.cursor = saved.changeLog.entries.length + 1;

  const restored = new Session(adventure, manifestURL, () => JSON.stringify(saved));
  assert.equal(restored.noteFor("party"), "Keep this note.");
  assert.equal(restored.canUndo, false);
  assert.equal(restored.canRedo, false);
  assert.deepEqual(JSON.parse(restored.serialize()).changeLog, { version: 1, cursor: 0, entries: [] });
});

test("the recap follows the cursor and separates Party movement from GM reveals", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  assert.equal(formatSessionRecap(adventure, session.explorationActions()), "");
  session.changeExploration("west-stairs", true);
  session.editNote("party", "GM-only note outside the timeline.");
  session.moveMarker("party", "west-stairs");
  session.undo();

  const undone = formatSessionRecap(adventure, session.explorationActions());
  assert.match(undone, /1\. Revealed Western Stairwell \(Ground floor\)\./);
  assert.doesNotMatch(undone, /moved|GM-only note/);

  const restored = new Session(adventure, manifestURL, () => session.serialize());
  restored.redo();
  const redone = formatSessionRecap(adventure, restored.explorationActions());
  assert.match(redone, /2\. The Fellowship moved from Entry Passage \(Ground floor\) to Western Stairwell \(Ground floor\)\./);
  restored.undo();
  restored.changeExploration("toll-passage", true);
  assert.equal(restored.canRedo, false);
  const updated = formatSessionRecap(adventure, restored.explorationActions());
  assert.match(updated, /2\. Revealed South Passage/);
  assert.doesNotMatch(updated, /moved/);
});

test("a revised adventure skips incompatible entries and preserves usable Undo and Redo", async () => {
  const old = new Session(adventure, manifestURL, emptyStorage);
  old.editNote("party", "Keep the lantern lit.");
  old.changeExploration("west-stairs", true);
  old.moveMarker("party", "west-stairs");
  old.changeExploration("toll-passage", true);

  const revised = JSON.parse(await readFile(manifest, "utf8"));
  revised.floors[0].tiles = revised.floors[0].tiles.filter(tile => tile.id !== "west-stairs");
  const next = readAdventure(revised, manifestURL);
  let session = new Session(next, manifestURL, () => old.serialize());

  assert.deepEqual(session.explorationActions(), [{ type: "reveal-tile", tile: "toll-passage" }]);
  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: true, skipped: 0 });
  assert.equal(session.isExplored("toll-passage"), false);

  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: true, skipped: 2 });
  assert.equal(session.noteFor("party"), "");
  assert.equal(session.canUndo, false);

  const saved = session.serialize();
  assert.deepEqual(JSON.parse(saved).changeLog.entries.map(entry => Boolean(entry.inconsistent)), [false, true, true, false]);
  session = new Session(next, manifestURL, () => saved);
  assert.equal(session.redo(), true);
  assert.equal(session.noteFor("party"), "Keep the lantern lit.");
  assert.equal(session.redo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: true, skipped: 2 });
  assert.equal(session.isExplored("toll-passage"), true);
  assert.equal(session.isExplored("west-stairs"), false);
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.canRedo, false);
});

test("Undo advances and records the skip even when there is no usable entry", async () => {
  const old = new Session(adventure, manifestURL, emptyStorage);
  old.changeExploration("west-stairs", true);
  const revised = JSON.parse(await readFile(manifest, "utf8"));
  revised.floors[0].tiles = revised.floors[0].tiles.filter(tile => tile.id !== "west-stairs");
  const next = readAdventure(revised, manifestURL);

  const session = new Session(next, manifestURL, () => old.serialize());
  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: false, skipped: 1 });
  assert.equal(JSON.parse(session.serialize()).changeLog.cursor, 0);
  assert.equal(session.canUndo, false);
  assert.equal(session.redo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: false, skipped: 1 });
  assert.equal(session.canRedo, false);
});

test("a history snapshot cannot restore a marker whose saved position was removed", async () => {
  const old = new Session(adventure, manifestURL, emptyStorage);
  const marker = id => ({ id, type: "pc", name: id, description: "", image: null });
  old.addMarker(marker("piper"), "west-stairs");
  old.addMarker(marker("scout"), "entry");
  const revised = JSON.parse(await readFile(manifest, "utf8"));
  revised.floors[0].tiles = revised.floors[0].tiles.filter(tile => tile.id !== "west-stairs");
  const session = new Session(readAdventure(revised, manifestURL), manifestURL, () => old.serialize());

  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: true, skipped: 0 });
  assert.equal(session.marker("piper"), undefined);
  assert.equal(session.marker("scout"), undefined);
  assert.equal(session.undo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: false, skipped: 1 });
  assert.equal(session.redo(), true);
  assert.deepEqual(session.lastHistoryStep, { applied: true, skipped: 1 });
  assert.equal(session.marker("piper"), undefined);
  assert.equal(session.positionOf("scout"), "entry");
});

test("tiles own reveal and conceal and skip unchanged visibility", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  const tile = session.tile("west-stairs");
  assert.equal(tile.conceal(), false);
  assert.equal(session.canUndo, false);
  assert.equal(tile.reveal(), true);
  assert.equal(tile.reveal(), false);
  assert.equal(session.isExplored(tile.id), true);
  assert.equal(session.shadowTiles().has("cross-hall"), true);
  assert.equal(tile.conceal(), true);
  assert.equal(tile.conceal(), false);

  const restored = new Session(adventure, manifestURL, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.equal(restored.isExplored(tile.id), true);
  assert.equal(restored.undo(), true);
  assert.equal(restored.isExplored(tile.id), false);
  assert.equal(restored.canUndo, false);
  assert.equal(restored.redo(), true);
  assert.equal(restored.isExplored(tile.id), true);
});

test("tiles show and hide independently of saved exploration", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  const hall = session.tile("cross-hall");
  const stair = session.tile("west-stairs");
  const entry = session.tile("entry");
  assert.equal(hall.visibility, "hidden");
  assert.equal(stair.visibility, "shadow");

  hall.show();
  assert.equal(hall.visibility, "shadow");
  assert.equal(session.isExplored(hall.id), false);
  entry.hide();
  assert.equal(entry.visibility, "hidden");
  assert.equal(session.isExplored(entry.id), true);
  assert.equal(session.canUndo, false);
  entry.show();
  assert.equal(entry.visibility, "explored");

  const restored = new Session(adventure, manifestURL, () => session.serialize());
  assert.equal(restored.tile(hall.id).visibility, "hidden");

  stair.reveal();
  assert.equal(stair.visibility, "explored");
  assert.equal(hall.visibility, "shadow");
  session.undo();
  assert.equal(stair.visibility, "shadow");
  assert.equal(hall.visibility, "hidden");
  session.redo();
  assert.equal(hall.visibility, "shadow");
});

test("history skips an entire group move when a revised adventure removes one traveler", async () => {
  const authored = JSON.parse(await readFile(manifest, "utf8"));
  authored.entities.push({ id: "scout", type: "pc", name: "Scout", tile: "entry", description: "" });
  const original = readAdventure(authored, manifestURL);
  const old = new Session(original, manifestURL, emptyStorage);
  old.editNote("party", "Keep together.");
  assert.equal(old.teleport("entry", "west-stairs"), true);

  authored.entities.pop();
  const revised = readAdventure(authored, manifestURL);
  const restored = new Session(revised, manifestURL, () => old.serialize());
  assert.equal(restored.undo(), true);
  assert.deepEqual(restored.lastHistoryStep, { applied: true, skipped: 1 });
  assert.equal(restored.noteFor("party"), "");
  assert.equal(restored.positionOf("party"), "west-stairs");
  assert.equal(restored.isExplored("west-stairs"), true);
  assert.equal(restored.redo(), true);
  assert.equal(restored.redo(), true);
  assert.deepEqual(restored.lastHistoryStep, { applied: false, skipped: 1 });
});

test("workspace activation follows live combat and stays outside session saves and history", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  const tabs = session.tabs();
  assert.equal(session.tabs(), tabs);
  assert.deepEqual([...tabs].map(tab => tab.id), ["map", "initiative", "dice", "log", "settings"]);
  assert.equal(tabs.active.id, "map");
  const before = session.serialize();
  const dice = tabs.get("dice");
  dice.state.drafts.set(false, { code: "2d6+3" });
  assert.equal(tabs.activate("dice"), true);
  assert.equal(tabs.activate("unknown"), false);
  assert.equal(session.serialize(), before);
  assert.equal(session.canUndo, false);

  assert.equal(session.actor("party").startCombat(), true);
  assert.equal(tabs.active.id, "initiative");
  assert.equal(tabs.active.data, session.initiative);
  tabs.activate("dice");
  assert.equal(tabs.active.state.drafts.get(false).code, "2d6+3");
  assert.equal(session.undo(), true);
  assert.equal(session.redo(), true);
  assert.equal(tabs.active.id, "dice");

  tabs.setPlayerView(true);
  assert.equal(tabs.active.id, "dice");
  tabs.activate("map");
  assert.equal(tabs.active.id, "map");
  assert.equal(tabs.active.data.markersByTile.size, 0);
  assert.equal(tabs.activate("initiative"), false);

  const reloaded = new Session(adventure, manifestURL, () => session.serialize());
  assert.equal(reloaded.tabs().active.id, "map");
  assert.equal(reloaded.tabs().get("dice").state.drafts.size, 0);
  assert.deepEqual(reloaded.initiative.view, session.initiative.view);
});


test("dice checks retain margins, GM rulings and notes without exposing private rolls", () => {
  const session = new Session(adventure, manifestURL, emptyStorage);
  const tabs = session.tabs();
  const dice = tabs.get("dice");
  const input = { code: "d2", roller: "gm", difficulty: 5, description: "Listen", target: "Door" };
  session.logRoll("Legacy", "17");
  assert.equal(session.rollCheck({ ...input, hidden: true }), true);
  assert.equal(session.rollCheck(input), true);
  assert.equal(session.rolls[2].outcome, "Terrible failure");
  assert.equal(session.toggleRollRuling(2), true);
  assert.equal(session.editRollNote(2, "The guard heard the lock."), true);
  assert.equal(session.canUndo, false);

  tabs.setPlayerView(true);
  assert.deepEqual(dice.data.rolls.map(roll => roll.index), [2]);
  assert.equal(dice.data.rolls[0].ruling, "Success at a cost");
  assert.equal(session.editRollNote(1, "Private"), false);
  assert.equal(session.toggleRollRuling(2), false);
  tabs.get("settings").state.goldBoxCharacterCreation = true;
  assert.equal(session.rollCheck({ ...input, hidden: true }), true);
  const publicRoll = dice.data.rolls.at(-1);
  assert.equal(publicRoll.label, "Player");
  assert.equal(publicRoll.outcome, "Great success");
  assert.equal(publicRoll.rollUnder, true);

  const reloaded = new Session(adventure, manifestURL, () => session.serialize());
  assert.equal(reloaded.rolls[2].note, "The guard heard the lock.");
  assert.equal(reloaded.rolls[2].margin, session.rolls[2].margin);
  assert.equal(reloaded.toggleRollRuling(2), true);
  assert.equal(reloaded.rolls[2].outcome, "Terrible failure");
  assert.equal(reloaded.rolls[2].ruling, undefined);
});
