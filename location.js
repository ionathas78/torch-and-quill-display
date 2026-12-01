import { trapFields } from "./adventure.js";

export class Location {
  constructor(id) {
    this.id = id;
  }

  arrive(travelers) {
    return { type: "arrive", locationId: this.id, travelers: travelers.map(({ id }) => id) };
  }

  leave(travelers) {
    return { type: "leave", locationId: this.id, travelers: travelers.map(({ id }) => id) };
  }
}

export class Tile extends Location {
  arrive(travelers, { traps, reveal }) {
    const partyArrived = travelers.some(({ type }) => type === "party" || type === "pc");
    return {
      ...super.arrive(travelers),
      reveal,
      traps: partyArrived ? traps.filter(trap => trapFields(trap).trapState === "armed") : []
    };
  }
}
