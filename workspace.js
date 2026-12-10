// Workspace state belongs to the live Session and stays outside adventure saves and history.
export class WorkspaceTab extends EventTarget {
  #read;

  constructor(id, read, { gmOnly = true, state = {} } = {}) {
    super();
    this.id = id;
    this.gmOnly = gmOnly;
    this.state = state;
    this.#read = read;
  }

  get data() {
    return this.#read(this.state);
  }

  refresh() {
    this.dispatchEvent(new Event("refresh"));
  }
}

export class WorkspaceTabs extends EventTarget {
  #tabs;
  #active;
  #playerView = false;

  constructor(tabs) {
    super();
    this.#tabs = new Map(tabs.map(tab => [tab.id, tab]));
    this.#active = this.get("map");
  }

  get active() {
    return this.#active;
  }

  get playerView() {
    return this.#playerView;
  }

  get(id) {
    return this.#tabs.get(id);
  }

  *[Symbol.iterator]() {
    yield* this.#tabs.values();
  }

  activate(id, { focus = false } = {}) {
    const tab = this.get(id);
    if (!tab || (this.#playerView && tab.gmOnly)) return false;
    if (tab !== this.#active || focus) {
      this.#active = tab;
      this.dispatchEvent(new CustomEvent("activate", { detail: { focus } }));
      tab.refresh();
    }
    return true;
  }

  setPlayerView(enabled) {
    this.#playerView = enabled;
    if (enabled && this.active.gmOnly) this.activate("map", { focus: true });
    else this.active.refresh();
  }
}

export function createSessionWorkspace(session, adventure, settings) {
  const firstFloor = adventure.floors.values().next().value;
  const workspace = new WorkspaceTabs([
    new WorkspaceTab("map", state => {
      const playerView = workspace.playerView;
      const markersByTile = new Map();
      if (!playerView) {
        for (const marker of session.markers()) {
          const tile = session.positionOf(marker.id);
          if (!markersByTile.has(tile)) markersByTile.set(tile, []);
          markersByTile.get(tile).push(marker);
        }
      }
      return {
        floor: adventure.floors.get(state.activeFloor),
        visibilityFor: id => session.tile(id).visibility,
        iconFor: id => session.actor(id)?.icon,
        markersByTile,
        selectedTile: state.selectedTile,
        playerView,
        revealEgress: workspace.get("settings").state.revealEgress
      };
    }, { gmOnly: false, state: { activeFloor: firstFloor.id, selectedTile: firstFloor.ingress } }),
    new WorkspaceTab("gm-key", state => {
      const floor = adventure.floors.get(state.floorId || workspace.get("map").state.activeFloor);
      const markersByTile = new Map();
      for (const marker of adventure.entities.values()) {
        if (adventure.tiles.get(marker.tile)?.floorId !== floor.id || !marker.gmNotes?.trim()) continue;
        if (!markersByTile.has(marker.tile)) markersByTile.set(marker.tile, []);
        markersByTile.get(marker.tile).push(marker);
      }
      const entries = floor.tiles
        .map(tile => ({ tile, markers: markersByTile.get(tile.id) ?? [] }))
        .filter(({ tile, markers }) => tile.gmNotes?.trim() || markers.length)
        .sort((a, b) => a.tile.number - b.tile.number);
      return { floor, floors: adventure.floors, entries };
    }, { state: { floorId: "" } }),
    new WorkspaceTab("initiative", () => session.initiative),
    new WorkspaceTab("dice", () => {
      const playerView = workspace.playerView;
      const choices = [{ id: "player", name: "Player" }];
      if (!playerView) choices.push({ id: "gm", name: "GM" });
      const actors = session.markers().flatMap(marker => marker.type === "party" ? session.rosterFor(marker.id) : [marker]);
      for (const marker of actors) {
        if (!["pc", "npc", "monster"].includes(marker.type)) continue;
        if (playerView && (marker.type !== "pc" || !session.isExplored(session.positionOf(marker.id)))) continue;
        choices.push({ id: `actor:${marker.id}`, name: marker.name });
      }
      return {
        choices,
        playerView,
        rollUnder: workspace.get("settings").state.goldBoxCharacterCreation === true,
        rolls: session.rolls.map((roll, index) => ({ ...roll, index }))
          .filter(roll => !playerView || roll.hidden === false),
        awards: playerView ? [] : session.awards
      };
    }, { gmOnly: false, state: { drafts: new Map(), latest: new Map() } }),
    new WorkspaceTab("log", () => ({ adventure, actions: session.explorationActions() })),
    new WorkspaceTab("settings", state => state, { state: { ...settings } })
  ]);
  return workspace;
}
