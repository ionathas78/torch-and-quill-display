import { parseDice, rollDice } from "./event-data.js";

export function diceResultText(code, { rolls, modifier, total }) {
  const adjustment = modifier ? ` ${modifier > 0 ? "+" : "−"} ${Math.abs(modifier)}` : "";
  return `${code.trim()}: [${rolls.join(", ")}]${adjustment} = ${total}`;
}

export function gradeCheck(code, total, difficulty, rollUnder) {
  const { count, sides } = parseDice(code);
  const threshold = Math.max(1, Math.round(5 * count * (sides - 1) / 19));
  const margin = rollUnder ? difficulty - total : total - difficulty;
  const outcome = margin >= threshold ? "Great success" :
    margin > 0 ? "Success" : margin === 0 ? "Partial success" :
      margin <= -threshold ? "Terrible failure" : "Failure";
  return { difficulty, rollUnder, margin, outcome };
}

export function alternativeRuling({ outcome }) {
  if (outcome === "Failure" || outcome === "Terrible failure") return "Success at a cost";
  if (outcome === "Success" || outcome === "Great success") return "Partial success";
  return undefined;
}

export function makeDiceCheck({ code, label, hidden, description, target, difficulty, rollUnder }) {
  const rolled = rollDice(code);
  if (!rolled) return undefined;
  const check = difficulty === undefined ? {} : gradeCheck(code, rolled.total, difficulty, rollUnder);
  return { label, result: diceResultText(code, rolled), hidden, description, target, ...check };
}
