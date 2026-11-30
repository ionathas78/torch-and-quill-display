import { rollDice } from "./event-data.js";

// AD&D 2e Player's Handbook, chapters 1–3 and tables 7, 8, 13 and 22.
export const abilities = {
  str: "Strength", dex: "Dexterity", con: "Constitution",
  int: "Intelligence", wis: "Wisdom", cha: "Charisma"
};

const classes = {
  Fighter: { str: 9 },
  Paladin: { str: 12, con: 9, wis: 13, cha: 17 },
  Ranger: { str: 13, dex: 13, con: 14, wis: 14 },
  Mage: { int: 9 },
  Cleric: { wis: 9 },
  Druid: { wis: 12, cha: 15 },
  Thief: { dex: 9 },
  Bard: { dex: 12, int: 13, cha: 15 }
};

const specialists = {
  Abjurer: { minimums: { wis: 15 }, races: ["Human"] },
  Conjurer: { minimums: { con: 15 }, races: ["Human", "Half-elf"] },
  Diviner: { minimums: { wis: 16 }, races: ["Human", "Half-elf", "Elf"] },
  Enchanter: { minimums: { cha: 16 }, races: ["Human", "Half-elf", "Elf"] },
  Illusionist: { minimums: { dex: 16 }, races: ["Human", "Gnome"] },
  Invoker: { minimums: { con: 16 }, races: ["Human"] },
  Necromancer: { minimums: { wis: 16 }, races: ["Human"] },
  Transmuter: { minimums: { dex: 15 }, races: ["Human", "Half-elf"] }
};

const races = {
  Human: { classes: Object.keys(classes) },
  Dwarf: {
    minimums: { str: 8, con: 11 }, maximums: { dex: 17, cha: 17 },
    adjustments: { con: 1, cha: -1 },
    classes: ["Fighter", "Cleric", "Thief", "Fighter/Cleric", "Fighter/Thief"]
  },
  Elf: {
    minimums: { dex: 6, con: 7, int: 8, cha: 8 },
    adjustments: { dex: 1, con: -1 },
    classes: ["Fighter", "Ranger", "Mage", "Cleric", "Thief", "Fighter/Mage", "Fighter/Thief", "Mage/Thief",
      "Fighter/Mage/Thief"]
  },
  Gnome: {
    minimums: { str: 6, con: 8, int: 6 }, adjustments: { int: 1, wis: -1 },
    classes: ["Fighter", "Cleric", "Thief", "Fighter/Cleric", "Fighter/Illusionist", "Fighter/Thief",
      "Cleric/Illusionist", "Cleric/Thief", "Illusionist/Thief"]
  },
  "Half-elf": {
    minimums: { dex: 6, con: 6, int: 4 },
    classes: ["Fighter", "Ranger", "Mage", "Cleric", "Druid", "Thief", "Bard",
      "Fighter/Cleric", "Fighter/Druid", "Fighter/Mage", "Fighter/Thief", "Cleric/Ranger", "Cleric/Mage",
      "Druid/Mage", "Mage/Thief", "Fighter/Mage/Cleric", "Fighter/Mage/Druid", "Fighter/Mage/Thief"]
  },
  Halfling: {
    minimums: { str: 7, dex: 7, con: 10, int: 6 }, maximums: { wis: 17 },
    adjustments: { dex: 1, str: -1 },
    classes: ["Fighter", "Cleric", "Thief", "Fighter/Thief"]
  }
};

const classNames = [...new Set([
  ...Object.keys(classes), ...Object.keys(specialists), ...Object.values(races).flatMap(race => race.classes)
])];

function scoreRequirements(scores, minimums = {}, maximums = {}) {
  return Object.keys(abilities).flatMap(ability => {
    if (scores[ability] < minimums[ability]) return [`${ability.toUpperCase()} ≥ ${minimums[ability]}`];
    if (scores[ability] > maximums[ability]) return [`${ability.toUpperCase()} ≤ ${maximums[ability]}`];
    return [];
  });
}

export function raceOptions(base) {
  return Object.entries(races).map(([name, { minimums, maximums }]) =>
    ({ name, missing: scoreRequirements(base, minimums, maximums) }));
}

export function adjustedScores(base, race) {
  const adjustments = races[race]?.adjustments;
  return Object.fromEntries(Object.keys(abilities).map(ability => [ability, base[ability] + (adjustments?.[ability] ?? 0)]));
}

export function classOptions(scores, race) {
  if (!Object.hasOwn(races, race)) return [];
  return classNames.map(name => {
    if (!races[race].classes.includes(name) && !specialists[name]?.races.includes(race)) {
      return { name, missing: [], blockedByRace: true };
    }
    const minimums = {};
    for (const component of name.split("/")) {
      const requirements = classes[component] ?? { int: 9, ...specialists[component].minimums };
      for (const [ability, minimum] of Object.entries(requirements)) {
        minimums[ability] = Math.max(minimums[ability] ?? 0, minimum);
      }
    }
    return { name, missing: scoreRequirements(scores, minimums) };
  });
}

export function rollAbilitySet(method, random = Math.random) {
  const dropLowest = method === "V";
  return Object.keys(abilities).map(() => {
    const { rolls, total } = rollDice(dropLowest ? "4d6" : "3d6", random);
    return { rolls, score: total - (dropLowest ? Math.min(...rolls) : 0) };
  });
}

export function qualifiesForExceptionalStrength(scores, race, chosenClass) {
  return scores.str === 18 && race !== "Halfling" &&
    chosenClass.split("/").some(name => ["Fighter", "Paladin", "Ranger"].includes(name));
}
