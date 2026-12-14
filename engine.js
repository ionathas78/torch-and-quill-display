import { markerPortrait, trapFields } from "./adventure.js";
import { loadAdventureManifest } from "./adventure-loader.js";
import { checkWandering, generateEncounter } from "./rules.js";
import { allowsEventTarget, eventFields, rollDice } from "./event-data.js";
import { Session } from "./session.js?v=clear-party-roster";
import { SessionStorage } from "./session-storage.js?v=semantic-names";
import { bindSessionRecap } from "./recap.js?v=session-tabs";
import { GmKeyView } from "./gm-key-view.js?v=gm-key-review";
import { MapView } from "./map-view.js?v=tile-content-fit";
import { bindInitiative } from "./initiative-view.js?v=combat-outcomes";
import { MarkerEditor } from "./marker-editor.js?v=investigation";
import { bindEventDialog } from "./event-dialog.js?v=command-flow";
import { createGmCommands, groupConnectors } from "./gm-commands.js?v=gm-map-preview";
import { bindWorkspaceSettings, bindWorkspaceTabs } from "./workspace-tabs.js?v=dice-checks";
import { bindDiceAwards } from "./dice-view.js?v=gm-ruling-note";
import { diceResultText } from "./dice-checks.js?v=dice-checks";
import { Inspector, isLocationMarker } from "./inspector.js?v=entity-buttons";

// Connect the page controls and feature views to the active session.
const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map(element => [element.id, element])
);
const eventDialog = bindEventDialog(ui, {
  actionButton,
  getDestinations: source => destinationOptions(source, true),
  onRoll: performDiceRoll
});
const initiativePanel = bindInitiative(ui, () => !isPlayerView() && session?.tabs().get("initiative").data,
  healthChanged => {
    if (healthChanged) updateInspector();
    finishSessionCommand(healthChanged ? "Character HP updated" : "Initiative updated");
  },
  tile => {
    const location = adventure?.tiles.get(tile ?? mapState().selectedTile);
    return session?.isExplored(location?.id) ? location : undefined;
  },
  (name, type, tile) => {
    if (isPlayerView() || !session.createCombatant({
      id: `session-${crypto.randomUUID()}`, name, type, description: "", image: null
    }, tile)) return false;
    updateInspector();
    updateMap();
    finishSessionCommand("Combatant created");
    return true;
  }, id => !isPlayerView() && session?.combatActor(id), {
    onDefeatMonster(id) {
      const monster = !isPlayerView() && session?.combatActor(id)?.record;
      if (monster?.type === "monster" && !monster.fixed) openRewardEvent(monster);
    },
    onEndCombat() {
      session.tabs().activate("map", { focus: true });
      finishSessionCommand("Combat ended");
    }
  });

const defaultManifest = "./adventures/lantern-keep/adventure.json";
let adventure;
let session;
let pendingLoad;
let pendingCombatStart;
let pendingExploration;
const mapState = () => session.tabs().get("map").state;
const isPlayerView = () => session?.tabs().playerView ?? false;
const isShowingWholeMap = () => Boolean(session) && !isPlayerView() && mapState().showWholeMap === true;
const settings = () => session.tabs().get("settings").state;
let sessionStore;
const mapView = new MapView(ui.map, {
  viewport: ui["map-viewport"],
  fitButton: ui["fit-map"],
  zoomOut: ui["map-zoom-out"],
  zoomIn: ui["map-zoom-in"],
  onSelect(id, markerId) {
    if (!ui["tile-actions"].open) actOnTile(id, markerId);
  },
  onActions: showTileActions
});

