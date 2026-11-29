import { trapFields } from "./adventure.js";

export function* discoveredRoutes(adventure, state) {
  for (const [id, entrance] of Object.entries(state.secretEntrances)) {
    const secret = adventure.secrets.get(id);
    const path = secret.path[0] === entrance ? secret.path : secret.path.slice().reverse();
    yield { secret, path };
  }
}

export function shadowTiles(adventure, state) {
  const revealed = new Set(state.revealed);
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

export function entryTraps(tile, entity, entities, positions) {
  if (entity.type !== "party" && entity.type !== "pc") return [];
  return trapsAt(tile, entities, positions).filter(trap => trapFields(trap).trapState === "armed");
}

const wanderingSuggestions = [
  { through: 1, name: "Phenomena" },
  { through: 3, name: "NPC" },
  { through: 5, name: "Trap / Passive" },
  { through: 7, name: "Minor" },
  { through: 9, name: "Moderate" },
  { through: 10, name: "Serious" }
];

function rollEncounter(table, random) {
  if (!table?.totalWeight) return undefined;
  let roll = random() * table.totalWeight;
  for (const entry of table.entries) {
    roll -= entry.weight;
    if (roll < 0) return entry;
  }
}

export function checkWandering(table, chance, random = Math.random) {
  const roll = Math.floor(random() * 100) + 1;
  if (roll > chance) return { roll, hit: false };

  const result = rollEncounter(table, random);
  if (table?.totalWeight) return { roll, hit: true, result };

  const suggestionRoll = Math.floor(random() * 10) + 1;
  const suggestion = wanderingSuggestions.find(entry => suggestionRoll <= entry.through);
  return { roll, hit: true, suggestionRoll, suggestion };
}
