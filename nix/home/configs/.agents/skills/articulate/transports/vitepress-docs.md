# Vitepress docs

Sources: the installed `vitepress@1.6.4` package in the pnpm store (`dist/node/chunk-*.js`: the markdown-it plugins it registers); no repo under `~/.dotfiles` uses Vitepress. Lines marked "(unverified)" come from memory, not the installed source.

## Can

- can make headings with anchors and a table of contents (`markdown-it-anchor`, `tocPlugin`, `[[toc]]` syntax unverified).
- can make a table (markdown-it core).
- can show a callout: `::: tip`, `::: info`, `::: warning`, `::: danger`, `::: details` containers, and GitHub-style alerts (`gitHubAlertsPlugin`).
- can fold detail behind `::: details`.
- can group code in tabs with `::: code-group`.
- can highlight code with Shiki, with line numbers and highlighted lines (`lineNumberPlugin`, `highlightLinePlugin`).
- can include a snippet from a source file (`snippetPlugin`; `<<< @/path` syntax unverified).
- can embed Vue components in the page (`componentPlugin`, `sfcPlugin`), so an interactive chart or diagram is a component.
- can show images, and inline SVG through Vue/HTML (unverified).
- can render math once `markdown-it-mathjax3` is installed and enabled.
- can emphasize with bold and italics, and add HTML attributes with `{...}` (`markdown-it-attrs`).
- can be searched (`minisearch` local search) and navigated by a sidebar (unverified: sidebar comes from the site config).

## Lacks

- lacks a built-in mermaid renderer; draw a diagram as SVG or a component.
- lacks task-list checkboxes as tracked state (unverified).
