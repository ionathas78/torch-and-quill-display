import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAdventureManifest } from "../adventure-loader.js";

const baseURL = "https://example.invalid/app/";
const data = {
  version: 2,
  id: "test-keep",
  title: "Test Keep",
  floors: [{
    id: "ground",
    name: "Ground Floor",
    size: [1, 1],
    ingress: "entry",
    tiles: [{
      id: "entry",
      name: "Entry",
      kind: "room",
      bounds: [0, 0, 1, 1],
      description: "A stone doorway.",
      image: "./entry.webp"
    }]
  }]
};

test("manifest redirects determine the adventure URL and relative asset paths", async ({ mock }) => {
  const { signal } = new AbortController();
  mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, "https://example.invalid/app/shortcut.json");
    assert.deepEqual(options, { signal, cache: "no-cache" });
    return {
      ok: true,
      url: "https://maps.example.invalid/keep/adventure.json?edition=2#entry",
      json: async () => data
    };
  });
  const { adventure, manifestURL } = await loadAdventureManifest("./shortcut.json", baseURL, signal);
  assert.equal(manifestURL.href, "https://maps.example.invalid/keep/adventure.json?edition=2");
  assert.equal(adventure.tiles.get("entry").image, "https://maps.example.invalid/keep/entry.webp");
});

test("HTTP errors surface before the response body is read", async ({ mock }) => {
  mock.method(globalThis, "fetch", async () => ({
    ok: false,
    status: 404,
    json: async () => assert.fail("Read the body of a failed request")
  }));
  await assert.rejects(loadAdventureManifest("./missing.json", baseURL), /HTTP 404/);
});

test("an aborted manifest request stays aborted", async ({ mock }) => {
  const request = new AbortController();
  mock.method(globalThis, "fetch", (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const loading = loadAdventureManifest("./slow.json", baseURL, request.signal);
  request.abort();
  await assert.rejects(loading, { name: "AbortError" });
});
