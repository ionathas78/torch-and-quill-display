import { isCharacter, validCharacterStats } from "./actor.js";
import {
  markerTypes, namedRecord, trapFields, validId, validMarkerDetails, validTrapFields, webURL
} from "./adventure.js";
import { validConnectionTrap } from "./connection.js";
import { eventFields, validEventFields } from "./event-data.js";
import { initialInitiative, validInitiative } from "./initiative.js";

const changeLogVersion = 1;

function sessionStorageKey(manifestURL, adventureId, version) {
  return `torch-and-quill:v${version}:${JSON.stringify([manifestURL, adventureId])}`;
}

export function readSessionSave(adventure, manifestURL, readSave) {
  const storageKey = sessionStorageKey(manifestURL, adventure.id, 2);
  const state = initialState(adventure);
  const { saved, legacy } = readSavedState(adventure, manifestURL, storageKey, readSave);

  // Recover the current state even if the saved history is unusable.
  const history = restoreHistory(adventure, saved?.changeLog);
  if (saved) {
    state.openingSeen = saved.openingSeen !== false;
    if (validId(saved.activeTravelerId)) state.activeTravelerId = saved.activeTravelerId;
    if (validInitiative(saved.initiative)) state.initiative = saved.initiative;
    if (Array.isArray(saved.rolls)) state.rolls = saved.rolls.filter(roll =>
      roll && typeof roll.label === "string" && typeof roll.result === "string" && typeof roll.time === "string");
    if (Array.isArray(saved.awards)) state.awards = saved.awards.filter(validAward);
    restoreExploration(state, adventure, saved, legacy);
    restoreMarkers(state, adventure, saved, manifestURL, legacy);
  }
  return { storageKey, state, history };
}

export function serializeSessionSave(state, entries, cursor) {
  return JSON.stringify({
    ...state,
    changeLog: { version: changeLogVersion, cursor, entries }
  });
}

function readSavedState(adventure, manifestURL, storageKey, readSave) {
  try {
    const saved = JSON.parse(readSave(storageKey));
    if (saved || !adventure.migrateGridSave) return { saved, legacy: false };
    // Keep writing to the current key after reading a legacy grid save.
    const legacySave = JSON.parse(readSave(sessionStorageKey(manifestURL, adventure.id, 1)));
    return { saved: legacySave, legacy: Boolean(legacySave) };
  } catch {
    return { saved: null, legacy: false };
  }
}

function initialState(adventure) {
  const entities = [...adventure.entities.values()];
  return {
    revealed: [...adventure.defaultRevealed],
    openingSeen: !adventure.opening,
    departed: [],
    rolls: [],
    awards: [],
    claimedFeatures: {},
    trapResolutions: {},
    flags: Object.fromEntries(adventure.flags),
    connectionStates: {},
    connectionTraps: {},
    secretEntrances: {},
    addedMarkers: [],
    removedMarkers: [],
    markerEdits: {},
    characterStats: {},
    initiative: initialInitiative(),
    partyMembership: {},
    positions: Object.fromEntries(entities.map(entity => [entity.id, entity.tile])),
    notes: Object.fromEntries(entities.map(entity => [entity.id, ""]))
  };
}

function restoreExploration(fresh, adventure, saved, legacy) {
  if (Array.isArray(saved.revealed)) {
    const revealed = legacy ? saved.revealed.map(key => legacyTile(adventure, key)) : saved.revealed;
    fresh.revealed = [...new Set(revealed.filter(id => adventure.tiles.has(id)))];
  }
  for (const secret of adventure.secrets.values()) {
    const entrance = saved.secretEntrances?.[secret.id];
    if (secret.endpoints.includes(entrance)) fresh.secretEntrances[secret.id] = entrance;
  }
  for (const [id] of adventure.flags) {
    if (typeof saved.flags?.[id] === "boolean") fresh.flags[id] = saved.flags[id];
  }
  for (const [key, state] of Object.entries(saved.connectionStates ?? {})) {
    const id = adventure.legacyConnectionIds.get(key) ?? key;
    if (adventure.connections.get(id)?.supports(state)) fresh.connectionStates[id] = state;
  }
  for (const [key, trap] of Object.entries(saved.connectionTraps ?? {})) {
    const id = adventure.legacyConnectionIds.get(key) ?? key;
    if (adventure.connections.has(id) && (trap === false || validConnectionTrap(trap))) fresh.connectionTraps[id] = trap;
  }
  const hiddenTiles = new Set(adventure.secretTiles);
  for (const secret of adventure.secrets.values()) {
    if (secret.flag === undefined) continue;
    if (typeof saved.flags?.[secret.flag] !== "boolean" && Object.hasOwn(fresh.secretEntrances, secret.id)) {
      fresh.flags[secret.flag] = true;
    }
    // Closing a flagged connection keeps tiles that have already been explored.
    for (const tile of secret.path) hiddenTiles.delete(tile);
  }
  for (const id of Object.keys(fresh.secretEntrances)) {
    for (const tile of adventure.secrets.get(id).path) hiddenTiles.delete(tile);
  }
  fresh.revealed = fresh.revealed.filter(id => !hiddenTiles.has(id));
}

