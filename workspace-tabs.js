// The page owns DOM controls and keeps panel elements mounted across activations.
export function bindWorkspaceTabs(tabList, { findPanel, views }) {
  const controls = [...tabList.querySelectorAll('[role="tab"]')].map(button => ({
    id: button.dataset.workspaceTab,
    button,
    panel: findPanel(button.getAttribute("aria-controls"))
  }));
  let workspace;
  let listeners;

  function render(focus) {
    for (const { id, button, panel } of controls) {
      const selected = workspace.active.id === id;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
      if (selected && focus) button.focus();
    }
  }

  for (const [index, { id, button }] of controls.entries()) {
    button.addEventListener("click", () => workspace?.activate(id));
    button.addEventListener("keydown", event => {
      const available = controls.filter(control => !workspace?.playerView || !workspace.get(control.id).gmOnly);
      const position = available.indexOf(controls[index]);
      if (!workspace || position === -1) return;
      let destination;
      if (event.key === "ArrowRight") destination = (position + 1) % available.length;
      else if (event.key === "ArrowLeft") destination = (position + available.length - 1) % available.length;
      else if (event.key === "Home") destination = 0;
      else if (event.key === "End") destination = available.length - 1;
      else return;
      event.preventDefault();
      workspace.activate(available[destination].id, { focus: true });
    });
  }

  return {
    connect(tabs) {
      listeners?.abort();
      listeners = new AbortController();
      const { signal } = listeners;
      workspace = tabs;
      for (const tab of tabs) {
        const view = views[tab.id];
        view.connect?.(tab, signal);
        tab.addEventListener("refresh", () => {
          if (tab === tabs.active) view.update?.(tab);
        }, { signal });
      }
      tabs.addEventListener("activate", ({ detail }) => render(detail.focus), { signal });
      render();
      tabs.active.refresh();
    }
  };
}

export function bindWorkspaceSettings(ui, { onChange }) {
  const storageKey = "torch-and-quill:settings";
  const controls = {
    revealEgress: ui["reveal-egress"],
    goldBoxCharacterCreation: ui["gold-box-character-creation"]
  };
  const values = {};
  let tab;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const key of Object.keys(controls)) values[key] = saved?.[key] === true;
  } catch {
    for (const [key, control] of Object.entries(controls)) values[key] = control.checked;
  }

  for (const [key, control] of Object.entries(controls)) {
    control.addEventListener("change", () => {
      values[key] = tab.state[key] = control.checked;
      try {
        localStorage.setItem(storageKey, JSON.stringify(values));
      } catch {
        ui.status.textContent = "The setting could not be saved on this device.";
      }
      onChange(key);
    });
  }

  return {
    values,
    connect(next) {
      tab = next;
      for (const [key, control] of Object.entries(controls)) control.checked = tab.state[key];
    }
  };
}
