# Torch & Quill Display

A browser-based GM map and session notebook. The engine lives in this repository. Adventures are data and assets that can live in separate repositories.

## Run the prototype

From the repository root, run `python3 -m http.server 8000` and open [localhost:8000](http://localhost:8000). The Lantern Keep opens automatically. The site can also be served from the root of a GitHub Pages project site.

- Pick a **Dungeon floor** to see its tiles.
- **Reveal** or **Conceal** a complete room, corridor stretch, or section of a larger space with one click. Fog belongs to the tile as a whole.
- **Inspect** a tile to see its name and select a marker for its description, optional artwork, and GM notes. Markers remain visible under fog in the GM view. The **Map entity** picker lets you select any marker directly.
- **Move** a marker by selecting it, then selecting its destination tile. You can switch floors between those two steps. Multiple markers can share a tile.
- **Undo** the last change in the current tab. A continuous edit in the notes field counts as one change. **Reset** restores adventure defaults and can be undone.
- Fog, marker locations, and notes autosave in the current browser, separately for each manifest URL and adventure ID. Undo history is tab-local.

## Load a separate adventure

Enter its hosted manifest in **Adventure manifest**, or link directly to the engine with a URL-encoded `?adventure=...` parameter. The host must allow cross-origin manifest requests when the engine and manifest have different origins.

Copy [the sample adventure folder](adventures/lantern-keep/) as a starting point. A version 2 manifest contains an `id`, a `title`, one or more `floors`, and optional `entities`.

| Record | Fields |
| --- | --- |
| Floor | Unique `id`, display `name`, `size` as `[width, height]`, and a list of `tiles` |
| Tile | Adventure-wide unique `id`, display `name`, `kind` of `room` or `corridor`, `bounds` as `[left, top, width, height]`, and optional `revealed: true` |
| Entity | Unique `id`, display `name`, `type` of `token`, `flag`, or `pin`, starting `tile` ID, `description`, and optional `image` and `imageAlt` |

Bounds are drawing coordinates measured from the top left of a floor. They can be fractional. Tiles must fit within the floor and may touch without overlapping. Relative image paths resolve against the manifest.

To convert a version 1 adventure, define room and corridor tiles for each floor, replace each entity's starting coordinates with its tile ID, and set the starting fog on individual tiles. For the bundled adventure, prior saves at the same URL carry forward notes and mapped marker locations. A previously revealed square reveals the whole tile containing it. Authors converting an adventure can set `migrateGridSave: true` when the first floor's tile bounds still match the original grid coordinates.
