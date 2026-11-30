const rewardTypes = ["monster", "cutscene"];
const teleportTypes = ["trap", "teleport"];

export function eventFields(entity) {
  const fields = {};
  const { type } = entity;
  for (const key of ["loot", "xp", "next"]) {
    if (rewardTypes.includes(type) && entity[key] !== undefined) fields[key] = entity[key];
  }
  if (type === "cutscene" && entity.slides !== undefined) fields.slides = entity.slides;
  if (teleportTypes.includes(type) && entity.destination !== undefined) fields.destination = entity.destination;
  if (type === "trap") {
    for (const key of ["disarmDC", "resolutionDC", "effect"]) {
      if (entity[key] !== undefined) fields[key] = entity[key];
    }
  }
  if ([...rewardTypes, ...teleportTypes].includes(type) && entity.dice !== undefined) fields.dice = entity.dice;
  return fields;
}

export function parseDice(code) {
  const match = /^\s*(\d*)d(\d+)(?:\s*([+-])\s*(\d+))?\s*$/i.exec(code);
  if (!match) return undefined;
  const count = Number(match[1] || 1);
  const sides = Number(match[2]);
  const modifier = Number(match[4] || 0) * (match[3] === "-" ? -1 : 1);
  if (count < 1 || count > 100 || sides < 2 || sides > 10000 || Math.abs(modifier) > 100000) return undefined;
  return { count, sides, modifier };
}

export function rollDice(code, random = Math.random) {
  const dice = parseDice(code);
  if (!dice) return undefined;
  const rolls = Array.from({ length: dice.count }, () => Math.floor(random() * dice.sides) + 1);
  return { rolls, modifier: dice.modifier, total: rolls.reduce((sum, roll) => sum + roll, dice.modifier) };
}

export function validEventFields(entity) {
  const { loot, xp, next, slides, destination, disarmDC, resolutionDC, effect, dice } = eventFields(entity);
  const optionalText = value => value === undefined || typeof value === "string";
  const difficulty = value => optionalText(value) || Number.isSafeInteger(value) && value >= 0;
  return [loot, next, destination, effect].every(optionalText) &&
    (xp === undefined || Number.isSafeInteger(xp) && xp >= 0) &&
    difficulty(disarmDC) && difficulty(resolutionDC) &&
    (dice === undefined || typeof dice === "string" && Boolean(parseDice(dice))) &&
    (slides === undefined || Array.isArray(slides) && slides.every(slide =>
      slide && optionalText(slide.text) && optionalText(slide.image) && optionalText(slide.imageAlt) &&
      Boolean(slide.text?.trim() || slide.image?.trim())));
}
