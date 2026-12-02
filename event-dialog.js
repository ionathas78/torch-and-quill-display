export function bindEventDialog(ui, { actionButton, getDestinations, onRoll }) {
  const dialog = ui["event-dialog"];

  function showEvent(title, { text = "", image, alt, dice, actions = [], destination } = {}) {
    ui["event-title"].textContent = title;
    ui["event-text"].textContent = text;
    ui["event-roll"].textContent = "";
    const img = ui["event-image"];
    img.hidden = !image;
    if (image) img.src = image;
    else img.removeAttribute("src");
    img.alt = alt ?? "";
    ui["event-destination-fields"].hidden = !destination;
    if (destination) {
      ui["event-destination"].replaceChildren(...getDestinations(destination.source));
      if (destination.tile) ui["event-destination"].value = destination.tile;
    }
    const buttons = actions.map(({ label, run }) => actionButton(label, run));
    if (dice) buttons.push(actionButton(`Roll ${dice}`, () => {
      ui["event-roll"].textContent = onRoll(dice, title);
    }));
    buttons.push(actionButton("Close", () => dialog.close()));
    ui["event-actions"].replaceChildren(...buttons);
    if (!dialog.open) dialog.showModal();
  }

  function showSlides(title, slides, { dice, finishLabel, finish }) {
    function showSlide(index) {
      const slide = slides[index];
      const actions = [];
      if (index > 0) actions.push({ label: "Previous", run: () => showSlide(index - 1) });
      if (index + 1 < slides.length) actions.push({ label: "Next", run: () => showSlide(index + 1) });
      else actions.push({ label: finishLabel, run: finish });
      showEvent(slides.length > 1 ? `${title} · ${index + 1}/${slides.length}` : title, {
        text: slide.text, image: slide.image, alt: slide.imageAlt, dice, actions
      });
    }
    showSlide(0);
  }

  function showAdventureSequence(sequence, finishLabel) {
    showSlides(sequence.title, sequence.slides, { finishLabel, finish: () => dialog.close() });
  }

  return {
    showEvent,
    showSlides,
    showAdventureSequence,
    close: () => dialog.close(),
    destination: () => ui["event-destination"].value,
    setFeedback: message => { ui["event-roll"].textContent = message; }
  };
}
