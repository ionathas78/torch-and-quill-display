import { isCharacter, validCharacterStats } from "./actor.js";
import { readConnections } from "./connection.js";
import { eventFields, validEventFields } from "./event-data.js";

export const marker = {
  token: { label: "Token", icon: "●" },
  party: { label: "Party", icon: "⚔" },
  pc: { label: "PC", icon: "♙" },
  npc: { label: "NPC", icon: "♟" },
  monster: { label: "Monster", icon: "✦" },
  flag: { label: "Flag", icon: "⚑" },
  pin: { label: "Pin", icon: "◆" },
  sticker: { label: "Sticker", icon: "★" },
  trap: { label: "Trap", icon: "⚠" },
  teleport: { label: "Teleport", icon: "↯" },
  cutscene: { label: "Cutscene", icon: "▤" },
  room: { label: "Room", icon: "▣" },
  stairway: { label: "Stairway", icon: "⇅" },
  entrance: { label: "Entrance / Exit", icon: "⇥" }
};
export const trapStates = { armed: "Armed", disarmed: "Disarmed", sprung: "Sprung" };
export function isEgressMarker(type) {
  return type === "stairway" || type === "entrance";
}

export const markerTypes = Object.keys(marker).filter(type => type !== "token" && type !== "room" && !isEgressMarker(type));

export function webURL(input, base) {
  const url = new URL(input, base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS URL without embedded credentials.");
  }
  return url;
}

function readImage(image, url) {
  if (image === undefined) return null;
  if (typeof image !== "string" || !image.trim()) {
    throw new Error("An adventure image must be a nonempty URL or file path.");
  }
  return webURL(image, url).href;
}

export function validId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value);
}

export function namedRecord(record) {
  return record && validId(record.id) && typeof record.name === "string" && record.name.trim();
}

function overlaps([x, y, width, height], [otherX, otherY, otherWidth, otherHeight]) {
  return x < otherX + otherWidth && otherX < x + width &&
    y < otherY + otherHeight && otherY < y + height;
}

function shareEdge([x, y, width, height], [otherX, otherY, otherWidth, otherHeight]) {
  const equal = (a, b) => Math.abs(a - b) < 1e-9;
  const shareVertical = equal(x + width, otherX) || equal(otherX + otherWidth, x);
  const shareHorizontal = equal(y + height, otherY) || equal(otherY + otherHeight, y);
  return (shareVertical && y < otherY + otherHeight && otherY < y + height) ||
    (shareHorizontal && x < otherX + otherWidth && otherX < x + width);
}

function readWanderingMonsters(config, floorName, url) {
  if (config === undefined) return undefined;
  const chance = config?.chance;
  const table = config?.table ?? [];
  if (!Number.isInteger(chance) || chance < 0 || chance > 100 || !Array.isArray(table)) {
    throw new Error(`Invalid wandering monster chance or table for "${floorName}".`);
  }
  let totalWeight = 0;
  const entries = table.map(entry => {
    const weight = entry?.weight ?? 1;
    if (typeof entry?.name !== "string" || !entry.name.trim() || !Number.isSafeInteger(weight) || weight < 1 ||
        (entry.description !== undefined && typeof entry.description !== "string") ||
        (entry.noEncounter !== undefined && typeof entry.noEncounter !== "boolean") ||
        !validEventFields({ ...entry, type: "monster" })) {
      throw new Error(`Invalid wandering monster entry for "${floorName}".`);
    }
    totalWeight += weight;
    return {
      name: entry.name, description: entry.description ?? "", noEncounter: entry.noEncounter === true, weight,
      image: readImage(entry.image, url),
      ...eventFields({ ...entry, type: "monster" })
    };
  });
  if (!Number.isSafeInteger(totalWeight)) throw new Error(`Wandering monster weights are too large for "${floorName}".`);
  return { chance, entries, totalWeight };
}

function readFlags(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Adventure flags must be an object of boolean starting values.");
  }
  const flags = new Map(Object.entries(value));
  for (const [id, value] of flags) {
    if (!validId(id) || typeof value !== "boolean") throw new Error(`Invalid adventure flag "${id}".`);
  }
  return flags;
}

