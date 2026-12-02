import { markerPortrait, trapFields } from "./adventure.js";
import { loadAdventureManifest } from "./adventure-loader.js";
import { checkWandering, generateEncounter } from "./rules.js";
import { eventFields, rollDice } from "./event-data.js";
import { Session } from "./session.js?v=semantic-names";
import { SessionStorage } from "./session-storage.js?v=semantic-names";
import { bindSessionRecap } from "./recap.js?v=actor-travel";
import { MapView } from "./map-view.js?v=semantic-names";
import { bindInitiative } from "./initiative.js";
import { MarkerEditor } from "./marker-editor.js?v=semantic-names";
import { Inspector } from "./inspector.js?v=semantic-names";

const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map(element => [element.id, element])
);
const initiativePanel = bindInitiative(ui, () => !playerView && session ? session.initiative : undefined,
  healthChanged => {
    if (healthChanged) updateInspector();
    saveState(healthChanged ? "Character HP updated" : "Initiative updated");
  },
  tile => {
    const location = adventure?.tiles.get(tile ?? selectedTile);
    return session?.isExplored(location?.id) ? location : undefined;
  },
  (name, type, tile) => {
    if (playerView || !session.createCombatant({
      id: `session-${crypto.randomUUID()}`, name, type, description: "", image: null
    }, tile)) return false;
    updateInspector();
    updateMap();
    saveState("Combatant created");
    return true;
  }, id => !playerView && session?.combatActor(id));
const defaultManifest = "./adventures/lantern-keep/adventure.json";
let adventure;
let session;
let selectedMarkerId;
let selectedConnectorId;
let selectedTile;
let activeFloor;
let playerView = false;
let movingMarkerId;
let pendingLoad;
let pendingCombatStart;
const settingsKey = "torch-and-quill:settings";
const settingControls = {
  revealEgress: ui["reveal-egress"],
  goldBoxCharacterCreation: ui["gold-box-character-creation"]
};
try {
  const settings = JSON.parse(localStorage.getItem(settingsKey));
  for (const [key, control] of Object.entries(settingControls)) {
    control.checked = settings?.[key] === true;
  }
} catch {
  // Use the page defaults if settings cannot be loaded.
}
let sessionStore;
const mapView = new MapView(ui.map, {
  onSelect(id, markerId) {
    if (!ui["tile-actions"].open) actOnTile(id, markerId);
  },
  onActions: showTileActions
});

const markerEditor = new MarkerEditor(
  ui["marker-editor"], saveMarker, type => adventure.markerImages.get(type)?.image, markerEventOptions
);
const inspector = new Inspector(ui.inspector, {
  onInspect(id) {
    inspectMarker(selectedTile, id);
  },
  onSelect(id) {
    const tile = session.positionOf(id);
    if (playerView || !session.isExplored(tile)) return;
    selectFloor(adventure.tiles.get(tile).floorId);
    selectLocation(tile, id);
  },
  onSelectConnector(id) {
    if (playerView) return;
    selectedConnectorId = id || undefined;
    if (selectedConnectorId) selectedMarkerId = undefined;
    updateInspector();
  },
  onSaveConnectorTrap(details) {
    updateConnectorTrap(details, details ? "Connector trap saved" : "Connector trap removed");
  },
  onConnectorTrapState(state) {
    const trap = session.connectionTrapAt(selectedTile, selectedConnectorId);
    if (playerView || !trap || !session.setConnectionTrapState(selectedTile, selectedConnectorId, state)) return;
    updateInspector();
    saveState(`Connector trap ${state}`);
    if (state === "sprung") showEvent(trap.name, { text: trap.effect || "Resolve the effect at the table." });
  },
  onEdit() {
    const entity = session.marker(selectedMarkerId);
    if (entity && !entity.fixed) markerEditor.open(session.positionOf(entity.id), entity);
  },
  onCharacterAction(action, amount) {
    const actor = !playerView && session.actor(selectedMarkerId);
    if (!actor?.stats || !actor[action]?.(amount)) return false;
    updateInspector();
    saveState("Character stats saved");
    return true;
  },
  onNoteInput(note) {
    if (session.editNote(selectedMarkerId, note)) saveState();
  },
  onNoteBlur() {
    session?.finishEditingNote();
  }
});

let characterRoller;
ui["character-roller"].addEventListener("close", updateInspector);

async function getCharacterRoller() {
  if (characterRoller) return characterRoller;
  const { CharacterRoller } = await import("./character-roller.js?v=semantic-names");
  return characterRoller ??= new CharacterRoller(ui["character-roller"], {
    onRolls(logs, message) {
      session.logRolls(logs);
      saveState(message);
    },
    onJoin(partyId, details) {
      const party = session.actor(partyId);
      const pc = { id: `session-${crypto.randomUUID()}`, type: "pc", ...details };
      if (playerView || !party?.addMember?.(pc)) return false;
      setMoving(undefined);
      selectLocation(party.location.id, partyId);
      saveState(`${pc.name} joined ${party.record.name}`);
      return true;
    }
  });
}

