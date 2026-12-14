import { trapFields } from "./adventure.js";

const combatantTypes = new Set(["party", "pc", "npc", "monster"]);

// A single connector can supply several destinations but has one set of door controls.
export function groupConnectors(exits) {
  const groups = new Map();
  for (const exit of exits) {
    if (!groups.has(exit.id)) groups.set(exit.id, { ...exit, exits: [] });
    groups.get(exit.id).exits.push(exit);
  }
  return [...groups.values()];
}

// Build commands from the active session. The view opens dialogs and refreshes the interface.
export function createGmCommands(getContext, view) {
  function markerActions(session, entity) {
    const commands = actionsForMarker(session, entity);
    if (!["feature", "monster", "cutscene"].includes(entity.type) && entity.next) {
      const scene = view.linkedCutscene(entity);
      if (scene) commands.push({ label: `Play ${scene.name}`, run: () => view.playLinkedCutscene(entity.id) });
    }
    return ["party", "pc"].includes(entity.type) ? commands : commands.map(command => ({
      ...command, run: command.readOnly ? command.run : () => view.interactWithMarker(entity.id, command.run)
    }));
  }

  function actionsForMarker(session, entity) {
    if (entity.type === "feature") {
      return [{ label: "Investigate", run: () => view.openInvestigation(entity.id) }];
    }
    if (entity.type === "pc") {
      const parties = session.partiesToRejoin(entity.id);
      return parties.map(party => ({
        label: parties.length === 1 ? "Rejoin Party" : `Rejoin ${party.name}`,
        run() {
          if (!session.actor(party.id)?.rejoinMember?.(session.actor(entity.id))) return;
          view.cancelMoveFor(entity.id);
          view.selectLocation(session.positionOf(party.id), party.id);
          view.finishSessionCommand(`${entity.name} rejoined ${party.name}`);
        }
      }));
    }

    if (entity.type === "party" && !entity.fixed) {
      const commands = session.actor(entity.id).members.map(pc => ({
        label: `Detach ${pc.name}`,
        run() {
          if (!session.actor(entity.id)?.detachMember?.(pc.id)) return;
          view.setMoving(undefined);
          view.selectLocation(session.positionOf(pc.id), pc.id);
          view.finishSessionCommand(`${pc.name} detached from ${entity.name}`);
        }
      }));
      if (commands.length) commands.push({
        label: "Clear Party Roster",
        run() {
          if (!session.clearPartyRoster(entity.id)) return;
          view.selectLocation(session.positionOf(entity.id), entity.id);
          view.finishSessionCommand("Party roster cleared");
        }
      });
      const characterLabel = view.characterRollerLabel(entity.id);
      if (characterLabel) commands.push({ label: characterLabel, run: () => view.openCharacterRoller(entity.id) });
      return commands;
    }

    if (entity.type === "monster" && !entity.fixed) {
      return [{ label: "Defeat Monster", run: () => view.openRewardEvent(entity) }];
    }
    if (entity.type === "cutscene" && !entity.fixed) {
      return [{ label: "Play cutscene", run: () => view.openRewardEvent(entity) }];
    }
    if (entity.type === "teleport") {
      return [{ label: "Activate teleport", run: () => view.openTeleport(session.positionOf(entity.id), entity) }];
    }
    if (entity.type === "trap") {
      const state = trapFields(entity).trapState;
      if (state === "armed") {
        return [
          { label: "Disarm", run: () => view.openTrap(entity, true) },
          { label: "Trigger Trap", run: () => view.openTrap(entity, false) }
        ];
      }
      if (state === "sprung" && entity.effect) {
        return [{ label: "Show Effect", readOnly: true, run: () => view.showTrapEffect(entity) }];
      }
    }
    return [];
  }

  function markerInspector(entity) {
    const { session, playerView } = getContext();
    if (playerView || !entity || !session?.isExplored(session.positionOf(entity.id))) return [];
    const commands = markerActions(session, entity);
    if (combatantTypes.has(entity.type)) {
      commands.unshift({ label: "Start combat with actor", run: () => view.startCombatWith(entity.id) });
    }
    return commands;
  }

  function markerMenu(session, tileId, entity) {
    const commands = [
      { label: `Inspect ${entity.name}`, run: () => view.inspectMarker(tileId, entity.id) },
      ...markerActions(session, entity).map(({ label, run }) => ({ label: `${label} · ${entity.name}`, run }))
    ];
    if (!entity.fixed) {
      commands.push(
        { label: `Move ${entity.name}`, run() {
          view.selectLocation(tileId, entity.id);
          view.setMoving(entity.id);
        } },
        { label: `Remove ${entity.name}`, run: () => view.removeMarker(entity.id, tileId) }
      );
    }
    return commands;
  }

  function connectorActions(session, adventure, source, connector, travelerCount) {
    const commands = [];
    const label = `${connector.name} · ${connector.id}`;
    const sourceFloorId = adventure.tiles.get(source).floorId;
    for (const exit of connector.exits) {
      if (!travelerCount || adventure.tiles.get(exit.destination).floorId !== sourceFloorId) continue;
      commands.push({ label: `Travel through ${label} to ${exit.destinationName}`, run() {
        const travel = session.tile(exit.destination).travelThrough(session.travelActorsAt(source), connector.id);
        if (!travel.ok) {
          view.showStatus(travel.reason);
          return;
        }
        view.showArrival(travel.events);
        view.finishSessionCommand("Party and PCs traveled");
      } });
    }
    if (connector.bashOutcomes.length) {
      commands.push({ label: `Bash ${label}`, run: () => view.bashDoor(source, connector, label) });
    }
    for (const { next, label: action } of connector.actions) {
      commands.push({ label: `${action} ${label}`, run() {
        if (!session.changeConnection(source, connector.id, next)) return;
        view.refreshConnection(source, connector.id);
        view.finishSessionCommand("Connection updated");
      } });
    }
    return commands;
  }

  function connectorMenu(source, connector) {
    const { session, adventure, playerView } = getContext();
    if (playerView || !connector || !session?.isExplored(source)) return [];
    return connectorActions(session, adventure, source, connector, session.travelersAt(source).length);
  }

  function tileMenu(tileId, { clickedMarkerId, connectorId } = {}) {
    const { session, adventure, playerView, showWholeMap } = getContext();
    const location = session?.tile(tileId);
    if (playerView || !location || (location.visibility === "hidden" && !showWholeMap)) return undefined;
    const explored = location.visibility === "explored";
    const connectors = explored ? groupConnectors(location.connections()) : [];
    if (connectorId) {
      const connector = connectors.find(group => group.id === connectorId);
      const commands = connectorMenu(tileId, connector);
      return commands.length ? { title: `${connector.name} · ${connector.id}`, commands } : undefined;
    }

    const title = location.visibility === "shadow" && !showWholeMap ? "Fog" : adventure.tiles.get(tileId).name;
    const commands = [
      { category: "Location", label: "Add marker", run: () => view.openMarkerEditor(tileId) },
      { category: "Location", label: explored ? "Conceal tile" : "Reveal tile", run: () => view.changeExploration(tileId, !explored) }
    ];
    // Fog and sighted tiles offer only marker placement and reveal.
    if (!explored) return { title, commands };

    commands.push({ category: "Encounters", label: "Start combat here", run: () => view.startCombat(location) });
    if (session.canExit(tileId)) commands.push({ category: "Travel", label: "Exit", run: () => view.exitDungeon(tileId) });

    const stairs = session.stairDestinations(tileId);
    for (const route of stairs) {
      const direction = route.direction === "up" ? "Up" : "Down";
      const destination = stairs.length > 1 ? ` · ${route.floor} · ${adventure.tiles.get(route.tile).name}` : "";
      const via = route.connector ? ` · ${route.connector}` : "";
      commands.push({ category: "Travel", label: `Go ${direction} Stairs${destination}${via}`, run: () => view.useStairs(tileId, route.tile, route.connector) });
    }

    const travelerCount = session.travelersAt(tileId).length;
    for (const connector of connectors) {
      if (view.inspectConnector) commands.push({
        category: "Doors and passages",
        label: `Inspect ${connector.name} to ${connector.exits.map(exit => exit.destinationName).join(", ")}`,
        run: () => view.inspectConnector(tileId, connector.id)
      });
      commands.push(...connectorActions(session, adventure, tileId, connector, travelerCount)
        .map(command => ({ ...command, category: "Doors and passages" })));
    }
    commands.push({ category: "Encounters", label: "Check for wandering monsters", run: () => view.openWanderingCheck(tileId) });
    const markers = session.markers();
    for (const entity of markers) {
      if (!entity.fixed && session.positionOf(entity.id) !== tileId) {
        commands.push({ category: "Move here", label: `Move ${entity.name} here`, run: () => view.moveHere(entity.id, tileId) });
      }
    }
    if (travelerCount) commands.push({ category: "Travel", label: "Teleport party and PCs", run: () => view.openTeleport(tileId) });

    for (const { flag, label } of location.featureActions()) {
      commands.push({ category: "Location", label, run() {
        if (location.activateFeature(flag)) view.finishSessionCommand(`${label} · Saved on this device`);
        view.selectLocation(tileId, undefined);
      } });
    }
    for (const connector of session.discoverableConnectionsAt(tileId)) {
      const { secret } = connector;
      const kind = secret.path.length === 2 ? connector.kind : "passage";
      commands.push({ category: "Doors and passages", label: `Reveal secret ${kind} · ${secret.name}`, run() {
        if (session.discoverConnection(tileId, connector.id)) view.finishSessionCommand(`Secret ${kind} revealed`);
        view.selectLocation(tileId, undefined);
      } });
    }
    for (const entity of markers) {
      if (session.positionOf(entity.id) !== tileId || (clickedMarkerId && clickedMarkerId !== entity.id)) continue;
      commands.push(...markerMenu(session, tileId, entity).map(command => ({ ...command, category: "Entities here" })));
    }
    return { title, commands };
  }

  return { markerInspector, connectorMenu, tileMenu };
}
