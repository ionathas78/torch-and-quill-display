import assert from "node:assert/strict";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { Session } from "../session.js";

const url = "https://example.test/adventure.json";
const tile = (id, x) => ({ id, name: id, kind: "room", bounds: [x, 0, 1, 1] });
const fixture = () => ({
  version: 2, id: "connection-test", title: "Connection Test",
  floors: [{ id: "ground", name: "Ground", size: [4, 1], ingress: "hall",
    tiles: [tile("hall", 0), tile("vault", 1), tile("secret", 2), tile("passage", 3)] }],
  secrets: [{ id: "panel", name: "Panel Door", path: ["vault", "secret"] }],
  connections: [{ between: ["hall", "vault"], kind: "door", name: "Iron door", state: "locked" }],
  entities: [{ id: "party", name: "Party", type: "party", tile: "hall", description: "" }]
});
const makeSession = (data = fixture(), saved = null) => new Session(readAdventure(data, url), url, () => saved);

test("known locked doors block group travel, then opening enables travel in both directions", () => {
  const session = makeSession();
  const travel = () => session.tile("vault").travelThrough(session.travelActorsAt("hall"));
  assert.deepEqual(travel(), { ok: false, reason: "Iron door is locked." });
  assert.equal(session.canUndo, false);
  assert.equal(session.shadowTiles().has("vault"), false);
  assert.equal(session.changeConnection("hall", "vault", "closed"), true);
  assert.equal(session.changeConnection("hall", "vault", "open"), true);
  assert.equal(session.shadowTiles().has("vault"), true);
  assert.equal(travel().ok, true);
  assert.equal(session.positionOf("party"), "vault");
  assert.equal(session.connectionsAt("vault").find(exit => exit.destination === "hall").state, "open");
  assert.equal(session.undo(), true);
  assert.equal(session.positionOf("party"), "hall");
  assert.equal(session.isExplored("vault"), false);
});

test("spiking a door is saved, undoable, and shared across both ends", () => {
  const session = makeSession();
  session.changeExploration("vault", true);
  assert.equal(session.changeConnection("hall", "vault", "closed"), true);
  assert.equal(session.changeConnection("vault", "hall", "spiked"), true);
  const reloaded = makeSession(fixture(), session.serialize());
  assert.equal(reloaded.connectionsAt("hall")[0].state, "spiked");
  assert.equal(reloaded.undo(), true);
  assert.equal(reloaded.connectionsAt("vault").find(exit => exit.destination === "hall").state, "closed");
  assert.equal(reloaded.redo(), true);
  assert.equal(reloaded.connectionsAt("hall")[0].state, "spiked");
  assert.equal(reloaded.moveMarker("party", "vault").length, 0);
});

test("secret doors stay absent until discovery and open passages cannot be spiked", () => {
  const session = makeSession();
  session.changeExploration("vault", true);
  session.moveMarker("party", "vault");
  assert.equal(session.connectionsAt("vault").some(exit => exit.destination === "secret"), false);
  const secret = session.tile("secret");
  const travel = () => secret.travelThrough(session.travelActorsAt("vault"));
  assert.deepEqual(travel(), { ok: false, reason: "There is no way through from here." });
  assert.equal(session.discoverSecret("panel", "vault"), true);
  assert.equal(session.connectionsAt("vault").find(exit => exit.destination === "secret").kind, "door");
  assert.equal(travel().ok, true);
  const passage = session.connectionsAt("secret").find(exit => exit.destination === "passage");
  assert.equal(passage.kind, "passage");
  assert.equal(session.changeConnection("secret", "passage", "spiked"), false);
  assert.equal(session.changeConnection("secret", "passage", "obstructed"), true);
  assert.equal(session.tile("passage").travelThrough(session.travelActorsAt("secret")).ok, false);
});

test("connection overrides reject unknown links, duplicates, and incompatible states", () => {
  const unknown = fixture();
  unknown.connections.push({ between: ["hall", "passage"], kind: "door" });
  assert.throws(() => makeSession(unknown), /existing link/);
  const duplicate = fixture();
  duplicate.connections.push({ between: ["vault", "hall"], kind: "door" });
  assert.throws(() => makeSession(duplicate), /existing link/);
  const invalid = fixture();
  invalid.connections[0] = { between: ["hall", "vault"], kind: "passage", state: "spiked" };
  assert.throws(() => makeSession(invalid), /Invalid state/);
});

test("forced-open and damaged doors allow passage and survive reload and Undo", () => {
  for (const state of ["bashed", "broken", "shattered", "removed"]) {
    const session = makeSession();
    const changed = state === "removed" ? session.changeConnection("hall", "vault", state) : session.bashConnection("hall", "vault", state);
    assert.equal(changed, true);
    const restored = makeSession(fixture(), session.serialize());
    const [door] = restored.connectionsAt("hall");
    assert.equal(door.state, state);
    assert.equal(door.denied, undefined);
    assert.equal(restored.shadowTiles().has("vault"), true);
    assert.equal(restored.tile("vault").travelThrough(restored.travelActorsAt("hall")).ok, true);
    assert.equal(restored.positionOf("party"), "vault");
    assert.equal(restored.changeConnection("vault", "hall", "closed"), state === "bashed");
    if (state === "removed") assert.deepEqual(door.actions, []);
    if (state === "bashed") assert.equal(restored.undo(), true);
    assert.equal(restored.undo(), true);
    assert.equal(restored.undo(), true);
    assert.equal(restored.connectionsAt("hall")[0].state, "locked");
  }
});

