import { isEgressMarker } from "./adventure.js";

const zoomStep = 1.25;
const maximumDetailZoom = 2.5;

function fitTileName(label) {
  const fullName = label.title;
  const mapNumber = label.dataset.mapNumber;
  label.textContent = mapNumber ?? fullName;
  if (mapNumber === undefined && label.scrollWidth > label.clientWidth) {
    label.textContent = fullName.split(/[\s-]+/u).map(word => [...word][0]).join("");
  }
}

export class MapView {
  #element;
  #viewport;
  #onSelect;
  #onActions;
  #tileButtons = [];
  #numberedLabels = false;
  #playerView = false;
  #suppressLongPressClick = false;
  #floorSize;
  #detailScale;
  #fit = false;
  #detailZoom = 1;
  #zoomControls;
  #anchorTile;
  #needsCenter = true;
  #layoutFrame;

  constructor(element, { viewport, fitButton, zoomOut, zoomIn, onSelect, onActions }) {
    this.#element = element;
    this.#viewport = viewport;
    this.#zoomControls = { fitButton, zoomOut, zoomIn };
    this.#onSelect = onSelect;
    this.#onActions = onActions;

    const fitLabels = () => this.#fitMapLabels();
    new ResizeObserver(fitLabels).observe(element);
    new ResizeObserver(() => this.#scheduleLayout()).observe(viewport);
    window.addEventListener("resize", fitLabels);
    fitButton.addEventListener("click", () => {
      this.#fit = !this.#fit;
      this.#needsCenter = true;
      this.#scheduleLayout();
    });
    zoomOut.addEventListener("click", () => this.#layoutViewport(1 / zoomStep));
    zoomIn.addEventListener("click", () => this.#layoutViewport(zoomStep));

    // The dialog may open beneath the finger before a long press ends.
    document.addEventListener("pointerdown", () => { this.#suppressLongPressClick = false; }, true);
    document.addEventListener("click", event => {
      if (!this.#suppressLongPressClick || !event.detail) return;
      this.#suppressLongPressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  focusTile(id) {
    this.#tileButtons.find(({ tile }) => tile.id === id)?.button.focus({ preventScroll: true });
  }

  setFloor(floor) {
    this.#numberedLabels = floor.numberedLabels === true;
    for (const { cancelPress } of this.#tileButtons) cancelPress();
    const [floorWidth, floorHeight] = floor.size;
    this.#floorSize = floor.size;
    // Leave enough space for the label and two token badges on narrow tiles.
    const smallestSide = floor.tiles.reduce((side, { bounds: [, , width, height] }) =>
      Math.min(side, width, height), Infinity);
    this.#detailScale = 64 / Math.max(1, smallestSide);
    this.#needsCenter = true;
    const fragment = document.createDocumentFragment();
    this.#element.style.setProperty("--map-ratio", `${floorWidth} / ${floorHeight}`);
    this.#tileButtons = floor.tiles.map(tile => {
      const [x, y, width, height] = tile.bounds;
      const button = document.createElement("button");
      button.type = "button";
      button.style.setProperty("--tile-x", `${100 * x / floorWidth}%`);
      button.style.setProperty("--tile-y", `${100 * y / floorHeight}%`);
      button.style.setProperty("--tile-width", `${100 * width / floorWidth}%`);
      button.style.setProperty("--tile-height", `${100 * height / floorHeight}%`);
      const cancelPress = this.#bindTileActions(button, tile.id);
      fragment.append(button);
      return { button, tile, cancelPress };
    });
    this.#element.replaceChildren(fragment);
  }

  render({ visibilityFor, markersByTile, iconFor, selectedTile, playerView, revealEgress, anchorTile, showWholeMap }) {
    this.#playerView = playerView;
    this.#anchorTile = anchorTile;
    for (const { button, tile } of this.#tileButtons) {
      const visibility = visibilityFor(tile.id);
      const explored = visibility === "explored";
      const inSight = visibility === "sighted";
      const preview = showWholeMap && !playerView && !explored;
      button.hidden = visibility === "hidden" && !preview;
      button.disabled = !explored && !inSight && playerView;
      button.className = `tile ${preview ? `${tile.kind} unexplored` : explored ? tile.kind : inSight ? "sighted" : "shadow"}${tile.id === selectedTile ? " active" : ""}`;
      if (button.hidden) {
        button.textContent = "";
        button.setAttribute("aria-label", "Fog");
        continue;
      }
      const markers = markersByTile.get(tile.id) ?? [];
      const entities = explored ? markers : revealEgress ? markers.filter(entity => isEgressMarker(entity.type)) : [];
      const visible = explored || inSight || preview;
      const label = visible ? tile.name : "Fog";
      const exploration = preview ? ["unexplored"] : inSight ? ["visible, unexplored"] : [];
      button.setAttribute("aria-label", [label, ...exploration, ...entities.map(entity => entity.name)].join(" · "));
      const name = document.createElement("span");
      name.className = "tile-name";
      name.title = label;
      if (visible && this.#numberedLabels && Number.isSafeInteger(tile.number) && tile.number > 0) {
        name.dataset.mapNumber = String(tile.number);
      }
      const badges = document.createElement("span");
      badges.className = "markers";
      for (const entity of entities) {
        const badge = document.createElement("span");
        badge.className = `marker ${entity.type}`;
        badge.dataset.entity = entity.id;
        badge.title = entity.name;
        badge.textContent = iconFor(entity.id);
        badges.append(badge);
      }
      button.replaceChildren(name, badges);
      fitTileName(name);
    }
    this.#scheduleLayout();
  }

  #scheduleLayout() {
    if (this.#layoutFrame !== undefined) return;
    this.#layoutFrame = requestAnimationFrame(() => {
      this.#layoutFrame = undefined;
      this.#layoutViewport();
    });
  }

  #layoutViewport(zoomFactor = 1) {
    const viewport = this.#viewport;
    if (!this.#floorSize || !viewport.clientWidth || !viewport.clientHeight) return;
    const [width, height] = this.#floorSize;
    const fittedScale = Math.min(viewport.clientWidth / width, viewport.clientHeight / height);
    const detailScale = Math.max(fittedScale, this.#detailScale);
    const maximumScale = detailScale * maximumDetailZoom;
    let scale = this.#fit ? fittedScale : detailScale * this.#detailZoom;
    let previousWidth;
    let centerX;
    let centerY;
    if (zoomFactor !== 1) {
      previousWidth = this.#element.offsetWidth;
      centerX = viewport.scrollLeft + Math.min(viewport.clientWidth, previousWidth) / 2;
      centerY = viewport.scrollTop + Math.min(viewport.clientHeight, this.#element.offsetHeight) / 2;
      scale = Math.min(maximumScale, Math.max(fittedScale, scale * zoomFactor));
      this.#fit = scale === fittedScale;
      if (!this.#fit) this.#detailZoom = scale / detailScale;
    }
    scale = Math.max(fittedScale, scale);
    const mapWidth = Math.floor(width * scale);
    this.#element.style.width = `${mapWidth}px`;
    const { fitButton, zoomOut, zoomIn } = this.#zoomControls;
    fitButton.setAttribute("aria-pressed", String(this.#fit));
    zoomOut.disabled = mapWidth <= Math.floor(width * fittedScale);
    zoomIn.disabled = mapWidth >= Math.floor(width * maximumScale);

    if (previousWidth && !this.#needsCenter) {
      const ratio = mapWidth / previousWidth;
      viewport.scrollTo(centerX * ratio - viewport.clientWidth / 2, centerY * ratio - viewport.clientHeight / 2);
    }
    if (!this.#needsCenter) return;
    this.#needsCenter = false;

    const target = this.#tileButtons.find(({ tile, button }) => tile.id === this.#anchorTile && !button.hidden)?.button;
    if (!target) {
      viewport.scrollTo(0, 0);
      return;
    }
    const tile = target.getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    viewport.scrollTo(
      viewport.scrollLeft + tile.left + tile.width / 2 - frame.left - viewport.clientLeft - viewport.clientWidth / 2,
      viewport.scrollTop + tile.top + tile.height / 2 - frame.top - viewport.clientTop - viewport.clientHeight / 2
    );
  }

  #fitMapLabels() {
    for (const { button } of this.#tileButtons) {
      const label = button.querySelector(".tile-name");
      if (label) fitTileName(label);
    }
  }

  #bindTileActions(button, id) {
    let activePointerPress;
    let longPressTimer;
    const clickedMarkerId = event => event.target.closest("[data-entity]")?.dataset.entity;

    function cancelPress() {
      clearTimeout(longPressTimer);
      activePointerPress = undefined;
    }

    button.addEventListener("click", event => {
      this.#onSelect(id, clickedMarkerId(event));
    });
    button.addEventListener("contextmenu", event => {
      if (this.#playerView) return;
      event.preventDefault();
      if (activePointerPress || event.pointerType === "touch") this.#suppressLongPressClick = true;
      cancelPress();
      this.#onActions(id, clickedMarkerId(event));
    });
    button.addEventListener("keydown", event => {
      if (this.#playerView || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
      event.preventDefault();
      this.#onActions(id);
    });
    button.addEventListener("pointerdown", event => {
      if (this.#playerView || event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
      cancelPress();
      activePointerPress = { startX: event.clientX, startY: event.clientY, pointerId: event.pointerId };
      const heldMarkerId = clickedMarkerId(event);
      longPressTimer = setTimeout(() => {
        this.#suppressLongPressClick = true;
        cancelPress();
        this.#onActions(id, heldMarkerId);
      }, 500);
    });
    button.addEventListener("pointermove", event => {
      if (activePointerPress?.pointerId === event.pointerId &&
          Math.hypot(event.clientX - activePointerPress.startX, event.clientY - activePointerPress.startY) > 10) {
        cancelPress();
      }
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      button.addEventListener(type, cancelPress);
    }
    return cancelPress;
  }
}
