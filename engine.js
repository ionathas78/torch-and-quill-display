const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map(element => [element.id, element])
);
const defaultManifest = "./adventures/lantern-keep/adventure.json";
const marker = {
  token: { label: "Token", icon: "●" },
  party: { label: "Party", icon: "●" },
  pc: { label: "PC", icon: "♙" },
  npc: { label: "NPC", icon: "♟" },
  monster: { label: "Monster", icon: "✦" },
  flag: { label: "Flag", icon: "⚑" },
  pin: { label: "Pin", icon: "◆" },
  sticker: { label: "Sticker", icon: "★" }
};
const markerTypes = Object.keys(marker).filter(type => type !== "token");
let adventure;
let state;
let storageKey;
let selectedId;
let selectedTile;
let activeFloor;
let playerView = false;
let movingId;
let placingOn;
let history = [];
let redoHistory = [];
let tileButtons = [];
let pendingLoad;
let suppressLongPressClick = false;

function webURL(input, base) {
  const url = new URL(input, base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS URL without embedded credentials.");
  }
  return url;
}

function validId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value);
}

function namedRecord(record) {
  return record && validId(record.id) && typeof record.name === "string" && record.name.trim();
}

function overlaps([x, y, width, height], [otherX, otherY, otherWidth, otherHeight]) {
  return x < otherX + otherWidth && otherX < x + width &&
    y < otherY + otherHeight && otherY < y + height;
}

function shareEdge([x, y, width, height], [otherX, otherY, otherWidth, otherHeight]) {
  const equal = (a, b) => Math.abs(a - b) < 1e-9;
  const shareVertical = equal(x + width, otherX) || equal(otherX + otherWidth, x);
  const shareHorizontal = equal(y + height, otherY) || equal(otherY + otherHeight, y);
  return (shareVertical && y < otherY + otherHeight && otherY < y + height) ||
    (shareHorizontal && x < otherX + otherWidth && otherX < x + width);
}

function readAdventure(data, url) {
  if (data?.version !== 2) throw new Error("Use a version 2 tile adventure manifest.");
  if (!validId(data.id) || typeof data.title !== "string" || !data.title.trim() ||
      !Array.isArray(data.floors) || !data.floors.length ||
      !Array.isArray(data.entities ?? [])) {
    throw new Error("Invalid adventure manifest.");
  }

  const floors = new Map();
  const tiles = new Map();
  for (const floor of data.floors) {
    if (!namedRecord(floor) || floors.has(floor.id) ||
        !Array.isArray(floor.size) || floor.size.length !== 2 ||
        !floor.size.every(value => Number.isFinite(value) && value > 0) ||
        !Array.isArray(floor.tiles) || !floor.tiles.length) {
      throw new Error("Invalid dungeon floor.");
    }
    const floorTiles = [];
    for (const tile of floor.tiles) {
      if (!namedRecord(tile) || tiles.has(tile.id) ||
          !["room", "corridor"].includes(tile.kind) ||
          !Array.isArray(tile.bounds) || tile.bounds.length !== 4 ||
          !tile.bounds.every(Number.isFinite)) {
        throw new Error("Invalid dungeon tile.");
      }
      const [x, y, width, height] = tile.bounds;
      if (x < 0 || y < 0 || width <= 0 || height <= 0 ||
          x + width > floor.size[0] || y + height > floor.size[1] ||
          floorTiles.some(other => overlaps(tile.bounds, other.bounds))) {
        throw new Error(`Tile "${tile.name}" overlaps another tile or extends beyond its floor.`);
      }
      if ((tile.description !== undefined && (typeof tile.description !== "string" || !tile.description.trim())) ||
          (tile.links !== undefined && (!Array.isArray(tile.links) || !tile.links.every(validId)))) {
        throw new Error("Invalid tile description or links.");
      }
      const image = tile.image ?? (tile.kind === "corridor" ? floor.corridorImage ?? data.corridorImage : undefined);
      if (image !== undefined && (typeof image !== "string" || !image.trim())) {
        throw new Error("Invalid location image.");
      }
      const record = {
        ...tile,
        floorId: floor.id,
        description: tile.description ?? (tile.kind === "corridor" ? "A stone corridor." : "A room in the dungeon."),
        image: image ? webURL(image, url).href : null
      };
      tiles.set(record.id, record);
      floorTiles.push(record);
    }
    if (floor.ingress !== undefined && !floorTiles.some(tile => tile.id === floor.ingress)) {
      throw new Error(`Ingress for "${floor.name}" must name a tile on that floor.`);
    }
    const ingress = floor.ingress ?? floorTiles.find(tile => tile.revealed === true)?.id ?? floorTiles[0].id;
    floors.set(floor.id, { ...floor, ingress, tiles: floorTiles });
  }

  const neighbors = new Map([...tiles.keys()].map(id => [id, new Set()]));
  function connect(a, b) {
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
  }
  for (const floor of floors.values()) {
    for (const [index, tile] of floor.tiles.entries()) {
      for (const other of floor.tiles.slice(index + 1)) {
        if (shareEdge(tile.bounds, other.bounds)) connect(tile.id, other.id);
      }
      for (const id of tile.links ?? []) {
        if (!tiles.has(id) || id === tile.id) throw new Error(`Invalid link from "${tile.name}".`);
        connect(tile.id, id);
      }
    }
  }

  const entities = new Map();
  for (const entity of data.entities ?? []) {
    if (!namedRecord(entity) || entities.has(entity.id) ||
        typeof entity.description !== "string" || !Object.hasOwn(marker, entity.type) ||
        !tiles.has(entity.tile) || (entity.image !== undefined && typeof entity.image !== "string") ||
        (entity.fixed !== undefined && typeof entity.fixed !== "boolean")) {
      throw new Error("Invalid map entity or unknown starting tile.");
    }
    entities.set(entity.id, { ...entity, image: entity.image ? webURL(entity.image, url).href : null });
  }
  const defaultRevealed = data.floors.flatMap((floor, index) => {
    if (floor.ingress !== undefined) return index === 0 ? [floor.ingress] : [];
    const authored = floors.get(floor.id).tiles.filter(tile => tile.revealed === true).map(tile => tile.id);
    return index === 0 && !authored.length ? [floors.get(floor.id).ingress] : authored;
  });
  return { id: data.id, title: data.title, floors, tiles, neighbors, entities, defaultRevealed, migrateGridSave: data.migrateGridSave === true };
}

