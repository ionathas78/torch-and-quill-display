const bashResults = ["bashed", "broken", "shattered"];
const bashableStates = new Set(["closed", "locked", "spiked"]);
const passableStates = new Set(["open", "bashed", "broken", "shattered", "removed"]);

const seeThroughKinds = new Set(["half-door", "portcullis", "gate"]);
const doorActions = {
  open: { closed: "Close", removed: "Remove" },
  closed: { open: "Open", locked: "Lock", spiked: "Spike", removed: "Remove" },
  locked: { closed: "Unlock", removed: "Remove" },
  spiked: { closed: "Remove spike from", removed: "Remove" },
  bashed: { closed: "Close", removed: "Remove" },
  broken: { removed: "Remove" },
  shattered: { removed: "Remove" },
  removed: {}
};

const actions = {
  door: doorActions,
  "half-door": doorActions,
  portcullis: doorActions,
  gate: doorActions,
  passage: {
    open: { obstructed: "Obstruct" },
    obstructed: { open: "Clear obstruction from" }
  }
};

export function isPassableConnectionState(state) {
  return passableStates.has(state);
}

export function connectionStateLabel(state) {
  if (state === "bashed" || state === "broken") return `${state} open`;
  if (state === "spiked") return "spiked shut";
  return state;
}

function roomKey(between) {
  return JSON.stringify([...between].sort());
}

function nextSequence(sequence) {
  const last = sequence.at(-1);
  const prefix = sequence.slice(0, -1);
  if (last !== "Z") return prefix + String.fromCharCode(last.charCodeAt(0) + 1);
  return (prefix ? nextSequence(prefix) : "A") + "A";
}

const facings = new Set(["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest", "up", "down"]);

export function validConnectionTrap(trap) {
  return Boolean(trap && typeof trap.name === "string" && trap.name.trim() &&
    ["trigger", "effect"].every(key => trap[key] === undefined || typeof trap[key] === "string") &&
    (trap.trapState === undefined || ["armed", "disarmed", "sprung"].includes(trap.trapState)));
}

export class Connection {
  constructor(id, between, { kind = "passage", state = "open", name, blockedReason, trap, facings = {}, secret } = {}) {
    this.id = id;
    this.endpoints = between.map(tile => ({ tile, facing: Object.hasOwn(facings, tile) ? facings[tile] : undefined }));
    this.secret = secret;
    this.kind = kind;
    this.state = state;
    this.name = name;
    this.blockedReason = blockedReason;
    this.trap = trap;
  }

  facingFrom(tile) {
    return this.endpoints.find(end => end.tile === tile)?.facing;
  }

  destinationsFrom(tile) {
    if (!this.endpoints.some(end => end.tile === tile)) return [];
    return this.endpoints.filter(end => end.tile !== tile).map(end => end.tile);
  }

  discover(fromTile, recordDiscovery) {
    return this.secret?.endpoints.includes(fromTile) === true && this.destinationsFrom(fromTile).length > 0 &&
      recordDiscovery(this.secret, fromTile);
  }

  transition(state, next, bash, commit) {
    const available = bash ? this.bashOutcomes(state) : this.actions(state);
    return available.some(action => action.next === next) && commit(next);
  }

  trapWithOverride(override) {
    const trap = override ?? this.trap;
    return trap ? { ...trap, type: "trap", trapState: trap.trapState ?? "armed" } : undefined;
  }

  editTrap(details, override, commit) {
    const current = this.trapWithOverride(override);
    if (details === null) return Boolean(current) && commit(this.trap ? false : null);
    if (!validConnectionTrap(details)) return false;

    const next = {
      name: details.name.trim(),
      trigger: details.trigger ?? "",
      effect: details.effect ?? "",
      trapState: details.trapState ?? current?.trapState ?? "armed"
    };
    if (current && next.name === current.name && next.trigger === (current.trigger ?? "") &&
        next.effect === (current.effect ?? "") && next.trapState === current.trapState) return false;
    return commit(next);
  }

  setTrapState(state, override, commit) {
    const trap = this.trapWithOverride(override);
    return Boolean(trap) && ["armed", "disarmed", "sprung"].includes(state) &&
      this.editTrap({ ...trap, trapState: state }, override, commit);
  }

  get label() {
    return this.name ?? this.kind.replace("-", " ");
  }

  get seeThrough() {
    return seeThroughKinds.has(this.kind);
  }

  supports(state) {
    return Object.hasOwn(actions[this.kind], state);
  }

  actions(state) {
    return Object.entries(actions[this.kind][state]).map(([next, label]) => ({ next, label }));
  }

  bashOutcomes(state) {
    return this.kind !== "passage" && bashableStates.has(state) ? bashResults.map(next => ({
      next, label: connectionStateLabel(next)
    })) : [];
  }

