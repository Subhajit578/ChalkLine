import type { Point } from "./flow";

/**
 * A sequence diagram's geometry, from sizes alone: participants in a row,
 * each with a lifeline down from its box, and each message an arrow between
 * two lifelines, a row below the one before, its words above it in the gap
 * it leaves its sender through, so no lifeline runs through them. A message
 * to yourself loops out to the right and back, its words beside the loop.
 * Either way the words are nearer their own arrow than any lifeline, which
 * is how the board tells whose they are. Pure arithmetic; drawTools.ts
 * turns it into shapes.
 */

export type Size = { width: number; height: number };
export type SequenceMessage = { from: number; to: number; words: Size };
export type SequenceLayout = {
  /** each participant's centre, in whole pixels; every box is `height` tall */
  boxes: Point[];
  height: number;
  /** where the lifelines end, below the last message */
  bottom: number;
  /** each message's arrow, from one lifeline to the other, or out and back */
  arrows: Point[][];
  /** the centre of each message's words */
  words: Point[];
};

const BOX_GAP = 40; // between neighbouring boxes
const PAD = 10; // between a message's words and the lifelines either side
const ROW_GAP = 20; // between one message and the next
const WORDS_GAP = 6; // between a message's words and its arrow
const LOOP = { w: 30, h: 26 }; // a message to yourself

export function layoutSequence(participants: Size[], messages: SequenceMessage[]): SequenceLayout {
  const height = Math.max(...participants.map((p) => p.height));
  // from each lifeline to the next: room for their boxes, then widened until every message's words fit
  const gaps = participants.slice(1).map((p, i) => participants[i]!.width / 2 + p.width / 2 + BOX_GAP);
  const side = (m: SequenceMessage) => (m.from < m.to ? m.from : m.from - 1);
  for (const m of messages) {
    const [gap, room] = m.from === m.to ? [m.from, LOOP.w + WORDS_GAP + m.words.width + PAD] : [side(m), m.words.width + 2 * PAD];
    // a loop on the last lifeline has nothing to its right
    if (gap < gaps.length) gaps[gap] = Math.max(gaps[gap]!, room);
  }
  const x = [participants[0]!.width / 2];
  gaps.forEach((g, i) => x.push(x[i]! + g));
  const at = x.map(Math.round);

  let below = height; // the bottom of whatever came last
  const arrows: Point[][] = [];
  const words: Point[] = [];
  for (const m of messages) {
    const [a, b] = [at[m.from]!, at[m.to]!];
    if (m.from === m.to) {
      const half = Math.ceil(Math.max(LOOP.h, m.words.height) / 2);
      const mid = below + ROW_GAP + half;
      const [top, end] = [mid - LOOP.h / 2, mid + LOOP.h / 2];
      arrows.push([{ x: a, y: top }, { x: a + LOOP.w, y: top }, { x: a + LOOP.w, y: end }, { x: a, y: end }]);
      words.push({ x: a + LOOP.w + WORDS_GAP + m.words.width / 2, y: mid });
      below = mid + half;
    } else {
      const y = below + ROW_GAP + m.words.height + WORDS_GAP;
      arrows.push([{ x: a, y }, { x: b, y }]);
      words.push({ x: (at[side(m)]! + at[side(m) + 1]!) / 2, y: y - WORDS_GAP - m.words.height / 2 });
      below = y;
    }
  }
  return { boxes: at.map((cx) => ({ x: cx, y: height / 2 })), height, bottom: below + ROW_GAP, arrows, words };
}
