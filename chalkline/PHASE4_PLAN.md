# Phase 4 — More generators: build plan

Planned 2026-12-12.

**Progress:** 4.1–4.5 built and tested on the mock, 2026-12-12. The
real-model rows passed on OpenAI and Claude on 2026-12-13, and on
Gemini's free tier on 2026-12-14 (`REAL_MODEL_TESTS.md`). What changed on
the way is under "As built" at the end.

Phase 2 taught the model to describe a diagram and let our code lay it out.
Phase 4 adds two more of those: **wireframes** (#6) and a **sticky-note
brainstorm** (#7). Both follow the same rule: the model sends structure, never
positions, and a pure layout in `ai/layout/` places everything, so a bad
drawing is a layout bug a test can catch, not a prompt to tune.

## Decisions this plan follows

1. **Boxes and circles get an optional `fill`**, set only by the AI for now,
   like `dashed`. Absent is today's hatching; `none` is an outline only (screen
   and group frames); `solid` is a light tint of the shape's own colour
   (sticky notes, a main button, a selected tab), so it follows the theme.
2. **A Brainstorm button on the Draw tab reads the board**, the way Ask does:
   the selection marked, or else the whole board. Its model gets only the
   `sticky_notes` tool, so a board's words can at worst change what the notes
   say. Typing "brainstorm launch risks" into Draw still works, blind.
3. **Wireframes**: phone or desktop, up to 4 screens, with arrows between them.
4. **Brainstorm layout**: the model groups notes into themes when there are
   several, each a framed column with its own colour; one theme is one frame.

### Defaults (say if you want one changed)

1. A wireframe is monochrome ink, except a main button (solid blue), links
   (blue text) and the selected tab or section (blue words). The model can't
   pick a wireframe's colours.
2. Wireframe text is real and short ("Email", "Forgot password?"), never
   grey placeholder lines, so Fix spelling and Translate work on it.
3. Each screen's name sits along the top of its frame, as Draw writes a
   group's title, so Ask and export read a screen as a group.
4. Limits, past which the rest is dropped and counted in "skipped": 4
   screens, 20 parts a screen, 8 rows a list, 5 tabs, 4 parts a row, 3
   lines a card; a note over 80 characters is cut at a word.
5. A colour that isn't a palette name is mapped (yellow → amber, pink →
   red, grey → ink…) or takes the next free one of amber, blue, green,
   purple, red. One bad colour never drops the brainstorm.
6. Dragging a frame doesn't carry what's inside it. That's true of Draw's
   groups today; "a frame carries its contents" would be its own step.

## Ground rules

- Built step after step, in order. Git stays with you.
- Tests go in with the code: `pnpm test` (unit), `pnpm smoke` (the running
  stack on the mock), and a browser check of each step in both themes.
- Every feature, and every bug found on the way, gets written up in
  `AISuperpower.md`.
- Real-model runs are yours to trigger, one provider at a time.

## Order and size

| Step | What | Days |
|---|---|---|
| 4.1 | `fill` on boxes and circles | 0.5 |
| 4.2 | Sticky notes: the `sticky_notes` tool and `ai/layout/notes.ts` | 1 |
| 4.3 | Wireframes: the `wireframe` tool and `ai/layout/wireframe.ts` | 1.5 |
| 4.4 | The Brainstorm button: `POST /ai/brainstorm`, reading the board | 0.5 |
| 4.5 | Finish: mock pass, full suite, build, browser, docs | — |

## 4.1 Fill on boxes and circles (0.5 day)

- `packages/common/src/protocol.ts`: `fill: z.enum(["none", "solid"]).optional()`
  on `rect` and `circle`. The socket server stores whatever passes, so this
  is what lets it through.
- `draw/Game.ts`: the same optional field on the `Shape` union.
- `draw/renderer.ts`: `rect` and `circle` take the fill. Absent hatches as
  today; `none` skips the hatch; `solid` fills the outline with the shape's
  colour at a low alpha, under the stroke. The renderer stays dumb: it's
  handed a mode and a resolved colour.
- `draw/scene.ts`: passes `shape.fill` through, so the live board and the
  PDF export both get it.
- `draw/shapeGuard.ts` needs nothing: paint only compares the value, and
  anything else hatches, as `kind` falls back to a plain box.
- An older client draws a filled shape hatched, which is harmless.
- **Tests:** protocol accepts `none` and `solid` on both and refuses
  anything else.

## 4.2 Sticky notes (1 day)

### Tool: `sticky_notes` (in `drawTools.ts`, drawn alone like `flowchart`)

