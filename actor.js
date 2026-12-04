import { eventFields } from "./event-data.js";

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
  feature: { label: "Feature", icon: "✧" },
  cutscene: { label: "Cutscene", icon: "▤" },
  room: { label: "Room", icon: "▣" },
  stairway: { label: "Stairway", icon: "⇅" },
  entrance: { label: "Entrance / Exit", icon: "⇥" }
};

export function isCharacter(record) {
  return ["pc", "npc", "monster"].includes(record?.type);
}

function wholeNumber(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum;
}

export function validCharacterStats(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { hitPoints, maxHitPoints, experiencePoints, initiativeBonus } = value;
  return (hitPoints === undefined || wholeNumber(hitPoints)) &&
    (maxHitPoints === undefined || wholeNumber(maxHitPoints, 1)) &&
    (hitPoints === undefined || maxHitPoints === undefined || hitPoints <= maxHitPoints) &&
    (experiencePoints === undefined || wholeNumber(experiencePoints)) &&
    (initiativeBonus === undefined || Number.isSafeInteger(initiativeBonus));
}

const rolledSheet = /^.*\(AD&D 2e\)\r?\n/;
const legacyHealth = /^Hit points · (\d+)\r?$/m;

export function characterDescription(record) {
  const description = record?.description ?? "";
  return isCharacter(record) && rolledSheet.test(description)
    ? description.replace(/^Hit points · \d+\r?\n?/m, "") : description;
}

export function characterStatsFor(record) {
  const { hitPoints, maxHitPoints, experiencePoints = 0, initiativeBonus = 0, description } = record;
  const legacy = rolledSheet.test(description ?? "") ? Number(legacyHealth.exec(description)?.[1]) : NaN;
  const maximum = maxHitPoints ?? (hitPoints !== undefined ? Math.max(hitPoints, 1) :
    wholeNumber(legacy, 1) ? legacy : undefined);
  return { hitPoints: hitPoints ?? maximum, maxHitPoints: maximum, experiencePoints, initiativeBonus };
}

export class Actor {
  #session;
  #readRecord;

  constructor(id, session, readRecord = () => session.marker(id)) {
    this.id = id;
    this.#session = session;
    this.#readRecord = readRecord;
  }

  get record() {
    return this.#readRecord();
  }

  get icon() {
    const record = this.record;
    return record?.icon ?? marker[record?.type]?.icon;
  }

  get location() {
    return this.#session.tile(this.#session.positionOf(this.id));
  }

  get travelsWithParty() {
    return false;
  }

  startCombat(actors = [this]) {
    const location = this.location;
    if (!location || !this.#session.isExplored(location.id) || !actors.length ||
        actors.some(actor => actor?.location?.session !== this.#session ||
          (!isCharacter(actor.record) && actor.record?.type !== "party"))) return false;
    return this.#session.initiative.start(actors.map(actor => actor.id), location.id);
  }

  moveTo(tile) {
    return tile.move([this], "walk");
  }

  teleportTo(tile, moves) {
    return moves === undefined ? tile.teleport([this]) : this.stageMove(tile, moves);
  }

  stageMove(tile, moves) {
    const source = this.location;
    if (!this.#session.marker(this.id) || this.record.fixed || !source || source.id === tile.id || tile.session !== this.#session) {
      return false;
    }
    moves.push({ id: this.id, from: source.id, to: tile.id });
    return true;
  }
}

export class Party extends Actor {
  #roster;

  constructor(id, session, roster) {
    super(id, session);
    this.#roster = roster;
  }

  get members() {
    return this.travelsWithParty ? this.#roster.members() : [];
  }

  addMember(pc, tile = this.location) {
    if (!this.travelsWithParty || this.record.fixed || pc?.type !== "pc" ||
        !tile || tile !== this.location || !tile.session.isExplored(tile.id)) return false;
    return this.#roster.add(pc, tile.id);
  }

  canRejoin(pc) {
    const tile = this.location;
    const record = pc?.record;
    return this.travelsWithParty && !this.record.fixed && record?.type === "pc" && !record.fixed &&
      Boolean(tile && pc.location === tile);
  }

  rejoinMember(pc) {
    return this.canRejoin(pc) && this.#roster.rejoin(pc.id);
  }

  detachMember(pcId) {
    return this.members.some(pc => pc.id === pcId) && this.#roster.detach(pcId);
  }

  get travelsWithParty() {
    return this.record?.type === "party";
  }
}

export class Character extends Actor {
  #recordStats;

  constructor(id, session, recordStats, readRecord) {
    super(id, session, readRecord);
    this.#recordStats = recordStats;
  }

  get stats() {
    const record = this.record;
    return isCharacter(record) ? characterStatsFor(record) : undefined;
  }