const markerEditor = new MarkerEditor(
  ui["marker-editor"], saveMarker, type => adventure.markerImages.get(type)?.image, markerEventOptions
);
const gmCommands = createGmCommands(() => ({ session, adventure, playerView: isPlayerView(), showWholeMap: isShowingWholeMap() }), {
  bashDoor, changeExploration, exitDungeon, finishSessionCommand, inspectMarker, inspectConnector, moveHere, openCharacterRoller,
  interactWithMarker, openRewardEvent, openTeleport, openTrap, openInvestigation, linkedCutscene, playLinkedCutscene, openWanderingCheck, refreshConnection, removeMarker, selectLocation,
  setMoving, showArrival, startCombat, startCombatWith, useStairs,
  cancelMoveFor(id) {
    if (mapState().movingMarkerId === id) setMoving(undefined);
  },
  characterRollerLabel(id) {
    if (!settings().goldBoxCharacterCreation) return undefined;
    return characterRoller?.hasDraft(id) ? "Resume character" : "Roll a character";
  },
  openMarkerEditor: tileId => markerEditor.open(tileId),
  showStatus: message => { ui.status.textContent = message; },
  showTrapEffect: entity => eventDialog.showEvent(entity.name, { text: entity.effect })
});
const inspector = new Inspector(ui.inspector, {
  onInspect(id) {
    inspectMarker(mapState().selectedTile, id);
  },
  onSelect(id) {
    const tile = session.positionOf(id);
    if (isPlayerView() || !session.isExplored(tile)) return;
    selectFloor(adventure.tiles.get(tile).floorId);
    selectLocation(tile, id);
  },
  onSelectConnector(id) {
    if (isPlayerView()) return;
    mapState().selectedConnectorId = id || undefined;
    if (mapState().selectedConnectorId) mapState().selectedMarkerId = undefined;
    updateInspector();
  },
  onSaveConnectorTrap(details) {
    updateConnectorTrap(details, details ? "Connector trap saved" : "Connector trap removed");
  },
  onConnectorTrapState(state) {
    const trap = session.connectionTrapAt(mapState().selectedTile, mapState().selectedConnectorId);
    if (isPlayerView() || !trap || !session.setConnectionTrapState(mapState().selectedTile, mapState().selectedConnectorId, state)) return;
    updateInspector();
    finishSessionCommand(`Connector trap ${state}`);
    if (state === "sprung") eventDialog.showEvent(trap.name, { text: trap.effect || "Resolve the effect at the table." });
  },
  onEdit() {
    const entity = session.marker(mapState().selectedMarkerId);
    if (entity && !entity.fixed) markerEditor.open(session.positionOf(entity.id), entity);
  },
  onCharacterAction(action, amount) {
    const actor = !isPlayerView() && session.actor(mapState().selectedMarkerId);
    if (!actor?.stats || !actor[action]?.(amount)) return false;
    if (action === "setExperienceAward") {
      finishSessionCommand("XP award saved");
    } else {
      inspector.refreshCharacterStats(actor.record, actor.stats);
      finishSessionCommand("Character stats saved");
    }
    return true;
  },
  onNoteInput(note) {
    if (session.editNote(mapState().selectedMarkerId, note)) finishSessionCommand();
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
      finishSessionCommand(message);
    },
    onJoin(partyId, details) {
      const party = session.actor(partyId);
      const pc = { id: `session-${crypto.randomUUID()}`, type: "pc", ...details };
      if (isPlayerView() || !party?.addMember?.(pc)) return false;
      setMoving(undefined);
      selectLocation(party.location.id, partyId);
      finishSessionCommand(`${pc.name} joined ${party.record.name}`);
      return true;
    }
  });
}

async function openCharacterRoller(partyId) {
  const currentSession = session;
  const currentLoad = pendingLoad;
  try {
    const roller = await getCharacterRoller();
    // The selected adventure or view may have changed while the module was loading.
    if (session !== currentSession || pendingLoad !== currentLoad ||
        isPlayerView() || !settings().goldBoxCharacterCreation) return;

    const party = session.marker(partyId);
    if (party?.type === "party" && !party.fixed && session.isExplored(session.positionOf(partyId))) {
      roller.open(party);
    }
  } catch {
    if (session === currentSession && pendingLoad === currentLoad &&
        !isPlayerView() && settings().goldBoxCharacterCreation) {
      ui.status.textContent = "Could not load character creation. Try again or reload the page.";
    }
  }
}

function updateHistoryControls() {
  ui.undo.disabled = !session.canUndo;
  ui.redo.disabled = !session.canRedo;
}

function finishSessionCommand(message) {
  const tabs = session.tabs();
  if (tabs.active.id !== "map") tabs.active.refresh();
  updateHistoryControls();
  saveSession(message);
}

async function saveSession(message = "Saved on this device") {
  const store = sessionStore;
  const saving = store.save(session.storageKey, session.serialize(), message);
  ui.status.textContent = "Saving…";
  const status = await saving;
  if (store === sessionStore && !store.pending) ui.status.textContent = status;
}

function updateMap() {
  session.tabs().get("map").refresh();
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
  mapView.focusTile(mapState().selectedTile);
});

function showEntryTrapAlert(traps) {
  renderEntryTrapAlert(traps.map(trap => {
    const trigger = trapFields(trap).trigger || trap.description;
    return trigger ? `${trap.name} — ${trigger}` : trap.name;
  }));
}

