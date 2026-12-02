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

// First-level wizard spells from the AD&D 2e Player's Handbook, Appendix 3.
const spellSchools = {
  Abjuration: ["Protection from Evil"],
  Alteration: [
    "Affect Normal Fires", "Burning Hands", "Color Spray", "Comprehend Languages", "Dancing Lights",
    "Enlarge", "Erase", "Feather Fall", "Gaze Reflection", "Hold Portal", "Jump", "Light", "Mending",
    "Message", "Shocking Grasp", "Spider Climb", "Wizard Mark"
  ],
  Conjuration: ["Armor", "Find Familiar", "Grease", "Mount", "Unseen Servant"],
  Divination: ["Detect Magic", "Identify", "Read Magic"],
  Enchantment: ["Charm Person", "Friends", "Hypnotism", "Sleep", "Taunt"],
  Evocation: ["Magic Missile", "Shield", "Tenser’s Floating Disc", "Wall of Fog"],
  Illusion: ["Audible Glamer", "Change Self", "Nystul’s Magical Aura", "Phantasmal Force", "Spook", "Ventriloquism"],
  Necromancy: ["Chill Touch"]
};

const firstLevel = [
  ...Object.entries(spellSchools).flatMap(([school, names]) => names.map(name => ({ name, schools: [school] }))),
  { name: "Alarm", schools: ["Abjuration", "Evocation"] },
  { name: "Cantrip", schools: [] },
  { name: "Detect Undead", schools: ["Divination", "Necromancy"] }
];

const specialties = {
  Abjurer: { school: "Abjuration", opposed: ["Alteration", "Illusion"] },
  Conjurer: { school: "Conjuration", opposed: ["Evocation"] },
  Diviner: { school: "Divination", opposed: ["Conjuration"] },
  Enchanter: { school: "Enchantment", opposed: ["Evocation", "Necromancy"] },
  Illusionist: { school: "Illusion", opposed: ["Necromancy", "Evocation", "Abjuration"] },
  Invoker: { school: "Evocation", opposed: ["Enchantment", "Conjuration"] },
  Necromancer: { school: "Necromancy", opposed: ["Illusion", "Enchantment"] },
  Transmuter: { school: "Alteration", opposed: ["Abjuration", "Necromancy"] }
};

function firstLevelSpellsFor(wizard) {
  const specialty = specialties[wizard];
  return firstLevel.filter(({ schools }) =>
    !specialty || !schools.length || schools.some(school => !specialty.opposed.includes(school)));
}

// PHB Table 4, Intelligence 9–19. A rolled PC cannot start above 19.
const spellLimits = [6, 7, 7, 7, 9, 9, 11, 11, 14, 18, Infinity];
const learnChances = [35, 40, 45, 50, 55, 60, 65, 70, 75, 85, 95];

// DMG Chapter 7, Player/DM Collaboration. The Complete Wizard's Handbook
// allows diviners to use lesser divination for their specialization benefits.
export function rollStartingSpellbook(wizard, intelligence, random = Math.random) {
  const { rolls, total } = rollDice("3d4", random);
  const limit = Math.min(total, spellLimits[intelligence - 9]);
  const specialty = specialties[wizard];
  const spells = ["Read Magic", "Detect Magic"];
  const pool = firstLevelSpellsFor(wizard).filter(({ name }) => !spells.includes(name));
  const results = [`3d4 [${rolls.join(", ")}] = ${total} · target ${limit} including Read Magic and Detect Magic`];

  function draw(options) {
    const count = options.length;
    const index = count === 1 ? 1 : rollDice(`d${count}`, random).total;
    const spell = options[index - 1];
    pool.splice(pool.indexOf(spell), 1);
    return { spell, selection: count === 1 ? spell.name : `d${count} = ${index} → ${spell.name}` };
  }

  if (specialty) {
    const { spell, selection } = draw(pool.filter(candidate => candidate.schools.includes(specialty.school)));
    spells.push(spell.name);
    results.push(`${selection} (specialty spell)`);
  }

  while (spells.length < limit && pool.length) {
    const { spell, selection } = draw(pool);
    if (!specialty) {
      spells.push(spell.name);
      results.push(selection);
      continue;
    }
    const chance = learnChances[intelligence - 9] + (spell.schools.includes(specialty.school) ? 15 : -15);
    const check = rollDice("d100", random).total;
    const learned = check <= chance;
    if (learned) spells.push(spell.name);
    results.push(`${selection} · d100 = ${check} vs ${Math.min(chance, 100)}% · ${learned ? "learned" : "failed"}`);
  }

  return { spells, result: results.join(" | ") };
}