function restoreMarkers(fresh, adventure, saved, manifestURL, legacy) {
  const knownMarkerIds = new Set(adventure.entities.keys());
  if (Array.isArray(saved.addedMarkers)) {
    for (const entity of saved.addedMarkers) {
      if (!namedRecord(entity) || knownMarkerIds.has(entity.id) || !markerTypes.includes(entity.type) ||
          !adventure.tiles.has(savedTileId(adventure, saved.positions?.[entity.id], legacy)) ||
          typeof entity.description !== "string" ||
          !validTrapFields(entity) || !validEventFields(entity)) continue;
      let image = null;
      if (typeof entity.image === "string" && entity.image) {
        try {
          image = webURL(entity.image, manifestURL).href;
        } catch {
          // Keep the marker when its saved image URL is unusable.
        }
      }
      knownMarkerIds.add(entity.id);
      const { hitPoints, maxHitPoints, experiencePoints, initiativeBonus } = entity;
      const stats = isCharacter(entity) && validCharacterStats(entity) ? { hitPoints, maxHitPoints, experiencePoints, initiativeBonus } : {};
      fresh.addedMarkers.push({
        id: entity.id, name: entity.name, type: entity.type, description: entity.description, image,
        ...(typeof entity.icon === "string" ? { icon: entity.icon } : {}),
        ...(typeof entity.imageAlt === "string" ? { imageAlt: entity.imageAlt } : {}),
        ...(entity.useDefaultImage === true && image === null ? { useDefaultImage: true } : {}),
        ...eventFields(entity), ...trapFields(entity), ...stats
      });
    }
  }
  if (Array.isArray(saved.removedMarkers)) {
    fresh.removedMarkers = [...new Set(saved.removedMarkers.filter(id => knownMarkerIds.has(id) &&
      (!adventure.entities.get(id)?.fixed || adventure.entities.get(id).type === "pc")))];
  }
  if (Array.isArray(saved.departed)) {
    fresh.departed = [...new Set(saved.departed.filter(id => knownMarkerIds.has(id) && !adventure.entities.get(id)?.fixed))];
  }
  for (const id of knownMarkerIds) {
    const tile = savedTileId(adventure, saved.positions?.[id], legacy);
    if (adventure.tiles.has(tile) && !adventure.entities.get(id)?.fixed) fresh.positions[id] = tile;
    fresh.notes[id] = typeof saved.notes?.[id] === "string" ? saved.notes[id] : "";
    if (saved.claimedFeatures?.[id] === true) fresh.claimedFeatures[id] = true;
    const resolution = saved.trapResolutions?.[id];
    if (resolution === "disarmed" || resolution === "sprung") fresh.trapResolutions[id] = resolution;
    const stats = saved.characterStats?.[id];
    if (stats && validCharacterStats(stats)) {
      const { hitPoints, maxHitPoints, experiencePoints, initiativeBonus } = stats;
      fresh.characterStats[id] = { hitPoints, maxHitPoints, experiencePoints,
        ...(initiativeBonus === undefined ? {} : { initiativeBonus }) };
    }
    const edit = saved.markerEdits?.[id];
    if (!adventure.entities.get(id)?.fixed && validMarkerDetails(edit)) fresh.markerEdits[id] = edit;
  }

  // Restore party membership after marker edits, since those edits can change marker types.
  const records = new Map([...adventure.entities.values(), ...fresh.addedMarkers].map(entity => [entity.id, entity]));
  const removed = new Set(fresh.removedMarkers);
  for (const [id, carrier] of Object.entries(saved.partyMembership ?? {})) {
    const pc = records.get(id);
    const party = records.get(carrier);
    if (!pc || !party || id === carrier || pc.fixed || party.fixed || removed.has(id) || removed.has(carrier)) continue;
    if ((Object.hasOwn(fresh.markerEdits, id) ? fresh.markerEdits[id].type : pc.type) === "pc" &&
        (Object.hasOwn(fresh.markerEdits, carrier) ? fresh.markerEdits[carrier].type : party.type) === "party") {
      fresh.partyMembership[id] = carrier;
    }
  }
}

function savedTileId(adventure, position, legacy) {
  return legacy && Array.isArray(position) ? legacyTile(adventure, position.join(",")) : position;
}

function legacyTile(adventure, key) {
  if (typeof key !== "string" || !/^\d+,\d+$/.test(key)) return undefined;
  const [x, y] = key.split(",").map(Number);
  const ground = adventure.floors.values().next().value;
  return ground.tiles.find(({ bounds: [left, top, width, height] }) =>
    x >= left && x < left + width && y >= top && y < top + height
  )?.id;
}

