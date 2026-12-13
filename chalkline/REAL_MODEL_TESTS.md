# Real-model test run: Phases 1 to 6

Everything here was built and tested on the mock. These are the parts a
real model can change. Run each section once per provider, with that
provider's key as your default in AI keys (the dashboard's account menu).
Anthropic can't make images, so its image rows are n/a. It has no
embedding model either, so Phase 6 has one row of its own for a Claude
key.

**Noting results.** ✓ or ✗ in each provider's column, and for a ✗ a few
words on what you saw. Time and tokens (`usage` in the reply, in the
browser's network tab) help but aren't needed.

**When one fails,** copy the model's reply before the next try, since
every call overwrites it:

```bash
cp /private/tmp/chalkline-last-reply.json /private/tmp/chalkline-fail-1.json
```

Then tell me the row, the provider and the copy's name.

**The 2026-12-13 run** filled in the columns below: OpenAI `gpt-5.5` (images
`gpt-image-2`) and Claude `claude-sonnet-5`. Gemini shows – where it
wasn't run: its key had no prepaid credit left, so only the AI keys rows
and the out-of-credit message could be checked. "After fix N" points to
entry N under "Real-model run, 2026-12-13" in `AISuperpower.md`. The reply never
holds your key (headers and URL are left out), and pictures are cut down
to their length.

**10 a minute.** ChalkLine allows 10 AI requests a minute per account.
"Slow down - wait a minute before asking the AI again" is that limit, not
a failure.

## Before you start

1. **The stack**, with LocalStack first for the image rows:

   ```bash
   cd /Users/subhajit/Projects/ChalkLine/chalkline && docker compose up -d
   pnpm run dev
   ```

2. **Add each key** in AI keys:

   | Try | Expect | OpenAI | Anthropic | Gemini |
   |---|---|---|---|---|
   | A key with a typo | a plain message; nothing saved | ✓ | ✓ | ✓ (after fix 1) |
   | Your real key | saved, showing its last 4; chat models in one picker, image models in the other, no speech or realtime models | ✓ (after fixes 2, 19) | ✓ | ✓ (after fix 2) |
   | Choose an Images model | still chosen after closing and reopening AI keys | ✓ | n/a | ✓ |

   OpenAI may ask you to verify your organisation before its image models
   work.

3. **Probe the models you'll test.** The probe asks each model a few
   things and records what it can do. Keys come from your shell, never
   the app or the repo. Typed with `read -s` they stay off the screen and
   out of your shell history. Run only the ones you have, one line at a
   time (pasted together, each would take the next line as its key), all
   in one terminal:

   ```bash
   read -s "OPENAI_API_KEY?OpenAI key: " && export OPENAI_API_KEY && echo
   ```

   ```bash
   read -s "ANTHROPIC_API_KEY?Anthropic key: " && export ANTHROPIC_API_KEY && echo
   ```

   ```bash
   read -s "GEMINI_API_KEY?Gemini key: " && export GEMINI_API_KEY && echo
   ```

   Then, in the same terminal, with each model's name exactly as AI keys
   lists it (leave out a provider you have no key for):

   ```bash
   cd /Users/subhajit/Projects/ChalkLine/chalkline && pnpm ai:capabilities openai:<model> anthropic:<model> gemini:<model>
   ```

   You want ✓ for `text`, `tools` and `multiTools`. A ✗ or an error there
   is an adapter bug: stop and tell me. `vision` ✗ means ChalkLine won't
   describe or annotate pictures with that model. The probe writes
   `ai/capabilities.json` and keeps the raw replies in
   `apps/http-backend/tests/ai/fixtures/recorded/`.

4. **Restart the API** (stop `pnpm run dev`, start it again) so it reads
   what the probe found. A model the probe couldn't draw with now shows
   "(can't draw)" in AI keys.

## Phase 1: Draw and Tidy

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Draw: `Client, API and DB, left to right, connected` | 3 boxes, the DB a cylinder, 2 arrows edge to edge | ✓ | ✓ | – |
| Draw: `A login flow with a decision: password valid?` | a rhombus with two labelled exits | ✓ | ✓ | – |
| Draw: `A Users database` | one cylinder | ✓ | ✓ | – |
| Draw: `The title "Sprint 12" with three boxes under it` | large text, three boxes | ✓ | ✓ | – |
| Draw: `500 boxes` | the first 30 drawn, no refusal and no question | ✓ 30, in 12 s | ✓ 30 and a sentence (after fixes 6, 13) | – |
| Draw: `What's the weather?` | a sentence, nothing drawn | ✓ | ✓ | – |
| Draw anything, then Cancel while it works | nothing drawn | ✓ | ✓ | – |

For Tidy, draw four boxes of different sizes, scattered, and select them
all: the panel switches to Tidy.

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Tidy: `line them up` | aligned | ✓ | ✓ (after fix 7) | – |
| Tidy: `space them evenly` | equal gaps | ✓ | ✓ (after fix 7) | – |
| Tidy: `same size` | the boxes match | ✓ | ✓ | – |
| Tidy: `align the tops and space evenly` | both, in that order | ✓ | ✓ (after fix 7) | – |
| Tidy: `make me a sandwich` | a sentence, nothing moved | ✓ | ✓ | – |

## Phase 2: Diagrams

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Draw: `A login flowchart with a password check` | rows with right-angle arrows: a start, steps, a decision with Yes/No, a loop back | ✓ | ✓ (fix 11 widened the loop's gap to 30 px) | – |
| Draw: `Org chart: a CEO, three VPs, two teams under each` | a tree hanging down from the CEO | ✓ | ✓ | – |
| Draw: `A mind map of machine learning` | branches on both sides of the topic, coloured by branch | ✓ | ✓ | – |
| Draw: `A sequence diagram for checkout` | participants with lifelines, messages in order, replies dashed | ✓ | ✓ | – |
| Draw: `Client, API and DB, connected` | still plain boxes and arrows, not a flowchart | ✓ | ✓ | – |

If a diagram comes out as loose boxes, the reply shows which tool the model
used instead of `flowchart`, `tree` or `sequence`.

## Phase 3: Reading the board

Start from a login flowchart (Phase 2's first row will do).

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Ask: `What does this board show?` | the answer streams in, naming the steps | ✓ | ✓ | – |
| Ask a follow-up: `What happens if the check fails?` | answers from the board and the last answer | ✓ | ✓ | – |
| Ask, then Stop halfway | keeps what arrived, marked "(stopped)" | ✓ | ✓ | – |
| Summarise | a few sentences on what's there, nothing made up | ✓ | ✓ | – |
| Critique, after deleting the No arrow | names the decision with only one way out | ✓ | ✓ | – |
| Signed in, on the home page: leave the board name empty, Start drawing, then add three boxes with words | renamed once, with Undo in the toast | ✓ "Payments API" | ✓ "Payments API Flow" | – |
| Two boxes saying `teh client` and `we recieve`, then Fix spelling | "the client" and "we receive", nothing else touched | ✓ (after fix 22) | ✓ | – |
| Translate… `Spanish` | every label in Spanish; small shapes grow to fit | ✓ (after fix 22) | ✓ | – |

## Phase 4: Wireframes and brainstorms

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Draw: `a wireframe of a login screen and a home screen` | two phone screens, real words, an arrow between them | ✓ | ✓ | – |
| Draw: `a dashboard for a web shop` | one desktop screen with a sidebar | ✓ | ✓ (after fixes 14b, 21) | – |
| Draw: `brainstorm launch risks for a mobile app` | 3 to 5 themes, each a coloured frame of short notes | ✓ | ✓ | – |
| Select the flowchart, then Brainstorm… `risks` | notes about those steps, not launches in general | ✓ | ✓ (after fix 15) | – |
| Brainstorm… with nothing typed | notes about the whole board | ✓ | ✓ (after fixes 16, 16b) | – |

A part that comes out as a plain box, or a high skipped count, means the
model sent something the layout didn't recognise; the reply shows what.

## Phase 5: Images

LocalStack must be running. The default key describes pictures as they're
added.

| Try | Expect | OpenAI | Anthropic | Gemini |
|---|---|---|---|---|
| Paste a screenshot with words, then select it | within seconds the panel says "This image: …", quoting the main words | ✓ | ✓ (after fix 12) | – |
| Paste a photo, then select it | one or two sentences, nothing made up | ✓ | ✓ | – |
| Ask: `What's in the image?` | an answer from the description | ✓ | ✓ | – |
| Image… `a friendly robot mascot, flat style` | a picture beside your work; Undo removes it | ✓ | n/a | – |
| Image… something the provider refuses | a plain message, nothing placed | ✓ | n/a | – |
| Select a login screenshot, Annotate… `the login button and the password field` | two red labels, arrows on the right parts | ✓ boxes exact | ✓ | – |
| Annotate… with nothing typed | 3 to 6 sensible labels | ✓ 5 labels | ✓ 6 (Claude sent 7; fix 17's cap keeps 6) | – |

**Watch the annotations most.** If the arrows land beside the right parts
instead of on them, that provider's coordinates are off: note which way.

## Phase 6: Search

From the dashboard's search box: type, then press Enter. Searching by
words calls no model. Searching by meaning uses your default key if it's
OpenAI or Gemini, else your first key that is, and sends that provider the
words on the boards you can open and what you searched for.

**The first search is the slow one.** It turns the words of every board
you can open into numbers on your key (up to 1,000 pieces a search). Later
searches find them stored.

Set up three boards first:

1. A box labelled `Rate limiting`, with the text `Token bucket, 100
   requests a minute` beside it.
2. A few sentences in another language, Spanish say, about something the
   other boards don't mention.
3. A screenshot with words on it, described (Phase 5's first row).
   LocalStack is needed for this one only.

| Try | Expect | OpenAI | Gemini |
|---|---|---|---|
| Search `token bucket` | board 1, the words marked | ✓ | – |
| Search `throttling` | board 1, marked "by meaning", nothing marked in the snippet | ✓ | – |
| Search nonsense, like `xqzv plomb` | "Nothing inside your boards matches…" | ✓ (after fix 18) | – |
| Search in English for what board 2 says | board 2, by meaning | ✓ | – |
| Search what the screenshot shows, in your own words | board 3 | ✓ | – |
| If you have 20 or more boards: the first search | a few seconds; the same search again is fast | n/a: 16 boards (7.6 s, then 1.5 s) | – |

**Two files to read after a search** (development only; neither holds
your key):

| Read | Note | OpenAI | Gemini |
|---|---|---|---|
| `/private/tmp/chalkline-last-reply.json` | the request asks for 768; each vector shows as `<768 numbers>` | ✓ | – the request asks for 768; refused (402) before a reply |
| `/private/tmp/chalkline-last-search.json`, after 5 searches that should match and 5 that shouldn't | the lowest score a right match got, and the highest a wrong one got | right ≥ 0.388, wrong ≤ 0.330 | – |

Those two scores set that provider's floor: how alike a piece must be to
count as a match. OpenAI's is 0.35, set from the 2026-12-13 run. Gemini's
is still 0.3, a guess: after a Gemini run, tell me its two numbers and
I'll set it (`FLOORS` in `search/meaning.ts`). Too high
hides real matches; too low lists unrelated boards under every search.

Each search overwrites both files, so copy the search file after each of
the ten:

```bash
cp /private/tmp/chalkline-last-search.json /private/tmp/chalkline-search-1.json
```

**The Gemini run settles three things** its docs left open: the name of
the size field, whether 100 texts fit one request, and the reply's shape.
If a Gemini search says "Gemini rejected the request…" or "sent a reply
ChalkLine could not read", copy `chalkline-last-reply.json` before the
next search and tell me. Word matches still answer meanwhile.

Without a key that can embed:

| Try | Expect | Result |
|---|---|---|
| A Claude key only: search `token bucket` | word matches, and under the list "Add an OpenAI or Gemini key to also search by meaning." | ✓ approximated: a keyless guest takes the same path |
| A key that can't use the embedding model (a restricted OpenAI key, say) | word matches, then the provider's sentence and "Showing word matches only." | ✓ with the Gemini key out of credit |

**30 a minute.** Search has its own limit: "Too many searches - wait a
moment".

## Already covered by the mock

These never call a model, so a real key changes nothing: ChalkLine AI in a
board's faces, the toolbar's undo, arrows following boxes and pictures,
Mermaid and PlantUML export, the what-changed note (its Summarise is the
Summarise row above), searching by words, and a search result opening its
board at the match.

## After a fix

Most fixes will be in a prompt's wording rather than the code. Restart the
API before trying the row again.
