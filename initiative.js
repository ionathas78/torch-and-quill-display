import { parseDice, rollDice } from "./event-data.js";

export function initialInitiative() {
  return { dice: "d20", order: "high", mode: "individual", round: 1, activeId: null, entries: [], partyTotals: {}, tile: null };
}

export function validInitiative(state) {
  return Boolean(state && typeof state.dice === "string" && parseDice(state.dice) &&
    ["high", "low"].includes(state.order) && Number.isSafeInteger(state.round) && state.round >= 1 &&
    (state.mode === undefined || ["individual", "party"].includes(state.mode)) &&
    (state.tile == null || typeof state.tile === "string") &&
    (state.partyTotals === undefined || (state.partyTotals && typeof state.partyTotals === "object" &&
      !Array.isArray(state.partyTotals) && Object.values(state.partyTotals).every(Number.isSafeInteger))) &&
    Array.isArray(state.entries) && state.entries.every(entry =>
      typeof entry?.id === "string" && (entry.total === null || Number.isSafeInteger(entry.total))) &&
    new Set(state.entries.map(entry => entry.id)).size === state.entries.length &&
    (state.activeId === null || state.entries.some(entry => entry.id === state.activeId)));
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

  #state() {
    return { ...initialInitiative(), ...this.#read() };
  }

  get view() {
    const state = this.#state();
    const { dice, order, mode, tile, round, activeId, entries } = state;
    const combatants = this.#combatants();
    const tracked = new Set(entries.map(({ id }) => id));
    const rows = this.#turns(state, combatants);
    return {
      dice, order, mode, tile, round, hasEntries: entries.length > 0 || tile !== null,
      activeId: rows.find(row => row.ids.includes(activeId))?.id ?? activeId,
      choices: [...combatants.values()].filter(actor => actor.revealed && !tracked.has(actor.id) &&
        (actor.type !== "party" || !this.#members(actor.id, combatants).length)),
      rows: rows.filter(row => combatants.has(row.id))
    };
  }

  #members(partyId, combatants) {
    return [...combatants.values()].filter(actor => actor.party === partyId);
  }

  start(ids, tile) {
    const state = this.#state();
    const combatants = this.#combatants();
    const chosen = new Set();
    for (const id of ids) {
      const actor = combatants.get(id);
      if (!actor?.revealed) continue;
      const members = actor.type === "party" ? this.#members(id, combatants) : [];
      if (members.length) for (const member of members) chosen.add(member.id);
      else chosen.add(id);
    }
    return this.#commit({
      ...state, tile, round: 1, activeId: null, partyTotals: {},
      entries: [...chosen].map(id => ({ id, total: null }))
    });
  }

  startLocation(tile) {
    const ids = [...this.#combatants().values()].filter(actor => actor.tile === tile).map(actor => actor.id);
    return this.start(ids, tile);
  }

  configure(dice, order, mode = this.#state().mode) {
    const state = this.#state();
    const next = { ...state, dice: dice.trim(), order, mode, activeId: mode === state.mode ? state.activeId : null };
    return validInitiative(next) && (next.dice !== state.dice || order !== state.order || mode !== state.mode) &&
      this.#commit(next);
  }

  withCombatant(id, tile = this.#state().tile) {
    const state = this.#state();
    return { ...state, tile, entries: [...state.entries, { id, total: null }] };
  }

  add(id) {
    return this.view.choices.some(actor => actor.id === id) && this.#commit(this.withCombatant(id));
  }

  remove(id) {
    const state = this.#state();
    const row = this.#turns(state).find(row => row.id === id);
    if (!row) return false;
    const entries = state.entries.filter(entry => !row.ids.includes(entry.id));
    const next = this.#neighbor(row.id, 1).entry;
    const activeId = row.ids.includes(state.activeId)
      ? next?.ids.find(id => !row.ids.includes(id)) ?? null : state.activeId;
    const partyTotals = { ...state.partyTotals };
    if (row.shared) delete partyTotals[row.id];
    return this.#commit({ ...state, entries, activeId, partyTotals });
  }

  #setRow(state, row, total) {
    if (row.shared) {
      return { ...state, partyTotals: { ...state.partyTotals, [row.id]: total } };
    }
    return { ...state, entries: state.entries.map(entry => entry.id === row.id ? { id: row.id, total } : entry) };
  }

  setTotal(id, total) {
    const state = this.#state();
    const row = this.view.rows.find(row => row.id === id);
    return Boolean(row && Number.isSafeInteger(total) && row.total !== total &&
      this.#commit(this.#setRow(state, row, total)));
  }

  roll(id, random = Math.random) {
    let state = this.#state();
    const logs = [];
    for (const row of this.view.rows) {
      if (id !== undefined && row.id !== id) continue;
      const { rolls, total } = rollDice(state.dice, random);
      const initiative = total + row.bonus;
      if (!Number.isSafeInteger(initiative)) continue;
      const sign = row.bonus < 0 ? "−" : "+";
      logs.push({ label: `Initiative · ${row.name}`,
        result: `${state.dice} [${rolls.join(", ")}] = ${total} ${sign} ${Math.abs(row.bonus)} = ${initiative}` });
      state = this.#setRow(state, row, initiative);
    }
    return logs.length > 0 && this.#commit(state, logs);
  }

  takeTurn(id) {
    const state = this.#state();
    const row = this.view.rows.find(row => row.id === id && row.total !== null);
    return Boolean(row && !row.ids.includes(state.activeId) && this.#commit({ ...state, activeId: row.ids[0] }));
  }

  next() {
    return this.#step(1);
  }

  previous() {
    return this.#step(-1);
  }

  #step(direction) {
    const state = this.#state();
    const { entry, wrapped } = this.#neighbor(state.activeId, direction);
    const round = state.round + (wrapped ? direction : 0);
    if (!entry || round < 1 || !Number.isSafeInteger(round) ||
        (entry.ids.includes(state.activeId) && round === state.round)) return false;
    return this.#commit({ ...state, round, activeId: entry.ids[0] });
  }

  #neighbor(id, direction) {
    const combatants = this.#combatants();
    const turns = this.#turns(this.#state(), combatants);
    const ordered = turns.filter(entry => entry.total !== null || entry.ids.includes(id));
    const current = ordered.findIndex(entry => entry.id === id || entry.ids.includes(id));
    if (current === -1) {
      return { entry: direction > 0 ? ordered.find(entry => combatants.has(entry.id)) : undefined, wrapped: false };
    }
    for (let distance = 1; distance <= ordered.length; distance += 1) {
      const index = current + distance * direction;
      const entry = ordered[(index + ordered.length) % ordered.length];
      if (entry.total !== null && combatants.has(entry.id)) return { entry, wrapped: index < 0 || index >= ordered.length };
    }
    return {};
  }

  #turns({ entries, order, mode, partyTotals }, combatants = this.#combatants()) {
    const rows = new Map();
    const representedParties = new Set(entries.map(({ id }) => combatants.get(id)?.party));
    for (const entry of entries) {
      const actor = combatants.get(entry.id);
      if (mode === "individual" && actor?.type === "party" && representedParties.has(actor.id)) continue;
      const partyId = mode === "party" ? actor?.party ?? (actor?.type === "party" ? actor.id : undefined) : undefined;
      const party = combatants.get(partyId);
      const id = party?.id ?? entry.id;
      if (!rows.has(id)) {
        const total = party ? (Object.hasOwn(partyTotals, id) ? partyTotals[id] : null) : entry.total;
        rows.set(id, { ...actor, ...party, id, total, ids: [], members: [], shared: Boolean(party) });
      }
      const row = rows.get(id);
      row.ids.push(entry.id);
      if (party && actor.id !== party.id) row.members.push(actor.name);
    }
    return [...rows.values()].sort((a, b) => {
      if (a.total === b.total) return 0;
      if (a.total === null) return 1;
      if (b.total === null) return -1;
      return order === "high" ? b.total - a.total : a.total - b.total;
    });
  }

  clear() {
    const state = this.#state();
    return (state.entries.length > 0 || state.tile !== null) && this.#commit({
      ...state, entries: [], activeId: null, round: 1, partyTotals: {}, tile: null
    });
  }
}

export function bindInitiative(ui, getTracker, onChange, getCreationTile, createActor) {
  const panel = ui["initiative-panel"];
  const toggle = ui["open-initiative"];
  const roster = ui["initiative-roster"];
  let lastView;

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
    ui["initiative-dice"].value = view.dice;
    ui["initiative-order"].value = view.order;
    ui["initiative-party-mode"].checked = view.mode === "party";
    ui["initiative-create-location"].textContent = tile ? `Add to ${tile.name}` : "Select an explored location.";
    ui["initiative-create-submit"].disabled = !tile;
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
    item.append(heading);
    if (row.members.length) {
      const members = document.createElement("small");
      members.className = "initiative-members";
      members.textContent = row.members.join(", ");
      item.append(members);
    }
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
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    ui["initiative-feedback"].textContent = "";
    lastView = undefined;
  }

  function open(focus = false) {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    update();
    if (focus) ui["initiative-title"].focus();
  }

  toggle.addEventListener("click", () => panel.hidden ? open() : close());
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
  return { update, open, close };
}
