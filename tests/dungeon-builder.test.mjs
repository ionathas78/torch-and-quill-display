import assert from "node:assert/strict";
import test from "node:test";
import { readAdventure } from "../adventure.js";
import { Session } from "../session.js";
import {
  corridor, dungeon, encounter, floor, link, marker, room,
  secretRoute, stairwell, toDungeonJSON, trap, wandering
} from "../tools/dungeon-builder.mjs";

const manifestURL = "https://example.invalid/dungeons/gate/adventure.json";

test("constructors build a playable dungeon without changing the authored records at export", () => {
  const draft = dungeon("The Gate", { corridorImage: "./hall.webp" });
  const entry = room("Gate House", [0, 0, 2, 2], {
    image: "./gate.webp", imageAlt: "The gate from the road"
  });
  const stairs = stairwell("Narrow Stair", [2, 0, 1, 2], { image: "./stairs.webp" });
  const passage = corridor("Concealed Passage", [0, 2, 2, 1]);
  const vault = room("Vault", [0, 3, 2, 1]);
  const landing = stairwell("Cellar Landing", [0, 0, 1, 2]);
  const cellar = room("Cellar", [1, 0, 2, 2]);
  link(stairs, landing);
  link(stairs, landing.id);

  const upper = floor("Ground Floor", [3, 4], { tiles: [entry, stairs, passage, vault] });
  draft.floors.push(upper, floor("Lower Floor", [3, 2], {
    ingress: landing,
    tiles: [landing, cellar],
    wanderingMonsters: wandering(20, [encounter("Lantern Rat", { weight: 2 }), encounter("A draft", { noEncounter: true })])
  }));
  draft.entities.push(marker("party", "The Company", entry), trap("False Step", stairs.id, { trigger: "A stone shifts." }));
  draft.secrets.push(secretRoute("Hidden Passage", [entry, passage.id, vault]));

  const json = toDungeonJSON(draft);
  const data = JSON.parse(json);
  const adventure = readAdventure(data, new URL(manifestURL));
  const session = new Session(adventure, manifestURL, () => null);
  assert.equal(upper.ingress, undefined);
  assert.deepEqual(stairs.links, [landing.id]);
  assert.deepEqual(data.floors.map(level => level.ingress), [entry.id, landing.id]);
  assert.deepEqual([...session.revealedTiles], [entry.id]);
  assert.deepEqual([...session.shadowTiles()].filter(id => !session.isExplored(id)).sort(), [landing.id, stairs.id].sort());
  assert.equal(adventure.neighbors.get(landing.id).has(stairs.id), true);
  assert.equal(adventure.tiles.get(landing.id).image, "https://example.invalid/dungeons/gate/hall.webp");
  assert.equal(data.floors[0].tiles[0].image, "./gate.webp");
  assert.equal(adventure.entities.get("false-step").trapState, "armed");
  assert.equal(adventure.floors.get("lower-floor").wanderingMonsters.totalWeight, 3);
  assert.equal(session.discoverSecret("hidden-passage", entry.id), true);
  assert.equal(session.shadowTiles().has(passage.id), true);
});

test("export refuses overlapping tiles, duplicate IDs, and missing destinations", () => {
  const entry = room("Entry", [0, 0, 2, 2]);
  const level = floor("Ground", [4, 2], { tiles: [entry] });
  const draft = dungeon("Broken Plan", { floors: [level] });
  level.tiles.push(room("Overlapping Room", [1, 0, 2, 2]));
  assert.throws(() => toDungeonJSON(draft), /overlaps/);
  level.tiles[1] = room("Entry", [2, 0, 2, 2]);
  assert.throws(() => toDungeonJSON(draft), /Invalid dungeon tile/);
  level.tiles.pop();
  link(entry, "missing-stair");
  assert.throws(() => toDungeonJSON(draft), /Invalid link from "Entry"/);
  entry.links = [];
  draft.entities.push(marker("monster", "Missing Rat", "missing-room"));
  assert.throws(() => toDungeonJSON(draft), /unknown starting tile/);
});

test("ordinary egress points get fixed markers and authored replacements take precedence", () => {
  const entry = room("Entry", [0, 0, 1, 1]);
  const down = stairwell("Descent", [1, 0, 1, 1]);
  const up = stairwell("Ascent", [0, 0, 1, 1]);
  const exit = room("Postern", [1, 0, 1, 1]);
  const draft = dungeon("Two Floors", {
    floors: [
      floor("Ground", [2, 1], { tiles: [entry, down] }),
      floor("Cellar", [2, 1], { tiles: [up, exit] })
    ],
    entities: [
      marker("stairway", "Cellar Stair", up, { icon: "↑" }),
      marker("entrance", "Postern Exit", exit)
    ]
  });
  link(down, up);
  const adventure = readAdventure(JSON.parse(toDungeonJSON(draft)), new URL(manifestURL));
  const session = new Session(adventure, manifestURL, () => null);
  const markers = session.markers();
  assert.equal(markers.length, 4);
  assert.ok(markers.every(marker => marker.fixed));
  assert.equal(adventure.entities.get("egress-entrance-entry").type, "entrance");
  assert.equal(adventure.entities.get("egress-stairway-descent").icon, "↓");
  assert.equal(markers.find(marker => marker.tile === up.id).name, "Cellar Stair");
  assert.equal(session.removeMarker("egress-stairway-descent"), false);
});
