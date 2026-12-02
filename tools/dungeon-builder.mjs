import { readAdventure, validId } from "../adventure.js";

function recordId(name, id) {
  if (typeof name !== "string" || !name.trim()) throw new Error("Give the record a name.");
  const value = id === undefined
    ? name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    : id;
  if (!validId(value)) throw new Error(`Give "${name}" an ID using ASCII letters, digits, underscores, or hyphens, starting with a letter or digit.`);
  return value;
}

function tileId(reference) {
  const id = typeof reference === "string" ? reference : reference?.id;
  if (!validId(id)) throw new Error("Use a tile record or tile ID.");
  return id;
}

export function dungeon(title, { id, floors = [], entities = [], secrets = [], connections = [], ...options } = {}) {
  return { ...options, version: 2, id: recordId(title, id), title, floors: [...floors], entities: [...entities], secrets: [...secrets], connections: [...connections] };
}

export function floor(name, size, { id, tiles = [], ingress, ...options } = {}) {
  return {
    ...options, id: recordId(name, id), name, size: [...size], tiles: [...tiles],
    ingress: ingress === undefined ? undefined : tileId(ingress)
  };
}

function tile(kind, name, bounds, { id, links, ...options }, description) {
  return {
    description, ...options, id: recordId(name, id), name, kind, bounds: [...bounds],
    links: links?.map(tileId)
  };
}

export function room(name, bounds, options = {}) {
  return tile("room", name, bounds, options, "A room in the dungeon.");
}

export function corridor(name, bounds, options = {}) {
  return tile("corridor", name, bounds, options, "A simple stone corridor connects two locations.");
}

export function stairwell(name, bounds, options = {}) {
  return corridor(name, bounds, { description: "A narrow stone stairway connects two levels.", ...options });
}

// The engine treats each link as bidirectional, so store it on one endpoint.
export function link(from, to) {
  const target = tileId(to);
  if (tileId(from) === target) throw new Error("A tile cannot link to itself.");
  from.links ??= [];
  if (!from.links.includes(target)) from.links.push(target);
}

export function connector(kind, endpoints, options = {}) {
  return { ...options, kind, between: endpoints.map(tileId) };
}

export function marker(type, name, location, { id, description = "", ...options } = {}) {
  return { ...options, id: recordId(name, id), name, type, tile: tileId(location), description };
}

export function trap(name, location, options = {}) {
  return marker("trap", name, location, { trapState: "armed", ...options });
}

export function secretRoute(name, path, { id, flag } = {}) {
  return { id: recordId(name, id), name, path: path.map(tileId), ...(flag === undefined ? {} : { flag }) };
}

export function encounter(name, { description, weight, noEncounter, image } = {}) {
  return { name, description, weight, noEncounter, ...(image === undefined ? {} : { image }) };
}

export function wandering(chance, table = []) {
  return { chance, table: [...table] };
}

export function toDungeonJSON(manifest) {
  const floors = manifest.floors.map(level => ({
    ...level,
    ingress: level.ingress === undefined ? level.tiles[0]?.id : tileId(level.ingress)
  }));
  const json = JSON.stringify({ ...manifest, floors }, null, 2);
  readAdventure(JSON.parse(json), new URL("https://example.invalid/adventure.json"));
  return json + "\n";
}
