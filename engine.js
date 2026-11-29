import { marker, markerTypes, readAdventure, trapFields, trapStates, webURL } from "./adventure.js";
import { checkWandering } from "./rules.js";
import { Session } from "./session.js?v=session-recap";
import { bindSessionRecap } from "./recap.js";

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
let placingOn;
let editingMarkerId;
let tileButtons = [];
let pendingLoad;
let suppressLongPressClick = false;

function updateHistoryControls() {
  ui.undo.disabled = !session.canUndo;
  ui.redo.disabled = !session.canRedo;
}

function saveState(message = "Saved on this device") {
  try {
    localStorage.setItem(session.storageKey, session.serialize());
    ui.status.textContent = message;
  } catch {
    ui.status.textContent = "Could not save to browser storage. Your latest changes are held in this tab.";
  }
  updateHistoryControls();
}

function fitTileName(label, fullName) {
  label.textContent = fullName;
  if (label.scrollWidth > label.clientWidth) {
    label.textContent = fullName.split(/[\s-]+/u).map(word => [...word][0]).join("");
  }
}

function fitMapLabels() {
  for (const { button, tile } of tileButtons) {
    const label = button.querySelector(".tile-name");
    if (label) fitTileName(label, tile.name);
  }
}

new ResizeObserver(fitMapLabels).observe(ui.map);
window.addEventListener("resize", fitMapLabels);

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
  for (const { button, tile } of tileButtons) {
    const explored = revealed.has(tile.id);
    button.hidden = !explored && !shadows.has(tile.id);
    button.disabled = !explored && playerView;
    button.className = `tile ${explored ? tile.kind : "shadow"}${tile.id === selectedTile ? " active" : ""}`;
    if (!explored) {
      button.setAttribute("aria-label", "Fog");
      button.textContent = button.hidden ? "" : "Fog";
      continue;
    }
    const entities = markersByTile.get(tile.id) ?? [];
    button.setAttribute("aria-label", [tile.name, ...entities.map(entity => entity.name)].join(" · "));
    const name = document.createElement("span");
    name.className = "tile-name";
    name.title = tile.name;
    const badges = document.createElement("span");
    badges.className = "markers";
    for (const entity of entities) {
      const badge = document.createElement("span");
      badge.className = `marker ${entity.type}`;
      badge.dataset.entity = entity.id;
      badge.title = entity.name;
      badge.textContent = marker[entity.type].icon;
      badges.append(badge);
    }
    button.replaceChildren(name, badges);
    fitTileName(name, tile.name);
  }
}

function updateSecretExits(tile) {
  const list = ui["secret-exit-list"];
  list.replaceChildren();
  if (tile) {
    for (const { secret, path } of session.discoveredRoutes()) {
      const exit = path.at(-1);
      const reachedExit = path.length === 2 || session.isExplored(path.at(-2));
      if (tile.id !== path[0] && !(tile.id === exit && reachedExit)) continue;
      const item = document.createElement("li");
      item.textContent = secret.name;
      list.append(item);
    }
  }
  ui["secret-exits"].hidden = !list.childElementCount;
}

function updateImageVisibility(image) {
  image.hidden = !image.complete || image.naturalWidth === 0;
}

function showInspectorImage(element, image, alt) {
  element.alt = image ? alt : "";
  if (!image) {
    element.hidden = true;
    element.removeAttribute("src");
    return;
  }
  if (element.getAttribute("src") !== image) element.src = image;
  updateImageVisibility(element);
}

function updateLocation() {
  const tile = session.isExplored(selectedTile) ? adventure.tiles.get(selectedTile) : undefined;
  updateSecretExits(tile);
  const art = ui["location-art"];
  const fog = !tile && selectedTile && session.shadowTiles().has(selectedTile);
  ui.location.hidden = !tile && !fog;
  ui.location.textContent = tile?.name ?? (fog ? "Fog" : "");
  ui["location-description"].textContent = tile?.description ??
    (fog ? "This location has not been explored." : "Select a location on the map.");
  showInspectorImage(art, tile?.image, tile?.imageAlt || tile?.name);
}