// Secondary items, including multiclass table selection.
const wizardScrolls = [
  "Magic Missile", "Burning Hands", "Sleep", "Grease", "Color Spray",
  "Spook", "Phantasmal Force", "Wall of Fog", "Shield", "Protection from Evil"
];

const clericItems = [
  "Vial of holy water", "Potion of healing", "Priest scroll of Bless",
  "Priest scroll of Command", "Priest scroll of Cure Light Wounds",
  "Priest scroll of Protection from Evil"
];

const bardItems = [
  "Potion of healing", "Potion of climbing", "Potion of invisibility",
  "Potion of levitation", "Potion of water breathing", "Potion of ventriloquism"
];

const thiefExpendables = [
  "Vial of aniseed", "Bag of marbles", "Packet of dog pepper", "Vial of catstink",
  "Vial of weaponblack", "Block of wax"
].map(name => ({ name }));

function rollSecondaryGear(itemTableClass, chosenClass, race, primaryWeaponName, random) {
  const primaryWeapon = weaponList[primaryWeaponName];
  const results = [];
  if (itemTableClass === "Thief") {
    const { total } = rollDice("d2", random);
    results.push(`Thief secondary d2 = ${total} → ${total === 1 ? "expendable" : "weapon"}`);
    if (total === 1) {
      const { name } = pick(thiefExpendables, "Thief expendable", results, random);
      return { name, quantity: 1, result: results.join(" · ") };
    }
  }

  const alternatives = availableWeapons(chosenClass.split("/"), isSmallRace(race)).filter(weapon => weapon.name !== primaryWeaponName);
  let options;
  if (primaryWeapon.melee) {
    options = alternatives.filter(weapon => weapon.missile || weapon.thrown ||
      (weapon.melee && weapon.size === "S" && primaryWeapon.size !== "S"));
  } else {
    const melee = alternatives.filter(weapon => weapon.melee);
    const lightMelee = melee.filter(weapon => weapon.size === "S");
    options = lightMelee.length ? lightMelee : melee.filter(weapon => weapon.size === "M");
  }
  const weapon = pick(options, "Secondary weapon", results, random);
  return { name: weaponDescription(weapon), weaponName: weapon.name, result: results.join(" · ") };
}

function rollStartingConsumable(itemTableClass, wizard, random) {
  let options;
  if (itemTableClass === wizard) {
    const allowed = new Set(firstLevelSpellsFor(wizard).map(({ name }) => name));
    options = wizardScrolls.filter(spell => allowed.has(spell))
      .map(spell => `Wizard scroll of ${spell} (deciphered)`);
  } else {
    options = itemTableClass === "Cleric" ? clericItems : bardItems;
  }
  const code = `d${options.length}`;
  const { total } = rollDice(code, random);
  const name = options[total - 1];
  return { name, quantity: 1, result: `${code} = ${total} → ${name} ×1` };
}

export function rollStartingSecondary(chosenClass, race, primaryWeaponName, wizard, random = Math.random) {
  const tables = chosenClass.split("/").filter(component =>
    component === wizard || ["Fighter", "Thief", "Cleric", "Bard"].includes(component));
  if (!tables.length) return undefined;

  const code = `d${tables.length}`;
  const choice = tables.length > 1 ? rollDice(code, random).total : 1;
  const itemTableClass = tables[choice - 1];
  const secondaryItem = itemTableClass === "Fighter" || itemTableClass === "Thief"
    ? rollSecondaryGear(itemTableClass, chosenClass, race, primaryWeaponName, random)
    : rollStartingConsumable(itemTableClass, wizard, random);
  if (tables.length > 1) secondaryItem.result = `Class table ${code} = ${choice} → ${itemTableClass} · ${secondaryItem.result}`;
  return secondaryItem;
}
