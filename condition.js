export const conditionTypes = ["damage", "status", "mental", "movement", "other"];

export function validCondition(condition) {
  return Boolean(condition && typeof condition.id === "string" && typeof condition.actorId === "string" &&
    typeof condition.name === "string" && condition.name.trim() && conditionTypes.includes(condition.type) &&
    (condition.remaining === null || Number.isSafeInteger(condition.remaining) && condition.remaining > 0) &&
    (condition.lastRound === undefined || Number.isSafeInteger(condition.lastRound) && condition.lastRound > 0) &&
    (condition.note === undefined || typeof condition.note === "string"));
}

export class Condition {
  constructor(record) {
    this.record = record;
  }

  endTurn(round) {
    const { remaining, lastRound } = this.record;
    if (remaining === null || (lastRound ?? 0) >= round) return { condition: this.record };
    const condition = { ...this.record, remaining: remaining - 1, lastRound: round };
    const event = remaining === 1 ? "conditionExpired" : remaining === 2 ? "conditionWarning" : "conditionTick";
    return { condition: condition.remaining ? condition : null, event: { type: event, condition, round } };
  }
}
