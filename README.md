# Torch & Quill Display

A browser-based GM map and session notebook. The engine lives in this repository. Adventures are data and assets that can live in separate repositories.

## Run the prototype

From the repository root, run `python3 -m http.server 8000` and open [localhost:8000](http://localhost:8000). The sample adventure opens automatically. The site can also be served from the root of a GitHub Pages project site.

- **Inspect** a marker for its description, optional art, and GM notes. The entity picker also reaches markers under fog.
- **Reveal** or **Conceal** a floor cell. Fog is a GM reference and markers stay visible to the GM.
- **Move** a token, flag, or pin by choosing it and then an unoccupied floor cell.
- **Undo** the last change in the current tab. A continuous edit in the notes field counts as one change. **Reset** restores the adventure defaults and can be undone.
- Fog, marker positions, and notes autosave in the current browser, separately for each manifest URL and adventure ID. Undo history is tab-local. This prototype has one browser-local save per adventure and one GM view.

## Load a separate adventure

Enter its hosted manifest in **Adventure manifest**, or link directly to the engine with a URL-encoded `?adventure=...` parameter. The host must allow cross-origin manifest requests when the engine and the manifest have different origins.

Copy [the sample adventure folder](adventures/lantern-keep/) as a starting point. A version 1 manifest contains an `id`, a `title`, a rectangular `map.rows` array of floor (`.`) and wall (`#`) tiles up to 50 by 50, optional `map.revealed` positions, and optional `entities`. Coordinates are zero-based `[x, y]` from the top left. Entity IDs and starting positions must be unique. Entity types are `token`, `flag`, and `pin`. Each entity has a name, starting position, and description. Optional `image` and `imageAlt` fields supply artwork and its alternative text. Relative image paths resolve against the manifest.
