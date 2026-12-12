import { committedEvents } from "./session-events.js?v=investigation";
import { eventFields } from "./event-data.js";
import { markerTypes, namedRecord, trapFields, validMarkerDetails } from "./adventure.js";
import { connectionConditionOpen, connectionsFrom, connectionState, discoveredRoutes, shadowTiles, sightedTiles, tilePresentation, trapsAt } from "./rules.js";
import { initialInitiative, InitiativeTracker } from "./initiative.js";
import { Tile } from "./location.js";
import { Actor, Character, Cutscene, Monster, Party, TeleportMarker, Trap, characterStatsFor, isCharacter } from "./actor.js";
import { readSessionSave, serializeSessionSave } from "./session-save.js?v=active-traveler";
import { alternativeRuling, makeDiceCheck } from "./dice-checks.js?v=dice-checks";
import { createSessionWorkspace } from "./workspace.js?v=gm-key-review";

function isClearableMarker({ fixed, type }) {
  return !fixed && type !== "party" && type !== "pc";
}

// Owns live adventure state and the reversible changes produced by GM commands.
export class Session {
  #adventure;
  #workspaceTabs;
  #state;
  #changeLog;
  #historyCursor; // Index of the next entry to redo.
  #editingNoteForMarkerId;
  #lastHistoryStep;
  #lastLocationEvents = [];
  #tiles = new Map();
  #publishingEvents = false;
  #pendingHistorySteps = [];
  #flushingHistorySteps = false;
  events = new EventTarget();
  combatEvents = this.events;

