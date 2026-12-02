import { connectionKey, isPassableConnectionState } from "./connection.js";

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

export function linkIsOpen(adventure, state, source, destination) {
  if (!adventure.neighbors.get(source)?.has(destination)) return false;
  const condition = adventure.conditionalLinks.get(source)?.get(destination);
  return (!condition || matchesFlag(state.flags, condition)) && physicalConnectionOpen(adventure, state, source, destination);
}

function physicalConnectionOpen(adventure, state, source, destination) {
  const id = connectionKey(source, destination);
  return isPassableConnectionState(state.connectionStates?.[id] ?? adventure.connections.get(id)?.state ?? "open");
}

export function connectionDestinations(adventure, state, source) {
  const destinations = new Set(adventure.neighbors.get(source));
  for (const { path } of discoveredRoutes(adventure, state)) {
    const index = path.indexOf(source);
    if (index < 0) continue;
    if (index < path.length - 1) destinations.add(path[index + 1]);
    if (index > 0 && (path.length === 2 || index < path.length - 1 || state.revealed.includes(path[index - 1]))) {
      destinations.add(path[index - 1]);
    }
  }
  return destinations;
}

export function sightedTiles(adventure, state) {
  const explored = new Set(state.revealed);
  const sighted = new Set();
  for (const source of explored) {
    for (const destination of connectionDestinations(adventure, state, source)) {
      if (explored.has(destination) || adventure.tiles.get(source).floorId !== adventure.tiles.get(destination).floorId) continue;
      const connection = adventure.connections.get(connectionKey(source, destination));
      const condition = adventure.conditionalLinks.get(source)?.get(destination);
      if (connection?.seeThrough && (!condition || matchesFlag(state.flags, condition))) sighted.add(destination);
    }
  }
  return sighted;
}

export function shadowTiles(adventure, state) {
  const revealed = new Set(state.revealed);
  const shadows = new Set([...adventure.floors.values()].map(floor => floor.ingress));
  const exploredFloors = new Set([...revealed].map(id => adventure.tiles.get(id).floorId));
  for (const id of revealed) {
    for (const neighbor of adventure.neighbors.get(id)) {
      if (!linkIsOpen(adventure, state, id, neighbor)) continue;
      if (!revealed.has(neighbor) && exploredFloors.has(adventure.tiles.get(neighbor).floorId)) {
        shadows.add(neighbor);
      }
    }
  }
  function expose(from, to) {
    if (revealed.has(from) && !revealed.has(to) && physicalConnectionOpen(adventure, state, from, to)) shadows.add(to);
  }
  for (const { path } of discoveredRoutes(adventure, state)) {
    for (let index = 1; index < path.length; index += 1) {
      const from = path[index - 1];
      const to = path[index];
      expose(from, to);
      if (path.length === 2 || index < path.length - 1) expose(to, from);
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
    let remaining = tableRoll;
    const result = table.entries.find(entry => (remaining -= entry.weight) <= 0);
    return { hit: true, tableRoll, result };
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
