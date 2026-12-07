import { trapFields } from "./adventure.js";

export class Location {
  #visibility = "hidden";

  constructor(id) {
    this.id = id;
  }

  get visibility() {
    return this.#visibility;
  }

  show(visibility = "shadow") {
    this.#visibility = visibility;
  }

  hide() {
    this.#visibility = "hidden";
  }

  arrive(travelers) {
    return { type: "arrive", locationId: this.id, travelers: travelers.map(({ id }) => id) };
  }

  leave(travelers) {
    return { type: "leave", locationId: this.id, travelers: travelers.map(({ id }) => id) };
  }
}

export class Tile extends Location {
  #adventure;
  #commit;

  constructor(id, session, adventure, commit) {
    super(id);
    this.session = session;
    this.#adventure = adventure;
    this.#commit = commit;
  }

  show({ sighted = false } = {}) {
    super.show(this.session.isExplored(this.id) ? "explored" : sighted ? "sighted" : "shadow");
  }

  startCombat() {
    return this.session.isExplored(this.id) && this.session.initiative.startLocation(this.id);
  }

  featureActions() {
    if (!this.session.isExplored(this.id)) return [];
    const flags = this.session.flags;
    return this.#adventure.tiles.get(this.id).flagActions.map(({ flag, label, activeLabel }) => ({
      flag, label: flags[flag] ? activeLabel : label, value: !flags[flag]
    }));
  }

  activateFeature(flag) {
    const feature = this.featureActions().find(action => action.flag === flag);
    if (!feature) return false;
    return this.#commit({ type: "toggle-flag", flag, tile: this.id, label: feature.label }, { flagValue: feature.value });
  }

  reveal() {
    return this.#setExplored(true);
  }

  conceal() {
    return this.#setExplored(false);
  }

  #visibilityChange(explored) {
    if (this.session.isExplored(this.id) === explored) return undefined;
    return { tile: this.id, explored };
  }

  #setExplored(explored) {
    const visibility = this.#visibilityChange(explored);
    if (!visibility) return false;
    return this.#commit({ type: explored ? "reveal-tile" : "conceal-tile", tile: this.id }, { visibility });
  }

  leave(travelers, { mode } = {}) {
    const event = super.leave(travelers);
    const reason = this.#adventure.tiles.get(this.id).teleportBlockedReason;
    return mode === "teleport" && reason ? { ...event, blocked: reason } : event;
  }

  arrive(travelers, { traps, reveal }) {
    const partyArrived = travelers.some(({ type }) => type === "party" || type === "pc");
    return {
      ...super.arrive(travelers),
      reveal,
      traps: partyArrived ? traps.filter(trap => trapFields(trap).trapState === "armed") : []
    };
  }

  exitMarker() {
    if (!this.session.isExplored(this.id)) return undefined;
    return this.session.markers().find(entity => entity.type === "entrance" &&
      this.session.positionOf(entity.id) === this.id);
  }

  canExit() {
    return Boolean(this.exitMarker() && this.session.travelersAt(this.id).length);
  }

  exit() {
    if (!this.canExit()) return false;
    const travelers = this.session.travelersAt(this.id);
    const departure = this.leave(travelers, { mode: "exit" });
    if (departure.blocked) return false;
    return this.#commit({ type: "exit-dungeon", tile: this.id, name: travelers.find(({ type }) => type === "party")?.name },
      { moves: [], events: [departure] });
  }

  connections() {
    return this.session.connectionsAt(this.id);
  }

  exits(connections = this.connections()) {
    const stairDirection = this.#stairDirectionFromHere();
    return connections.map(connection => {
      if (connection.kind !== "passage" || !stairDirection(connection.destination)) return connection;
      return { ...connection, kind: "stairway" };
    });
  }

  #stairDirectionFromHere() {
    const { floors, tiles } = this.#adventure;
    const order = [...floors.keys()];
    const origin = order.indexOf(tiles.get(this.id).floorId);
    const stairways = this.session.markers().filter(entity =>
      entity.type === "stairway" && this.session.positionOf(entity.id) === this.id);
    return destination => {
      if (!stairways.length) return undefined;
      const explicit = stairways.find(stairway => stairway.destination === destination);
      const level = order.indexOf(tiles.get(destination).floorId);
      if (!explicit && level === origin) return undefined;
      return explicit?.direction ?? (level > origin ? "down" : "up");
    };
  }

  stairDestinations() {
    const source = this.id;
    if (!this.session.isExplored(source) || !this.session.travelersAt(source).length) return [];
    const { floors, neighbors, tiles } = this.#adventure;
    const stairDirection = this.#stairDirectionFromHere();
    const connections = this.connections();
    return [...neighbors.get(source)].flatMap(tile => {
      const direction = stairDirection(tile);
      if (!direction) return [];
      const floor = floors.get(tiles.get(tile).floorId);
      const exits = connections.filter(connection => connection.destination === tile && !connection.denied);
      const route = { tile, direction, floor: floor.name };
      return exits.length === 1 ? [route] : exits.map(({ id }) => ({ ...route, connector: id }));
    });
  }

  #explorationRouteFrom(source) {
    const { tiles } = this.#adventure;
    const floorId = tiles.get(this.id).floorId;
    const queue = [{ tile: source, route: [] }];
    const visited = new Set([source]);
    for (const { tile, route } of queue) {
      if (tile === this.id) return route;
      for (const exit of this.session.connectionsAt(tile)) {
        const next = exit.destination;
        if (exit.denied || visited.has(next)) continue;
        const nextFloor = tiles.get(next).floorId;
        if (nextFloor !== tiles.get(tile).floorId &&
            (nextFloor !== floorId || !this.session.tile(tile).#stairDirectionFromHere()(next))) continue;
        visited.add(next);
        queue.push({ tile: next, route: [...route, { source: tile, exit }] });
      }
    }
    return undefined;
  }

  explorationParties() {
    const { tiles } = this.#adventure;
    const floorId = tiles.get(this.id).floorId;
    const parties = this.session.markers().filter(({ type, fixed }) => type === "party" && !fixed)
      .map(({ id, name }) => ({ id, name, source: this.session.positionOf(id) }));
    const rank = candidates => candidates.map(party => ({
      ...party, distance: this.#explorationRouteFrom(party.source)?.length ?? Infinity
    })).sort((a, b) => a.distance - b.distance);
    const local = rank(parties.filter(({ source }) => tiles.get(source)?.floorId === floorId));
    if (Number.isFinite(local[0]?.distance)) return local;
    const remote = rank(parties.filter(({ source }) => tiles.get(source)?.floorId !== floorId));
    const arriving = remote.filter(({ distance }) => Number.isFinite(distance));
    return arriving.length ? arriving : [...local, ...remote];
  }

  exploreWith(party, { reposition = false } = {}) {
    const record = party?.record;
    if (record?.type !== "party" || record.fixed || this.session.isExplored(this.id)) return undefined;
    if (party.location === this) return this.reveal() ? { ok: true, events: [] } : undefined;
    return this.move([party], reposition ? "reposition" : "explore");
  }

  approachWith(traveler, { reposition = false } = {}) {
    if (!traveler?.travelsWithParty || traveler.record?.fixed || !this.session.isExplored(this.id)) return undefined;
    if (traveler.location === this) return { ok: true, events: [] };
    return this.move([traveler], reposition ? "reposition" : "explore");
  }

  allowsTeleport() {
    return !this.#adventure.secretTiles.has(this.id) ||
      this.session.isExplored(this.id) || this.session.shadowTiles().has(this.id) || this.session.sightedTiles().has(this.id);
  }

  teleport(actors) {
    return this.move(actors, "teleport");
  }

  travelThrough(actors, connectorId) {
    return this.move(actors, "passage", connectorId);
  }

  takeStairs(actors, connectorId) {
    return this.move(actors, "stairs", connectorId);
  }

  move(actors, mode, connectorId) {
    const travel = this.planTravel(actors, mode, connectorId);
    if (!travel.ok) return travel;
    const origins = travel.events.filter(({ type }) => type === "leave").map(event => event.locationId);
    const from = origins[0];
    const party = actors.map(actor => actor.record).find(({ type }) => type === "party");
    const action = { from, to: this.id, name: party?.name ?? (mode === "explore" ? actors[0].record.name : undefined) };
    if (origins.length > 1) action.origins = origins;
    if (mode === "walk" || mode === "reposition") {
      const { id, name, type } = actors[0].record;
      Object.assign(action, { type: "move-marker", marker: id, category: type, name });
    } else if (mode === "passage" || mode === "explore") {
      const tiles = this.#adventure.tiles;
      action.type = mode === "explore" && tiles.get(from).floorId !== tiles.get(this.id).floorId ?
        "traverse-stairs" : "travel-connection";
      if (connectorId) action.connector = connectorId;
    } else if (mode === "stairs") {
      action.type = "traverse-stairs";
    } else {
      Object.assign(action, { type: "teleport", tile: from });
    }
    return this.#commit(action, travel) ? travel :
      { ok: false, reason: "Travel cannot start while session events are being delivered." };
  }

  // Validate and stage every traveler before Session applies the move and reveals the destination.
  planTravel(actors, mode, connectorId) {
    const invalid = { ok: false, reason: "Choose a different destination with eligible travelers at the source." };
    const explored = this.session.isExplored(this.id);
    if (!["walk", "stairs", "teleport", "passage", "explore", "reposition", "combat"].includes(mode) || !actors.length || (mode === "walk" && (!explored || actors.length !== 1)) ||
        (["stairs", "teleport"].includes(mode) && !this.allowsTeleport())) return invalid;

    const travelersById = new Map(actors.map(actor => [actor.id, actor]));
    const departuresByTile = new Map();
    const sourceTileByCrossedConnector = new Map();
    const intermediateTiles = new Set();
    for (const actor of travelersById.values()) {
      const { record, location } = actor;
      if (!record || record.fixed || !location || location.session !== this.session || location.id === this.id ||
          (!["walk", "combat"].includes(mode) && !actor.travelsWithParty) ||
          (mode === "stairs" && !location.stairDestinations().some(route => route.tile === this.id))) return invalid;
      if (mode === "explore") {
        const source = location.id;
        const route = this.#explorationRouteFrom(source);
        if (!route) {
          return { ok: false, reason: "The party has no open route to this location." };
        }
        for (const step of route) {
          sourceTileByCrossedConnector.set(step.exit.id, step.source);
          if (step.exit.destination !== this.id) intermediateTiles.add(step.exit.destination);
        }
      }
      if (mode === "passage" || mode === "stairs") {
        const exits = location.connections().filter(exit =>
          exit.destination === this.id && (connectorId === undefined || exit.id === connectorId));
        const connection = exits.find(exit => !exit.denied) ?? exits[0];
        if (!connection) return { ok: false, reason: "There is no way through from here." };
        if (connection.denied) return { ok: false, reason: connection.denied };
        sourceTileByCrossedConnector.set(connection.id, location.id);
      }
      if (!departuresByTile.has(location.id)) departuresByTile.set(location.id, { location, travelers: [] });
      departuresByTile.get(location.id).travelers.push(record);
    }

    // Each origin can block departure before any traveler is staged.
    const events = [];
    for (const { location, travelers } of departuresByTile.values()) {
      const departure = location.leave(travelers, { mode, destination: this });
      if (departure.blocked) return { ok: false, reason: departure.blocked };
      events.push(departure);
    }

    const moves = [];
    for (const actor of travelersById.values()) {
      const staged = mode === "teleport" ? actor.teleportTo(this, moves) : actor.stageMove(this, moves);
      if (!staged) return invalid;
    }

    // Arrival combines the tile's traps with traps on the connectors actually crossed.
    const travelers = [...travelersById.values()].map(actor => actor.record);
    const markers = this.session.markers();
    const traps = [...intermediateTiles, this.id].flatMap(tile => this.session.trapsAt(tile, markers));
    for (const [id, source] of sourceTileByCrossedConnector) {
      const trap = this.session.connectionTrapAt(source, id);
      if (trap) traps.push(trap);
    }
    const visibility = this.#visibilityChange(true);
    const arrival = this.arrive(travelers, { traps, reveal: Boolean(visibility) });
    events.push(arrival);
    return { ok: true, moves, events, visibility: arrival.reveal ? visibility : undefined };
  }
}
