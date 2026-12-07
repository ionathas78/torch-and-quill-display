import { ConditionLibrary, battlefieldPresets, conditionGlyph, conditionPresets, conditionTypes } from "./condition.js";
import { parseDice } from "./event-data.js";

export function bindInitiative(ui, getTracker, onChange, getCreationTile, createActor, getActor, { onDefeatMonster, onEndCombat }) {
  const panel = ui["initiative-panel"];
  const roster = ui["initiative-roster"];
  const actorDialog = ui["initiative-actor-dialog"];
  const pickerDialog = ui["initiative-order-picker"];
  let manuallyPickedRowIds = [];
  let pickerRows = [];
  let editedTotalsByRowId = new Map();
  const pickerButtons = new Map();

  function openPicker() {
    const view = getTracker()?.view;
    if (!view?.rows.length || pickerDialog.open) return;
    pickerRows = view.rows;
    manuallyPickedRowIds = view.pickedIds.filter(id => pickerRows.some(row => row.id === id));
    editedTotalsByRowId = new Map();
    pickerButtons.clear();

    ui["initiative-picker-available"].replaceChildren(...pickerRows.map(row => {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = row.name;
      const pickButton = document.createElement("button");
      pickButton.type = "button";
      pickButton.addEventListener("click", () => {
        manuallyPickedRowIds.push(row.id);
        renderPickerPreview();
        [...pickerButtons.values()].find(button => !button.disabled)?.focus();
        if (manuallyPickedRowIds.length === pickerRows.length) ui["initiative-picker-apply"].focus();
      });
      const totalInput = document.createElement("input");
      totalInput.type = "number";
      totalInput.step = "1";
      totalInput.min = String(Number.MIN_SAFE_INTEGER);
      totalInput.max = String(Number.MAX_SAFE_INTEGER);
      totalInput.value = row.total ?? "";
      totalInput.placeholder = "Total";
      totalInput.setAttribute("aria-label", `Initiative total for ${row.name}`);
      totalInput.addEventListener("input", () => {
        const score = totalInput.validity.valid ? (totalInput.value === "" ? null : totalInput.valueAsNumber) : NaN;
        if (score === row.total) editedTotalsByRowId.delete(row.id);
        else {
          editedTotalsByRowId.set(row.id, score);
          if (Number.isSafeInteger(score)) manuallyPickedRowIds = manuallyPickedRowIds.filter(id => id !== row.id);
        }
        renderPickerPreview();
      });
      pickerButtons.set(row.id, pickButton);
      item.append(name, pickButton, totalInput);
      return item;
    }));
    renderPickerPreview();
    pickerDialog.showModal();
  }

  function renderPickerPreview() {
    const { order, pickedIds } = getTracker().view;
    for (const row of pickerRows) {
      const button = pickerButtons.get(row.id);
      const position = manuallyPickedRowIds.indexOf(row.id);
      button.disabled = position !== -1;
      button.textContent = button.disabled ? `Picked ${position + 1}` : "Pick";
      button.setAttribute("aria-label", button.disabled ? `${row.name}, picked ${position + 1}` : `Pick ${row.name}`);
    }
    const totalFor = row => editedTotalsByRowId.has(row.id) ? editedTotalsByRowId.get(row.id) : row.total;
    const rowsWithNumericTotals = pickerRows.filter(row => !manuallyPickedRowIds.includes(row.id) && Number.isSafeInteger(totalFor(row)));
    rowsWithNumericTotals.sort((leftRow, rightRow) =>
      (order === "high" ? totalFor(rightRow) - totalFor(leftRow) : totalFor(leftRow) - totalFor(rightRow)) ||
      leftRow.tieIndex - rightRow.tieIndex);
    const rows = [...manuallyPickedRowIds.map(id => pickerRows.find(row => row.id === id)), ...rowsWithNumericTotals];
    ui["initiative-picker-empty"].hidden = rows.length > 0;
    ui["initiative-picker-chosen"].replaceChildren(...rows.map(row => {
      const item = document.createElement("li");
      const total = totalFor(row);
      item.textContent = Number.isSafeInteger(total) ? `${row.name} · ${total}` : row.name;
      if (manuallyPickedRowIds.includes(row.id)) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Unpick";
        remove.setAttribute("aria-label", `Unpick ${row.name}`);
        remove.addEventListener("click", () => {
          manuallyPickedRowIds = manuallyPickedRowIds.filter(id => id !== row.id);
          renderPickerPreview();
          pickerButtons.get(row.id)?.focus();
        });
        item.append(remove);
      }
      return item;
    }));
    const invalid = [...editedTotalsByRowId.values()].some(Number.isNaN);
    const hadPicks = pickedIds.length > 0;
    ui["initiative-picker-apply"].disabled = invalid || (!manuallyPickedRowIds.length && !editedTotalsByRowId.size && !hadPicks);
  }
  const battlefieldPreset = ui["battlefield-preset"];
  battlefieldPreset.replaceChildren(new Option("Custom battlefield condition", ""), ...battlefieldPresets.map((preset, index) =>
    new Option(preset.name, String(index))));
  const conditionLibrary = new ConditionLibrary({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value)
  });
  const presetPicker = ui["initiative-condition-preset"];
  const presets = new Map();

  function renderPresets() {
    presets.clear();
    presetPicker.replaceChildren(new Option("Custom condition", ""));
    for (const [label, entries] of [["Example conditions", conditionPresets], ["My saved conditions", conditionLibrary.templates]]) {
      if (!entries.length) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const details of entries) {
        const key = String(presets.size + 1);
        presets.set(key, details);
        group.append(new Option(details.name, key));
      }
      presetPicker.append(group);
    }
  }

  renderPresets();
  const conditionType = ui["initiative-condition-type"];
  conditionType.replaceChildren(...conditionTypes.map(type => new Option(type[0].toUpperCase() + type.slice(1), type)));
  let lastView;
  let inspectedActor;
  let showHealth;
  let warnings = [];

  function announce(message) {
    warnings.push(message);
    if (warnings.length > 5) warnings.shift();
    ui["initiative-alerts"].replaceChildren(...warnings.map(message => {
      const item = document.createElement("li");
      item.textContent = message;
      return item;
    }));
  }

  function renderConditionsNotice(id, groups = [], promptSave = false) {
    const section = ui[id];
    const list = section.querySelector("ul");
    section.hidden = groups.length === 0;
    list.replaceChildren(...groups.map(({ name, conditions }) => {
      const item = document.createElement("li");
      const actor = document.createElement("strong");
      actor.textContent = name;
      const effects = document.createElement("ul");
      for (const condition of conditions) {
        const effect = document.createElement("li");
        const status = condition.expired ? `${condition.name} · expired`
          : [condition.name, conditionDuration(condition)].filter(Boolean).join(" · ");
        effect.append(status);
        if (promptSave && condition.saveEachRound) {
          const save = document.createElement("strong");
          save.textContent = " · Saving throw due";
          effect.append(save);
        }
        if (condition.rules) {
          const rules = document.createElement("p");
          rules.textContent = condition.rules;
          effect.append(rules);
        }
        effects.append(effect);
      }
      item.append(actor, effects);
      return item;
    }));
  }

  function clearAnnouncements() {
    warnings = [];
    ui["initiative-alerts"].replaceChildren();
    renderConditionsNotice("initiative-round-reminders");
    renderConditionsNotice("initiative-turn-summary");
  }

  function openActor(id, health) {
    inspectedActor = id;
    showHealth = health;
    ui["initiative-hp-value"].value = "";
    ui["initiative-condition-form"].reset();
    renderActor();
    if (inspectedActor && !actorDialog.open) actorDialog.showModal();
  }

  function renderActor() {
    if (!inspectedActor) return;
    const character = getTracker()?.view.rows.flatMap(row => row.characters)
      .find(actor => actor.id === inspectedActor);
    if (!character) {
      inspectedActor = undefined;
      if (actorDialog.open) actorDialog.close();
      return;
    }
    ui["initiative-actor-title"].textContent = character.name;
    ui["initiative-actor-feedback"].textContent = "";
    ui["initiative-hp-form"].hidden = !showHealth;
    const hp = character.hitPoints;
    ui["initiative-actor-hp"].textContent = hp === undefined ? "HP is not tracked for this actor."
      : `HP ${hp} / ${character.maxHitPoints}${character.bloodied ? " · Bloodied" : ""}`;
    for (const control of ui["initiative-hp-form"].querySelectorAll("input, button")) control.disabled = hp === undefined;
    const list = ui["initiative-actor-conditions"];
    list.replaceChildren(...character.conditions.map(condition => {
      const item = document.createElement("li");
      item.textContent = conditionLabel(condition);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = `Remove ${condition.name}`;
      remove.addEventListener("click", () => run(tracker => tracker.removeCondition(character.id, condition.id)));
      item.append(" ", remove);
      return item;
    }));
    ui["initiative-no-conditions"].hidden = character.conditions.length > 0;
  }

  function conditionDuration(condition) {
    if (condition.remaining === null) return "";
    const unit = condition.timing === "round" ? "round" : "turn";
    return `${condition.remaining} ${unit}${condition.remaining === 1 ? "" : "s"} left`;
  }

  function conditionLabel(condition) {
    return [condition.name, condition.type, conditionDuration(condition),
      condition.saveEachRound ? "Save each round" : "", condition.note, condition.rules].filter(Boolean).join(" · ");
  }

  function conditionIcon(condition) {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "condition-icon";
    control.addEventListener("click", () => control.focus());
    const label = [condition.name, conditionDuration(condition)].filter(Boolean).join(" · ");
    control.setAttribute("aria-label", label);
    const source = conditionLibrary.icon(condition.iconId);
    if (source) {
      const image = document.createElement("img");
      image.src = source;
      image.alt = "";
      image.addEventListener("error", () => image.replaceWith(conditionGlyph(condition)));
      control.append(image);
    } else {
      control.append(conditionGlyph(condition));
    }
    const tooltip = document.createElement("span");
    tooltip.className = "condition-tooltip";
    tooltip.setAttribute("aria-hidden", "true");
    tooltip.textContent = label;
    control.append(tooltip);
    return control;
  }

  function renderBattlefield(conditions) {
    ui["battlefield-empty"].hidden = conditions.length > 0;
    const list = ui["battlefield-list"];
    list.replaceChildren(...conditions.map(condition => {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = condition.name;
      const effect = document.createElement("p");
      effect.textContent = condition.effect;
      effect.hidden = !condition.effect;
      item.append(name, effect);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = `Remove ${condition.name}`;
      remove.addEventListener("click", () => run(tracker => tracker.removeBattlefieldCondition(condition.id)));
      if (condition.remaining !== null) {
        const countdown = document.createElement("p");
        const unit = condition.remaining === 1 ? "round" : "rounds";
        const intervalUnit = condition.rounds === 1 ? "round" : "rounds";
        countdown.textContent = `${condition.remaining} ${unit} left${condition.repeat
          ? ` · repeats every ${condition.rounds} ${intervalUnit}` : ""}`;
        const form = document.createElement("form");
        form.className = "load-controls";
        const rounds = document.createElement("input");
        rounds.type = "number";
        rounds.min = "1";
        rounds.step = "1";
        rounds.required = true;
        rounds.value = condition.remaining;
        rounds.setAttribute("aria-label", `Rounds left for ${condition.name}`);
        const set = document.createElement("button");
        set.type = "submit";
        set.textContent = "Set rounds";
        set.setAttribute("aria-label", `Set rounds for ${condition.name}`);
        form.append(rounds, set);
        form.addEventListener("submit", event => {
          event.preventDefault();
          run(tracker => tracker.setBattlefieldRounds(condition.id, rounds.valueAsNumber), "No change to the countdown.");
        });
        item.append(countdown, form);
      }
      item.append(remove);
      return item;
    }));
  }

  const bloodiedIcon = () => conditionIcon({ name: "Bloodied", remaining: null, icon: "▼" });

  let renderedRules;

  function update() {
    const tracker = getTracker();
    if (panel.hidden || !tracker) return;
    const view = tracker.view;
    const tile = getCreationTile(view.tile);
    const snapshot = JSON.stringify([view, tile]);
    if (snapshot === lastView) return;
    lastView = snapshot;

    const picker = ui["initiative-combatant"];
    const selected = picker.value;
    picker.replaceChildren(new Option("Choose a character", ""), ...view.choices.map(actor =>
      new Option(`${actor.name} (${["monster", "party"].includes(actor.type) ? actor.type : actor.type.toUpperCase()})`, actor.id)));
    picker.value = view.choices.some(actor => actor.id === selected) ? selected : "";
    ui["initiative-add"].disabled = view.choices.length === 0;
    const rules = { dice: view.dice, order: view.order, cadence: view.cadence, method: view.method };
    for (const [key, value] of Object.entries(rules)) {
      if (renderedRules?.[key] !== value) ui[`initiative-${key}`].value = value;
    }
    renderedRules = rules;
    ui["initiative-party-mode"].checked = view.mode === "party";
    ui["initiative-create-location"].textContent = tile ? `Add to ${tile.name}` : "Select an explored location.";
    ui["initiative-create-submit"].disabled = !tile;
    const active = view.rows.find(row => row.id === view.activeId);
    const needsOrder = view.rows.length > 0 && view.rows.every(row => !row.ready);
    const turn = active ? `${active.name}’s turn` : needsOrder
      ? view.method === "manual" ? "Pick turn order" : "Roll or set initiative" : "No active turn";
    ui["initiative-turn"].textContent = `Round ${view.round} · ${turn}`;
    ui["initiative-roll-all"].hidden = view.method !== "dice";
    ui["initiative-roll-all"].disabled = !view.rows.length;
    ui["initiative-clear"].disabled = !view.hasEntries;
    ui["initiative-sort"].disabled = !view.manuallyOrdered;
    ui["initiative-open-picker"].disabled = view.rows.length === 0;
    ui["initiative-next"].textContent = active ? "End Turn" : "Begin Turn";
    ui["initiative-next"].disabled = !view.rows.some(row => row.ready);
    ui["initiative-previous"].disabled = !view.activeId ||
      ((view.round === 1 || view.cadence === "round") && view.rows.find(row => row.ready)?.id === view.activeId);
    ui["initiative-empty"].hidden = view.rows.length > 0;
    renderBattlefield(view.battlefield);
    const { combatant, control } = document.activeElement?.dataset ?? {};
    roster.replaceChildren(...view.rows.map((row, index) =>
      makeRow(row, row.id === view.activeId, index > 0, index + 1 < view.rows.length, view.method === "dice")));
    if (combatant && control) {
      const rowControls = [...roster.querySelectorAll("[data-control]")].filter(button =>
        button.dataset.combatant === combatant && !button.disabled);
      const focus = rowControls.find(button => button.dataset.control === control) ??
        rowControls.find(button => button.dataset.control.startsWith("Move "));
      focus?.focus();
    }
    renderActor();
  }

  function run(command, message = "") {
    const tracker = getTracker();
    if (!tracker) return;
    const changed = command(tracker);
    if (changed) onChange();
    ui["initiative-feedback"].textContent = changed ? "" : message;
  }

  function makeRow(row, active, canMoveUp, canMoveDown, allowRoll) {
    const item = document.createElement("li");
    if (active) item.setAttribute("aria-current", "step");
    const heading = document.createElement("strong");
    const bonus = row.bonus >= 0 ? `+${row.bonus}` : String(row.bonus);
    heading.textContent = row.name;
    const form = document.createElement("form");
    form.className = "load-controls initiative-total";
    const total = document.createElement("input");
    total.type = "number";
    total.step = "1";
    total.required = true;
    total.value = row.total ?? "";
    total.setAttribute("aria-label", `Initiative total for ${row.name}`);
    const set = button("Set Initiative", row);
    total.hidden = row.total == null;
    if (total.hidden) {
      set.addEventListener("click", event => {
        event.preventDefault();
        total.hidden = false;
        set.type = "submit";
        total.focus();
      }, { once: true });
    } else {
      set.type = "submit";
    }
    form.append(total, set);
    form.addEventListener("submit", event => {
      event.preventDefault();
      run(tracker => tracker.setTotal(row.id, total.valueAsNumber), "No change to the initiative total.");
    });
    const tools = document.createElement("div");
    tools.className = "tools";
    const turn = button("Take turn", row, () => run(tracker => tracker.takeTurn(row.id)));
    turn.disabled = active || !row.ready;
    if (allowRoll) tools.append(button("Roll", row, () => run(tracker => tracker.roll(row.id), "The total is out of range.")));
    tools.append(turn, button("Remove", row, () => run(tracker => tracker.remove(row.id))));
    item.append(heading);
    const individual = row.type !== "party" && row.characters[0];
    if (individual) {
      if (individual.bloodied) {
        heading.classList.add("initiative-bloodied");
        item.append(bloodiedIcon());
      }
      item.append(...individual.conditions.map(conditionIcon));
    }
    item.append(` · ${row.total ?? (row.ready ? "Picked" : "Pending")} (${bonus} bonus)`);
    if (individual) {
      if (individual.hitPoints !== undefined) {
        const hp = document.createElement("p");
        hp.className = "initiative-actor-summary";
        hp.textContent = `HP ${individual.hitPoints} / ${individual.maxHitPoints}`;
        item.append(hp);
      }
      item.addEventListener("contextmenu", event => {
        if (event.target.closest("input")) return;
        event.preventDefault();
        openActor(individual.id, true);
      });
      tools.append(button("Actor actions", row, () => openActor(individual.id, true)));
      if (row.type === "monster" && !getActor(individual.id)?.record?.fixed) {
        tools.append(button("Defeat Monster", row, () => onDefeatMonster(individual.id)));
      }
    } else if (row.characters.length) {
      const members = document.createElement("div");
      members.className = "tools initiative-members";
      for (const actor of row.characters) {
        const group = document.createElement("span");
        group.className = "initiative-member";
        const member = button(actor.name, actor, () => openActor(actor.id, false));
        member.setAttribute("aria-label", `Conditions for ${actor.name}`);
        group.append(member);
        if (actor.bloodied) {
          member.classList.add("initiative-bloodied");
          group.append(bloodiedIcon());
        }
        group.append(...actor.conditions.map(conditionIcon));
        members.append(group);
      }
      item.append(members);
    }
    const moveUp = button("Move up", row, () => run(tracker => tracker.moveRow(row.id, -1)));
    const moveDown = button("Move down", row, () => run(tracker => tracker.moveRow(row.id, 1)));
    moveUp.disabled = !canMoveUp;
    moveDown.disabled = !canMoveDown;
    tools.append(moveUp, moveDown);
    item.append(form, tools);
    return item;
  }

  function button(label, row, action) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.setAttribute("aria-label", `${label}: ${row.name}`);
    control.dataset.combatant = row.id;
    control.dataset.control = label;
    if (action) control.addEventListener("click", action);
    return control;
  }

  function close() {
    if (actorDialog.open) actorDialog.close();
    if (pickerDialog.open) pickerDialog.close();
    ui["initiative-feedback"].textContent = "";
    lastView = undefined;
  }

  function connect(session, signal) {
    close();
    renderedRules = undefined;
    clearAnnouncements();
    for (const form of panel.querySelectorAll("form")) form.reset();
    const on = (type, listener) => session.events.addEventListener(type, listener, { signal });
    on("combatBegin", () => clearAnnouncements());
    on("combatEnd", () => clearAnnouncements());
    on("turnBegin", () => renderConditionsNotice("initiative-round-reminders", [], true));
    for (const type of ["turnEnd", "turnSuspended"]) {
      on(type, () => renderConditionsNotice("initiative-turn-summary"));
    }
    on("conditionRoundBegin", ({ detail }) =>
      renderConditionsNotice("initiative-round-reminders", detail.groups, true));
    on("conditionTurnEnd", ({ detail }) =>
      renderConditionsNotice("initiative-turn-summary", detail.groups));
    on("battlefieldConditionDue", ({ detail: { condition } }) =>
      announce(condition.due || `${condition.name} countdown finished.`));
    for (const type of ["conditionWarning", "conditionExpired"]) {
      on(type, ({ detail: { condition } }) => {
        const actor = session.combatActor(condition.actorId);
        if (!actor) return;
        const message = type === "conditionExpired" ? "expired" : condition.timing === "round" ? "has one round left" : "has one turn left";
        announce(`${actor.record.name} · ${condition.name} ${message}.${condition.note ? ` ${condition.note}` : ""}`);
      });
    }
  }

  ui["initiative-party-mode"].addEventListener("change", event => {
    run(tracker => {
      const { dice, order } = tracker.view;
      return tracker.configure(dice, order, event.target.checked ? "party" : "individual");
    });
  });
  ui["initiative-create-form"].addEventListener("submit", event => {
    event.preventDefault();
    const name = ui["initiative-create-name"].value.trim();
    const tile = getCreationTile(getTracker()?.view.tile);
    if (!name || !tile || !createActor(name, ui["initiative-create-type"].value, tile.id)) {
      ui["initiative-feedback"].textContent = "Enter a name and choose an explored location.";
      return;
    }
    ui["initiative-create-name"].value = "";
    ui["initiative-feedback"].textContent = `${name} added to ${tile.name} and the tracker.`;
  });
  battlefieldPreset.addEventListener("change", () => {
    const preset = battlefieldPresets[battlefieldPreset.value];
    ui["battlefield-name"].value = preset?.name ?? "";
    ui["battlefield-effect"].value = preset?.effect ?? "";
    ui["battlefield-rounds"].value = preset?.rounds ?? "";
    ui["battlefield-repeat"].checked = preset?.repeat ?? false;
    ui["battlefield-due"].value = preset?.due ?? "";
  });
  ui["battlefield-form"].addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget;
    const duration = ui["battlefield-rounds"];
    const changed = getTracker()?.addBattlefieldCondition({
      id: crypto.randomUUID(), name: ui["battlefield-name"].value.trim(), effect: ui["battlefield-effect"].value.trim(),
      rounds: duration.value === "" ? null : duration.valueAsNumber,
      repeat: ui["battlefield-repeat"].checked, due: ui["battlefield-due"].value.trim()
    });
    if (changed) {
      form.reset();
      onChange();
    }
    ui["initiative-feedback"].textContent = changed ? "" : "Enter a name and a round count for any repeating effect.";
  });
  ui["initiative-add-form"].addEventListener("submit", event => {
    event.preventDefault();
    run(tracker => tracker.add(ui["initiative-combatant"].value));
  });
  ui["initiative-rules"].addEventListener("submit", event => {
    event.preventDefault();
    if (!parseDice(ui["initiative-dice"].value)) {
      ui["initiative-feedback"].textContent = "Enter a dice expression such as d20 or d10.";
      return;
    }
    run(tracker => tracker.configure(ui["initiative-dice"].value, ui["initiative-order"].value,
      undefined, ui["initiative-cadence"].value, ui["initiative-method"].value));
  });
  ui["initiative-roll-all"].addEventListener("click", () => run(tracker => tracker.roll(), "The totals are out of range."));
  ui["initiative-previous"].addEventListener("click", () => run(tracker => tracker.previous()));
  ui["initiative-next"].addEventListener("click", () => {
    const tracker = getTracker();
    if (!tracker?.next()) return;
    onChange();
    if (tracker.view.method === "manual" && !tracker.view.activeId) openPicker();
  });
  ui["initiative-open-picker"].addEventListener("click", openPicker);
  ui["initiative-picker-cancel"].addEventListener("click", () => pickerDialog.close());
  ui["initiative-picker-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (!getTracker()?.pickOrder(manuallyPickedRowIds, [...editedTotalsByRowId])) return;
    pickerDialog.close();
    onChange();
  });
  ui["initiative-sort"].addEventListener("click", () => run(tracker => tracker.sortByInitiative()));
  ui["initiative-clear"].addEventListener("click", () => {
    if (getTracker()?.clear()) onEndCombat();
  });
  ui["initiative-hp-form"].addEventListener("submit", event => {
    event.preventDefault();
    const action = event.submitter?.value;
    const actor = showHealth && getActor(inspectedActor);
    const amount = ui["initiative-hp-value"].valueAsNumber;
    const changed = action === "damage" ? actor?.damage(amount) : action === "heal" && actor?.heal(amount);
    if (changed) {
      ui["initiative-hp-value"].value = "";
      onChange(true);
    }
    ui["initiative-actor-feedback"].textContent = changed ? "HP updated." : "No change to HP.";
  });
  presetPicker.addEventListener("change", () => {
    const preset = presets.get(presetPicker.value);
    ui["initiative-condition-name"].value = preset?.name ?? "";
    conditionType.value = preset?.type ?? conditionTypes[0];
    ui["initiative-condition-duration"].value = preset?.remaining ?? "";
    ui["initiative-condition-timing"].value = preset?.timing ?? "round";
    ui["initiative-condition-note"].value = preset?.note ?? "";
    ui["initiative-condition-rules"].value = preset?.rules ?? "";
    ui["initiative-condition-save-round"].checked = preset?.saveEachRound === true;
    ui["initiative-condition-icon"].value = "";
    ui["initiative-condition-save"].checked = false;
  });

  async function readIcon(file) {
    if (file.size > 128 * 1024 || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) {
      throw new Error("Choose a PNG, JPEG, GIF, or WebP icon under 128 KB.");
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(reader.result), { once: true });
      reader.addEventListener("error", () => reject(new Error("The icon file could not be read.")), { once: true });
      reader.readAsDataURL(file);
    });
  }

  ui["initiative-condition-form"].addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const actorId = inspectedActor;
    const preset = presets.get(presetPicker.value);
    const duration = ui["initiative-condition-duration"];
    const name = ui["initiative-condition-name"].value.trim();
    const feedback = ui["initiative-actor-feedback"];
    if (!name) {
      feedback.textContent = "Enter a condition name.";
      return;
    }
    const details = {
      name, type: conditionType.value, remaining: duration.value === "" ? null : duration.valueAsNumber,
      timing: ui["initiative-condition-timing"].value,
      note: ui["initiative-condition-note"].value.trim(),
      rules: ui["initiative-condition-rules"].value.trim(),
      saveEachRound: ui["initiative-condition-save-round"].checked,
      ...(preset?.icon ? { icon: preset.icon } : {}),
      ...(preset?.iconId ? { iconId: preset.iconId } : {})
    };
    const template = ui["initiative-condition-save"].checked;
    const file = ui["initiative-condition-icon"].files[0];
    let iconUrl;
    if (file) {
      try {
        iconUrl = await readIcon(file);
      } catch (error) {
        if (inspectedActor === actorId) feedback.textContent = error.message;
        return;
      }
      if (inspectedActor !== actorId || !actorDialog.open) return;
    }
    const saved = conditionLibrary.save(details, { template, iconUrl });
    const changed = getTracker()?.addCondition(actorId, { ...(saved ?? details), id: crypto.randomUUID() });
    if (changed) {
      if (saved && template) renderPresets();
      form.reset();
      onChange();
    }
    feedback.textContent = !changed ? "Enter a valid condition and duration."
      : !saved ? `${name} applied. The icon or preset could not be saved on this browser.`
      : template ? `${name} applied and saved to My saved conditions.` : `${name} applied.`;
  });
  actorDialog.addEventListener("close", () => { inspectedActor = undefined; });
  return { connect, update, openPicker, close, clearAnnouncements };
}