function updateTileMarkers(entities) {
  const visible = !playerView && session.isExplored(selectedTile);
  const occupants = visible ? entities.filter(entity => entity.type !== "trap" && session.positionOf(entity.id) === selectedTile) : [];
  const list = ui["tile-marker-list"];
  list.replaceChildren();
  ui["tile-markers"].hidden = occupants.length === 0;
  for (const entity of occupants) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = entity.name;
    button.addEventListener("click", () => {
      inspectMarker(selectedTile, entity.id);
    });
    item.append(button);
    if (entity.description) {
      const description = document.createElement("p");
      description.textContent = entity.description;
      item.append(description);
    }
    list.append(item);
  }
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
  tileButtons.find(({ tile }) => tile.id === selectedTile)?.button.focus({ preventScroll: true });
});

function showEntryTrapAlert(traps) {
  renderEntryTrapAlert(traps.map(trap => {
    const trigger = trapFields(trap).trigger || trap.description;
    return trigger ? `${trap.name} — ${trigger}` : trap.name;
  }));
}

function updateTrapNotice(entities) {
  const tile = selectedTile;
  const traps = !playerView && session.isExplored(tile) ? session.trapsAt(tile, entities) : [];
  ui["tile-trap-list"].replaceChildren(...traps.map(trap => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = trap.name;
    button.addEventListener("click", () => inspectMarker(tile, trap.id));
    item.append(button);
    return item;
  }));
  ui["tile-traps"].hidden = !traps.length;
}

function updateInspectedTrap(entity) {
  const trap = entity?.type === "trap" ? trapFields(entity) : undefined;
  ui["trap-details"].hidden = !trap;
  ui["inspected-trap-state"].textContent = trap ? trapStates[trap.trapState] : "";
  ui["inspected-trigger-row"].hidden = !trap?.trigger;
  ui["inspected-trap-trigger"].textContent = trap?.trigger ?? "";
}

function updateAdventureNotes(entity) {
  const tile = session.isExplored(selectedTile) ? adventure.tiles.get(selectedTile) : undefined;
  const records = playerView ? [] : [tile, entity].filter(record => record?.gmNotes?.trim());
  const entries = ui["adventure-note-entries"];
  entries.replaceChildren();
  for (const record of records) {
    const heading = document.createElement("h5");
    heading.textContent = record.name;
    const text = document.createElement("p");
    text.textContent = record.gmNotes;
    entries.append(heading, text);
  }
  ui["adventure-notes"].hidden = !records.length;
}

function updateDetails() {
  updateLocation();
  const entity = session.marker(selectedId);
  const entities = session.markers();
  renderEntryTrapAlert();
  updateTrapNotice(entities);
  updateAdventureNotes(entity);
  updateInspectedTrap(entity);
  updateTileMarkers(entities);
  const options = new Option("Choose a marker", "");
  options.disabled = true;
  ui.entity.replaceChildren(options, ...entities.map(item =>
    new Option(item.name, item.id)
  ));
  ui.entity.disabled = entities.length === 0;
  ui["marker-category"].hidden = !entity;
  ui["marker-category"].textContent = entity?.fixed && entity.type !== "room" ? "Fixed landmark" : entity ? marker[entity.type].label : "";
  ui["edit-marker"].hidden = !entity || Boolean(entity.fixed);
  ui.notes.disabled = !entity;
  ui.entity.value = entity?.id ?? "";
  ui.description.textContent = entity?.description ?? "";
  ui.notes.value = entity ? session.noteFor(entity.id) : "";
  const defaultArt = adventure.markerImages.get(entity?.type);
  const image = entity?.image ?? defaultArt?.image;
  const alt = entity?.imageAlt || (!entity?.image && defaultArt?.imageAlt) || entity?.name;
  showInspectorImage(ui.portrait, image, alt);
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
  updateDetails();
  updateMap();
}

function inspectMarker(tile, id) {
  selectLocation(tile, id);
  ui["detail-title"].focus();
}

