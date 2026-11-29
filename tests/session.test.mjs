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
  assert.match(redone, /2\. The Company moved from Entry Passage \(Ground floor\) to Western Stairwell \(Ground floor\)\./);
  restored.undo();
  restored.changeExploration("toll-passage", true);
  assert.equal(restored.canRedo, false);
  const updated = formatSessionRecap(adventure, restored.explorationActions());
  assert.match(updated, /2\. Revealed South Passage/);
  assert.doesNotMatch(updated, /moved/);
});
