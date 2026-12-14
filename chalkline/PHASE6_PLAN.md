# Phase 6 — Search across boards: build plan

Planned 2026-12-13.

**Status:** on 2026-12-13 you were asked 13 decisions and chose the
recommended answer every time, then said to build 6.0 to 6.9 without
stopping at a checkpoint after each one.

**Progress:** 6.0 ✓ · 6.1 ✓ · 6.2 ✓ · 6.3 ✓ · 6.4 ✓ · 6.5 ✓ · 6.6 ✓ ·
6.7 ✓ · 6.8 ✓ · 6.9 ✓, all built on 2026-12-13 and tested with the mock:
API 235 tests, web 108, backend-common 10, common 8, smoke 146 of 146, the
build, and the app in the browser. The real-model checks below were run
twice on OpenAI on 2026-12-13 and passed both times, and on Gemini's free
tier on 2026-12-14, where they pass after two fixes. Where the build
differs from this plan is in "As built" at the end.

Today the dashboard's search box only looks at board names and owners. You
can't ask "which board was it where we talked about rate limiting?". After
Phase 6:

1. **Search inside your boards (#18).** Type in the dashboard's search box
   and press Enter. ChalkLine looks through the words on every board you
   can open: free text, the words inside boxes and circles, and what's in
   each image (the descriptions Phase 5 writes).
2. **By words, for everyone.** No AI key is needed, and guests can use it.
   "limit" finds "limiting".
3. **By meaning, with your own key.** With an OpenAI or Gemini key,
   "throttling" also finds the board that says "rate limiting". Claude has
   no embedding model, so a Claude key alone searches by words.
4. **A result takes you to the spot.** The board opens zoomed to the part
   that matched, with those shapes highlighted until you dismiss it.
5. **Only boards you can open.** Search reads the same list your dashboard
   shows. Tests prove that someone who isn't on a board can't find a word
   of it.

The rule from earlier phases still holds: the model does the one thing only
a model can, and our code does the rest. Here the model only turns text
into numbers. Cutting a board into pieces, matching words, ordering results
and deciding who may see what are all plain code.

Two words used below:

- A **piece** is a part of a board that search reads as one thing: the
  words of shapes that sit together. The table is called `BoardChunk`.
- An **embedding** (or vector) is the list of numbers a model gives for a
  text. Texts that mean similar things get lists that sit close together,
  which is how "throttling" finds "rate limiting".

## What the providers and the database can do (their docs, read 2026-12-13)

| | OpenAI | Gemini | Claude |
|---|---|---|---|
| Embedding model | `text-embedding-3-small` (also `-3-large`, `ada-002`); no shutdown announced | `gemini-embedding-2`, stable since April 2026; the older `gemini-embedding-001` shuts down 2028-05-14 | **none**: "Anthropic does not offer its own embedding model" |
| Numbers in a vector | 1,536 by default; `dimensions` asks for fewer | 3,072 by default; `output_dimensionality` 128 to 3,072 (768, 1,536 and 3,072 recommended) | — |
| Longest text | 8,192 tokens | 8,192 tokens | — |
| Many texts in one call | up to 2,048 texts and 300,000 tokens | `batchEmbedContents`; the docs give no limit | — |
| Telling a question from a document | nothing to do | written into the text: `task: search result \| query: …` for a question, `title: … \| text: …` for a document | — |

The database side:

- **Neon** has pgvector 0.8.0 on every plan: `CREATE EXTENSION IF NOT EXISTS
  vector`. It can index vectors of up to 2,000 numbers.
- **Prisma 6** (we're on 6.19.3) has no vector type. The column is declared
  `Unsupported("vector(768)")` and read and written with raw SQL. The
  extension is created by a line added to the migration by hand.

What that means for ChalkLine:

- **A Claude-only user gets word search.** Anthropic's docs point to Voyage
  AI, which is a separate account and key. Phase 6 doesn't add a fourth
  provider.
- **OpenAI's and Gemini's vectors can't be compared with each other.** So
  vectors are stored per model, and a board can be embedded once for each.
- **Both can give 768 numbers**, so one column holds either. 768 keeps a
  vector at about 3 KB, which matters on Neon's free plan.
- **Gemini's model wants the task written into the text.** That formatting
  lives in the Gemini adapter, so nothing else knows about it.
- **No vector index yet.** A search only ever compares the pieces of boards
  one person can open: hundreds, maybe a few thousand. Postgres compares
  that many exactly in a few milliseconds, and an approximate index would
  only make results worse once they're filtered by board.

## Decisions (taken 2026-12-13: every recommendation)

1. **Who can search inside boards**
   - **Chosen: hybrid.** Everyone, guests included, searches by words.
     Anyone with an OpenAI or Gemini key also gets matches by meaning.
   - Meaning only (the roadmap as written): no key, no search; a Claude
     key gets nothing.
   - Words only: no AI at all, about 3 days less, and "throttling" never
     finds "rate limiting".

2. **Whose model makes the embeddings**
   - **Chosen: each person's own key**, like every other AI feature.
     Nothing for the operator to pay.
   - One server key: works for all with no setup, but breaks
     bring-your-own-key and needs spending limits.
   - A model on the server: no keys, but about 300 MB more to install and
     hold in memory, and weaker outside English.

3. **When a board's text is sent to be embedded**
   - **Chosen: when you search.** Nothing is sent until you search. The
     first search after boards change takes a second or two longer.
   - In the background after each edit: always fast, but your key is used
     without you asking.
   - Both.

4. **Which embedding model**
   - **Chosen: ChalkLine picks one per provider:** `text-embedding-3-small`
     for OpenAI, `gemini-embedding-2` for Gemini. Everyone on a provider
     shares one set of vectors, so a board is embedded once per provider.
   - A third picker in AI keys: no release needed when models change, but
     people on different models each embed the same board.

5. **Where search lives**
   - **Chosen: the dashboard's search box.**
   - A Ctrl+K palette on every page, or both: about a day more.

6. **When a search inside boards runs**
   - **Chosen: on Enter.** Names keep filtering as you type, as today.
   - As you type: word matches would update live; about half a day more.

7. **What clicking a result does**
   - **Chosen: opens the board at the match**, zoomed to it and
     highlighted.
   - Just opens the board.

8. **How a board is cut into pieces**
   - **Chosen: by area.** Shapes that sit together or are joined by lines
     and arrows are one piece.
   - Whole board: one piece a board; a topic in a corner gets diluted.
   - Per shape (the roadmap's idea): single words carry little meaning.

9. **What search reads**
   - **Chosen: board content:** text, words in boxes and circles, image
     descriptions, and the board's name.
   - Also your private note on each board: a second privacy rule to get
     right.

10. **Boards other people shared with you**
    - **Chosen: your key embeds them too**, as Ask and Summarise already
      send a shared board to the asker's provider.
    - Only boards you own: shared boards would match by words only.

11. **Find on this board (Ctrl+F) inside the canvas**
    - **Chosen: not now.**

12. **How results look**
    - **Chosen: a compact list right under the search box**, above the
      board cards: the board's name, whose it is, and a line of what
      matched with the words marked.
    - A list below the cards, or cards with a snippet.

13. **How exact word matching is**
    - **Chosen: word beginnings.** "auth" finds "authentication", and
      "limit" finds "limiting"; "auth" doesn't find "OAuth". Chinese and
      Japanese, which have no spaces, match anywhere.
    - Anywhere in a word: more stray hits ("rate" finds "strategy").
    - English-aware: "limiting" finds "limit", but only English gets that.

If you change your mind:

- **1 → meaning only:** 6.4's word matching goes, about a day less.
  **Words only:** the vector table, 6.5 and 6.6 go, about 3 days less.
- **3 → background:** 6.6 gains a queue like the one that describes
  images, and ws-backend has to say when a board changed.
- **4 → a picker:** a new `AiKey.embedModel` column and a third picker in
  AI keys, built like `imageModel`.
- **5, 6, 12:** only 6.7 changes.
- **7 → just open:** 6.8 goes.
- **8:** 6.2 shrinks to a few lines.
- **13:** only one small rule in 6.4 changes ("anywhere"), or 6.4 uses
  Postgres full-text search ("English-aware").

### Defaults (say if you want one changed)

1. **A piece:**
   - the words of shapes that touch, sit within 28 px of each other, or
     are joined by a line or arrow, plus the words written beside those
     lines;
   - read top to bottom, left to right;
   - at most 1,200 characters; a bigger group is cut into several;
   - at most 200 pieces a board, the wordiest kept.
2. **What's never read:** freehand drawing, your private notes, and your
   chats with ChalkLine AI. An image is read through its description, so
   one that hasn't been described yet can't be found.
3. **The board's name** goes with each piece when matching by meaning, so a
   piece is understood in context. A stand-in name ("Untitled board 7f3a")
   is left out. Word search inside boards doesn't look at names: the box
   already filters names as you type.
4. **Fresh every time.** Each search first re-reads the boards that changed
   since search last read them, up to 40 boards. A changed board that
   couldn't be re-read in time is left out of that search, never searched
   as it used to be. So words deleted from a board can't turn up.
5. **Results:** at most 20 boards, one row each, showing its best piece,
   with "+2 more places" when more of it matched.
6. **Names and contents work a little differently.** The name filter
   matches anywhere in a name, as today. Inside boards, words match from
   their beginning (decision 13).
7. **By meaning:** vectors of 768 numbers. One search embeds at most 1,000
   new pieces and waits at most 10 seconds for them; the rest are done by
   the next search.
8. **A search is 2 to 200 characters**, and its first 8 words count.
9. **30 searches a minute** per person.
10. **Results follow the sidebar's filter** (All, Yours, Shared with you).
11. **Changing the text in the box hides the last results** until you press
    Enter again, so the list never disagrees with the box.
12. **If embedding fails** (a revoked key, a rate limit, a slow provider),
    the search still answers with word matches and one line saying why.
13. **AI keys says what search sends:** the words on boards you can open,
    and what you search for, go to your key's provider.

## Ground rules

- Built step after step, in order. Git stays with you.
- **Tests go in with the code:**
  - `pnpm test`;
  - `pnpm smoke`. Only the image-description check needs LocalStack
    (`docker compose up -d`); it joins the group that's skipped without it;
  - a browser check of 6.7 and 6.8 in both themes.
- Every feature, and every bug found on the way, gets written up in
  `AISuperpower.md`.
- Real-model runs are yours to trigger, one provider at a time.
- No new dependency. pgvector is a database extension, not a package.

## How one search runs

1. The browser sends only your words: `POST /search { q }`. The request
   has no way to name a board.
2. The server lists the boards you can open, with the same function the
   dashboard's list uses.
3. One query says which of those changed since search last read them.
   Those are re-read: shapes in, pieces out.
4. Words are matched against the pieces of your boards.
5. With an OpenAI or Gemini key: pieces with no vector yet get one, your
   question gets one, and Postgres finds the nearest pieces.
6. The two lists are merged into one row per board, best first.
7. The dashboard lists them. Each row is a link:
   `/canvas/<shareId>#find=<shape ids>`.
8. The canvas reads the part after `#`, removes it from the address bar,
   and once the board has loaded, zooms to those shapes and highlights
   them.

## Order and size

| Step | What | Days |
|---|---|---|
| 6.0 | A correction to earlier work: the database retry covers reads only | 0.25 |
| 6.1 | Storage: pgvector, `BoardChunk`, `ChunkVector`, `Room.searchPrint` | 0.5 |
| 6.2 | Cutting a board into pieces: `search/chunks.ts` | 1.5 |
| 6.3 | Who can see what, and keeping pieces fresh: `rooms.ts`, `search/refresh.ts` | 1 |
| 6.4 | Word search and the route: `search/match.ts`, `POST /search` | 1 |
| 6.5 | Embeddings in the provider layer: each adapter's `embed`, the mock | 1 |
| 6.6 | Search by meaning: `search/meaning.ts`, merging the two lists | 1 |
| 6.7 | The dashboard: Enter, the results list, every state | 1 |
| 6.8 | Opening a board at the match | 0.5 |
| 6.9 | Finish: mock pass, full suite, build, browser, docs | 0.5 |
| | **Total** | **8.25** |

The roadmap said 5.5 days. The extra comes from your choices and from two
things the roadmap didn't count: word search for people without a key (1),
pieces by area instead of per shape (0.5), an embedding call for each
provider plus the mock (0.5), the finish step (0.5), and 6.0 (0.25).

The order puts the leak-proofing early. After 6.4 search already works by
words, end to end, with the visibility tests passing. Meaning is added on
top of something that's already safe.

## 6.0 First, a correction to earlier work (0.25 day)

This isn't Phase 6, but Phase 6 adds new writes through the same database
client, so it goes first.

- **What's wrong.** Earlier on 2026-12-13, to stop a rare failed load after
  a restart, every database query was made to run once more after Prisma's
  P1001 ("can't reach the database"). The write-up said this was safe for
  writes, because P1001 means the query never arrived. That's too strong:
  ws-backend's own notes record three creates that reported P1001 and were
  stored anyway. A write that did land could run a second time: a chat
  line saved twice, a board made twice, or a false "already exists".
- **The fix:**
  - `packages/backend-common/src/resilience.js` (and `.d.ts`): add
    `isRead(operation)`, true for `findUnique`, `findUniqueOrThrow`,
    `findFirst`, `findFirstOrThrow`, `findMany`, `count`, `aggregate` and
    `groupBy`. Raw SQL isn't in the list, since a raw statement can be a
    write;
  - `packages/db-package/src/index.ts`: `$allOperations` is handed the
    `operation`; retry only when `isRead(operation)`;
  - the comment there loses "can't repeat a write" and the rule about
    writing transactions as callbacks, which is no longer needed.
    `DELETE /room/:id` stays a callback transaction: it's harmless, and
    it's how account deletion is written.
- **Docs:** CLAUDE.md's "Neon suspends when idle" paragraph, Phase 5's
  bug 5 in AISuperpower.md, and the memory note.
- **Tests:** one more in
  `packages/backend-common/tests/resilience.test.ts`: every read is a
  read, and `create`, `update`, `upsert`, `delete`, `createMany`,
  `$executeRaw` and `$queryRaw` aren't.
- **Done when:** `pnpm build` in both packages, a restart, `pnpm test`,
  and smoke straight after each of two restarts all pass.

## 6.1 Storage (0.5 day)

### Data

In `packages/db-package/prisma/schema.prisma`:

```prisma
model Room {
  // …as today, plus:
  /// what search last read this board as; null until read (search/refresh.ts)
  searchPrint String?
  chunks      BoardChunk[]
}

/// A piece of a board as search reads it: the words of shapes that sit
/// together. Rebuilt when the board changes; goes with the board.
model BoardChunk {
  id       Int      @id @default(autoincrement())
  roomId   Int
  /// hash of the board's name, these shapes and these words: an unchanged piece keeps its row and its vectors
  key      String
  /// the shapes whose words these are, for opening the board at the match
  shapeIds String[]
  text     String
  /// the same in lower case: what word matching reads
  folded   String
  room     Room          @relation(fields: [roomId], references: [id], onDelete: Cascade)
  vectors  ChunkVector[]

  @@unique([roomId, key])
}

/// One embedding of a piece per embedding model; people on one provider share it.
model ChunkVector {
  chunkId   Int
  /// "openai:text-embedding-3-small", "gemini:gemini-embedding-2" or "mock:mock-embed"
  model     String
  embedding Unsupported("vector(768)")
  chunk     BoardChunk @relation(fields: [chunkId], references: [id], onDelete: Cascade)

  @@id([chunkId, model])
}
```

Why it's shaped this way:

- **`Room.searchPrint`** is how search knows a board changed (6.3). One
  nullable column; nothing else reads it.
- **`@@unique([roomId, key])`** does two jobs. It's the index every search
  uses to find one person's pieces, and it stops two searches that re-read
  the same board at once from storing a piece twice.
- **Vectors sit in their own table** because a piece can have one per
  provider. The model is part of the key, so an OpenAI vector is never
  compared with a Gemini question.
- **Everything cascades from `Room`.** Deleting a board removes its pieces,
  and those remove their vectors.
- **Nothing cascades from `Shape`,** which the roadmap asked for. A piece
  covers several shapes, so there's no single shape to hang it from.
  Freshness is 6.3's job instead.
- **No vector index.** See "What that means for ChalkLine" above. The
  upgrade, if one person's boards ever hold tens of thousands of pieces,
  is an HNSW index with pgvector's iterative scan.

### The migration

1. `cd packages/db-package && pnpm exec prisma migrate dev --create-only
   --name board_search` writes the SQL without running it.
2. Add `CREATE EXTENSION IF NOT EXISTS vector;` as its first line. Prisma
   writes the `vector(768)` column itself, but not the extension.
3. `pnpm exec prisma migrate dev` applies it, then `pnpm build` in
   `db-package` so both servers see the new client.
4. Don't turn on Prisma's `postgresqlExtensions` preview: it reports drift
   on databases that already have extensions.

The first Prisma command after a break often fails with P1001 while Neon
wakes. Run it again.

### What deleting does

Rooms are deleted in three places: `DELETE /room/:id`, `deleteAccount`, and
the guest sweep, which calls it. All three delete the room row last, and
the cascade takes the pieces. None of them changes.

### Checks

- The migration applies to the dev database, and `pnpm db:deploy` reports
  nothing pending.
- By hand, once: store a piece and a vector for a throwaway board, delete
  the board, and both are gone.
- `pnpm test` and `pnpm smoke` still pass: nothing uses the tables yet.

## 6.2 Cutting a board into pieces (1.5 days)

`apps/http-backend/src/search/chunks.ts` (new, pure: no database, no
network). It's the server's own small reader. The browser's `graph.ts`
can't be used here: the web app shares no code with the servers.

### In and out

- **In:** a board's stored shapes (`id`, `type`, `data`), without freehand;
  the descriptions of its images, by hash; the board's name.
- **Out:** pieces: `{ key, shapeIds, text, folded }`.

### Reading a shape

Stored shapes were checked by ws-backend when they arrived. This reads them
as data all the same: a number that isn't finite, a missing field or a
`data` that isn't an object means the shape is skipped, never an error.

| Shape | Its box | Its words |
|---|---|---|
| `rect` | `x`, `y`, `width`, `height`; a negative size is turned round | `label` |
| `circle` | `centerX` ± `radius`, `centerY` ± `radius` | `label` |
| `text` | from `x`, `y`: the longest line × font size × 0.55 wide, lines × font size × 1.25 tall | `text` |
| `image` | `x`, `y`, `width`, `height` | its description, if it has one |
| `line`, `arrow` | its points | none: it only joins things |

The server can't measure text, so a text's box is the estimate the AI
layouts already use (`CHAR_WIDTH` in `ai/layout/text.ts`, `LINE_HEIGHT` in
`drawTools.ts`). Both are imported, not copied.

A shape with words is an **item**. A box with no words, and an image with
no description, isn't one.

### What belongs together

Items and lines are joined into groups (union-find):

1. **Two items** whose boxes overlap, or are within `NEAR` = 28 px. A box
   drawn round others overlaps them, so it joins them.
2. **A line and an item** when an end of the line is inside the item's box
   or within 12 px of it. That's `SLACK` in the browser's `graph.ts`.
3. **A line and a text** when the text's box is within 20 px of any stretch
   of the line: the "Yes" beside an arrow. That's `WORDS_REACH` in
   `graph.ts`.
4. **Two lines** when an end of one is within 12 px of the other: a
   message resting on a lifeline. Without this, a sequence diagram falls
   into crumbs.

A line that only passes near something joins nothing: only its ends count,
and the words beside it.

Why 28: the browser keeps a new AI drawing at least 30 px from what's
already there (`clearSpot`), so two drawings placed side by side stay two
pieces, while sticky notes (16 px apart) and wireframe parts (12 px) stay
together.

Finding neighbours uses a grid of 256 px cells, so a full board (20,000
shapes) is still quick: each shape is only compared with what shares a
cell.

### From groups to pieces

1. A group with no item is dropped: lines carry no words.
2. Inside a group, items are read in rows: by the top of the box in bands
   of 24 px, then left to right.
3. Each item gives one line of text: runs of spaces and line breaks become
   one space. Lines are joined with a line break.
4. A group over `PIECE_CHARS` = 1,200 is cut between items. One item longer
   than that on its own (a text can hold 10,000 characters) is cut at a
   space into parts that all name its shape.
5. Each piece gets:
   - `shapeIds`, in reading order;
   - `text`, normalised (Unicode NFKC, so "é" typed two ways is one "é");
   - `folded`, the text in lower case;
   - `key`: a SHA-256 of the reader's version, the board's name, the shape
     ids and the text.
6. Over `MAX_PIECES` = 200, the pieces with the most text are kept.
7. The same shapes in any order give the same pieces.

`CHUNKER = 1` is the reader's version, and part of every key and every
print (6.3). Changing any rule here means raising it, and every board is
read again by the next search.

The name is in the key because it's part of what gets embedded (6.6). So a
rename makes every piece of that board new, and they're embedded again.
Renames are rare and a board has a handful of pieces.

### Tests: `tests/search/chunks.test.ts`

- **Words:** a box's label, a circle's label, free text and a described
  image all give words; an empty box, an undescribed image and a freehand
  stroke give none.
- **Together and apart:**
  - two boxes 20 px apart are one piece; 40 px apart, two;
  - two distant boxes joined by an arrow are one piece;
  - an arrow that only passes by joins nothing;
  - "Yes" beside an arrow belongs to that arrow's piece;
  - a box drawn round three others is one piece with them.
- **The AI's own drawings** (built with `toShapes` from the mock's calls,
  as `drawTools.test.ts` does): a flowchart, an org chart, a mind map and
  a sequence diagram are one piece each; sticky notes are one piece per
  group; a wireframe is one piece.
- **Two drawings** placed as the browser places them, 60 px apart, are two
  pieces.
- **Order:** rows top to bottom, left to right within a row.
- **Size:** a 5,000-character text becomes parts of at most 1,200, cut at
  spaces, each naming the shape; 300 scattered words keep the 200 longest.
- **Stable:** 50 random boards (seeded, the seed named on failure) give the
  same pieces and keys when their shapes are shuffled.
- **Keys:** changing the name, a shape's words or `CHUNKER` changes the
  key; nothing else does.
- **Bad data:** `NaN`, a huge coordinate, a missing field, `data: null`:
  skipped, nothing thrown.
- **Speed:** 20,000 shapes in well under a second.

## 6.3 Who can see what, and keeping pieces fresh (1 day)

### One list of what you can open: `apps/http-backend/src/rooms.ts` (new)

- **`visibleRooms(userId)`** holds the two queries that `GET /rooms` runs
  today: boards you own (`Room.adminId`), and boards you've joined
  (`RoomMember`). It returns both lists.
- **`GET /rooms`** calls it and answers exactly what it answers today. The
  two fields search needs (`searchPrint`, `autoTitle`) are selected but
  not sent.
- **Search calls the same function.** That's the whole visibility rule:
  search can't see a board the dashboard wouldn't list, because both read
  one function. There's no second copy of the rule to drift.

### Knowing a board changed: the print

A board's **print** is a short string:

```
<CHUNKER>|<name>|<shapes>|<newest created>|<newest edited>|<described images>
```

- `shapes`, `newest created` and `newest edited` come from the `Shape`
  table, freehand left out. A new shape changes the count and the newest
  creation time. An edit changes the newest edit time, which ws-backend
  already writes. A delete changes the count.
- `described images` is how many of the board's images have a description.
  A description that arrives later changes it.
- `name` is the board's name, or nothing while it's a stand-in. A rename
  changes it.

One query gives the prints of all your boards at once:

```sql
SELECT s."roomId" AS id, count(*)::int AS n,
       max(s."createdAt") AS created, max(s."editedAt") AS edited,
       count(f."altText")::int AS described
FROM "public"."Shape" s
LEFT JOIN "public"."File" f ON s."type" = 'image' AND f."hash" = s."data"->>'hash'
WHERE s."roomId" = ANY($1::int[]) AND s."type" <> 'pencil'
GROUP BY s."roomId"
```

A board whose print differs from its `Room.searchPrint` is **stale**.

This is why ws-backend doesn't change at all in Phase 6. The roadmap had it
tell search about every edit. Comparing prints asks the database what's
true instead, and can't miss an edit made while a server was down.

It's a known shortcut: the query counts every non-freehand shape on your
boards. That's fine into the hundreds of thousands. Past that, ws-backend
would stamp a changed-at time on the room.

### Re-reading: `apps/http-backend/src/search/refresh.ts` (new)

- **`printOf(name, counts)`** and **`planRefresh(rooms)`** are pure.
  `planRefresh` picks which stale boards this search re-reads: the most
  recently changed first, up to `REFRESH_ROOMS` = 40 boards and
  `REFRESH_SHAPES` = 10,000 shapes. The first board always goes, however
  big.
- **`refresh(rooms)`** does the work and returns the boards it had to
  leave **unread**. For each board it re-reads, 4 at a time (a
  `createLimiter` from `backend-common`):
  1. the print is taken first, before the shapes are read. A shape drawn
     while reading then makes the board stale again, which costs one more
     read later. The other order could miss it for good;
  2. its shapes are read, freehand left out: `id`, `type`, `data`;
  3. its images' descriptions are read from `File`;
  4. `chunksOf` cuts it into pieces;
  5. one transaction: delete the pieces whose key is no longer there, add
     the new ones (`createMany` with `skipDuplicates`), and store the
     print. A piece that didn't change keeps its row, and so its vectors.
- **One read of a board at a time** in a process (a map of the reads in
  flight, as `describe.ts` has for images). Two servers reading the same
  board at once are kept apart by the unique key.
- **It never throws.** A board that fails to re-read is logged and counts
  as unread.
- **Each board is read on its own**, never all of them in one query. The
  database breaker counts any query over 4 seconds as a failure, and one
  slow giant query could trip it for everyone.

### The rule that keeps deleted words out

An unread board is left out of that search's results. Its old pieces may
hold words that were deleted since, and someone may have joined after they
were deleted. So a board is searched as it is now, or not at all.

### Tests

- **Unit, `tests/search/refresh.test.ts`:**
  - `printOf` changes with each of its parts, and with `CHUNKER`;
  - a board with no shapes has a print, so it isn't re-read every time;
  - `planRefresh` takes the most recently changed first, stops at 40
    boards or 10,000 shapes, and always takes the first.
- **Smoke** (they run in 6.4, once there's a route to call):
  - `GET /rooms` answers the same fields as before;
  - an edited label is found by its new words and no longer by its old;
  - a deleted shape's words are no longer found.

## 6.4 Word search and the route (1 day)

After this step search works end to end by words, with the leak tests.

### The request: `packages/common/src/types.ts`

- `MAX_SEARCH_QUERY = 200`.
- `SearchSchema`: `{ q }`, trimmed, 2 to 200 characters, and **strict**:
  any other field is refused. A request can't name a board, so there's
  nothing to check a board against.
- `pnpm build` in `common` after.

### Matching words: `apps/http-backend/src/search/match.ts` (new, pure)

- **`fold(text)`**: NFKC, then lower case. Done in our code, not by the
  database, so it doesn't depend on how the database was set up.
- **`termsOf(q)`**: the folded query's runs of letters and digits, without
  repeats, the first 8.
- **`likePatterns(terms)`**: `%term%` for each, with `%`, `_` and `\`
  escaped, so "100%" means the characters, not "anything".
- **`startsWord(text, term)`**: decision 13. True when the term is found
  where a word begins: at the start, or after anything that isn't a letter
  or digit. A term that begins in a script written without spaces (Han,
  Hiragana, Katakana, Thai, Lao, Khmer, Myanmar) matches anywhere.
- **`scoreWords(piece, terms)`**: 0 unless every term starts a word in it.
  Then 3 for each term that is a whole word, 2 for each that only begins
  one, and 4 more when the terms appear together as typed. Of two equal
  scores, the shorter piece wins: its match is denser.
- **`snippetOf(text, terms)`**: about 140 characters round the first
  match, cut at spaces, with "…" where it was cut. It comes back as parts,
  `{ text, hit? }`, so the browser only has to draw them and can't mark a
  different word than the server matched. With no terms to mark (a match
  by meaning), it's the piece's first 140 characters.

### Finding candidates

The database narrows, our code decides:

```sql
SELECT c."id", c."roomId", c."shapeIds", c."text"
FROM "public"."BoardChunk" c
WHERE c."roomId" = ANY($1::int[]) AND c."folded" LIKE ALL($2::text[])
ORDER BY c."id" DESC
LIMIT 500
```

`$1` is always the ids from `visibleRooms`, less the unread ones. Then
`scoreWords` keeps the pieces where every term begins a word.

It's a known shortcut: if more than 500 pieces contain the letters
somewhere, older ones aren't looked at. The upgrade is a trigram index.

### The route: `apps/http-backend/src/search/routes.ts` (new)

`searchRoutes(limiter)` returns a router, mounted in `index.ts` beside the
AI routers, with `searchLimiter = perUserLimit(60_000, 30, "Too many
searches - wait a moment")`.

`POST /search`:

1. `isLoggedIn`, the limiter, `SearchSchema` (a 400 with its message).
2. Inside `run()` from `ai/routes.ts`, so a browser that leaves stops the
   work and every failure answers with a `message`:
   1. `visibleRooms(userId)`;
   2. `refresh(rooms)`;
   3. word candidates, then `scoreWords`;
   4. (6.6 adds meaning here);
   5. one row per board: its best piece, how many more matched, top 20.
3. The answer:

```ts
{
  results: {
    roomId: number; slug: string; shareId: string;
    owned: boolean; owner?: string;          // as the room list gives them
    snippet: { text: string; hit?: true }[];
    shapeIds: string[];                      // at most 40
    by: "words" | "meaning" | "both";
    more: number;                            // other pieces of this board that matched
  }[];
  meaning: { state: "on" | "off" | "failed"; message?: string };
  unread: number;                            // boards left out this time
}
```

Until 6.6, `meaning.state` is always `"off"`.

The search text is never logged.

### Tests

- **Unit, `tests/search/match.test.ts`:**
  - `fold` and `termsOf`: case, accents typed two ways, punctuation,
    repeats, more than 8 words;
  - `likePatterns` escapes `%`, `_` and `\`;
  - `startsWord`: "auth" in "authentication" yes, in "OAuth" no; after a
    hyphen, a bracket or a line break yes; a Chinese term mid-run yes;
  - `scoreWords`: every term must match; whole word beats beginning; the
    phrase bonus; the shorter piece wins a tie;
  - `snippetOf`: the match is inside the window, cuts fall on spaces,
    every marked part really is a term, nothing is cut through an emoji;
  - `SearchSchema` refuses an empty search, one character, 201
    characters, and a body with a `roomId`.
- **Smoke, a new group "search across boards"** with the guests smoke
  already has (no new ones: `/guest` allows 20 an hour). One guest owns a
  new board and draws on it over the socket: a box "Rate limiting" with a
  random tag in its label, a text "Token bucket, 100 requests a minute"
  beside it, and far away a text "Zebra migration plan". A second guest
  joins by its link. A third never does.
  1. the owner searches the tag: one result, that board, by words, the tag
     marked in the snippet, the box's id among `shapeIds`;
  2. the member finds it too;
  3. **the stranger finds nothing**;
  4. "zebra" gives a result whose `shapeIds` is the far text alone: pieces
     are by area;
  5. "limit" finds it and "imiting" doesn't: word beginnings;
  6. after the owner changes the box's label, the new words are found and
     the old aren't;
  7. after the owner deletes the zebra text, "zebra" finds nothing;
  8. an empty search, a 201-character one and a body naming a `roomId`
     are each a 400 with a sentence; no token is a 401;
  9. `GET /rooms` still answers the fields it did;
  10. after the owner deletes the board, neither the owner nor the member
      finds it.

## 6.5 Embeddings in the provider layer (1 day)

Before writing the Gemini part, read its API reference again (links under
"Docs needed"): the docs read on 2026-12-13 didn't show the raw reply of
`batchEmbedContents` or its batch limit.

### The shared parts

- **`ai/types.ts`:**
  - `EmbedRequest { inputs: { title?: string; text: string }[]; kind:
    "document" | "query"; signal? }`;
  - an optional `embed` part on `Adapter`, next to `image`: `request(cfg,
    req, dims)` builds the HTTP request, `parse(body)` reads the vectors.
- **`ai/llm.ts`:**
  - `LLM.embed(req)` gives one vector per input, in order;
  - through `send()`, so the timeout, the one retry on a server error and
    the plain-word errors are the ones every call has. Its own timeout is
    20 seconds;
  - a provider with no `embed` is refused before any call;
  - the reply is checked: as many vectors as inputs, each exactly 768
    finite numbers. Anything else is "sent a reply ChalkLine could not
    read" (502). A model's output is untrusted input, and a bad number
    would break the SQL that stores it;
  - in development `LAST_REPLY` keeps the request and the reply, with each
    vector shown as `<768 numbers>`, as images are shown by their length.
- **`ai/providers.ts`:**
  - `EMBED_MODELS = { openai: "text-embedding-3-small", gemini:
    "gemini-embedding-2", mock: "mock-embed" }`;
  - `EMBED_DIMS = 768`.
- **`ai/keys.ts`: `resolveEmbedKey(userId)`**: your default key if its
  provider can embed, else your first key that can; `null` when none can.
  Built like `resolveImageModel`, but it never throws: having no such key
  is normal, not an error.

### Each provider

- **OpenAI:**
  - `POST /v1/embeddings` with `{ model, input: [...], dimensions: 768,
    encoding_format: "float" }`;
  - a document is its title, a blank line, then its text; a question is
    sent as typed;
  - the vectors are at `data[i].embedding`, put back in order by
    `data[i].index`.
- **Gemini:**
  - `POST models/gemini-embedding-2:batchEmbedContents`, the key in
    `x-goog-api-key` as the other Gemini calls send it;
  - one entry per input, each asking for 768 numbers;
  - a document is `title: <name or "none"> | text: <text>`; a question is
    `task: search result | query: <text>`;
  - the vectors are in the reply's `embeddings`, each one's `values`.
- **Anthropic:** no `embed` part.
- **OpenAI-compatible** (development only): none either. There's no fixed
  model name to ask a local server for.
- **Mock** (`ai/adapters/mock.ts`): `mockEmbed(texts)`:
  - each word of the text adds 1 at a place among the 768 picked by a hash
    of the word, so texts that share words get vectors that sit close;
  - a short list of stand-ins is applied first: "throttling" counts as
    "rate limiting", "login" as "sign in". That's what lets tests check
    matching by meaning with no word in common;
  - the same text always gives the same vector.

### Tests

- **`tests/ai/providers.test.ts` and `llm.test.ts`**, with an injected
  `fetch` and new `embed` entries in `tests/ai/fixtures/openai.json` and
  `gemini.json`:
  - each provider's request: the address, the model, 768, and how a
    document and a question are written;
  - OpenAI's reply out of order comes back in order;
  - a reply with too few vectors, a vector of 767 numbers, or a `NaN` is a
    502;
  - a 401 and a 429 give the usual sentences;
  - Anthropic is refused without a call;
  - `LAST_REPLY` shows `<768 numbers>`, never the numbers.
- **The mock:** the same text gives the same vector; "throttling" and
  "rate limiting" are close; "zebra" and "rate limiting" aren't.
- **`resolveEmbedKey`** isn't unit tested (it's one database query); smoke
  covers it in 6.6.

The Gemini fixture is written by hand from the API reference. The first
real run (yours) replaces it with a recorded reply.

## 6.6 Search by meaning (1 day)

`apps/http-backend/src/search/meaning.ts` (new), called from the route
between the word match and the merge.

### Giving pieces their vectors

1. `resolveEmbedKey(userId)`. With none, `meaning.state` is `"off"` and
   the step ends.
2. Find your pieces that have no vector for this model, newest first, at
   most `EMBED_PER_SEARCH` = 1,000:

```sql
SELECT c."id", c."roomId", c."text"
FROM "public"."BoardChunk" c
WHERE c."roomId" = ANY($1::int[])
  AND NOT EXISTS (SELECT 1 FROM "public"."ChunkVector" v
                  WHERE v."chunkId" = c."id" AND v."model" = $2)
ORDER BY c."id" DESC
LIMIT 1000
```

3. Embed them 100 to a request (`EMBED_BATCH`), each with its board's name
   as the title. The calls go through one limiter for the whole process:
   6 at a time, 60 waiting.
4. Store each batch as it arrives:

```sql
INSERT INTO "public"."ChunkVector" ("chunkId", "model", "embedding")
SELECT v.id, $1, v.embedding::vector
FROM unnest($2::int[], $3::text[]) AS v(id, embedding)
JOIN "public"."BoardChunk" c ON c."id" = v.id
ON CONFLICT DO NOTHING
```

   The join drops a piece that was replaced while its vector was being
   made. `ON CONFLICT` covers two people embedding the same piece at once:
   the first vector stays, as with image descriptions.
5. The search waits at most `EMBED_WAIT_MS` = 10 seconds for this. Batches
   still going are kept when they land, for the next search.

### The question

- Your question is embedded with the same model, as a "query", at the same
  time as step 3.
- Then the nearest pieces, by cosine distance:

```sql
SELECT c."id", c."roomId", c."shapeIds", c."text",
       1 - (v."embedding" <=> $1::vector) AS similarity
FROM "public"."ChunkVector" v
JOIN "public"."BoardChunk" c ON c."id" = v."chunkId"
WHERE v."model" = $2 AND c."roomId" = ANY($3::int[])
ORDER BY v."embedding" <=> $1::vector
LIMIT 30
```

- **A floor.** The nearest piece to a nonsense question is still "the
  nearest", so pieces under a minimum similarity are dropped. The floor is
  per model, in one table (`FLOORS`). The mock's is 0.25. OpenAI's and
  Gemini's start as a guess of 0.3 and are set from your real runs: the
  two models score very differently.
- **To set the floors,** in development each search saves its question,
  the model and the 20 nearest pieces with their scores to `LAST_SEARCH`
  (`<tmpdir>/chalkline-last-search.json`). Never outside development.

### Merging the two lists: `fuse` in `match.ts` (pure)

- Each piece scores `1 / (60 + its place)` in each list it's in, and the
  two are added (reciprocal rank fusion). A piece in both lists rises; no
  score from one list has to be compared with a score from the other.
- One row per board: its best piece. `by` is "both" when that piece is in
  both lists. `more` counts the board's other pieces that matched.
- The top 20 boards.
- The snippet marks words when there are any to mark; a match by meaning
  alone shows the piece's first 140 characters.

### When something goes wrong

Nothing here may fail a search:

| What happened | The answer |
|---|---|
| No OpenAI or Gemini key | word matches; `meaning.state: "off"` |
| The provider refuses, rate-limits or times out | word matches; `"failed"` with the provider's sentence |
| The process-wide limiter is full | word matches; `"failed"`, "ChalkLine is busy" |
| Some pieces still have no vector | matches by meaning among those that do; the rest next time |

`markKeyUsed` runs after a key was used, as elsewhere.

### Privacy, stated once

- Board text goes to a provider only with the searcher's own key, and only
  from boards that person can open (decision 10).
- A vector made with one person's key is reused for others' searches, but
  only ever compared for someone who can open its board. Vectors never
  leave the server.
- AI keys gets one line (6.7) saying what search sends.

### Tests

- **Unit, in `match.test.ts`:** `fuse`: a piece in both lists beats one in
  either; one row per board with the right `more`; `by` is right for each
  of the three cases; at most 20.
- **Unit, `tests/search/meaning.test.ts`:** a vector is written as
  `[0.1,0.2,…]` for the SQL, and one that isn't 768 finite numbers is
  refused before it gets there; the floor drops what's under it.
- **Smoke**, added to 6.4's group, with a guest who holds a mock key and
  is on the board:
  1. "throttling" finds the board though it says "rate limiting":
     `by: "meaning"`, `meaning.state: "on"`;
  2. the tag again: `by: "both"`;
  3. a nonsense word finds nothing: the floor holds;
  4. the guest without a key gets `meaning.state: "off"` and still gets
     word matches;
  5. the same search again gives the same rows in the same order;
  6. in the group that needs LocalStack: an uploaded image, once
     described, is found by a word from its description.

## 6.7 The dashboard (1 day)

### Files

- `apps/web/lib/search.ts` (new): `searchBoards(q, signal)`, an axios
  `POST` like `lib/aiKeys.ts`, and the answer's type.
- `apps/web/component/BoardSearch.tsx` (new): the list and its states.
- `apps/web/component/Dashboard.tsx`: the box becomes a form; one new
  piece of state.
- `apps/web/app/dashboard/dashboard.css`: `.pu-found…` rules, using the
  dashboard's own tokens (`--pu-*`), so both themes work.
- `apps/web/component/AiKeysDialog.tsx`: one line.

### The box

- It's wrapped in `<form role="search">`. Typing filters names, as today.
- Pressing Enter with 2 or more characters searches inside boards. A
  search still running is cancelled first.
- With 2 or more characters typed and no results showing for them, a hint
  sits under the box: "Press Enter to search inside your boards".
- Editing the text hides the last results and brings the hint back.
- The × clears the box and the results.

### The list (decision 12)

Right under the toolbar, above the board cards:

```
Inside your boards                                  3 found
────────────────────────────────────────────────────────────
Payments API                                          Yours
…the gateway does [rate limiting] with a token bucket, 100…
────────────────────────────────────────────────────────────
Q3 architecture                        by maya · by meaning
Throttle uploads at the edge and answer 429 on a burst…
+2 more places
────────────────────────────────────────────────────────────
```

- A row is a real link (`next/link`) to
  `/canvas/<shareId>#find=<shape ids>`, so Ctrl-click opens a new tab.
- Marked words are `<mark>` elements built from the parts the server sent.
  No HTML from a board is ever inserted: board text is text.
- "by meaning" shows only when no word matched, so a snippet with nothing
  marked makes sense.
- The sidebar's filter applies: Yours shows only your boards' rows.
- Below the list, the cards get a small heading, "Whiteboards named
  “rate limiting”". When no name matches, that's one quiet line, not
  today's "Nothing matches" block: it would sit beside real results.

### States

| State | What shows |
|---|---|
| Searching | "Searching inside your boards…", the list area held open |
| Found | the list |
| Nothing found | "Nothing inside your boards matches “…”." |
| No OpenAI or Gemini key | under the list: "Add an OpenAI or Gemini key to also search by meaning." It opens AI keys |
| Meaning failed | the provider's sentence, then "Showing word matches only." |
| Boards left out | "Some boards weren't read in time. Search again to include them." |
| The request failed | a toast, through `errorMessage()` |

The count ("3 found") is in a `role="status"` line, so a screen reader
hears the result without the focus moving.

### AI keys

One line beside the one about describing images: "Searching by meaning
uses your default key if it's OpenAI or Gemini, else your first one that
is. It sends the words on boards you can open, and what you search for, to
that provider."

### Checks

- `npx tsc --noEmit -p .` in `apps/web`.
- In the browser, with the mock key, in the light and the dark theme:
  every row of the states table, a long board name, a long snippet, a
  narrow window, Tab reaching every row, and Enter on a row opening it.

## 6.8 Opening a board at the match (0.5 day)

### Files

- `apps/web/draw/found.ts` (new, pure): `foundLink(shareId, ids)` and
  `readFound(hash)`.
- `apps/web/component/FoundNote.tsx` (new).
- `apps/web/component/Canvas.tsx`, `ChangesNote.tsx`, `draw/Game.ts`.

### The link

- `#find=` then up to 40 shape ids, each escaped, joined by commas.
- It's the part of an address that never goes to a server.
- `readFound` gives the ids back, and `null` for anything else: a missing
  `find=`, an empty list, more than 40 ids, an id over 100 characters.

### In the canvas

1. `Canvas` reads `window.location.hash` once when it mounts, keeps the
   ids, and removes the fragment with `history.replaceState`. The address
   bar is clean, and a reload doesn't highlight again.
2. **`Game.setOnLoaded(callback)`** is new: called at the end of each
   successful `load()`, like `setOnNotice`. `Canvas` uses it to know the
   shapes are there.
3. Once loaded, `game.zoomToShapes(ids)` and `game.setHighlighted(ids)`.
   Both exist: "what changed" uses them. The zoom never magnifies past
   100% (`cameraFitting` caps it).
4. `zoomToShapes` starts returning whether it found anything. When none of
   the shapes are on the board any more, it already says so ("Those shapes
   aren't on the board any more"), and no note is shown.
5. **`FoundNote`** sits under the faces, above the "what changed" note,
   and looks like it: "From your search: the match is highlighted.", then
   Show (zoom again) and ×. Esc dismisses it, by the same rules: not while
   typing, not under a dialog.
6. **Two notes, one highlight.** The board has one highlight, and "what
   changed" uses it too. While the search note is open, `ChangesNote` gets
   `quiet`: it still shows its sentence, but doesn't highlight or answer
   Esc. Dismissing the search note hands the highlight over.

Editing `Game.ts` needs a full page reload, not a hot swap.

### Tests

- **Unit, `tests/draw/found.test.ts`:** a link reads back to the same ids,
  including ids with a colon (AI shapes); every bad fragment reads as
  `null`; more than 40 ids are cut when the link is made.
- **Browser, both themes:**
  - a result opens the board at the match, highlighted, the address clean;
  - Show, ×, and Esc;
  - a board that also has changes since your last visit: the search note
    first, then the changes are highlighted once it's dismissed;
  - a match that was deleted in between: the board opens with the usual
    message and no note;
  - a result opened in a new tab.

## 6.9 Finish (0.5 day)

- A pass with the mock, then `pnpm test`, `pnpm smoke`, `pnpm build` (with
  dev stopped), and the browser checks in both themes.
- **AISuperpower.md:** each step, every bug, and the real-model table.
- **CLAUDE.md:** a section "Search across boards": the print, the pieces,
  the one visibility function, the rule that keeps deleted words out, what
  the limits are and where each lives, and the smoke count.
- **This plan:** a progress line and "As built".
- **Memory:** the note for this phase.

## Real-model checks (yours, after the build)

| Try | Expect | OpenAI | Gemini |
|---|---|---|---|
| Search a phrase that's on a board | found by words, at once | | |
| Search its meaning, with no word in common | found, marked "by meaning" | | |
| Search nonsense | nothing | | |
| Search in English for a board written in another language | found by meaning | | |
| Search what's in a screenshot | found through its description | | |
| First search with 20 or more boards | a few seconds; the second is fast | | |
| Read `LAST_REPLY` after a search | the request asks for 768; the reply shows `<768 numbers>` | | |
| Read `LAST_SEARCH` for 5 searches that should match and 5 that shouldn't | a clear gap between the two; that gap sets the floor | | |

And without either:

| Try | Expect |
|---|---|
| A Claude key only | word matches, and the line about adding a key |
| A key that can't use the embedding model | word matches, and the provider's sentence |

**Watch the floors most.** Too high hides real matches; too low lists
junk under every search. The two models need different numbers.

The Gemini run also settles three things its docs left open: the raw shape
of the `batchEmbedContents` reply, whether 100 to a request is allowed,
and the exact name of the size field. (It did, on 2026-12-14: see "As
built".)

## Docs needed

**Provider and database docs.** Read the Gemini ones again before 6.5.

- OpenAI embeddings guide: https://platform.openai.com/docs/guides/embeddings
- OpenAI embeddings reference:
  https://platform.openai.com/docs/api-reference/embeddings/create
- OpenAI deprecations: https://platform.openai.com/docs/deprecations
- Gemini embeddings guide: https://ai.google.dev/gemini-api/docs/embeddings
- Gemini embeddings reference: https://ai.google.dev/api/embeddings
- Gemini deprecations: https://ai.google.dev/gemini-api/docs/deprecations
- Claude on embeddings:
  https://platform.claude.com/docs/en/build-with-claude/embeddings
- Neon pgvector: https://neon.com/docs/extensions/pgvector
- Prisma and Postgres extensions:
  https://www.prisma.io/docs/postgres/database/postgres-extensions

**In this repo:**

- CLAUDE.md: "Running it" (Prisma commands, Neon waking), "Images and the
  AI" (the queue and first-one-wins pattern 6.6 copies), "Understanding
  the board" (what "what changed" does with the highlight).
- `HARDENING_SYNOPSIS.md`: the database breaker's limits.

**From you, for the real runs:** an OpenAI key or a Gemini key, ideally
both. LocalStack only for the image check.

## Found while planning

- **The database retry covers writes.** See 6.0. It's logged in
  AISuperpower.md under Phase 5's bug 5.
- **The roadmap's cascade from `Shape` can't work** with pieces by area: a
  piece covers several shapes. The print (6.3) does that job.
- **"A removed member loses results" can't be tested, because it can't
  happen.** The app has no way to leave a board or remove someone. A
  membership ends with the board or the account, and both are tested. If
  removing members is ever added, search needs no change: it reads the
  room list on every search.
- **Stale pieces could have leaked deleted words** to someone who joined
  after they were deleted. Hence the rule in 6.3: a changed board is
  re-read before it's searched, or left out.
- **The breaker counts a query over 4 seconds as a failure.** Hence boards
  are read one at a time.
- **Gemini's docs leave three things open** (see the real-model checks).
  Until your first run, its fixture is written by hand. (The run of
  2026-12-14 found the fixture right.)

## Left out

- **Find on this board** (Ctrl+F): decision 11.
- **Private notes and AI chats:** decision 9.
- **A Ctrl+K palette,** and searching inside boards as you type: decisions
  5 and 6.
- **A fourth provider for Claude users** (Voyage).
- **A vector index.** Exact comparison is right at this size.
- **ws-backend telling search about edits.** The print replaces it.
- **Typos.** "limting" doesn't find "limiting" by words. Matching by
  meaning forgives some.
- **Reading handwriting** in freehand strokes.
- **Filters, history, and more than 20 boards** in the results.
- **Overlap between the parts of a long piece.** A sentence cut at 1,200
  characters is split between two.

## As built

Where the build differs from the plan above, and why. The full story of
each is in AISuperpower.md, Phase 6.

- **6.1, the migration** was written with `prisma migrate diff` and
  applied with `prisma migrate deploy`, not `migrate dev --create-only`:
  the same SQL, without `migrate dev`'s questions. The dev database's
  pgvector is 0.8.7 (the docs read said 0.8.0).
- **6.2, a box with no words is a frame**, where the plan said it isn't
  read. A wireframe's screen is exactly that, and without it the mock's
  two-screen wireframe read as seven pieces. A frame joins what it holds
  and adds no words. Grouping has two levels because of it: each cluster
  inside a frame is read in one run, and a full piece ends between
  clusters before it ends between shapes.
- **6.2, limits the plan didn't have.** One work budget (`MAX_WORK`,
  3 million comparisons and grid entries); a line with more than 32
  points, or any line once the board's lines pass 60,000 stretches, is
  read by its two ends; a stored coordinate past 1e9 isn't read. A board
  piled on one spot, or made of long lines, would otherwise cost the
  square of its size.
- **6.2, long text** is cut by the count the limit itself uses, never
  through an emoji. Parts of one shape that read exactly the same share a
  key, so they are one piece.
- **6.3, the print** is a JSON list, not fields joined by `|`, so a name
  with a `|` in it can't make two different states of a board read as the
  same print. A board never read with nothing on it isn't read at all. A search that joins a read another
  search began counts the board as read only if that read stored the
  print this search worked out.
- **6.4, smoke's owner holds a mock key**, so their word match comes back
  as `both`. The member without a key is the one who shows `words` and
  `off`, which folds two planned checks into one.
- **6.5, the reply check** takes a vector of 768 numbers or more and keeps
  the first 768, where the plan said exactly 768. Both models are trained
  so a vector's opening stands on its own, so a provider that ignores the
  size asked for still works. An all-zero vector, and any number past a
  million, is refused.
- **6.5, the mock** gives each word ten places, each +1 or −1, where the
  plan gave it one. With one, two unrelated short texts could meet over
  the floor by chance. A text with no words counts as one word. A
  question with ⚠ in it is turned away like a busy provider, which gives
  the failing path a smoke check the plan didn't have.
- **6.5, a refused embedding request** has its own sentence ("this key
  may not be allowed to use text-embedding-3-small"), since nobody chose
  that model. All the tests are in `llm.test.ts`.
- **6.5, Gemini's size field** is sent as `output_dimensionality` beside
  the content, as the guide's example for this model writes it. The
  reference's schema names it differently. Your first Gemini search
  settles it. (It did: Google accepts it as sent, and 768 numbers come
  back.)
- **6.6, words and meaning run side by side**, not one after the other,
  so the word query never waits on a provider. The question reaches the
  limiter before this search's own batches.
- **6.6, three rules found while building:** a refused question answers
  at once, without waiting for the pieces; of two pieces just as near,
  the newer comes first, so the same search lists the same rows; a
  likeness that isn't a number never counts as a match.
- **6.6, smoke** also checks, by meaning as well as by words, that
  someone not on the board finds nothing and that an edited label stops
  matching what it used to say.
- **6.7, a narrow-screen fix** that isn't search's own: the join field's
  form couldn't shrink, which pushed "New whiteboard" off a phone's
  screen.
- **6.7 and 6.8, the browser checks** weren't each run in both themes.
  The dashboard was dark for the first half (the hint, the list, a match
  by meaning, and every board check but one) and light for the rest (the
  other states, the narrow window, the keyboard). The note's × was never
  clicked; Esc was, and they call the same function. "A long board name"
  can't be checked: a name stops at 20 characters.
- **6.8, shared parts.** The two notes take their look, their Esc rule
  and their × from `ChangesNote.tsx` (`noteStyle`, `useEscape`,
  `DismissNote`). `setOnLoaded` also calls back at once when a load has
  already finished, so nothing depends on which happens first.
- **Totals:** smoke 130 → 146, the 16 the plan counted; API tests
  196 → 235, web 105 → 108, backend-common 9 → 10.
- **The real-model runs (2026-12-13).** OpenAI passed every row on two
  accounts. Its floor is 0.35: set by the first run's scores, and held by
  the second's (intended matches 0.393 and up, unrelated pieces 0.331 and
  down, over 18 searches and 135 pieces). The second run found one place
  where the build had left this plan, now fixed: a row found by meaning
  alone marked whichever searched word happened to be in it, where 6.6
  says it shows the piece's opening with nothing marked
  (`resultSnippet` in `match.ts`). The scores and the story are in
  AISuperpower.md, "The second Phase 6 run".
- **The Gemini run (2026-12-14), on Google's free tier.** Every row
  passes, after two fixes. The request and the reply were right as
  written. But 100 pieces a request never got through: the free tier
  takes 100 texts a minute and counts the question, so only 6 of 206
  pieces were ever read. Gemini's pieces now go 30 a request
  (`SMALLER_BATCH` in `meaning.ts`), and a free key reads about 90 a
  minute. Its floor went from the 0.3 guess, which let every board
  through, to 0.66: over 35 searches of 28 boards (208 pieces) the best
  right piece of 21 intended questions scored 0.669 and up, and 11
  unrelated questions 0.623 and down. Gemini's scores sit close
  together, so typed nonsense can still pass (`asdf jkl`, 0.682, against
  notes of a few short words). The story is in AISuperpower.md, "The
  Gemini run (2026-12-14)", entries 27 and 28.