function updateInspector() {
  const choices = session.travelerChoices();
  ui["active-traveler"].replaceChildren(...(choices.length ? choices.map(({ id, name }) => new Option(name, id)) :
    [new Option("No travelers", "")]));
  ui["active-traveler"].value = session.activeTravelerId ?? "";
  ui["active-traveler"].disabled = choices.length === 0;
  const { selectedTile, selectedMarkerId, selectedConnectorId } = mapState();
  const visibility = session.tile(selectedTile)?.visibility;
  const showWholeMap = isShowingWholeMap();
  const explored = visibility === "explored";
  const sighted = !showWholeMap && visibility === "sighted";
  const tile = explored || sighted || (showWholeMap && visibility) ? session.tilePresentation(selectedTile) : undefined;
  const entities = session.markers();
  const visibleEntities = isPlayerView() ? [] : entities.filter(marker =>
    session.tile(session.positionOf(marker.id))?.visibility === "explored");
  const inspectable = visibleEntities.filter(marker => !isLocationMarker(marker));
  const entity = inspectable.find(marker => marker.id === selectedMarkerId);
  const showTileMarkers = explored && !isPlayerView();
  const exits = explored ? session.connectionsAt(tile.id).map(exit => showWholeMap
    ? { ...exit, destinationName: session.tilePresentation(exit.destination).name } : exit) : [];
  const travelers = explored && session.travelersAt(tile.id).length;
  const connectors = isPlayerView() ? [] : groupConnectors(exits).filter(group =>
    group.id === selectedConnectorId || (travelers && (group.exits.some(exit => exit.denied) ||
      session.connectionTrapAt(tile.id, group.id)?.trapState === "armed")));
  const connector = connectors.find(group => group.id === selectedConnectorId);
  const fog = !showWholeMap && visibility === "shadow";
  ui["show-whole-map"].setAttribute("aria-pressed", String(showWholeMap));
  const commands = gmCommands.markerInspector(entity);
  ui["marker-commands"].replaceChildren(...commands.map(({ label, run }) => actionButton(label, run)));
  inspector.render({
    tile,
    fog,
    sighted,
    locationActions: !isPlayerView() && Boolean(tile || fog),
    connectorActions: gmCommands.connectorMenu(selectedTile, connector).length > 0,
    exits: explored ? session.tile(tile.id).exits(exits) : [],
    connectors,
    connector,
    connectorTrap: connector ? session.connectionTrapAt(tile.id, connector.id) : undefined,
    entity,
    entities: inspectable,
    occupants: showTileMarkers ? entities.filter(entity =>
      entity.type !== "trap" && session.positionOf(entity.id) === tile.id
    ) : [],
    traps: showTileMarkers ? session.trapsAt(tile.id, entities) : [],
    adventureNotes: isPlayerView() ? [] : [explored || showWholeMap ? tile : undefined, entity].filter(record => record?.gmNotes?.trim()),
    note: entity ? session.noteFor(entity.id) : "",
    characterStats: entity ? session.actor(entity.id)?.stats : undefined,
    portrait: markerPortrait(entity, adventure.markerImages)
  });
}

function updateConnectorTrap(details, message) {
  if (isPlayerView() || !mapState().selectedConnectorId || !session.setConnectionTrap(mapState().selectedTile, mapState().selectedConnectorId, details)) return false;
  updateInspector();
  finishSessionCommand(message);
  return true;
}

ui["location-actions"].addEventListener("click", () => showTileActions(mapState().selectedTile));
ui["connector-actions"].addEventListener("click", () => showTileActions(mapState().selectedTile, undefined, mapState().selectedConnectorId));

function inspectConnector(tile, id) {
  if (isPlayerView()) return;
  if (mapState().selectedTile !== tile) selectLocation(tile, undefined);
  mapState().selectedConnectorId = id;
  mapState().selectedMarkerId = undefined;
  updateInspector();
  ui.connector.focus();
}

function setMoving(id) {
  if (id && session.marker(id)?.fixed) return;
  mapState().movingMarkerId = id;
  ui["cancel-move"].hidden = !id;
  if (isPlayerView()) {
    ui.hint.textContent = "Select a visible location.";
  } else if (id) {
    ui.hint.textContent = `Moving ${session.marker(id).name}. Choose an explored destination.`;
  } else {
    ui.hint.textContent = "Tap to reveal or inspect. Right-click or hold for actions.";
  }
}

function selectLocation(id, entityId) {
  if (id !== mapState().selectedTile) renderEntryTrapAlert();
  mapState().selectedTile = id;
  mapState().selectedMarkerId = entityId;
  mapState().selectedConnectorId = undefined;
  updateInspector();
  updateMap();
  session.tabs().get("initiative").refresh();
}

function inspectMarker(tile, id) {
  selectLocation(tile, id);
  inspector.focus();
}

function selectFloor(id) {
  mapState().activeFloor = id;
  ui.floor.value = id;
  updateMap();
  session.tabs().get("gm-key").refresh();
}

function changeExploration(id, reveal) {
  if (isPlayerView()) return;
  const tile = session.tile(id);
  if (!reveal) {
    if (tile.conceal()) finishSessionCommand();
    selectLocation(id, undefined);
    return;
  }

  const parties = tile.explorationParties();
  const blocked = !Number.isFinite(parties[0]?.distance);
  if (!blocked && parties.length === 1) {
    exploreWithParty(id, parties[0].id);
    return;
  }

  openApproachDialog(id, parties, { blocked });
}

