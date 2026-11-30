import { rollDice } from "./event-data.js";
import { rollSecondaryGear } from "./starting-gear.js?v=ammunition-count";
import { firstLevelSpellsFor } from "./starting-spells.js?v=starting-consumables";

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

function rollStartingConsumable(table, wizard, random) {
  let options;
  if (table === wizard) {
    const allowed = new Set(firstLevelSpellsFor(wizard).map(({ name }) => name));
    options = wizardScrolls.filter(spell => allowed.has(spell))
      .map(spell => `Wizard scroll of ${spell} (deciphered)`);
  } else {
    options = table === "Cleric" ? clericItems : bardItems;
  }
  const code = `d${options.length}`;
  const { total } = rollDice(code, random);
  const name = options[total - 1];
  return { name, label: "Consumable", quantity: 1, result: `${code} = ${total} → ${name} ×1` };
}

export function rollStartingSecondary(chosenClass, race, primaryName, wizard, random = Math.random) {
  const tables = chosenClass.split("/").filter(component =>
    component === wizard || ["Fighter", "Thief", "Cleric", "Bard"].includes(component));
  if (!tables.length) return undefined;

  const code = `d${tables.length}`;
  const choice = tables.length > 1 ? rollDice(code, random).total : 1;
  const table = tables[choice - 1];
  const item = table === "Fighter" || table === "Thief"
    ? rollSecondaryGear(table, chosenClass, race, primaryName, random)
    : rollStartingConsumable(table, wizard, random);
  if (tables.length > 1) item.result = `Class table ${code} = ${choice} → ${table} · ${item.result}`;
  return item;
}