function restoreHistory(adventure, log) {
  if (log?.version !== changeLogVersion || !Array.isArray(log.entries) ||
      !Number.isInteger(log.cursor) || log.cursor < 0 || log.cursor > log.entries.length) {
    return { entries: [], cursor: 0 };
  }
  return {
    entries: log.entries.map(entry => restoreHistoryEntry(adventure, entry)),
    cursor: log.cursor
  };
}

function restoreHistoryEntry(adventure, entry) {
  const type = entry?.action?.type;
  if (entry?.inconsistent || typeof type !== "string" ||
      !Array.isArray(entry.changes) || !entry.changes.length ||
      (["reveal-tile", "conceal-tile"].includes(type) && !adventure.tiles.has(entry.action.tile))) {
    return { ...entry, inconsistent: true };
  }

  // Fog entries store full snapshots, which can contain unrelated removed tiles.
  const changes = entry.changes.map(change => {
    if (["connectionStates", "connectionTraps"].includes(change?.field)) {
      return { ...change, id: adventure.legacyConnectionIds.get(change.id) ?? change.id };
    }
    if (change?.field !== "revealed" ||
        ![change.before, change.after].every(ids => Array.isArray(ids) && ids.every(validId))) {
      return change;
    }
    return {
      ...change,
      before: change.before.filter(id => adventure.tiles.has(id)),
      after: change.after.filter(id => adventure.tiles.has(id))
    };
  });
  if (!changes.every(change => validHistoryChange(adventure, change))) {
    return { ...entry, inconsistent: true };
  }
  // Saves made before a secret was assigned a flag still undo its discovery.
  for (const change of changes.filter(change => change.field === "secretEntrances")) {
    const flag = adventure.secrets.get(change.id).flag;
    if (flag === undefined || changes.some(item => item.field === "flags" && item.id === flag)) continue;
    const starting = adventure.flags.get(flag);
    changes.push({
      field: "flags", id: flag,
      before: change.before === null ? starting : true,
      after: change.after === null ? starting : true
    });
  }
  return { ...entry, changes };
}

function validHistoryChange(adventure, change) {
  if (!change) return false;
  const { field, id, before, after } = change;
  const values = [before, after];
  if (field === "flags") {
    return adventure.flags.has(id) && values.every(value => typeof value === "boolean");
  }
  if (field === "connectionTraps") {
    return adventure.connections.has(id) && values.every(value => value === null || value === false || validConnectionTrap(value));
  }
  if (field === "connectionStates") {
    const connection = adventure.connections.get(id);
    return Boolean(connection) && values.every(value => value === null || connection.supports(value));
  }
  if (field === "claimedFeatures") {
    return validId(id) && values.every(value => value === null || value === true);
  }
  if (field === "trapResolutions") {
    return validId(id) && values.every(value => value === null || value === "disarmed" || value === "sprung");
  }
  if (field === "notes") {
    return validId(id) && values.every(value => value === null || typeof value === "string");
  }
  if (field === "secretEntrances") {
    const secret = adventure.secrets.get(id);
    return Boolean(secret) && values.every(value => value === null || secret.endpoints.includes(value));
  }
  if (field === "characterStats") {
    return validId(id) && values.every(value => value === null || validCharacterStats(value));
  }
  if (field === "markerEdits") {
    return validId(id) && !adventure.entities.get(id)?.fixed &&
      values.every(value => value === null || validMarkerDetails(value));
  }
  if (field === "partyMembership") {
    return validId(id) && values.every(value => value === null || validId(value) && value !== id);
  }
  if (field === "positions") {
    return validId(id) && !adventure.entities.get(id)?.fixed &&
      values.every(value => value === null || adventure.tiles.has(value));
  }
  if (id !== null) return false;
  switch (field) {
    case "openingSeen":
      return values.every(value => typeof value === "boolean");
    case "initiative":
      return values.every(validInitiative);
    case "departed":
      return values.every(value => Array.isArray(value) && value.every(validId));
    case "awards":
      return values.every(value => Array.isArray(value) && value.every(validAward));
    case "revealed":
      return values.every(value => Array.isArray(value) && value.every(tile => adventure.tiles.has(tile)));
    case "removedMarkers":
      return values.every(value => Array.isArray(value) &&
        value.every(markerId => validId(markerId) &&
          (!adventure.entities.get(markerId)?.fixed || adventure.entities.get(markerId).type === "pc")));
    case "addedMarkers":
      return values.every(value => Array.isArray(value) && value.every(entity =>
        namedRecord(entity) && !adventure.entities.has(entity.id) && markerTypes.includes(entity.type) && validMarkerDetails(entity)
      ));
    default:
      return false;
  }
}

function validAward(award) {
  return award && typeof award.name === "string" && typeof award.loot === "string" &&
    (award.xp === undefined || Number.isSafeInteger(award.xp) && award.xp >= 0);
}
