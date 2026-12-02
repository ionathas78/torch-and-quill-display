import {
  BattlefieldCondition, Condition, ConditionLibrary, battlefieldPresets, conditionGlyph, conditionPresets,
  conditionTypes, isBloodied, validBattlefieldCondition, validCondition
} from "./condition.js";
import { parseDice, rollDice } from "./event-data.js";

export function initialInitiative() {
  return { dice: "d20", order: "high", mode: "individual", cadence: "once", method: "manual", round: 1, activeId: null, entries: [], partyTotals: {}, tile: null, conditions: [], turn: 0, furthestTurn: 0, completedRounds: {}, remindedRounds: {}, battlefield: [], manualOrder: {}, manuallyPicked: {} };
}

export function validInitiative(state) {
  return Boolean(state && typeof state.dice === "string" && parseDice(state.dice) &&
    ["high", "low"].includes(state.order) && Number.isSafeInteger(state.round) && state.round >= 1 &&
    (state.mode === undefined || ["individual", "party"].includes(state.mode)) &&
    (state.cadence === undefined || ["once", "round"].includes(state.cadence)) &&
    (state.method === undefined || ["manual", "dice"].includes(state.method)) &&
    (state.tile == null || typeof state.tile === "string") &&
    (state.partyTotals === undefined || (state.partyTotals && typeof state.partyTotals === "object" &&
      !Array.isArray(state.partyTotals) && Object.values(state.partyTotals).every(Number.isSafeInteger))) &&
    [state.turn, state.furthestTurn].every(value => value === undefined || Number.isSafeInteger(value) && value >= 0) &&
    [state.completedRounds, state.remindedRounds].every(map => map === undefined ||
      (map && typeof map === "object" && !Array.isArray(map) && Object.values(map).every(round =>
        Number.isSafeInteger(round) && round > 0))) &&
    (state.conditions === undefined || (Array.isArray(state.conditions) && state.conditions.every(validCondition) &&
      new Set(state.conditions.map(condition => condition.id)).size === state.conditions.length)) &&
    (state.battlefield === undefined || (Array.isArray(state.battlefield) &&
      state.battlefield.every(validBattlefieldCondition) &&
      new Set(state.battlefield.map(({ id }) => id)).size === state.battlefield.length)) &&
    [state.manualOrder, state.manuallyPicked].every(map => map === undefined ||
      (map && typeof map === "object" && !Array.isArray(map) && Object.entries(map).every(([mode, ids]) =>
        ["individual", "party"].includes(mode) && Array.isArray(ids) &&
        ids.every(id => typeof id === "string") && new Set(ids).size === ids.length))) &&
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
    const state = { ...initialInitiative(), ...this.#read() };
    if (state.activeId !== null && state.turn === 0) return { ...state, turn: 1, furthestTurn: 1 };
    return state;
  }

  #save(next, { rolls = [], events = [] } = {}) {
    return this.#commit(next, { rolls, events });
  }

  #turnEvent(type, state, reason, rows = this.#turns(state)) {
    const row = rows.find(row => row.ids.includes(state.activeId));
    return row ? { type, actorIds: [...row.ids], turnId: row.id, round: state.round, turn: state.turn, reason } : undefined;
  }

  endEvents(reason) {
    const state = this.#state();
    if (!state.entries.length && state.tile === null) return [];
    const turn = this.#turnEvent("turnEnd", state, reason);
    const combat = { type: "combatEnd", tile: state.tile, round: state.round, reason,
      actorIds: state.entries.map(({ id }) => id) };
    return turn ? [{ ...turn, completed: false }, combat] : [combat];
  }

  addedEvents(before, after) {
    if (before.entries.length || before.tile != null) return [];
    return [{ type: "combatBegin", tile: after.tile, actorIds: after.entries.map(({ id }) => id) }];
  }

  #conditionGroups(actorIds, conditions) {
    const combatants = this.#combatants();
    return actorIds.flatMap(actorId => {
      const actor = combatants.get(actorId);
      const active = conditions.filter(condition => condition.actorId === actorId);
      return actor && active.length ? [{ actorId, name: actor.name, conditions: active }] : [];
    });
  }

  #changeTurn(state, next, reason, decay = false) {
    const end = this.#turnEvent("turnEnd", state, reason);
    const begin = this.#turnEvent("turnBegin", next, reason);
    const completed = decay && state.turn >= state.furthestTurn;
    const events = end ? [{ ...end, completed }] : [];
    if (completed && end) {
      const actors = new Set(end.actorIds);
      const completedRounds = { ...state.completedRounds, ...Object.fromEntries([...actors].map(id => [
        id, Math.max(state.round, Object.hasOwn(state.completedRounds, id) ? state.completedRounds[id] : 0)
      ])) };
      const conditions = [];
      for (const record of next.conditions) {
        const { condition, event } = new Condition(record).advance({
          turnEnded: actors.has(record.actorId),
          roundEnded: next.round > state.round && Object.hasOwn(completedRounds, record.actorId) &&
            completedRounds[record.actorId] === state.round,
          round: state.round,
          turn: state.turn || 1
        });
        if (condition) conditions.push(condition);
        if (event) events.push(event);
      }
      next = { ...next, conditions, completedRounds };
      const remaining = new Map(conditions.map(condition => [condition.id, condition]));
      const summary = state.conditions.map(condition =>
        remaining.get(condition.id) ?? { ...condition, remaining: 0, expired: true });
      const groups = this.#conditionGroups(end.actorIds, summary);
      if (groups.length) events.push({ type: "conditionTurnEnd", round: end.round, groups });
    }
    if (completed && state.activeId !== null && next.round > state.round) {
      events.push({ type: "roundEnd", round: state.round });
      const battlefield = [];
      for (const record of state.battlefield) {
        const { condition, event } = new BattlefieldCondition(record).endRound(state.round);
        if (condition) battlefield.push(condition);
        if (event) events.push(event);
      }
      next = { ...next, battlefield };
      events.push({ type: "roundBegin", round: next.round });
    } else if (begin && state.furthestTurn === 0) {
      events.push({ type: "roundBegin", round: next.round });
    }
    if (begin) {
      events.push({ ...begin, review: reason === "previous" || (decay && !completed) });
      if (completed) next = this.#remindAtTurnStart(next, begin, events);
    }
    return this.#save(next, { events });
  }

  #remindAtTurnStart(next, begin, events) {
    const { remindedRounds } = next;
    const actors = begin.actorIds.filter(id =>
      !Object.hasOwn(remindedRounds, id) || remindedRounds[id] < begin.round);
    const groups = this.#conditionGroups(actors, next.conditions);
    if (groups.length) events.push({ type: "conditionRoundBegin", round: begin.round, groups });
    return { ...next, remindedRounds: { ...remindedRounds,
      ...Object.fromEntries(actors.map(id => [id, begin.round])) } };
  }

  moveRow(id, direction) {
    const state = this.#state();
    if (direction !== -1 && direction !== 1) return false;
    const rows = this.view.rows;
    const index = rows.findIndex(row => row.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= rows.length) return false;

    const ids = rows.map(row => row.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    const manualOrder = { ...state.manualOrder, [state.mode]: ids };
    const earlier = rows[Math.min(index, target)];
    const later = rows[Math.max(index, target)];
    if (!earlier.ids.includes(state.activeId) || !later.ready) return this.#save({ ...state, manualOrder });

    const turn = state.furthestTurn + 1;
    if (!Number.isSafeInteger(turn)) return false;
    const next = { ...state, manualOrder, activeId: later.ids[0], turn, furthestTurn: turn };
    const begin = this.#turnEvent("turnBegin", next, "reorder");
    const events = [this.#turnEvent("turnSuspended", state, "reorder"), begin].filter(Boolean);
    return this.#save(this.#remindAtTurnStart(next, begin, events), { events });
  }

  pickOrder(ids, totals = []) {
    const state = this.#state();
    const rows = this.view.rows;
    const available = new Map(rows.map(row => [row.id, row]));
    if (!Array.isArray(ids) || !Array.isArray(totals) ||
        (!ids.length && !totals.length && !Object.hasOwn(state.manuallyPicked, state.mode)) ||
        new Set(ids).size !== ids.length || !ids.every(id => available.has(id)) ||
        !totals.every(entry => Array.isArray(entry) && entry.length === 2 && available.has(entry[0]) &&
          (entry[1] === null || Number.isSafeInteger(entry[1])))) return false;
    const manualOrder = { ...state.manualOrder };
    const manuallyPicked = { ...state.manuallyPicked };
    if (ids.length) {
      manualOrder[state.mode] = [...ids];
      manuallyPicked[state.mode] = [...ids];
    } else {
      delete manualOrder[state.mode];
      delete manuallyPicked[state.mode];
    }
    const next = { ...state, manualOrder, manuallyPicked };
    const scores = new Map(totals);
    next.entries = next.entries.map(entry => scores.has(entry.id) && !available.get(entry.id).shared
      ? { ...entry, total: scores.get(entry.id) } : entry);
    next.partyTotals = { ...state.partyTotals };
    for (const [id, score] of scores) {
      if (!available.get(id).shared) continue;
      if (score === null) delete next.partyTotals[id];
      else next.partyTotals[id] = score;
    }
    return this.#saveOrder(state, next);
  }

  #saveOrder(state, next) {
    if (state.activeId !== null && !this.#turns(next).some(row => row.ready && row.ids.includes(state.activeId))) {
      return this.#changeTurn(state, { ...next, activeId: null }, "order");
    }
    return this.#save(next);
  }

  sortByInitiative() {
    const state = this.#state();
    if (!Object.hasOwn(state.manualOrder, state.mode)) return false;
    const manualOrder = { ...state.manualOrder };
    const manuallyPicked = { ...state.manuallyPicked };
    delete manualOrder[state.mode];
    delete manuallyPicked[state.mode];
    return this.#saveOrder(state, { ...state, manualOrder, manuallyPicked });
  }

  addCondition(actorId, details) {
    const state = this.#state();
    const actor = this.#combatants().get(actorId);
    const active = this.#turnEvent("turnEnd", state, "applyCondition")?.actorIds.includes(actorId);
    const finishedRound = Object.hasOwn(state.completedRounds, actorId) && state.completedRounds[actorId] >= state.round;
    const condition = { timing: "round", ...details, actorId,
      firstRound: state.round + (finishedRound && !active ? 1 : 0) };
    return Boolean(actor && actor.type !== "party" && state.entries.some(({ id }) => id === actorId) &&
      validCondition(condition) && !state.conditions.some(({ id }) => id === condition.id) &&
      this.#save({ ...state, conditions: [...state.conditions, condition] },
        { events: [{ type: "conditionApplied", condition }] }));
  }

  removeCondition(actorId, id) {
    const state = this.#state();
    const condition = state.conditions.find(condition => condition.id === id && condition.actorId === actorId);
    return Boolean(condition && this.#save({ ...state, conditions: state.conditions.filter(item => item !== condition) },
      { events: [{ type: "conditionRemoved", condition }] }));
  }

  addBattlefieldCondition(record) {
    const state = this.#state();
    const condition = { ...record, remaining: record.rounds };
    return validBattlefieldCondition(condition) && !state.battlefield.some(({ id }) => id === condition.id) &&
      this.#save({ ...state, battlefield: [...state.battlefield, condition] },
        { events: [{ type: "battlefieldConditionAdded", condition }] });
  }

  setBattlefieldRounds(id, remaining) {
    const state = this.#state();
    const condition = state.battlefield.find(condition => condition.id === id);
    if (!condition || condition.remaining === null || condition.remaining === remaining ||
        !Number.isSafeInteger(remaining) || remaining < 1) return false;
    const updated = { ...condition, remaining };
    return this.#save({ ...state, battlefield: state.battlefield.map(item => item === condition ? updated : item) },
      { events: [{ type: "battlefieldConditionChanged", condition: updated, previousRemaining: condition.remaining }] });
  }

  removeBattlefieldCondition(id) {
    const state = this.#state();
    const condition = state.battlefield.find(item => item.id === id);
    return Boolean(condition && this.#save({ ...state, battlefield: state.battlefield.filter(item => item !== condition) },
      { events: [{ type: "battlefieldConditionRemoved", condition }] }));
  }

  get view() {
    const state = this.#state();
    const { dice, order, mode, cadence, method, tile, round, activeId, entries } = state;
    const combatants = this.#combatants();
    const tracked = new Set(entries.map(({ id }) => id));
    const rows = this.#turns(state, combatants);
    return {
      dice, order, mode, cadence, method, tile, round, pickedIds: [...(state.manuallyPicked[mode] ?? [])], manuallyOrdered: Object.hasOwn(state.manualOrder, mode), battlefield: state.battlefield.map(item => ({ ...item })),
      hasEntries: entries.length > 0 || tile !== null || state.battlefield.length > 0,
      activeId: rows.find(row => row.ids.includes(activeId))?.id ?? activeId,
      choices: [...combatants.values()].filter(actor => actor.revealed && !tracked.has(actor.id) &&
        (actor.type !== "party" || !this.#members(actor.id, combatants).length)),
      rows: rows.filter(row => combatants.has(row.id)).map(row => ({
        ...row,
        characters: row.ids.map(id => combatants.get(id)).filter(actor => actor && actor.type !== "party")
          .map(actor => ({ ...actor, bloodied: isBloodied(actor), conditions: state.conditions.filter(condition => condition.actorId === actor.id)
            .map(condition => ({ ...condition })) }))
      }))
    };
  }

  #members(partyId, combatants) {
    return [...combatants.values()].filter(actor => actor.party === partyId);
  }

  start(ids, tile) {
    const state = this.#state();
    const combatants = this.#combatants();
    const startingCombatantIds = new Set();
    for (const id of ids) {
      const actor = combatants.get(id);
      if (!actor?.revealed) continue;
      const members = actor.type === "party" ? this.#members(id, combatants) : [];
      if (members.length) for (const member of members) startingCombatantIds.add(member.id);
      else startingCombatantIds.add(id);
    }
    return this.#save({
      ...initialInitiative(), dice: state.dice, order: state.order, mode: state.mode, cadence: state.cadence, method: state.method, tile,
      battlefield: !state.entries.length && state.tile === null ? state.battlefield : [],
      entries: [...startingCombatantIds].map(id => ({ id, total: null }))
    }, { events: [...this.endEvents("replacement"), { type: "combatBegin", tile, actorIds: [...startingCombatantIds] }] });
  }

  startLocation(tile) {
    const ids = [...this.#combatants().values()].filter(actor => actor.tile === tile).map(actor => actor.id);
    return this.start(ids, tile);
  }

  configure(dice, order, mode, cadence, method) {
    const state = this.#state();
    const next = { ...state, dice: dice.trim(), order, mode: mode ?? state.mode, cadence: cadence ?? state.cadence, method: method ?? state.method };
    const modeChanged = next.mode !== state.mode;
    if (modeChanged) next.activeId = null;
    return validInitiative(next) &&
      (next.dice !== state.dice || order !== state.order || modeChanged || next.cadence !== state.cadence || next.method !== state.method) &&
      (modeChanged ? this.#changeTurn(state, next, "mode") : this.#save(next));
  }

  withCombatant(id, tile = this.#state().tile) {
    const state = this.#state();
    return { ...state, tile, entries: [...state.entries, { id, total: null }] };
  }

  add(id) {
    if (!this.view.choices.some(actor => actor.id === id)) return false;
    const next = this.withCombatant(id);
    return this.#save(next, { events: this.addedEvents(this.#state(), next) });
  }

  remove(id) {
    const row = this.#turns(this.#state()).find(row => row.id === id);
    const plan = row && this.#planRosterChange(row.ids, "remove", this.#combatants(), row.shared ? [row.id] : []);
    return Boolean(plan && this.#save(plan.state, { events: plan.events }));
  }

  planMapChange(combatants, reason) {
    const state = this.#state();
    const oldCombatants = this.#combatants();
    const removed = state.entries.filter(({ id }) => !combatants.has(id)).map(({ id }) => id);
    const droppedParties = [...oldCombatants.values()].filter(actor =>
      actor.type === "party" && combatants.get(actor.id)?.type !== "party").map(({ id }) => id);
    return this.#planRosterChange(removed, reason, combatants, droppedParties);
  }

  #planRosterChange(ids, reason, combatants, droppedTotals) {
    const state = this.#state();
    const removed = new Set(ids);
    const droppedRows = new Set([...ids, ...droppedTotals]);
    const entries = state.entries.filter(entry => !removed.has(entry.id));
    const partyTotals = { ...state.partyTotals };
    for (const id of droppedTotals) delete partyTotals[id];
    const oldRows = this.#turns(state);
    const conditions = state.conditions.filter(condition => !removed.has(condition.actorId));
    const keepOrder = orders => Object.fromEntries(Object.entries(orders)
      .map(([mode, order]) => [mode, order.filter(id => !droppedRows.has(id))]).filter(([, order]) => order.length));
    let updated = { ...state, entries, partyTotals, conditions,
      manualOrder: keepOrder(state.manualOrder), manuallyPicked: keepOrder(state.manuallyPicked) };
    const rosterChanged = entries.length !== state.entries.length ||
      Object.keys(partyTotals).length !== Object.keys(state.partyTotals).length ||
      oldRows.some(row => droppedRows.has(row.id));
    if (!entries.length && state.tile === null) return { state: { ...updated, activeId: null }, events: this.endEvents("rosterEmpty") };

    const active = oldRows.find(row => row.ids.includes(state.activeId));
    const nextRows = this.#turns(updated, combatants);
    const eligible = nextRows.filter(row => row.ready && combatants.has(row.id));
    const sameTurn = active && (eligible.find(row => row.id === active.id) ??
      eligible.find(row => row.ids.includes(state.activeId)));
    if (sameTurn) {
      const activeId = sameTurn.ids.includes(state.activeId) ? state.activeId : sameTurn.ids[0];
      if (!rosterChanged && activeId === state.activeId) return undefined;
      return { state: { ...updated, activeId }, events: [] };
    }
    if (!active) return rosterChanged ? { state: { ...updated, activeId: null }, events: [] } : undefined;

    const activeIndex = oldRows.indexOf(active);
    const rotated = [...oldRows.slice(activeIndex + 1), ...oldRows.slice(0, activeIndex)];
    const successor = rotated.map(row => eligible.find(next => next.id === row.id)).find(Boolean) ?? eligible[0];
    const end = this.#turnEvent("turnEnd", state, reason, oldRows);
    const events = [{ ...end, completed: false }];
    updated = { ...updated, activeId: successor?.ids[0] ?? null };
    if (successor) {
      const turn = state.furthestTurn + 1;
      if (Number.isSafeInteger(turn)) updated = { ...updated, turn, furthestTurn: turn };
      const begin = this.#turnEvent("turnBegin", updated, reason, nextRows);
      events.push({ ...begin, review: false });
      updated = this.#remindAtTurnStart(updated, begin, events);
    }
    return { state: updated, events };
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
    if (!row || !Number.isSafeInteger(total) || row.total === total) return false;
    const next = this.#setRow(state, row, total);
    const { mode, manuallyPicked, manualOrder } = state;
    if (manuallyPicked[mode]?.includes(id)) {
      next.manuallyPicked = { ...manuallyPicked, [mode]: manuallyPicked[mode].filter(picked => picked !== id) };
      next.manualOrder = { ...manualOrder, [mode]: (manualOrder[mode] ?? []).filter(picked => picked !== id) };
    }
    return this.#save(next);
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
    return logs.length > 0 && this.#save(state, { rolls: logs });
  }

  takeTurn(id) {
    const state = this.#state();
    const row = this.view.rows.find(row => row.id === id && row.ready);
    const turn = state.furthestTurn + 1;
    return Boolean(row && Number.isSafeInteger(turn) && !row.ids.includes(state.activeId) &&
      this.#changeTurn(state, { ...state, activeId: row.ids[0], turn, furthestTurn: turn }, "takeTurn", true));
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
    if (wrapped && state.cadence === "round") {
      if (direction < 0) return false;
      return this.#changeTurn(state, {
        ...state, round, activeId: null, partyTotals: {}, manualOrder: {}, manuallyPicked: {},
        entries: state.entries.map(({ id }) => ({ id, total: null }))
      }, "nextRound", true);
    }
    const turn = Math.max(1, state.turn + direction);
    if (!Number.isSafeInteger(turn)) return false;
    return this.#changeTurn(state, { ...state, round, activeId: entry.ids[0], turn,
      furthestTurn: Math.max(turn, state.furthestTurn) }, direction > 0 ? "next" : "previous", direction > 0);
  }

  #neighbor(id, direction) {
    const combatants = this.#combatants();
    const turns = this.#turns(this.#state(), combatants);
    const ordered = turns.filter(entry => entry.ready || entry.ids.includes(id));
    const current = ordered.findIndex(entry => entry.id === id || entry.ids.includes(id));
    if (current === -1) {
      return { entry: direction > 0 ? ordered.find(entry => combatants.has(entry.id)) : undefined, wrapped: false };
    }
    for (let distance = 1; distance <= ordered.length; distance += 1) {
      const index = current + distance * direction;
      const entry = ordered[(index + ordered.length) % ordered.length];
      if (entry.ready && combatants.has(entry.id)) return { entry, wrapped: index < 0 || index >= ordered.length };
    }
    return {};
  }

  #turns({ entries, order, mode, partyTotals, manualOrder, manuallyPicked }, combatants = this.#combatants()) {
    const rows = new Map();
    const picked = new Set(manuallyPicked[mode]);
    const representedParties = new Set(entries.map(({ id }) => combatants.get(id)?.party));
    for (const entry of entries) {
      const actor = combatants.get(entry.id);
      if (mode === "individual" && actor?.type === "party" && representedParties.has(actor.id)) continue;
      const partyId = mode === "party" ? actor?.party ?? (actor?.type === "party" ? actor.id : undefined) : undefined;
      const party = combatants.get(partyId);
      const id = party?.id ?? entry.id;
      if (!rows.has(id)) {
        const total = party ? (Object.hasOwn(partyTotals, id) ? partyTotals[id] : null) : entry.total;
        rows.set(id, { ...actor, ...party, id, total, ready: total !== null || picked.has(id), tieIndex: rows.size,
          ids: [], members: [], shared: Boolean(party) });
      }
      const row = rows.get(id);
      row.ids.push(entry.id);
      if (party && actor.id !== party.id) row.members.push(actor.name);
    }
    const rank = new Map((manualOrder[mode] ?? []).map((id, index) => [id, index]));
    return [...rows.values()].sort((a, b) => {
      if (rank.has(a.id) || rank.has(b.id)) {
        return (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity);
      }
      if (a.total === b.total) return 0;
      if (a.total === null) return 1;
      if (b.total === null) return -1;
      return order === "high" ? b.total - a.total : a.total - b.total;
    });
  }

  clear() {
    const state = this.#state();
    return (state.entries.length > 0 || state.tile !== null || state.battlefield.length > 0) && this.#save({
      ...initialInitiative(), dice: state.dice, order: state.order, mode: state.mode, cadence: state.cadence, method: state.method
    }, { events: this.endEvents("ended") });
  }
}

export function bindInitiative(ui, getTracker, onChange, getCreationTile, createActor, getActor) {
  const panel = ui["initiative-panel"];
  const toggle = ui["open-initiative"];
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
    ui["initiative-cadence"].value = view.cadence;
    ui["initiative-method"].value = view.method;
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
    panel.hidden = true;
    if (actorDialog.open) actorDialog.close();
    if (pickerDialog.open) pickerDialog.close();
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
  ui["initiative-clear"].addEventListener("click", () => run(tracker => tracker.clear()));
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
  return { update, open, openPicker, close, announce, clearAnnouncements,
    showRoundReminders: groups => renderConditionsNotice("initiative-round-reminders", groups, true),
    showTurnSummary: groups => renderConditionsNotice("initiative-turn-summary", groups)
  };
}