async function openCharacterRoller(partyId) {
  const currentSession = session;
  const currentLoad = pendingLoad;
  try {
    const roller = await getCharacterRoller();
    if (session !== currentSession || pendingLoad !== currentLoad ||
        playerView || !settingControls.goldBoxCharacterCreation.checked) return;

    const party = session.marker(partyId);
    if (party?.type === "party" && !party.fixed && session.isExplored(session.positionOf(partyId))) {
      roller.open(party);
    }
  } catch {
    if (session === currentSession && pendingLoad === currentLoad &&
        !playerView && settingControls.goldBoxCharacterCreation.checked) {
      ui.status.textContent = "Could not load character creation. Try again or reload the page.";
    }
  }
}

function updateHistoryControls() {
  ui.undo.disabled = !session.canUndo;
  ui.redo.disabled = !session.canRedo;
}

async function saveState(message = "Saved on this device") {
  initiativePanel.update();
  const store = sessionStore;
  const saving = store.save(session.storageKey, session.serialize(), message);
  ui.status.textContent = "Saving…";
  updateHistoryControls();
  const status = await saving;
  if (store === sessionStore && !store.pending) ui.status.textContent = status;
}

function updateMap() {
  const markersByTile = new Map();
  if (!playerView) {
    for (const entity of session.markers()) {
      const location = session.positionOf(entity.id);
      if (!markersByTile.has(location)) markersByTile.set(location, []);
      markersByTile.get(location).push(entity);
    }
  }
  mapView.render({
    visibilityFor: id => session.tile(id).visibility, markersByTile, iconFor: id => session.actor(id)?.icon, selectedTile, playerView,
    revealEgress: ui["reveal-egress"].checked
  });
}

function renderEntryTrapAlert(labels = []) {
  ui["trap-entry-list"].replaceChildren(...labels.map(label => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));
  ui["trap-entry-alert"].hidden = !labels.length;
}

ui["dismiss-trap-alert"].addEventListener("click", () => {
  renderEntryTrapAlert();
  mapView.focusTile(selectedTile);
});

function showEntryTrapAlert(traps) {
  renderEntryTrapAlert(traps.map(trap => {
    const trigger = trapFields(trap).trigger || trap.description;
    return trigger ? `${trap.name} — ${trigger}` : trap.name;
  }));
}

function updateInspector() {
  const visibility = session.tile(selectedTile)?.visibility;
  const explored = visibility === "explored";
  const sighted = visibility === "sighted";
  const tile = explored || sighted ? session.tilePresentation(selectedTile) : undefined;
  const entities = session.markers();
  const visibleEntities = playerView ? [] : entities.filter(marker =>
    session.tile(session.positionOf(marker.id))?.visibility === "explored");
  const entity = visibleEntities.find(marker => marker.id === selectedMarkerId);
  const showTileMarkers = explored && !playerView;
  const exits = explored ? session.connectionsAt(tile.id) : [];
  const connectors = playerView ? [] : groupConnectors(exits);
  const connector = connectors.find(group => group.id === selectedConnectorId);
  const fog = visibility === "shadow";
  renderEntryTrapAlert();
  const commands = playerView ? [] : markerCommands(entity);
  if (["party", "pc", "npc", "monster"].includes(entity?.type)) {
    commands.unshift({ label: "Start combat with actor", run: () => startCombat(session.actor(entity.id)) });
  }
  ui["marker-commands"].replaceChildren(...commands.map(({ label, run }) => actionButton(label, run)));
  inspector.render({
    tile,
    fog,
    sighted,
    locationActions: !playerView && Boolean(tile || fog),
    connectorActions: Boolean(connector && (connector.actions.length || connector.bashOutcomes.length ||
      connector.exits.some(exit => hasLocalCrossing(tile.id, exit, session.travelersAt(tile.id).length)))),
    exits,
    connectors,
    connector,
    connectorTrap: connector ? session.connectionTrapAt(tile.id, connector.id) : undefined,
    entity,
    entities: visibleEntities,
    occupants: showTileMarkers ? entities.filter(entity =>
      entity.type !== "trap" && session.positionOf(entity.id) === tile.id
    ) : [],
    traps: showTileMarkers ? session.trapsAt(tile.id, entities) : [],
    adventureNotes: playerView ? [] : [explored ? tile : undefined, entity].filter(record => record?.gmNotes?.trim()),
    note: entity ? session.noteFor(entity.id) : "",
    characterStats: entity ? session.actor(entity.id)?.stats : undefined,
    portrait: markerPortrait(entity, adventure.markerImages)
  });
}

function updateConnectorTrap(details, message) {
  if (playerView || !selectedConnectorId || !session.setConnectionTrap(selectedTile, selectedConnectorId, details)) return false;
  updateInspector();
  saveState(message);
  return true;
}

ui["location-actions"].addEventListener("click", () => showTileActions(selectedTile));
ui["connector-actions"].addEventListener("click", () => showTileActions(selectedTile, undefined, selectedConnectorId));

function setMoving(id) {
  if (id && session.marker(id)?.fixed) return;
  movingMarkerId = id;
  ui["cancel-move"].hidden = !id;
  if (playerView) {
    ui.hint.textContent = "Select a visible location.";
  } else if (id) {
    ui.hint.textContent = `Moving ${session.marker(id).name}. Choose an explored destination.`;
  } else {
    ui.hint.textContent = "Tap to reveal or inspect. Right-click or hold for actions.";
  }
}

