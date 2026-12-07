import {
  BattlefieldCondition, Condition, isBloodied, validBattlefieldCondition, validCondition
} from "./condition.js";
import { parseDice, rollDice } from "./event-data.js";

export function initialInitiative() {
  return {
    dice: "d20", order: "high", mode: "individual", cadence: "once", method: "manual",
    round: 1, activeId: null, entries: [], partyTotals: {}, tile: null,
    conditions: [], turn: 0, furthestTurn: 0, completedRounds: {}, remindedRounds: {},
    battlefield: [], manualOrder: {}, manuallyPicked: {}
  };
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
    const plan = this.#planTurn(state, next, reason, { decay });
    return this.#save(plan.state, { events: plan.events });
  }

  #planTurn(state, next, reason, { decay = false, interrupted = false, oldRows, nextRows } = {}) {
    const end = this.#turnEvent("turnEnd", state, reason, oldRows);
    const begin = this.#turnEvent("turnBegin", next, reason, nextRows);
    // Reviewing earlier turns must never spend a duration again.
    const forward = (decay || interrupted) && state.turn >= state.furthestTurn;
    const completed = forward && !interrupted;
    const roundEnded = forward && Boolean(end) && next.round > state.round;
    const events = end ? [{ ...end, completed }] : [];

    // An interrupted last turn can still close the round for actors who finished their turns.
    if (end && (completed || roundEnded)) {
      const actors = new Set(completed ? end.actorIds : []);
      const completedRounds = { ...state.completedRounds, ...Object.fromEntries([...actors].map(id => [
        id, Math.max(state.round, Object.hasOwn(state.completedRounds, id) ? state.completedRounds[id] : 0)
      ])) };
      const conditions = [];
      for (const record of next.conditions) {
        const { condition, event } = new Condition(record).advance({
          turnEnded: actors.has(record.actorId),
          roundEnded: roundEnded && Object.hasOwn(completedRounds, record.actorId) &&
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
      const groups = completed ? this.#conditionGroups(end.actorIds, summary) : [];
      if (groups.length) events.push({ type: "conditionTurnEnd", round: end.round, groups });
    }

    if (roundEnded) {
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
      if (completed || interrupted) next = this.#remindAtTurnStart(next, begin, events);
    }
    return { state: next, events };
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
    const plan = this.planStart(ids, tile);
    return this.#save(plan.state, { events: plan.events });
  }

  planStart(ids, tile, combatants = this.#combatants()) {
    const state = this.#state();
    const startingCombatantIds = new Set();
    for (const id of ids) {
      const actor = combatants.get(id);
      if (!actor?.revealed) continue;
      const members = actor.type === "party" ? this.#members(id, combatants) : [];
      if (members.length) for (const member of members) startingCombatantIds.add(member.id);
      else startingCombatantIds.add(id);
    }
    return {
      state: {
        ...initialInitiative(), dice: state.dice, order: state.order, mode: state.mode, cadence: state.cadence, method: state.method, tile,
        battlefield: !state.entries.length && state.tile === null ? state.battlefield : [],
        entries: [...startingCombatantIds].map(id => ({ id, total: null }))
      },
      events: [...this.endEvents("replacement"), { type: "combatBegin", tile, actorIds: [...startingCombatantIds] }]
    };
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
    if (!entries.length && state.tile === null) {
      return { state: this.#resetCombat(state), events: this.endEvents("rosterEmpty") };
    }

    const active = oldRows.find(row => row.ids.includes(state.activeId));
    const nextRows = this.#turns(updated, combatants);
    const eligible = nextRows.filter(row => row.ready && combatants.has(row.id));
    // Keep the current turn if a party change leaves its row or active member eligible.
    const sameTurn = active && (eligible.find(row => row.id === active.id) ??
      eligible.find(row => row.ids.includes(state.activeId)));
    if (sameTurn) {
      const activeId = sameTurn.ids.includes(state.activeId) ? state.activeId : sameTurn.ids[0];
      if (!rosterChanged && activeId === state.activeId) return undefined;
      return { state: { ...updated, activeId }, events: [] };
    }
    if (!active) return rosterChanged ? { state: { ...updated, activeId: null }, events: [] } : undefined;

    const activeIndex = oldRows.indexOf(active);
    const eligibleById = new Map(eligible.map(row => [row.id, row]));
    const findSuccessor = rows => rows.map(row => eligibleById.get(row.id)).find(Boolean);
    const following = findSuccessor(oldRows.slice(activeIndex + 1));
    // Reaching an earlier row means the inherited turn order has wrapped.
    const earlier = following ? undefined : findSuccessor(oldRows.slice(0, activeIndex));
    const successor = following ?? earlier ?? eligible[0];
    if (earlier && Number.isSafeInteger(state.round + 1)) {
      updated = { ...updated, round: state.round + 1 };
      if (state.cadence === "round") {
        return this.#planTurn(state, this.#resetRoundOrder(updated), reason, { interrupted: true, oldRows });
      }
    }
    updated = { ...updated, activeId: successor?.ids[0] ?? null };
    const turn = state.furthestTurn + 1;
    if (successor && Number.isSafeInteger(turn)) updated = { ...updated, turn, furthestTurn: turn };
    return this.#planTurn(state, updated, reason, { interrupted: true, oldRows, nextRows });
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
      return this.#changeTurn(state, this.#resetRoundOrder({ ...state, round }), "nextRound", true);
    }
    const turn = Math.max(1, state.turn + direction);
    if (!Number.isSafeInteger(turn)) return false;
    return this.#changeTurn(state, { ...state, round, activeId: entry.ids[0], turn,
      furthestTurn: Math.max(turn, state.furthestTurn) }, direction > 0 ? "next" : "previous", direction > 0);
  }

  #resetRoundOrder(state) {
    return { ...state, activeId: null, partyTotals: {}, manualOrder: {}, manuallyPicked: {},
      entries: state.entries.map(({ id }) => ({ id, total: null })) };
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

  // Saved entries track each actor. The displayed order can combine them into one party turn.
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

  #resetCombat({ dice, order, mode, cadence, method }) {
    return { ...initialInitiative(), dice, order, mode, cadence, method };
  }

  clear() {
    const state = this.#state();
    return (state.entries.length > 0 || state.tile !== null || state.battlefield.length > 0) &&
      this.#save(this.#resetCombat(state), { events: this.endEvents("ended") });
  }
}
