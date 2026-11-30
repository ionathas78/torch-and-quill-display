import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { adjustedScores, classOptions, qualifiesForExceptionalStrength, raceOptions, rollAbilitySet, startingHitPoints, startingSpellcasting } from "../character-rules.js";
import { rollStartingSecondary } from "../starting-consumables.js";
import { rollStartingGear, weaponDamageCode } from "../starting-gear.js";
import { rollStartingSpellbook } from "../starting-spells.js";
import { Session } from "../session.js";

const blocked = (choices, name) => choices.find(option => option.name === name)?.blockedByRace;
const check = (choices, name) => choices.find(option => option.name === name)?.missing;
const average = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

test("Method I keeps all three dice and Method V drops one lowest die from each of six sets", () => {
  const sequence = [5, 2, 3, 2];
  let index = 0;
  const sets = rollAbilitySet("V", () => (sequence[index++ % 4] - 1) / 6);
  assert.equal(index, 24);
  assert.equal(sets.length, 6);
  assert.deepEqual(sets[0], { rolls: [5, 2, 3, 2], score: 10 });
  assert.deepEqual(rollAbilitySet("I", () => 0.99), Array.from({ length: 6 }, () => ({ rolls: [6, 6, 6], score: 18 })));
});

test("racial minimums and maximums use rolled values; classes use modified values", () => {
  assert.deepEqual(check(raceOptions(average), "Dwarf"), ["CON ≥ 11"]);
  const stout = { ...average, dex: 18, con: 11, cha: 18 };
  assert.deepEqual(check(raceOptions(stout), "Dwarf"), ["DEX ≤ 17", "CHA ≤ 17"]);
  assert.deepEqual(check(raceOptions({ ...average, wis: 18 }), "Halfling"), ["WIS ≤ 17"]);

  const elf = { str: 13, dex: 12, con: 14, int: 9, wis: 14, cha: 18 };
  assert.deepEqual(check(raceOptions(elf), "Elf"), []);
  const adjusted = adjustedScores(elf, "Elf");
  assert.equal(adjusted.dex, 13);
  assert.equal(adjusted.con, 13);
  assert.deepEqual(check(classOptions(adjusted, "Elf"), "Ranger"), ["CON ≥ 14"]);
  assert.equal(blocked(classOptions(adjusted, "Elf"), "Paladin"), true);
  assert.equal(adjustedScores({ ...average, dex: 18 }, "Elf").dex, 19);
});

test("specialist and multiclass choices enforce each component and race restriction", () => {
  const gnome = adjustedScores({ ...average, dex: 16, int: 8 }, "Gnome");
  assert.deepEqual(check(classOptions(gnome, "Gnome"), "Fighter/Illusionist"), []);
  assert.deepEqual(check(classOptions({ ...gnome, str: 8, int: 8 }, "Gnome"), "Fighter/Illusionist"), ["STR ≥ 9", "INT ≥ 9"]);
  assert.equal(blocked(classOptions(gnome, "Gnome"), "Mage"), true);
  assert.equal(blocked(classOptions(gnome, "Gnome"), "Conjurer"), true);
  assert.equal(blocked(classOptions({ ...average, con: 18 }, "Elf"), "Conjurer"), true);
  assert.deepEqual(check(classOptions({ ...average, cha: 17, wis: 13 }, "Human"), "Paladin"), ["STR ≥ 12"]);
  assert.deepEqual(check(classOptions({ ...average, dex: 12, int: 13, cha: 15 }, "Half-elf"), "Bard"), []);
  assert.deepEqual(check(classOptions({ ...average, int: 9, wis: 12, cha: 15 }, "Half-elf"), "Fighter/Mage/Druid"), []);
  assert.equal(blocked(classOptions(average, "Human"), "Fighter/Mage"), true);
});

test("exceptional Strength is limited to qualifying warriors", () => {
  assert.equal(qualifiesForExceptionalStrength({ str: 18 }, "Elf", "Fighter/Mage"), true);
  assert.equal(qualifiesForExceptionalStrength({ str: 18 }, "Human", "Paladin"), true);
  assert.equal(qualifiesForExceptionalStrength({ str: 18 }, "Halfling", "Fighter/Thief"), false);
  assert.equal(qualifiesForExceptionalStrength({ str: 18 }, "Human", "Cleric"), false);
  assert.equal(qualifiesForExceptionalStrength({ str: 17 }, "Human", "Fighter"), false);
});

