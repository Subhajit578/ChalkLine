import { z } from "zod";
import { MAX_TEXT_LENGTH } from "@repo/common/protocol";
import { quote } from "./boardText";
import type { Tool, ToolCall, Usage } from "./types";

/** Items per model call: a board with more goes in several, one after another. */
export const WORDS_BATCH = 50;
/** No new batch starts after this long; what the earlier ones did is kept. */
export const WORDS_DEADLINE_MS = 120_000;

export type WordItem = { id: string; text: string };

export const WORD_TOOLS: Tool[] = [
  {
    name: "set_text",
    description: "Replace one item's text. ref is the item's number, like \"3\" for [3].",
    schema: z.object({ ref: z.string(), text: z.string() }),
  },
];

export function batchesOf<T>(items: T[], size = WORDS_BATCH): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

/** A batch as the model reads it: numbered from 1, each text quoted so it keeps to its line and inside the fence. */
export function wordsPrompt(batch: WordItem[], language?: string): string {
  return [
    ...(language ? [`Translate into: ${JSON.stringify(language)}`, ""] : []),
    "<board>",
    ...batch.map((item, i) => `[${i + 1}] ${quote(item.text)}`),
    "</board>",
  ].join("\n");
}

const QUOTED = /^".*"$/s;

/** The text without the quotes the prompt put around the item, when a model copies them (gpt-5.5 did, every time) and the item itself wasn't quoted. */
function unquoted(text: string, sent: string): string {
  if (!QUOTED.test(text) || QUOTED.test(sent)) return text;
  try {
    // a line break can also come raw between the quotes, which JSON.parse refuses
    return (JSON.parse(text.replace(/\n/g, "\\n")) as string).trim();
  } catch {
    return text;
  }
}

/**
 * The changes worth making from a batch's set_text calls, by shape id: a
 * model only ever names an item by its number in the batch, so it can't
 * reach a shape it wasn't sent. The last call for an item decides; it counts
 * when its text, trimmed and unquoted, is there, fits a shape and differs
 * from what was sent.
 */
export function filterChanges(batch: WordItem[], calls: ToolCall[]): WordItem[] {
  const last = new Map<number, string>();
  for (const call of calls) {
    if (call.name !== "set_text") continue;
    const { ref, text } = call.args as { ref: string; text: string };
    const index = Number(ref.trim().replace(/^\[(.*)\]$/, "$1")) - 1;
    if (Number.isInteger(index) && batch[index]) last.set(index, unquoted(text.trim(), batch[index].text.trim()));
  }
  return [...last]
    .filter(([i, text]) => text && text.length <= MAX_TEXT_LENGTH && text !== batch[i]!.text.trim())
    .sort(([a], [b]) => a - b)
    .map(([i, text]) => ({ id: batch[i]!.id, text }));
}

/**
 * Each batch through `work` in turn: what they changed, what they cost, and
 * how many items went unanswered. The first batch failing, or a cancel, is
 * the request's failure; a later one failing, or the deadline passing, keeps
 * what came before.
 */
export async function runBatches(
  items: WordItem[],
  work: (batch: WordItem[]) => Promise<{ changes: WordItem[]; usage: Usage }>,
  until: number,
  cancelled: () => boolean
): Promise<{ changes: WordItem[]; skipped: number; usage: Usage }> {
  const changes: WordItem[] = [];
  const usage = { input: 0, output: 0 };
  let answered = 0;
  for (const batch of batchesOf(items)) {
    if (answered > 0 && Date.now() >= until) break;
    try {
      const done = await work(batch);
      changes.push(...done.changes);
      usage.input += done.usage.input;
      usage.output += done.usage.output;
      answered += batch.length;
    } catch (err) {
      if (answered === 0 || cancelled()) throw err;
      break;
    }
  }
  return { changes, skipped: items.length - answered, usage };
}