function readCondition(record, flags, context) {
  if (!flags.has(record?.flag) || (record.value !== undefined && typeof record.value !== "boolean")) {
    throw new Error(`Invalid flag condition for ${context}.`);
  }
  return { flag: record.flag, value: record.value ?? true };
}

function readTileFlags(tile, flags, url) {
  const { variants = [], flagActions = [] } = tile;
  const context = `tile "${tile.name}"`;
  if (!Array.isArray(variants) || !Array.isArray(flagActions)) {
    throw new Error(`Invalid flag variants or actions for ${context}.`);
  }
  const actionFlags = new Set();
  return {
    variants: variants.map(variant => {
      const condition = readCondition(variant, flags, context);
      const { description, image, imageAlt } = variant;
      if ((description !== undefined && (typeof description !== "string" || !description.trim())) ||
          (imageAlt !== undefined && typeof imageAlt !== "string")) {
        throw new Error(`Invalid flag variant for ${context}.`);
      }
      const overrides = {};
      if (description !== undefined) overrides.description = description;
      if (image !== undefined) {
        overrides.image = image === null ? null : readImage(image, url);
        overrides.imageAlt = imageAlt ?? tile.name;
      } else if (imageAlt !== undefined) {
        overrides.imageAlt = imageAlt;
      }
      return { ...condition, overrides };
    }),
    flagActions: flagActions.map(action => {
      if (!flags.has(action?.flag) || actionFlags.has(action.flag) || typeof action.label !== "string" || !action.label.trim() ||
          (action.activeLabel !== undefined && (typeof action.activeLabel !== "string" || !action.activeLabel.trim()))) {
        throw new Error(`Invalid flag action for ${context}.`);
      }
      actionFlags.add(action.flag);
      return { flag: action.flag, label: action.label, activeLabel: action.activeLabel ?? action.label };
    })
  };
}

function addEgressMarkers(floors, tiles, neighbors, conditionalLinks, entities) {
  const authored = new Set([...entities.values()].filter(entity => isEgressMarker(entity.type))
    .map(entity => `${entity.type}:${entity.tile}`));

  function add(tile, type, name, description, icon) {
    if (authored.has(`${type}:${tile}`)) return;
    const base = `egress-${type}-${tile}`;
    let id = base;
    for (let suffix = 2; entities.has(id); suffix += 1) id = `${base}-${suffix}`;
    entities.set(id, { id, tile, type, name, description, icon, fixed: true, image: null });
  }

  const levels = [...floors.values()];
  const order = new Map(levels.map((floor, index) => [floor.id, index]));
  add(levels[0].ingress, "entrance", "Dungeon Entrance / Exit", "The way in and out of the dungeon.");
  for (const tile of tiles.values()) {
    const destinations = [...neighbors.get(tile.id)].map(id => tiles.get(id))
      .filter(other => other.floorId !== tile.floorId && !conditionalLinks.get(tile.id)?.has(other.id))
      .map(other => floors.get(other.floorId));
    if (!destinations.length) continue;

    const directions = new Set(destinations.map(floor => order.get(floor.id) > order.get(tile.floorId) ? "down" : "up"));
    const direction = directions.size === 1 ? directions.values().next().value : "";
    const name = direction ? `Stairway ${direction}` : "Stairway";
    const icon = direction === "down" ? "↓" : direction === "up" ? "↑" : undefined;
    const names = [...new Set(destinations.map(floor => floor.name))];
    add(tile.id, "stairway", name, `Connects to ${names.join(", ")}.`, icon);
  }
}

function resolveSlides(slides, url) {
  return slides.map(slide => ({
    ...slide, ...(slide.image ? { image: readImage(slide.image, url) } : {})
  }));
}

function readSequence(sequence, label, url) {
  if (sequence === undefined) return undefined;
  if (!sequence || typeof sequence.title !== "string" || !sequence.title.trim() ||
      !Array.isArray(sequence.slides) || !sequence.slides.length ||
      !validEventFields({ type: "cutscene", slides: sequence.slides })) {
    throw new Error(`Invalid adventure ${label} sequence.`);
  }
  return { title: sequence.title, slides: resolveSlides(sequence.slides, url) };
}

