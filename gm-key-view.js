export function bindGmKey(ui, storageKey) {
  const selector = ui["gm-key-floor-select"];
  const floorNotes = ui["gm-key-floor-notes"];
  const overallNotes = ui["gm-key-overall-notes"];
  const status = ui["gm-key-storage-status"];
  const unsaved = new Map();
  let tab;
  let prefix;
  let renderedFloor;

  function read(key) {
    if (unsaved.has(key)) return unsaved.get(key);
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  }

  function showStatus() {
    const keys = [prefix + "overall", prefix + "floor:" + renderedFloor?.id];
    const hasUnsavedNotes = keys.some(key => unsaved.has(key));
    status.hidden = !hasUnsavedNotes;
    status.textContent = hasUnsavedNotes
      ? "These notes could not be saved. Unsaved text is available until you reload."
      : "";
  }

  function save(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      unsaved.delete(key);
    } catch {
      unsaved.set(key, value);
    }
    showStatus();
  }

  return {
    connect(next, signal) {
      tab = next;
      prefix = storageKey() + ":gm-key-notes:";
      renderedFloor = undefined;
      const { floors } = tab.data;
      selector.replaceChildren(new Option("Follow Map", ""), ...Array.from(floors.values(),
        floor => new Option(floor.name, floor.id)));
      selector.value = tab.state.floorId;
      overallNotes.value = read(prefix + "overall");
      selector.addEventListener("change", () => {
        tab.state.floorId = selector.value;
        tab.refresh();
      }, { signal });
      floorNotes.addEventListener("input", () => {
        if (renderedFloor) save(prefix + "floor:" + renderedFloor.id, floorNotes.value);
      }, { signal });
      overallNotes.addEventListener("input", () => save(prefix + "overall", overallNotes.value), { signal });
      showStatus();
    },

    update(current) {
      const { floor, entries } = current.data;
      if (floor === renderedFloor) return;
      renderedFloor = floor;
      ui["gm-key-floor-notes-label"].textContent = "Floor GM notes · " + floor.name;
      floorNotes.value = read(prefix + "floor:" + floor.id);
      renderGmKey(ui, floor, entries);
      showStatus();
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
