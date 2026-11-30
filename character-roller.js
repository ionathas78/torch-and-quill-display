import { webURL } from "./adventure.js?v=exit-scenes";
import { rollDice } from "./event-data.js";
import { rollStartingGear, weaponDamageCode } from "./starting-gear.js?v=ammunition-count";
import { rollStartingSpellbook } from "./starting-spells.js?v=starting-consumables";
import { rollStartingSecondary } from "./starting-consumables.js?v=ammunition-count";
import {
  abilities, adjustedScores, classOptions, qualifiesForExceptionalStrength, raceOptions, rollAbilitySet,
  startingHitPoints, startingSpellcasting
} from "./character-rules.js?v=character-record";

function fillChoices(select, placeholder, choices, preferred) {
  select.replaceChildren(new Option(placeholder, ""));
  for (const { name, missing, blockedByRace } of choices) {
    const reason = blockedByRace ? "unavailable for this race" : missing.length ? `needs ${missing.join(", ")}` : "";
    const option = new Option(reason ? `${name} (${reason})` : name, name);
    option.disabled = Boolean(reason);
    select.add(option);
  }
  const selection = [...select.options].find(option => option.value === preferred && !option.disabled);
  select.value = selection?.value ?? "";
}

export class CharacterRoller {
  #dialog;
  #ui;
  #onRoll;
  #onJoin;
  #partyId;
  #rolled = [];
  #assignment = [];

