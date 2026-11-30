import { rollDice } from "./event-data.js";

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

export function firstLevelSpellsFor(wizard) {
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