test("creating a character in a party is atomic and reload can redo the whole addition", async () => {
  const data = JSON.parse(await readFile(new URL("../adventures/lantern-keep/adventure.json", import.meta.url)));
  const url = "https://example.test/adventure.json";
  const adventure = readAdventure(data, url);
  const session = new Session(adventure, url, () => null);
  const pc = { id: "rowan", type: "pc", name: "Rowan", description: "Elf Fighter", image: null };

  assert.equal(session.addMarker(pc, "east-stairs", "party"), false);
  assert.equal(session.addMarker({ ...pc, type: "npc" }, "entry", "party"), false);
  assert.equal(session.addMarker(pc, "entry", "party"), true);
  assert.equal(session.marker(pc.id), undefined);
  assert.deepEqual(session.rosterFor("party").map(marker => marker.name), ["Rowan"]);
  assert.equal(session.undo(), true);
  assert.equal(session.rosterFor("party").length, 0);

  const restored = new Session(adventure, url, () => session.serialize());
  assert.equal(restored.redo(), true);
  assert.equal(restored.lastHistoryStep.skipped, 0);
  assert.equal(restored.detachPC("party", pc.id), true);
  assert.equal(restored.marker(pc.id).description, "Elf Fighter");
});


test("all classes start with maximum first-level Hit Dice, with a Constitution adjustment and multiclass averaging", () => {
  for (const [name, die] of [["Fighter", 10], ["Paladin", 10], ["Ranger", 10], ["Cleric", 8],
    ["Druid", 8], ["Bard", 6], ["Thief", 6], ["Mage", 4], ["Illusionist", 4]]) {
    assert.equal(startingHitPoints(name, 12).total, die);
  }
  assert.equal(startingHitPoints("Mage", 3).total, 2);
  assert.equal(startingHitPoints("Fighter", 19).total, 15);
  assert.equal(startingHitPoints("Cleric", 19).total, 10);
  const multiclass = startingHitPoints("Fighter/Mage/Thief", 17);
  assert.equal(multiclass.total, 9);
  assert.match(multiclass.result, /Level 1 maximum.*d10 = 10, d4 = 4, d6 = 6.*rounded average 6.*CON \+3/);
});

test("daily spells separate wizard and priest slots and respect first-level limits", () => {
  assert.deepEqual(startingSpellcasting("Cleric", 12).daily, ["1 first-level priest spell"]);
  assert.deepEqual(startingSpellcasting("Cleric", 13).daily, ["2 first-level priest spells"]);
  assert.deepEqual(startingSpellcasting("Druid", 18).daily, ["3 first-level priest spells"]);
  assert.deepEqual(startingSpellcasting("Cleric/Mage", 14), {
    wizard: "Mage", daily: ["1 first-level wizard spell", "3 first-level priest spells"]
  });
  assert.deepEqual(startingSpellcasting("Fighter/Illusionist", 14).daily, ["2 first-level wizard spells (1 specialty)"]);
  assert.deepEqual(startingSpellcasting("Bard", 17).daily, ["None at character level 1"]);
  assert.deepEqual(startingSpellcasting("Cleric/Ranger", 14).daily, ["3 first-level priest spells"]);
  assert.deepEqual(startingSpellcasting("Fighter", 18).daily, []);
});

test("random wizard spellbooks always include the basics and respect the Intelligence cap", () => {
  const low = rollStartingSpellbook("Mage", 9, () => 0.99);
  assert.equal(low.spells.length, 6);
  assert.equal(new Set(low.spells).size, 6);
  assert.deepEqual(low.spells.slice(0, 2), ["Read Magic", "Detect Magic"]);
  assert.match(low.result, /3d4 \[4, 4, 4\] = 12 · target 6/);
  const high = rollStartingSpellbook("Mage", 18, () => 0.99);
  assert.equal(high.spells.length, 12);
  assert.equal(new Set(high.spells).size, 12);
});

test("specialists get a specialty spell, can fail learning checks, and avoid opposition schools", () => {
  const illusion = rollStartingSpellbook("Illusionist", 9, () => 0.99);
  assert.deepEqual(illusion.spells, ["Read Magic", "Detect Magic", "Ventriloquism"]);
  assert.match(illusion.result, /d100 = 100 vs 20% · failed/);
  const trained = rollStartingSpellbook("Illusionist", 18, () => 0.55);
  assert.equal(trained.spells.length, 9);
  assert.equal(trained.spells.some(spell => ["Alarm", "Chill Touch", "Magic Missile", "Protection from Evil"].includes(spell)), false);
  assert.match(trained.result, /d100 = 56.*learned/);
  assert.deepEqual(rollStartingSpellbook("Diviner", 9, () => 0).spells,
    ["Read Magic", "Detect Magic", "Identify"]);
});