function openApproachDialog(id, parties, { blocked, interaction } = {}) {
  const dialog = ui["explore-party-dialog"];
  if (dialog.open) return;
  ui["explore-party-title"].textContent = blocked ? "No open route" : "Which party explores?";
  ui["explore-party-choice"].hidden = Boolean(interaction) || parties.length === 0;
  ui["explore-party-warning"].hidden = !blocked;
  ui["explore-party-warning"].textContent = interaction?.warning ?? (parties.length ?
    "No party has an open route to this room." : "There is no party to move to this room.");
  ui["explore-party"].replaceChildren(...parties.map(({ id, name, source, distance }) => {
    const reachable = Number.isFinite(distance);
    const origin = session.isExplored(source) ? adventure.tiles.get(source).name : "unexplored location";
    const option = new Option(`${name} · ${origin}${!blocked && !reachable ? " (no open route)" : ""}`, id);
    option.disabled = !blocked && !reachable;
    return option;
  }));
  ui["explore-party-reveal"].textContent = interaction ? "Interact without moving" : "Reveal without moving";
  ui["explore-party-move"].textContent = interaction ? "Move traveler here" : "Move party here";
  ui["explore-party-reveal"].hidden = !blocked;
  ui["explore-party-move"].hidden = !blocked;
  ui["explore-party-move"].disabled = parties.length === 0;
  ui["explore-party-confirm"].hidden = blocked;
  ui["explore-party-confirm"].disabled = blocked;
  pendingExploration = { id, session, interaction };
  dialog.returnValue = "";
  dialog.showModal();
  if (blocked) ui["explore-party-cancel"].focus();
}

function exploreWithParty(id, partyId, reposition = false) {
  const travel = session.tile(id)?.exploreWith(session.actor(partyId), { reposition });
  if (!travel?.ok) {
    ui.status.textContent = travel?.reason ?? "This party cannot explore that location.";
    return;
  }
  if (!showArrival(travel.events)) selectLocation(id, partyId);
  finishSessionCommand(reposition ? "Party moved and room revealed" : "Party explored a location");
}

function moveForInteraction(id, markerId, traveler, reposition = false) {
  const travel = session.tile(id).approachWith(traveler, { reposition });
  if (!travel?.ok) return false;
  if (showArrival(travel.events)) {
    selectLocation(id, markerId);
    finishSessionCommand("Traveler moved to the interaction");
  }
  return true;
}

function interactWithMarker(markerId, run) {
  const id = session.positionOf(markerId);
  if (isPlayerView() || !session.marker(markerId) || !session.isExplored(id)) return;
  const traveler = session.activeTraveler();
  if (moveForInteraction(id, markerId, traveler)) {
    run();
    return;
  }
  openApproachDialog(id, traveler ? [{ ...traveler.record, source: traveler.location?.id, distance: Infinity }] : [], {
    blocked: true,
    interaction: { markerId, run, travelerId: traveler?.id, warning: traveler ?
      `${traveler.record.name} has no open route to this location.` : "Choose how to interact without an active traveler." }
  });
}

ui["explore-party-dialog"].addEventListener("close", event => {
  const pending = pendingExploration;
  pendingExploration = undefined;
  if (!pending || pending.session !== session || isPlayerView()) return;
  const choice = event.currentTarget.returnValue;
  if (pending.interaction) {
    const { markerId, run, travelerId } = pending.interaction;
    if (!session.marker(markerId) || session.positionOf(markerId) !== pending.id) return;
    if (choice === "move") {
      if (!moveForInteraction(pending.id, markerId, session.actor(travelerId), true)) {
        ui.status.textContent = "This traveler could not be moved.";
        return;
      }
      run();
    } else if (choice === "reveal") run();
  } else if (choice === "reveal") {
    if (session.tile(pending.id).reveal()) finishSessionCommand("Room revealed without moving the party");
    selectLocation(pending.id, undefined);
  } else if (choice === "explore" || choice === "move") {
    exploreWithParty(pending.id, ui["explore-party"].value, choice === "move");
  }
});

function actOnTile(id, clickedMarkerId) {
  const visibility = session.tile(id).visibility;
  if (visibility !== "explored" && isShowingWholeMap()) {
    selectLocation(id, undefined);
    return;
  }
  if (visibility === "hidden") return;
  const explored = visibility === "explored";
  const sighted = visibility === "sighted";
  if (isPlayerView()) {
    if (explored || sighted) selectLocation(id, undefined);
    return;
  }
  if (mapState().movingMarkerId && explored) {
    const markerToMoveId = mapState().movingMarkerId;
    setMoving(undefined);
    const travel = session.actor(markerToMoveId)?.moveTo(session.tile(id));
    selectLocation(id, markerToMoveId);
    if (travel?.ok) {
      showEntryTrapAlert(travel.events.at(-1).traps);
      finishSessionCommand();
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
      ["monster", "cutscene"].includes(entity.type)).map(entity => {
        const option = new Option(entity.name, entity.id);
        option.dataset.eventType = entity.type;
        return option;
      })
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
  finishSessionCommand("Marker moved");
}

function actionButton(label, run) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", run);
  return button;
}


function bashDoor(source, connector, label) {
  eventDialog.showEvent(`Bash ${label}`, {
    text: "Choose the result of the attempt.",
    actions: connector.bashOutcomes.map(({ next, label: result }) => ({
      label: result[0].toUpperCase() + result.slice(1),
      run() {
        if (!session.bashConnection(source, connector.id, next)) {
          eventDialog.setFeedback("The door can no longer be bashed.");
          return;
        }
        eventDialog.close();
        refreshConnection(source, connector.id);
        finishSessionCommand("Door bashed");
      }
    }))
  });
}

