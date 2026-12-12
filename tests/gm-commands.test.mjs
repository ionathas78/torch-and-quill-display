import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { createGmCommands, groupConnectors } from "../gm-commands.js";
import { Session } from "../session.js";

const manifest = new URL("../adventures/lantern-keep/adventure.json", import.meta.url);
const url = "https://example.test/adventures/lantern-keep/adventure.json";
const adventure = readAdventure(JSON.parse(await readFile(manifest, "utf8")), url);
const labels = commands => commands.map(({ label }) => label);

test("marker actions are shared across the Inspector and tile menu, with fog and player-view guards", () => {
  const session = new Session(adventure, url, () => null);
  const context = { session, adventure, playerView: false };
  const opened = [];
  const commands = createGmCommands(() => context, { openTrap: (...args) => opened.push(args), interactWithMarker: (id, run) => run() });
  const trap = session.marker("stair-trap");
  assert.deepEqual(commands.markerInspector(trap), []);
  assert.ok(session.tile("east-stairs").reveal());
  assert.deepEqual(labels(commands.markerInspector(trap)), ["Disarm", "Trigger Trap"]);
  const menu = commands.tileMenu("east-stairs", { clickedMarkerId: trap.id });
  assert.equal(menu.commands.find(({ label }) => label === `Inspect ${trap.name}`)?.category, "Entities here");
  assert.equal(menu.commands.find(({ label }) => label === "Conceal tile")?.category, "Location");
  assert.equal(menu.commands.find(({ label }) => label === "Start combat here")?.category, "Encounters");

  commands.markerInspector(trap).find(({ label }) => label === "Trigger Trap").run();
  menu.commands.find(({ label }) => label === `Trigger Trap · ${trap.name}`).run();
  assert.deepEqual(opened, [[trap, false], [trap, false]]);
  context.playerView = true;
  assert.deepEqual(commands.markerInspector(trap), []);
  assert.equal(commands.tileMenu("east-stairs", { clickedMarkerId: trap.id }), undefined);
});

test("Clear Party Roster removes only the selected party’s PCs in one reversible action", () => {
  const session = new Session(adventure, url, () => null);
  const marker = (id, type = "pc") => ({ id, type, name: id, description: "", image: null });
  const party = session.marker("party");
  const commands = createGmCommands(() => ({ session, adventure, playerView: false }), {
    characterRollerLabel: () => undefined,
    selectLocation() {},
    finishSessionCommand() {}
  });
  const label = "Clear Party Roster";
  assert.ok(!labels(commands.markerInspector(party)).includes(label));
  assert.equal(session.actor("party").addMember(marker("scout")), true);
  assert.equal(session.actor("party").addMember(marker("guard")), true);
  assert.equal(session.addMarker(marker("lookout"), "entry"), true);
  assert.equal(session.addMarker(marker("backup", "party"), "entry"), true);
  assert.equal(session.actor("backup").addMember(marker("healer")), true);
  assert.ok(labels(commands.markerInspector(party)).includes(label));
  const menu = commands.tileMenu("entry", { clickedMarkerId: party.id });
  menu.commands.find(command => command.label === `${label} · ${party.name}`).run();

  assert.equal(session.rosterFor("party").length, 0);
  assert.equal(session.actor("scout")?.record, undefined);
  assert.equal(session.actor("guard")?.record, undefined);
  assert.equal(session.positionOf("party"), "entry");
  assert.equal(session.marker("lookout").type, "pc");
  assert.deepEqual(session.rosterFor("backup").map(({ id }) => id), ["healer"]);
  assert.ok(!labels(commands.markerInspector(party)).includes(label));

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.undo(), true);
  assert.deepEqual(restored.rosterFor("party").map(({ id }) => id), ["scout", "guard"]);
  assert.equal(restored.redo(), true);
  assert.equal(restored.rosterFor("party").length, 0);
  assert.equal(restored.actor("scout")?.record, undefined);
});

test("connector commands agree across both menus and still commit reversible changes", () => {
  const session = new Session(adventure, url, () => null);
  const notifications = [];
  const commands = createGmCommands(() => ({ session, adventure, playerView: false }), {
    characterRollerLabel: () => undefined,
    refreshConnection: (...args) => notifications.push(args),
    finishSessionCommand: message => notifications.push(message)
  });
  const tileId = "entry";
  const destination = "west-stairs";
  const connector = groupConnectors(session.connectionsAt(tileId)).find(group =>
    group.exits.some(exit => exit.destination === destination));
  const connectorCommands = commands.connectorMenu(tileId, connector);
  assert.deepEqual(labels(connectorCommands), labels(commands.tileMenu(tileId, { connectorId: connector.id }).commands));
  assert.ok(labels(connectorCommands).every(label => labels(commands.tileMenu(tileId).commands).includes(label)));

  connectorCommands.find(({ label }) => label.startsWith("Obstruct")).run();
  assert.equal(session.connectionsAt(tileId).find(({ id }) => id === connector.id).state, "obstructed");
  assert.deepEqual(notifications, [[tileId, connector.id], "Connection updated"]);
  assert.equal(session.undo(), true);
  assert.equal(session.connectionsAt(tileId).find(({ id }) => id === connector.id).state, "open");
});

test("a fog tile has its limited menu and stair travel stays out of the local connector commands", () => {
  const session = new Session(adventure, url, () => null);
  const commands = createGmCommands(() => ({ session, adventure, playerView: false }), {
    characterRollerLabel: () => undefined
  });
  const shadow = commands.tileMenu("west-stairs");
  assert.equal(shadow.title, "Fog");
  assert.deepEqual(labels(shadow.commands), ["Add marker", "Reveal tile"]);
  assert.equal(commands.tileMenu("cross-hall"), undefined);

  assert.equal(session.teleport("entry", "west-stairs"), true);
  const stairConnector = groupConnectors(session.connectionsAt("west-stairs")).find(group =>
    group.exits.some(exit => exit.destination === "cellar-stairs"));
  assert.ok(stairConnector);
  assert.equal(commands.connectorMenu("west-stairs", stairConnector).some(({ label }) => label.startsWith("Travel")), false);
  assert.ok(labels(commands.tileMenu("west-stairs").commands).some(label => label.startsWith("Go Down Stairs")));
});
