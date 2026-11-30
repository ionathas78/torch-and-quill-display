import { parseDice, rollDice } from "./event-data.js";

// Starter equipment is a curated draw from the PHB, not a starting-gold purchase.
// Damage uses the PHB weapon table (S/M, then Large). Mace is the footman’s mace.
const flightArrows = { name: "flight arrows", quantity: 12 };

const weaponList = {
  Club: { size: "M", melee: true, thrown: true, damage: ["1d6", "1d3"] },
  Dagger: { size: "S", melee: true, thrown: true, damage: ["1d4", "1d3"] },
  Dart: { size: "S", thrown: true, damage: ["1d3", "1d2"] },
  "Hand axe": { size: "M", melee: true, thrown: true, damage: ["1d6", "1d4"] },
  "Long bow": { size: "L", missile: true, twoHands: true, ammunition: flightArrows, elfBonus: true, damage: ["1d6"] },
  "Long sword": { size: "M", melee: true, elfBonus: true, damage: ["1d8", "1d12"] },
  Mace: { size: "M", melee: true, damage: ["1d6+1", "1d6"] },
  Scimitar: { size: "M", melee: true, damage: ["1d8"] },
  "Short bow": { size: "M", missile: true, twoHands: true, ammunition: flightArrows, elfBonus: true, damage: ["1d6"] },
  "Short sword": { size: "S", melee: true, elfBonus: true, damage: ["1d6", "1d8"] },
  Sickle: { size: "S", melee: true, damage: ["1d4+1", "1d4"] },
  Sling: { size: "S", missile: true, ammunition: { name: "sling bullets", quantity: 10 }, damage: ["1d4+1", "1d6+1"] },
  Spear: { size: "M", melee: true, thrown: true, damage: ["1d6", "1d8"] },
  Staff: { size: "L", melee: true, twoHands: true, damage: ["1d6"] },
  "War hammer": { size: "M", melee: true, thrown: true, damage: ["1d4+1", "1d4"] }
};

const classesWithAnyWeapon = ["Fighter", "Paladin", "Ranger", "Bard"];
const priestWeapons = {
  Cleric: ["Club", "Mace", "Sling", "Staff", "War hammer"],
  Druid: ["Club", "Dagger", "Dart", "Scimitar", "Sickle", "Sling", "Spear", "Staff"]
};
const thiefWeapons = ["Club", "Dagger", "Dart", "Long sword", "Short bow", "Short sword", "Sling", "Staff"];
const wizardWeapons = ["Dagger", "Dart", "Sling", "Staff"];

const thiefExpendables = [
  "Vial of aniseed", "Bag of marbles", "Packet of dog pepper", "Vial of catstink",
  "Vial of weaponblack", "Block of wax"
].map(name => ({ name }));

function weaponDescription(weapon) {
  const { name, ammunition } = weapon;
  return ammunition ? `${name} with ${ammunition.quantity} ${ammunition.name}` : name;
}

// PHB Tables 1 and 2, limited to the values available at character creation.
function meleeAdjustment(strength, exceptionalStrength) {
  if (strength === 18 && exceptionalStrength !== null) {
    if (exceptionalStrength === 100) return 3;
    return exceptionalStrength >= 51 ? 2 : 1;
  }
  if (strength <= 3) return -3;
  if (strength <= 5) return -2;
  if (strength <= 7) return -1;
  return strength >= 17 ? 1 : 0;
}

function strengthDamageAdjustment(strength, exceptionalStrength) {
  if (strength === 18 && exceptionalStrength !== null) {
    if (exceptionalStrength === 100) return 6;
    if (exceptionalStrength >= 91) return 5;
    return exceptionalStrength >= 76 ? 4 : 3;
  }
  if (strength <= 2) return strength === 1 ? -4 : -2;
  if (strength <= 5) return -1;
  if (strength >= 19) return 7;
  if (strength === 18) return 2;
  return Number(strength >= 16);
}

export function weaponDamageCode(weaponName, strength, exceptionalStrength) {
  const weapon = weaponList[weaponName];
  const bonus = weapon.melee || weapon.thrown ? strengthDamageAdjustment(strength, exceptionalStrength) : 0;
  const [small, large = small] = weapon.damage.map(code => {
    const { count, sides, modifier } = parseDice(code);
    const adjusted = modifier + bonus;
    return `${count}d${sides}${adjusted > 0 ? "+" : ""}${adjusted || ""}`;
  });
  const code = small === large ? small : `${small} S/M, ${large} L`;
  return small.includes("-") || large.includes("-") ? `${code}; min 1` : code;
}

function missileAdjustment(dexterity) {
  if (dexterity < 6) return dexterity - 6;
  if (dexterity >= 19) return 3;
  if (dexterity >= 17) return 2;
  return Number(dexterity === 16);
}

function defenseAdjustment(dexterity) {
  if (dexterity < 7) return 7 - dexterity;
  return -Math.min(4, Math.max(0, dexterity - 14));
}