  setHitPoints(hitPoints) {
    const stats = this.stats;
    return wholeNumber(hitPoints) && hitPoints <= stats?.maxHitPoints &&
      this.#updateStats(stats, { hitPoints });
  }

  setMaxHitPoints(maxHitPoints) {
    const stats = this.stats;
    return Boolean(stats && wholeNumber(maxHitPoints, 1) && this.#updateStats(stats, {
      maxHitPoints, hitPoints: Math.min(stats.hitPoints ?? maxHitPoints, maxHitPoints)
    }));
  }

  damage(amount) {
    return this.#adjustHealth(amount, "actorDamage");
  }

  heal(amount) {
    return this.#adjustHealth(amount, "actorHeal");
  }

  #adjustHealth(amount, type) {
    const stats = this.stats;
    if (!wholeNumber(amount, 1) || stats?.hitPoints === undefined) return false;
    const before = stats.hitPoints;
    const after = type === "actorDamage" ? Math.max(0, before - amount) : Math.min(stats.maxHitPoints, before + amount);
    return this.#updateStats(stats, { hitPoints: after }, {
      type, actorId: this.id, requested: amount, amount: Math.abs(after - before), before, after
    });
  }

  setExperiencePoints(experiencePoints) {
    if (this.record?.type === "monster") return false;
    const stats = this.stats;
    return Boolean(stats && wholeNumber(experiencePoints) && this.#updateStats(stats, { experiencePoints }));
  }

  addExperiencePoints(amount) {
    return wholeNumber(amount, 1) && this.setExperiencePoints(this.stats?.experiencePoints + amount);
  }

  subtractExperiencePoints(amount) {
    return wholeNumber(amount, 1) && this.setExperiencePoints(Math.max(0, this.stats?.experiencePoints - amount));
  }

  setInitiativeBonus(initiativeBonus) {
    const stats = this.stats;
    return Boolean(stats && Number.isSafeInteger(initiativeBonus) && this.#updateStats(stats, { initiativeBonus }));
  }

  #updateStats(stats, changes, event) {
    return Object.entries(changes).some(([key, value]) => stats[key] !== value) &&
      this.#recordStats({ ...stats, ...changes }, event);
  }

  get travelsWithParty() {
    return this.record?.type === "pc";
  }
}

export class Monster extends Character {
  #complete;
  #edit;

  constructor(id, session, recordStats, complete, edit) {
    super(id, session, recordStats);
    this.#complete = complete;
    this.#edit = edit;
  }

  setExperienceAward(xp) {
    const monster = this.record;
    if (monster?.type !== "monster" || (xp !== undefined && !wholeNumber(xp))) return false;
    const { name, type, description, image, useDefaultImage } = monster;
    return this.#edit({
      name, type, description, image, useDefaultImage, ...eventFields(monster), xp, eventFieldsEdited: true
    });
  }

  defeat() {
    const monster = this.record;
    return monster?.type === "monster" && !monster.fixed && this.#complete(monster);
  }
}

export class Trap extends Actor {
  #commit;

  constructor(id, session, commit) {
    super(id, session);
    this.#commit = commit;
  }

  disarm() {
    return this.#resolve("disarmed");
  }

  trigger(destination = this.record?.destination) {
    return this.#resolve("sprung", destination);
  }

  #resolve(status, destination) {
    const trap = this.record;
    const source = this.location;
    const invalid = { ok: false, reason: "The trap is resolved already or its destination is unavailable." };
    if (trap?.type !== "trap" || (trap.trapState ?? "armed") !== "armed" || !source) return invalid;

    const action = { type: "resolve-trap", marker: this.id, tile: source.id };
    let travel = { ok: true, events: [] };
    if (destination) {
      const target = source.session.tile(destination);
      if (target === source || !target?.allowsTeleport()) return invalid;
      const actors = source.session.travelActorsAt(source.id);
      if (actors.length) {
        travel = target.planTravel(actors, "teleport");
        if (!travel.ok) return travel;
        const party = actors.find(actor => actor.record.type === "party");
        Object.assign(action, { from: source.id, to: target.id, name: party?.record.name });
      }
    }
    return this.#commit(action, status, travel) ? travel :
      { ok: false, reason: "Trap resolution cannot start while session events are being delivered." };
  }
}

export class Cutscene extends Actor {
  #complete;

  constructor(id, session, complete) {
    super(id, session);
    this.#complete = complete;
  }

  finish() {
    const scene = this.record;
    return scene?.type === "cutscene" && !scene.fixed && this.#complete(scene);
  }
}

export class TeleportMarker extends Actor {
  activate(destination = this.record?.destination) {
    const source = this.location;
    if (this.record?.type !== "teleport" || !source) return { ok: false, reason: "The teleport is no longer available." };
    const target = source.session.tile(destination);
    return target?.teleport(source.session.travelActorsAt(source.id)) ?? { ok: false, reason: "Choose a destination." };
  }
}
