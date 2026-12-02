import { parseDice, rollDice } from "./event-data.js";

export function initialInitiative() {
  return { dice: "d20", order: "high", round: 1, activeId: null, entries: [] };
}

export function validInitiative(state) {
  return Boolean(state && typeof state.dice === "string" && parseDice(state.dice) &&
    ["high", "low"].includes(state.order) && Number.isSafeInteger(state.round) && state.round >= 1 &&
    Array.isArray(state.entries) && state.entries.every(entry =>
      typeof entry?.id === "string" && (entry.total === null || Number.isSafeInteger(entry.total))) &&
    new Set(state.entries.map(entry => entry.id)).size === state.entries.length &&
    (state.activeId === null || state.entries.some(entry => entry.id === state.activeId && entry.total !== null)));
}

export class InitiativeTracker {
  #read;
  #combatants;
  #commit;

  constructor(read, combatants, commit) {
    this.#read = read;
    this.#combatants = combatants;
    this.#commit = commit;
  }

  get view() {
    const { dice, order, round, activeId, entries } = this.#read();
    const combatants = this.#combatants();
    const tracked = new Set(entries.map(({ id }) => id));
    return {
      dice, order, round, activeId, hasEntries: entries.length > 0,
      choices: [...combatants.values()].filter(actor => actor.revealed && !tracked.has(actor.id)),
      rows: this.#ordered(entries, order).filter(({ id }) => combatants.has(id))
        .map(entry => ({ ...combatants.get(entry.id), ...entry }))
    };
  }

  configure(dice, order) {
    const state = this.#read();
    const next = { ...state, dice: dice.trim(), order };
    return validInitiative(next) && (next.dice !== state.dice || order !== state.order) && this.#commit(next);
  }

  add(id) {
    const state = this.#read();
    return this.#combatants().get(id)?.revealed === true && !state.entries.some(entry => entry.id === id) &&
      this.#commit({ ...state, entries: [...state.entries, { id, total: null }] });
  }

  remove(id) {
    const state = this.#read();
    if (!state.entries.some(entry => entry.id === id)) return false;
    const entries = state.entries.filter(entry => entry.id !== id);
    const activeId = id === state.activeId ? this.#neighbor(id, 1).entry?.id ?? null : state.activeId;
    return this.#commit({ ...state, entries, activeId: activeId === id ? null : activeId });
  }

  setTotal(id, total) {
    const state = this.#read();
    if (!Number.isSafeInteger(total) || !this.#combatants().has(id) ||
        !state.entries.some(entry => entry.id === id && entry.total !== total)) return false;
    return this.#commit({
      ...state, entries: state.entries.map(entry => entry.id === id ? { id, total } : entry)
    });
  }

  roll(id, random = Math.random) {
    const state = this.#read();
    const combatants = this.#combatants();
    const logs = [];
    const entries = state.entries.map(entry => {
      if (id !== undefined && entry.id !== id) return entry;
      const actor = combatants.get(entry.id);
      if (!actor) return entry;
      const { rolls, total } = rollDice(state.dice, random);
      const initiative = total + actor.bonus;
      if (!Number.isSafeInteger(initiative)) return entry;
      const sign = actor.bonus < 0 ? "−" : "+";
      logs.push({ label: `Initiative · ${actor.name}`,
        result: `${state.dice} [${rolls.join(", ")}] = ${total} ${sign} ${Math.abs(actor.bonus)} = ${initiative}` });
      return { id: entry.id, total: initiative };
    });
    return logs.length > 0 && this.#commit({ ...state, entries }, logs);
  }

  takeTurn(id) {
    const state = this.#read();
    return id !== state.activeId && this.#combatants().has(id) &&
      state.entries.some(entry => entry.id === id && entry.total !== null) &&
      this.#commit({ ...state, activeId: id });
  }

  next() {
    return this.#step(1);
  }

  previous() {
    return this.#step(-1);
  }

  #step(direction) {
    const state = this.#read();
    const { entry, wrapped } = this.#neighbor(state.activeId, direction);
    const round = state.round + (wrapped ? direction : 0);
    if (!entry || round < 1 || !Number.isSafeInteger(round) ||
        (entry.id === state.activeId && round === state.round)) return false;
    return this.#commit({ ...state, round, activeId: entry.id });
  }

  #neighbor(id, direction) {
    const { entries, order } = this.#read();
    const ordered = this.#ordered(entries, order).filter(entry => entry.total !== null);
    const combatants = this.#combatants();
    const current = ordered.findIndex(entry => entry.id === id);
    if (current === -1) {
      return { entry: direction > 0 ? ordered.find(entry => combatants.has(entry.id)) : undefined, wrapped: false };
    }
    for (let distance = 1; distance <= ordered.length; distance += 1) {
      const index = current + distance * direction;
      const entry = ordered[(index + ordered.length) % ordered.length];
      if (combatants.has(entry.id)) return { entry, wrapped: index < 0 || index >= ordered.length };
    }
    return {};
  }

  #ordered(entries, order) {
    return entries.toSorted((a, b) => {
      if (a.total === b.total) return 0;
      if (a.total === null) return 1;
      if (b.total === null) return -1;
      return order === "high" ? b.total - a.total : a.total - b.total;
    });
  }

  clear() {
    const state = this.#read();
    return state.entries.length > 0 && this.#commit({ ...state, entries: [], activeId: null, round: 1 });
  }
}