test("a flag-gated route stays blocked after a door is shattered", () => {
  const data = fixture();
  data.flags = { barrier_lifted: false };
  data.conditionalLinks = [{ between: ["hall", "vault"], flag: "barrier_lifted", value: true }];
  const session = makeSession(data);
  assert.equal(session.bashConnection("hall", "vault", "shattered"), true);
  assert.equal(session.shadowTiles().has("vault"), false);
  assert.equal(session.tile("vault").travelThrough(session.travelActorsAt("hall")).ok, false);
});


test("bash is one door action with three outcomes, separate from removal", () => {
  const session = makeSession();
  const [door] = session.connectionsAt("hall");
  assert.deepEqual(door.bashOutcomes, [
    { next: "bashed", label: "bashed open" },
    { next: "broken", label: "broken open" },
    { next: "shattered", label: "shattered" }
  ]);
  assert.equal(session.changeConnection("hall", "vault", "broken"), false);
  assert.equal(session.bashConnection("hall", "vault", "removed"), false);
  assert.equal(session.canUndo, false);
  assert.equal(session.bashConnection("hall", "vault", "broken"), true);
  assert.deepEqual(session.connectionsAt("hall")[0].bashOutcomes, []);
  assert.equal(session.bashConnection("hall", "vault", "shattered"), false);
  assert.equal(session.undo(), true);
  assert.equal(session.connectionsAt("hall")[0].state, "locked");
});

test("half doors, portcullises, and gates give sight while closed or locked without exploring the room", () => {
  for (const kind of ["half-door", "portcullis", "gate"]) {
    const data = fixture();
    data.connections[0] = { ...data.connections[0], kind };
    const session = makeSession(data);
    const [exit] = session.connectionsAt("hall");
    assert.equal(exit.destinationName, "vault");
    assert.equal(exit.denied, "Iron door is locked.");
    assert.deepEqual([...session.sightedTiles()], ["vault"]);
    assert.deepEqual(session.connectionsAt("vault"), []);
    assert.equal(session.isExplored("vault"), false);
    const travel = () => session.tile("vault").travelThrough(session.travelActorsAt("hall"));
    assert.equal(travel().ok, false);
    assert.equal(session.changeConnection("hall", "vault", "closed"), true);
    assert.equal(session.sightedTiles().has("vault"), true);
    assert.equal(travel().ok, false);
    assert.equal(session.changeConnection("hall", "vault", "open"), true);
    assert.equal(travel().ok, true);
    assert.equal(session.isExplored("vault"), true);
    assert.equal(session.sightedTiles().has("vault"), false);
    assert.equal(session.undo(), true);
    assert.equal(session.isExplored("vault"), false);
    assert.equal(session.sightedTiles().has("vault"), true);
  }
});

test("sight does not disclose an undiscovered secret connection or extend past the viewed tile", () => {
  const data = fixture();
  data.connections.push({ between: ["vault", "secret"], kind: "gate", state: "closed" });
  data.connections.push({ between: ["secret", "passage"], kind: "half-door", state: "closed" });
  const session = makeSession(data);
  session.changeExploration("vault", true);
  assert.equal(session.sightedTiles().has("secret"), false);
  assert.equal(session.discoverSecret("panel", "vault"), true);
  assert.equal(session.sightedTiles().has("secret"), true);
  assert.equal(session.isExplored("secret"), false);
  assert.equal(session.sightedTiles().has("passage"), false);
});

test("a connector trap is shared, persists, and warns once when a group crosses", () => {
  const session = makeSession();
  session.changeConnection("hall", "vault", "closed");
  session.changeConnection("hall", "vault", "open");
  session.addMarker({ id: "scout", type: "pc", name: "Scout", description: "", image: null }, "hall");
  assert.equal(session.setConnectionTrap("hall", "vault", { name: "Tripwire", trigger: "A taut wire." }), true);
  const reloaded = makeSession(fixture(), session.serialize());
  const result = reloaded.tile("vault").travelThrough(reloaded.travelActorsAt("hall"));
  assert.equal(result.ok, true);
  assert.deepEqual(result.events.at(-1).traps.map(({ name }) => name), ["Tripwire"]);
  assert.equal(reloaded.connectionTrapAt("vault", "hall").trapState, "armed");
  assert.equal(reloaded.setConnectionTrap("vault", "hall", { ...reloaded.connectionTrapAt("vault", "hall"),
    trapState: "disarmed" }), true);
  assert.equal(reloaded.connectionTrapAt("hall", "vault").trapState, "disarmed");
  assert.equal(reloaded.undo(), true);
  assert.equal(reloaded.connectionTrapAt("hall", "vault").trapState, "armed");
  assert.deepEqual(reloaded.lastLocationEvents, []);
});

test("connector traps stay hidden with undiscovered connections and ignore teleportation", () => {
  const data = fixture();
  data.connections.push({ between: ["vault", "secret"], kind: "door", trap: { name: "Panel needle" } });
  const session = makeSession(data);
  session.changeExploration("vault", true);
  assert.equal(session.connectionTrapAt("vault", "secret"), undefined);
  assert.equal(session.setConnectionTrap("vault", "secret", null), false);
  assert.equal(session.discoverSecret("panel", "vault"), true);
  assert.equal(session.connectionTrapAt("vault", "secret").name, "Panel needle");
  assert.equal(session.setConnectionTrap("vault", "secret", null), true);
  assert.equal(makeSession(data, session.serialize()).connectionTrapAt("vault", "secret"), undefined);
  assert.equal(session.undo(), true);
  assert.equal(session.moveMarker("party", "vault").length, 0);
  assert.equal(session.teleport("vault", "secret"), true);
  assert.deepEqual(session.lastLocationEvents.at(-1).traps, []);
});

test("connection manifests reject malformed trap data", () => {
  const data = fixture();
  data.connections[0].trap = { name: "", trapState: "unknown" };
  assert.throws(() => makeSession(data), /Invalid connector trap/);
});
