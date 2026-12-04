function locationName(adventure, tileId) {
  const tile = adventure.tiles.get(tileId);
  if (!tile) return "an unknown location";
  const floor = adventure.floors.get(tile.floorId);
  return floor ? `${tile.name} (${floor.name})` : tile.name;
}

export function formatSessionRecap(adventure, actions) {
  if (!actions.length) return "";
  const timeline = actions.map((action, index) => {
    const name = action.name || "Party";
    let text;
    if (action.type === "reveal-tile") text = `Revealed ${locationName(adventure, action.tile)}.`;
    else if (action.type === "exit-dungeon") text = `${name} exited at ${locationName(adventure, action.tile)}.`;
    else {
      const verb = action.type === "traverse-stairs" ? "took the stairs"
        : action.type === "resolve-trap" ? "was teleported by a trap"
        : action.type === "teleport" ? "teleported" : "moved";
      const origin = action.origins?.map(id => locationName(adventure, id)).join(" and ") ??
        locationName(adventure, action.from ?? action.tile);
      text = `${name} ${verb} from ${origin} to ${locationName(adventure, action.to)}.`;
    }
    return `${index + 1}. ${text}`;
  });
  return [`${adventure.title} — Session Log`, "", ...timeline].join("\n");
}

export function bindSessionRecap(ui, getRecap) {
  const dialog = ui["session-recap"];
  const text = ui["recap-text"];
  const status = ui["recap-status"];

  ui["open-recap"].addEventListener("click", () => {
    const recap = getRecap();
    if (!recap) return;
    text.value = formatSessionRecap(recap.adventure, recap.actions);
    text.hidden = !text.value;
    ui["recap-empty"].hidden = Boolean(text.value);
    ui["copy-recap"].hidden = !text.value;
    status.textContent = "";
    dialog.showModal();
  });

  ui["copy-recap"].addEventListener("click", async () => {
    const recap = text.value;
    try {
      await navigator.clipboard.writeText(recap);
      if (dialog.open && text.value === recap) status.textContent = "Session log copied.";
    } catch {
      if (!dialog.open || text.value !== recap) return;
      text.focus();
      text.select();
      status.textContent = "Session log selected. Use your device’s Copy command.";
    }
  });
}