function racialAttackBonus(race, weapon, ranged) {
  if (race === "Elf") return Number(Boolean(weapon.elfBonus));
  return Number(race === "Halfling" && ranged && (weapon.thrown || weapon.ammunition?.name === "sling bullets"));
}

function pick(options, label, results, random) {
  if (options.length === 1) return options[0];
  const code = `d${options.length}`;
  const { total } = rollDice(code, random);
  const selection = options[total - 1];
  results.push(`${label} ${code} = ${total} → ${selection.name}`);
  return selection;
}

export function rollSecondaryGear(table, chosenClass, race, primaryName, random) {
  const primary = weaponList[primaryName];
  const results = [];
  if (table === "Thief") {
    const { total } = rollDice("d2", random);
    results.push(`Thief secondary d2 = ${total} → ${total === 1 ? "expendable" : "weapon"}`);
    if (total === 1) {
      const { name } = pick(thiefExpendables, "Thief expendable", results, random);
      return { name, label: "Thief expendable", quantity: 1, result: results.join(" · ") };
    }
  }

  const alternatives = availableWeapons(chosenClass.split("/"), isSmallRace(race)).filter(weapon => weapon.name !== primaryName);
  let options;
  if (primary.melee) {
    options = alternatives.filter(weapon => weapon.missile || weapon.thrown ||
      (weapon.melee && weapon.size === "S" && primary.size !== "S"));
  } else {
    const melee = alternatives.filter(weapon => weapon.melee);
    const lightMelee = melee.filter(weapon => weapon.size === "S");
    options = lightMelee.length ? lightMelee : melee.filter(weapon => weapon.size === "M");
  }
  const weapon = pick(options, "Secondary weapon", results, random);
  return { name: weaponDescription(weapon), weaponName: weapon.name, label: "Secondary weapon", result: results.join(" · ") };
}

function armorOptions(components, wizard, shieldPossible) {
  const has = name => components.includes(name);
  // Give multiclass wizards gear they can cast in and thieves gear they can use their skills in.
  if (wizard) return [{ name: "No armor", ac: 10 }];
  const light = [{ name: "Padded armor", ac: 8 }, { name: "Leather armor", ac: 8 }];
  const studded = { name: "Studded leather", ac: 7 };
  const chain = { name: "Chain mail", ac: 5 };
  const medium = [{ name: "Ring mail", ac: 7 }, { name: "Scale mail", ac: 6 }, chain];
  let choices;
  if (has("Druid")) choices = [...light, { name: "Hide armor", ac: 6 }];
  else if (has("Thief") || has("Ranger")) choices = [...light, studded];
  else if (has("Bard")) choices = [...light, studded, ...medium];
  else choices = [...light, studded, ...medium, { name: "Splint mail", ac: 4 }];

  const canUseShield = shieldPossible && !has("Thief") && !has("Bard");
  if (!canUseShield) return choices;
  const shield = has("Druid") ? "wooden shield" : "shield";
  return [...choices, ...choices.map(({ name, ac }) => ({ name: `${name} and ${shield}`, ac: ac - 1, shield: true }))];
}

function isSmallRace(race) {
  return race === "Gnome" || race === "Halfling";
}

function availableWeapons(components, small) {
  const priest = components.find(component => Object.hasOwn(priestWeapons, component));
  const available = priest ? priestWeapons[priest]
    : components.some(component => classesWithAnyWeapon.includes(component)) ? Object.keys(weaponList)
    : components.includes("Thief") ? thiefWeapons : wizardWeapons;
  return available.filter(name => !small || weaponList[name].size !== "L")
    .map(name => ({ name, ...weaponList[name] }));
}

export function rollStartingGear(chosenClass, race, scores, exceptionalStrength, wizard, random = Math.random) {
  const components = chosenClass.split("/");
  const small = isSmallRace(race);
  const weapons = availableWeapons(components, small);
  // Give a racial favorite an extra entry while keeping other permitted weapons in the draw.
  const favorites = weapons.filter(weapon => racialAttackBonus(race, weapon, Boolean(weapon.thrown || weapon.missile)));
  const results = [];
  const weapon = pick([...weapons, ...favorites], "Weapon", results, random);
  const shieldPossible = weapon.melee && !weapon.twoHands && !(small && weapon.size === "M");
  const armor = pick(armorOptions(components, wizard, shieldPossible), "Armor", results, random);
  const ac = armor.ac + defenseAdjustment(scores.dex);
  const thac0 = 20;
  const strength = meleeAdjustment(scores.str, exceptionalStrength);
  const melee = weapon.melee ? thac0 - strength - racialAttackBonus(race, weapon, false) : null;
  const ranged = weapon.missile || weapon.thrown
    ? thac0 - missileAdjustment(scores.dex) - (weapon.thrown ? strength : 0) - racialAttackBonus(race, weapon, true)
    : null;
  return {
    weaponName: weapon.name,
    weapon: weaponDescription(weapon), armor: armor.name,
    ac, shield: armor.shield === true, thac0, melee, ranged,
    result: results.join(" · ")
  };
}
