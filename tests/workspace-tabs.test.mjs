import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkspaceTab, WorkspaceTabs } from "../workspace.js";
import { bindWorkspaceTabs } from "../workspace-tabs.js";

test("workspace tabs switch by click or keyboard and retain panel contents", () => {
  const tabIds = ["map", "initiative", "dice", "log", "settings"];
  const panels = tabIds.map(() => ({ hidden: true }));
  let focused;
  const tabs = tabIds.map((id, index) => Object.assign(new EventTarget(), {
    id,
    dataset: { workspaceTab: id },
    attributes: new Map([["aria-controls", String(index)]]),
    getAttribute(name) { return this.attributes.get(name); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    focus() { focused = this.id; }
  }));
  const seen = [];
  const createWorkspace = () => new WorkspaceTabs(tabIds.map(id =>
    new WorkspaceTab(id, () => undefined, { gmOnly: id !== "map" })));
  const initial = createWorkspace();
  const binding = bindWorkspaceTabs({ querySelectorAll: () => tabs }, {
    findPanel: id => panels[Number(id)],
    views: Object.fromEntries(tabIds.map(id => [id, { update: tab => seen.push(tab.id) }]))
  });
  const assertSelected = index => {
    assert.deepEqual(panels.map(panel => panel.hidden), panels.map((_, position) => position !== index));
    assert.deepEqual(tabs.map(tab => tab.tabIndex), tabs.map((_, position) => position === index ? 0 : -1));
    assert.equal(tabs[index].getAttribute("aria-selected"), "true");
  };
  const press = (index, key) => {
    const event = new Event("keydown", { cancelable: true });
    Object.defineProperty(event, "key", { value: key });
    tabs[index].dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };

  binding.connect(initial);
  assertSelected(0);
  tabs[2].dispatchEvent(new Event("click"));
  panels[2].draftRoll = "2d6+3";
  assertSelected(2);
  press(2, "End");
  assertSelected(4);
  assert.equal(focused, "settings");
  press(4, "ArrowRight");
  assertSelected(0);
  press(0, "ArrowLeft");
  assertSelected(4);
  press(4, "Home");
  assertSelected(0);
  tabs[2].dispatchEvent(new Event("click"));
  assert.equal(panels[2].draftRoll, "2d6+3");
  assert.equal(seen.at(-1), "dice");

  initial.setPlayerView(true);
  assertSelected(0);
  tabs[2].dispatchEvent(new Event("click"));
  press(0, "End");
  assertSelected(0);

  const replacement = createWorkspace();
  binding.connect(replacement);
  initial.setPlayerView(false);
  initial.activate("initiative");
  initial.get("initiative").refresh();
  assertSelected(0);
  assert.equal(seen.at(-1), "map");
  tabs[1].dispatchEvent(new Event("click"));
  assert.equal(replacement.active.id, "initiative");
  assertSelected(1);
});
