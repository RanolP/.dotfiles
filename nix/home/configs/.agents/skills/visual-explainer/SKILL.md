---
name: visual-explainer
description: Draw any explanatory visual and hold it to one render gate - render to PNG headless, look at it, fix every overlap, overflow and contrast fault, repeat - in light and dark themes and at 400 px. Covers node-and-edge diagrams (state machine, flow, architecture, sequence) as hand-placed SVG; charts for anything with an axis or a quantity; dashboards of KPI cards plus charts answering one question; timelines for roadmaps and dated events, and gantt charts for task schedules with dependencies; and slide decks that step through one claim per 16:9 slide. Use for any visual in an Artifact HTML page, a Claude Docs SVG widget, or an explanation.
when_to_use: When a diagram, flowchart, state diagram, sequence diagram, architecture or data-flow picture, chart or graph of a quantity, function graph, dashboard, timeline, roadmap or gantt chart, slide deck, or another explanatory visual is about to be drawn, or the user asks for one ("그림으로", "다이어그램", "도식화", "차트", "그래프", "함수 그래프", "대시보드", "타임라인", "로드맵", "간트", "슬라이드", "발표자료").
---

# Visual explainer

Every visual is markup you place by hand and then look at as rendered pixels. That is the user's standing choice over Mermaid and other auto-layout renderers: hand placement is the only way to control where each label lands. Each kind of visual has its own method in a subfolder; all of them pass the gate below.

## Route by kind

- **Node and edge diagrams** (state machine, flow, architecture, data flow, sequence): read `diagram-visualizer/README.md` and draw from `diagram-visualizer/template.html`.
- **Anything with an axis or a quantity** (charts): load the built-in `dataviz` skill, then read `chart-visualizer/README.md` and draw from `chart-visualizer/template.html` (Apache ECharts themed from Carbon-based tokens).
- **Function graphs** (a plotted formula, y = f(x), with labelled axes): read section 8 of `chart-visualizer/README.md` and pre-render with `chart-visualizer/function-graph.sh`, which writes a static fragment with no script and no CDN load (function-plot, Nord palette).
- **Dashboards** (KPI cards plus several charts answering one question): read `dashboard-visualizer/README.md` and draw from `dashboard-visualizer/template.html`; each chart inside follows chart-visualizer.
- **Timelines** (roadmaps and dated events on one axis, or task schedules with dependencies): read `timeline-visualizer/README.md` and draw from `timeline-visualizer/template.html` (vis-timeline for roadmaps, frappe-gantt for schedules).
- **Slide decks** (a sequence of claims stepped through one per 16:9 slide): read `slide-visualizer/README.md` and draw from `slide-visualizer/template.html`; a chart or diagram on a slide follows chart-visualizer or diagram-visualizer.
- **Code** (diffs, code files, coloured terminal output): read `code-visualizer/README.md` and pre-render with `code-visualizer/render.sh`, which writes a static fragment with no script and no CDN load (@pierre/diffs and Shiki, Nord palette).

## Build a mechanism up one part at a time

A mechanism with three or more moving parts is taught as a series: figure 1 draws the first two parts, and each later figure redraws the previous one and adds a single part, with every existing node at the same coordinates so the reader watches the system assemble. Each figure in the series passes the gate. A single all-parts figure is a reference to link after the series, not the explanation.

When the explanation argues for a change, including your own diff, the series carries the argument: state the claim first, give each step's evidence as `file:line` under its figure, and close with each rejected alternative and the reason it lost.

Credits and licenses for the adapted methods and numbers are in `NOTICE.md`.

## The gate: render, look, fix, repeat

Source-reading misses the defects that matter: the diagram skills reviewed for this one (fireworks-tech-graph, cloudy-tech-diagrams, hand-drawn-diagrams) all shipped samples with labels across lines and text past box edges, visible only in the rendered image. So a visual is done when its render is clean, and the render is looked at every round.

Render headless in a session of your own, so no window comes to the front:

```
ego-browser skill    # run first: it prints the version-matched call shapes
ego-browser nodejs <<'EOF'
// own Space; open file:///abs/visual.html, set viewport 1200x800 and light media,
// screenshot to /abs/out/light-1200.png
EOF
```

Repeat with dark media and with a 400x800 viewport (`ego-browser skill` shows how to set both), then close the Space with `ego.closeTaskSpace`. Open a bare `.svg` file directly; `qlmanage -t -s 1400 -o <dir> <file>` is the fallback renderer when the browser is unavailable (light only).

Each round:

1. Read every PNG (light 1200, dark 1200, light 400) with the Read tool, plus the kind's audit output when its folder ships one.
2. Fix each overlap, clipped or overflowing text, low-contrast mark and stray line at its source coordinate, then re-render.
3. Stop when every variant renders clean and every audit passes. Report the number of rounds.

At 400 px the page body stays put and a wide visual scrolls inside its own container with its text still 11 px or larger; look at the 400 px PNG to decide whether a stacked layout reads better.

## Where the visual goes

- **Artifact page**: write a page fragment (`<title>`, `<style>`, content); the Artifact skeleton supplies `<html>` and `<body>`. Load `artifact-design` first as usual.
- **Claude Docs widget**: the widget format refuses `<style>` and takes colour from `var(--cds-*)` tokens and a literal `data-claude-text-id` on every label; read `guide(items=["topic.diagram"])` and follow it. Run the gate with `read(... payload={"kind":"screenshot"})` on the widget (light theme only).
- **Explanation in chat or a file**: write a standalone `.svg` with its own `<style>` (dark values under `prefers-color-scheme`), run the gate, and hand over the SVG plus the light PNG.
