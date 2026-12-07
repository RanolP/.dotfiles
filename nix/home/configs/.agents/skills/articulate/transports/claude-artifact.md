# Claude Artifact

Sources: the layout checks of the retired Artifact page writer agent; the user's rules file (deliver, live target, keep it current). Load the `artifact-design` skill for the page contract -- title, color tokens with dark mode, allowed CDNs, phone-width layout, size limit -- before rendering. Lines marked "(unverified)" come from memory, not an installed file.

## Can

- can lay out freely with HTML and CSS: grids, cards, columns.
- can make a table.
- can draw a diagram or chart as inline static SVG (skill `artifact-diagramming`).
- can emphasize with color, weight and size, inside the page's color tokens.
- can run scripts for interaction (tabs, filters, toggles); strings a script inserts are part of the reader's text.
- can play audio uploaded as `asset: true` files.
- can follow dark mode through color tokens.

## Lacks

- lacks mermaid: a page holding any mermaid block cannot be shared publicly, because the content scan never dispatches for it and public serving is refused.
- lacks width: the page must read at phone width.
- lacks a second label: the "One label per thing" section of `information-design.md` overrides the caption advice of `artifact-design`, `artifact-diagramming` and `visual-explainer`.

## Publishing

- Publish only a complete state to an artifact the user shares; send probes to a fresh throwaway artifact, and read the user's version numbers back before acting.
- A deliverable the user reads goes into the page they have open, not a side markdown file; republish in the same turn as every fix commit, labelling which build each recording shows.

## Layout checks after rendering

- A `display: grid|flex` rule on an element that holds running text splits bare text nodes into separate items, so a sentence lands one character per line; hang a marker with `position: absolute` on `::before` instead.
- A `gap` on elements whose default margins are still live doubles every seam; zero those margins in the same stylesheet.
- Korean body text needs `word-break: keep-all; overflow-wrap: break-word`, or Hangul breaks mid-word.