function selectLocation(id, entityId) {
  selectedTile = id;
  selectedMarkerId = entityId;
  selectedConnectorId = undefined;
  updateInspector();
  updateMap();
  initiativePanel.update();
}

function inspectMarker(tile, id) {
  selectLocation(tile, id);
  inspector.focus();
}

function selectFloor(id) {
  activeFloor = id;
  ui.floor.value = id;
  mapView.setFloor(adventure.floors.get(id));
  updateMap();
}

function changeExploration(id, reveal) {
  const tile = session.tile(id);
  if (reveal ? tile.reveal() : tile.conceal()) saveState();
  selectLocation(id, undefined);
}

function actOnTile(id, clickedMarkerId) {
  const visibility = session.tile(id).visibility;
  if (visibility === "hidden") return;
  const explored = visibility === "explored";
  const sighted = visibility === "sighted";
  if (playerView) {
    if (explored || sighted) selectLocation(id, undefined);
    return;
  }
  if (movingMarkerId && explored) {
    const markerToMoveId = movingMarkerId;
    setMoving(undefined);
    const travel = session.actor(markerToMoveId)?.moveTo(session.tile(id));
    selectLocation(id, markerToMoveId);
    if (travel?.ok) {
      showEntryTrapAlert(travel.events.at(-1).traps);
      saveState();
    } else if (travel?.reason) ui.status.textContent = travel.reason;
  } else if (explored) {
    if (clickedMarkerId) inspectMarker(id, clickedMarkerId);
    else selectLocation(id, undefined);
  } else if (sighted) {
    selectLocation(id, undefined);
  } else {
    changeExploration(id, true);
  }
}

function destinationOptions(source, visibleOnly = false) {
  return [...adventure.tiles.values()].filter(tile => tile.id !== source &&
    (visibleOnly ? session.canTeleportTo(tile.id) : true))
    .map(tile => new Option(`${adventure.floors.get(tile.floorId).name} · ${tile.name}`, tile.id));
}

function markerEventOptions(tile, markerId) {
  return {
    destinations: destinationOptions(tile),
    events: session.markers().filter(entity => entity.id !== markerId && !entity.fixed &&
      ["monster", "cutscene"].includes(entity.type)).map(entity => new Option(entity.name, entity.id))
  };
}

function moveHere(id, tile) {
  const travel = session.actor(id)?.moveTo(session.tile(tile));
  if (!travel?.ok) {
    if (travel?.reason) ui.status.textContent = travel.reason;
    return;
  }
  setMoving(undefined);
  selectLocation(tile, id);
  showEntryTrapAlert(travel.events.at(-1).traps);
  saveState("Marker moved");
}

function actionButton(label, run) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", run);
  return button;
}

function showEvent(title, { text = "", image, alt, dice, actions = [], destination } = {}) {
  const dialog = ui["event-dialog"];
  ui["event-title"].textContent = title;
  ui["event-text"].textContent = text;
  ui["event-roll"].textContent = "";
  const img = ui["event-image"];
  img.hidden = !image;
  if (image) img.src = image;
  else img.removeAttribute("src");
  img.alt = alt ?? "";
  ui["event-destination-fields"].hidden = !destination;
  if (destination) {
    ui["event-destination"].replaceChildren(...destinationOptions(destination.source, true));
    if (destination.tile) ui["event-destination"].value = destination.tile;
  }
  const buttons = actions.map(({ label, run }) => actionButton(label, run));
  if (dice) buttons.push(actionButton(`Roll ${dice}`, () => {
    ui["event-roll"].textContent = performDiceRoll(dice, title);
  }));
  buttons.push(actionButton("Close", () => dialog.close()));
  ui["event-actions"].replaceChildren(...buttons);
  if (!dialog.open) dialog.showModal();
}

function bashDoor(source, connector, label) {
  showEvent(`Bash ${label}`, {
    text: "Choose the result of the attempt.",
    actions: connector.bashOutcomes.map(({ next, label: result }) => ({
      label: result[0].toUpperCase() + result.slice(1),
      run() {
        if (!session.bashConnection(source, connector.id, next)) {
          ui["event-roll"].textContent = "The door can no longer be bashed.";
          return;
        }
        ui["event-dialog"].close();
        refreshConnection(source, connector.id);
        saveState("Door bashed");
      }
    }))
  });
}

function performDiceRoll(code, label = "GM roll") {
  const result = rollDice(code);
  if (!result) return "Use dice notation such as 2d6+3.";
  const modifier = result.modifier ? ` ${result.modifier > 0 ? "+" : "−"} ${Math.abs(result.modifier)}` : "";
  const text = `${code.trim()}: [${result.rolls.join(", ")}]${modifier} = ${result.total}`;
  session.logRoll(label, text);
  saveState("Dice roll recorded");
  return text;
}

function updateRollLog() {
  const item = text => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  };
  ui["dice-log"].replaceChildren(...session.rolls.reverse().map(roll => item(`${roll.label}: ${roll.result}`)));
  ui["award-log"].replaceChildren(...session.awards.reverse().map(award => item(`${award.name}: ${rewardText(award)}`)));
}

function rewardText(entity) {
  return [entity.loot ? `Loot: ${entity.loot}` : "",
    entity.xp === undefined ? "" : `XP: ${entity.xp}`].filter(Boolean).join("\n");
}

