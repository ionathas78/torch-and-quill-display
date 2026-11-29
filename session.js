import { markerTypes, namedRecord, trapFields, validId, validMarkerDetails, validTrapFields, webURL } from "./adventure.js";
import { discoveredRoutes, entryTraps, shadowTiles, trapsAt } from "./rules.js";

function initialState(adventure) {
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

function legacyTile(adventure, key) {
  if (typeof key !== "string" || !/^\d+,\d+$/.test(key)) return undefined;
  const [x, y] = key.split(",").map(Number);
  const ground = adventure.floors.values().next().value;
  return ground.tiles.find(({ bounds: [left, top, width, height] }) =>
    x >= left && x < left + width && y >= top && y < top + height
  )?.id;
}

function validChange(adventure, change) {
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

export class Session {
  #adventure;
  #state;
  #changeLog = [];
  #cursor = 0;
  #editingNote;

  constructor(adventure, manifestURL, readSave) {
    this.#adventure = adventure;
    this.storageKey = `torch-and-quill:v2:${JSON.stringify([manifestURL, adventure.id])}`;
    this.#state = this.#restoreState(manifestURL, readSave);
  }

  get revealedTiles() {
    return new Set(this.#state.revealed);
  }

  get hasNotes() {
    return Object.values(this.#state.notes).some(Boolean);
  }

  isExplored(tile) {
    return this.#state.revealed.includes(tile);
  }

  positionOf(marker) {
    return this.#state.positions[marker];
  }

  noteFor(marker) {
    return this.#state.notes[marker] ?? "";
  }

  isSecretDiscovered(secret) {
    return Object.hasOwn(this.#state.secretEntrances, secret);
  }

  discoveredRoutes() {
    return discoveredRoutes(this.#adventure, this.#state);
  }

  shadowTiles() {
    return shadowTiles(this.#adventure, this.#state);
  }

  trapsAt(tile, markers) {
    return trapsAt(tile, markers, this.#state.positions);
  }

  get canUndo() {
    return this.#cursor > 0;
  }

  get canRedo() {
    return this.#cursor < this.#changeLog.length;
  }

  serialize() {
    return JSON.stringify({
      ...this.#state,
      changeLog: { version: 1, cursor: this.#cursor, entries: this.#changeLog }
    });
  }

  explorationActions() {
    return this.#changeLog.slice(0, this.#cursor)
      .map(entry => entry.action)
      .filter(action => action.type === "reveal-tile" || (action.type === "move-marker" && action.category === "party"))
      .map(action => ({ ...action }));
  }

  moveMarker(id, destination) {
    const entity = this.marker(id);
    const from = this.#state.positions[id];
    if (!entity || entity.fixed || from === destination || !this.isExplored(destination)) return undefined;
    this.#recordChange({ type: "move-marker", marker: id, category: entity.type, name: entity.name, from, to: destination }, [
      this.#change("positions", destination, id)
    ]);
    return entryTraps(destination, entity, this.markers(), this.#state.positions);
  }

  changeExploration(id, reveal) {
    const current = this.#state.revealed;
    if (!this.#adventure.tiles.has(id) || current.includes(id) === reveal) return false;
    const tiles = reveal ? [...current, id] : current.filter(tile => tile !== id);
    this.#recordChange({ type: reveal ? "reveal-tile" : "conceal-tile", tile: id }, [this.#change("revealed", tiles)]);
    return true;
  }

  discoverSecret(id, tile) {
    const secret = this.#adventure.secrets.get(id);
    if (!secret?.endpoints.includes(tile) || this.isSecretDiscovered(id) ||
        !this.isExplored(tile)) return false;
    this.#recordChange({ type: "discover-secret", secret: id, tile }, [this.#change("secretEntrances", tile, id)]);
    return true;
  }

  addMarker(entity, tile) {
    if (!this.#adventure.tiles.has(tile) || !namedRecord(entity) || !markerTypes.includes(entity.type) ||
        !validMarkerDetails(entity) || this.#adventure.entities.has(entity.id) ||
        this.#state.addedMarkers.some(item => item.id === entity.id)) return false;
    this.#recordChange({ type: "add-marker", marker: entity.id, category: entity.type, name: entity.name, tile }, [
      this.#change("addedMarkers", [...this.#state.addedMarkers, entity]),
      this.#change("positions", tile, entity.id),
      this.#change("notes", "", entity.id)
    ]);
    return true;
  }

  editMarker(id, details) {
    const entity = this.marker(id);
    if (!entity || entity.fixed || !validMarkerDetails(details) || details.type === "room") return false;
    const previous = { ...entity, ...trapFields(entity) };
    if (!Object.keys(details).some(key => details[key] !== previous[key])) return false;
    this.#recordChange({ type: "edit-marker", marker: id }, [this.#change("markerEdits", details, id)]);
    return true;
  }

  removeMarker(id) {
    const entity = this.marker(id);
    if (!entity || entity.fixed) return false;
    const tile = this.#state.positions[id];
    const changeMarkers = this.#adventure.entities.has(id)
      ? this.#change("removedMarkers", [...this.#state.removedMarkers, id])
      : this.#change("addedMarkers", this.#state.addedMarkers.filter(item => item.id !== id));
    const changes = [changeMarkers, this.#change("positions", null, id), this.#change("notes", null, id)];
    if (Object.hasOwn(this.#state.markerEdits, id)) changes.push(this.#change("markerEdits", null, id));
    this.#recordChange({ type: "remove-marker", marker: id, tile }, changes);
    return true;
  }

  editNote(id, text) {
    if (!this.marker(id) || text === this.#state.notes[id]) return false;
    if (this.#editingNote === id) {
      this.#changeLog[this.#cursor - 1].changes[0].after = text;
      this.#state.notes[id] = text;
    } else {
      this.#recordChange({ type: "edit-note", marker: id }, [this.#change("notes", text, id)]);
      this.#editingNote = id;
    }
    return true;
  }

  finishEditingNote() {
    this.#editingNote = undefined;
  }

  restoreFog() {
    const revealed = this.#adventure.defaultRevealed;
    const current = this.#state.revealed;
    const changes = Object.keys(this.#state.secretEntrances).map(id => this.#change("secretEntrances", null, id));
    if (revealed.length !== current.length || !revealed.every(id => current.includes(id))) {
      changes.push(this.#change("revealed", [...revealed]));
    }
    if (!changes.length) return false;
    this.#recordChange({ type: "restore-fog" }, changes);
    return true;
  }

  clearMarkers() {
    const movable = this.markers().filter(entity => !entity.fixed);
    if (!movable.length) return false;
    const removed = [...this.#state.removedMarkers, ...movable.map(entity => entity.id)];
    this.#recordChange({ type: "clear-markers" }, [this.#change("removedMarkers", removed)]);
    return true;
  }

  resetNotes() {
    const changes = Object.keys(this.#state.notes).filter(id => this.#state.notes[id]).map(id => this.#change("notes", "", id));
    if (!changes.length) return false;
    this.#recordChange({ type: "reset-notes" }, changes);
    return true;
  }

  undo() {
    if (!this.canUndo) return false;
    this.#cursor -= 1;
    this.#applyChanges(this.#changeLog[this.#cursor].changes, "before");
    this.finishEditingNote();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.#applyChanges(this.#changeLog[this.#cursor].changes, "after");
    this.#cursor += 1;
    this.finishEditingNote();
    return true;
  }

  #editedMarker(entity) {
    if (!entity || !Object.hasOwn(this.#state.markerEdits, entity.id)) return entity;
    const details = this.#state.markerEdits[entity.id];
    const { name, type, description, image } = details;
    const imageAlt = image === entity.image && (image || type === entity.type) ? entity.imageAlt : undefined;
    return { ...entity, name, type, description, image, imageAlt, trigger: details.trigger, trapState: details.trapState };
  }

  markers() {
    const removed = new Set(this.#state.removedMarkers);
    return [...this.#adventure.entities.values(), ...this.#state.addedMarkers]
      .filter(entity => !removed.has(entity.id))
      .map(entity => this.#editedMarker(entity));
  }

  marker(id) {
    if (this.#state.removedMarkers.includes(id)) return undefined;
    const entity = this.#adventure.entities.get(id) ?? this.#state.addedMarkers.find(item => item.id === id);
    return this.#editedMarker(entity);
  }

  #restoreState(manifestURL, readSave) {
    const adventure = this.#adventure;
    const fresh = initialState(adventure);
    let saved;
    let legacy = false;
    try {
      saved = JSON.parse(readSave(this.storageKey));
      if (!saved && adventure.migrateGridSave) {
        saved = JSON.parse(readSave(`torch-and-quill:v1:${JSON.stringify([manifestURL, adventure.id])}`));
        legacy = Boolean(saved);
      }
    } catch {
      return fresh;
    }
    if (!saved) return fresh;
    this.#restoreChangeLog(saved.changeLog);
    if (Array.isArray(saved.revealed)) {
      const revealed = legacy ? saved.revealed.map(key => legacyTile(adventure, key)) : saved.revealed;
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
      const tile = legacy && Array.isArray(oldPosition) ? legacyTile(adventure, oldPosition.join(",")) : oldPosition;
      if (adventure.tiles.has(tile) && !adventure.entities.get(id)?.fixed) fresh.positions[id] = tile;
      fresh.notes[id] = typeof saved.notes?.[id] === "string" ? saved.notes[id] : "";
      const edit = saved.markerEdits?.[id];
      if (!adventure.entities.get(id)?.fixed && validMarkerDetails(edit)) fresh.markerEdits[id] = edit;
    }
    return fresh;
  }

  #restoreChangeLog(log) {
    if (log?.version !== 1 || !Array.isArray(log.entries) ||
        !Number.isInteger(log.cursor) || log.cursor < 0 || log.cursor > log.entries.length ||
        !log.entries.every(entry => typeof entry?.action?.type === "string" &&
          Array.isArray(entry.changes) && entry.changes.length && entry.changes.every(change => validChange(this.#adventure, change)))) return;
    this.#changeLog = log.entries;
    this.#cursor = log.cursor;
  }

  #change(field, after, id = null) {
    const before = id === null ? this.#state[field] :
      (Object.hasOwn(this.#state[field], id) ? this.#state[field][id] : null);
    return { field, id, before, after };
  }

  #applyChanges(changes, direction) {
    for (const { field, id, [direction]: value } of changes) {
      if (id === null) {
        this.#state[field] = value;
      } else if (value === null) {
        delete this.#state[field][id];
      } else {
        this.#state[field][id] = value;
      }
    }
  }

  #recordChange(action, changes) {
    this.#editingNote = undefined;
    this.#changeLog.splice(this.#cursor, this.#changeLog.length - this.#cursor, { action, changes });
    this.#applyChanges(changes, "after");
    this.#cursor += 1;
  }
}
