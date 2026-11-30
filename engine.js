import { markerPortrait, readAdventure, trapFields, webURL } from "./adventure.js?v=exit-scenes";
import { checkWandering, generateEncounter } from "./rules.js?v=adventure-flow";
import { eventFields, rollDice } from "./event-data.js";
import { Session } from "./session.js?v=character-roller";
import { bindSessionRecap } from "./recap.js?v=adventure-flow";
import { MapView } from "./map-view.js?v=adventure-flow";
import { MarkerEditor } from "./marker-editor.js?v=adventure-flow";
import { CharacterRoller } from "./character-roller.js?v=recruitment-hall";
import { Inspector } from "./inspector.js?v=adventure-flow";

const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map(element => [element.id, element])
);
const defaultManifest = "./adventures/lantern-keep/adventure.json";
let adventure;
let session;
let selectedId;
let selectedTile;
let activeFloor;
let playerView = false;
let movingId;
let pendingLoad;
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
let saveBaseline;
let pendingSave;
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
  onEdit() {
    const entity = session.marker(selectedId);
    if (entity && !entity.fixed) markerEditor.open(session.positionOf(entity.id), entity);
  },
  onNoteInput(note) {
    if (session.editNote(selectedId, note)) saveState();
  },
  onNoteBlur() {
    session?.finishEditingNote();
  }
});

const characterRoller = new CharacterRoller(ui["character-roller"], {
  onRoll(label, result) {
    session.logRoll(label, result);
    saveState("Character scores rolled");
  },
  onJoin(partyId, details, percentile) {
    const tile = session.positionOf(partyId);
    const pc = { id: `session-${crypto.randomUUID()}`, type: "pc", ...details };
    if (playerView || !session.addMarker(pc, tile, partyId)) return false;
    if (percentile !== null) session.logRoll(`${pc.name} · Exceptional Strength`,
      `d100 = ${percentile}`);
    setMoving(undefined);
    selectLocation(tile, partyId);
    saveState(`${pc.name} joined ${session.marker(partyId).name}`);
    return true;
  }
});

function updateHistoryControls() {
  ui.undo.disabled = !session.canUndo;
  ui.redo.disabled = !session.canRedo;
}

function recoveryKey(key) {
  return `${key}:pending-save`;
}

function keepPendingSave(key, baseline) {
  try {
    sessionStorage.setItem(recoveryKey(key), JSON.stringify({
      before: baseline.snapshot,
      after: baseline.pendingSnapshot
    }));
  } catch {
    // The current browser may restrict session storage.
  }
}

function clearPendingSave(key) {
  try {
    sessionStorage.removeItem(recoveryKey(key));
  } catch {
    // The primary save is independent of the recovery copy.
  }
}

function readSessionSave(key, baseline) {
  const snapshot = localStorage.getItem(key);
  if (Object.hasOwn(baseline, "snapshot")) return snapshot;
  baseline.snapshot = snapshot;
  try {
    const pending = JSON.parse(sessionStorage.getItem(recoveryKey(key)));
    if (pending?.before === snapshot && typeof pending.after === "string") {
      baseline.recovered = true;
      return pending.after;
    }
  } catch {
    // Fall back to the primary save when the recovery copy is unavailable.
  }
  clearPendingSave(key);
  return snapshot;
}

function saveState(message = "Saved on this device") {
  const currentSession = session;
  const baseline = saveBaseline;
  const key = currentSession.storageKey;
  baseline.pendingSnapshot = currentSession.serialize();
  baseline.message = message;
  keepPendingSave(key, baseline);
  ui.status.textContent = "Saving…";
  updateHistoryControls();
  if (baseline.queued) return;
  baseline.queued = true;

  function write() {
    baseline.queued = false;
    if (localStorage.getItem(key) !== baseline.snapshot) {
      clearPendingSave(key);
      return "This adventure was saved in another tab. Your latest changes are held in this tab only.";
    }
    localStorage.setItem(key, baseline.pendingSnapshot);
    baseline.snapshot = baseline.pendingSnapshot;
    clearPendingSave(key);
    return baseline.message;
  }

  async function persist() {
    let status;
    try {
      // Coordinate the comparison and write across tabs sharing this origin.
      status = navigator.locks ? await navigator.locks.request(key, write) : write();
    } catch {
      baseline.queued = false;
      status = "Could not save to browser storage. Your latest changes are held in this tab.";
    }
    if (session === currentSession) ui.status.textContent = status;
  }

  const saving = persist();
  pendingSave = saving;
  saving.then(() => {
    if (pendingSave === saving) pendingSave = undefined;
  });
}

