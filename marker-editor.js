import { allowsEventTarget, eventFields, validEventFields } from "./event-data.js";
import { marker, markerTypes, trapFields, webURL } from "./adventure.js";

export class MarkerEditor {
  #dialog;
  #onSave;
  #defaultImageFor;
  #eventOptions;
  #defaultImageCheckId = 0;
  #checkingDefaultImage = false;
  #fields;
  #tileId;
  #markerId;

  constructor(dialog, onSave, defaultImageFor, eventOptions) {
    this.#dialog = dialog;
    this.#onSave = onSave;
    this.#defaultImageFor = defaultImageFor;
    this.#eventOptions = eventOptions;
    const fields = this.#fields = Object.fromEntries(
      [...dialog.querySelectorAll("[id]")].map(element => [element.id, element])
    );

    fields["marker-image-mode"].addEventListener("change", () => this.#updateImageFields());
    fields["marker-type"].addEventListener("change", () => {
      this.#updateTrapFields();
      this.#checkDefaultImage();
    });
    fields["marker-add-investigation"].addEventListener("click", () => this.#addInvestigationCheck().focus());
    fields["cancel-marker"].addEventListener("click", () => dialog.close());
    for (const field of [fields["marker-name"], fields["marker-image"], fields["marker-slides"], fields["marker-dice"]]) {
      field.addEventListener("input", () => field.setCustomValidity(""));
    }
    fields["marker-form"].addEventListener("submit", event => {
      event.preventDefault();
      this.#submit();
    });
  }

  open(tileId, values = {}) {
    this.#tileId = tileId;
    this.#markerId = values.id;
    const fields = this.#fields;
    fields["marker-editor-title"].textContent = this.#markerId ? "Edit marker" : "Add marker";
    fields["save-marker"].textContent = this.#markerId ? "Save changes" : "Add marker";
    const types = values.type === "token" ? ["token", ...markerTypes] : markerTypes;
    fields["marker-type"].replaceChildren(...types.map(type => new Option(marker[type].label, type)));
    fields["marker-type"].value = values.type ?? markerTypes[0];
    fields["marker-name"].value = values.name ?? "";
    fields["marker-description"].value = values.description ?? "";
    fields["marker-image"].value = values.image ?? "";
    fields["marker-image-mode"].value = values.useDefaultImage ? "default" : values.image ? "custom" : "none";
    fields["trap-trigger"].value = values.trigger ?? "";
    fields["marker-discovery"].value = values.discovery ?? "";
    fields["marker-investigation-checks"].replaceChildren();
    for (const check of values.investigation ?? []) this.#addInvestigationCheck(check);
    for (const key of ["loot", "xp", "dice", "disarmDC", "resolutionDC", "effect"]) {
      fields[`marker-${key}`].value = values[key] ?? "";
    }

    const { destinations, events } = this.#eventOptions(tileId, values.id);
    fields["marker-destination"].replaceChildren(new Option("None", ""), ...destinations);
    fields["marker-destination"].value = [...fields["marker-destination"].options].some(option => option.value === values.destination) ? values.destination : "";
    fields["marker-next"].replaceChildren(new Option("None", ""), ...events);
    fields["marker-next"].value = [...fields["marker-next"].options].some(option => option.value === values.next) ? values.next : "";
    fields["marker-slides"].value = values.slides ? JSON.stringify(values.slides, null, 2) : "";
    for (const key of ["slides", "dice"]) fields[`marker-${key}`].setCustomValidity("");
    fields["trap-state"].value = values.trapState ?? "armed";
    fields["marker-name"].setCustomValidity("");
    fields["marker-image"].setCustomValidity("");
    this.#updateTrapFields();
    this.#checkDefaultImage();
    this.#dialog.showModal();
  }

  #updateTrapFields() {
    const fields = this.#fields;
    const type = fields["marker-type"].value;
    fields["marker-destination"].required = type === "teleport";
    const link = fields["marker-next"];
    for (const option of link.options) {
      option.disabled = Boolean(option.value) && !allowsEventTarget(type, option.dataset.eventType);
    }
    if (link.selectedOptions[0]?.disabled) link.value = "";
    for (const [id, visible] of Object.entries({
      "trap-fields": type === "trap",
      "trap-resolution-fields": type === "trap",
      "marker-teleport-fields": ["trap", "teleport"].includes(type),
      "marker-reward-fields": ["monster", "cutscene", "feature"].includes(type),
      "marker-investigation-fields": type === "feature",
      "marker-slides-fields": type === "cutscene",
      "marker-dice-fields": ["trap", "teleport", "monster", "cutscene", "feature"].includes(type)
    })) {
      fields[id].hidden = !visible;
      for (const input of fields[id].querySelectorAll("input, textarea, select")) input.disabled = !visible;
    }
  }

  #addInvestigationCheck(check = {}) {
    const group = document.createElement("fieldset");
    group.dataset.investigationCheck = "";
    const heading = document.createElement("legend");
    heading.textContent = "Skill check";
    group.append(heading);