function showArrival(events) {
  const arrival = events.find(event => event.type === "arrive");
  if (!arrival) return false;
  const { locationId, travelers, traps } = arrival;
  setMoving(undefined);
  selectFloor(adventure.tiles.get(locationId).floorId);
  selectLocation(locationId, travelers[0]);
  showEntryTrapAlert(traps);
  return true;
}

function openTeleport(source, marker) {
  showEvent(marker?.name ?? "Teleport party and PCs", {
    text: marker?.description || "Move every Party and PC marker on this tile directly to the destination.",
    dice: marker?.dice,
    destination: { source, tile: marker?.destination },
    actions: [{ label: "Teleport", run() {
      const tile = ui["event-destination"].value;
      const travel = marker
        ? session.actor(marker.id)?.activate?.(tile)
        : session.tile(tile)?.teleport(session.travelActorsAt(source));
      if (!travel?.ok) {
        ui["event-roll"].textContent = travel?.reason ?? "Choose a destination.";
        return;
      }
      ui["event-dialog"].close();
      showArrival(travel.events);
      saveState("Party and PCs teleported");
    } }]
  });
}

function openTrap(entity, disarm) {
  const trigger = () => openTrap(entity, false);
  const tile = session.positionOf(entity.id);
  if (disarm) {
    showEvent(`Disarm ${entity.name}`, {
      text: `Disarm difficulty: ${entity.disarmDC ?? "GM decides"}`,
      dice: entity.dice,
      actions: [
        { label: "Mark disarmed", run() {
          if (!session.actor(entity.id)?.disarm?.().ok) return;
          ui["event-dialog"].close();
          inspectMarker(tile, entity.id);
          saveState("Trap disarmed");
        } },
        { label: "Trigger Trap", run: trigger }
      ]
    });
    return;
  }

  showEvent(`Trigger ${entity.name}`, {
    text: [entity.trigger, `Resolution difficulty: ${entity.resolutionDC ?? "GM decides"}`].filter(Boolean).join("\n\n"),
    dice: entity.dice,
    actions: [{ label: "Show Effect", run() {
      const resolution = session.actor(entity.id)?.trigger?.();
      if (!resolution?.ok) {
        ui["event-roll"].textContent = resolution?.reason ?? "The trap is no longer available.";
        return;
      }
      if (!showArrival(resolution.events)) inspectMarker(tile, entity.id);
      saveState("Trap triggered");
      showEvent(entity.name, {
        text: entity.effect || entity.description || "Resolve the effect at the table.",
        ...(entity.destination ? { actions: [] } : {
          actions: [{ label: "Teleport party and PCs", run: () => openTeleport(tile) }]
        })
      });
    } }]
  });
}

function openRewardEvent(entity) {
  if (entity.type === "monster") {
    showEvent(`Defeat ${entity.name}`, {
      text: rewardText(entity) || "No loot or XP is listed.",
      dice: entity.dice,
      actions: [{ label: "Confirm defeat", run: () => completeRewardEvent(entity) }]
    });
    return;
  }
  const slides = entity.slides?.length ? entity.slides : [{ text: entity.description, image: entity.image }];
  showSlides(entity.name, slides, {
    dice: entity.dice, finishLabel: "Finish cutscene", finish: () => completeRewardEvent(entity)
  });
}

function showSlides(title, slides, { dice, finishLabel, finish }) {
  function showSlide(index) {
    const slide = slides[index];
    const actions = [];
    if (index > 0) actions.push({ label: "Previous", run: () => showSlide(index - 1) });
    if (index + 1 < slides.length) actions.push({ label: "Next", run: () => showSlide(index + 1) });
    else actions.push({ label: finishLabel, run: finish });
    showEvent(slides.length > 1 ? `${title} · ${index + 1}/${slides.length}` : title, {
      text: slide.text, image: slide.image, alt: slide.imageAlt, dice, actions
    });
  }
  showSlide(0);
}

function showAdventureSequence(sequence, finishLabel) {
  showSlides(sequence.title, sequence.slides, { finishLabel, finish: () => ui["event-dialog"].close() });
}

function useStairs(source, destination, connector) {
  const travel = session.tile(destination)?.takeStairs(session.travelActorsAt(source), connector);
  if (!travel?.ok) {
    if (travel?.reason) ui.status.textContent = travel.reason;
    return;
  }
  showArrival(travel.events);
  saveState("Party took the stairs");
}

function exitDungeon(tile) {
  const location = session.tile(tile);
  const closing = location.exitMarker()?.closing ?? adventure.closing;
  if (!location.exit()) return;
  setMoving(undefined);
  selectLocation(tile, undefined);
  saveState("Party exited the dungeon");
  if (closing) showAdventureSequence(closing, "Finish");
}

