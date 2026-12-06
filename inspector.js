import { characterDescription } from "./actor.js";
import { connectionStateLabel, isPassableConnectionState } from "./connection.js";
import { isEgressMarker, marker, trapFields, trapStates } from "./adventure.js";

export function isLocationMarker(entity) {
  return entity.type === "room" || isEgressMarker(entity.type) ||
    (entity.fixed && ["flag", "pin", "sticker"].includes(entity.type));
}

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
  #characterId;

  constructor(element, { onInspect, onSelect, onEdit, onNoteInput, onNoteBlur,
    onSelectConnector, onSaveConnectorTrap, onConnectorTrapState, onCharacterAction }) {
    this.#onInspect = onInspect;
    const ui = Object.fromEntries(
      [...element.querySelectorAll("[id]")].map(field => [field.id, field])
    );
    this.#ui = ui;

    ui.entity.addEventListener("change", () => onSelect(ui.entity.value));
    ui.connector.addEventListener("change", () => onSelectConnector(ui.connector.value));
    ui["connector-trap-form"].addEventListener("submit", event => {
      event.preventDefault();
      const name = ui["connector-trap-name"].value.trim();
      if (name) onSaveConnectorTrap({ name, trigger: ui["connector-trap-trigger"].value.trim(),
        effect: ui["connector-trap-effect"].value.trim() });
    });
    for (const [id, state] of [["connector-trap-disarm", "disarmed"], ["connector-trap-spring", "sprung"],
      ["connector-trap-rearm", "armed"]]) {
      ui[id].addEventListener("click", () => onConnectorTrapState(state));
    }
    ui["connector-trap-remove"].addEventListener("click", () => onSaveConnectorTrap(null));
    ui["edit-marker"].addEventListener("click", onEdit);
    for (const form of ui["character-stats"].querySelectorAll("form[data-character-action]")) {
      const input = form.querySelector("input");
      form.addEventListener("submit", event => {
        event.preventDefault();
        const action = event.submitter?.value;
        if (!action || !input.reportValidity()) return;
        const changed = onCharacterAction(action, input.valueAsNumber);
        ui["character-stat-feedback"].textContent = changed ? "" : "No change to record.";
        if (changed && form.hasAttribute("data-adjustment")) input.value = "";
      });
    }
    for (const input of ui["character-stats"].querySelectorAll("[data-stat-change]")) {
      input.addEventListener("change", () => {
        if (input.reportValidity() && Number.isSafeInteger(input.valueAsNumber)) {
          onCharacterAction(input.dataset.statChange, input.valueAsNumber);
        }
      });
      input.addEventListener("keydown", event => {
        if (event.key === "Enter" && input.reportValidity()) input.blur();
      });
    }
    const award = ui["monster-xp-award"];
    award.addEventListener("change", () => {
      if (award.reportValidity()) onCharacterAction("setExperienceAward", award.value === "" ? undefined : award.valueAsNumber);
    });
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

  render({ tile, fog, sighted, locationActions, connectorActions, exits, connectors, connector, connectorTrap, entity, entities, occupants, traps, adventureNotes, note, portrait, characterStats }) {
    this.#ui["location-actions"].hidden = !locationActions;
    this.#ui["connector-actions"].hidden = !connectorActions;
    this.#renderLocation(tile, fog, sighted, occupants);
    this.#renderExits(exits);
    this.#renderConnector(connectors, connector, connectorTrap);
    this.#renderTrapNotice(traps);
    this.#renderAdventureNotes(adventureNotes);
    this.#renderTrapDetails(entity);
    this.#renderOccupants(occupants);
    this.#renderMarker(entity, entities, note, portrait);
    this.refreshCharacterStats(entity, characterStats);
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
      const facing = exit.facing ? ` · ${exit.facing}` : "";
      item.textContent = `${exit.kind.replaceAll("-", " ")} to ${exit.destinationName}${facing} · ${state}${blocked}`;
      return item;
    }));
    ui["location-exits"].hidden = !exits.length;
  }

  #renderConnector(connectors, connector, trap) {
    const ui = this.#ui;
    const placeholder = new Option("Choose a connector", "");
    ui.connector.replaceChildren(placeholder, ...connectors.map(group => {
      const destinations = group.exits.map(exit => exit.destinationName).join(", ");
      return new Option(`${group.name} to ${destinations} · ${group.id}`, group.id);
    }));
    ui.connector.value = connector?.id ?? "";
    ui["connector-inspector"].hidden = !connectors.length;
    ui["connector-details"].hidden = !connector;
    const condition = connector ? connectionStateLabel(connector.state) : "";
    const blocked = connector?.exits.every(exit => exit.denied) && isPassableConnectionState(connector.state) ? " · blocked" : "";
    const facing = connector?.facing ? ` · ${connector.facing}` : "";
    ui["connector-state"].textContent = condition + blocked + facing;
    ui["connector-trap-state"].textContent = trap ? trapStates[trap.trapState] : "No trap";
    ui["connector-trap-name"].value = trap?.name ?? "";
    ui["connector-trap-trigger"].value = trap?.trigger ?? "";
    ui["connector-trap-effect"].value = trap?.effect ?? "";
    ui["connector-trap-disarm"].hidden = trap?.trapState !== "armed";
    ui["connector-trap-spring"].hidden = trap?.trapState !== "armed";
    ui["connector-trap-rearm"].hidden = !trap || trap.trapState === "armed";
    ui["connector-trap-remove"].hidden = !trap;
  }

  #renderOccupants(occupants) {
    const ui = this.#ui;
    const list = ui["tile-marker-list"];
    list.replaceChildren();
    ui["tile-markers"].hidden = occupants.length === 0;
    for (const entity of occupants) {
      const item = document.createElement("li");
      if (isLocationMarker(entity)) {
        item.textContent = entity.name;
        if (entity.description) {
          const description = document.createElement("p");
          description.textContent = characterDescription(entity);
          item.append(description);
        }
      } else {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = entity.name;
        button.addEventListener("click", () => this.#onInspect(entity.id));
        item.append(button);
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

  #renderAdventureNotes(noteSources) {
    const ui = this.#ui;
    const notesContainer = ui["adventure-note-entries"];
    notesContainer.replaceChildren();
    for (const noteSource of noteSources) {
      const heading = document.createElement("h5");
      heading.textContent = noteSource.name;
      const text = document.createElement("p");
      text.textContent = noteSource.gmNotes;
      notesContainer.append(heading, text);
    }
    ui["adventure-notes"].hidden = !noteSources.length;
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
    ui.description.textContent = characterDescription(entity);
    ui.description.hidden = !ui.description.textContent;
    ui.notes.value = note;
    showInspectorImage(ui.portrait, portrait.image, portrait.imageAlt);
  }

  refreshCharacterStats(entity, stats) {
    const id = entity?.id;
    const ui = this.#ui;
    ui["character-stats"].hidden = !stats;
    if (this.#characterId !== id) {
      this.#characterId = id;
      ui["character-hp-amount"].value = "";
      ui["character-xp-amount"].value = "";
    }
    ui["character-stat-feedback"].textContent = "";
    if (!stats) return;
    const hasHP = stats.maxHitPoints !== undefined;
    ui["character-max-hp"].value = stats.maxHitPoints ?? "";
    ui["character-current-hp"].value = stats.hitPoints ?? "";
    ui["character-current-hp"].max = stats.maxHitPoints ?? "";
    for (const id of ["character-current-hp", "character-hp-amount", "character-damage", "character-heal"]) {
      ui[id].disabled = !hasHP;
    }
    const monster = entity.type === "monster";
    ui["character-experience"].hidden = monster;
    ui["monster-xp-award-row"].hidden = !monster;
    ui["monster-xp-award"].disabled = !monster || entity.fixed === true;
    ui["monster-xp-award"].value = monster ? entity.xp ?? "" : "";
    ui["character-current-xp"].value = stats.experiencePoints;
    ui["character-initiative-bonus"].value = stats.initiativeBonus;
  }

}
