import { markerPortrait, readAdventure, trapFields, webURL } from "./adventure.js?v=egress-markers";
import { checkWandering } from "./rules.js?v=dungeon-flags";
import { Session } from "./session.js?v=marker-image-choice";
import { bindSessionRecap } from "./recap.js";
import { MapView } from "./map-view.js?v=egress-markers";
import { MarkerEditor } from "./marker-editor.js?v=available-marker-art";
import { Inspector } from "./inspector.js?v=egress-markers";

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
let saveBaseline;
let pendingSave;
const mapView = new MapView(ui.map, {
  onSelect(id, markerId) {
    if (!ui["tile-actions"].open) actOnTile(id, markerId);
  },
  onActions: showTileActions
});

const markerEditor = new MarkerEditor(
  ui["marker-editor"], saveMarker, type => adventure.markerImages.get(type)?.image
);
const inspector = new Inspector(ui.inspector, {
  onInspect(id) {
    inspectMarker(selectedTile, id);
  },
  onSelect(id) {
    const tile = session.positionOf(id);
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
  mapView.render({ revealed, shadows, markersByTile, selectedTile, playerView });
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
  const entity = session.marker(selectedId);
  const entities = session.markers();
  const showTileMarkers = tile && !playerView;
  renderEntryTrapAlert();
  inspector.render({
    tile,
    fog: !tile && selectedTile && session.shadowTiles().has(selectedTile),
    secretExits: revealedEntrances(tile),
    entity,
    entities,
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
    addAction("Check for wandering monsters", () => openWanderingCheck(id));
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

ui["wandering-form"].addEventListener("submit", event => {
  event.preventDefault();
  const chance = ui["wandering-chance"].valueAsNumber;
  if (!ui["wandering-form"].reportValidity()) return;
  const floor = adventure.floors.get(adventure.tiles.get(wanderingTile).floorId);
  const { roll, hit, result, suggestionRoll, suggestion } = checkWandering(floor.wanderingMonsters, chance);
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
});
ui["close-wandering"].addEventListener("click", () => ui["wandering-dialog"].close());
ui["place-wandering"].addEventListener("click", () => {
  if (!wanderingEncounter) return;
  ui["wandering-dialog"].close();
  markerEditor.open(wanderingTile, {
    type: "monster",
    name: wanderingEncounter.name,
    description: wanderingEncounter.description,
    image: wanderingEncounter.image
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
  for (const id of ["session-recap", "tile-actions", "wandering-dialog", "marker-editor"]) {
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
    if (baseline.recovered) saveState();
  } catch (error) {
    if (request.signal.aborted) return;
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