    for (const [key, title, tag] of [
      ["skill", "Skill", "input"], ["difficulty", "Difficulty (optional)", "input"],
      ["finding", "Finding on success (optional)", "textarea"]
    ]) {
      const label = document.createElement("label");
      label.textContent = title;
      const field = document.createElement(tag);
      field.name = key;
      field.value = check[key] ?? "";
      field.required = key === "skill";
      if (key === "skill") field.placeholder = "Spot, Listen, Empathy…";
      if (key === "difficulty") field.placeholder = "15, Hard, Opposed…";
      if (tag === "textarea") field.rows = 2;
      label.append(field);
      group.append(label);
    }

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove skill check";
    remove.addEventListener("click", () => group.remove());
    group.append(remove);
    this.#fields["marker-investigation-checks"].append(group);
    return group.querySelector('[name="skill"]');
  }

  async #checkDefaultImage() {
    const fields = this.#fields;
    const mode = fields["marker-image-mode"];
    const option = fields["marker-image-default"];
    const url = this.#defaultImageFor(fields["marker-type"].value);
    const imageCheckId = ++this.#defaultImageCheckId;
    option.disabled = true;
    this.#checkingDefaultImage = Boolean(url);
    if (!url && mode.value === "default") mode.value = "none";
    this.#updateImageFields();
    if (!url) return;

    const image = new Image();
    image.src = url;
    const available = await image.decode().then(() => image.naturalWidth > 0, () => false);
    // A slow image check can finish after the GM switches marker types.
    if (imageCheckId !== this.#defaultImageCheckId) return;
    this.#checkingDefaultImage = false;
    option.disabled = !available;
    if (!available && mode.value === "default") mode.value = "none";
    this.#updateImageFields();
  }

  #updateImageFields() {
    const fields = this.#fields;
    const mode = fields["marker-image-mode"].value;
    fields["save-marker"].disabled = mode === "default" && this.#checkingDefaultImage;
    const custom = mode === "custom";
    const input = fields["marker-image"];
    fields["marker-image-fields"].hidden = !custom;
    input.disabled = !custom;
    input.required = custom;
  }

  #submit() {
    const fields = this.#fields;
    const nameField = fields["marker-name"];
    const imageField = fields["marker-image"];
    const name = nameField.value.trim();
    if (!name) {
      nameField.setCustomValidity("Enter a name for this marker.");
      nameField.reportValidity();
      return;
    }

    let image = null;
    const imageMode = fields["marker-image-mode"].value;
    if (imageMode === "default" && fields["marker-image-default"].disabled) return;
    if (imageMode === "custom") {
      try {
        image = webURL(imageField.value.trim()).href;
      } catch (error) {
        imageField.setCustomValidity(error.message);
        imageField.reportValidity();
        return;
      }
    }

    const type = fields["marker-type"].value;
    const description = fields["marker-description"].value.trim();
    const trigger = fields["trap-trigger"].value.trim();
    const trapState = fields["trap-state"].value;
    const markerEventDetails = { type };
    for (const key of ["loot", "dice", "next", "destination", "disarmDC", "resolutionDC", "effect"]) {
      const input = fields[`marker-${key}`];
      if (!input.disabled && input.value.trim()) markerEventDetails[key] = input.value.trim();
    }
    if (!fields["marker-xp"].disabled && fields["marker-xp"].value) markerEventDetails.xp = fields["marker-xp"].valueAsNumber;
    if (type === "feature") {
      const discovery = fields["marker-discovery"].value.trim();
      if (discovery) markerEventDetails.discovery = discovery;
      markerEventDetails.investigation = [...fields["marker-investigation-checks"].children].map(group => {
        const read = key => group.querySelector(`[name="${key}"]`).value.trim();
        const difficulty = read("difficulty");
        const finding = read("finding");
        return { skill: read("skill"), ...(difficulty ? { difficulty } : {}), ...(finding ? { finding } : {}) };
      });
      const blankSkill = [...fields["marker-investigation-checks"].querySelectorAll('[name="skill"]')]
        .find(input => !input.value.trim());
      if (blankSkill) {
        blankSkill.value = "";
        blankSkill.reportValidity();
        return;
      }
    }
    const slides = fields["marker-slides"];
    if (!slides.disabled && slides.value.trim()) {
      try {
        markerEventDetails.slides = JSON.parse(slides.value);
        if (!validEventFields({ type, slides: markerEventDetails.slides })) throw new Error("Invalid slides");
        markerEventDetails.slides = markerEventDetails.slides.map(slide => ({
          ...slide, ...(slide.image ? { image: webURL(slide.image).href } : {})
        }));
      } catch {
        slides.setCustomValidity("Use a JSON array of slides with text or an HTTP(S) image URL.");
        slides.reportValidity();
        return;
      }
    }
    if (type === "teleport" && !markerEventDetails.destination) {
      fields["marker-destination"].reportValidity();
      return;
    }
    if (!validEventFields(markerEventDetails)) {
      fields["marker-dice"].setCustomValidity("Use dice notation such as 2d6+3.");
      fields["marker-dice"].reportValidity();
      return;
    }
    this.#dialog.close();
    this.#onSave(this.#tileId, this.#markerId, {
      name, type, description, image, useDefaultImage: imageMode === "default", eventFieldsEdited: true,
      ...eventFields(markerEventDetails), ...trapFields({ type, trigger, trapState })
    });
  }
}
