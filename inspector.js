import { connectionStateLabel, isPassableConnectionState } from "./connection.js";
import { isEgressMarker, marker, trapFields, trapStates } from "./adventure.js";

function updateImageVisibility(image) {
  image.hidden = !image.complete || image.naturalWidth === 0;
}

function showInspectorImage(element, image, alt) {
  element.alt = image ? alt : "";
  if (!image) {
    element.hidden = true;
    element.removeAttribute("src");
    return;
  }
  if (element.getAttribute("src") !== image) element.src = image;
  updateImageVisibility(element);
}

export class Inspector {
  #ui;
  #onInspect;

  constructor(element, { onInspect, onSelect, onEdit, onNoteInput, onNoteBlur }) {
    this.#onInspect = onInspect;
    const ui = Object.fromEntries(
      [...element.querySelectorAll("[id]")].map(field => [field.id, field])
    );
    this.#ui = ui;

    ui.entity.addEventListener("change", () => onSelect(ui.entity.value));
    ui["edit-marker"].addEventListener("click", onEdit);
    ui.notes.addEventListener("blur", onNoteBlur);
    ui.notes.addEventListener("input", () => onNoteInput(ui.notes.value));
    for (const image of [ui.portrait, ui["location-art"]]) {
      image.addEventListener("load", () => updateImageVisibility(image));
      image.addEventListener("error", () => updateImageVisibility(image));
    }
  }

  focus() {
    this.#ui["detail-title"].focus();
  }

  render({ tile, fog, sighted, exits, entity, entities, occupants, traps, adventureNotes, note, portrait }) {
    this.#renderLocation(tile, fog, sighted, occupants);
    this.#renderExits(exits);
    this.#renderTrapNotice(traps);
    this.#renderAdventureNotes(adventureNotes);
    this.#renderTrapDetails(entity);
    this.#renderOccupants(occupants);
    this.#renderMarker(entity, entities, note, portrait);
  }

  #renderLocation(tile, fog, sighted, occupants) {
    const ui = this.#ui;
    const art = ui["location-art"];
    ui.location.hidden = !tile && !fog;
    ui.location.textContent = tile?.name ?? (fog ? "Fog" : "");
    ui["location-description"].textContent = sighted ? "Visible from a nearby tile. This location has not been explored." : tile?.description ??
      (fog ? "This location has not been explored." : "Select a location on the map.");
    const present = occupants.filter(({ type }) => ["token", "party", "pc", "npc", "monster"].includes(type));
    ui["location-contents"].textContent = present.length ? `Present: ${present.map(({ name }) => name).join(", ")}.` : "";
    ui["location-contents"].hidden = !present.length;
    showInspectorImage(art, tile?.image, tile?.imageAlt || tile?.name);
  }

  #renderExits(exits) {
    const ui = this.#ui;
    ui["location-exit-list"].replaceChildren(...exits.map(exit => {
      const item = document.createElement("li");
      const state = connectionStateLabel(exit.state);
      const blocked = exit.denied && isPassableConnectionState(exit.state) ? " · blocked" : "";
      item.textContent = `${exit.name} to ${exit.destinationName} · ${state}${blocked}`;
      return item;
    }));
    ui["location-exits"].hidden = !exits.length;
  }

  #renderOccupants(occupants) {
    const ui = this.#ui;
    const list = ui["tile-marker-list"];
    list.replaceChildren();
    ui["tile-markers"].hidden = occupants.length === 0;
    for (const entity of occupants) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entity.name;
      button.addEventListener("click", () => this.#onInspect(entity.id));
      item.append(button);
      if (entity.description) {
        const description = document.createElement("p");
        description.textContent = entity.description;
        item.append(description);
      }
      list.append(item);
    }
  }

  #renderTrapNotice(traps) {
    const ui = this.#ui;
    ui["tile-trap-list"].replaceChildren(...traps.map(trap => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = trap.name;
      button.addEventListener("click", () => this.#onInspect(trap.id));
      item.append(button);
      return item;
    }));
    ui["tile-traps"].hidden = !traps.length;
  }

  #renderTrapDetails(entity) {
    const ui = this.#ui;
    const trap = entity?.type === "trap" ? trapFields(entity) : undefined;
    ui["trap-details"].hidden = !trap;
    ui["inspected-trap-state"].textContent = trap ? trapStates[trap.trapState] : "";
    ui["inspected-trigger-row"].hidden = !trap?.trigger;
    ui["inspected-trap-trigger"].textContent = trap?.trigger ?? "";
  }

  #renderAdventureNotes(records) {
    const ui = this.#ui;
    const entries = ui["adventure-note-entries"];
    entries.replaceChildren();
    for (const record of records) {
      const heading = document.createElement("h5");
      heading.textContent = record.name;
      const text = document.createElement("p");
      text.textContent = record.gmNotes;
      entries.append(heading, text);
    }
    ui["adventure-notes"].hidden = !records.length;
  }

  #renderMarker(entity, entities, note, portrait) {
    const ui = this.#ui;
    const options = new Option("Choose a marker", "");
    options.disabled = true;
    ui.entity.replaceChildren(options, ...entities.map(item =>
      new Option(item.name, item.id)
    ));
    ui.entity.disabled = entities.length === 0;
    ui["marker-category"].hidden = !entity;
    ui["marker-category"].textContent = entity?.fixed && entity.type !== "room" && !isEgressMarker(entity.type) ? "Fixed landmark" : entity ? marker[entity.type].label : "";
    ui["edit-marker"].hidden = !entity || Boolean(entity.fixed);
    ui.notes.disabled = !entity;
    ui.entity.value = entity?.id ?? "";
    ui.description.textContent = entity?.description ?? "";
    ui.notes.value = note;
    showInspectorImage(ui.portrait, portrait.image, portrait.imageAlt);
  }
}