export function bindInitiative(ui, getTracker, onChange) {
  const panel = ui["initiative-panel"];
  const toggle = ui["open-initiative"];
  const roster = ui["initiative-roster"];
  let lastView;

  function update() {
    const tracker = getTracker();
    if (panel.hidden || !tracker) return;
    const view = tracker.view;
    const snapshot = JSON.stringify(view);
    if (snapshot === lastView) return;
    lastView = snapshot;

    const picker = ui["initiative-combatant"];
    const selected = picker.value;
    picker.replaceChildren(new Option("Choose a character", ""), ...view.choices.map(actor =>
      new Option(`${actor.name} (${actor.type === "monster" ? "monster" : actor.type.toUpperCase()})`, actor.id)));
    picker.value = view.choices.some(actor => actor.id === selected) ? selected : "";
    ui["initiative-add"].disabled = view.choices.length === 0;
    ui["initiative-dice"].value = view.dice;
    ui["initiative-order"].value = view.order;
    const active = view.rows.find(row => row.id === view.activeId);
    ui["initiative-turn"].textContent = `Round ${view.round} · ${active ? `${active.name}’s turn` : "No active turn"}`;
    ui["initiative-roll-all"].disabled = !view.rows.length;
    ui["initiative-clear"].disabled = !view.hasEntries;
    ui["initiative-next"].disabled = !view.rows.some(row => row.total !== null);
    ui["initiative-previous"].disabled = !view.activeId ||
      (view.round === 1 && view.rows.find(row => row.total !== null)?.id === view.activeId);
    ui["initiative-empty"].hidden = view.rows.length > 0;
    const { combatant, control } = document.activeElement?.dataset ?? {};
    roster.replaceChildren(...view.rows.map(row => makeRow(row, row.id === view.activeId)));
    if (combatant && control) {
      [...roster.querySelectorAll("[data-control]")].find(button =>
        button.dataset.combatant === combatant && button.dataset.control === control)?.focus();
    }
  }

  function run(command, message = "") {
    const tracker = getTracker();
    if (!tracker) return;
    const changed = command(tracker);
    if (changed) onChange();
    ui["initiative-feedback"].textContent = changed ? "" : message;
  }

  function makeRow(row, active) {
    const item = document.createElement("li");
    if (active) item.setAttribute("aria-current", "step");
    const heading = document.createElement("strong");
    const bonus = row.bonus >= 0 ? `+${row.bonus}` : String(row.bonus);
    heading.textContent = `${row.name} · ${row.total ?? "Pending"} (${bonus} bonus)`;
    const form = document.createElement("form");
    form.className = "load-controls initiative-total";
    const total = document.createElement("input");
    total.type = "number";
    total.step = "1";
    total.required = true;
    total.value = row.total ?? "";
    total.setAttribute("aria-label", `Initiative total for ${row.name}`);
    const set = button("Set total", row);
    set.type = "submit";
    form.append(total, set);
    form.addEventListener("submit", event => {
      event.preventDefault();
      run(tracker => tracker.setTotal(row.id, total.valueAsNumber), "No change to the initiative total.");
    });
    const tools = document.createElement("div");
    tools.className = "tools";
    const turn = button("Take turn", row, () => run(tracker => tracker.takeTurn(row.id)));
    turn.disabled = active || row.total === null;
    tools.append(button("Roll", row, () => run(tracker => tracker.roll(row.id), "The total is out of range.")),
      turn, button("Remove", row, () => run(tracker => tracker.remove(row.id))));
    item.append(heading, form, tools);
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
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    ui["initiative-feedback"].textContent = "";
    lastView = undefined;
  }

  toggle.addEventListener("click", () => {
    if (!panel.hidden) {
      close();
      return;
    }
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    update();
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
    run(tracker => tracker.configure(ui["initiative-dice"].value, ui["initiative-order"].value));
  });
  ui["initiative-roll-all"].addEventListener("click", () => run(tracker => tracker.roll(), "The totals are out of range."));
  ui["initiative-previous"].addEventListener("click", () => run(tracker => tracker.previous()));
  ui["initiative-next"].addEventListener("click", () => run(tracker => tracker.next()));
  ui["initiative-clear"].addEventListener("click", () => run(tracker => tracker.clear()));
  return { update, close };
}