function performDiceRoll(code, label = "GM roll") {
  if (!session || isPlayerView()) return "";
  const result = rollDice(code);
  if (!result) return "Use dice notation such as 2d6+3.";
  const text = diceResultText(code, result);
  session.logRoll(label, text);
  finishSessionCommand("Dice roll recorded");
  return text;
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
  eventDialog.showEvent(marker?.name ?? "Teleport party and PCs", {
    text: marker?.description || "Move every Party and PC marker on this tile directly to the destination.",
    dice: marker?.dice,
    destination: { source, tile: marker?.destination },
    actions: [{ label: "Teleport", run() {
      const tile = eventDialog.destination();
      const travel = marker
        ? session.actor(marker.id)?.activate?.(tile)
        : session.tile(tile)?.teleport(session.travelActorsAt(source));
      if (!travel?.ok) {
        eventDialog.setFeedback(travel?.reason ?? "Choose a destination.");
        return;
      }
      eventDialog.close();
      showArrival(travel.events);
      finishSessionCommand("Party and PCs teleported");
    } }]
  });
}

function openTrap(entity, disarm) {
  const trigger = () => openTrap(entity, false);
  const tile = session.positionOf(entity.id);
  if (disarm) {
    eventDialog.showEvent(`Disarm ${entity.name}`, {
      text: `Disarm difficulty: ${entity.disarmDC ?? "GM decides"}`,
      dice: entity.dice,
      actions: [
        { label: "Mark disarmed", run() {
          if (!session.actor(entity.id)?.disarm?.().ok) return;
          eventDialog.close();
          inspectMarker(tile, entity.id);
          finishSessionCommand("Trap disarmed");
        } },
        { label: "Trigger Trap", run: trigger }
      ]
    });
    return;
  }

  eventDialog.showEvent(`Trigger ${entity.name}`, {
    text: [entity.trigger, `Resolution difficulty: ${entity.resolutionDC ?? "GM decides"}`].filter(Boolean).join("\n\n"),
    dice: entity.dice,
    actions: [{ label: "Show Effect", run() {
      const resolution = session.actor(entity.id)?.trigger?.();
      if (!resolution?.ok) {
        eventDialog.setFeedback(resolution?.reason ?? "The trap is no longer available.");
        return;
      }
      if (!showArrival(resolution.events)) inspectMarker(tile, entity.id);
      finishSessionCommand("Trap triggered");
      eventDialog.showEvent(entity.name, {
        text: entity.effect || entity.description || "Resolve the effect at the table.",
        ...(entity.destination ? { actions: [] } : {
          actions: [{ label: "Teleport party and PCs", run: () => openTeleport(tile) }]
        })
      });
    } }]
  });
}

function linkedCutscene(entity) {
  const target = session.marker(entity?.next);
  return target?.type === "cutscene" && !target.fixed && target.id !== entity.id ? target : undefined;
}

function playLinkedCutscene(id) {
  const target = linkedCutscene(session.marker(id));
  if (isPlayerView() || !target) return;
  openRewardEvent(target, { keepSelection: true });
}

function openInvestigation(id) {
  const feature = session.marker(id);
  if (isPlayerView() || feature?.type !== "feature" || !session.isExplored(session.positionOf(id))) return;

  const checks = feature.investigation ?? [];
  const actions = checks.filter(check => check.finding).map(check => ({
    label: `Show ${check.skill} finding`,
    run: () => eventDialog.showEvent(`${feature.name} · ${check.skill}`, {
      text: check.finding,
      actions: [{ label: "Back to investigation", run: () => openInvestigation(id) }]
    })
  }));
  if (feature.discovery) actions.push({
    label: "Show discovery",
    run: () => eventDialog.showEvent(feature.name, {
      text: feature.discovery,
      actions: [{ label: "Back to investigation", run: () => openInvestigation(id) }]
    })
  });
  const reward = rewardText(feature);
  if (reward && !feature.lootClaimed) actions.push({
    label: "Claim loot",
    run() {
      if (!session.claimFeatureLoot(id)) return;
      updateInspector();
      finishSessionCommand("Feature loot recorded");
      openInvestigation(id);
    }
  });
  const scene = linkedCutscene(feature);
  if (scene) actions.push({ label: `Play ${scene.name}`, run: () => playLinkedCutscene(id) });

  const portrait = markerPortrait(feature, adventure.markerImages);
  eventDialog.showEvent(`Investigate ${feature.name}`, {
    text: [
      feature.description,
      ...checks.map(check => `${check.skill} · ${check.difficulty ?? "GM decides"}`),
      reward && (feature.lootClaimed ? "Loot already claimed." : reward)
    ].filter(Boolean).join("\n\n"),
    image: portrait.image, alt: portrait.imageAlt, dice: feature.dice, actions
  });
}