  constructor(adventure, manifestURL, readSave, { settings = {} } = {}) {
    this.#adventure = adventure;
    const { storageKey, state, history } = readSessionSave(adventure, manifestURL, readSave);
    this.storageKey = storageKey;
    this.#state = state;
    this.#changeLog = history.entries;
    this.#historyCursor = history.cursor;
    this.#syncTileVisibility();
    this.initiative = new InitiativeTracker(() => this.#state.initiative, () => this.#initiativeCombatants(),
      (next, { rolls, events }) => {
        if (this.#publishingEvents) return false;
        const rollEvents = this.#appendRolls(rolls);
        return this.#recordChange({ type: "initiative" }, [this.#change("initiative", next)], [], [...rollEvents, ...events]);
      });

    this.#workspaceTabs = createSessionWorkspace(this, adventure, settings);
    this.events.addEventListener("combatBegin", () => {
      if (this.#workspaceTabs.active.id !== "initiative") this.#workspaceTabs.activate("initiative", { focus: true });
    });
  }

  tabs() {
    return this.#workspaceTabs;
  }

  // Listeners see committed state. Undo and Redo requested during delivery wait for the whole batch.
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

  rollCheck({ code, roller, hidden, description, target, difficulty }) {
    const tabs = this.tabs();
    const player = tabs.playerView;
    if (difficulty !== undefined && !Number.isSafeInteger(difficulty)) return false;
    const { choices } = tabs.get("dice").data;
    const label = choices.find(choice => choice.id === roller)?.name ?? (player ? "Player" : "GM");
    const rollUnder = Boolean(tabs.get("settings").state.goldBoxCharacterCreation);
    const roll = makeDiceCheck({ code, label, hidden: !player && hidden === true,
      description: description.trim(), target: target.trim(), difficulty, rollUnder });
    return Boolean(roll && this.logRolls([roll]));
  }

  editRollNote(index, note) {
    const roll = this.#state.rolls[index];
    if (!roll || (this.tabs().playerView && roll.hidden !== false) || this.#publishingEvents) return false;
    roll.note = note.trim();
    return true;
  }

  toggleRollRuling(index) {
    const roll = this.#state.rolls[index];
    if (!roll || this.tabs().playerView || this.#publishingEvents) return false;
    const ruling = alternativeRuling(roll);
    if (!ruling) return false;
    roll.ruling = roll.ruling ? undefined : ruling;
    return true;
  }

  logRoll(label, result) {
    return this.logRolls([{ label, result }]);
  }

  logRolls(rolls) {
    if (this.#publishingEvents || !rolls.length) return false;
    this.#emitEvents(this.#appendRolls(rolls));
    return true;
  }

  // The dice log records actual rolls even when their effects are undone.
  #appendRolls(rolls) {
    const time = new Date().toISOString();
    const records = rolls.map(roll => ({ ...roll, time }));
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
    return [...connectionsFrom(this.#adventure, this.#state, tile)].map(({ connection, destination }) => {
      const { id } = connection;
      const state = connectionState(this.#state, connection);
      const conditionOpen = connectionConditionOpen(this.#adventure, this.#state, tile, destination);
      const visibility = this.tile(destination).visibility;
      const destinationName = visibility === "explored" || visibility === "sighted"
        ? this.tilePresentation(destination).name : "an unexplored area";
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
    const partyLocations = new Set(this.markers().filter(marker => marker.type === "party")
      .map(marker => this.positionOf(marker.id)));
    return sightedTiles(this.#adventure, this.#state, partyLocations);
  }

  shadowTiles() {
    return shadowTiles(this.#adventure, this.#state);
  }

  // Derive displayed fog and sight lines from saved exploration and the current map.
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
    return serializeSessionSave(this.#state, this.#changeLog, this.#historyCursor);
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
      ? new Monster(id, this, recordStats, monster => this.#completeRewardEvent(monster),
        details => this.editMarker(id, details))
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
      // An unassigned PC can share a party turn when there is exactly one party on the tile.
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

  combatSetupFor(markerId) {
    const target = this.actor(markerId);
    const tile = target?.location;
    if (!tile || !this.isExplored(tile.id) ||
        (!isCharacter(target.record) && target.record.type !== "party")) return undefined;
    const active = this.activeTraveler();
    const candidates = this.markers().filter(record => !record.fixed &&
      (isCharacter(record) || record.type === "party") && this.isExplored(this.positionOf(record.id)));
    const party = active?.record?.type === "party" ? active :
      this.actor(candidates.find(record => record.type === "party")?.id) ?? active;
    const required = !this.travelersAt(tile.id).length && party?.location !== tile ? party : undefined;
    const approach = required ? tile.planTravel([required], "explore") : undefined;
    return {
      tile,
      required,
      approach,
      choices: candidates.filter(record => this.positionOf(record.id) !== tile.id && record.id !== required?.id)
    };
  }

  startCombatWith(markerId, additionalIds = []) {
    const setup = this.combatSetupFor(markerId);
    if (!setup) return false;
    const { tile, required, approach, choices } = setup;
    const extra = additionalIds.map(id => this.actor(choices.find(record => record.id === id)?.id));
    if (extra.some(actor => !actor)) return false;
    const placed = [...(required && !approach.ok ? [required] : []), ...extra];
    const plans = [];
    if (approach?.ok) plans.push(approach);
    if (placed.length) {
      const placement = tile.planTravel(placed, "combat");
      if (!placement.ok) return false;
      plans.push(placement);
    }
    const changes = plans.flatMap(plan => plan.moves.map(({ id, to }) => this.#change("positions", to, id)));
    const combatants = this.#initiativeCombatants(this.#projectChanges(changes, "after"));
    const ids = [...combatants.values()].filter(actor => actor.tile === tile.id).map(actor => actor.id);
    const battle = this.initiative.planStart(ids, tile.id, combatants);
    changes.push(this.#change("initiative", battle.state));
    const events = plans.flatMap(plan => plan.events.filter(event => event.type === "leave"));
    const arrivals = plans.flatMap(plan => plan.events.filter(event => event.type === "arrive"));
    if (arrivals.length) {
      const travelers = arrivals.flatMap(event => event.travelers);
      const traps = new Map(arrivals.flatMap(event => event.traps).map(trap => [trap.id, trap]));
      events.push({ ...arrivals[0], travelers, traps: [...traps.values()] });
    }
    return this.#recordChange({ type: "initiative", marker: markerId, tile: tile.id }, changes, events, battle.events);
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
    if (updatedMarker.type !== "feature" && Object.hasOwn(this.#state.claimedFeatures, id)) {
      changes.push(this.#change("claimedFeatures", null, id));
    }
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

  clearPartyRoster(partyId) {
    const party = this.marker(partyId);
    if (party?.type !== "party" || party.fixed) return false;
    const roster = this.rosterFor(partyId);
    if (!roster.length) return false;
    const removed = [...this.#state.removedMarkers, ...roster.map(pc => pc.id)];
    return this.#recordChange({ type: "clear-party-roster", party: partyId }, [
      this.#change("removedMarkers", removed),
      ...roster.map(pc => this.#change("partyMembership", null, pc.id))
    ]);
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
    if (Object.hasOwn(this.#state.claimedFeatures, id)) changes.push(this.#change("claimedFeatures", null, id));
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

  claimFeatureLoot(id) {
    const feature = this.marker(id);
    if (feature?.type !== "feature" || !this.isExplored(this.positionOf(id)) ||
        this.#state.claimedFeatures[id] || (!feature.loot?.trim() && feature.xp === undefined)) return false;
    return this.#recordChange({ type: "claim-feature-loot", marker: id, tile: this.positionOf(id) }, [
      this.#change("claimedFeatures", true, id),
      this.#rewardChange(feature)
    ]);
  }

  #rewardChange(entity) {
    const award = { name: entity.name, loot: entity.loot ?? "", xp: entity.xp };
    return this.#change("awards", [...this.#state.awards, award]);
  }

  #completeRewardEvent(entity) {
    const { id } = entity;
    const changes = this.#removalChanges(id);
    if (entity.loot || entity.xp !== undefined) changes.push(this.#rewardChange(entity));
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

  travelerChoices() {
    const travelers = this.markers().filter(({ type, fixed }) => !fixed && (type === "party" || type === "pc"));
    const parties = travelers.filter(({ type }) => type === "party");
    return [
      ...parties.flatMap(party => [party, ...this.rosterFor(party.id).filter(pc => !pc.fixed)]),
      ...travelers.filter(({ type }) => type === "pc")
    ];
  }

  get activeTravelerId() {
    const travelers = this.travelerChoices();
    return travelers.find(({ id }) => id === this.#state.activeTravelerId)?.id ?? travelers[0]?.id;
  }

  selectActiveTraveler(id) {
    if (!this.travelerChoices().some(traveler => traveler.id === id)) return false;
    this.#state.activeTravelerId = id;
    return true;
  }

  activeTraveler() {
    const id = this.activeTravelerId;
    return this.actor(this.#state.partyMembership[id] ?? id);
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
    // Keep the original text so a continuous typing session takes one Undo.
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
      for (const field of ["markerEdits", "trapResolutions", "characterStats", "claimedFeatures"]) {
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

  get canClearMarkers() {
    return this.markers().some(isClearableMarker);
  }

  clearMarkers() {
    const clearable = this.markers().filter(isClearableMarker);
    if (!clearable.length) return false;
    const removed = [...this.#state.removedMarkers, ...clearable.map(entity => entity.id)];
    return this.#recordChange({ type: "clear-markers" }, [this.#change("removedMarkers", removed)]);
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
      // Advance past incompatible entries so later Undo and Redo calls can reach valid changes.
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

  // The save reader checks the entry's shape. Replay also needs its markers and targets to exist.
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
      if (["positions", "trapResolutions", "partyMembership", "markerEdits", "characterStats", "claimedFeatures"].includes(change.field) &&
          !markerIds.has(change.id)) return undefined;
      if (["departed", "removedMarkers"].includes(change.field)) {
        const before = new Set(change.before);
        const after = new Set(change.after);
        if (change.before.some(id => !after.has(id) && !markerIds.has(id)) ||
            change.after.some(id => !before.has(id) && !markerIds.has(id))) return undefined;
      }
    }
    // Validate membership against the marker records and edits this same history step would restore.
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
    if (edited?.type === "feature" && state.claimedFeatures[edited.id]) return { ...edited, lootClaimed: true };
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

  #change(field, after, id = null) {
    const before = id === null ? this.#state[field] :
      (Object.hasOwn(this.#state[field], id) ? this.#state[field][id] : null);
    return { field, id, before, after };
  }

  #applyChanges(changes, direction) {
    this.#state = this.#projectChanges(changes, direction);
    if (changes.some(({ field }) => ["revealed", "flags", "secretEntrances", "connectionStates", "positions", "addedMarkers",
      "removedMarkers", "departed", "markerEdits"].includes(field))) {
      this.#syncTileVisibility();
    }
  }

  // Copy touched maps so a preview cannot mutate live state or the values stored in history.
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

    // A map edit and its resulting initiative changes belong in the same history entry.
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
    // A new command replaces any redo entries beyond the cursor.
    this.#changeLog.splice(this.#historyCursor, this.#changeLog.length - this.#historyCursor, { action, changes });
    this.#applyChanges(changes, "after");
    this.#historyCursor += 1;
    this.#emitEvents([...committedEvents(action, changes, locationEvents), ...events]);
    return true;
  }
}
