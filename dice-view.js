import { alternativeRuling } from "./dice-checks.js?v=dice-checks";

function summarize(roll) {
  const details = [roll.description, roll.target && `Target: ${roll.target}`];
  if (roll.outcome) {
    const margin = roll.margin === 0 ? "met exactly" :
      `${roll.margin > 0 ? "succeeded" : "fell short"} by ${Math.abs(roll.margin)}`;
    const outcome = roll.ruling ? `${roll.ruling}*` : roll.outcome;
    details.push(`${outcome} · Difficulty ${roll.difficulty}, ${margin}`);
    if (roll.ruling) details.push(`Rolled outcome: ${roll.outcome}`, "* modified by GM");
  }
  return [`${roll.label}: ${roll.result}`, ...details].filter(Boolean).join(" · ");
}

export function bindDiceAwards(ui, { record, editNote, toggleRuling, save, formatAward }) {
  const form = ui["roll-form"];
  const controls = Object.fromEntries(["code", "roller", "description", "target", "difficulty", "hidden"]
    .map(key => [key, ui[`dice-${key}`]]));
  const dialog = ui["dice-note-dialog"];
  const latestNote = ui["dice-latest-note"];
  let editing;
  let tab;
  let currentMode;
  let error = "";

  function openNote(roll) {
    editing = roll.index;
    ui["dice-note"].value = roll.note ?? "";
    dialog.showModal();
  }

  function update(next) {
    const { choices, rollUnder, playerView, rolls, awards } = next.data;
    const modeChanged = currentMode !== playerView;
    if (modeChanged) {
      if (currentMode !== undefined) {
        tab.state.drafts.set(currentMode, Object.fromEntries(Object.entries(controls)
          .map(([key, field]) => [key, key === "hidden" ? field.checked : field.value])));
      }
      currentMode = playerView;
      error = "";
      if (dialog.open) dialog.close();
      const draft = tab.state.drafts.get(playerView) ?? {};
      for (const [key, field] of Object.entries(controls)) {
        if (key === "hidden") field.checked = draft.hidden ?? false;
        else if (key !== "roller") field.value = draft[key] ?? "";
      }
    }

    const selected = modeChanged ? tab.state.drafts.get(playerView)?.roller : controls.roller.value;
    const rosterKey = JSON.stringify(choices);
    if (controls.roller.dataset.choices !== rosterKey) {
      controls.roller.dataset.choices = rosterKey;
      controls.roller.replaceChildren(...choices.map(({ name, id }) => new Option(name, id)));
      ui["dice-targets"].replaceChildren(...choices.map(({ name }) => new Option(name)));
    }
    controls.roller.value = choices.some(choice => choice.id === selected) ? selected : playerView ? "player" : "gm";
    ui["dice-rule"].textContent = rollUnder ? "Checks succeed at or below the difficulty." :
      "Checks succeed at or above the difficulty.";

    const latest = rolls.find(roll => roll.index === tab.state.latest.get(playerView));
    ui["dice-result"].textContent = error || (latest ? summarize(latest) : "");
    latestNote.hidden = !latest || Boolean(error);
    latestNote.onclick = latest ? () => openNote(latest) : null;
    const focused = document.activeElement?.dataset.rollAction;
    ui["dice-log"].replaceChildren(...rolls.reverse().map(roll => {
      const item = document.createElement("li");
      const result = document.createElement("div");
      result.textContent = (roll.hidden === false ? "" : "Hidden · ") + summarize(roll);
      item.append(result);
      if (roll.note) {
        const note = document.createElement("p");
        note.textContent = roll.note;
        item.append(note);
      }
      const actions = document.createElement("div");
      actions.className = "tools";
      function button(key, text, action) {
        const control = document.createElement("button");
        control.type = "button";
        control.dataset.rollAction = `${roll.index}-${key}`;
        control.textContent = text;
        control.addEventListener("click", action);
        actions.append(control);
        return control;
      }
      const note = button("note", roll.note ? "Edit note" : "Add note", () => openNote(roll));
      note.setAttribute("aria-label", `${note.textContent} for ${roll.label}’s roll`);
      const alternative = alternativeRuling(roll);
      if (!playerView && alternative) {
        const ruling = button("ruling", `⚖ ${roll.ruling ?? roll.outcome}`, () => {
          if (toggleRuling(roll.index)) save("Roll ruling updated");
        });
        ruling.setAttribute("aria-label", roll.ruling ? `Restore ${roll.outcome}` : `Rule ${alternative}`);
        ruling.title = ruling.getAttribute("aria-label");
      }
      item.append(actions);
      return item;
    }));
    if (focused) ui["dice-log"].querySelector(`[data-roll-action="${focused}"]`)?.focus({ preventScroll: true });
    ui["award-log"].replaceChildren(...awards.reverse().map(award => {
      const item = document.createElement("li");
      item.textContent = `${award.name}: ${formatAward(award)}`;
      return item;
    }));
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    const { code, roller, hidden, description, target, difficulty } = controls;
    const recorded = record({
      code: code.value, roller: roller.value, hidden: hidden.checked,
      description: description.value, target: target.value,
      difficulty: difficulty.value === "" ? undefined : difficulty.valueAsNumber
    });
    error = recorded ? "" : "Enter dice notation such as 2d6+3 and a whole number for difficulty.";
    if (recorded) {
      tab.state.latest.set(currentMode, tab.data.rolls.at(-1).index);
      save("Dice roll recorded");
    } else update(tab);
  });

  ui["dice-note-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (!editNote(editing, ui["dice-note"].value)) return;
    dialog.close();
    save("Roll note saved");
  });
  ui["dice-note-cancel"].addEventListener("click", () => dialog.close());

  return {
    connect(next) {
      tab = next;
      currentMode = undefined;
      error = "";
      if (dialog.open) dialog.close();
    },
    update
  };
}