test("starter gear uses eligible weapons and armor, including for multiclass priests and wizards", () => {
  const scores = { str: 12, dex: 16 };
  for (let index = 0; index < 100; index += 1) {
    const random = () => index / 100;
    const cleric = rollStartingGear("Fighter/Cleric", "Dwarf", scores, null, undefined, random);
    assert.match(cleric.weapon, /^(Club|Mace|Sling with 10 sling bullets|Staff|War hammer)$/);
    const druid = rollStartingGear("Fighter/Druid", "Half-elf", scores, null, undefined, random);
    assert.match(druid.armor, /^(Padded|Leather|Hide) armor(?: and wooden shield)?$/);
    const wizard = rollStartingGear("Cleric/Illusionist", "Gnome", scores, null, "Illusionist", random);
    assert.equal(wizard.armor, "No armor");
    assert.match(wizard.weapon, /^(Club|Mace|Sling with 10 sling bullets|War hammer)$/);
    const halfling = rollStartingGear("Fighter", "Halfling", scores, null, undefined, random);
    assert.doesNotMatch(halfling.weapon, /Long bow|Staff/);
    if (/Long sword|Hand axe/.test(halfling.weapon)) assert.equal(halfling.shield, false);
  }
});

test("equipped AC and THAC0 include shield, race and ability bonuses for each attack mode", () => {
  const elf = rollStartingGear("Fighter", "Elf", { str: 18, dex: 19 }, 100, undefined, () => 0.999);
  assert.equal(elf.weapon, "Short sword");
  assert.equal(elf.armor, "Splint mail and shield");
  assert.equal(elf.shield, true);
  assert.equal(elf.ac, -1);
  assert.equal(elf.thac0, 20);
  assert.equal(elf.melee, 16);
  assert.equal(elf.ranged, null);
  assert.match(elf.result, /Weapon d19 = 19/);

  const halfling = rollStartingGear("Thief", "Halfling", { str: 17, dex: 19 }, null, undefined, () => 0.999);
  assert.equal(halfling.weapon, "Sling with 10 sling bullets");
  assert.equal(halfling.ranged, 16);

  const thrown = rollStartingGear("Mage", "Human", { str: 18, dex: 17 }, null, "Mage", () => 0);
  assert.equal(thrown.weapon, "Dagger");
  assert.equal(thrown.melee, 19);
  assert.equal(thrown.ranged, 17);
  assert.equal(thrown.ac, 7);

  const weak = rollStartingGear("Mage", "Human", { str: 3, dex: 3 }, null, "Mage", () => 0);
  assert.equal(weak.melee, 23);
  assert.equal(weak.ranged, 26);
  assert.equal(weak.ac, 14);
});

test("starter consumables roll one item from a d10 wizard table or d6 cleric and bard tables", () => {
  for (const [chosenClass, wizard, sides] of [["Mage", "Mage", 10], ["Cleric", undefined, 6], ["Bard", undefined, 6]]) {
    const items = Array.from({ length: sides }, (_, index) => {
      const item = rollStartingSecondary(chosenClass, "Human", "Club", wizard, () => (index + 0.5) / sides);
      assert.equal(item.result, `d${sides} = ${index + 1} → ${item.name} ×1`);
      return item.name;
    });
    assert.equal(new Set(items).size, sides);
    if (chosenClass === "Mage") {
      for (const spell of ["Magic Missile", "Burning Hands", "Sleep"]) {
        assert.ok(items.includes(`Wizard scroll of ${spell} (deciphered)`));
      }
    }
  }
  assert.equal(rollStartingSecondary("Druid", "Human", "Club", undefined), undefined);
});

test("all specialties receive usable combat scrolls and illusionists cannot roll opposition schools", () => {
  for (const wizard of ["Abjurer", "Conjurer", "Diviner", "Enchanter", "Illusionist", "Invoker", "Necromancer", "Transmuter"]) {
    assert.match(rollStartingSecondary(wizard, "Human", "Dagger", wizard, () => 0.99).name, /Wizard scroll of /);
  }
  const illusionist = Array.from({ length: 100 }, (_, index) =>
    rollStartingSecondary("Illusionist", "Gnome", "Dagger", "Illusionist", () => index / 100).name);
  assert.ok(illusionist.some(item => item.includes("Phantasmal Force")));
  assert.ok(illusionist.every(item => !/Magic Missile|Shield|Wall of Fog|Protection from Evil/.test(item)));
});

test("fighters roll a distinct backup weapon and ranged-only primaries get melee backups", () => {
  const scores = { str: 14, dex: 16 };
  for (const [chosenClass, race, wizard] of [
    ["Fighter", "Halfling", undefined], ["Fighter/Mage", "Elf", "Mage"],
    ["Fighter/Cleric", "Dwarf", undefined], ["Thief", "Halfling", undefined]
  ]) {
    const backups = new Set();
    for (let index = 0; index < 100; index += 1) {
      const random = () => index / 100;
      const gear = rollStartingGear(chosenClass, race, scores, null, wizard, random);
      const choices = [chosenClass === "Thief" ? 0.99 : 0, random()];
      const item = rollStartingSecondary(chosenClass, race, gear.weaponName, wizard, () => choices.shift());
      assert.equal(item.label, "Secondary weapon");
      assert.notEqual(item.name, gear.weapon);
      if (race === "Halfling") assert.doesNotMatch(item.name, /Long bow|Staff/);
      if (chosenClass === "Fighter/Cleric") assert.match(item.name, /^(Club|Mace|War hammer|Sling with 10 sling bullets)$/);
      if (gear.melee === null) {
        backups.add(item.name);
        assert.doesNotMatch(item.name, /bow|sling|dart/i);
      }
    }
    assert.ok(backups.size > 0);
  }
});

