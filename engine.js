const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map(element => [element.id, element])
);
const tools = [...document.querySelectorAll("[data-mode]")];
const defaultManifest = "./adventures/lantern-keep/adventure.json";
const marker = { token: "●", flag: "⚑", pin: "◆" };
const hints = {
  inspect: "Select a marker to read its field notes. Fog stays in place.",
  reveal: "Select a floor cell to reveal it.",
  conceal: "Select a floor cell to put it back under fog.",
  move: "Select a marker, then an unoccupied floor cell."
};

let adventure;
let state;
let storageKey;
let selectedId;
let movingId;
let mode = "inspect";
let history = [];
let cells = [];
let pendingLoad;

function webURL(input, base) {
  const url = new URL(input, base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS URL without embedded credentials.");
  }
  return url;
}

function positionKey(position) {
  return position.join(",");
}

function floorAt(rows, position) {
  return Array.isArray(position) && position.length === 2 &&
    position.every(Number.isInteger) && rows[position[1]]?.[position[0]] === ".";
}

function readAdventure(data, url) {
  const rows = data?.map?.rows;
  const revealed = data?.map?.revealed ?? [];
  const entities = data?.entities ?? [];
  if (data?.version !== 1 || typeof data.id !== "string" || !data.id.trim() ||
      typeof data.title !== "string" || !data.title.trim() ||
      !Array.isArray(rows) || !rows.length || rows.length > 50 ||
      typeof rows[0] !== "string" || rows[0].length > 50 ||
      !rows.every(row => typeof row === "string" && row.length === rows[0].length && /^[#.]+$/.test(row)) ||
      !Array.isArray(revealed) || !revealed.every(position => floorAt(rows, position)) ||
      !Array.isArray(entities)) {
    throw new Error("Invalid version 1 adventure manifest.");
  }

  const ids = new Set();
  const occupied = new Set();
  const parsedEntities = entities.map(entity => {
    if (!entity || typeof entity.id !== "string" || !entity.id.trim() || ids.has(entity.id) ||
        typeof entity.name !== "string" || !entity.name.trim() ||
        typeof entity.description !== "string" || !Object.hasOwn(marker, entity.type) ||
        !floorAt(rows, entity.position) || occupied.has(positionKey(entity.position)) ||
        (entity.image !== undefined && typeof entity.image !== "string")) {
      throw new Error("Invalid or overlapping map entity.");
    }
    ids.add(entity.id);
    occupied.add(positionKey(entity.position));
    return { ...entity, image: entity.image ? webURL(entity.image, url).href : null };
  });
  return { id: data.id, title: data.title, rows, revealed, entities: parsedEntities };
}

function initialState() {
  return {
    revealed: [...new Set(adventure.revealed.map(positionKey))],
    positions: Object.fromEntries(adventure.entities.map(entity => [entity.id, entity.position])),
    notes: Object.create(null)
  };
}

function restoreState() {
  const fresh = initialState();
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(storageKey));
  } catch {
    return fresh;
  }
  if (!saved) return fresh;
  if (Array.isArray(saved.revealed)) {
    fresh.revealed = [...new Set(saved.revealed.filter(key =>
      typeof key === "string" && /^\d+,\d+$/.test(key) &&
      floorAt(adventure.rows, key.split(",").map(Number))
    ))];
  }
  const occupied = new Set();
  for (const entity of adventure.entities) {
    const position = saved.positions?.[entity.id];
    if (floorAt(adventure.rows, position) && !occupied.has(positionKey(position))) {
      fresh.positions[entity.id] = position;
      occupied.add(positionKey(position));
    }
    const note = saved.notes?.[entity.id];
    if (typeof note === "string") fresh.notes[entity.id] = note;
  }
  const positions = Object.values(fresh.positions).map(positionKey);
  if (new Set(positions).size !== positions.length) fresh.positions = initialState().positions;
  return fresh;
}

function saveState(message = "Saved on this device") {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    ui.status.textContent = message;
  } catch {
    ui.status.textContent = "Browser storage unavailable. Changes are held in this tab.";
  }
  ui.undo.disabled = history.length === 0;
}

function recordChange() {
  history.push(structuredClone(state));
  if (history.length > 100) history.shift();
}

function updateMap() {
  const revealed = new Set(state.revealed);
  const entitiesByPosition = new Map(adventure.entities.map(entity =>
    [positionKey(state.positions[entity.id]), entity]
  ));
  for (const { button, position, isFloor } of cells) {
    const key = positionKey(position);
    const entity = entitiesByPosition.get(key);
    const fog = !revealed.has(key);
    button.className = `cell ${isFloor ? "floor" : "wall"}${fog && isFloor ? " fog" : ""}${entity && entity.id === (movingId ?? selectedId) ? " active" : ""}`;
    button.setAttribute("aria-label", [
      `${position[0] + 1}, ${position[1] + 1}`,
      isFloor ? (fog ? "Concealed floor" : "Revealed floor") : "Wall",
      entity?.name
    ].filter(Boolean).join(" · "));
    if (!entity) {
      button.textContent = "";
      continue;
    }
    const badge = document.createElement("span");
    badge.className = `marker ${entity.type}`;
    badge.textContent = marker[entity.type];
    badge.setAttribute("aria-hidden", "true");
    button.replaceChildren(badge);
  }
}