function selectFloor(id) {
  activeFloor = id;
  ui.floor.value = id;
  buildMap();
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

  addAction("Add marker", () => openMarkerEditor(id));
  addAction(explored ? "Conceal tile" : "Reveal tile", () => changeExploration(id, !explored));
  if (explored) {
    addAction("Check for wandering monsters", () => openWanderingCheck(id));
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
  openMarkerEditor(wanderingTile);
  ui["marker-type"].value = "monster";
  ui["marker-name"].value = wanderingEncounter.name;
  ui["marker-description"].value = wanderingEncounter.description;
});

function openMarkerEditor(tile, entity) {
  placingOn = tile;
  editingMarkerId = entity?.id;
  ui["marker-editor-title"].textContent = entity ? "Edit marker" : "Add marker";
  ui["save-marker"].textContent = entity ? "Save changes" : "Add marker";
  const types = entity?.type === "token" ? ["token", ...markerTypes] : markerTypes;
  ui["marker-type"].replaceChildren(...types.map(type => new Option(marker[type].label, type)));
  ui["marker-type"].value = entity?.type ?? markerTypes[0];
  ui["marker-name"].value = entity?.name ?? "";
  ui["marker-description"].value = entity?.description ?? "";
  ui["marker-image"].value = entity?.image ?? "";
  ui["trap-trigger"].value = entity?.trigger ?? "";
  ui["trap-state"].value = entity?.trapState ?? "armed";
  updateTrapFields();
  ui["marker-name"].setCustomValidity("");
  ui["marker-image"].setCustomValidity("");
  ui["marker-editor"].showModal();
}

function removeMarker(id, tile) {
  if (!session.removeMarker(id)) return;
  if (movingId === id) setMoving(undefined);
  saveState("Marker removed");
  selectLocation(tile, undefined);
}

function updateTrapFields() {
  ui["trap-fields"].hidden = ui["marker-type"].value !== "trap";
}

ui["marker-type"].addEventListener("change", updateTrapFields);
ui["edit-marker"].addEventListener("click", () => {
  const entity = session.marker(selectedId);
  if (entity && !entity.fixed) openMarkerEditor(session.positionOf(entity.id), entity);
});
ui["cancel-marker"].addEventListener("click", () => ui["marker-editor"].close());
for (const field of [ui["marker-name"], ui["marker-image"]]) {
  field.addEventListener("input", () => field.setCustomValidity(""));
}
ui["marker-form"].addEventListener("submit", event => {
  event.preventDefault();
  const name = ui["marker-name"].value.trim();
  if (!name) {
    ui["marker-name"].setCustomValidity("Enter a name for this marker.");
    ui["marker-name"].reportValidity();
    return;
  }
  let image = null;
  if (ui["marker-image"].value.trim()) {
    try {
      image = webURL(ui["marker-image"].value.trim()).href;
    } catch (error) {
      ui["marker-image"].setCustomValidity(error.message);
      ui["marker-image"].reportValidity();
      return;
    }
  }
  const type = ui["marker-type"].value;
  const description = ui["marker-description"].value.trim();
  const details = {
    name, type, description, image,
    ...trapFields({ type, trigger: ui["trap-trigger"].value.trim(), trapState: ui["trap-state"].value })
  };
  if (editingMarkerId) {
    if (session.editMarker(editingMarkerId, details)) saveState("Marker updated");
    ui["marker-editor"].close();
    selectLocation(placingOn, editingMarkerId);
    return;
  }
  const id = `session-${crypto.randomUUID()}`;
  const entity = { id, ...details };
  if (session.addMarker(entity, placingOn)) saveState("Marker added");
  ui["marker-editor"].close();
  selectLocation(placingOn, id);
});

