export class Actor {
  #session;

  constructor(id, session) {
    this.id = id;
    this.#session = session;
  }

  get record() {
    return this.#session.marker(this.id);
  }

  get location() {
    return this.#session.tile(this.#session.positionOf(this.id));
  }

  get travelsWithParty() {
    return false;
  }

  moveTo(tile) {
    return tile.move([this], "walk");
  }

  teleportTo(tile, moves) {
    return moves === undefined ? tile.teleport([this]) : this.stageMove(tile, moves);
  }

  stageMove(tile, moves) {
    const source = this.location;
    if (!this.record || this.record.fixed || !source || source.id === tile.id || tile.session !== this.#session) {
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
  get travelsWithParty() {
    return this.record?.type === "pc";
  }
}

export class Monster extends Character {
  #complete;

  constructor(id, session, complete) {
    super(id, session);
    this.#complete = complete;
  }

  defeat() {
    const monster = this.record;
    return monster?.type === "monster" && !monster.fixed && this.#complete(monster);
  }
}
