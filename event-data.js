const rewardTypes = ["monster", "cutscene", "feature"];

export function allowsEventTarget(sourceType, targetType) {
  return targetType === "cutscene" ||
    (targetType === "monster" && ["monster", "cutscene"].includes(sourceType));
}
const teleportTypes = ["trap", "teleport"];

export function eventFields(entity) {
  const fields = {};
  const { type } = entity;
  for (const key of ["loot", "xp"]) {
    if (rewardTypes.includes(type) && entity[key] !== undefined) fields[key] = entity[key];
  }
  if (entity.next !== undefined) fields.next = entity.next;
  if (type === "feature") {
    for (const key of ["investigation", "discovery"]) {
      if (entity[key] !== undefined) fields[key] = entity[key];
    }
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
  const { loot, xp, next, slides, destination, disarmDC, resolutionDC, effect, dice, investigation, discovery } = eventFields(entity);
  const optionalText = value => value === undefined || typeof value === "string";
  const difficulty = value => optionalText(value) || Number.isSafeInteger(value) && value >= 0;
  return [loot, next, destination, effect, discovery].every(optionalText) &&
    (xp === undefined || Number.isSafeInteger(xp) && xp >= 0) &&
    difficulty(disarmDC) && difficulty(resolutionDC) &&
    (dice === undefined || typeof dice === "string" && Boolean(parseDice(dice))) &&
    (investigation === undefined || Array.isArray(investigation) && investigation.every(check =>
      typeof check?.skill === "string" && Boolean(check.skill.trim()) &&
      difficulty(check.difficulty) && optionalText(check.finding))) &&
    (slides === undefined || Array.isArray(slides) && slides.every(slide =>
      slide && optionalText(slide.text) && optionalText(slide.image) && optionalText(slide.imageAlt) &&
      Boolean(slide.text?.trim() || slide.image?.trim())));
}
