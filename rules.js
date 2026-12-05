import { isPassableConnectionState } from "./connection.js";

function matchesFlag(flags, condition) {
  return flags[condition.flag] === condition.value;
}

export function tilePresentation(tile, flags) {
  if (!tile?.variants.length) return tile;
  return Object.assign({}, tile, ...tile.variants
    .filter(variant => matchesFlag(flags, variant))
    .map(variant => variant.overrides));
}

export function* discoveredRoutes(adventure, state) {
  for (const secret of adventure.secrets.values()) {
    const entrance = Object.hasOwn(state.secretEntrances, secret.id) ? state.secretEntrances[secret.id] : undefined;
    if (secret.flag === undefined ? !entrance : state.flags[secret.flag] !== true) continue;
    const path = !entrance || secret.path[0] === entrance ? secret.path : secret.path.slice().reverse();
    yield { secret, path };
  }
}

export function connectionConditionOpen(adventure, state, source, destination) {
  const condition = adventure.conditionalLinks.get(source)?.get(destination);
  return !condition || matchesFlag(state.flags, condition);
}

export function connectionState(state, connection) {
  return state.connectionStates[connection.id] ?? connection.state;
}

function physicalConnectionOpen(adventure, state, source, destination, secret) {
  return adventure.connectionsByTile.get(source).some(connection =>
    connection.secret === secret && connection.destinationsFrom(source).includes(destination) &&
    isPassableConnectionState(connectionState(state, connection)));
}

export function* connectionsFrom(adventure, state, source) {
  const discoveredPathsBySecret = new Map([...discoveredRoutes(adventure, state)].map(({ secret, path }) => [secret, path]));
  for (const connection of adventure.connectionsByTile.get(source) ?? []) {
    for (const destination of connection.destinationsFrom(source)) {
      if (connection.secret) {
        const path = discoveredPathsBySecret.get(connection.secret);
        if (!path) continue;
        const index = path.indexOf(source);
        // The far end of a secret passage hides its reverse exit until the adjoining tile is explored.
        const allowsReverseTravel = index > 0 && (path.length === 2 || index < path.length - 1 ||
          state.revealed.includes(destination));
        if (path[index + 1] !== destination && (!allowsReverseTravel || path[index - 1] !== destination)) continue;
      }
      yield { connection, destination };
    }
  }
}

export function sightedTiles(adventure, state, partyLocations) {
  const explored = new Set(state.revealed);
  const sighted = new Set();
  for (const source of partyLocations) {
    if (!explored.has(source)) continue;
    for (const { connection, destination } of connectionsFrom(adventure, state, source)) {
      if (explored.has(destination) || adventure.tiles.get(source).floorId !== adventure.tiles.get(destination).floorId) continue;
      if (connection.seeThrough && connectionConditionOpen(adventure, state, source, destination)) sighted.add(destination);
    }
  }
  return sighted;
}

export function shadowTiles(adventure, state) {
  const revealed = new Set(state.revealed);
  // Every floor starts with an ingress in fog. Ordinary links add fog only on floors already explored.
  const shadows = new Set([...adventure.floors.values()].map(floor => floor.ingress));
  const exploredFloors = new Set([...revealed].map(id => adventure.tiles.get(id).floorId));
  for (const id of revealed) {
    for (const neighbor of adventure.neighbors.get(id)) {
      if (!connectionConditionOpen(adventure, state, id, neighbor) ||
          !physicalConnectionOpen(adventure, state, id, neighbor)) continue;
      if (!revealed.has(neighbor) && exploredFloors.has(adventure.tiles.get(neighbor).floorId)) {
        shadows.add(neighbor);
      }
    }
  }

  function expose(from, to, secret) {
    if (revealed.has(from) && !revealed.has(to) && physicalConnectionOpen(adventure, state, from, to, secret)) shadows.add(to);
  }

  for (const { secret, path } of discoveredRoutes(adventure, state)) {
    for (let index = 1; index < path.length; index += 1) {
      const from = path[index - 1];
      const to = path[index];
      expose(from, to, secret);
      if (path.length === 2 || index < path.length - 1) expose(to, from, secret);
    }
  }
  return shadows;
}

export function trapsAt(tile, entities, positions) {
  return entities.filter(entity => entity.type === "trap" && positions[entity.id] === tile);
}

const wanderingSuggestions = [
  { through: 1, name: "Phenomena" },
  { through: 3, name: "NPC" },
  { through: 5, name: "Trap / Passive" },
  { through: 7, name: "Minor" },
  { through: 9, name: "Moderate" },
  { through: 10, name: "Serious" }
];

export function generateEncounter(table, random = Math.random) {
  if (table?.totalWeight) {
    const tableRoll = Math.floor(random() * table.totalWeight) + 1;
    let remainingWeight = tableRoll;
    const encounter = table.entries.find(entry => (remainingWeight -= entry.weight) <= 0);
    return { hit: true, tableRoll, result: encounter };
  }
  const suggestionRoll = Math.floor(random() * 10) + 1;
  const suggestion = wanderingSuggestions.find(entry => suggestionRoll <= entry.through);
  return { hit: true, suggestionRoll, suggestion };
}

export function checkWandering(table, chance, random = Math.random) {
  const roll = Math.floor(random() * 100) + 1;
  if (roll > chance) return { roll, hit: false };
  return { roll, ...generateEncounter(table, random) };
}
