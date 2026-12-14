import { z } from "zod";
import type { Tool } from "./types";

/** A board name's limit, counted as `RoomName` in @repo/common counts it: in UTF-16 units. */
export const TITLE_MAX = 20;
/** Names tried before giving up: "Title", then "Title 2" up to "Title 5". */
export const TITLE_TRIES = 5;

export const TITLE_TOOLS: Tool[] = [
  {
    name: "set_title",
    description: "Name the whiteboard: 2 to 4 words, at most 20 characters.",
    schema: z.object({ title: z.string().max(60) }),
  },
];

// what a board name can't hold (RoomName's / \ ? # %), quotes, and anything unprintable
const UNWANTED = /["'`“”‘’«»/\\?#%\p{Cc}]/gu;
const LOOSE_ENDS = /^[\s\-–—•*.,:;!…]+|[\s\-–—•*.,:;!…]+$/gu;

/** `text` in at most `max` units, cut after a word where one fits, never inside a character. */
function fit(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = "";
  for (const word of text.split(" ")) {
    const longer = kept ? `${kept} ${word}` : word;
    if (longer.length > max) break;
    kept = longer;
  }
  if (!kept) {
    for (const char of text) {
      if (kept.length + char.length > max) break;
      kept += char;
    }
  }
  return kept.replace(LOOSE_ENDS, "");
}

/** The model's title as a board name, or null when too little of it is left. */
export function cleanTitle(raw: string): string | null {
  const title = fit(raw.replace(/\s+/g, " ").replace(UNWANTED, "").replace(/ {2,}/g, " ").replace(LOOSE_ENDS, ""), TITLE_MAX);
  return title.length >= 3 ? title : null;
}

/** The name to try on the nth attempt: the title, then "Title 2", "Title 3"…, the title shortened to make room. */
export function nextFree(title: string, attempt: number): string {
  if (attempt <= 1) return title;
  const suffix = ` ${attempt}`;
  return `${fit(title, TITLE_MAX - suffix.length)}${suffix}`;
}
