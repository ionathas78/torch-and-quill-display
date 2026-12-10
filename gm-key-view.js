export class GmKeyView {
  #elements;
  #renderedFloorId;

  constructor(ui) {
    this.#elements = {
      floorSelect: ui["gm-key-floor-select"],
      floorNotesInput: ui["gm-key-floor-notes"],
      floorNotesLabel: ui["gm-key-floor-notes-label"],
      overallNotesInput: ui["gm-key-overall-notes"],
      storageStatus: ui["gm-key-storage-status"],
      floorHeading: ui["gm-key-floor"],
      keyEntries: ui["gm-key-entries"]
    };
  }

  connect(tab, signal) {
    this.#renderedFloorId = undefined;
    const { floorSelect, floorNotesInput, overallNotesInput } = this.#elements;
    const floorOptions = tab.floorOptions.map(({ id, name }) => new Option(name, id));
    floorSelect.replaceChildren(new Option("Follow Map", ""), ...floorOptions);
    floorSelect.value = tab.selectedFloorId;
    overallNotesInput.value = tab.readOverallNotes();
    floorSelect.addEventListener("change", () => tab.selectFloor(floorSelect.value), { signal });
    floorNotesInput.addEventListener("input", () => {
      tab.writeFloorNotes(floorNotesInput.value);
      this.#updateStorageStatus(tab);
    }, { signal });
    overallNotesInput.addEventListener("input", () => {
      tab.writeOverallNotes(overallNotesInput.value);
      this.#updateStorageStatus(tab);
    }, { signal });
    this.#updateStorageStatus(tab);
  }

  update(tab) {
    const { floorSelect, floorNotesInput, floorNotesLabel } = this.#elements;
    floorSelect.value = tab.selectedFloorId;
    const { floor, keyedLocations } = tab.data;

    // Keep the cursor and selection in the notes field on same-floor refreshes.
    if (floor.id === this.#renderedFloorId) return;
    this.#renderedFloorId = floor.id;
    floorNotesLabel.textContent = "Floor GM notes · " + floor.name;
    floorNotesInput.value = tab.readFloorNotes();
    this.#renderKey(floor, keyedLocations);
    this.#updateStorageStatus(tab);
  }

  #updateStorageStatus(tab) {
    const { storageStatus } = this.#elements;
    const { hasUnsavedNotes } = tab;
    storageStatus.hidden = !hasUnsavedNotes;
    storageStatus.textContent = hasUnsavedNotes
      ? "These notes could not be saved. Unsaved text is available until you reload."
      : "";
  }

  #renderKey(floor, keyedLocations) {
    const { floorHeading, keyEntries } = this.#elements;
    floorHeading.textContent = floor.name;

    const keyElements = [];
    if (floor.gmNotes?.trim()) keyElements.push(this.#createNoteParagraph(floor.gmNotes));
    for (const { tile, markers } of keyedLocations) {
      const section = document.createElement("section");
      section.className = "gm-key-entry";
      const locationHeading = document.createElement("h3");
      locationHeading.textContent = `${tile.number}. ${tile.name}`;
      section.append(locationHeading);
      if (tile.gmNotes?.trim()) section.append(this.#createNoteParagraph(tile.gmNotes));
      for (const marker of markers) {
        const markerHeading = document.createElement("h4");
        markerHeading.textContent = marker.name;
        section.append(markerHeading, this.#createNoteParagraph(marker.gmNotes));
      }
      keyElements.push(section);
    }
    if (!keyElements.length) {
      keyElements.push(this.#createNoteParagraph("No GM key entries for this floor."));
    }
    keyEntries.replaceChildren(...keyElements);
  }

  #createNoteParagraph(text) {
    const paragraph = document.createElement("p");
    paragraph.className = "gm-key-copy";
    paragraph.textContent = text;
    return paragraph;
  }
}
