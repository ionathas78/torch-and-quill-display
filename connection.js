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

export function connectionKey(a, b) {
  return JSON.stringify([a, b].sort());
}

export function validConnectionTrap(trap) {
  return Boolean(trap && typeof trap.name === "string" && trap.name.trim() &&
    ["trigger", "effect"].every(key => trap[key] === undefined || typeof trap[key] === "string") &&
    (trap.trapState === undefined || ["armed", "disarmed", "sprung"].includes(trap.trapState)));
}

export class Connection {
  constructor(between, { kind = "passage", state = "open", name, blockedReason, trap } = {}) {
    this.id = connectionKey(...between);
    this.kind = kind;
    this.state = state;
    this.name = name;
    this.blockedReason = blockedReason;
    this.trap = trap;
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

export function readConnections(authored, neighbors, secrets) {
  if (!Array.isArray(authored)) throw new Error("Connections must be a list.");
  const connections = new Map();
  for (const [source, targets] of neighbors) {
    for (const target of targets) {
      const id = connectionKey(source, target);
      if (!connections.has(id)) connections.set(id, new Connection([source, target]));
    }
  }
  for (const { name, path } of secrets.values()) {
    for (let index = 1; index < path.length; index += 1) {
      const between = [path[index - 1], path[index]];
      const kind = path.length === 2 ? "door" : "passage";
      const connection = new Connection(between, { kind, name: path.length === 2 ? name : undefined });
      connections.set(connection.id, connection);
    }
  }

  const configured = new Set();
  for (const item of authored) {
    const between = item?.between;
    if (!Array.isArray(between) || between.length !== 2 ||
        !between.every(id => typeof id === "string") || between[0] === between[1]) {
      throw new Error("A connection must name two distinct tiles.");
    }
    const id = connectionKey(...between);
    if (!connections.has(id) || configured.has(id)) throw new Error("A connection must configure one existing link or secret route segment.");
    if (!Object.hasOwn(actions, item.kind) ||
        [item.name, item.blockedReason].some(value => value !== undefined && (typeof value !== "string" || !value.trim()))) {
      throw new Error("Invalid connection kind, name, or blocked reason.");
    }
    const connection = new Connection(between, item);
    if (item.trap !== undefined && !validConnectionTrap(item.trap)) throw new Error("Invalid connector trap.");
    if (!connection.supports(connection.state)) throw new Error(`Invalid state for ${connection.kind} connection.`);
    configured.add(id);
    connections.set(id, connection);
  }
  return connections;
}