function updateDetails() {
  const entity = adventure.entities.find(item => item.id === selectedId);
  ui.entity.disabled = !entity;
  ui.notes.disabled = !entity;
  ui.entity.value = entity?.id ?? "";
  ui.description.textContent = entity?.description ?? "This adventure has no map entities.";
  ui.notes.value = entity ? state.notes[entity.id] ?? "" : "";
  ui.portrait.hidden = !entity?.image;
  if (entity?.image) {
    ui.portrait.alt = entity.imageAlt || entity.name;
    ui.portrait.src = entity.image;
  } else {
    ui.portrait.removeAttribute("src");
  }
}

function setMode(next) {
  mode = next;
  movingId = null;
  ui.hint.textContent = hints[mode];
  for (const button of tools) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  updateMap();
}

function actOnCell(position) {
  const key = positionKey(position);
  const entity = adventure.entities.find(item => positionKey(state.positions[item.id]) === key);
  if (mode === "inspect") {
    if (entity) {
      selectedId = entity.id;
      updateDetails();
      updateMap();
    } else {
      ui.status.textContent = `Floor cell ${position[0] + 1}, ${position[1] + 1} · ${state.revealed.includes(key) ? "revealed" : "concealed"}`;
    }
    return;
  }
  if (mode === "move" && entity) {
    selectedId = movingId = entity.id;
    ui.hint.textContent = `Moving ${entity.name}. Select an unoccupied floor cell.`;
    updateDetails();
    updateMap();
    return;
  }
  if (mode === "move") {
    if (!movingId) return;
    recordChange();
    state.positions[movingId] = position;
    movingId = null;
    ui.hint.textContent = hints.move;
  } else {
    const revealed = state.revealed.includes(key);
    if (revealed === (mode === "reveal")) return;
    recordChange();
    state.revealed = revealed ? state.revealed.filter(cell => cell !== key) : [...state.revealed, key];
  }
  saveState();
  updateMap();
}

function buildMap() {
  const fragment = document.createDocumentFragment();
  ui.map.style.setProperty("--columns", adventure.rows[0].length);
  cells = adventure.rows.flatMap((row, y) => [...row].map((tile, x) => {
    const position = [x, y];
    const isFloor = tile === ".";
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = !isFloor;
    if (isFloor) button.addEventListener("click", () => actOnCell(position));
    fragment.append(button);
    return { button, position, isFloor };
  }));
  ui.map.replaceChildren(fragment);
}

async function loadAdventure(input) {
  pendingLoad?.abort();
  const request = new AbortController();
  pendingLoad = request;
  ui.status.textContent = "Loading adventure…";
  try {
    const url = webURL(input, document.baseURI);
    const response = await fetch(url, { signal: request.signal });
    if (!response.ok) throw new Error(`Manifest request failed (HTTP ${response.status}).`);
    const manifestURL = webURL(response.url, url);
    manifestURL.hash = "";
    const next = readAdventure(await response.json(), manifestURL);
    if (request.signal.aborted) return;

    adventure = next;
    storageKey = `torch-and-quill:v1:${JSON.stringify([manifestURL.href, adventure.id])}`;
    state = restoreState();
    history = [];
    selectedId = adventure.entities[0]?.id;
    ui.title.textContent = adventure.title;
    ui.entity.replaceChildren(...adventure.entities.map(entity => new Option(entity.name, entity.id)));
    buildMap();
    setMode("inspect");
    updateDetails();
    ui.workspace.hidden = false;
    ui.undo.disabled = true;
    ui.status.textContent = "Adventure ready";
  } catch (error) {
    if (request.signal.aborted) return;
    if (!adventure) ui.title.textContent = "Open an adventure";
    ui.status.textContent = error instanceof TypeError
      ? "Could not fetch the manifest. Check the URL and cross-origin access."
      : error.message;
  }
}

ui.loader.addEventListener("submit", event => {
  event.preventDefault();
  loadAdventure(ui.source.value.trim());
});
for (const tool of tools) tool.addEventListener("click", () => setMode(tool.dataset.mode));
ui.entity.addEventListener("change", () => {
  selectedId = ui.entity.value;
  if (mode === "move") {
    movingId = selectedId;
    ui.hint.textContent = "Select an unoccupied floor cell.";
  }
  updateMap();
  updateDetails();
});
ui.portrait.addEventListener("error", () => { ui.portrait.hidden = true; });

let notesEditing = false;
ui.notes.addEventListener("blur", () => { notesEditing = false; });
ui.notes.addEventListener("input", () => {
  if (!selectedId || ui.notes.value === state.notes[selectedId]) return;
  if (!notesEditing) recordChange();
  notesEditing = true;
  state.notes[selectedId] = ui.notes.value;
  saveState();
});
ui.undo.addEventListener("click", () => {
  if (!history.length) return;
  state = history.pop();
  setMode(mode);
  updateDetails();
  saveState("Change undone");
});
ui.reset.addEventListener("click", () => {
  if (!confirm("Reset fog, marker positions, and GM notes for this adventure?")) return;
  recordChange();
  state = initialState();
  setMode(mode);
  updateDetails();
  saveState("Session reset");
});

const requestedManifest = new URLSearchParams(location.search).get("adventure")?.trim();
ui.source.value = requestedManifest || defaultManifest;
loadAdventure(ui.source.value);
