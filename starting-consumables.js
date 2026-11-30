import { rollDice } from "./event-data.js";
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

export function rollStartingConsumable(chosenClass, wizard, random = Math.random) {
  const components = chosenClass.split("/");
  let options;
  if (wizard) {
    const allowed = new Set(firstLevelSpellsFor(wizard).map(({ name }) => name));
    options = wizardScrolls.filter(spell => allowed.has(spell))
      .map(spell => `Wizard scroll of ${spell} (deciphered)`);
  } else if (components.includes("Cleric")) {
    options = clericItems;
  } else if (components.includes("Bard")) {
    options = bardItems;
  } else {
    return undefined;
  }
  const code = `d${options.length}`;
  const { total } = rollDice(code, random);
  const name = options[total - 1];
  return { name, result: `${code} = ${total} → ${name} ×1` };
}
