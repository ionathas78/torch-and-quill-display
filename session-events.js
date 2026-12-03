const stateFields = {
  "change-connection": "connectionStates",
  "bash-connection": "connectionStates",
  "change-connection-trap": "connectionTraps",
  "resolve-trap": "trapResolutions",
  "character-stats": "characterStats"
};

const actionEvents = {
  "toggle-flag": "featureActivated",
  "discover-secret": "secretDiscovered",
  "change-connection": "connectionChanged",
  "bash-connection": "connectionChanged",
  "change-connection-trap": "connectorTrapChanged",
  "resolve-trap": "trapResolved",
  "add-marker": "markerAdded",
  "edit-marker": "markerEdited",
  "remove-marker": "markerRemoved",
  "rejoin-party": "partyMemberJoined",
  "detach-pc": "partyMemberDetached",
  "character-stats": "characterStatsChanged",
  "exit-dungeon": "adventureExited",
  "edit-note": "noteChanged",
  "reset-notes": "notesReset",
  "restore-fog": "fogRestored",
  "clear-markers": "markersCleared",
  "restart-adventure": "adventureRestarted"
};

export function committedEvents(action, changes, locationEvents) {
  const events = locationEvents.map(({ type, ...detail }) => ({
    ...detail, type: type === "leave" ? "locationLeave" : "locationArrive", action
  }));
  const emit = (type, detail = {}) => events.push({ type, action, ...detail });
  const change = field => changes.find(change => change.field === field);
  const revealed = change("revealed");
  if (revealed) {
    const before = new Set(revealed.before);
    const after = new Set(revealed.after);
    for (const tile of after) if (!before.has(tile)) emit("tileRevealed", { tile });
    for (const tile of before) if (!after.has(tile)) emit("tileConcealed", { tile });
  }
  for (const { id, before, after } of changes.filter(change => change.field === "flags")) {
    emit("flagChanged", { flag: id, before, after });
  }
  const initiative = change("initiative");
  if (initiative) {
    const before = new Set(initiative.before.entries.map(({ id }) => id));
    const after = new Set(initiative.after.entries.map(({ id }) => id));
    const added = [...after].filter(id => !before.has(id));
    const removed = [...before].filter(id => !after.has(id));
    if (added.length || removed.length) emit("combatRosterChanged", { added, removed });
    emit("initiativeChanged");
  }
  const state = change(stateFields[action.type]);
  const eventType = actionEvents[action.type];
  if (eventType) emit(eventType, state ? { before: state.before, after: state.after } : {});
  if (action.type === "add-marker" && change("partyMembership")) {
    emit("partyMemberJoined", { marker: action.marker, party: change("partyMembership").after });
  }
  if (action.type === "complete-event") {
    emit(action.category === "monster" ? "monsterDefeated" : "cutsceneFinished");
  }
  if (["complete-event", "claim-feature-loot"].includes(action.type)) {
    const award = change("awards")?.after.at(-1);
    if (award) emit("rewardGranted", { award });
  }
  return events;
}
