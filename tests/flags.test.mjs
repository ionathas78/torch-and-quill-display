import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { Session } from "../session.js";

const url = "https://example.test/adventure.json";
const empty = () => null;
const flagFixture = () => ({
  version: 2, id: "flag-demo", title: "Flag Demo",
  flags: { key_inserted: false, statue_moved: false },
  floors: [{
    id: "ground", name: "Ground", size: [2, 1], ingress: "entry",
    tiles: [
      {
        id: "entry", name: "Entry", kind: "room", bounds: [0, 0, 1, 1],
        description: "A closed door.", image: "closed.webp",
        flagActions: [
          { flag: "key_inserted", label: "Insert key", activeLabel: "Remove key" },
          { flag: "statue_moved", label: "Move statue" }
        ],
        variants: [
          { flag: "key_inserted", description: "An open door.", image: "open.webp", imageAlt: "An open doorway" },
          { flag: "statue_moved", imageAlt: "An opening beside a shifted statue" }
        ]
      },
      { id: "vault", name: "Vault", kind: "room", bounds: [1, 0, 1, 1] }
    ]
  }],
  conditionalLinks: [{ between: ["entry", "vault"], flag: "key_inserted" }]
});

test("designer actions drive tile variants and adjacency from the same boolean", () => {
  const data = flagFixture();
  const adventure = readAdventure(data, url);
  const session = new Session(adventure, url, empty);
  assert.deepEqual(session.flags, { key_inserted: false, statue_moved: false });
  assert.equal(session.shadowTiles().has("vault"), false);
  assert.equal(session.tilePresentation("entry").description, "A closed door.");

  const entry = session.tile("entry");
  const vault = session.tile("vault");
  assert.deepEqual(vault.featureActions(), []);
  assert.equal(vault.activateFeature("key_inserted"), false);
  assert.equal(session.canUndo, false);
  assert.equal(entry.featureActions()[0].label, "Insert key");
  assert.equal(entry.activateFeature("key_inserted"), true);
  assert.equal(entry.featureActions()[0].label, "Remove key");
  assert.equal(session.flags.key_inserted, true);
  assert.equal(session.tilePresentation("entry").image, "https://example.test/open.webp");
  assert.equal(session.shadowTiles().has("vault"), true);
  assert.equal(entry.activateFeature("statue_moved"), true);
  assert.equal(session.tilePresentation("entry").imageAlt, "An opening beside a shifted statue");
  assert.equal(entry.activateFeature("statue_moved"), true);
  assert.equal(session.flags.statue_moved, false);
  assert.equal(session.tilePresentation("entry").imageAlt, "An open doorway");
  assert.equal(session.toggleFlag("key_inserted", "entry"), true);
  assert.equal(session.shadowTiles().has("vault"), false);
  assert.equal(session.tilePresentation("entry").description, "A closed door.");
  assert.equal(session.undo(), true);
  assert.equal(session.flags.key_inserted, true);
  assert.equal(session.shadowTiles().has("vault"), true);

  data.flags.new_flag = true;
  const reloaded = new Session(readAdventure(data, url), url, () => session.serialize());
  assert.deepEqual(reloaded.flags, { key_inserted: true, statue_moved: false, new_flag: true });
  assert.equal(reloaded.redo(), true);
  assert.equal(reloaded.flags.key_inserted, false);
  assert.equal(reloaded.tilePresentation("entry").image, "https://example.test/closed.webp");
  assert.equal(reloaded.toggleFlag("new_flag", "vault"), false);
});

test("secret discovery sets its flag together with the chosen entrance and migrates old saves", async () => {
  const sample = new URL("../adventures/lantern-keep/adventure.json", import.meta.url);
  const data = JSON.parse(await readFile(sample, "utf8"));
  const adventure = readAdventure(data, url);
  const oldData = structuredClone(data);
  delete oldData.flags;
  delete oldData.secrets.find(secret => secret.id === "smuggler-route").flag;
  delete oldData.floors[1].tiles.find(tile => tile.id === "vault").variants;

  for (const original of [readAdventure(oldData, url), adventure]) {
    const session = new Session(original, url, empty);
    session.changeExploration("vault", true);
    session.changeExploration("store", true);
    assert.equal(session.discoverSecret("smuggler-route", "vault"), true);
    const restored = new Session(adventure, url, () => session.serialize());
    assert.equal(restored.flags.smugglers_run_found, true);
    assert.equal(restored.shadowTiles().has("smuggler-run"), true);
    assert.equal(restored.shadowTiles().has("smuggler-entry"), false);
    assert.match(restored.tilePresentation("vault").description, /shifted slab/);
    assert.equal(restored.undo(), true);
    assert.equal(restored.flags.smugglers_run_found, false);
    assert.equal(restored.shadowTiles().has("smuggler-run"), false);
    assert.match(restored.tilePresentation("vault").image, /sealed-vault.webp$/);
    assert.equal(restored.redo(), true);
    assert.equal(restored.shadowTiles().has("smuggler-run"), true);
    assert.equal(restored.restoreFog(), true);
    assert.equal(restored.flags.smugglers_run_found, false);
    assert.equal(restored.undo(), true);
    assert.equal(restored.flags.smugglers_run_found, true);
    assert.equal(restored.shadowTiles().has("smuggler-run"), true);
  }
});

test("the manifest rejects nonboolean defaults and references to undeclared flags", () => {
  const data = flagFixture();
  data.flags.key_inserted = "false";
  assert.throws(() => readAdventure(data, url), /Invalid adventure flag/);
  data.flags.key_inserted = false;
  data.conditionalLinks[0].flag = "absent";
  assert.throws(() => readAdventure(data, url), /Invalid flag condition/);
});
