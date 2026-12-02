import { webURL } from "./adventure.js";
import { rollDice } from "./event-data.js";
import { rollStartingGear, rollStartingSecondary, rollStartingSpellbook, weaponDamageCode } from "./character-buildout.js";
import {
  abilities, adjustedScores, classOptions, qualifiesForExceptionalStrength, raceOptions, rollAbilitySet,
  startingHitPoints, startingSpellcasting
} from "./character-rules.js";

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
  #onRolls;
  #onJoin;
  #partyId;
  #drafts = new Map();
  #rollMethod;
  #abilityRolls = [];
  #rollIndexByAbility = [];
  #characterSheet;

  constructor(dialog, { onRolls, onJoin }) {
    this.#dialog = dialog;
    this.#ui = Object.fromEntries([...dialog.querySelectorAll("[id]")].map(element => [element.id, element]));
    this.#onRolls = onRolls;
    this.#onJoin = onJoin;
    const ui = this.#ui;
    ui["character-cancel"].addEventListener("click", () => dialog.close());
    ui["character-start-over"].addEventListener("click", () => this.#resetDraft());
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
      this.#prepareReview();
    });
    ui["character-back"].addEventListener("click", () => {
      this.#showReview(false);
      ui["character-next"].focus();
    });
    ui["character-reroll-gear"].addEventListener("click", () => {
      this.#rollGear(true);
      this.#renderReview();
    });
    ui["character-join"].addEventListener("click", () => this.#join());
  }

  hasDraft(partyId) {
    return this.#partyId === partyId || this.#drafts.has(partyId);
  }

  clearDrafts() {
    this.#partyId = undefined;
    this.#drafts.clear();
  }

  open(party) {
    // Reopening the same party keeps its current form. Switching parties preserves each draft.
    if (this.#partyId !== party.id) {
      const ui = this.#ui;
      if (this.#partyId !== undefined) {
        this.#drafts.set(this.#partyId, {
          abilityRolls: this.#abilityRolls,
          rollIndexByAbility: this.#rollIndexByAbility,
          rollMethod: this.#rollMethod,
          method: ui["character-method"].value,
          name: ui["character-name"].value,
          image: ui["character-image"].value,
          race: ui["character-race"].value,
          chosenClass: ui["character-class"].value,
          characterSheet: this.#characterSheet,
          reviewing: !ui["character-review"].hidden
        });
      }

      this.#partyId = party.id;
      const draft = this.#drafts.get(party.id);
      this.#drafts.delete(party.id);
      this.#resetDraft();
      if (draft) {
        this.#abilityRolls = draft.abilityRolls;
        this.#rollIndexByAbility = draft.rollIndexByAbility;
        this.#rollMethod = draft.rollMethod;
        ui["character-method"].value = draft.method;
        ui["character-name"].value = draft.name;
        ui["character-image"].value = draft.image;
        this.#updatePortrait();
        this.#updateRollControls();
        if (this.#abilityRolls.length) this.#showRolledScores(draft.race, draft.chosenClass);
        this.#characterSheet = draft.characterSheet;
        if (draft.reviewing) {
          this.#renderReview();
          this.#showReview(true);
        }
      }
    }

    this.#ui["character-party"].textContent = party.name;
    this.#dialog.showModal();
  }

  #resetDraft() {
    const ui = this.#ui;
    this.#abilityRolls = [];
    this.#rollIndexByAbility = [];
    this.#rollMethod = undefined;
    this.#characterSheet = undefined;
    this.#showReview(false);
    ui["character-form"].reset();
    ui["character-race"].value = "";
    ui["character-class"].value = "";
    ui["character-name"].setCustomValidity("");
    ui["character-image"].setCustomValidity("");
    this.#updatePortrait();
    ui["character-scores"].hidden = true;
    ui["character-result"].textContent = "";
    ui["character-choices"].hidden = true;
    ui["character-next"].disabled = true;
    this.#updateRollControls();
  }

  #updateRollControls() {
    const method = this.#ui["character-method"].value;
    this.#ui["character-roll"].textContent = this.#abilityRolls.length ? "Reroll scores" : "Roll scores";
    this.#ui["character-method-help"].textContent = method === "I"
      ? "Roll 3d6 for each ability, in order."
      : "Roll 4d6 six times, drop each lowest die, then swap scores to assign them.";
  }

  #roll() {
    const method = this.#ui["character-method"].value;
    this.#characterSheet = undefined;
    this.#rollMethod = method;
    this.#abilityRolls = rollAbilitySet(method);
    this.#rollIndexByAbility = this.#abilityRolls.map((_, index) => index);
    const notation = method === "I" ? "3d6 in order" : "4d6, drop lowest";
    const results = this.#abilityRolls.map(({ rolls, score }) => `[${rolls.join(", ")}] → ${score}`).join(" · ");
    this.#onRolls([{ label: "Character ability scores", result: `Method ${method} · ${notation} · ${results}` }], "Character scores rolled");
    this.#showRolledScores();
    this.#updateRollControls();
  }

  #showRolledScores(race, chosenClass) {
    const method = this.#rollMethod;
    this.#ui["character-result"].textContent = method === "I" ? "Method I · 3d6 in order" : "Method V · 4d6, drop lowest";
    this.#ui["character-choices"].hidden = false;
    this.#ui["character-scores"].hidden = false;
    this.#renderScores(method);
    this.#refreshChoices(race, chosenClass);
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
        score.textContent = this.#abilityRolls[index].score;
        row.append(name, score, adjusted);
      } else {
        const select = document.createElement("select");
        select.id = `character-score-${key}`;
        name.htmlFor = select.id;
        this.#abilityRolls.forEach(({ score }, slot) => select.add(new Option(`${score} · #${slot + 1}`, slot)));
        select.value = this.#rollIndexByAbility[index];
        select.addEventListener("change", () => {
          const selectedRollIndex = Number(select.value);
          const otherAbilityIndex = this.#rollIndexByAbility.indexOf(selectedRollIndex);
          this.#rollIndexByAbility[otherAbilityIndex] = this.#rollIndexByAbility[index];
          this.#rollIndexByAbility[index] = selectedRollIndex;
          const selects = this.#ui["character-scores"].querySelectorAll("select");
          selects[otherAbilityIndex].value = this.#rollIndexByAbility[otherAbilityIndex];
          this.#refreshChoices();
        });
        row.append(name, select, adjusted);
      }
      return row;
    });
    this.#ui["character-scores"].replaceChildren(...rows);
  }

  #baseScores() {
    return Object.fromEntries(Object.keys(abilities).map((key, index) => [key, this.#abilityRolls[this.#rollIndexByAbility[index]].score]));
  }

  #refreshChoices(preferredRace, preferredClass) {
    const ui = this.#ui;
    const base = this.#baseScores();
    const race = ui["character-race"];
    const chosenClass = ui["character-class"];
    fillChoices(race, "Choose a race", raceOptions(base), preferredRace ?? (race.value || "Human"));
    const scores = adjustedScores(base, race.value);
    const classes = classOptions(scores, race.value);
    fillChoices(chosenClass, "Choose a class", classes, preferredClass ?? chosenClass.value);
    chosenClass.disabled = !race.value;
    const hasEligibleClass = classes.some(({ missing, blockedByRace }) => !blockedByRace && !missing.length);
    for (const element of ui["character-scores"].querySelectorAll("[data-adjusted-ability]")) {
      const key = element.dataset.adjustedAbility;
      element.textContent = scores[key] === base[key] ? "" : `→ ${scores[key]}`;
    }
    ui["character-feedback"].textContent = !race.value ? "Choose a race that meets the rolled score requirements."
      : !hasEligibleClass ? "No class qualifies. Reassign or reroll the scores."
      : qualifiesForExceptionalStrength(scores, race.value, chosenClass.value) ? "Exceptional Strength will be rolled for the character sheet." : "";
    const { daily } = startingSpellcasting(chosenClass.value, scores.wis);
    ui["character-spells-per-day"].textContent = daily.length ? `Spells per day · ${daily.join(" + ")}` : "";
    ui["character-next"].disabled = !chosenClass.value;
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
      // Opening the character sheet reports invalid portrait URLs.
    }
  }

  #prepareReview() {
    const ui = this.#ui;
    if (ui["character-next"].disabled || !ui["character-review"].hidden) return;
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

    // Edits to the name or portrait reuse the build. Ability, race, or class changes need new rolls.
    const buildKey = JSON.stringify([race, chosenClass, scores]);
    if (this.#characterSheet?.buildKey !== buildKey) {
      const percentile = qualifiesForExceptionalStrength(scores, race, chosenClass) ? rollDice("d100").total : null;
      const hitPoints = startingHitPoints(chosenClass, scores.con);
      const { wizard, daily } = startingSpellcasting(chosenClass, scores.wis);
      const spellbook = wizard ? rollStartingSpellbook(wizard, scores.int) : null;
      this.#characterSheet = { buildKey, name, image, race, chosenClass, scores, percentile, hitPoints, wizard, daily, spellbook };
      const logs = [{ label: "Starting hit points", result: hitPoints.result }];
      if (percentile !== null) logs.unshift({ label: "Exceptional Strength", result: `d100 = ${percentile}` });
      if (spellbook) logs.push({ label: "Starting spellbook", result: spellbook.result });
      this.#rollGear(false, logs);
    } else {
      this.#characterSheet.name = name;
      this.#characterSheet.image = image;
    }

    this.#renderReview();
    this.#showReview(true);
    ui["character-sheet-title"].focus();
  }

  #rollGear(reroll, logs = []) {
    const review = this.#characterSheet;
    const { name, race, chosenClass, scores, percentile, wizard } = review;
    review.gear = rollStartingGear(chosenClass, race, scores, percentile, wizard);
    review.secondary = rollStartingSecondary(chosenClass, race, review.gear.weaponName, wizard);
    logs.push({ label: reroll ? "Starting gear reroll" : "Starting gear", result: review.gear.result });
    if (review.secondary) {
      logs.push({ label: reroll ? "Starting secondary item reroll" : "Starting secondary item", result: review.secondary.result });
    }
    this.#onRolls(logs.map(({ label, result }) => ({ label: `${name} · ${label}`, result })),
      reroll ? "Character gear rerolled" : "Character sheet rolled");
  }

  #showReview(reviewing) {
    const ui = this.#ui;
    ui["character-edit"].hidden = reviewing;
    ui["character-review"].hidden = !reviewing;
    ui["character-next"].hidden = reviewing;
    ui["character-back"].hidden = !reviewing;
    ui["character-reroll-gear"].hidden = !reviewing;
    ui["character-join"].hidden = !reviewing;
  }

  #renderReview() {
    const review = this.#characterSheet;
    const { name, race, chosenClass, scores, percentile, hitPoints, gear, secondary, daily, spellbook } = review;
    const strength = percentile === null ? scores.str : `18/${String(percentile % 100).padStart(2, "0")}`;
    const sheet = Object.keys(abilities).map(key => `${key.toUpperCase()} ${key === "str" ? strength : scores[key]}`).join(" · ");
    const equipment = [`${gear.weapon} (${weaponDamageCode(gear.weaponName, scores.str, percentile)}) - ${gear.armor}`];
    if (secondary) {
      const details = secondary.weaponName
        ? ` (${weaponDamageCode(secondary.weaponName, scores.str, percentile)})` : ` ×${secondary.quantity}`;
      equipment.push(`${secondary.name}${details}`);
    }
    const attacks = [];
    if (gear.melee !== null) attacks.push(`${gear.melee} melee`);
    if (gear.ranged !== null) attacks.push(`${gear.ranged} ranged`);
    const stats = [
      sheet,
      gear.shield ? `AC · ${gear.ac} with shield, ${gear.ac + 1} without` : `AC · ${gear.ac}`,
      `THAC0 · ${gear.thac0} base / ${attacks.join(" / ")} with ${gear.weaponName}`
    ];
    if (daily.length) stats.push(`Spells per day · ${daily.join(" + ")}`);
    if (spellbook) stats.push(`Starting spellbook · ${spellbook.spells.join(", ")}`);
    const description = [`${race} ${chosenClass} 1 (AD&D 2e)`, ...equipment, ...stats];
    review.description = description.join("\n");

    const ui = this.#ui;
    ui["character-sheet-title"].textContent = name;
    ui["character-sheet"].textContent = [...description, `Hit points · ${hitPoints.total}`].join("\n");
    ui["character-review-feedback"].textContent = "";
  }

  #join() {
    if (!this.#characterSheet || this.#ui["character-review"].hidden) return;
    const { name, description, image, hitPoints } = this.#characterSheet;
    if (!this.#onJoin(this.#partyId, {
      name, description, image, hitPoints: hitPoints.total, maxHitPoints: hitPoints.total, experiencePoints: 0
    })) {
      this.#ui["character-review-feedback"].textContent = "This Party token is unavailable.";
      return;
    }
    this.#partyId = undefined;
    this.#characterSheet = undefined;
    this.#dialog.close();
  }
}
