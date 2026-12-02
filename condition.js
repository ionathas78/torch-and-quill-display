export const conditionTypes = ["damage", "status", "mental", "movement", "other"];

export const conditionPresets = [
  { name: "Poisoned", type: "damage", icon: "☠" },
  { name: "Stunned", type: "status", icon: "⚡" },
  { name: "Blinded", type: "status", icon: "◉" },
  { name: "Charmed", type: "mental", icon: "♥" },
  { name: "Deafened", type: "status", icon: "🔇" },
  { name: "Frightened", type: "mental", icon: "!" },
  { name: "Grappled", type: "movement", icon: "⛓" },
  { name: "Incapacitated", type: "status", icon: "◼" },
  { name: "Invisible", type: "status", icon: "◌" },
  { name: "Paralyzed", type: "movement", icon: "▣" },
  { name: "Petrified", type: "movement", icon: "◆" },
  { name: "Prone", type: "movement", icon: "↘" },
  { name: "Restrained", type: "movement", icon: "⌗" },
  { name: "Unconscious", type: "status", icon: "☾" },
  { name: "Silenced", type: "status", icon: "∅" },
  { name: "Slowed", type: "movement", icon: "⌛" },
  { name: "Hastened", type: "movement", icon: "»" }
];

const defaultIcons = { damage: "✹", status: "◆", mental: "✦", movement: "↔", other: "●" };
export function conditionGlyph(condition) {
  return condition.icon ?? defaultIcons[condition.type] ?? defaultIcons.other;
}

function validDetails(condition) {
  return Boolean(condition && typeof condition.name === "string" && condition.name.trim() &&
    conditionTypes.includes(condition.type) &&
    (condition.remaining === null || Number.isSafeInteger(condition.remaining) && condition.remaining > 0) &&
    (condition.timing === undefined || ["turn", "round"].includes(condition.timing)) &&
    (condition.note === undefined || typeof condition.note === "string") &&
    (condition.rules === undefined || typeof condition.rules === "string") &&
    (condition.saveEachRound === undefined || typeof condition.saveEachRound === "boolean") &&
    (condition.icon === undefined || typeof condition.icon === "string" && condition.icon.length <= 8) &&
    (condition.iconId === undefined || typeof condition.iconId === "string"));
}

export function validCondition(condition) {
  return validDetails(condition) && typeof condition.id === "string" && typeof condition.actorId === "string" &&
    [condition.lastRound, condition.lastTurn, condition.firstRound].every(value => value === undefined || Number.isSafeInteger(value) && value > 0);
}

export class Condition {
  constructor(record) {
    this.record = record;
  }

  advance({ turnEnded, roundEnded, round, turn }) {
    const { remaining, timing, lastTurn, lastRound, firstRound } = this.record;
    if (remaining === null) return { condition: this.record };
    if (timing === "turn" ? !turnEnded || (lastTurn ?? 0) >= turn :
      !(timing === "round" ? roundEnded && round >= (firstRound ?? 1) : turnEnded) || (lastRound ?? 0) >= round) {
      return { condition: this.record };
    }
    const marker = timing === "turn" ? { lastTurn: turn } : { lastRound: round };
    const condition = { ...this.record, ...marker, remaining: remaining - 1 };
    const event = remaining === 1 ? "conditionExpired" : remaining === 2 ? "conditionWarning" : "conditionTick";
    return { condition: condition.remaining ? condition : null, event: { type: event, condition, round } };
  }
}

const libraryKey = "torch-and-quill:condition-library:v1";
const iconPattern = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;

export class ConditionLibrary {
  #storage;
  #templates = [];
  #icons = {};

  constructor(storage) {
    this.#storage = storage;
    try {
      const data = JSON.parse(storage.getItem(libraryKey));
      if (Array.isArray(data?.templates)) this.#templates = data.templates.filter(validDetails);
      this.#icons = Object.fromEntries(Object.entries(data?.icons ?? {}).filter(([, url]) =>
        typeof url === "string" && iconPattern.test(url)));
    } catch {
      // Conditions can still be applied when browser storage is unavailable.
    }
  }

  get templates() {
    return this.#templates.map(template => ({ ...template }));
  }

  icon(id) {
    return Object.hasOwn(this.#icons, id) ? this.#icons[id] : undefined;
  }

  save(details, { template = false, iconUrl } = {}) {
    if (!validDetails(details) || (iconUrl !== undefined && !iconPattern.test(iconUrl))) return undefined;
    const iconId = iconUrl ? crypto.randomUUID() : details.iconId;
    const result = iconId ? { ...details, iconId } : { ...details };
    const icons = iconUrl ? { ...this.#icons, [iconId]: iconUrl } : this.#icons;
    const templates = template
      ? [...this.#templates.filter(entry => entry.name.toLowerCase() !== result.name.toLowerCase()), result]
      : this.#templates;
    if (template || iconUrl) {
      try {
        this.#storage.setItem(libraryKey, JSON.stringify({ templates, icons }));
      } catch {
        return undefined;
      }
      this.#templates = templates;
      this.#icons = icons;
    }
    return result;
  }
}
