import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { adjustedScores, classOptions, qualifiesForExceptionalStrength, raceOptions, rollAbilitySet, rollStartingHitPoints, startingSpellcasting } from "../character-rules.js";
import { rollStartingGear } from "../starting-gear.js";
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


test("all classes roll first-level hit points, with a Constitution adjustment and multiclass averaging", () => {
  for (const [name, die] of [["Fighter", 10], ["Paladin", 10], ["Ranger", 10], ["Cleric", 8],
    ["Druid", 8], ["Bard", 6], ["Thief", 6], ["Mage", 4], ["Illusionist", 4]]) {
    assert.equal(rollStartingHitPoints(name, 12, () => 0.99).total, die);
  }
  assert.equal(rollStartingHitPoints("Mage", 2, () => 0).total, 1);
  assert.equal(rollStartingHitPoints("Fighter", 19, () => 0.99).total, 15);
  assert.equal(rollStartingHitPoints("Cleric", 19, () => 0.99).total, 10);
  const multiclass = rollStartingHitPoints("Fighter/Mage/Thief", 17, () => 0.55);
  assert.equal(multiclass.total, 7);
  assert.match(multiclass.result, /d10 = 6, d4 = 3, d6 = 4.*rounded average 4.*CON \+3/);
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
    assert.match(cleric.weapon, /^(Club|Mace|Sling with sling bullets|Staff|War hammer)$/);
    const druid = rollStartingGear("Fighter/Druid", "Half-elf", scores, null, undefined, random);
    assert.match(druid.armor, /^(Padded|Leather|Hide) armor(?: and wooden shield)?$/);
    const wizard = rollStartingGear("Cleric/Illusionist", "Gnome", scores, null, "Illusionist", random);
    assert.equal(wizard.armor, "No armor");
    assert.match(wizard.weapon, /^(Club|Mace|Sling with sling bullets|War hammer)$/);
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
  assert.equal(halfling.weapon, "Sling with sling bullets");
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
