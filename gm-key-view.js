export function bindGmKey(ui) {
  const selector = ui["gm-key-floor-select"];
  const floorNotes = ui["gm-key-floor-notes"];
  const overallNotes = ui["gm-key-overall-notes"];
  const status = ui["gm-key-storage-status"];
  let renderedFloor;

  function showStatus(tab) {
    const hasUnsavedNotes = tab.hasUnsavedNotes;
    status.hidden = !hasUnsavedNotes;
    status.textContent = hasUnsavedNotes
      ? "These notes could not be saved. Unsaved text is available until you reload."
      : "";
  }

  return {
    connect(tab, signal) {
      renderedFloor = undefined;
      selector.replaceChildren(new Option("Follow Map", ""), ...Array.from(tab.floors.values(),
        floor => new Option(floor.name, floor.id)));
      selector.value = tab.selectedFloorId;
      overallNotes.value = tab.readOverallNotes();
      selector.addEventListener("change", () => tab.selectFloor(selector.value), { signal });
      floorNotes.addEventListener("input", () => {
        tab.writeFloorNotes(floorNotes.value);
        showStatus(tab);
      }, { signal });
      overallNotes.addEventListener("input", () => {
        tab.writeOverallNotes(overallNotes.value);
        showStatus(tab);
      }, { signal });
      showStatus(tab);
    },

    update(tab) {
      const { floor, entries } = tab.data;
      if (floor === renderedFloor) return;
      renderedFloor = floor;
      ui["gm-key-floor-notes-label"].textContent = "Floor GM notes · " + floor.name;
      floorNotes.value = tab.readFloorNotes();
      renderGmKey(ui, floor, entries);
      showStatus(tab);
    }
  };
}

function renderGmKey(ui, floor, entries) {
  ui["gm-key-floor"].textContent = floor.name;

  function note(text) {
    const paragraph = document.createElement("p");
    paragraph.className = "gm-key-copy";
    paragraph.textContent = text;
    return paragraph;
  }

  const content = [];
  if (floor.gmNotes?.trim()) content.push(note(floor.gmNotes));
  for (const { tile, markers } of entries) {
    const section = document.createElement("section");
    section.className = "gm-key-entry";
    const heading = document.createElement("h3");
    heading.textContent = `${tile.number}. ${tile.name}`;
    section.append(heading);
    if (tile.gmNotes?.trim()) section.append(note(tile.gmNotes));
    for (const marker of markers) {
      const label = document.createElement("h4");
      label.textContent = marker.name;
      section.append(label, note(marker.gmNotes));
    }
    content.push(section);
  }
  if (!content.length) content.push(note("No GM key entries for this floor."));
  ui["gm-key-entries"].replaceChildren(...content);
}
