/** Text as search compares it: one form for each character (NFKC), in lower case. Ours, not the database's, so it doesn't depend on how the database was set up. */
export const fold = (text: string) => text.normalize("NFKC").toLowerCase();

export const MAX_TERMS = 8;
export const SNIPPET_CHARS = 140;
export const MAX_RESULTS = 20;

// what a word is made of; marks too, or Devanagari and Bengali words would break at every vowel sign
const WORD = "\\p{L}\\p{M}\\p{N}";
const NO_SPACES = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words of a search: its runs of letters and digits, folded, each once, the first few. */
export function termsOf(q: string): string[] {
  return [...new Set(fold(q).match(new RegExp(`[${WORD}]+`, "gu")) ?? [])].slice(0, MAX_TERMS);
}

/** Each term as a LIKE pattern finding it anywhere, its own wildcards escaped. */
export const likePatterns = (terms: string[]) => terms.map((term) => `%${term.replace(/[\\%_]/g, "\\$&")}%`);

// where a word begins; a script written without spaces has no such place, so its terms match anywhere
const opening = (term: string) => (NO_SPACES.test(term) ? "" : `(?<![${WORD}])`);

/** Whether a folded term is found in the text where a word begins: "auth" in "authentication", not in "OAuth". */
export const startsWord = (text: string, term: string) => new RegExp(opening(term) + escaped(term), "u").test(fold(text));

/**
 * How well a piece matches the words searched: 0 unless every term begins a
 * word in it. A term that is a whole word counts more than one that only
 * begins one, and the terms together, in the order typed, count most.
 * Read folded, as the database's LIKE read it.
 */
export function scoreWords(text: string, terms: string[]): number {
  const folded = fold(text);
  let score = 0;
  for (const term of terms) {
    if (!startsWord(folded, term)) return 0;
    score += new RegExp(`${opening(term)}${escaped(term)}(?![${WORD}])`, "u").test(folded) ? 3 : 2;
  }
  if (terms.length > 1 && new RegExp(opening(terms[0]!) + terms.map(escaped).join(`[^${WORD}]+`), "u").test(folded)) score += 4;
  return score;
}

/** The pieces where every term begins a word, best first. Of two equal scores the shorter piece wins: its match is denser. */
export function rankWords<T extends { id: number; text: string }>(pieces: T[], terms: string[]): T[] {
  return pieces
    .map((piece) => ({ piece, score: scoreWords(piece.text, terms) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.piece.text.length - b.piece.text.length || b.piece.id - a.piece.id)
    .map(({ piece }) => piece);
}

export type SnippetPart = { text: string; hit?: true };

/**
 * A line of a piece to show in a result: about SNIPPET_CHARS around the
 * first term found, cut at spaces, in parts so the terms can be marked.
 * With nothing found (a match by meaning), the piece's opening.
 */
export function snippetOf(text: string, terms: string[]): SnippetPart[] {
  const line = text.replace(/\s*\n\s*/g, " · ");
  // on the words as written, so the marks land on them; a letter whose lower case is longer (İ) goes unmarked
  const found = terms
    .flatMap((term) => [...line.matchAll(new RegExp(opening(term) + escaped(term), "giu"))].map((m) => ({ from: m.index, to: m.index + m[0].length })))
    .sort((a, b) => a.from - b.from || b.to - a.to);
  const first = found[0] ?? { from: 0, to: 0 };
  let start = 0;
  let end = line.length;
  if (line.length > SNIPPET_CHARS) {
    start = Math.max(0, first.from - 40);
    if (start > 0) {
      const space = line.indexOf(" ", start);
      start = space !== -1 && space < first.from ? space + 1 : start;
    }
    end = Math.min(line.length, start + SNIPPET_CHARS);
    if (end < line.length) {
      const space = line.lastIndexOf(" ", end);
      if (space > first.to) end = space;
    }
    // never through the middle of an emoji
    const low = (at: number) => at > 0 && at < line.length && (line.charCodeAt(at) & 0xfc00) === 0xdc00;
    if (low(start)) start++;
    if (low(end)) end--;
  }
  const parts: SnippetPart[] = [];
  const add = (from: number, to: number, hit?: true) => {
    if (to > from) parts.push({ text: line.slice(from, to), ...(hit && { hit }) });
  };
  let at = start;
  for (const { from, to } of found) {
    // whole terms only: one the window cuts, or inside one already marked, isn't marked
    if (from < at || to > end) continue;
    add(at, from);
    add(from, to, true);
    at = to;
  }
  add(at, end);
  if (start > 0) parts.unshift({ text: "…" });
  if (end < line.length) parts.push({ text: "…" });
  return parts;
}

/** A piece that matched. */
export type Hit = { id: number; roomId: number; shapeIds: string[]; text: string };
export type Found = { best: Hit; by: "words" | "meaning" | "both"; more: number };

/** A result's line. Found by meaning alone, it marks nothing: one of the words searched may be in it, but the words didn't find it. */
export const resultSnippet = ({ best, by }: Found, terms: string[]) => snippetOf(best.text, by === "meaning" ? [] : terms);

/**
 * Word matches and meaning matches, each best first, as one row per board,
 * best first. Reciprocal rank fusion: a piece scores by its place in each
 * list, so a score from one never has to be compared with the other's.
 */
export function fuse(words: Hit[], meaning: Hit[]): Found[] {
  const pieces = new Map<number, { hit: Hit; score: number; words: boolean; meaning: boolean }>();
  const add = (list: Hit[], kind: "words" | "meaning") =>
    list.forEach((hit, place) => {
      const piece = pieces.get(hit.id) ?? { hit, score: 0, words: false, meaning: false };
      piece.score += 1 / (60 + place + 1);
      piece[kind] = true;
      pieces.set(hit.id, piece);
    });
  add(words, "words");
  add(meaning, "meaning");
  const boards = new Map<number, { hit: Hit; words: boolean; meaning: boolean }[]>();
  for (const piece of [...pieces.values()].sort((a, b) => b.score - a.score || b.hit.id - a.hit.id)) {
    boards.set(piece.hit.roomId, [...(boards.get(piece.hit.roomId) ?? []), piece]);
  }
  return [...boards.values()].slice(0, MAX_RESULTS).map(([best, ...rest]) => ({
    best: best!.hit,
    by: best!.words && best!.meaning ? "both" : best!.words ? "words" : "meaning",
    more: rest.length,
  }));
}
