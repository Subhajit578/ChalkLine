import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SEARCH_QUERY, SearchSchema } from "@repo/common/types";
import { MAX_RESULTS, MAX_TERMS, SNIPPET_CHARS, fold, fuse, likePatterns, rankWords, resultSnippet, scoreWords, snippetOf, startsWord, termsOf, type Hit } from "../../src/search/match";

test("fold and termsOf: a search is its words, whatever the case, the accents' form or the punctuation", () => {
  assert.equal(fold("Rate LIMITING"), "rate limiting");
  // "é" as one character and as "e" with an accent fold to the same thing; so does a full-width letter
  assert.equal(fold("Café"), fold("CAFÉ"));
  assert.equal(fold("ＡＢ"), "ab");
  assert.deepEqual(termsOf("  Rate-limiting, (v2)!  "), ["rate", "limiting", "v2"]);
  assert.deepEqual(termsOf("token Token TOKEN bucket"), ["token", "bucket"]);
  assert.deepEqual(termsOf("100% of user_ids"), ["100", "of", "user", "ids"]);
  assert.deepEqual(termsOf("!!! … →"), []);
  assert.deepEqual(termsOf("限流 トークン नमस्ते"), ["限流", "トークン", "नमस्ते"]);
  assert.equal(termsOf("one two three four five six seven eight nine ten").length, MAX_TERMS);
  assert.deepEqual(termsOf("one two three four five six seven eight nine ten").at(-1), "eight");
});

test("likePatterns: a term is looked for as written, its wildcards escaped", () => {
  assert.deepEqual(likePatterns(["rate", "v2"]), ["%rate%", "%v2%"]);
  assert.deepEqual(likePatterns(["100%", "a_b", "c\\d"]), ["%100\\%%", "%a\\_b%", "%c\\\\d%"]);
  assert.deepEqual(likePatterns([]), []);
});

test("startsWord: a term matches where a word begins, not in its middle", () => {
  assert.ok(startsWord("Authentication service", "auth"));
  assert.ok(!startsWord("OAuth tokens", "auth"));
  assert.ok(startsWord("OAuth tokens", "oauth"));
  for (const text of ["rate-limiting", "(limiting)", "first line\nlimiting", "rate/limiting", "“limiting”", "limiting"]) assert.ok(startsWord(text, "limit"), text);
  for (const text of ["unlimiting", "delimiting", "9limiting", "rélimiting"]) assert.ok(!startsWord(text, "limit"), text);
  // a script written without spaces has no word beginnings to go by (terms as a search gives them: folded)
  const term = (q: string) => termsOf(q)[0]!;
  assert.ok(startsWord("我们需要限流策略", term("限流")));
  assert.ok(startsWord("レート制限とトークンバケット", term("トークン")));
  assert.ok(startsWord("ระบบจำกัดอัตรา", term("จำกัด")));
  // marks stay with their letter
  assert.ok(startsWord("नमस्ते दुनिया", term("दुनिया")));
  assert.ok(!startsWord("नमस्ते", term("स्ते")));
  // nothing a term holds is read as a pattern
  assert.ok(startsWord("c++ (and .net)", "c"));
  assert.ok(!startsWord("abc", ".b"));
});

test("scoreWords: every term must begin a word; whole words and the phrase as typed count for more", () => {
  const terms = termsOf("rate limit");
  assert.equal(scoreWords("Rate limit", terms), 3 + 3 + 4);
  assert.equal(scoreWords("Rate limiting", terms), 3 + 2 + 4);
  assert.equal(scoreWords("Limit the rate", terms), 3 + 3);
  assert.equal(scoreWords("Limits and rates", terms), 2 + 2);
  assert.equal(scoreWords("Rate card", terms), 0);
  assert.equal(scoreWords("Unlimited rate", terms), 0);
  assert.equal(scoreWords("Rate —\n limit", terms), 3 + 3 + 4);
  assert.equal(scoreWords("anything", []), 0);
  // read folded, as the database read it
  assert.equal(scoreWords("CAFÉ Menu", termsOf("café")), 3);
  assert.equal(scoreWords("İstanbul office", termsOf("İstanbul")), 3);
});

test("rankWords: the best match first, and of two equal ones the shorter piece", () => {
  const piece = (id: number, text: string) => ({ id, text });
  const ranked = rankWords(
    [piece(1, "Limits and rates"), piece(2, "Rate limit for the public API, per key and per minute"), piece(3, "Nothing here"), piece(4, "Rate limit"), piece(5, "Limit the rate")],
    termsOf("rate limit"),
  );
  assert.deepEqual(ranked.map((p) => p.id), [4, 2, 5, 1]);
  // the same score and length: the newer piece
  assert.deepEqual(rankWords([piece(1, "token"), piece(2, "token")], ["token"]).map((p) => p.id), [2, 1]);
});

