// Activating a tab hides its siblings without replacing their forms or map elements.
export function bindWorkspaceTabs(tabList, { findPanel, onSelect }) {
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
  const panels = tabs.map(tab => findPanel(tab.getAttribute("aria-controls")));

  function select(id, focus = false) {
    for (const [index, tab] of tabs.entries()) {
      const selected = tab.id === id;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[index].hidden = !selected;
      if (selected && focus) tab.focus();
    }
    onSelect(id);
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => select(tab.id));
    tab.addEventListener("keydown", event => {
      let destination;
      if (event.key === "ArrowRight") destination = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") destination = (index + tabs.length - 1) % tabs.length;
      else if (event.key === "Home") destination = 0;
      else if (event.key === "End") destination = tabs.length - 1;
      else return;
      event.preventDefault();
      select(tabs[destination].id, true);
    });
  }

  return { select };
}