function completeRewardEvent(entity) {
  const tile = session.positionOf(entity.id);
  const actor = session.actor(entity.id);
  const completed = entity.type === "monster" ? actor?.defeat?.() : actor?.finish?.();
  if (!completed) return;
  if (movingMarkerId === entity.id) setMoving(undefined);
  selectLocation(tile, undefined);
  saveState(entity.type === "monster" ? "Monster defeated" : "Cutscene completed");
  const followUpMarker = session.marker(entity.next);
  const canContinueToMarker = followUpMarker && ["monster", "cutscene"].includes(followUpMarker.type) && !followUpMarker.fixed;
  if (canContinueToMarker) {
    showEvent(entity.name, {
      text: rewardText(entity),
      actions: [{ label: `Continue to ${followUpMarker.name}`, run: () => {
        const destination = session.positionOf(followUpMarker.id);
        selectFloor(adventure.tiles.get(destination).floorId);
        selectLocation(destination, followUpMarker.id);
        if (followUpMarker.type === "cutscene") openRewardEvent(followUpMarker);
        else {
          const portrait = markerPortrait(followUpMarker, adventure.markerImages);
          showEvent(followUpMarker.name, {
            text: followUpMarker.description, image: portrait.image, alt: portrait.imageAlt, dice: followUpMarker.dice,
            actions: [{ label: "Defeat Monster", run: () => openRewardEvent(followUpMarker) }]
          });
        }
      } }]
    });
  } else {
    showEvent(entity.name, { text: rewardText(entity) || "No loot or XP awarded." });
  }
}

function markerCommands(entity) {
  if (!entity) return [];
  if (entity.type === "pc") {
    const parties = session.partiesToRejoin(entity.id);
    return parties.map(party => ({
      label: parties.length === 1 ? "Rejoin Party" : `Rejoin ${party.name}`,
      run: () => {
        if (!session.actor(party.id)?.rejoinMember?.(session.actor(entity.id))) return;
        if (movingMarkerId === entity.id) setMoving(undefined);
        selectLocation(session.positionOf(party.id), party.id);
        saveState(`${entity.name} rejoined ${party.name}`);
      }
    }));
  }
  if (entity.type === "party" && !entity.fixed) {
    const party = session.actor(entity.id);
    const detach = party.members.map(pc => ({
      label: `Detach ${pc.name}`,
      run: () => {
        if (!party.detachMember(pc.id)) return;
        setMoving(undefined);
        selectLocation(session.positionOf(pc.id), pc.id);
        saveState(`${pc.name} detached from ${entity.name}`);
      }
    }));
    if (settingControls.goldBoxCharacterCreation.checked) {
      const label = characterRoller?.hasDraft(entity.id) ? "Resume character" : "Roll a character";
      detach.push({ label, run: () => openCharacterRoller(entity.id) });
    }
    return detach;
  }
  if (entity.type === "monster" && !entity.fixed) {
    return [{ label: "Defeat Monster", run: () => openRewardEvent(entity) }];
  }
  if (entity.type === "cutscene" && !entity.fixed) {
    return [{ label: "Play cutscene", run: () => openRewardEvent(entity) }];
  }
  if (entity.type === "teleport") {
    return [{ label: "Activate teleport", run: () => openTeleport(session.positionOf(entity.id), entity) }];
  }
  if (entity.type === "trap") {
    const state = trapFields(entity).trapState;
    if (state === "armed") {
      return [
        { label: "Disarm", run: () => openTrap(entity, true) },
        { label: "Trigger Trap", run: () => openTrap(entity, false) }
      ];
    }
    if (state === "sprung" && entity.effect) {
      return [{ label: "Show Effect", run: () => showEvent(entity.name, { text: entity.effect }) }];
    }
  }
  return [];
}

function refreshConnection(source, id) {
  if (selectedTile === source && selectedConnectorId === id) {
    updateInspector();
    updateMap();
  } else {
    selectLocation(source, selectedMarkerId);
  }
}

function hasLocalCrossing(source, exit, travelerCount) {
  return travelerCount > 0 && adventure.tiles.get(exit.destination).floorId === adventure.tiles.get(source).floorId;
}

function groupConnectors(exits) {
  const groups = new Map();
  for (const exit of exits) {
    if (!groups.has(exit.id)) groups.set(exit.id, { ...exit, exits: [] });
    groups.get(exit.id).exits.push(exit);
  }
  return [...groups.values()];
}

function connectorCommands(source, connector, travelerCount) {
  const commands = [];
  const label = `${connector.name} · ${connector.id}`;
  for (const exit of connector.exits) {
    if (!hasLocalCrossing(source, exit, travelerCount)) continue;
    commands.push({ label: `Travel through ${label} to ${exit.destinationName}`, run() {
      const travel = session.tile(exit.destination).travelThrough(session.travelActorsAt(source), connector.id);
      if (!travel.ok) {
        ui.status.textContent = travel.reason;
        return;
      }
      showArrival(travel.events);
      saveState("Party and PCs traveled");
    } });
  }
  if (connector.bashOutcomes.length) {
    commands.push({ label: `Bash ${label}`, run: () => bashDoor(source, connector, label) });
  }
  for (const { next, label: action } of connector.actions) {
    commands.push({ label: `${action} ${label}`, run() {
      if (!session.changeConnection(source, connector.id, next)) return;
      refreshConnection(source, connector.id);
      saveState("Connection updated");
    } });
  }
  return commands;
}

function startCombat(subject) {
  if (playerView || !subject) return;
  const currentSession = session;
  const begin = () => {
    if (playerView || session !== currentSession || !subject.startCombat()) return;
    initiativePanel.open(true);
    saveState("Combat started");
    if (session.initiative.view.method === "manual") initiativePanel.openPicker();
  };
  const { rows, battlefield, tile } = session.initiative.view;
  if (!rows.length && (!battlefield.length || tile === null)) {
    begin();
    return;
  }
  const dialog = ui["confirm-combat"];
  if (dialog.open) return;
  pendingCombatStart = begin;
  dialog.returnValue = "";
  dialog.showModal();
}