function openRewardEvent(entity, { keepSelection = false } = {}) {
  if (entity.type === "monster") {
    const monster = session.marker(entity.id);
    if (monster?.type !== "monster") return;
    eventDialog.showEvent(`Defeat ${monster.name}`, {
      text: rewardText(monster) || "No loot or XP is listed.",
      dice: monster.dice,
      actions: [{ label: "Confirm defeat", run: () => completeRewardEvent(monster) }]
    });
    return;
  }
  const slides = entity.slides?.length ? entity.slides : [{ text: entity.description, image: entity.image }];
  eventDialog.showSlides(entity.name, slides, {
    dice: entity.dice, finishLabel: "Finish cutscene", finish: () => completeRewardEvent(entity, { keepSelection })
  });
}


function useStairs(source, destination, connector) {
  const travel = session.tile(destination)?.takeStairs(session.travelActorsAt(source), connector);
  if (!travel?.ok) {
    if (travel?.reason) ui.status.textContent = travel.reason;
    return;
  }
  showArrival(travel.events);
  finishSessionCommand("Party took the stairs");
}

function exitDungeon(tile) {
  const location = session.tile(tile);
  const closing = location.exitMarker()?.closing ?? adventure.closing;
  if (!location.exit()) return;
  setMoving(undefined);
  selectLocation(tile, undefined);
  finishSessionCommand("Party exited the dungeon");
  if (closing) eventDialog.showAdventureSequence(closing, "Finish");
}

function completeRewardEvent(entity, { keepSelection = false } = {}) {
  const tile = session.positionOf(entity.id);
  const actor = session.actor(entity.id);
  const completed = entity.type === "monster" ? actor?.defeat?.() : actor?.finish?.();
  if (!completed) return;
  if (mapState().movingMarkerId === entity.id) setMoving(undefined);
  if (keepSelection) {
    updateInspector();
    updateMap();
  } else {
    selectLocation(tile, undefined);
  }
  finishSessionCommand(entity.type === "monster" ? "Monster defeated" : "Cutscene completed");
  const followUpMarker = session.marker(entity.next);
  const canContinueToMarker = followUpMarker && allowsEventTarget(entity.type, followUpMarker.type) && !followUpMarker.fixed;
  if (canContinueToMarker) {
    eventDialog.showEvent(entity.name, {
      text: rewardText(entity),
      actions: [{ label: `Continue to ${followUpMarker.name}`, run: () => {
        const destination = session.positionOf(followUpMarker.id);
        selectFloor(adventure.tiles.get(destination).floorId);
        selectLocation(destination, followUpMarker.id);
        if (followUpMarker.type === "cutscene") openRewardEvent(followUpMarker);
        else {
          const portrait = markerPortrait(followUpMarker, adventure.markerImages);
          eventDialog.showEvent(followUpMarker.name, {
            text: followUpMarker.description, image: portrait.image, alt: portrait.imageAlt, dice: followUpMarker.dice,
            actions: [{ label: "Defeat Monster", run: () => openRewardEvent(followUpMarker) }]
          });
        }
      } }]
    });
  } else if (entity.type !== "cutscene" || rewardText(entity)) {
    eventDialog.showEvent(entity.name, { text: rewardText(entity) || "No loot or XP awarded." });
  } else {
    eventDialog.close();
  }
}

function refreshConnection(source, id) {
  if (mapState().selectedTile === source && mapState().selectedConnectorId === id) {
    updateInspector();
    updateMap();
  } else {
    selectLocation(source, mapState().selectedMarkerId);
  }
}

function finishCombatStart() {
  finishSessionCommand("Combat started");
  if (session.initiative.view.method === "manual") initiativePanel.openPicker();
}

function hasCurrentBattle() {
  const { rows, battlefield, tile } = session.initiative.view;
  return rows.length || (battlefield.length && tile !== null);
}

function showCombatConfirmation(begin, setup) {
  const dialog = ui["confirm-combat"];
  if (dialog.open) return;
  const replace = hasCurrentBattle();
  ui["confirm-combat-title"].textContent = replace ? "Replace the current battle?" : "Start combat";
  ui["confirm-combat-description"].textContent = [
    setup ? `All combatants in ${adventure.tiles.get(setup.tile.id).name} join initiative.` : "",
    setup?.required ? `${setup.required.record.name} will move here${setup.approach.ok ? "." : " directly because there is no open route."}` : "",
    replace ? "This replaces the current combatants, initiative totals, and turn. Undo restores the previous battle." : ""
  ].filter(Boolean).join(" ");
  const reinforcements = ui["combat-reinforcements"];
  ui["combat-reinforcements-region"].hidden = !setup?.choices.length;
  reinforcements.replaceChildren(...(setup?.choices ?? []).map(({ id, name }) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = id;
    label.append(checkbox, ` ${name} · ${adventure.tiles.get(session.positionOf(id)).name}`);
    return label;
  }));
  ui["confirm-combat-cancel"].textContent = replace ? "Keep current battle" : "Cancel";
  ui["confirm-combat-start"].textContent = replace ? "Start new battle" : "Start combat";
  pendingCombatStart = begin;
  dialog.returnValue = "";
  dialog.showModal();
}