test("snippetOf: about a line round the first match, cut at spaces, the terms marked", () => {
  const short = snippetOf("Rate limiting\nToken bucket, 100 requests a minute", termsOf("token rate"));
  assert.deepEqual(short, [{ text: "Rate", hit: true }, { text: " limiting · " }, { text: "Token", hit: true }, { text: " bucket, 100 requests a minute" }]);

  const filler = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor ".repeat(6);
  const long = `${filler}Throttling protects the upstream service ${filler}`;
  const parts = snippetOf(long, ["throttl", "upstream"]);
  const shown = parts.map((p) => p.text).join("");
  assert.ok(shown.startsWith("…") && shown.endsWith("…"), shown);
  assert.ok(shown.length <= SNIPPET_CHARS + 2, String(shown.length));
  assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ["Throttl", "upstream"]);
  // cut at spaces: every word shown is a whole word of the text
  const words = new Set(long.split(" "));
  for (const word of shown.replace(/…/g, "").trim().split(" ")) assert.ok(words.has(word), word);

  // every marked part is a term, even when one term begins another and the window ends inside a match
  const repeated = snippetOf("rate ".repeat(80), ["rate", "rat"]);
  assert.ok(repeated.filter((p) => p.hit).length > 5 && repeated.filter((p) => p.hit).every((p) => p.text === "rate"));
  // nothing found to mark (a match by meaning): the piece's opening
  const opening = snippetOf(long, ["zebra"]);
  assert.ok(opening[0]!.text.startsWith("lorem ipsum") && !opening.some((p) => p.hit) && opening.at(-1)!.text === "…");
  assert.deepEqual(snippetOf("Short piece", []), [{ text: "Short piece" }]);
  // found by meaning alone, a result marks nothing, though one of the words searched is in it: "recruiting new staff" marked "new" here
  const signups: Hit = { id: 1, roomId: 1, shapeIds: ["s1"], text: `${filler}Goal: 5,000 new sign-ups` };
  const byMeaning = resultSnippet({ best: signups, by: "meaning", more: 0 }, termsOf("recruiting new staff"));
  assert.ok(byMeaning[0]!.text.startsWith("lorem ipsum") && !byMeaning.some((p) => p.hit));
  assert.deepEqual(resultSnippet({ best: signups, by: "words", more: 0 }, ["new"]).filter((p) => p.hit), [{ text: "new", hit: true }]);
  // never through an emoji, with or without spaces to cut at
  for (const text of ["😀".repeat(300), `${"😀 ".repeat(100)}target ${"😀 ".repeat(100)}`, `a${"😀".repeat(300)}`]) {
    for (const part of snippetOf(text, ["target"])) assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(part.text), JSON.stringify(part.text.slice(0, 12)));
  }
});

test("fuse: one row per board, by each piece's place in the two lists", () => {
  const hit = (id: number, roomId: number): Hit => ({ id, roomId, shapeIds: [`s${id}`], text: `piece ${id}` });
  assert.deepEqual(fuse([], []), []);
  // found both ways beats first place in one list
  const both = fuse([hit(1, 10), hit(2, 20)], [hit(3, 30), hit(2, 20)]);
  assert.deepEqual(both.map((r) => [r.best.id, r.by, r.more]), [[2, "both", 0], [3, "meaning", 0], [1, "words", 0]]);
  // a board's best piece stands for it, and the rest are counted
  const grouped = fuse([hit(1, 10), hit(2, 10), hit(3, 20)], [hit(4, 10)]);
  assert.deepEqual(grouped.map((r) => [r.best.roomId, r.best.id, r.by, r.more]), [[10, 4, "meaning", 2], [20, 3, "words", 0]]);
  // the same lists give the same rows; equal places go to the newer piece
  assert.deepEqual(fuse([hit(1, 10)], [hit(2, 20)]).map((r) => r.best.id), [2, 1]);
  const many = Array.from({ length: 30 }, (_, i) => hit(i + 1, i + 1));
  assert.equal(fuse(many, []).length, MAX_RESULTS);
  assert.deepEqual(fuse(many, []).map((r) => r.best.id), many.slice(0, MAX_RESULTS).map((h) => h.id));
});

test("SearchSchema: two to 200 characters, and nothing else in the body", () => {
  const message = (body: unknown) => {
    const parsed = SearchSchema.safeParse(body);
    return parsed.success ? null : parsed.error.issues[0]!.message;
  };
  assert.deepEqual(SearchSchema.parse({ q: "  rate limiting " }), { q: "rate limiting" });
  assert.equal(message({ q: "x".repeat(MAX_SEARCH_QUERY) }), null);
  for (const body of [{ q: "" }, { q: " a " }, { q: "x".repeat(MAX_SEARCH_QUERY + 1) }, {}, { q: 5 }, { q: "ok", roomId: "3" }, { q: "ok", roomIds: [3] }, null, "ok"]) {
    assert.match(message(body) ?? "", /^[A-Z][^"{}]+$/, JSON.stringify(body));
  }
});
