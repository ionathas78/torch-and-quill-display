import { marker, markerTypes, trapFields, webURL } from "./adventure.js";

export class MarkerEditor {
  #dialog;
  #onSave;
  #defaultImageFor;
  #imageCheck = 0;
  #checkingDefault = false;
  #fields;
  #tile;
  #markerId;

  constructor(dialog, onSave, defaultImageFor) {
    this.#dialog = dialog;
    this.#onSave = onSave;
    this.#defaultImageFor = defaultImageFor;
    const fields = this.#fields = Object.fromEntries(
      [...dialog.querySelectorAll("[id]")].map(element => [element.id, element])
    );

    fields["marker-image-mode"].addEventListener("change", () => this.#updateImageFields());
    fields["marker-type"].addEventListener("change", () => {
      this.#updateTrapFields();
      this.#checkDefaultImage();
    });
    fields["cancel-marker"].addEventListener("click", () => dialog.close());
    for (const field of [fields["marker-name"], fields["marker-image"]]) {
      field.addEventListener("input", () => field.setCustomValidity(""));
    }
    fields["marker-form"].addEventListener("submit", event => {
      event.preventDefault();
      this.#submit();
    });
  }

  open(tile, values = {}) {
    this.#tile = tile;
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
    fields["trap-state"].value = values.trapState ?? "armed";
    fields["marker-name"].setCustomValidity("");
    fields["marker-image"].setCustomValidity("");
    this.#updateTrapFields();
    this.#checkDefaultImage();
    this.#dialog.showModal();
  }

  #updateTrapFields() {
    const fields = this.#fields;
    fields["trap-fields"].hidden = fields["marker-type"].value !== "trap";
  }

  async #checkDefaultImage() {
    const fields = this.#fields;
    const mode = fields["marker-image-mode"];
    const option = fields["marker-image-default"];
    const url = this.#defaultImageFor(fields["marker-type"].value);
    const check = ++this.#imageCheck;
    option.disabled = true;
    this.#checkingDefault = Boolean(url);
    if (!url && mode.value === "default") mode.value = "none";
    this.#updateImageFields();
    if (!url) return;

    const image = new Image();
    image.src = url;
    const available = await image.decode().then(() => image.naturalWidth > 0, () => false);
    if (check !== this.#imageCheck) return;
    this.#checkingDefault = false;
    option.disabled = !available;
    if (!available && mode.value === "default") mode.value = "none";
    this.#updateImageFields();
  }

  #updateImageFields() {
    const fields = this.#fields;
    const mode = fields["marker-image-mode"].value;
    fields["save-marker"].disabled = mode === "default" && this.#checkingDefault;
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
    this.#dialog.close();
    this.#onSave(this.#tile, this.#markerId, {
      name, type, description, image, useDefaultImage: imageMode === "default",
      ...trapFields({ type, trigger, trapState })
    });
  }
}