function startCombat(subject) {
  if (isPlayerView() || !subject) return;
  const currentSession = session;
  const begin = () => {
    if (isPlayerView() || session !== currentSession || !subject.startCombat()) return;
    finishCombatStart();
  };
  if (hasCurrentBattle()) showCombatConfirmation(begin);
  else begin();
}

function startCombatWith(markerId) {
  if (isPlayerView()) return;
  const currentSession = session;
  const setup = session.combatSetupFor(markerId);
  if (!setup) return;
  showCombatConfirmation(() => {
    if (isPlayerView() || session !== currentSession) return;
    const additional = [...ui["combat-reinforcements"].querySelectorAll("input:checked")].map(input => input.value);
    if (!session.startCombatWith(markerId, additional)) {
      ui.status.textContent = "Combat could not start with that selection.";
      return;
    }
    showArrival(session.lastLocationEvents);
    finishCombatStart();
  }, setup);
}

ui["confirm-combat"].addEventListener("close", event => {
  const begin = pendingCombatStart;
  pendingCombatStart = undefined;
  if (event.currentTarget.returnValue === "replace") begin?.();
});

function showTileActions(id, clickedMarkerId, connectorId) {
  const dialog = ui["tile-actions"];
  if (dialog.open) return;
  const menu = gmCommands.tileMenu(id, { clickedMarkerId, connectorId });
  if (!menu) return;
  ui["action-title"].textContent = menu.title;
  const commandButton = ({ label, run }) => actionButton(label, () => {
    dialog.close();
    run();
  });
  const groups = new Map();
  for (const command of menu.commands) {
    if (!groups.has(command.category)) groups.set(command.category, []);
    groups.get(command.category).push(command);
  }
  if (groups.size === 1) {
    ui["action-buttons"].replaceChildren(...menu.commands.map(commandButton));
  } else {
    const categories = ["Location", "Travel", "Doors and passages", "Encounters", "Entities here", "Move here"];
    ui["action-buttons"].replaceChildren(...categories.filter(category => groups.has(category)).map(category => {
      const section = document.createElement("details");
      section.setAttribute("name", "location-command-groups");
      const heading = document.createElement("summary");
      heading.textContent = category;
      const actions = document.createElement("div");
      actions.className = "command-group";
      actions.append(...groups.get(category).map(commandButton));
      section.append(heading, actions);
      return section;
    }));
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
  finishSessionCommand("Encounter roll recorded");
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
  if (mapState().movingMarkerId === id) setMoving(undefined);
  finishSessionCommand("Marker removed");
  selectLocation(tile, undefined);
}

function saveMarker(tile, markerId, details) {
  if (markerId) {
    if (session.editMarker(markerId, details)) finishSessionCommand("Marker updated");
    selectLocation(tile, markerId);
    return;
  }
  const id = `session-${crypto.randomUUID()}`;
  if (session.addMarker({ id, ...details }, tile)) finishSessionCommand("Marker added");
  selectLocation(tile, id);
}

function closeAdventureDialogs() {
  initiativePanel.close();
  pendingCombatStart = undefined;
  pendingExploration = undefined;
  for (const id of ["tile-actions", "wandering-dialog", "marker-editor", "character-roller", "event-dialog", "confirm-combat", "explore-party-dialog"]) {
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

    // Let the outgoing session finish saving before reading the next adventure's save.
    while (sessionStore?.pending && !loadController.signal.aborted) await sessionStore.pending;
    if (loadController.signal.aborted) return;

    const loadedSessionStore = new SessionStorage();
    const loadedSession = new Session(loadedAdventure, manifestURL.href, key => loadedSessionStore.read(key), { settings: settingsView.values });
    loadedSession.tabs().setPlayerView(isPlayerView());
    closeAdventureDialogs();
    renderEntryTrapAlert();
    characterRoller?.clearDrafts();
    adventure = loadedAdventure;
    session = loadedSession;
    sessionStore = loadedSessionStore;

    const entryFloor = adventure.floors.values().next().value;
    const travelerTile = adventure.tiles.get(session.activeTraveler()?.location?.id);
    if (travelerTile) {
      mapState().activeFloor = travelerTile.floorId;
      mapState().selectedTile = travelerTile.id;
    }
    ui.title.textContent = adventure.title;
    ui.floor.replaceChildren(...Array.from(adventure.floors.values(), floor => new Option(floor.name, floor.id)));
    ui.floor.value = travelerTile?.floorId ?? entryFloor.id;
    setMoving(undefined);
    updateInspector();
    workspaceTabs.connect(session.tabs());
    ui["adventure-workbench"].hidden = false;
    ui.view.hidden = false;
    updateHistoryControls();
    if (remember) {
      const pageURL = new URL(location.href);
      pageURL.searchParams.set("adventure", manifestURL.href);
      history.replaceState(history.state, "", pageURL);
    }
    ui.status.textContent = "Adventure ready";
    if (session.beginOpening()) {
      eventDialog.showAdventureSequence(adventure.opening, "Begin adventure");
      finishSessionCommand("Adventure ready");
    } else if (loadedSessionStore.recovered) saveSession();
  } catch (error) {
    if (loadController.signal.aborted) return;
    if (!adventure) ui.title.textContent = "Open an adventure";
    ui.status.textContent = error instanceof TypeError
      ? "Could not fetch the manifest. Check the URL and cross-origin access."
      : error.message;
  }
}

ui.loader.addEventListener("submit", event => {
  event.preventDefault();
  loadAdventure(ui.source.value.trim(), true);
});
ui["cancel-move"].addEventListener("click", () => setMoving(undefined));
ui["show-whole-map"].addEventListener("click", () => {
  if (!session || isPlayerView()) return;
  mapState().showWholeMap = !isShowingWholeMap();
  updateInspector();
  updateMap();
});
ui["active-traveler"].addEventListener("change", event => {
  if (!isPlayerView() && session.selectActiveTraveler(event.target.value)) saveSession("Active traveler saved");
});
ui.floor.addEventListener("change", () => {
  selectFloor(ui.floor.value);
  selectLocation(adventure.floors.get(mapState().activeFloor).ingress, undefined);
});
ui.view.addEventListener("click", () => {
  const playerView = !isPlayerView();
  document.body.classList.toggle("player-view", playerView);
  session.tabs().setPlayerView(playerView);
  ui.view.textContent = isPlayerView() ? "Back to GM view" : "Show players";
  if (isPlayerView()) {
    renderEntryTrapAlert();
    initiativePanel.close();
    const { selectedTile, activeFloor } = mapState();
    selectLocation(adventure.tiles.get(selectedTile)?.floorId === activeFloor ? selectedTile : undefined, undefined);
  } else {
    updateInspector();
    updateMap();
  }
  setMoving(undefined);
});
function refreshSelection() {
  renderEntryTrapAlert();
  const map = mapState();
  if (map.selectedMarkerId && !session.marker(map.selectedMarkerId)) map.selectedMarkerId = undefined;
  if (map.selectedMarkerId) {
    map.selectedTile = session.positionOf(map.selectedMarkerId);
    selectFloor(adventure.tiles.get(map.selectedTile).floorId);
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
  finishSessionCommand(messages.join(" · "));
}

ui.undo.addEventListener("click", () => stepHistory("undo", "Change undone"));
ui.redo.addEventListener("click", () => stepHistory("redo", "Change redone"));

ui["restart-adventure"].addEventListener("click", () => {
  const changed = session.restartAdventure();
  renderEntryTrapAlert();
  const firstFloor = adventure.floors.values().next().value;
  setMoving(undefined);
  selectFloor(firstFloor.id);
  selectLocation(firstFloor.ingress, undefined);
  if (changed) finishSessionCommand("Adventure restarted");
  else ui.status.textContent = "Adventure restarted";
  if (adventure.opening) eventDialog.showAdventureSequence(adventure.opening, "Begin adventure");
});

ui["restore-fog"].addEventListener("click", () => {
  if (!session.restoreFog()) return;
  finishSessionCommand("Fog restored");
  refreshSelection();
});

ui["clear-markers"].addEventListener("click", () => {
  if (!session.canClearMarkers ||
      !confirm("Clear movable tokens, flags, pins, and stickers? Parties and PCs will stay on the map.") ||
      !session.clearMarkers()) return;
  finishSessionCommand("Tokens and flags cleared");
  refreshSelection();
});

ui["reset-notes"].addEventListener("click", () => {
  if (!session.hasNotes ||
      !confirm("Erase all GM notes for this adventure?") || !session.resetNotes()) return;
  finishSessionCommand("GM notes reset");
  refreshSelection();
});

const settingsView = bindWorkspaceSettings(ui, {
  onChange(key) {
    if (key === "revealEgress") updateMap();
    else updateInspector();
  }
});
let renderedFloor;
const workspaceTabs = bindWorkspaceTabs(ui["workspace-tabs"], {
  findPanel: id => ui[id],
  views: {
    map: {
      update(tab) {
        const { floor, ...map } = tab.data;
        if (floor !== renderedFloor) {
          renderedFloor = floor;
          mapView.setFloor(floor);
        }
        const travelerTile = adventure.tiles.get(session.activeTraveler()?.location?.id);
        const anchorTile = travelerTile?.floorId === floor.id ? travelerTile.id : floor.ingress;
        mapView.render({ ...map, anchorTile, showWholeMap: isShowingWholeMap() });
      }
    },
    "gm-key": new GmKeyView(ui),
    initiative: {
      connect: (tab, signal) => initiativePanel.connect(session, signal),
      update: initiativePanel.update
    },
    dice: bindDiceAwards(ui, {
      record: options => session.rollCheck(options),
      editNote: (index, note) => session.editRollNote(index, note),
      toggleRuling: index => session.toggleRollRuling(index),
      save: finishSessionCommand,
      formatAward: rewardText
    }),
    log: bindSessionRecap(ui),
    settings: settingsView
  }
});

const requestedManifest = new URLSearchParams(location.search).get("adventure")?.trim();
ui.source.value = requestedManifest || defaultManifest;
loadAdventure(ui.source.value);