ui["confirm-combat"].addEventListener("close", event => {
  const begin = pendingCombatStart;
  pendingCombatStart = undefined;
  if (event.currentTarget.returnValue === "replace") begin?.();
});

function showTileActions(id, clickedMarkerId, connectorId) {
  const dialog = ui["tile-actions"];
  if (playerView || dialog.open || !adventure?.tiles.has(id)) return;
  const visibility = session.tile(id).visibility;
  if (visibility === "hidden") return;
  const explored = visibility === "explored";
  ui["action-title"].textContent = visibility === "shadow" ? "Fog" : adventure.tiles.get(id).name;
  const buttons = ui["action-buttons"];
  buttons.replaceChildren();

  function addAction(label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      dialog.close();
      action();
    });
    buttons.append(button);
  }

  if (connectorId) {
    const connector = groupConnectors(session.tile(id).connections()).find(group => group.id === connectorId);
    if (!connector) return;
    const commands = connectorCommands(id, connector, session.travelersAt(id).length);
    if (!commands.length) return;
    ui["action-title"].textContent = `${connector.name} · ${connector.id}`;
    for (const { label, run } of commands) addAction(label, run);
    dialog.showModal();
    return;
  }

  addAction("Add marker", () => markerEditor.open(id));
  addAction(explored ? "Conceal tile" : "Reveal tile", () => changeExploration(id, !explored));
  if (explored) {
    addAction("Start combat here", () => startCombat(session.tile(id)));
    if (session.canExit(id)) addAction("Exit", () => exitDungeon(id));
    const stairs = session.stairDestinations(id);
    for (const route of stairs) {
      const direction = route.direction === "up" ? "Up" : "Down";
      const suffix = stairs.length > 1 ? ` · ${route.floor} · ${adventure.tiles.get(route.tile).name}` : "";
      const via = route.connector ? ` · ${route.connector}` : "";
      addAction(`Go ${direction} Stairs${suffix}${via}`, () => useStairs(id, route.tile, route.connector));
    }
    const travelerCount = session.travelersAt(id).length;
    for (const connector of groupConnectors(session.tile(id).connections())) {
      for (const { label, run } of connectorCommands(id, connector, travelerCount)) addAction(label, run);
    }
    addAction("Check for wandering monsters", () => openWanderingCheck(id));
    const markers = session.markers();
    for (const entity of markers.filter(entity => !entity.fixed && session.positionOf(entity.id) !== id)) {
      addAction(`Move ${entity.name} here`, () => moveHere(entity.id, id));
    }
    if (travelerCount) addAction("Teleport party and PCs", () => openTeleport(id));
    const location = session.tile(id);
    for (const { flag, label } of location.featureActions()) {
      addAction(label, () => {
        if (location.activateFeature(flag)) saveState(`${label} · Saved on this device`);
        selectLocation(id, undefined);
      });
    }
    for (const connector of session.discoverableConnectionsAt(id)) {
      const { secret } = connector;
      const kind = secret.path.length === 2 ? connector.kind : "passage";
      addAction(`Reveal secret ${kind} · ${secret.name}`, () => {
        if (session.discoverConnection(id, connector.id)) saveState(`Secret ${kind} revealed`);
        selectLocation(id, undefined);
      });
    }
    for (const entity of session.markers()) {
      if (session.positionOf(entity.id) !== id || (clickedMarkerId && clickedMarkerId !== entity.id)) continue;
      addAction(`Inspect ${entity.name}`, () => inspectMarker(id, entity.id));
      for (const { label, run } of markerCommands(entity)) addAction(`${label} · ${entity.name}`, run);
      if (entity.fixed) continue;
      addAction(`Move ${entity.name}`, () => {
        selectLocation(id, entity.id);
        setMoving(entity.id);
      });
      addAction(`Remove ${entity.name}`, () => removeMarker(entity.id, id));
    }
  }
  dialog.showModal();
}

let wanderingTile;
let wanderingEncounter;

function openWanderingCheck(id) {
  wanderingTile = id;
  wanderingEncounter = undefined;
  const floor = adventure.floors.get(adventure.tiles.get(id).floorId);
  ui["wandering-chance"].value = floor.wanderingMonsters?.chance ?? "";
  ui["wandering-result"].hidden = true;
  ui["place-wandering"].hidden = true;
  ui["wandering-dialog"].showModal();
}