function updateMap() {
  const revealed = session.revealedTiles;
  const shadows = session.shadowTiles();
  const markersByTile = new Map();
  if (!playerView) {
    for (const entity of session.markers()) {
      const location = session.positionOf(entity.id);
      if (!markersByTile.has(location)) markersByTile.set(location, []);
      markersByTile.get(location).push(entity);
    }
  }
  mapView.render({
    revealed, shadows, markersByTile, selectedTile, playerView,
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

function revealedEntrances(tile) {
  if (!tile) return [];
  const names = [];
  for (const { secret, path } of session.discoveredRoutes()) {
    const exit = path.at(-1);
    const reachedExit = path.length === 2 || session.isExplored(path.at(-2));
    if (tile.id === path[0] || (tile.id === exit && reachedExit)) names.push(secret.name);
  }
  return names;
}

function updateInspector() {
  const tile = session.isExplored(selectedTile) ? session.tilePresentation(selectedTile) : undefined;
  const entity = !playerView && session.isExplored(session.positionOf(selectedId)) ? session.marker(selectedId) : undefined;
  const entities = session.markers();
  const visibleEntities = playerView ? [] : entities.filter(marker => session.isExplored(session.positionOf(marker.id)));
  const showTileMarkers = tile && !playerView;
  renderEntryTrapAlert();
  ui["marker-commands"].replaceChildren(...(!playerView ? markerCommands(entity) : [])
    .map(({ label, run }) => actionButton(label, run)));
  inspector.render({
    tile,
    fog: !tile && selectedTile && session.shadowTiles().has(selectedTile),
    secretExits: revealedEntrances(tile),
    entity,
    entities: visibleEntities,
    occupants: showTileMarkers ? entities.filter(entity =>
      entity.type !== "trap" && session.positionOf(entity.id) === tile.id
    ) : [],
    traps: showTileMarkers ? session.trapsAt(tile.id, entities) : [],
    adventureNotes: playerView ? [] : [tile, entity].filter(record => record?.gmNotes?.trim()),
    note: entity ? session.noteFor(entity.id) : "",
    portrait: markerPortrait(entity, adventure.markerImages)
  });
}

function setMoving(id) {
  if (id && session.marker(id)?.fixed) return;
  movingId = id;
  ui["cancel-move"].hidden = !id;
  if (playerView) {
    ui.hint.textContent = "Select an explored location.";
  } else if (id) {
    ui.hint.textContent = `Moving ${session.marker(id).name}. Choose an explored destination.`;
  } else {
    ui.hint.textContent = "Tap to reveal or inspect. Right-click or hold for actions.";
  }
}

function selectLocation(id, entityId) {
  selectedTile = id;
  selectedId = entityId;
  updateInspector();
  updateMap();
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
  if (session.changeExploration(id, reveal)) saveState();
  selectLocation(id, undefined);
}

function actOnTile(id, clickedEntity) {
  const explored = session.isExplored(id);
  if (playerView) {
    if (explored) selectLocation(id, undefined);
    return;
  }
  if (movingId && explored) {
    const moving = movingId;
    setMoving(undefined);
    const traps = session.moveMarker(moving, id);
    if (traps) saveState();
    selectLocation(id, moving);
    if (traps) showEntryTrapAlert(traps);
  } else if (explored) {
    if (clickedEntity) inspectMarker(id, clickedEntity);
    else selectLocation(id, undefined);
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
  const traps = session.moveMarker(id, tile);
  if (!traps) return;
  setMoving(undefined);
  selectLocation(tile, id);
  showEntryTrapAlert(traps);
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

function firstTravelerAt(tile) {
  return session.travelersAt(tile)[0]?.id;
}

function destinationView(tile, traveler) {
  setMoving(undefined);
  selectFloor(adventure.tiles.get(tile).floorId);
  selectLocation(tile, traveler);
}

function openTeleport(source, marker) {
  showEvent(marker?.name ?? "Teleport party and PCs", {
    text: marker?.description || "Move every Party and PC marker on this tile directly to the destination.",
    dice: marker?.dice,
    destination: { source, tile: marker?.destination },
    actions: [{ label: "Teleport", run() {
      const tile = ui["event-destination"].value;
      const traveler = firstTravelerAt(source);
      if (!session.teleport(source, tile)) {
        ui["event-roll"].textContent = "Choose a different destination with Party or PC markers at the source.";
        return;
      }
      ui["event-dialog"].close();
      destinationView(tile, traveler);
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
          if (!session.resolveTrap(entity.id, "disarmed")) return;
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
      const traveler = firstTravelerAt(tile);
      if (!session.resolveTrap(entity.id, "sprung", entity.destination)) {
        ui["event-roll"].textContent = "The trap is resolved already or its destination is unavailable.";
        return;
      }
      if (entity.destination && traveler) destinationView(entity.destination, traveler);
      else inspectMarker(tile, entity.id);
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

function useStairs(source, destination) {
  const traveler = firstTravelerAt(source);
  const traps = session.traverseStairs(source, destination);
  if (!traps) return;
  destinationView(destination, traveler);
  showEntryTrapAlert(traps);
  saveState("Party took the stairs");
}

function exitDungeon(tile) {
  const closing = session.exitAt(tile)?.closing ?? adventure.closing;
  if (!session.exitDungeon(tile)) return;
  setMoving(undefined);
  selectLocation(tile, undefined);
  saveState("Party exited the dungeon");
  if (closing) showAdventureSequence(closing, "Finish");
}

function completeRewardEvent(entity) {
  const tile = session.positionOf(entity.id);
  if (!session.completeEvent(entity.id)) return;
  if (movingId === entity.id) setMoving(undefined);
  selectLocation(tile, undefined);
  saveState(entity.type === "monster" ? "Monster defeated" : "Cutscene completed");
  const next = session.marker(entity.next);
  const transition = next && ["monster", "cutscene"].includes(next.type) && !next.fixed;
  if (transition) {
    showEvent(entity.name, {
      text: rewardText(entity),
      actions: [{ label: `Continue to ${next.name}`, run: () => {
        const destination = session.positionOf(next.id);
        selectFloor(adventure.tiles.get(destination).floorId);
        selectLocation(destination, next.id);
        if (next.type === "cutscene") openRewardEvent(next);
        else {
          const portrait = markerPortrait(next, adventure.markerImages);
          showEvent(next.name, {
            text: next.description, image: portrait.image, alt: portrait.imageAlt, dice: next.dice,
            actions: [{ label: "Defeat Monster", run: () => openRewardEvent(next) }]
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
        if (!session.rejoinParty(entity.id, party.id)) return;
        if (movingId === entity.id) setMoving(undefined);
        selectLocation(session.positionOf(party.id), party.id);
        saveState(`${entity.name} rejoined ${party.name}`);
      }
    }));
  }
  if (entity.type === "party" && !entity.fixed) {
    const detach = session.rosterFor(entity.id).map(pc => ({
      label: `Detach ${pc.name}`,
      run: () => {
        if (!session.detachPC(entity.id, pc.id)) return;
        setMoving(undefined);
        selectLocation(session.positionOf(pc.id), pc.id);
        saveState(`${pc.name} detached from ${entity.name}`);
      }
    }));
    if (settingControls.goldBoxCharacterCreation.checked) {
      detach.push({ label: "Roll a character", run: () => characterRoller.open(entity) });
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

function showTileActions(id, clickedEntity) {
  const dialog = ui["tile-actions"];
  if (playerView || dialog.open) return;
  const explored = session.isExplored(id);
  ui["action-title"].textContent = explored ? adventure.tiles.get(id).name : "Fog";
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

  addAction("Add marker", () => markerEditor.open(id));
  addAction(explored ? "Conceal tile" : "Reveal tile", () => changeExploration(id, !explored));
  if (explored) {
    if (session.canExit(id)) addAction("Exit", () => exitDungeon(id));
    const stairs = session.stairDestinations(id);
    for (const route of stairs) {
      const direction = route.direction === "up" ? "Up" : "Down";
      const suffix = stairs.length > 1 ? ` · ${route.floor} · ${adventure.tiles.get(route.tile).name}` : "";
      addAction(`Go ${direction} Stairs${suffix}`, () => useStairs(id, route.tile));
    }
    addAction("Check for wandering monsters", () => openWanderingCheck(id));
    const markers = session.markers();
    for (const entity of markers.filter(entity => !entity.fixed && session.positionOf(entity.id) !== id)) {
      addAction(`Move ${entity.name} here`, () => moveHere(entity.id, id));
    }
    if (firstTravelerAt(id)) addAction("Teleport party and PCs", () => openTeleport(id));
    const flags = session.flags;
    for (const action of adventure.tiles.get(id).flagActions) {
      const label = flags[action.flag] ? action.activeLabel : action.label;
      addAction(label, () => {
        if (session.toggleFlag(action.flag, id)) saveState(`${label} · Saved on this device`);
        selectLocation(id, undefined);
      });
    }
    for (const secret of adventure.secrets.values()) {
      if (!secret.endpoints.includes(id) || session.isSecretDiscovered(secret.id)) continue;
      const kind = secret.path.length === 2 ? "door" : "passage";
      addAction(`Reveal secret ${kind} · ${secret.name}`, () => {
        if (session.discoverSecret(secret.id, id)) saveState(`Secret ${kind} revealed`);
        selectLocation(id, undefined);
      });
    }
    for (const entity of session.markers()) {
      if (session.positionOf(entity.id) !== id || (clickedEntity && clickedEntity !== entity.id)) continue;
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
  if (roll !== undefined) session.logRoll("Wandering check", `d100 = ${roll} against ${chance}% · ${hit ? "hit" : "miss"}`);
  if (tableRoll !== undefined) session.logRoll("Encounter table", `d${floor.wanderingMonsters.totalWeight} = ${tableRoll} · ${result.name}`);
  if (suggestionRoll !== undefined) session.logRoll("Encounter suggestion", `d10 = ${suggestionRoll} · ${suggestion.name}`);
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
  if (movingId === id) setMoving(undefined);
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
  for (const id of ["session-recap", "tile-actions", "wandering-dialog", "marker-editor", "settings", "roll-dialog", "event-dialog"]) {
    if (ui[id].open) ui[id].close();
  }
  wanderingTile = undefined;
  wanderingEncounter = undefined;
}

async function loadAdventure(input, remember = false) {
  pendingLoad?.abort();
  const request = new AbortController();
  pendingLoad = request;
  ui.status.textContent = "Loading adventure…";
  try {
    const url = webURL(input, document.baseURI);
    const response = await fetch(url, { signal: request.signal, cache: "no-cache" });
    if (!response.ok) throw new Error(`Manifest request failed (HTTP ${response.status}).`);
    const manifestURL = webURL(response.url, url);
    manifestURL.hash = "";
    const next = readAdventure(await response.json(), manifestURL);
    while (pendingSave && !request.signal.aborted) await pendingSave;
    if (request.signal.aborted) return;

    // Session reads the current-format save first, then optionally a legacy save.
    const baseline = {};
    const nextSession = new Session(next, manifestURL.href, key => readSessionSave(key, baseline));
    closeAdventureDialogs();
    adventure = next;
    session = nextSession;
    saveBaseline = baseline;
    const entryFloor = adventure.floors.values().next().value;
    selectedId = undefined;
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
    } else if (baseline.recovered) saveState();
  } catch (error) {
    if (request.signal.aborted) return;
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
    selectLocation(adventure.tiles.get(selectedTile)?.floorId === activeFloor ? selectedTile : undefined, undefined);
  } else {
    updateInspector();
    updateMap();
  }
  setMoving(undefined);
});
function refreshSelection() {
  if (selectedId && !session.marker(selectedId)) selectedId = undefined;
  if (selectedId) {
    selectedTile = session.positionOf(selectedId);
    selectFloor(adventure.tiles.get(selectedTile).floorId);
  }
  setMoving(undefined);
  updateInspector();
  updateMap();
}

function stepHistory(action, success) {
  if (!session[action]()) return;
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
  const openingStarted = session.beginOpening();
  if (changed || openingStarted) saveState("Adventure restarted");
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