// A long press can open the dialog beneath the finger before the touch ends.
document.addEventListener("pointerdown", () => { suppressLongPressClick = false; }, true);
document.addEventListener("click", event => {
  if (!suppressLongPressClick || !event.detail) return;
  suppressLongPressClick = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

function bindTileActions(button, id) {
  let press;
  let timer;
  const clickedMarker = event => event.target.closest("[data-entity]")?.dataset.entity;

  function cancelPress() {
    clearTimeout(timer);
    press = undefined;
  }

  button.addEventListener("click", event => {
    if (ui["tile-actions"].open) return;
    actOnTile(id, clickedMarker(event));
  });
  button.addEventListener("contextmenu", event => {
    if (playerView) return;
    event.preventDefault();
    if (press || event.pointerType === "touch") suppressLongPressClick = true;
    cancelPress();
    showTileActions(id, clickedMarker(event));
  });
  button.addEventListener("keydown", event => {
    if (playerView || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
    event.preventDefault();
    showTileActions(id);
  });
  button.addEventListener("pointerdown", event => {
    if (playerView || event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, id: event.pointerId };
    const entity = clickedMarker(event);
    timer = setTimeout(() => {
      suppressLongPressClick = true;
      cancelPress();
      showTileActions(id, entity);
    }, 500);
  });
  button.addEventListener("pointermove", event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      cancelPress();
    }
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(type, cancelPress);
  }
}

function buildMap() {
  const floor = adventure.floors.get(activeFloor);
  const [floorWidth, floorHeight] = floor.size;
  const fragment = document.createDocumentFragment();
  ui.map.style.setProperty("--map-ratio", `${floorWidth} / ${floorHeight}`);
  tileButtons = floor.tiles.map(tile => {
    const [x, y, width, height] = tile.bounds;
    const button = document.createElement("button");
    button.type = "button";
    button.style.setProperty("--tile-x", `${100 * x / floorWidth}%`);
    button.style.setProperty("--tile-y", `${100 * y / floorHeight}%`);
    button.style.setProperty("--tile-width", `${100 * width / floorWidth}%`);
    button.style.setProperty("--tile-height", `${100 * height / floorHeight}%`);
    bindTileActions(button, tile.id);
    fragment.append(button);
    return { button, tile };
  });
  ui.map.replaceChildren(fragment);
}

async function loadAdventure(input) {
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
    if (request.signal.aborted) return;

    const nextSession = new Session(next, manifestURL.href, key => localStorage.getItem(key));
    adventure = next;
    session = nextSession;
    const entryFloor = adventure.floors.values().next().value;
    selectedId = undefined;
    selectedTile = entryFloor.ingress;
    ui.title.textContent = adventure.title;
    ui.floor.replaceChildren(...Array.from(adventure.floors.values(), floor => new Option(floor.name, floor.id)));
    selectFloor(entryFloor.id);
    setMoving(undefined);
    updateDetails();
    ui.workspace.hidden = false;
    ui.view.hidden = false;
    updateHistoryControls();
    ui.status.textContent = "Adventure ready";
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
  loadAdventure(ui.source.value.trim());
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
    updateDetails();
    updateMap();
  }
  setMoving(undefined);
});
ui.entity.addEventListener("change", () => {
  const id = ui.entity.value;
  const tile = session.positionOf(id);
  selectFloor(adventure.tiles.get(tile).floorId);
  selectLocation(tile, id);
});
for (const image of [ui.portrait, ui["location-art"]]) {
  image.addEventListener("load", () => updateImageVisibility(image));
  image.addEventListener("error", () => updateImageVisibility(image));
}

ui.notes.addEventListener("blur", () => session?.finishEditingNote());
ui.notes.addEventListener("input", () => {
  if (session.editNote(selectedId, ui.notes.value)) saveState();
});

function refreshSelection() {
  if (selectedId && !session.marker(selectedId)) selectedId = undefined;
  if (selectedId) {
    selectedTile = session.positionOf(selectedId);
    selectFloor(adventure.tiles.get(selectedTile).floorId);
  }
  setMoving(undefined);
  updateDetails();
  updateMap();
}

ui.undo.addEventListener("click", () => {
  if (!session.undo()) return;
  refreshSelection();
  saveState("Change undone");
});

ui.redo.addEventListener("click", () => {
  if (!session.redo()) return;
  refreshSelection();
  saveState("Change redone");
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
