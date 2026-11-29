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
  sticker: { label: "Sticker", icon: "★" },
  trap: { label: "Trap", icon: "⚠" },
  room: { label: "Room", icon: "▣" }
};
const trapStates = { armed: "Armed", disarmed: "Disarmed", sprung: "Sprung" };
const markerTypes = Object.keys(marker).filter(type => type !== "token" && type !== "room");
let adventure;
let state;
let storageKey;
let selectedId;
let selectedTile;
let activeFloor;
let playerView = false;
let movingId;
let placingOn;
let editingMarkerId;
let changeLog = [];
let cursor = 0;
let editingNote;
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

function readImage(image, url) {
  if (image === undefined) return null;
  if (typeof image !== "string" || !image.trim()) {
    throw new Error("An adventure image must be a nonempty URL or file path.");
  }
  return webURL(image, url).href;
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

function readWanderingMonsters(config, floorName) {
  if (config === undefined) return undefined;
  const chance = config?.chance;
  const table = config?.table ?? [];
  if (!Number.isInteger(chance) || chance < 0 || chance > 100 || !Array.isArray(table)) {
    throw new Error(`Invalid wandering monster chance or table for "${floorName}".`);
  }
  let totalWeight = 0;
  const entries = table.map(entry => {
    const weight = entry?.weight ?? 1;
    if (typeof entry?.name !== "string" || !entry.name.trim() || !Number.isSafeInteger(weight) || weight < 1 ||
        (entry.description !== undefined && typeof entry.description !== "string") ||
        (entry.noEncounter !== undefined && typeof entry.noEncounter !== "boolean")) {
      throw new Error(`Invalid wandering monster entry for "${floorName}".`);
    }
    totalWeight += weight;
    return { name: entry.name, description: entry.description ?? "", noEncounter: entry.noEncounter === true, weight };
  });
  if (!Number.isSafeInteger(totalWeight)) throw new Error(`Wandering monster weights are too large for "${floorName}".`);
  return { chance, entries, totalWeight };
}

function readAdventure(data, url) {
  if (data?.version !== 2) throw new Error("Use a version 2 tile adventure manifest.");
  if (!validId(data.id) || typeof data.title !== "string" || !data.title.trim() ||
      !Array.isArray(data.floors) || !data.floors.length ||
      !Array.isArray(data.entities ?? []) || !Array.isArray(data.secrets ?? [])) {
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
          (tile.links !== undefined && (!Array.isArray(tile.links) || !tile.links.every(validId))) ||
          (tile.gmNotes !== undefined && typeof tile.gmNotes !== "string")) {
        throw new Error("Invalid tile description, GM notes, or links.");
      }
      const image = tile.image ?? (tile.kind === "corridor" ? floor.corridorImage ?? data.corridorImage : undefined);
      const record = {
        ...tile,
        floorId: floor.id,
        description: tile.description ?? (tile.kind === "corridor" ? "A stone corridor." : "A room in the dungeon."),
        image: readImage(image, url)
      };
      tiles.set(record.id, record);
      floorTiles.push(record);
    }
    if (floor.ingress !== undefined && !floorTiles.some(tile => tile.id === floor.ingress)) {
      throw new Error(`Ingress for "${floor.name}" must name a tile on that floor.`);
    }
    const ingress = floor.ingress ?? floorTiles.find(tile => tile.revealed === true)?.id ?? floorTiles[0].id;
    floors.set(floor.id, {
      ...floor, ingress, tiles: floorTiles,
      wanderingMonsters: readWanderingMonsters(floor.wanderingMonsters, floor.name)
    });
  }

  const secrets = new Map();
  const secretTiles = new Set();
  const ingressTiles = new Set([...floors.values()].map(floor => floor.ingress));
  for (const secret of data.secrets ?? []) {
    const path = secret?.path;
    if (!namedRecord(secret) || secrets.has(secret.id) || !Array.isArray(path) || path.length < 2 ||
        new Set(path).size !== path.length || !path.every(id => tiles.has(id))) {
      throw new Error("Invalid secret route. Its path must name distinct tiles.");
    }
    const interior = path.slice(1, -1);
    if (interior.some(id => {
      const tile = tiles.get(id);
      return secretTiles.has(id) || ingressTiles.has(id) || tile.revealed === true || tile.kind !== "corridor";
    })) throw new Error("Secret passage interiors must be unique, unexplored corridor tiles.");
    for (const id of interior) secretTiles.add(id);
    secrets.set(secret.id, { ...secret, endpoints: [path[0], path.at(-1)] });
  }
  const secretDoors = new Map();
  for (const secret of secrets.values()) {
    if (secret.endpoints.some(id => secretTiles.has(id))) {
      throw new Error("A secret route must start and end at ordinary tiles.");
    }
    if (secret.path.length === 2) {
      const [first, last] = secret.endpoints;
      if (!secretDoors.has(first)) secretDoors.set(first, new Set());
      if (!secretDoors.has(last)) secretDoors.set(last, new Set());
      secretDoors.get(first).add(last);
      secretDoors.get(last).add(first);
    }
  }

  const neighbors = new Map([...tiles.keys()].map(id => [id, new Set()]));
  function connect(a, b) {
    if (secretTiles.has(a) || secretTiles.has(b) || secretDoors.get(a)?.has(b)) return;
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

  const imageDefaults = data.markerImages ?? {};
  if (typeof imageDefaults !== "object" || Array.isArray(imageDefaults)) {
    throw new Error("Marker images must be keyed by token type.");
  }
  const markerImages = new Map();
  for (const [type, art] of Object.entries(imageDefaults)) {
    if (!Object.hasOwn(marker, type) || !art?.image ||
        (art.imageAlt !== undefined && typeof art.imageAlt !== "string")) {
      throw new Error(`Invalid image default for marker type "${type}".`);
    }
    markerImages.set(type, { image: readImage(art.image, url), imageAlt: art.imageAlt });
  }

  const entities = new Map();
  for (const entity of data.entities ?? []) {
    if (!namedRecord(entity) || entities.has(entity.id) ||
        typeof entity.description !== "string" || !Object.hasOwn(marker, entity.type) ||
        !tiles.has(entity.tile) || (entity.image != null && typeof entity.image !== "string") ||
        (entity.fixed !== undefined && typeof entity.fixed !== "boolean") ||
        (entity.gmNotes !== undefined && typeof entity.gmNotes !== "string") || !validTrapFields(entity)) {
      throw new Error("Invalid map entity or unknown starting tile.");
    }
    entities.set(entity.id, {
      ...entity,
      fixed: entity.type === "room" || entity.fixed === true,
      image: readImage(entity.image || undefined, url)
    });
  }
  const defaultRevealed = data.floors.flatMap((floor, index) => {
    if (floor.ingress !== undefined) return index === 0 ? [floor.ingress] : [];
    const authored = floors.get(floor.id).tiles.filter(tile => tile.revealed === true).map(tile => tile.id);
    return index === 0 && !authored.length ? [floors.get(floor.id).ingress] : authored;
  });
  return { id: data.id, title: data.title, floors, tiles, neighbors, secrets, secretTiles, entities, markerImages, defaultRevealed, migrateGridSave: data.migrateGridSave === true };
}