function showWandering(chance) {
  const floor = adventure.floors.get(adventure.tiles.get(wanderingTile).floorId);
  const { roll, hit, result, tableRoll, suggestionRoll, suggestion } = chance === undefined
    ? generateEncounter(floor.wanderingMonsters) : checkWandering(floor.wanderingMonsters, chance);
  const rolls = [];
  if (roll !== undefined) rolls.push({ label: "Wandering check",
    result: `d100 = ${roll} against ${chance}% · ${hit ? "hit" : "miss"}` });
  if (tableRoll !== undefined) rolls.push({ label: "Encounter table",
    result: `d${floor.wanderingMonsters.totalWeight} = ${tableRoll} · ${result.name}` });
  if (suggestionRoll !== undefined) rolls.push({ label: "Encounter suggestion",
    result: `d10 = ${suggestionRoll} · ${suggestion.name}` });
  session.logRolls(rolls);
  saveState("Encounter roll recorded");
  wanderingEncounter = result && !result.noEncounter ? result : undefined;
  ui["wandering-outcome"].textContent = wanderingEncounter?.name ?? suggestion?.name ?? "No encounter";
  let rollText = "";
  if (!hit) rollText = `Rolled ${roll} against ${chance}%.`;
  else if (suggestionRoll !== undefined) rollText = `The suggestion d10 rolled ${suggestionRoll}.`;
  ui["wandering-roll"].textContent = rollText;
  ui["wandering-roll"].hidden = !rollText;
  const description = result?.description ?? "";
  ui["wandering-description"].textContent = description;
  ui["wandering-description"].hidden = !description;
  ui["wandering-result"].hidden = false;
  ui["place-wandering"].hidden = !wanderingEncounter;
}
ui["wandering-form"].addEventListener("submit", event => {
  event.preventDefault();
  if (ui["wandering-form"].reportValidity()) showWandering(ui["wandering-chance"].valueAsNumber);
});
ui["generate-encounter"].addEventListener("click", () => showWandering());
ui["close-wandering"].addEventListener("click", () => ui["wandering-dialog"].close());
ui["place-wandering"].addEventListener("click", () => {
  if (!wanderingEncounter) return;
  ui["wandering-dialog"].close();
  markerEditor.open(wanderingTile, {
    type: "monster",
    name: wanderingEncounter.name,
    description: wanderingEncounter.description,
    image: wanderingEncounter.image,
    ...eventFields({ ...wanderingEncounter, type: "monster" })
  });
});

function removeMarker(id, tile) {
  if (!session.removeMarker(id)) return;
  if (movingMarkerId === id) setMoving(undefined);
  saveState("Marker removed");
  selectLocation(tile, undefined);
}

function saveMarker(tile, markerId, details) {
  if (markerId) {
    if (session.editMarker(markerId, details)) saveState("Marker updated");
    selectLocation(tile, markerId);
    return;
  }
  const id = `session-${crypto.randomUUID()}`;
  if (session.addMarker({ id, ...details }, tile)) saveState("Marker added");
  selectLocation(tile, id);
}

function closeAdventureDialogs() {
  initiativePanel.close();
  initiativePanel.clearAnnouncements();
  pendingCombatStart = undefined;
  for (const id of ["session-recap", "tile-actions", "wandering-dialog", "marker-editor", "character-roller", "settings", "roll-dialog", "event-dialog", "confirm-combat"]) {
    if (ui[id].open) ui[id].close();
  }
  wanderingTile = undefined;
  wanderingEncounter = undefined;
}

async function loadAdventure(input, remember = false) {
  pendingLoad?.abort();
  const loadController = new AbortController();
  pendingLoad = loadController;
  ui.status.textContent = "Loading adventure…";
  try {
    const { adventure: loadedAdventure, manifestURL } = await loadAdventureManifest(input, document.baseURI, loadController.signal);
    while (sessionStore?.pending && !loadController.signal.aborted) await sessionStore.pending;
    if (loadController.signal.aborted) return;

    const loadedSessionStore = new SessionStorage();
    const loadedSession = new Session(loadedAdventure, manifestURL.href, key => loadedSessionStore.read(key));
    closeAdventureDialogs();
    characterRoller?.clearDrafts();
    adventure = loadedAdventure;
    session = loadedSession;
    sessionStore = loadedSessionStore;
    loadedSession.events.addEventListener("combatBegin", () => initiativePanel.clearAnnouncements());
    loadedSession.events.addEventListener("combatEnd", () => initiativePanel.clearAnnouncements());
    loadedSession.events.addEventListener("turnBegin", () => initiativePanel.showRoundReminders([]));
    for (const type of ["turnEnd", "turnSuspended"]) {
      loadedSession.events.addEventListener(type, () => initiativePanel.showTurnSummary([]));
    }
    loadedSession.events.addEventListener("conditionRoundBegin", ({ detail }) =>
      initiativePanel.showRoundReminders(detail.groups));
    loadedSession.events.addEventListener("conditionTurnEnd", ({ detail }) =>
      initiativePanel.showTurnSummary(detail.groups));
    loadedSession.events.addEventListener("battlefieldConditionDue", ({ detail: { condition } }) =>
      initiativePanel.announce(condition.due || `${condition.name} countdown finished.`));
    for (const type of ["conditionWarning", "conditionExpired"]) {
      loadedSession.events.addEventListener(type, ({ detail: { condition } }) => {
        const actor = loadedSession.combatActor(condition.actorId);
        if (!actor) return;
        const message = type === "conditionExpired" ? "expired" : condition.timing === "round" ? "has one round left" : "has one turn left";
        initiativePanel.announce(`${actor.record.name} · ${condition.name} ${message}.${condition.note ? ` ${condition.note}` : ""}`);
      });
    }
    const entryFloor = adventure.floors.values().next().value;
    selectedMarkerId = undefined;
    selectedConnectorId = undefined;
    selectedTile = entryFloor.ingress;
    ui.title.textContent = adventure.title;
    ui.floor.replaceChildren(...Array.from(adventure.floors.values(), floor => new Option(floor.name, floor.id)));
    selectFloor(entryFloor.id);
    setMoving(undefined);
    updateInspector();
    ui.workspace.hidden = false;
    ui.view.hidden = false;
    updateHistoryControls();
    if (remember) {
      const pageURL = new URL(location.href);
      pageURL.searchParams.set("adventure", manifestURL.href);
      history.replaceState(history.state, "", pageURL);
    }
    ui.status.textContent = "Adventure ready";
    if (session.beginOpening()) {
      showAdventureSequence(adventure.opening, "Begin adventure");
      saveState("Adventure ready");
    } else if (loadedSessionStore.recovered) saveState();
  } catch (error) {
    if (loadController.signal.aborted) return;
    if (!adventure) ui.title.textContent = "Open an adventure";
    ui.status.textContent = error instanceof TypeError
      ? "Could not fetch the manifest. Check the URL and cross-origin access."
      : error.message;
  }
}

