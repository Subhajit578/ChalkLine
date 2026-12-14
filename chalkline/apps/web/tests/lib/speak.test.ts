import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeaker } from "../../lib/speak.ts";

type Said = { text: string; onstart: (() => void) | null; onend: (() => void) | null; onerror: (() => void) | null };

/** A speaker on a stand-in voice: what it was asked to say, in order, and how often it was cut short. */
function standIn() {
  const said: Said[] = [];
  let cancels = 0;
  const speaker = createSpeaker<Said>(
    { speak: (u) => void said.push(u), cancel: () => void cancels++ },
    (text) => ({ text, onstart: null, onend: null, onerror: null }),
  );
  /** The voice starts and finishes whatever it was last given. */
  const finish = () => {
    const u = said.at(-1)!;
    u.onstart!();
    u.onend!();
  };
  return { speaker, said, finish, cancels: () => cancels };
}

test("lines are said one at a time, in order, and the reading ends after the last", () => {
  const { speaker, said, finish } = standIn();
  const seen: (string | null)[] = [];
  speaker.subscribe(() => seen.push(speaker.current() && `${speaker.current()!.key} ${speaker.current()!.line}`));
  speaker.read("board", ["One.", "Two.", "Three."]);
  // the first starts inside the call itself, and only the first
  assert.deepEqual(said.map((u) => u.text), ["One."]);
  assert.deepEqual(speaker.current(), { key: "board", line: -1 });
  finish();
  assert.deepEqual(said.map((u) => u.text), ["One.", "Two."]);
  finish();
  finish();
  assert.deepEqual(said.map((u) => u.text), ["One.", "Two.", "Three."]);
  assert.equal(speaker.current(), null);
  assert.deepEqual(seen, ["board -1", "board 0", "board 1", "board 2", null]);
});

test("a line moves on as its first utterance starts, not for each piece of a long line", () => {
  const { speaker, said, finish } = standIn();
  const long = `${"word ".repeat(40).trim()}. ${"more ".repeat(40).trim()}.`;
  speaker.read("board", [long, "Short."]);
  assert.ok(said[0]!.text.length <= 160);
  said[0]!.onstart!();
  const first = speaker.current();
  assert.deepEqual(first, { key: "board", line: 0 });
  said[0]!.onend!();
  // the long line's later pieces: still the same line, and the very same object, so nothing was told
  while (said.at(-1)!.text !== "Short.") {
    said.at(-1)!.onstart!();
    assert.equal(speaker.current(), first);
    said.at(-1)!.onend!();
  }
  assert.ok(said.length > 3);
  finish();
  assert.equal(said.map((u) => u.text).join(" "), `${long} Short.`);
  assert.equal(speaker.current(), null);
});

test("stop in the middle cuts the voice short and starts nothing more", () => {
  const { speaker, said, finish, cancels } = standIn();
  speaker.read("board", ["One.", "Two.", "Three."]);
  finish();
  speaker.stop();
  assert.equal(cancels(), 1);
  assert.equal(speaker.current(), null);
  // the browser tells the cut-off utterance it failed, and some say it ended too
  said[1]!.onerror!();
  said[1]!.onend!();
  assert.equal(said.length, 2);
  // nothing to stop is not a cancel: a cancel just before speaking can swallow what follows
  speaker.stop();
  assert.equal(cancels(), 1);
});

test("an utterance that fails is skipped, once, and the next is said", () => {
  const { speaker, said } = standIn();
  speaker.read("board", ["One.", "Two.", "Three."]);
  said[0]!.onerror!();
  said[0]!.onend!();
  assert.deepEqual(said.map((u) => u.text), ["One.", "Two."]);
});

test("a second reading stops the first", () => {
  const { speaker, said, finish, cancels } = standIn();
  speaker.read("board", ["One.", "Two."]);
  speaker.read("answer:3", ["Other."]);
  assert.equal(cancels(), 1);
  assert.deepEqual(said.map((u) => u.text), ["One.", "Other."]);
  // the first reading's utterance ending now changes nothing
  said[0]!.onend!();
  assert.deepEqual(said.map((u) => u.text), ["One.", "Other."]);
  said[1]!.onstart!();
  assert.deepEqual(speaker.current(), { key: "answer:3", line: 0 });
  finish();
  assert.equal(speaker.current(), null);
});

test("nothing to read ends at once, and a listener can leave", () => {
  const { speaker, said } = standIn();
  let told = 0;
  const leave = speaker.subscribe(() => told++);
  speaker.read("board", []);
  assert.equal(said.length, 0);
  assert.equal(speaker.current(), null);
  assert.equal(told, 2);
  leave();
  speaker.read("board", ["One."]);
  assert.equal(told, 2);
});