function initialState() {
  const entities = [...adventure.entities.values()];
  return {
    revealed: [...adventure.defaultRevealed],
    addedMarkers: [],
    removedMarkers: [],
    positions: Object.fromEntries(entities.map(entity => [entity.id, entity.tile])),
    notes: Object.fromEntries(entities.map(entity => [entity.id, ""]))
  };
}

function legacyTile(key) {
  if (typeof key !== "string" || !/^\d+,\d+$/.test(key)) return undefined;
  const [x, y] = key.split(",").map(Number);
  const ground = adventure.floors.values().next().value;
  return ground.tiles.find(({ bounds: [left, top, width, height] }) =>
    x >= left && x < left + width && y >= top && y < top + height
  )?.id;
}

function restoreState(manifestURL) {
  const fresh = initialState();
  let saved;
  let legacy = false;
  try {
    saved = JSON.parse(localStorage.getItem(storageKey));
    if (!saved && adventure.migrateGridSave) {
      saved = JSON.parse(localStorage.getItem(`torch-and-quill:v1:${JSON.stringify([manifestURL, adventure.id])}`));
      legacy = Boolean(saved);
    }
  } catch {
    return fresh;
  }
  if (!saved) return fresh;
  if (Array.isArray(saved.revealed)) {
    const revealed = legacy ? saved.revealed.map(legacyTile) : saved.revealed;
    fresh.revealed = [...new Set(revealed.filter(id => adventure.tiles.has(id)))];
  }
  const occupiedIds = new Set(adventure.entities.keys());
  if (Array.isArray(saved.addedMarkers)) {
    for (const entity of saved.addedMarkers) {
      if (!namedRecord(entity) || occupiedIds.has(entity.id) || !markerTypes.includes(entity.type) ||
          !adventure.tiles.has(saved.positions?.[entity.id]) || typeof entity.description !== "string") continue;
      let image = null;
      if (typeof entity.image === "string" && entity.image) {
        try {
          image = webURL(entity.image, manifestURL).href;
        } catch {
          // Keep the marker when its saved image URL is unusable.
        }
      }
      occupiedIds.add(entity.id);
      fresh.addedMarkers.push({ id: entity.id, name: entity.name, type: entity.type, description: entity.description, image });
    }
  }
  if (Array.isArray(saved.removedMarkers)) {
    fresh.removedMarkers = [...new Set(saved.removedMarkers.filter(id => occupiedIds.has(id) && !adventure.entities.get(id)?.fixed))];
  }
  for (const id of occupiedIds) {
    const oldPosition = saved.positions?.[id];
    const tile = legacy && Array.isArray(oldPosition) ? legacyTile(oldPosition.join(",")) : oldPosition;
    if (adventure.tiles.has(tile) && !adventure.entities.get(id)?.fixed) fresh.positions[id] = tile;
    fresh.notes[id] = typeof saved.notes?.[id] === "string" ? saved.notes[id] : "";
  }
  return fresh;
}

