/** The server can't measure text, so a character is taken as this share of the font size. */
export const CHAR_WIDTH = 0.55;

export const widthOf = (text: string, fontSize: number) => text.length * fontSize * CHAR_WIDTH;

/**
 * Lines of text that fit `width`, as estimated: broken at spaces, a word too
 * long for a line broken where it overflows, line breaks kept. The same rule
 * the browser wraps a box's words by (draw/labels.ts), so a box sized from
 * these lines holds the words the browser lays out in it.
 */
export function wrap(text: string, width: number, fontSize: number): string[] {
  // a hair over, so words that fill the width exactly aren't lost to floating point
  const fits = (s: string) => widthOf(s, fontSize) <= width + 1e-9;
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (!word) continue;
      const tried = line ? `${line} ${word}` : word;
      if (fits(tried)) {
        line = tried;
        continue;
      }
      if (line) lines.push(line);
      // by characters, so an emoji is never cut in half
      let chars = Array.from(word);
      while (!fits(chars.join("")) && chars.length > 1) {
        // the longest start of the word that fits, at least one character so this always ends
        let at = 1;
        while (at < chars.length - 1 && fits(chars.slice(0, at + 1).join(""))) at++;
        lines.push(chars.slice(0, at).join(""));
        chars = chars.slice(at);
      }
      line = chars.join("");
    }
    lines.push(line);
  }
  return lines;
}

/** At most `max` characters, cut at a space where one is near the end, with an ellipsis if cut; never splits an emoji. */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space >= cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** As much of `text` as fits `width` at `fontSize`, as estimated, cut as clip cuts. */
export function clipTo(text: string, width: number, fontSize: number): string {
  let most = Array.from(text).length;
  while (most > 1 && widthOf(clip(text, most), fontSize) > width + 1e-9) most--;
  return clip(text, most);
}
