import { readAdventure, webURL } from "./adventure.js?v=exit-scenes";

export async function loadAdventureManifest(input, baseURL, signal) {
  const url = webURL(input, baseURL);
  const response = await fetch(url, { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(`Manifest request failed (HTTP ${response.status}).`);
  const manifestURL = webURL(response.url, url);
  manifestURL.hash = "";
  return { adventure: readAdventure(await response.json(), manifestURL), manifestURL };
}