```
sticky_notes {
  groups: [{ title?: string, color?: string, notes: string[] }]
}
```

The schema is loose (any colour string, long notes allowed) and cleaned in
code, because a call that fails the schema is dropped whole.

### Colour: `noteColor()`

A palette name stays. Common words map (yellow, orange, gold → amber; pink →
red; violet → purple; grey, gray, black, white → ink; navy, cyan, teal → blue;
lime → green). Anything else, a hex included, takes the next of amber, blue,
green, purple, red that no other group uses yet.

### Layout: `ai/layout/notes.ts` (new, pure)

- Every note is the same size: 180 wide, as tall as the longest note needs
  (at least 120). It's sized the way the browser wraps a label: 20px words,
  25px lines, 10px padding, wrapped with some slack.
- Each group is a frame: notes in a grid of 1 column (up to 3 notes), 2 (up
  to 8) or 3; a single group squares up to 5 columns. The title runs along
  the frame's top; a frame widens for a long title.
- Groups sit side by side, at most 4 a row, every frame in a row the same
  height.

### Shapes

- A frame: a plain rect, `fill: "none"`, in the group's colour.
- Its title: ink text, centred along the top.
- Each note: a rect, `fill: "solid"`, in the group's colour, its words as its
  label.

Notes inside a frame read as a group, so Critique won't call each note
"connected to nothing", and Ask and export see the themes.

Cap: whole notes in order, each group's frame and title before its first
note; a group with no note left is dropped whole.

### Tests

- Layout: no two notes overlap; every note is inside its frame, clear of
  the title band; frames don't overlap; a row's frames share a height.
- Shapes: palette names kept, mapped words, a hex rotated, two groups never
  share a rotated colour; long notes cut at a word; the cap; empty groups
  dropped and counted; a full brainstorm's ticket still fits.

## 4.3 Wireframes (1.5 days)

### Tool: `wireframe` (drawn alone)

```
wireframe {
  device?: phone | desktop                (loose: tablet, web, laptop → desktop)
  screens: [{
    id?, title,                           the screen's name, along its frame's top
    header?: string,                      a bar across the top
    nav?: string[],                       phone: a tab bar along the bottom; desktop: a sidebar
    body: [part]                          top to bottom
  }]
  links?: [{ from, to, label? }]          arrows between screens, by id or title
}
part: { type, text?, items?, primary?, parts? (a row's, one level) }
```

`type` is a loose string, mapped in code; an unknown one becomes a box with
its words. Synonyms map: title → heading; paragraph, caption → text; field,
password, email, search, select → input; toggle, switch, radio → checkbox;
photo, banner, map, video, chart → image; menu, table → list; chips,
segmented → tabs.

### What each part becomes

| Part | Shapes |
|---|---|
| heading | text, 24px on a phone, 32px on a desktop, broken to fit |
| text | 16px text, broken to fit |
| link | 16px blue text |
| button | a box with its words; `primary`: solid blue; full width on a phone, as wide as its words on a desktop (at least 120) |
| input | an outline box with what it asks for; full width on a phone, at most 480 on a desktop |
| checkbox | one text: "☐" and its words *(as built; planned as a small square beside its words)* |
| image | a hatched box with what it shows |
| list | an outline holding its rows, 44 apart *(as built; planned with a line under each row)* |
| card | an outline box with a title and up to 3 lines |
| tabs | one outline strip, the words in it, the first in blue; as many as fit, the rest counted *(as built; planned as a row of boxes)* |
| divider | a gap *(as built; planned as a line)* |
| avatar | a hatched circle with the person's initial, their name beside it where there's room |
| row | its parts side by side, sharing the width |

Nothing inside a frame is a line, and every box has words in it or on it.
The board reader takes a line inside a box for an arrow from that box to
itself, and lists a box without words as "(no words)". Smoke caught the
first: a list's row lines read back as three arrows from Home to Home.

### Layout: `ai/layout/wireframe.ts` (new, pure)

- A phone is 360 wide and at least 720 tall; a desktop 960 by at least 600.
  Screens run left to right; a frame grows for its contents.
- Inside a frame: the title band, the header bar, then the body as a
  stack, 16px from the edges, 16px apart (20 on a desktop); a phone's tab
  bar at the bottom, a desktop's sidebar on the left.
- Text is broken into lines here, since free text doesn't wrap: measured
  with the same estimate as everything else the server sizes.
- Links: from one screen to the next, a straight arrow between the frames
  at mid-height, the gap widened to fit its words; any other (backwards,
  or skipping a screen) runs over the top, each in its own lane. Arrows
  stop 6px short of a frame, so `graph.ts` joins them to the frame, not to
  a bar inside it.