test("a thief table can produce either a thief expendable or a backup weapon", () => {
  for (const chosenClass of ["Thief", "Fighter/Thief"]) {
    const outcomes = chosenClass === "Thief" ? [0, 0] : [0.99, 0, 0];
    const item = rollStartingSecondary(chosenClass, "Dwarf", "Club", undefined, () => outcomes.shift());
    assert.equal(item.name, "Vial of aniseed");
    assert.equal(item.quantity, 1);
    assert.match(item.result, /Thief secondary d2 = 1 → expendable.*Thief expendable d6 = 1/);
    const armed = rollStartingSecondary(chosenClass, "Dwarf", "Staff", undefined, () => 0.99);
    assert.equal(armed.label, "Secondary weapon");
    assert.match(armed.result, /Thief secondary d2 = 2 → weapon.*Secondary weapon/);
  }
});

test("mixed classes roll exactly once for the eligible class table and then only for its item", () => {
  for (const [className, tables] of [
    ["Fighter/Mage", ["Fighter", "Mage"]], ["Cleric/Mage", ["Cleric", "Mage"]],
    ["Fighter/Mage/Cleric", ["Fighter", "Mage", "Cleric"]]
  ]) {
    const { wizard } = startingSpellcasting(className, 14);
    tables.forEach((table, index) => {
      const rolls = [(index + 0.5) / tables.length, 0];
      const item = rollStartingSecondary(className, "Half-elf", "Sling", wizard, () => rolls.shift());
      assert.equal(rolls.length, 0);
      assert.ok(item.result.startsWith(`Class table d${tables.length} = ${index + 1} → ${table} · `));
      if (table === "Fighter") assert.equal(item.label, "Secondary weapon");
      if (table === "Mage") assert.match(item.name, /Wizard scroll of Magic Missile/);
      if (table === "Cleric") assert.equal(item.name, "Vial of holy water");
    });
  }
  const item = rollStartingSecondary("Cleric/Ranger", "Half-elf", "Sling", undefined, () => 0);
  assert.equal(item.result, "d6 = 1 → Vial of holy water ×1");
});

test("weapon damage codes add flat bonuses and account for target size and Strength", () => {
  assert.equal(weaponDamageCode("Mace", 16, null), "1d6+2 S/M, 1d6+1 L");
  assert.equal(weaponDamageCode("Sickle", 5, null), "1d4 S/M, 1d4-1 L; min 1");
  assert.equal(weaponDamageCode("Staff", 18, null), "1d6+2");
  assert.equal(weaponDamageCode("Dart", 3, null), "1d3-1 S/M, 1d2-1 L; min 1");
  assert.equal(weaponDamageCode("Long bow", 18, 100), "1d6");
  assert.equal(weaponDamageCode("Short bow", 5, null), "1d6");
  assert.equal(weaponDamageCode("Sling", 18, 100), "1d4+1 S/M, 1d6+1 L");
  const exceptional = [[1, 3], [50, 3], [51, 3], [75, 3], [76, 4], [90, 4], [91, 5], [99, 5], [100, 6]];
  for (const [percentile, bonus] of exceptional) {
    assert.equal(weaponDamageCode("Dagger", 18, percentile), `1d4+${bonus} S/M, 1d3+${bonus} L`);
  }
});

test("primary and backup ranged weapons include starter ammunition quantities", () => {
  const scores = { str: 13, dex: 12 };
  assert.equal(rollStartingGear("Fighter", "Human", scores, null, undefined, () => 0.3).weapon, "Long bow with 12 flight arrows");
  assert.equal(rollStartingGear("Thief", "Human", scores, null, undefined, () => 0.55).weapon, "Short bow with 12 flight arrows");
  assert.equal(rollStartingGear("Mage", "Human", scores, null, "Mage", () => 0.5).weapon, "Sling with 10 sling bullets");
  assert.equal(rollStartingSecondary("Fighter", "Human", "Long sword", undefined, () => 0.4).name, "Long bow with 12 flight arrows");
  assert.equal(rollStartingSecondary("Fighter", "Human", "Long sword", undefined, () => 0.77).name, "Sling with 10 sling bullets");
  assert.equal(rollStartingGear("Mage", "Human", scores, null, "Mage", () => 0.25).weapon, "Dart");
});
