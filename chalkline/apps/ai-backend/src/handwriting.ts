import { z } from "zod";
import { MAX_TEXT_LENGTH, SHAPE_DATA } from "@repo/common/protocol";
import { FONT, LINE_HEIGHT, type NewShape } from "./drawTools";
import type { Tool, ToolCall } from "./types";

/** The smallest and largest text a note is typed in, whatever the size of its handwriting. */
export const MIN_NOTE_SIZE = 12;
export const MAX_NOTE_SIZE = 72;

// loose on purpose, like set_text: a call that fails the schema is dropped whole, so limits are kept in code
export const HANDWRITING_TOOLS: Tool[] = [
  {
    name: "write_text",
    description: 'The words written in one picture. ref is the picture\'s number in the order given, like "2" for the second.',
    schema: z.object({ ref: z.string(), text: z.string() }),
  },
];

/** What the model is asked, beside the pictures: how many there are, since its only way to name one is by its place. */
export function handwritingPrompt(count: number): string {
  return count === 1
    ? "There is 1 picture. Copy out what is written in it."
    : `There are ${count} pictures, numbered 1 to ${count} in the order given. Copy out what is written in each.`;
}

/**
 * What was read, by note: the words of note i at index i, or undefined when
 * none were found. A model names a picture only by its number, so it can't
 * reach anything it wasn't sent; a number that is no picture's is dropped,
 * and the first answer for a picture decides.
 */
export function readNotes(calls: ToolCall[], count: number): (string | undefined)[] {
  const texts = new Array<string | undefined>(count).fill(undefined);
  const answered = new Set<number>();
  for (const call of calls) {
    if (call.name !== "write_text") continue;
    const { ref, text } = call.args as { ref: string; text: string };
    const index = Number(ref.trim().replace(/^\[(.*)\]$/, "$1")) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= count || answered.has(index)) continue;
    answered.add(index);
    // each line without the spaces a model leaves at its end, and no blank lines around the note
    const words = text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
    if (words && words.length <= MAX_TEXT_LENGTH) texts[index] = words;
  }
  return texts;
}

export type NotePlace = { box: { x: number; y: number; width: number; height: number }; color: string };

/**
 * The notes that were read, as text shapes: each at its note's top-left
 * corner in whole pixels, in the note's colour and the default font, as tall
 * as the handwriting was - the note's height shared between the lines read.
 * `read[i]` says which note shape i is.
 */
export function toTexts(notes: NotePlace[], texts: (string | undefined)[]): { shapes: NewShape[]; read: number[] } {
  const shapes: NewShape[] = [];
  const read: number[] = [];
  notes.forEach((note, i) => {
    const text = texts[i];
    if (!text) return;
    const lines = text.split("\n").length;
    const fontSize = Math.round(Math.min(MAX_NOTE_SIZE, Math.max(MIN_NOTE_SIZE, note.box.height / lines / LINE_HEIGHT)));
    const data = { x: Math.round(note.box.x), y: Math.round(note.box.y), text, fontSize, fontFamily: FONT, color: note.color };
    if (!SHAPE_DATA.text.safeParse(data).success) return;
    shapes.push({ type: "text", data });
    read.push(i);
  });
  return { shapes, read };
}