### Cap

Whole screens, each with the links it completes. A first screen too big on
its own loses its last parts instead, so something is always drawn.

### Tests

- Layout, on random wireframes: every part inside its frame and clear of
  its title band; parts in a stack don't overlap; lines of text fit their
  width; frames don't overlap; every link joins its two frames' edges.
- Shapes: parts map to their shapes; unknown types become boxes; limits
  drop and count; links by id and by title; a link to an unknown screen
  or to itself is dropped and counted; the cap; a full wireframe's ticket
  still fits.

## 4.4 The Brainstorm button (0.5 day)

- **Schema** (`@repo/common/types`): `AiBrainstormSchema` is `roomId`, an
  optional `prompt` (the topic) and `board` (`BoardDigestSchema`).
- **Server:** `POST /ai/brainstorm` in `routes.ts`: login, `aiLimiter`,
  membership, then the model with `BRAINSTORM_SYSTEM` (ends with
  `BOARD_RULE`), the board as `boardText` writes it and the topic, and only
  `sticky_notes`. One round. Then `toShapes`, a ticket, and the same answer
  as `/ai/draw`.
- **Browser:** a "Brainstorm…" pill beside Translate…. It opens a field
  ("About what? Enter"); Enter on an empty field brainstorms about the board
  itself. It sends `game.boardDigest()`, the selection marked; an empty
  board with no topic gets a hint instead of a request. The notes land like
  any drawing (`applyGeneration`), with Undo, and the "asking ChalkLine AI"
  pill shows.
- **Mock:** asked to brainstorm, it writes a note about each box it was
  shown, which proves the board reached it.

## 4.5 Finish

- Draw's prompt describes `wireframe` and `sticky_notes`; the placeholder
  becomes "Describe a diagram, screen or brainstorm".
- Mock: "wireframe", "screen" or "mockup" draws a login screen leading to a
  home screen; "dashboard" or "desktop" draws one desktop dashboard;
  "brainstorm" or "sticky notes" draws three themed groups.
- Smoke: both drawings read back off the board (frames as groups, the link
  and its label, fills, colours), and `/ai/brainstorm` sees the board.
- The full suite, the production build, a browser pass in both themes.
- `CLAUDE.md`, `AISuperpower.md` (each step, and any bugs), this plan's
  progress line.
- Real models: one wireframe and one brainstorm per provider, run by you.

## As built

- **4.1** as planned. The tint is the shape's colour at 18% opacity.
- **4.2** as planned. A note's height is worked out from its words wrapped
  at 90% of its inside width, so the browser never needs a fifth line where
  the server planned four.
- **4.3** as planned, apart from the parts marked in the table above. More
  that the plan didn't say:
  - A phone's tab bar is one strip like `tabs`; a desktop's sidebar is an
    outline with its sections in it, the first in blue. The header bar is a
    box with its words as its label.
  - Free text has no slack. In the browser, real text measured 0.46–0.50 of
    its size per character against the server's 0.55, so slack on top made
    paragraphs wrap at two-thirds of the screen.
  - Anything cut to one line is cut by measured width (`clipTo` in
    `ai/layout/text.ts`), not by character count. An emoji is one character
    but two units of width, and the two counts disagreed.
  - The layout's property test runs 150 random wireframes on every
    `pnpm test` (1,000 once, at the end); it also checks that no box is
    without words.
- **4.4** as planned. `/ai/draw` and `/ai/brainstorm` share one function
  for the answer (`sendDrawing`), and `aiDraw` and `aiBrainstorm` share one
  for reading it (`generationOf`). The mock notes "What if … fails?" for up
  to six boxes it was shown, under the topic as the title.
- **4.5:** API tests 152 → 172, smoke 113 → 118, web 99, common 8,
  backend-common 6; the production build passes; the browser pass covered
  both devices and the notes in both themes.

## Known limits

- **Dragging a frame leaves its contents behind** (default 6).
- **Exports aren't faithful**: export reads a wireframe as boxes inside
  groups. PlantUML's wireframe language (Salt) would need reading a
  wireframe back off the board, which is a project of its own.
- **Text widths are estimated**, as for every AI shape: a line of unusually
  wide letters can run a little past where the server expected, and an
  ordinary paragraph's lines end a little short of the screen's edge.
- **An avatar shows one initial**, as a mail app does. Two (MW) don't fit a
  circle that also fits a phone's narrowest column.
- **The mock ignores what's marked**: it notes every box it was shown. A
  real model gets the marks and the instruction to stay on them.
