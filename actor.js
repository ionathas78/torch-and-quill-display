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
  get travelsWithParty() {
    return this.record?.type === "party";
  }
}

export class Character extends Actor {
  get travelsWithParty() {
    return this.record?.type === "pc";
  }
}
