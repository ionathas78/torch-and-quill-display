import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAdventure } from "../adventure.js";
import { adjustedScores, classOptions, qualifiesForExceptionalStrength, raceOptions, rollAbilitySet } from "../character-rules.js";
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
