import { committedEvents } from "./session-events.js?v=session-history";
import { eventFields, validEventFields } from "./event-data.js";
import { markerTypes, namedRecord, trapFields, validId, validMarkerDetails, validTrapFields, webURL } from "./adventure.js";
import { validConnectionTrap } from "./connection.js";
import { connectionConditionOpen, connectionsFrom, connectionState, discoveredRoutes, shadowTiles, sightedTiles, tilePresentation, trapsAt } from "./rules.js";
import { initialInitiative, InitiativeTracker, validInitiative } from "./initiative.js";
import { Tile } from "./location.js";
import { Actor, Character, Cutscene, Monster, Party, TeleportMarker, Trap, characterStatsFor, isCharacter, validCharacterStats } from "./actor.js";

function initialState(adventure) {
  const entities = [...adventure.entities.values()];
  return {
    revealed: [...adventure.defaultRevealed],
    openingSeen: !adventure.opening,
    departed: [],
    rolls: [],
    awards: [],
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

export class Session {
  #adventure;
  #state;
  #changeLog = [];
  #historyCursor = 0;
  #editingNoteForMarkerId;
  #lastHistoryStep;
  #lastLocationEvents = [];
  #tiles = new Map();
  #publishingEvents = false;
  #pendingHistorySteps = [];
  #flushingHistorySteps = false;
  events = new EventTarget();
  combatEvents = this.events;

  constructor(adventure, manifestURL, readSave) {
    this.#adventure = adventure;
    this.storageKey = `torch-and-quill:v2:${JSON.stringify([manifestURL, adventure.id])}`;
    this.#state = this.#restoreState(manifestURL, readSave);
    this.#syncTileVisibility();
    this.initiative = new InitiativeTracker(() => this.#state.initiative, () => this.#initiativeCombatants(),
      (next, { rolls, events }) => {
        if (this.#publishingEvents) return false;
        const rollEvents = this.#appendRolls(rolls);
        return this.#recordChange({ type: "initiative" }, [this.#change("initiative", next)], [], [...rollEvents, ...events]);
      });
  }

  #emitEvents(events) {
    if (!events.length) return;
    const wasPublishing = this.#publishingEvents;
    this.#publishingEvents = true;
    try {
      for (const { type, ...detail } of events) {
        this.events.dispatchEvent(new CustomEvent(type, { detail: structuredClone(detail) }));
      }
    } finally {
      this.#publishingEvents = wasPublishing;
    }
    if (!wasPublishing) this.#flushHistorySteps();
  }

  #flushHistorySteps() {
    // A history notification can itself queue another step. Drain from the outer loop.
    if (this.#flushingHistorySteps) return;
    this.#flushingHistorySteps = true;
    try {
      while (this.#pendingHistorySteps.length) this.#stepHistory(this.#pendingHistorySteps.shift());
    } finally {
      this.#flushingHistorySteps = false;
    }
  }

  get revealedTiles() {
    return new Set(this.#state.revealed);
  }

  get rolls() {
    return this.#state.rolls.map(roll => ({ ...roll }));
  }

  get awards() {
    return this.#state.awards.map(award => ({ ...award }));
  }

  logRoll(label, result) {
    return this.logRolls([{ label, result }]);
  }

  logRolls(rolls) {
    if (this.#publishingEvents || !rolls.length) return false;
    this.#emitEvents(this.#appendRolls(rolls));
    return true;
  }

  #appendRolls(rolls) {
    const time = new Date().toISOString();
    const records = rolls.map(({ label, result }) => ({ label, result, time }));
    this.#state.rolls.push(...records);
    return records.map(roll => ({ type: "rollRecorded", roll }));
  }

  get hasNotes() {
    return Object.values(this.#state.notes).some(Boolean);
  }

  isExplored(tile) {
    return this.#state.revealed.includes(tile);
  }

  positionOf(marker) {
    return this.#positionIn(this.#state, marker);
  }

  #positionIn({ partyMembership, positions }, marker) {
    const carrier = Object.hasOwn(partyMembership, marker) ? partyMembership[marker] : marker;
    return positions[carrier];
  }

  noteFor(marker) {
    return this.#state.notes[marker] ?? "";
  }

  get flags() {
    return { ...this.#state.flags };
  }

  tilePresentation(id) {
    return tilePresentation(this.#adventure.tiles.get(id), this.#state.flags);
  }

  connectionsAt(tile) {
    if (!this.isExplored(tile)) return [];
    return [...connectionsFrom(this.#adventure, this.#state, tile)].map(({ connection, destination }, index) => {
      const { id } = connection;
      const state = connectionState(this.#state, connection);
      const conditionOpen = connectionConditionOpen(this.#adventure, this.#state, tile, destination);
      const visibility = this.tile(destination).visibility;
      const destinationName = visibility === "explored" || visibility === "sighted"
        ? this.tilePresentation(destination).name : `an unexplored area (exit ${index + 1})`;
      return {
        id, destination, destinationName, kind: connection.kind, name: connection.label,
        facing: connection.facingFrom(tile), destinationFacing: connection.facingFrom(destination),
        state, denied: connection.denial(state, conditionOpen), actions: connection.actions(state),
        bashOutcomes: connection.bashOutcomes(state)
      };
    });
  }

  changeConnection(source, reference, next) {
    return this.#transitionConnection(source, reference, next, false);
  }

  bashConnection(source, reference, outcome) {
    return this.#transitionConnection(source, reference, outcome, true);
  }

  #transitionConnection(source, reference, next, bash) {
    const connection = this.#knownConnection(source, reference);
    if (!connection) return false;
    return connection.transition(connectionState(this.#state, connection), next, bash, state => {
      return this.#recordChange({ type: bash ? "bash-connection" : "change-connection", from: source,
        to: connection.destinationsFrom(source)[0], connector: connection.id }, [
        this.#change("connectionStates", state === connection.state ? null : state, connection.id)
      ]);
    });
  }

  #knownConnection(source, reference) {
    const exits = this.connectionsAt(source);
    const byId = exits.find(exit => exit.id === reference);
    const byDestination = exits.filter(exit => exit.destination === reference);
    const exit = byId ?? (byDestination.length === 1 ? byDestination[0] : undefined);
    return this.#adventure.connections.get(exit?.id);
  }

  connectionTrapAt(source, reference) {
    const connection = this.#knownConnection(source, reference);
    return connection?.trapWithOverride(this.#state.connectionTraps[connection.id]);
  }

  setConnectionTrap(source, reference, details) {
    const connection = this.#knownConnection(source, reference);
    return connection?.editTrap(details, this.#state.connectionTraps[connection.id],
      next => this.#recordConnectionTrap(source, connection, next)) ?? false;
  }

  setConnectionTrapState(source, reference, state) {
    const connection = this.#knownConnection(source, reference);
    return connection?.setTrapState(state, this.#state.connectionTraps[connection.id],
      next => this.#recordConnectionTrap(source, connection, next)) ?? false;
  }

  #recordConnectionTrap(source, connection, next) {
    return this.#recordChange({ type: "change-connection-trap", from: source,
      to: connection.destinationsFrom(source)[0], connector: connection.id }, [
      this.#change("connectionTraps", next, connection.id)
    ]);
  }

  isSecretDiscovered(id) {
    const secret = this.#adventure.secrets.get(id);
    return secret?.flag === undefined
      ? Object.hasOwn(this.#state.secretEntrances, id)
      : this.#state.flags[secret.flag] === true;
  }

  discoveredRoutes() {
    return discoveredRoutes(this.#adventure, this.#state);
  }

  sightedTiles() {
    return sightedTiles(this.#adventure, this.#state);
  }

  shadowTiles() {
    return shadowTiles(this.#adventure, this.#state);
  }

  #syncTileVisibility() {
    const revealed = this.revealedTiles;
    const shadows = this.shadowTiles();
    const sights = this.sightedTiles();
    for (const id of this.#adventure.tiles.keys()) {
      const tile = this.tile(id);
      const sighted = sights.has(id);
      if (revealed.has(id) || sighted || shadows.has(id)) tile.show({ sighted });
      else tile.hide();
    }
  }

  trapsAt(tile, markers) {
    return trapsAt(tile, markers, this.#state.positions);
  }

  get canUndo() {
    return this.#historyCursor > 0;
  }

  get canRedo() {
    return this.#historyCursor < this.#changeLog.length;
  }

  get lastHistoryStep() {
    return this.#lastHistoryStep && { ...this.#lastHistoryStep };
  }

  get lastLocationEvents() {
    return this.#lastLocationEvents;
  }

  serialize() {
    return JSON.stringify({
      ...this.#state,
      changeLog: { version: 1, cursor: this.#historyCursor, entries: this.#changeLog }
    });
  }

  explorationActions() {
    return this.#changeLog.slice(0, this.#historyCursor)
      .filter(entry => !entry.inconsistent)
      .map(entry => entry.action)
      .filter(action => ["reveal-tile", "traverse-stairs", "exit-dungeon"].includes(action.type) ||
        action.type === "travel-connection" || action.type === "teleport" || (action.type === "resolve-trap" && action.to) ||
        (action.type === "move-marker" && action.category === "party"))
      .map(action => ({ ...action }));
  }

  actor(id) {
    const entity = this.marker(id);
    if (!entity) return undefined;
    if (entity.type === "party") {
      return new Party(id, this, {
        members: () => this.rosterFor(id),
        add: (pc, tile) => this.#addMarker(pc, tile, id),
        rejoin: pc => this.#rejoinParty(pc, id),
        detach: pc => this.#detachPC(id, pc)
      });
    }
    if (entity.type === "trap") {
      return new Trap(id, this, (action, status, travel) =>
        this.#commitLocation(action, travel, [this.#change("trapResolutions", status, id)]));
    }
    if (entity.type === "teleport") return new TeleportMarker(id, this);
    if (entity.type === "cutscene") return new Cutscene(id, this, scene => this.#completeRewardEvent(scene));
    if (!isCharacter(entity)) return new Actor(id, this);
    return this.#characterActor(entity);
  }

  #characterActor(entity, readRecord) {
    const { id } = entity;
    const recordStats = (stats, event) => {
      return this.#recordChange({ type: "character-stats", marker: id }, [this.#change("characterStats", stats, id)],
        [], event ? [{ ...event, name: entity.name }] : []);
    };
    return entity.type === "monster"
      ? new Monster(id, this, recordStats, monster => this.#completeRewardEvent(monster))
      : new Character(id, this, recordStats, readRecord);
  }

  combatActor(id) {
    const row = this.initiative.view.rows.find(row => row.characters.some(actor => actor.id === id));
    const entity = row && this.#storedMarker(id);
    return isCharacter(entity) ? this.#characterActor(entity, () => this.#storedMarker(id)) : undefined;
  }

  tile(id) {
    if (!this.#adventure.tiles.has(id)) return undefined;
    if (!this.#tiles.has(id)) {
      this.#tiles.set(id, new Tile(id, this, this.#adventure, (action, transaction) => this.#commitLocation(action, transaction)));
    }
    return this.#tiles.get(id);
  }

  #initiativeCombatants(state = this.#state) {
    const markers = this.#mapMarkers(state);
    const parties = new Map();
    for (const marker of markers.filter(({ type }) => type === "party")) {
      const tile = this.#positionIn(state, marker.id);
      if (!parties.has(tile)) parties.set(tile, []);
      parties.get(tile).push(marker.id);
    }

    const combatants = new Map();
    const add = (record, party) => {
      const { id, name, type } = record;
      const tile = this.#positionIn(state, id);
      const localParties = parties.get(tile);
      const localParty = type === "pc" && localParties?.length === 1 ? localParties[0] : undefined;
      const { hitPoints, maxHitPoints } = isCharacter(record) ? characterStatsFor(record) : {};
      combatants.set(id, { id, name, type, tile, party: party ?? localParty, hitPoints, maxHitPoints,
        bonus: Number.isSafeInteger(record.initiativeBonus) ? record.initiativeBonus : 0,
        revealed: state === this.#state ? this.tile(tile)?.visibility === "explored" : state.revealed.includes(tile) });
    };
    for (const marker of markers) {
      if (marker.type === "party") {
        add(marker);
        for (const member of this.#partyMembers(state, marker.id)) add(member, marker.id);
      } else if (isCharacter(marker)) {
        add(marker);
      }
    }
    return combatants;
  }

  createCombatant(entity, tile) {
    if (!isCharacter(entity) || !this.isExplored(tile)) return false;
    const before = this.#state.initiative;
    const after = this.initiative.withCombatant(entity.id, tile);
    return this.#addMarker(entity, tile, undefined, after, this.initiative.addedEvents(before, after));
  }

  moveMarker(id, destination) {
    const tile = this.tile(destination);
    const travel = tile && this.actor(id)?.moveTo(tile);
    return travel?.ok ? travel.events.at(-1).traps : undefined;
  }

  changeExploration(id, reveal) {
    const tile = this.tile(id);
    if (!tile) return false;
    return reveal ? tile.reveal() : tile.conceal();
  }

  discoverableConnectionsAt(tile) {
    if (!this.isExplored(tile)) return [];
    return (this.#adventure.secretEntrances.get(tile) ?? []).filter(connection =>
      !this.isSecretDiscovered(connection.secret.id));
  }

  discoverSecret(id, tile) {
    const connector = this.discoverableConnectionsAt(tile).find(connection => connection.secret.id === id);
    return connector ? this.discoverConnection(tile, connector.id) : false;
  }

  discoverConnection(tile, id) {
    const connection = this.discoverableConnectionsAt(tile).find(connector => connector.id === id);
    return connection?.discover(tile, (secret, from) => {
      const changes = [this.#change("secretEntrances", from, secret.id)];
      if (secret.flag !== undefined) changes.push(this.#change("flags", true, secret.flag));
      return this.#recordChange({ type: "discover-secret", secret: secret.id, tile: from, connector: id }, changes);
    }) ?? false;
  }

  toggleFlag(flag, tile) {
    return this.tile(tile)?.activateFeature(flag) ?? false;
  }

  addMarker(entity, tile, partyId) {
    if (partyId === undefined) return this.#addMarker(entity, tile);
    const location = this.tile(tile);
    return Boolean(location && this.actor(partyId)?.addMember?.(entity, location));
  }

  #addMarker(entity, tile, partyId, initiative, events = []) {
    if (!this.#adventure.tiles.has(tile) || !namedRecord(entity) || !markerTypes.includes(entity.type) ||
        !validMarkerDetails(entity) || this.#adventure.entities.has(entity.id) ||
        this.#state.addedMarkers.some(item => item.id === entity.id)) return false;
    const changes = [
      this.#change("addedMarkers", [...this.#state.addedMarkers, entity]),
      this.#change("positions", tile, entity.id),
      this.#change("notes", "", entity.id)
    ];
    if (partyId !== undefined) {
      changes.push(this.#change("partyMembership", partyId, entity.id));
    }
    if (initiative) changes.push(this.#change("initiative", initiative));
    return this.#recordChange({ type: "add-marker", marker: entity.id, category: entity.type, name: entity.name, tile }, changes, [], events);
  }

  editMarker(id, details) {
    const entity = this.marker(id);
    if (!entity || entity.fixed || !validMarkerDetails(details) || details.type === "room") return false;
    const previous = { ...entity, useDefaultImage: entity.useDefaultImage === true, ...trapFields(entity) };
    const updatedMarker = { ...details, useDefaultImage: details.useDefaultImage === true };
    const keys = new Set([...Object.keys(updatedMarker), ...(updatedMarker.eventFieldsEdited ? Object.keys(eventFields(previous)) : [])]);
    keys.delete("eventFieldsEdited");
    if (![...keys].some(key => JSON.stringify(updatedMarker[key]) !== JSON.stringify(previous[key]))) return false;
    const changes = [this.#change("markerEdits", updatedMarker, id)];
    if (entity.type === "party" && updatedMarker.type !== "party") {
      changes.push(...this.rosterFor(id).flatMap(pc => this.#detachChanges(pc.id, id)));
    }
    if (Object.hasOwn(this.#state.trapResolutions, id)) changes.push(this.#change("trapResolutions", null, id));
    return this.#recordChange({ type: "edit-marker", marker: id }, changes);
  }

  partiesToRejoin(id) {
    const pc = this.actor(id);
    if (pc?.record?.type !== "pc" || !pc.location) return [];
    return this.travelersAt(pc.location.id).filter(entity => this.actor(entity.id)?.canRejoin?.(pc));
  }

  rosterFor(partyId) {
    if (this.marker(partyId)?.type !== "party") return [];
    return this.#partyMembers(this.#state, partyId);
  }

  #partyMembers(state, partyId) {
    return Object.entries(state.partyMembership)
      .filter(([, carrier]) => carrier === partyId)
      .map(([id]) => this.#storedMarker(id, state))
      .filter(entity => entity?.type === "pc");
  }

  rejoinParty(pcId, partyId) {
    return this.actor(partyId)?.rejoinMember?.(this.actor(pcId)) ?? false;
  }

  #rejoinParty(pcId, partyId) {
    return this.#recordChange({ type: "rejoin-party", marker: pcId, party: partyId }, [
      this.#change("partyMembership", partyId, pcId)
    ]);
  }

  detachPC(partyId, pcId) {
    return this.actor(partyId)?.detachMember?.(pcId) ?? false;
  }

  #detachPC(partyId, pcId) {
    return this.#recordChange({ type: "detach-pc", marker: pcId, party: partyId }, this.#detachChanges(pcId, partyId));
  }

  #detachChanges(pcId, partyId) {
    return [
      this.#change("partyMembership", null, pcId),
      this.#change("positions", this.positionOf(partyId), pcId)
    ];
  }

  #removalChanges(id) {
    const changeMarkers = this.#adventure.entities.has(id)
      ? this.#change("removedMarkers", [...this.#state.removedMarkers, id])
      : this.#change("addedMarkers", this.#state.addedMarkers.filter(item => item.id !== id));
    const changes = [changeMarkers, this.#change("positions", null, id), this.#change("notes", null, id)];
    changes.push(...this.rosterFor(id).flatMap(pc => this.#detachChanges(pc.id, id)));
    if (Object.hasOwn(this.#state.markerEdits, id)) changes.push(this.#change("markerEdits", null, id));
    if (Object.hasOwn(this.#state.characterStats, id)) changes.push(this.#change("characterStats", null, id));
    if (Object.hasOwn(this.#state.trapResolutions, id)) changes.push(this.#change("trapResolutions", null, id));
    return changes;
  }

  removeMarker(id) {
    const entity = this.marker(id);
    if (!entity || entity.fixed) return false;
    const action = { type: "remove-marker", marker: id, tile: this.positionOf(id) };
    return this.#recordChange(action, this.#removalChanges(id));
  }

  completeEvent(id) {
    const actor = this.actor(id);
    if (actor instanceof Monster) return actor.defeat();
    return actor instanceof Cutscene && actor.finish();
  }

  #completeRewardEvent(entity) {
    const { id } = entity;
    const changes = this.#removalChanges(id);
    if (entity.loot || entity.xp !== undefined) {
      const award = { name: entity.name, loot: entity.loot ?? "", xp: entity.xp };
      changes.push(this.#change("awards", [...this.#state.awards, award]));
    }
    return this.#recordChange({ type: "complete-event", marker: id, category: entity.type, tile: this.positionOf(id) }, changes);
  }

  beginOpening() {
    if (this.#publishingEvents || !this.#adventure.opening || this.#state.openingSeen) return false;
    this.#state.openingSeen = true;
    this.#emitEvents([this.#openingEvent()]);
    return true;
  }

  #openingEvent() {
    return { type: "adventureOpening", adventureId: this.#adventure.id };
  }

  travelersAt(tile) {
    return this.markers().filter(entity => !entity.fixed &&
      (entity.type === "party" || entity.type === "pc") && this.positionOf(entity.id) === tile);
  }

  exitAt(tile) {
    return this.tile(tile)?.exitMarker();
  }

  canExit(tile) {
    return this.tile(tile)?.canExit() ?? false;
  }

  exitDungeon(tile) {
    return this.tile(tile)?.exit() ?? false;
  }

  stairDestinations(source) {
    return this.tile(source)?.stairDestinations() ?? [];
  }

  travelActorsAt(tile) {
    return this.travelersAt(tile).map(({ id }) => this.actor(id));
  }

  traverseStairs(source, destination) {
    const travel = this.tile(destination)?.takeStairs(this.travelActorsAt(source));
    return travel?.ok ? travel.events.at(-1).traps : undefined;
  }

  canTeleportTo(tile) {
    return this.tile(tile)?.allowsTeleport() ?? false;
  }

  teleport(source, destination) {
    return this.tile(destination)?.teleport(this.travelActorsAt(source)).ok ?? false;
  }

  resolveTrap(id, status, destination) {
    return this.resolveTrapAction(id, status, destination).ok;
  }

  resolveTrapAction(id, status, destination) {
    const trap = this.actor(id);
    if (trap instanceof Trap) {
      if (status === "disarmed") return trap.disarm();
      if (status === "sprung") return trap.trigger(destination ?? null);
    }
    return { ok: false, reason: "The trap is resolved already or its destination is unavailable." };
  }

  #commitLocation(action, { moves = [], events = [], visibility, flagValue }, changes = []) {
    if (action.type === "toggle-flag") changes.push(this.#change("flags", flagValue, action.flag));
    changes.push(...moves.map(({ id, to }) => this.#change("positions", to, id)));
    if (action.type === "exit-dungeon") {
      changes.push(this.#change("departed", [...this.#state.departed, ...events[0].travelers]));
    }
    if (visibility) {
      const { tile, explored } = visibility;
      const revealed = this.#state.revealed;
      changes.push(this.#change("revealed", explored ? [...revealed, tile] : revealed.filter(id => id !== tile)));
    }
    return this.#recordChange(action, changes, events);
  }

  editNote(id, text) {
    if (this.#publishingEvents || !this.marker(id) || text === this.#state.notes[id]) return false;
    if (this.#editingNoteForMarkerId === id) {
      this.#changeLog[this.#historyCursor - 1].changes[0].after = text;
      this.#state.notes[id] = text;
      this.#emitEvents([{ type: "noteChanged", action: { type: "edit-note", marker: id } }]);
    } else {
      this.#recordChange({ type: "edit-note", marker: id }, [this.#change("notes", text, id)]);
    }
    return true;
  }

  finishEditingNote() {
    if (!this.#publishingEvents) this.#editingNoteForMarkerId = undefined;
  }

  restoreFog() {
    const revealed = this.#adventure.defaultRevealed;
    const current = this.#state.revealed;
    const changes = Object.keys(this.#state.secretEntrances).map(id => this.#change("secretEntrances", null, id));
    for (const { flag } of this.#adventure.secrets.values()) {
      if (flag === undefined) continue;
      const starting = this.#adventure.flags.get(flag);
      if (this.#state.flags[flag] !== starting) changes.push(this.#change("flags", starting, flag));
    }
    if (revealed.length !== current.length || !revealed.every(id => current.includes(id))) {
      changes.push(this.#change("revealed", [...revealed]));
    }
    if (!changes.length) return false;
    return this.#recordChange({ type: "restore-fog" }, changes);
  }

  #previouslyFoldedPCs() {
    const folded = new Set();
    for (const { action, changes, inconsistent } of this.#changeLog.slice(0, this.#historyCursor)) {
      if (inconsistent) continue;
      const removal = changes.find(change => change.field === "removedMarkers");
      if (!removal) continue;
      for (const id of folded) if (!removal.after.includes(id)) folded.delete(id);
      if (action.type === "restart-adventure") {
        const before = new Set(removal.before);
        for (const id of removal.after) if (!before.has(id)) folded.add(id);
      }
    }
    return folded;
  }

  restartAdventure() {
    const { entities, floors } = this.#adventure;
    const entryTileId = floors.values().next().value.ingress;
    const authored = [...entities.values()];
    const records = [...authored, ...this.#state.addedMarkers].map(entity => this.#resolvedMarker(entity));
    const removed = new Set(this.#state.removedMarkers);
    // Departed parties can return. Deleted parties only return as the authored fallback.
    const currentParties = records.filter(entity => entity.type === "party" && !entity.fixed && !removed.has(entity.id));
    const preservedPartyIds = new Set(currentParties.map(entity => entity.id));
    const fallback = currentParties.length ? undefined : authored.find(entity => entity.type === "party" && !entity.fixed);
    const parties = new Set([...preservedPartyIds, ...(fallback ? [fallback.id] : [])]);

    const previouslyFoldedPCIds = records.some(entity => entity.type === "pc" && removed.has(entity.id))
      ? this.#previouslyFoldedPCs() : new Set();
    const pcs = records.filter(entity => entity.type === "pc" && !entity.fixed && !parties.has(entity.id) &&
      (!removed.has(entity.id) || previouslyFoldedPCIds.has(entity.id)));
    const pcIds = new Set(pcs.map(entity => entity.id));
    const reset = authored.filter(entity => !["pc", "party"].includes(entity.type) &&
      !pcIds.has(entity.id) && !preservedPartyIds.has(entity.id));
    if (fallback) reset.push(fallback);
    const returningMarkerIds = new Set([...reset.map(entity => entity.id), ...parties, ...(parties.size ? pcIds : [])]);

    const changes = [];
    const nextRemoved = [...removed].filter(id => !returningMarkerIds.has(id));
    if (nextRemoved.length !== removed.size) changes.push(this.#change("removedMarkers", nextRemoved));
    const departed = this.#state.departed.filter(id => !returningMarkerIds.has(id));
    if (departed.length !== this.#state.departed.length) changes.push(this.#change("departed", departed));

    for (const pc of pcs) {
      const membership = Object.hasOwn(this.#state.partyMembership, pc.id) ? this.#state.partyMembership[pc.id] : null;
      if (parties.has(membership)) continue;
      const carrier = currentParties.find(party => this.positionOf(party.id) === this.positionOf(pc.id))?.id ??
        parties.values().next().value ?? null;
      if (membership !== carrier) changes.push(this.#change("partyMembership", carrier, pc.id));
    }
    for (const id of parties) {
      if (this.positionOf(id) !== entryTileId) changes.push(this.#change("positions", entryTileId, id));
    }
    for (const entity of reset) {
      const { id } = entity;
      if (!parties.has(id) && !entity.fixed && this.positionOf(id) !== entity.tile) {
        changes.push(this.#change("positions", entity.tile, id));
      }
      for (const field of ["markerEdits", "trapResolutions", "characterStats"]) {
        if (Object.hasOwn(this.#state[field], id)) changes.push(this.#change(field, null, id));
      }
    }
    if (this.#state.initiative.entries.length || this.#state.initiative.tile || this.#state.initiative.battlefield?.length) {
      const { dice, order, mode = "individual", cadence = "once", method = "manual" } = this.#state.initiative;
      changes.push(this.#change("initiative", { ...initialInitiative(), dice, order, mode, cadence, method }));
    }
    if (!changes.length) return this.beginOpening();
    const events = this.initiative.endEvents("restart");
    if (this.#adventure.opening && !this.#state.openingSeen) {
      changes.push(this.#change("openingSeen", true));
      events.push(this.#openingEvent());
    }
    return this.#recordChange({ type: "restart-adventure" }, changes, [], events);
  }

  clearMarkers() {
    const movable = this.markers().filter(entity => !entity.fixed);
    if (!movable.length) return false;
    const roster = movable.flatMap(entity => this.rosterFor(entity.id));
    const removed = [...this.#state.removedMarkers, ...movable.map(entity => entity.id), ...roster.map(pc => pc.id)];
    return this.#recordChange({ type: "clear-markers" }, [
      this.#change("removedMarkers", removed),
      ...roster.map(pc => this.#change("partyMembership", null, pc.id))
    ]);
  }

  resetNotes() {
    const changes = Object.keys(this.#state.notes).filter(id => this.#state.notes[id]).map(id => this.#change("notes", "", id));
    if (!changes.length) return false;
    return this.#recordChange({ type: "reset-notes" }, changes);
  }

  undo() {
    return this.#stepHistory(-1);
  }

  redo() {
    return this.#stepHistory(1);
  }

  #stepHistory(step) {
    if (this.#publishingEvents) {
      this.#pendingHistorySteps.push(step);
      return false;
    }
    this.#lastLocationEvents = [];
    const undoing = step < 0;
    const direction = undoing ? "before" : "after";
    let skipped = 0;
    let applied = false;
    let action;
    while (undoing ? this.canUndo : this.canRedo) {
      const index = undoing ? this.#historyCursor - 1 : this.#historyCursor;
      const entry = this.#changeLog[index];
      this.#historyCursor += step;
      const changes = entry.inconsistent ? undefined : this.#historyChanges(entry, direction);
      if (!changes) {
        entry.inconsistent = true;
        skipped += 1;
        continue;
      }
      this.#applyChanges(changes, direction);
      applied = true;
      action = entry.action;
      break;
    }
    this.#lastHistoryStep = { applied, skipped };
    if (applied || skipped) {
      this.finishEditingNote();
      this.#emitEvents([{ type: "historyStepped", direction: undoing ? "undo" : "redo", applied, skipped, action }]);
      return true;
    }
    return false;
  }

  #historyChanges(entry, direction) {
    const { type, marker } = entry.action;
    if (["edit-note", "edit-marker", "move-marker"].includes(type) && !this.marker(marker)) return undefined;
    if (type === "character-stats" && !isCharacter(this.#storedMarker(marker))) return undefined;

    const additions = entry.changes.find(change => change.field === "addedMarkers");
    const opposite = direction === "before" ? "after" : "before";
    const markerIds = new Set([
      ...this.#adventure.entities.keys(),
      ...[...(additions?.[direction] ?? this.#state.addedMarkers), ...(additions?.[opposite] ?? [])].map(({ id }) => id)
    ]);
    for (const change of entry.changes) {
      if (["positions", "trapResolutions", "partyMembership", "markerEdits", "characterStats"].includes(change.field) &&
          !markerIds.has(change.id)) return undefined;
      if (["departed", "removedMarkers"].includes(change.field)) {
        const before = new Set(change.before);
        const after = new Set(change.after);
        if (change.before.some(id => !after.has(id) && !markerIds.has(id)) ||
            change.after.some(id => !before.has(id) && !markerIds.has(id))) return undefined;
      }
    }
    const membership = entry.changes.filter(change => change.field === "partyMembership" && change[direction] !== null);
    if (membership.length) {
      const records = new Map(this.#adventure.entities);
      for (const entity of additions?.[direction] ?? this.#state.addedMarkers) records.set(entity.id, entity);
      const edits = new Map(entry.changes.filter(change => change.field === "markerEdits")
        .map(change => [change.id, change[direction]]));
      const hasType = (id, type) => {
        const entity = records.get(id);
        const edit = edits.has(id) ? edits.get(id) : this.#state.markerEdits[id];
        return entity && !entity.fixed && (edit?.type ?? entity.type) === type;
      };
      if (!membership.every(change => hasType(change.id, "pc") && hasType(change[direction], "party"))) return undefined;
    }
    if (!additions) return entry.changes;
    const existing = new Set(additions[opposite].map(entity => entity.id));
    const positions = new Map(entry.changes.filter(change => change.field === "positions")
      .map(change => [change.id, change[direction]]));
    const restored = [];
    for (const entity of additions[direction]) {
      const tile = positions.has(entity.id) ? positions.get(entity.id) : this.positionOf(entity.id);
      if (this.#adventure.tiles.has(tile)) restored.push(entity);
      else if (!existing.has(entity.id)) return undefined;
    }
    // A missing position on an unchanged marker should not block an unrelated add or removal.
    return entry.changes.map(change => change === additions ? { ...change, [direction]: restored } : change);
  }

  #resolvedMarker(entity, state = this.#state) {
    const edited = this.#editedMarker(entity, state);
    if (isCharacter(edited) && Object.hasOwn(state.characterStats, edited.id)) {
      return { ...edited, ...state.characterStats[edited.id] };
    }
    if (edited?.type !== "trap" || !Object.hasOwn(state.trapResolutions, edited.id)) return edited;
    return { ...edited, trapState: state.trapResolutions[edited.id] };
  }

  #editedMarker(entity, state) {
    if (!entity || !Object.hasOwn(state.markerEdits, entity.id)) return entity;
    const details = state.markerEdits[entity.id];
    const { name, type, description, image } = details;
    const imageAlt = image === entity.image && (image || type === entity.type) ? entity.imageAlt : undefined;
    const base = { ...entity };
    if (isCharacter(entity) && entity.hitPoints === undefined && entity.maxHitPoints === undefined) {
      const { hitPoints, maxHitPoints } = characterStatsFor(entity);
      if (maxHitPoints !== undefined) Object.assign(base, { hitPoints, maxHitPoints });
    }
    if (details.eventFieldsEdited || type !== entity.type) {
      for (const key of Object.keys(eventFields(entity))) delete base[key];
    }
    return {
      ...base, ...eventFields(details), name, type, description, image, imageAlt,
      useDefaultImage: details.useDefaultImage === true, trigger: details.trigger, trapState: details.trapState
    };
  }

  markers() {
    return this.#mapMarkers(this.#state);
  }

  #mapMarkers(state) {
    const removed = new Set([...state.removedMarkers, ...state.departed]);
    return [...this.#adventure.entities.values(), ...state.addedMarkers]
      .filter(entity => !removed.has(entity.id) && !Object.hasOwn(state.partyMembership, entity.id))
      .map(entity => this.#resolvedMarker(entity, state));
  }

  marker(id) {
    if (Object.hasOwn(this.#state.partyMembership, id)) return undefined;
    return this.#storedMarker(id);
  }

  #storedMarker(id, state = this.#state) {
    if (state.removedMarkers.includes(id) || state.departed.includes(id)) return undefined;
    const entity = this.#adventure.entities.get(id) ?? state.addedMarkers.find(item => item.id === id);
    return this.#resolvedMarker(entity, state);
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
    fresh.openingSeen = saved.openingSeen !== false;
    if (validInitiative(saved.initiative)) fresh.initiative = saved.initiative;
    this.#restoreChangeLog(saved.changeLog);
    if (Array.isArray(saved.rolls)) fresh.rolls = saved.rolls.filter(roll =>
      roll && typeof roll.label === "string" && typeof roll.result === "string" && typeof roll.time === "string");
    if (Array.isArray(saved.awards)) fresh.awards = saved.awards.filter(validAward);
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
    const knownMarkerIds = new Set(adventure.entities.keys());
    if (Array.isArray(saved.addedMarkers)) {
      for (const entity of saved.addedMarkers) {
        if (!namedRecord(entity) || knownMarkerIds.has(entity.id) || !markerTypes.includes(entity.type) ||
            !adventure.tiles.has(saved.positions?.[entity.id]) || typeof entity.description !== "string" ||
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
      const savedPosition = saved.positions?.[id];
      const tile = legacy && Array.isArray(savedPosition) ? legacyTile(adventure, savedPosition.join(",")) : savedPosition;
      if (adventure.tiles.has(tile) && !adventure.entities.get(id)?.fixed) fresh.positions[id] = tile;
      fresh.notes[id] = typeof saved.notes?.[id] === "string" ? saved.notes[id] : "";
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
    return fresh;
  }

  #restoreChangeLog(log) {
    if (log?.version !== 1 || !Array.isArray(log.entries) ||
        !Number.isInteger(log.cursor) || log.cursor < 0 || log.cursor > log.entries.length) return;
    this.#changeLog = log.entries.map(entry => this.#restoreHistoryEntry(entry));
    this.#historyCursor = log.cursor;
  }

  #restoreHistoryEntry(entry) {
    const adventure = this.#adventure;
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
    if (!changes.every(change => validChange(adventure, change))) {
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

  #change(field, after, id = null) {
    const before = id === null ? this.#state[field] :
      (Object.hasOwn(this.#state[field], id) ? this.#state[field][id] : null);
    return { field, id, before, after };
  }

  #applyChanges(changes, direction) {
    this.#state = this.#projectChanges(changes, direction);
    if (changes.some(({ field }) => ["revealed", "flags", "secretEntrances", "connectionStates"].includes(field))) {
      this.#syncTileVisibility();
    }
  }

  #projectChanges(changes, direction) {
    const projected = { ...this.#state };
    const copied = new Set();
    for (const { field, id, [direction]: value } of changes) {
      if (id === null) {
        projected[field] = value;
        continue;
      }
      if (!copied.has(field)) {
        projected[field] = { ...projected[field] };
        copied.add(field);
      }
      if (value === null) delete projected[field][id];
      else projected[field][id] = value;
    }
    return projected;
  }

  #recordChange(action, changes, locationEvents = [], events = []) {
    if (this.#publishingEvents) return false;
    if (this.#state.initiative.entries.length && !changes.some(({ field }) => field === "initiative") &&
        changes.some(({ field }) => ["addedMarkers", "removedMarkers", "markerEdits", "partyMembership",
          "departed", "positions"].includes(field))) {
      const projected = this.#projectChanges(changes, "after");
      const plan = this.initiative.planMapChange(this.#initiativeCombatants(projected), action.type);
      if (plan) {
        changes.push(this.#change("initiative", plan.state));
        events = [...events, ...plan.events];
      }
    }
    this.#lastLocationEvents = locationEvents;
    this.#editingNoteForMarkerId = action.type === "edit-note" ? action.marker : undefined;
    this.#changeLog.splice(this.#historyCursor, this.#changeLog.length - this.#historyCursor, { action, changes });
    this.#applyChanges(changes, "after");
    this.#historyCursor += 1;
    this.#emitEvents([...committedEvents(action, changes, locationEvents), ...events]);
    return true;
  }
}