function sessionMarkers() {
  const removed = new Set(state.removedMarkers);
  return [...adventure.entities.values(), ...state.addedMarkers].filter(entity => !removed.has(entity.id));
}

function sessionMarker(id) {
  if (state.removedMarkers.includes(id)) return undefined;
  return adventure.entities.get(id) ?? state.addedMarkers.find(entity => entity.id === id);
}

function saveState(message = "Saved on this device") {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    ui.status.textContent = message;
  } catch {
    ui.status.textContent = "Browser storage unavailable. Changes are held in this tab.";
  }
  ui.undo.disabled = history.length === 0;
  ui.redo.disabled = redoHistory.length === 0;
}

function recordChange() {
  redoHistory = [];
  notesEditing = false;
  history.push(structuredClone(state));
  if (history.length > 100) history.shift();
}

function shadowTiles(revealed) {
  const shadows = new Set([...adventure.floors.values()].map(floor => floor.ingress));
  const exploredFloors = new Set([...revealed].map(id => adventure.tiles.get(id).floorId));
  for (const id of revealed) {
    for (const neighbor of adventure.neighbors.get(id)) {
      if (!revealed.has(neighbor) && exploredFloors.has(adventure.tiles.get(neighbor).floorId)) {
        shadows.add(neighbor);
      }
    }
  }
  return shadows;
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
  const revealed = new Set(state.revealed);
  const shadows = shadowTiles(revealed);
  const markersByTile = new Map();
  if (!playerView) {
    for (const entity of sessionMarkers()) {
      const location = state.positions[entity.id];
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

function updateLocation() {
  const tile = state.revealed.includes(selectedTile) ? adventure.tiles.get(selectedTile) : undefined;
  const art = ui["location-art"];
  const fog = !tile && selectedTile && shadowTiles(new Set(state.revealed)).has(selectedTile);
  ui.location.hidden = !tile && !fog;
  ui.location.textContent = tile?.name ?? (fog ? "Fog" : "");
  ui["location-description"].textContent = tile?.description ??
    (fog ? "This location has not been explored." : "Select a location on the map.");
  art.hidden = !tile?.image;
  if (tile?.image) {
    art.alt = tile.imageAlt || tile.name;
    if (art.src !== tile.image) art.src = tile.image;
  } else {
    art.removeAttribute("src");
  }
}

function updateTileMarkers(entities) {
  const visible = !playerView && state.revealed.includes(selectedTile);
  const occupants = visible ? entities.filter(entity => state.positions[entity.id] === selectedTile) : [];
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

function updateDetails() {
  updateLocation();
  const entity = sessionMarker(selectedId);
  const entities = sessionMarkers();
  updateTileMarkers(entities);
  const options = new Option("Choose a marker", "");
  options.disabled = true;
  ui.entity.replaceChildren(options, ...entities.map(item =>
    new Option(item.name, item.id)
  ));
  ui.entity.disabled = entities.length === 0;
  ui["marker-category"].hidden = !entity;
  ui["marker-category"].textContent = entity?.fixed ? "Fixed landmark" : entity ? marker[entity.type].label : "";
  ui.notes.disabled = !entity;
  ui.entity.value = entity?.id ?? "";
  ui.description.textContent = entity?.description ?? "";
  ui.notes.value = entity ? state.notes[entity.id] : "";
  ui.portrait.hidden = !entity?.image;
  if (entity?.image) {
    ui.portrait.alt = entity.imageAlt || entity.name;
    if (ui.portrait.src !== entity.image) ui.portrait.src = entity.image;
  } else {
    ui.portrait.removeAttribute("src");
  }
}

function setMoving(id) {
  if (id && sessionMarker(id)?.fixed) return;
  movingId = id;
  ui["cancel-move"].hidden = !id;
  if (playerView) {
    ui.hint.textContent = "Select an explored location.";
  } else if (id) {
    ui.hint.textContent = `Moving ${sessionMarker(id).name}. Choose an explored destination.`;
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
  recordChange();
  state.revealed = reveal ? [...state.revealed, id] : state.revealed.filter(tile => tile !== id);
  saveState();
  selectLocation(id, undefined);
}

function actOnTile(id, clickedEntity) {
  const explored = state.revealed.includes(id);
  if (playerView) {
    if (explored) selectLocation(id, undefined);
    return;
  }
  if (movingId && explored) {
    const moving = movingId;
    setMoving(undefined);
    if (state.positions[moving] !== id) {
      recordChange();
      state.positions[moving] = id;
      saveState();
    }
    selectLocation(id, moving);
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
  const explored = state.revealed.includes(id);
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
    for (const entity of sessionMarkers()) {
      if (state.positions[entity.id] !== id || (clickedEntity && clickedEntity !== entity.id)) continue;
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

function openMarkerEditor(tile) {
  placingOn = tile;
  ui["marker-form"].reset();
  ui["marker-name"].setCustomValidity("");
  ui["marker-image"].setCustomValidity("");
  ui["marker-editor"].showModal();
}

function removeMarker(id, tile) {
  if (sessionMarker(id)?.fixed) return;
  recordChange();
  if (movingId === id) setMoving(undefined);
  if (adventure.entities.has(id)) {
    state.removedMarkers.push(id);
  } else {
    state.addedMarkers = state.addedMarkers.filter(entity => entity.id !== id);
  }
  delete state.positions[id];
  delete state.notes[id];
  saveState("Marker removed");
  selectLocation(tile, undefined);
}

ui["marker-type"].replaceChildren(...markerTypes.map(type => new Option(marker[type].label, type)));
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
  const id = `session-${crypto.randomUUID()}`;
  const type = ui["marker-type"].value;
  const description = ui["marker-description"].value.trim();
  recordChange();
  state.addedMarkers.push({ id, name, type, description, image });
  state.positions[id] = placingOn;
  state.notes[id] = "";
  ui["marker-editor"].close();
  saveState("Marker added");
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

    adventure = next;
    storageKey = `torch-and-quill:v2:${JSON.stringify([manifestURL.href, adventure.id])}`;
    state = restoreState(manifestURL.href);
    history = [];
    redoHistory = [];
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
    ui.undo.disabled = true;
    ui.redo.disabled = true;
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
    updateMap();
    updateTileMarkers(sessionMarkers());
  }
  setMoving(undefined);
});
ui.entity.addEventListener("change", () => {
  const id = ui.entity.value;
  const tile = state.positions[id];
  selectFloor(adventure.tiles.get(tile).floorId);
  selectLocation(tile, id);
});
ui.portrait.addEventListener("error", () => { ui.portrait.hidden = true; });
ui["location-art"].addEventListener("error", () => { ui["location-art"].hidden = true; });

let notesEditing = false;
ui.notes.addEventListener("blur", () => { notesEditing = false; });
ui.notes.addEventListener("input", () => {
  if (!selectedId || ui.notes.value === state.notes[selectedId]) return;
  if (!notesEditing) recordChange();
  notesEditing = true;
  state.notes[selectedId] = ui.notes.value;
  saveState();
});
function refreshSelection() {
  if (selectedId && !sessionMarker(selectedId)) selectedId = undefined;
  if (selectedId) {
    selectedTile = state.positions[selectedId];
    selectFloor(adventure.tiles.get(selectedTile).floorId);
  }
  setMoving(undefined);
  updateDetails();
  updateMap();
}

function restoreHistory(from, to, message) {
  if (!from.length) return;
  to.push(state);
  state = from.pop();
  notesEditing = false;
  refreshSelection();
  saveState(message);
}

ui.undo.addEventListener("click", () => restoreHistory(history, redoHistory, "Change undone"));
ui.redo.addEventListener("click", () => restoreHistory(redoHistory, history, "Change redone"));
ui["restore-fog"].addEventListener("click", () => {
  recordChange();
  state.revealed = [...adventure.defaultRevealed];
  refreshSelection();
  saveState("Fog restored");
});

ui["clear-markers"].addEventListener("click", () => {
  const movable = sessionMarkers().filter(entity => !entity.fixed);
  if (!movable.length || !confirm("Clear all movable tokens, flags, pins, and stickers?")) return;
  recordChange();
  state.removedMarkers.push(...movable.map(entity => entity.id));
  refreshSelection();
  saveState("Tokens and flags cleared");
});

ui["reset-notes"].addEventListener("click", () => {
  if (!Object.values(state.notes).some(Boolean) || !confirm("Erase all GM notes for this adventure?")) return;
  recordChange();
  state.notes = Object.fromEntries(Object.keys(state.notes).map(id => [id, ""]));
  refreshSelection();
  saveState("GM notes reset");
});

const requestedManifest = new URLSearchParams(location.search).get("adventure")?.trim();
ui.source.value = requestedManifest || defaultManifest;
loadAdventure(ui.source.value);
