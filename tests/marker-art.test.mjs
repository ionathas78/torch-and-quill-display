import assert from "node:assert/strict";
import { test } from "node:test";
import { markerPortrait, readAdventure } from "../adventure.js";
import { Session } from "../session.js";

const url = "https://example.test/adventure.json";

function adventureWithPortraits() {
  return readAdventure({
    version: 2, id: "caves", title: "Goblin Caves",
    markerImages: {
      monster: { image: "./goblin.webp", imageAlt: "A goblin scout" }
    },
    floors: [{
      id: "ground", name: "Ground", size: [1, 1], ingress: "entry",
      tiles: [{ id: "entry", name: "Entry", kind: "room", bounds: [0, 0, 1, 1] }]
    }],
    entities: [
      { id: "goblin", name: "Goblin", type: "monster", tile: "entry", description: "", useDefaultImage: true },
      { id: "hound", name: "Hound", type: "monster", tile: "entry", description: "", image: null },
      { id: "spider", name: "Spider", type: "monster", tile: "entry", description: "", image: "./spider.webp" }
    ]
  }, url);
}

test("a type default applies only to markers that opt in", () => {
  const adventure = adventureWithPortraits();
  const { entities, markerImages } = adventure;
  assert.deepEqual(markerPortrait(entities.get("goblin"), markerImages), {
    image: "https://example.test/goblin.webp", imageAlt: "A goblin scout"
  });
  assert.equal(markerPortrait(entities.get("hound"), markerImages).image, null);
  assert.equal(markerPortrait(entities.get("spider"), markerImages).image, "https://example.test/spider.webp");
});

test("marker artwork choices are reversible and survive reload alongside legacy markers", () => {
  const adventure = adventureWithPortraits();
  let session = new Session(adventure, url, () => null);
  const marker = { id: "dog", type: "monster", name: "Blink Dog", description: "", image: null };
  assert.equal(session.addMarker(marker, "entry"), true);
  const goblin = { ...marker, id: "scout", name: "Goblin Scout", useDefaultImage: true };
  assert.equal(session.addMarker(goblin, "entry"), true);
  assert.equal(session.editMarker("scout", { ...goblin, useDefaultImage: false }), true);

  const saved = session.serialize();
  session = new Session(adventure, url, () => saved);
  const portrait = id => markerPortrait(session.marker(id), adventure.markerImages).image;
  assert.equal(portrait("dog"), null);
  assert.equal(portrait("scout"), null);
  assert.equal(session.undo(), true);
  assert.equal(portrait("scout"), "https://example.test/goblin.webp");
  assert.equal(session.redo(), true);
  assert.equal(portrait("scout"), null);
  assert.equal(session.editMarker("scout", {
    ...goblin, useDefaultImage: false, image: "https://example.test/scout.webp"
  }), true);
  assert.equal(portrait("scout"), "https://example.test/scout.webp");
});

test("locally added marker icons and portrait descriptions survive reload and history", () => {
  const adventure = adventureWithPortraits();
  const session = new Session(adventure, url, () => null);
  const marker = {
    id: "dog", type: "monster", name: "Blink Dog", description: "", icon: "☀",
    image: "https://example.test/dog.webp", imageAlt: "A sunlit dog"
  };
  assert.equal(session.addMarker(marker, "entry"), true);

  const restored = new Session(adventure, url, () => session.serialize());
  const checkArt = () => {
    assert.equal(restored.actor(marker.id).icon, marker.icon);
    assert.deepEqual(markerPortrait(restored.marker(marker.id), adventure.markerImages),
      { image: marker.image, imageAlt: marker.imageAlt });
  };
  checkArt();
  assert.equal(restored.undo(), true);
  assert.equal(restored.actor(marker.id), undefined);
  assert.equal(restored.redo(), true);
  checkArt();
});