ui["open-settings"].addEventListener("click", () => ui.settings.showModal());
function saveSettings() {
  try {
    const settings = Object.fromEntries(Object.entries(settingControls).map(([key, control]) => [key, control.checked]));
    localStorage.setItem(settingsKey, JSON.stringify(settings));
  } catch {
    ui.status.textContent = "The setting could not be saved on this device.";
  }
}

settingControls.revealEgress.addEventListener("change", () => {
  saveSettings();
  if (session) updateMap();
});
settingControls.goldBoxCharacterCreation.addEventListener("change", () => {
  saveSettings();
  if (session) updateInspector();
});
ui["open-rolls"].addEventListener("click", () => {
  updateRollLog();
  ui["dice-result"].textContent = "";
  ui["roll-dialog"].showModal();
});
ui["close-rolls"].addEventListener("click", () => ui["roll-dialog"].close());
ui["roll-form"].addEventListener("submit", event => {
  event.preventDefault();
  ui["dice-result"].textContent = performDiceRoll(ui["dice-code"].value);
  updateRollLog();
});

ui.loader.addEventListener("submit", event => {
  event.preventDefault();
  loadAdventure(ui.source.value.trim(), true);
});
ui["cancel-move"].addEventListener("click", () => setMoving(undefined));
ui.floor.addEventListener("change", () => {
  selectFloor(ui.floor.value);
  selectLocation(adventure.floors.get(activeFloor).ingress, undefined);
});
ui.view.addEventListener("click", () => {
  playerView = !playerView;
  document.body.classList.toggle("player-view", playerView);
  ui.view.textContent = playerView ? "Back to GM view" : "Show players";
  if (playerView) {
    initiativePanel.close();
    selectLocation(adventure.tiles.get(selectedTile)?.floorId === activeFloor ? selectedTile : undefined, undefined);
  } else {
    updateInspector();
    updateMap();
  }
  setMoving(undefined);
});
function refreshSelection() {
  if (selectedMarkerId && !session.marker(selectedMarkerId)) selectedMarkerId = undefined;
  if (selectedMarkerId) {
    selectedTile = session.positionOf(selectedMarkerId);
    selectFloor(adventure.tiles.get(selectedTile).floorId);
  }
  setMoving(undefined);
  updateInspector();
  updateMap();
}

function stepHistory(action, success) {
  if (!session[action]()) return;
  initiativePanel.clearAnnouncements();
  const { applied, skipped } = session.lastHistoryStep;
  const messages = [];
  if (applied) messages.push(success);
  if (skipped) messages.push(`Skipped ${skipped} incompatible history ${skipped === 1 ? "entry" : "entries"}`);
  refreshSelection();
  saveState(messages.join(" · "));
}

ui.undo.addEventListener("click", () => stepHistory("undo", "Change undone"));
ui.redo.addEventListener("click", () => stepHistory("redo", "Change redone"));

ui["restart-adventure"].addEventListener("click", () => {
  const changed = session.restartAdventure();
  const firstFloor = adventure.floors.values().next().value;
  setMoving(undefined);
  selectFloor(firstFloor.id);
  selectLocation(firstFloor.ingress, undefined);
  if (changed) saveState("Adventure restarted");
  else ui.status.textContent = "Adventure restarted";
  if (adventure.opening) showAdventureSequence(adventure.opening, "Begin adventure");
});

ui["restore-fog"].addEventListener("click", () => {
  if (!session.restoreFog()) return;
  saveState("Fog restored");
  refreshSelection();
});

ui["clear-markers"].addEventListener("click", () => {
  if (!session.markers().some(entity => !entity.fixed) ||
      !confirm("Clear all movable tokens, flags, pins, and stickers?") || !session.clearMarkers()) return;
  saveState("Tokens and flags cleared");
  refreshSelection();
});

ui["reset-notes"].addEventListener("click", () => {
  if (!session.hasNotes ||
      !confirm("Erase all GM notes for this adventure?") || !session.resetNotes()) return;
  saveState("GM notes reset");
  refreshSelection();
});

bindSessionRecap(ui, () => !playerView && session ? { adventure, actions: session.explorationActions() } : undefined);

const requestedManifest = new URLSearchParams(location.search).get("adventure")?.trim();
ui.source.value = requestedManifest || defaultManifest;
loadAdventure(ui.source.value);