export function readAdventure(data, url) {
  if (data?.version !== 2) throw new Error("Use a version 2 tile adventure manifest.");
  if (!validId(data.id) || typeof data.title !== "string" || !data.title.trim() ||
      !Array.isArray(data.floors) || !data.floors.length ||
      !Array.isArray(data.entities ?? []) || !Array.isArray(data.secrets ?? [])) {
    throw new Error("Invalid adventure manifest.");
  }

  const flags = readFlags(data.flags);
  const floors = new Map();
  const tiles = new Map();
  for (const floor of data.floors) {
    if (!namedRecord(floor) || floors.has(floor.id) ||
        !Array.isArray(floor.size) || floor.size.length !== 2 ||
        !floor.size.every(value => Number.isFinite(value) && value > 0) ||
        !Array.isArray(floor.tiles) || !floor.tiles.length) {
      throw new Error("Invalid dungeon floor.");
    }
    const floorTiles = [];
    for (const tile of floor.tiles) {
      if (!namedRecord(tile) || tiles.has(tile.id) ||
          !["room", "corridor"].includes(tile.kind) ||
          !Array.isArray(tile.bounds) || tile.bounds.length !== 4 ||
          !tile.bounds.every(Number.isFinite)) {
        throw new Error("Invalid dungeon tile.");
      }
      const [x, y, width, height] = tile.bounds;
      if (x < 0 || y < 0 || width <= 0 || height <= 0 ||
          x + width > floor.size[0] || y + height > floor.size[1] ||
          floorTiles.some(other => overlaps(tile.bounds, other.bounds))) {
        throw new Error(`Tile "${tile.name}" overlaps another tile or extends beyond its floor.`);
      }
      if ((tile.description !== undefined && (typeof tile.description !== "string" || !tile.description.trim())) ||
          (tile.links !== undefined && (!Array.isArray(tile.links) || !tile.links.every(validId))) ||
          (tile.gmNotes !== undefined && typeof tile.gmNotes !== "string") ||
          (tile.teleportBlockedReason !== undefined && (typeof tile.teleportBlockedReason !== "string" || !tile.teleportBlockedReason.trim()))) {
        throw new Error("Invalid tile description, GM notes, links, or teleport restriction.");
      }
      const image = tile.image ?? (tile.kind === "corridor" ? floor.corridorImage ?? data.corridorImage : undefined);
      const record = {
        ...tile,
        floorId: floor.id,
        description: tile.description ?? (tile.kind === "corridor" ? "A stone corridor." : "A room in the dungeon."),
        image: readImage(image, url),
        ...readTileFlags(tile, flags, url)
      };
      tiles.set(record.id, record);
      floorTiles.push(record);
    }
    if (floor.ingress !== undefined && !floorTiles.some(tile => tile.id === floor.ingress)) {
      throw new Error(`Ingress for "${floor.name}" must name a tile on that floor.`);
    }
    const ingress = floor.ingress ?? floorTiles.find(tile => tile.revealed === true)?.id ?? floorTiles[0].id;
    floors.set(floor.id, {
      ...floor, ingress, tiles: floorTiles,
      wanderingMonsters: readWanderingMonsters(floor.wanderingMonsters, floor.name, url)
    });
  }

  const roomNumbers = new Set();
  for (const tile of tiles.values()) {
    if (tile.number === undefined) continue;
    if (!Number.isSafeInteger(tile.number) || tile.number < 1 || roomNumbers.has(tile.number)) {
      throw new Error("Room numbers must be unique positive integers.");
    }
    roomNumbers.add(tile.number);
  }
  let nextNumber = 1;
  for (const tile of tiles.values()) {
    if (tile.number !== undefined) continue;
    while (roomNumbers.has(nextNumber)) nextNumber += 1;
    tile.number = nextNumber++;
  }

  const secrets = new Map();
  const secretTiles = new Set();
  const secretFlags = new Set();
  const ingressTiles = new Set([...floors.values()].map(floor => floor.ingress));
  for (const secret of data.secrets ?? []) {
    const path = secret?.path;
    if (!namedRecord(secret) || secrets.has(secret.id) || !Array.isArray(path) || path.length < 2 ||
        new Set(path).size !== path.length || !path.every(id => tiles.has(id))) {
      throw new Error("Invalid secret route. Its path must name distinct tiles.");
    }
    if (secret.flag !== undefined) {
      if (!flags.has(secret.flag) || secretFlags.has(secret.flag)) {
        throw new Error(`Invalid or repeated flag for secret route "${secret.name}".`);
      }
      secretFlags.add(secret.flag);
    }
    const interior = path.slice(1, -1);
    if (interior.some(id => {
      const tile = tiles.get(id);
      return secretTiles.has(id) || ingressTiles.has(id) || tile.revealed === true || tile.kind !== "corridor";
    })) throw new Error("Secret passage interiors must be unique, unexplored corridor tiles.");
    for (const id of interior) secretTiles.add(id);
    secrets.set(secret.id, { ...secret, endpoints: [path[0], path.at(-1)] });
  }
  const secretDoors = new Map();
  for (const secret of secrets.values()) {
    if (secret.endpoints.some(id => secretTiles.has(id))) {
      throw new Error("A secret route must start and end at ordinary tiles.");
    }
    if (secret.path.length === 2) {
      const [first, last] = secret.endpoints;
      if (!secretDoors.has(first)) secretDoors.set(first, new Set());
      if (!secretDoors.has(last)) secretDoors.set(last, new Set());
      secretDoors.get(first).add(last);
      secretDoors.get(last).add(first);
    }
  }

  const neighbors = new Map([...tiles.keys()].map(id => [id, new Set()]));
  function connect(a, b) {
    if (secretTiles.has(a) || secretTiles.has(b) || secretDoors.get(a)?.has(b)) return;
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
  }
  for (const floor of floors.values()) {
    for (const [index, tile] of floor.tiles.entries()) {
      for (const other of floor.tiles.slice(index + 1)) {
        if (shareEdge(tile.bounds, other.bounds)) connect(tile.id, other.id);
      }
      for (const id of tile.links ?? []) {
        if (!tiles.has(id) || id === tile.id) throw new Error(`Invalid link from "${tile.name}".`);
        connect(tile.id, id);
      }
    }
  }

  const conditionalLinks = new Map();
  const connections = data.conditionalLinks ?? [];
  if (!Array.isArray(connections)) throw new Error("Conditional links must be a list.");
  for (const connection of connections) {
    const endpoints = connection?.between;
    if (!Array.isArray(endpoints) || endpoints.length !== 2 || endpoints[0] === endpoints[1] ||
        !endpoints.every(id => tiles.has(id) && !secretTiles.has(id))) {
      throw new Error("A conditional link must connect two distinct ordinary tiles.");
    }
    const [a, b] = endpoints;
    if (secretDoors.get(a)?.has(b) || conditionalLinks.get(a)?.has(b)) {
      throw new Error(`Repeated or secret connection between "${a}" and "${b}".`);
    }
    const condition = readCondition(connection, flags, `link between "${a}" and "${b}"`);
    if (!conditionalLinks.has(a)) conditionalLinks.set(a, new Map());
    if (!conditionalLinks.has(b)) conditionalLinks.set(b, new Map());
    conditionalLinks.get(a).set(b, condition);
    conditionalLinks.get(b).set(a, condition);
    connect(a, b);
  }

  const tileConnections = readConnections(data.connections ?? [], tiles, neighbors, secrets, secretTiles);
  const imageDefaults = data.markerImages ?? {};
  if (typeof imageDefaults !== "object" || Array.isArray(imageDefaults)) {
    throw new Error("Marker images must be keyed by token type.");
  }
  const markerImages = new Map();
  for (const [type, art] of Object.entries(imageDefaults)) {
    if (!Object.hasOwn(marker, type) ||
        (art !== null && (typeof art !== "object" || Array.isArray(art))) ||
        (art?.imageAlt !== undefined && typeof art.imageAlt !== "string")) {
      throw new Error(`Invalid image default for marker type "${type}".`);
    }
    if (art?.image != null) markerImages.set(type, { image: readImage(art.image, url), imageAlt: art.imageAlt });
  }

  const entities = new Map();
  for (const entity of data.entities ?? []) {
    if (!namedRecord(entity) || entities.has(entity.id) ||
        typeof entity.description !== "string" || !Object.hasOwn(marker, entity.type) ||
        !tiles.has(entity.tile) || (entity.image != null && typeof entity.image !== "string") ||
        !validImageChoice(entity) || !validEventFields(entity) || (isCharacter(entity) && !validCharacterStats(entity)) ||
        (entity.fixed !== undefined && typeof entity.fixed !== "boolean") ||
        (entity.gmNotes !== undefined && typeof entity.gmNotes !== "string") || !validTrapFields(entity)) {
      throw new Error("Invalid map entity or unknown starting tile.");
    }
    entities.set(entity.id, {
      ...entity,
      fixed: entity.type === "room" || isEgressMarker(entity.type) || entity.fixed === true,
      image: readImage(entity.image || undefined, url),
      ...eventFields(entity),
      ...(entity.type === "entrance" && entity.closing !== undefined ? {
        closing: readSequence(entity.closing, `exit for "${entity.name}"`, url)
      } : {}),
      ...(entity.type === "cutscene" && entity.slides ? {
        slides: resolveSlides(entity.slides, url)
      } : {})
    });
  }
  for (const entity of entities.values()) {
    if (entity.type === "stairway" && (entity.destination !== undefined || entity.direction !== undefined) &&
        (!tiles.has(entity.destination) || !neighbors.get(entity.tile).has(entity.destination) ||
          !["up", "down"].includes(entity.direction))) {
      throw new Error(`Invalid linked stairway for "${entity.name}".`);
    }
    const { destination, next } = eventFields(entity);
    if (destination && !tiles.has(destination)) throw new Error(`Unknown teleport destination for "${entity.name}".`);
    if (next && (next === entity.id || !["monster", "cutscene"].includes(entities.get(next)?.type))) {
      throw new Error(`Invalid transition target for "${entity.name}".`);
    }
  }
  for (const floor of floors.values()) {
    for (const encounter of floor.wanderingMonsters?.entries ?? []) {
      if (encounter.next && !["monster", "cutscene"].includes(entities.get(encounter.next)?.type)) {
        throw new Error(`Invalid transition target for "${encounter.name}".`);
      }
    }
  }
  addEgressMarkers(floors, tiles, neighbors, conditionalLinks, entities);
  const defaultRevealed = data.floors.flatMap((floor, index) => {
    if (floor.ingress !== undefined) return index === 0 ? [floor.ingress] : [];
    const authored = floors.get(floor.id).tiles.filter(tile => tile.revealed === true).map(tile => tile.id);
    return index === 0 && !authored.length ? [floors.get(floor.id).ingress] : authored;
  });
  return {
    id: data.id, title: data.title, flags, floors, tiles, neighbors, conditionalLinks, secrets, secretTiles, entities,
    markerImages, defaultRevealed, ...tileConnections, migrateGridSave: data.migrateGridSave === true,
    opening: readSequence(data.opening, "opening", url), closing: readSequence(data.closing, "closing", url)
  };
}

export function validTrapFields(entity) {
  return entity.type !== "trap" ||
    ((entity.trigger === undefined || typeof entity.trigger === "string") &&
     (entity.trapState === undefined || Object.hasOwn(trapStates, entity.trapState)));
}

export function trapFields(entity) {
  return entity.type === "trap" ? {
    trigger: entity.trigger ?? "",
    trapState: entity.trapState ?? "armed"
  } : {};
}

function validImageChoice(entity) {
  return (entity.useDefaultImage === undefined || typeof entity.useDefaultImage === "boolean") &&
    (entity.useDefaultImage !== true || entity.image == null);
}

export function markerPortrait(entity, defaults) {
  if (!entity) return {};
  const art = entity.useDefaultImage ? defaults.get(entity.type) : entity;
  return { image: art?.image, imageAlt: art?.imageAlt || entity.name };
}

export function validMarkerDetails(details) {
  return details && typeof details.name === "string" && details.name.trim() &&
    Object.hasOwn(marker, details.type) && typeof details.description === "string" && validTrapFields(details) &&
    validImageChoice(details) && validEventFields(details) && (!isCharacter(details) || validCharacterStats(details)) &&
    (details.image === null || (typeof details.image === "string" && /^https?:[/][/]/i.test(details.image)));
}