function initialState() {
  const entities = [...adventure.entities.values()];
  return {
    revealed: [...adventure.defaultRevealed],
    secretEntrances: {},
    addedMarkers: [],
    removedMarkers: [],
    markerEdits: {},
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
  restoreChangeLog(saved.changeLog);
  if (Array.isArray(saved.revealed)) {
    const revealed = legacy ? saved.revealed.map(legacyTile) : saved.revealed;
    fresh.revealed = [...new Set(revealed.filter(id => adventure.tiles.has(id)))];
  }
  for (const secret of adventure.secrets.values()) {
    const entrance = saved.secretEntrances?.[secret.id];
    if (secret.endpoints.includes(entrance)) fresh.secretEntrances[secret.id] = entrance;
  }
  const hiddenTiles = new Set(adventure.secretTiles);
  for (const id of Object.keys(fresh.secretEntrances)) {
    for (const tile of adventure.secrets.get(id).path) hiddenTiles.delete(tile);
  }
  fresh.revealed = fresh.revealed.filter(id => !hiddenTiles.has(id));
  const occupiedIds = new Set(adventure.entities.keys());
  if (Array.isArray(saved.addedMarkers)) {
    for (const entity of saved.addedMarkers) {
      if (!namedRecord(entity) || occupiedIds.has(entity.id) || !markerTypes.includes(entity.type) ||
          !adventure.tiles.has(saved.positions?.[entity.id]) || typeof entity.description !== "string" ||
          !validTrapFields(entity)) continue;
      let image = null;
      if (typeof entity.image === "string" && entity.image) {
        try {
          image = webURL(entity.image, manifestURL).href;
        } catch {
          // Keep the marker when its saved image URL is unusable.
        }
      }
      occupiedIds.add(entity.id);
      fresh.addedMarkers.push({
        id: entity.id, name: entity.name, type: entity.type, description: entity.description, image,
        ...trapFields(entity)
      });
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
    const edit = saved.markerEdits?.[id];
    if (!adventure.entities.get(id)?.fixed && validMarkerDetails(edit)) fresh.markerEdits[id] = edit;
  }
  return fresh;
}

function editedMarker(entity) {
  if (!entity || !Object.hasOwn(state.markerEdits, entity.id)) return entity;
  const details = state.markerEdits[entity.id];
  const { name, type, description, image } = details;
  const imageAlt = image === entity.image && (image || type === entity.type) ? entity.imageAlt : undefined;
  return { ...entity, name, type, description, image, imageAlt, trigger: details.trigger, trapState: details.trapState };
}

function sessionMarkers() {
  const removed = new Set(state.removedMarkers);
  return [...adventure.entities.values(), ...state.addedMarkers]
    .filter(entity => !removed.has(entity.id))
    .map(editedMarker);
}

function sessionMarker(id) {
  if (state.removedMarkers.includes(id)) return undefined;
  const entity = adventure.entities.get(id) ?? state.addedMarkers.find(item => item.id === id);
  return editedMarker(entity);
}

function validTrapFields(entity) {
  return entity.type !== "trap" ||
    ((entity.trigger === undefined || typeof entity.trigger === "string") &&
     (entity.trapState === undefined || Object.hasOwn(trapStates, entity.trapState)));
}

function trapFields(entity) {
  return entity.type === "trap" ? {
    trigger: entity.trigger ?? "",
    trapState: entity.trapState ?? "armed"
  } : {};
}

function validMarkerDetails(details) {
  return details && typeof details.name === "string" && details.name.trim() &&
    Object.hasOwn(marker, details.type) && typeof details.description === "string" && validTrapFields(details) &&
    (details.image === null || (typeof details.image === "string" && /^https?:[/][/]/i.test(details.image)));
}

function validChange(change) {
  if (!change) return false;
  const { field, id, before, after } = change;
  const values = [before, after];
  if (field === "notes") {
    return validId(id) && values.every(value => value === null || typeof value === "string");
  }
  if (field === "secretEntrances") {
    const secret = adventure.secrets.get(id);
    return Boolean(secret) && values.every(value => value === null || secret.endpoints.includes(value));
  }
  if (field === "markerEdits") {
    return validId(id) && !adventure.entities.get(id)?.fixed &&
      values.every(value => value === null || validMarkerDetails(value));
  }
  if (field === "positions") {
    return validId(id) && !adventure.entities.get(id)?.fixed &&
      values.every(value => value === null || adventure.tiles.has(value));
  }
  if (id !== null) return false;
  switch (field) {
    case "revealed":
      return values.every(value => Array.isArray(value) && value.every(tile => adventure.tiles.has(tile)));
    case "removedMarkers":
      return values.every(value => Array.isArray(value) &&
        value.every(markerId => validId(markerId) && !adventure.entities.get(markerId)?.fixed));
    case "addedMarkers":
      return values.every(value => Array.isArray(value) && value.every(entity =>
        namedRecord(entity) && !adventure.entities.has(entity.id) && markerTypes.includes(entity.type) && validMarkerDetails(entity)
      ));
    default:
      return false;
  }
}

function restoreChangeLog(log) {
  if (log?.version !== 1 || !Array.isArray(log.entries) ||
      !Number.isInteger(log.cursor) || log.cursor < 0 || log.cursor > log.entries.length ||
      !log.entries.every(entry => typeof entry?.action?.type === "string" &&
        Array.isArray(entry.changes) && entry.changes.length && entry.changes.every(validChange))) return;
  changeLog = log.entries;
  cursor = log.cursor;
}

function updateHistoryControls() {
  ui.undo.disabled = cursor === 0;
  ui.redo.disabled = cursor === changeLog.length;
}

function saveState(message = "Saved on this device") {
  try {
    const save = { ...state, changeLog: { version: 1, cursor, entries: changeLog } };
    localStorage.setItem(storageKey, JSON.stringify(save));
    ui.status.textContent = message;
  } catch {
    ui.status.textContent = "Could not save to browser storage. Your latest changes are held in this tab.";
  }
  updateHistoryControls();
}

function change(field, after, id = null) {
  const before = id === null ? state[field] :
    (Object.hasOwn(state[field], id) ? state[field][id] : null);
  return { field, id, before, after };
}

function applyChanges(changes, direction) {
  for (const { field, id, [direction]: value } of changes) {
    if (id === null) {
      state[field] = value;
    } else if (value === null) {
      delete state[field][id];
    } else {
      state[field][id] = value;
    }
  }
}

function recordChange(action, changes, message) {
  editingNote = undefined;
  changeLog.splice(cursor, changeLog.length - cursor, { action, changes });
  applyChanges(changes, "after");
  cursor += 1;
  saveState(message);
}

function* discoveredRoutes() {
  for (const [id, entrance] of Object.entries(state.secretEntrances)) {
    const secret = adventure.secrets.get(id);
    const path = secret.path[0] === entrance ? secret.path : secret.path.slice().reverse();
    yield { secret, path };
  }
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
  function expose(from, to) {
    if (revealed.has(from) && !revealed.has(to)) shadows.add(to);
  }
  for (const { path } of discoveredRoutes()) {
    for (let index = 1; index < path.length; index += 1) {
      const from = path[index - 1];
      const to = path[index];
      expose(from, to);
      if (path.length === 2 || index < path.length - 1) expose(to, from);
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

function updateSecretExits(tile) {
  const list = ui["secret-exit-list"];
  list.replaceChildren();
  if (tile) {
    for (const { secret, path } of discoveredRoutes()) {
      const exit = path.at(-1);
      const reachedExit = path.length === 2 || state.revealed.includes(path.at(-2));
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
  const tile = state.revealed.includes(selectedTile) ? adventure.tiles.get(selectedTile) : undefined;
  updateSecretExits(tile);
  const art = ui["location-art"];
  const fog = !tile && selectedTile && shadowTiles(new Set(state.revealed)).has(selectedTile);
  ui.location.hidden = !tile && !fog;
  ui.location.textContent = tile?.name ?? (fog ? "Fog" : "");
  ui["location-description"].textContent = tile?.description ??
    (fog ? "This location has not been explored." : "Select a location on the map.");
  showInspectorImage(art, tile?.image, tile?.imageAlt || tile?.name);
}

function updateTileMarkers(entities) {
  const visible = !playerView && state.revealed.includes(selectedTile);
  const occupants = visible ? entities.filter(entity => entity.type !== "trap" && state.positions[entity.id] === selectedTile) : [];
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

function trapsAt(tile, entities) {
  return entities.filter(entity => entity.type === "trap" && state.positions[entity.id] === tile);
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

function showEntryTrapAlert(tile, entity) {
  if (entity.type !== "party" && entity.type !== "pc") return;
  const armed = trapsAt(tile, sessionMarkers()).filter(trap => trapFields(trap).trapState === "armed");
  renderEntryTrapAlert(armed.map(trap => {
    const trigger = trapFields(trap).trigger || trap.description;
    return trigger ? `${trap.name} — ${trigger}` : trap.name;
  }));
}

function updateTrapNotice(entities) {
  const tile = selectedTile;
  const traps = !playerView && state.revealed.includes(tile) ? trapsAt(tile, entities) : [];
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
  const tile = state.revealed.includes(selectedTile) ? adventure.tiles.get(selectedTile) : undefined;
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
  const entity = sessionMarker(selectedId);
  const entities = sessionMarkers();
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
  ui.notes.value = entity ? state.notes[entity.id] : "";
  const defaultArt = adventure.markerImages.get(entity?.type);
  const image = entity?.image ?? defaultArt?.image;
  const alt = entity?.imageAlt || (!entity?.image && defaultArt?.imageAlt) || entity?.name;
  showInspectorImage(ui.portrait, image, alt);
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
  const revealed = reveal ? [...state.revealed, id] : state.revealed.filter(tile => tile !== id);
  recordChange({ type: reveal ? "reveal-tile" : "conceal-tile", tile: id }, [change("revealed", revealed)]);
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
    const moved = state.positions[moving] !== id;
    const entity = sessionMarker(moving);
    if (moved) {
      recordChange({
        type: "move-marker", marker: moving, category: entity.type, name: entity.name,
        from: state.positions[moving], to: id
      }, [change("positions", id, moving)]);
    }
    selectLocation(id, moving);
    if (moved) showEntryTrapAlert(id, entity);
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
    addAction("Check for wandering monsters", () => openWanderingCheck(id));
    for (const secret of adventure.secrets.values()) {
      if (!secret.endpoints.includes(id) || Object.hasOwn(state.secretEntrances, secret.id)) continue;
      const kind = secret.path.length === 2 ? "door" : "passage";
      addAction(`Reveal secret ${kind} · ${secret.name}`, () => {
        recordChange({ type: "discover-secret", secret: secret.id, tile: id }, [
          change("secretEntrances", id, secret.id)
        ], `Secret ${kind} revealed`);
        selectLocation(id, undefined);
      });
    }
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

const wanderingSuggestions = [
  { through: 1, name: "Phenomena" },
  { through: 3, name: "NPC" },
  { through: 5, name: "Trap / Passive" },
  { through: 7, name: "Minor" },
  { through: 9, name: "Moderate" },
  { through: 10, name: "Serious" }
];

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

function rollEncounter(table) {
  if (!table?.totalWeight) return undefined;
  let roll = Math.random() * table.totalWeight;
  for (const entry of table.entries) {
    roll -= entry.weight;
    if (roll < 0) return entry;
  }
}

ui["wandering-form"].addEventListener("submit", event => {
  event.preventDefault();
  const chance = ui["wandering-chance"].valueAsNumber;
  if (!ui["wandering-form"].reportValidity()) return;
  const roll = Math.floor(Math.random() * 100) + 1;
  const hit = roll <= chance;
  const floor = adventure.floors.get(adventure.tiles.get(wanderingTile).floorId);
  const table = floor.wanderingMonsters;
  const result = hit ? rollEncounter(table) : undefined;
  const suggestionRoll = hit && !table?.totalWeight ? Math.floor(Math.random() * 10) + 1 : undefined;
  const suggestion = wanderingSuggestions.find(entry => suggestionRoll <= entry.through);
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
  const entity = sessionMarker(id);
  if (!entity || entity.fixed) return;
  if (movingId === id) setMoving(undefined);
  const changeMarkers = adventure.entities.has(id)
    ? change("removedMarkers", [...state.removedMarkers, id])
    : change("addedMarkers", state.addedMarkers.filter(item => item.id !== id));
  const changes = [changeMarkers, change("positions", null, id), change("notes", null, id)];
  if (Object.hasOwn(state.markerEdits, id)) changes.push(change("markerEdits", null, id));
  recordChange({ type: "remove-marker", marker: id, tile }, changes, "Marker removed");
  selectLocation(tile, undefined);
}

function updateTrapFields() {
  ui["trap-fields"].hidden = ui["marker-type"].value !== "trap";
}

ui["marker-type"].addEventListener("change", updateTrapFields);
ui["edit-marker"].addEventListener("click", () => {
  const entity = sessionMarker(selectedId);
  if (entity && !entity.fixed) openMarkerEditor(state.positions[entity.id], entity);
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
    const entity = sessionMarker(editingMarkerId);
    const previous = entity && { ...entity, ...trapFields(entity) };
    if (entity && !entity.fixed && Object.keys(details).some(key => details[key] !== previous[key])) {
      recordChange({ type: "edit-marker", marker: entity.id }, [
        change("markerEdits", details, entity.id)
      ], "Marker updated");
    }
    ui["marker-editor"].close();
    selectLocation(placingOn, editingMarkerId);
    return;
  }
  const id = `session-${crypto.randomUUID()}`;
  const entity = { id, ...details };
  recordChange({ type: "add-marker", marker: id, category: type, name, tile: placingOn }, [
    change("addedMarkers", [...state.addedMarkers, entity]),
    change("positions", placingOn, id),
    change("notes", "", id)
  ], "Marker added");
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

    adventure = next;
    storageKey = `torch-and-quill:v2:${JSON.stringify([manifestURL.href, adventure.id])}`;
    changeLog = [];
    cursor = 0;
    editingNote = undefined;
    state = restoreState(manifestURL.href);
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
  const tile = state.positions[id];
  selectFloor(adventure.tiles.get(tile).floorId);
  selectLocation(tile, id);
});
for (const image of [ui.portrait, ui["location-art"]]) {
  image.addEventListener("load", () => updateImageVisibility(image));
  image.addEventListener("error", () => updateImageVisibility(image));
}

ui.notes.addEventListener("blur", () => { editingNote = undefined; });
ui.notes.addEventListener("input", () => {
  const text = ui.notes.value;
  if (!selectedId || text === state.notes[selectedId]) return;
  if (editingNote === selectedId) {
    changeLog[cursor - 1].changes[0].after = text;
    state.notes[selectedId] = text;
    saveState();
  } else {
    recordChange({ type: "edit-note", marker: selectedId }, [change("notes", text, selectedId)]);
    editingNote = selectedId;
  }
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

function stepHistory(offset) {
  const next = cursor + offset;
  if (next < 0 || next > changeLog.length) return;
  editingNote = undefined;
  const undoing = offset < 0;
  const entry = changeLog[undoing ? next : cursor];
  applyChanges(entry.changes, undoing ? "before" : "after");
  cursor = next;
  refreshSelection();
  saveState(undoing ? "Change undone" : "Change redone");
}

ui.undo.addEventListener("click", () => stepHistory(-1));
ui.redo.addEventListener("click", () => stepHistory(1));
ui["restore-fog"].addEventListener("click", () => {
  const revealed = adventure.defaultRevealed;
  const changes = Object.keys(state.secretEntrances).map(id => change("secretEntrances", null, id));
  if (revealed.length !== state.revealed.length || !revealed.every(id => state.revealed.includes(id))) {
    changes.push(change("revealed", [...revealed]));
  }
  if (!changes.length) return;
  recordChange({ type: "restore-fog" }, changes, "Fog restored");
  refreshSelection();
});

ui["clear-markers"].addEventListener("click", () => {
  const movable = sessionMarkers().filter(entity => !entity.fixed);
  if (!movable.length || !confirm("Clear all movable tokens, flags, pins, and stickers?")) return;
  const removed = [...state.removedMarkers, ...movable.map(entity => entity.id)];
  recordChange({ type: "clear-markers" }, [change("removedMarkers", removed)], "Tokens and flags cleared");
  refreshSelection();
});

ui["reset-notes"].addEventListener("click", () => {
  const changes = Object.keys(state.notes).filter(id => state.notes[id]).map(id => change("notes", "", id));
  if (!changes.length || !confirm("Erase all GM notes for this adventure?")) return;
  recordChange({ type: "reset-notes" }, changes, "GM notes reset");
  refreshSelection();
});

const requestedManifest = new URLSearchParams(location.search).get("adventure")?.trim();
ui.source.value = requestedManifest || defaultManifest;
loadAdventure(ui.source.value);