  denial(state, conditionOpen = true) {
    const passable = isPassableConnectionState(state);
    if (passable && conditionOpen) return undefined;
    const name = this.name ?? `The ${this.label}`;
    return this.blockedReason ?? `${name} is ${passable ? "blocked" : connectionStateLabel(state)}.`;
  }
}

export function readConnections(authored, tiles, neighbors, secrets, secretTiles) {
  if (!Array.isArray(authored)) throw new Error("Connections must be a list.");
  const connections = new Map();
  const legacyConnectionIds = new Map();
  const connectionsByTile = new Map([...tiles.keys()].map(tile => [tile, []]));
  const secretEntrances = new Map();
  const idFor = (between, sequence = "A") =>
    [...between.map(tile => tiles.get(tile).number).sort((a, b) => a - b), sequence].join("-");

  function addDefault(between, options) {
    const id = idFor(between);
    connections.set(id, new Connection(id, between, options));
    legacyConnectionIds.set(roomKey(between), id);
  }

  for (const [source, targets] of neighbors) {
    for (const target of targets) {
      if (!connections.has(idFor([source, target]))) addDefault([source, target]);
    }
  }
  for (const secret of secrets.values()) {
    const { path, name } = secret;
    for (let index = 1; index < path.length; index += 1) {
      const between = [path[index - 1], path[index]];
      const kind = path.length === 2 ? "door" : "passage";
      let sequence = "A";
      while (connections.has(idFor(between, sequence))) sequence = nextSequence(sequence);
      const id = idFor(between, sequence);
      connections.set(id, new Connection(id, between, { kind, name: path.length === 2 ? name : undefined, secret }));
      legacyConnectionIds.set(roomKey(between), id);
    }
  }

  const configuredConnectionIds = new Set();
  for (const connectionSpec of authored) {
    const between = connectionSpec?.between;
    if (!Array.isArray(between) || between.length < 2 ||
        !between.every(id => tiles.has(id)) || new Set(between).size !== between.length) {
      throw new Error("A connection must name at least two distinct tiles.");
    }
    if (connectionSpec.sequence !== undefined && (typeof connectionSpec.sequence !== "string" || !/^[A-Z]+$/.test(connectionSpec.sequence))) {
      throw new Error("A connector sequence must use uppercase letters.");
    }
    const id = idFor(between, connectionSpec.sequence);
    const inferredConnection = connections.get(id);
    if (configuredConnectionIds.has(id) || (!inferredConnection && between.length === 2 && connectionSpec.sequence === undefined)) {
      throw new Error("A connection must configure one existing link or use a distinct sequence.");
    }
    if (!inferredConnection && between.some(tile => secretTiles.has(tile))) {
      throw new Error("A new connector cannot bypass a secret passage.");
    }
    if (!Object.hasOwn(actions, connectionSpec.kind) ||
        [connectionSpec.name, connectionSpec.blockedReason].some(value => value !== undefined && (typeof value !== "string" || !value.trim()))) {
      throw new Error("Invalid connection kind, name, or blocked reason.");
    }
    if (connectionSpec.facings !== undefined && (!connectionSpec.facings || typeof connectionSpec.facings !== "object" || Array.isArray(connectionSpec.facings) ||
        Object.entries(connectionSpec.facings).some(([tile, facing]) => !between.includes(tile) || !facings.has(facing)))) {
      throw new Error("Connector facings must name endpoints and use compass directions, up, or down.");
    }
    const connection = new Connection(id, between, { ...connectionSpec, secret: inferredConnection?.secret });
    if (connectionSpec.trap !== undefined && !validConnectionTrap(connectionSpec.trap)) throw new Error("Invalid connector trap.");
    if (!connection.supports(connection.state)) throw new Error(`Invalid state for ${connection.kind} connection.`);
    configuredConnectionIds.add(id);
    connections.set(id, connection);
  }

  // An authored multiway connector replaces incidental edge adjacency among its rooms.
  for (const connection of connections.values()) {
    if (connection.endpoints.length < 3) continue;
    for (const [index, { tile }] of connection.endpoints.entries()) {
      for (const { tile: other } of connection.endpoints.slice(index + 1)) {
        const pair = [tile, other];
        const id = idFor(pair);
        if (!connections.has(id) || configuredConnectionIds.has(id) || connections.get(id).secret ||
            tiles.get(tile).links?.includes(other) || tiles.get(other).links?.includes(tile)) continue;
        connections.delete(id);
        legacyConnectionIds.delete(roomKey(pair));
      }
    }
  }

  for (const connection of connections.values()) {
    for (const { tile } of connection.endpoints) {
      connectionsByTile.get(tile).push(connection);
      if (!connection.secret) {
        for (const other of connection.destinationsFrom(tile)) neighbors.get(tile).add(other);
      } else if (connection.secret.endpoints.includes(tile)) {
        if (!secretEntrances.has(tile)) secretEntrances.set(tile, []);
        secretEntrances.get(tile).push(connection);
      }
    }
  }
  return { connections, connectionsByTile, legacyConnectionIds, secretEntrances };
}