  constructor(dialog, { onRoll, onJoin }) {
    this.#dialog = dialog;
    this.#ui = Object.fromEntries([...dialog.querySelectorAll("[id]")].map(element => [element.id, element]));
    this.#onRoll = onRoll;
    this.#onJoin = onJoin;
    const ui = this.#ui;
    ui["character-cancel"].addEventListener("click", () => dialog.close());
    ui["character-roll"].addEventListener("click", () => this.#roll());
    ui["character-method"].addEventListener("change", () => this.#updateRollControls());
    ui["character-race"].addEventListener("change", () => this.#refreshChoices());
    ui["character-class"].addEventListener("change", () => this.#refreshChoices());
    ui["character-image"].addEventListener("input", event => event.target.setCustomValidity(""));
    ui["character-image"].addEventListener("change", () => this.#updatePortrait());
    const preview = ui["character-preview"];
    preview.addEventListener("load", () => { if (preview.hasAttribute("src")) preview.hidden = false; });
    preview.addEventListener("error", () => { preview.hidden = true; });
    ui["character-name"].addEventListener("input", event => event.target.setCustomValidity(""));
    ui["character-form"].addEventListener("submit", event => {
      event.preventDefault();
      this.#join();
    });
  }

  open(party) {
    const ui = this.#ui;
    this.#partyId = party.id;
    this.#rolled = [];
    this.#assignment = [];
    ui["character-form"].reset();
    ui["character-name"].setCustomValidity("");
    ui["character-image"].setCustomValidity("");
    ui["character-party"].textContent = party.name;
    this.#updatePortrait();
    ui["character-scores"].hidden = true;
    ui["character-result"].textContent = "";
    ui["character-choices"].hidden = true;
    ui["character-join"].disabled = true;
    this.#updateRollControls();
    this.#dialog.showModal();
  }

  #updateRollControls() {
    const method = this.#ui["character-method"].value;
    this.#ui["character-roll"].textContent = this.#rolled.length ? "Reroll scores" : "Roll scores";
    this.#ui["character-method-help"].textContent = method === "I"
      ? "Roll 3d6 for each ability, in order."
      : "Roll 4d6 six times, drop each lowest die, then swap scores to assign them.";
  }

  #roll() {
    const method = this.#ui["character-method"].value;
    this.#rolled = rollAbilitySet(method);
    this.#assignment = this.#rolled.map((_, index) => index);
    const notation = method === "I" ? "3d6 in order" : "4d6, drop lowest";
    const results = this.#rolled.map(({ rolls, score }) => `[${rolls.join(", ")}] → ${score}`).join(" · ");
    this.#onRoll("Character ability scores", `Method ${method} · ${notation} · ${results}`);
    this.#ui["character-result"].textContent = `Method ${method} · ${notation}`;
    this.#ui["character-choices"].hidden = false;
    this.#ui["character-scores"].hidden = false;
    this.#renderScores(method);
    this.#updateRollControls();
    this.#refreshChoices();
  }

  #renderScores(method) {
    const rows = Object.entries(abilities).map(([key, label], index) => {
      const row = document.createElement("div");
      const name = document.createElement(method === "V" ? "label" : "span");
      const fullName = document.createElement("span");
      fullName.className = "character-ability-name";
      fullName.textContent = label;
      const abbreviation = document.createElement("abbr");
      abbreviation.className = "character-ability-short";
      abbreviation.title = label;
      abbreviation.setAttribute("aria-hidden", "true");
      abbreviation.textContent = key.toUpperCase();
      name.append(fullName, abbreviation);
      const adjusted = document.createElement("span");
      adjusted.dataset.adjustedAbility = key;
      if (method === "I") {
        const score = document.createElement("span");
        score.textContent = this.#rolled[index].score;
        row.append(name, score, adjusted);
      } else {
        const select = document.createElement("select");
        select.id = `character-score-${key}`;
        name.htmlFor = select.id;
        this.#rolled.forEach(({ score }, slot) => select.add(new Option(`${score} · #${slot + 1}`, slot)));
        select.value = index;
        select.addEventListener("change", () => {
          const slot = Number(select.value);
          const other = this.#assignment.indexOf(slot);
          this.#assignment[other] = this.#assignment[index];
          this.#assignment[index] = slot;
          const selects = this.#ui["character-scores"].querySelectorAll("select");
          selects[other].value = this.#assignment[other];
          this.#refreshChoices();
        });
        row.append(name, select, adjusted);
      }
      return row;
    });
    this.#ui["character-scores"].replaceChildren(...rows);
  }

  #baseScores() {
    return Object.fromEntries(Object.keys(abilities).map((key, index) => [key, this.#rolled[this.#assignment[index]].score]));
  }

  #refreshChoices() {
    const ui = this.#ui;
    const base = this.#baseScores();
    const race = ui["character-race"];
    const chosenClass = ui["character-class"];
    fillChoices(race, "Choose a race", raceOptions(base), race.value || "Human");
    const scores = adjustedScores(base, race.value);
    const classes = classOptions(scores, race.value);
    fillChoices(chosenClass, "Choose a class", classes, chosenClass.value);
    chosenClass.disabled = !race.value;
    const hasEligibleClass = classes.some(({ missing, blockedByRace }) => !blockedByRace && !missing.length);
    for (const element of ui["character-scores"].querySelectorAll("[data-adjusted-ability]")) {
      const key = element.dataset.adjustedAbility;
      element.textContent = scores[key] === base[key] ? "" : `→ ${scores[key]}`;
    }
    ui["character-feedback"].textContent = !race.value ? "Choose a race that meets the rolled score requirements."
      : !hasEligibleClass ? "No class qualifies. Reassign or reroll the scores."
      : qualifiesForExceptionalStrength(scores, race.value, chosenClass.value) ? "Exceptional Strength will be rolled when this PC joins." : "";
    const { daily } = startingSpellcasting(chosenClass.value, scores.wis);
    ui["character-spells-per-day"].textContent = daily.length ? `Spells per day · ${daily.join(" + ")}` : "";
    ui["character-join"].disabled = !chosenClass.value;
  }

  #updatePortrait() {
    const preview = this.#ui["character-preview"];
    preview.hidden = true;
    preview.removeAttribute("src");
    const value = this.#ui["character-image"].value;
    if (!value) return;
    try {
      preview.src = webURL(value).href;
    } catch {
      // Joining the party reports invalid portrait URLs.
    }
  }

  #join() {
    const ui = this.#ui;
    if (ui["character-join"].disabled) return;
    const nameField = ui["character-name"];
    const name = nameField.value.trim();
    if (!name) {
      nameField.setCustomValidity("Enter a character name.");
      nameField.reportValidity();
      return;
    }
    const imageField = ui["character-image"];
    let image = null;
    if (imageField.value) {
      try {
        image = webURL(imageField.value).href;
      } catch {
        imageField.setCustomValidity("Enter an HTTP or HTTPS portrait URL.");
        imageField.reportValidity();
        return;
      }
    }
    const race = ui["character-race"].value;
    const chosenClass = ui["character-class"].value;
    const scores = adjustedScores(this.#baseScores(), race);
    const percentile = qualifiesForExceptionalStrength(scores, race, chosenClass) ? rollDice("d100").total : null;
    const strength = percentile === null ? scores.str : `18/${String(percentile % 100).padStart(2, "0")}`;
    const sheet = Object.keys(abilities).map(key => `${key.toUpperCase()} ${key === "str" ? strength : scores[key]}`).join(" · ");
    const hitPoints = startingHitPoints(chosenClass, scores.con);
    const logs = [{ label: "Starting hit points", result: hitPoints.result }];
    if (percentile !== null) logs.unshift({ label: "Exceptional Strength", result: `d100 = ${percentile}` });
    const stats = [sheet, `Hit points · ${hitPoints.total}`];
    const { wizard, daily } = startingSpellcasting(chosenClass, scores.wis);
    const gear = rollStartingGear(chosenClass, race, scores, percentile, wizard);
    const equipment = [`${gear.weapon} (${weaponDamageCode(gear.weaponName, scores.str, percentile)}) - ${gear.armor}`];
    stats.push(gear.shield ? `AC · ${gear.ac} with shield, ${gear.ac + 1} without` : `AC · ${gear.ac}`);
    const attacks = [];
    if (gear.melee !== null) attacks.push(`${gear.melee} melee`);
    if (gear.ranged !== null) attacks.push(`${gear.ranged} ranged`);
    stats.push(`THAC0 · ${gear.thac0} base / ${attacks.join(" / ")} with ${gear.weaponName}`);
    logs.push({ label: "Starting gear", result: gear.result });
    if (daily.length) stats.push(`Spells per day · ${daily.join(" + ")}`);
    if (wizard) {
      const { spells, result } = rollStartingSpellbook(wizard, scores.int);
      stats.push(`Starting spellbook · ${spells.join(", ")}`);
      logs.push({ label: "Starting spellbook", result });
    }
    const secondary = rollStartingSecondary(chosenClass, race, gear.weaponName, wizard);
    if (secondary) {
      const { label, name, quantity, result, weaponName } = secondary;
      const details = weaponName ? ` (${weaponDamageCode(weaponName, scores.str, percentile)})` : ` ×${quantity}`;
      equipment.push(`${label} · ${name}${details}`);
      logs.push({ label: "Starting secondary item", result });
    }
    const description = [`${race} ${chosenClass} 1 (AD&D 2e)`, ...equipment, ...stats].join("\n");
    if (!this.#onJoin(this.#partyId, { name, description, image }, logs)) {
      ui["character-feedback"].textContent = "This Party token is unavailable.";
      return;
    }
    this.#dialog.close();
  }
}
