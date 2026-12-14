import { utterancesOf } from "../draw/speech.ts";

/** What a reading needs of the browser's voice; handed in, so a test can stand in for it. */
export type Synth<U> = { speak(utterance: U): void; cancel(): void };
type Spoken = { onstart: ((...args: never[]) => unknown) | null; onend: ((...args: never[]) => unknown) | null; onerror: ((...args: never[]) => unknown) | null };
/** What is being read (`key` is the reader's own name for it) and which of its lines; -1 until the first is heard. */
export type Reading = { key: string; line: number };

/**
 * Reads lines aloud, one short utterance after another: a long one is cut
 * off partway by Chrome. One reading at a time, since a browser has one
 * voice queue: a new one stops the last.
 */
export function createSpeaker<U extends Spoken>(synth: Synth<U>, utter: (text: string) => U) {
  let reading: Reading | null = null;
  let turn = 0;
  // Chrome can drop an utterance nothing holds, and then never says it ended
  const held = new Set<U>();
  const listeners = new Set<() => void>();
  const set = (next: Reading | null) => {
    reading = next;
    listeners.forEach((listener) => listener());
  };

  function stop() {
    if (!reading) return;
    turn++;
    held.clear();
    synth.cancel();
    set(null);
  }

  /** Starts now, inside the click that asked: iOS speaks for nothing later. */
  function read(key: string, lines: string[]) {
    stop();
    const mine = ++turn;
    const parts = lines.flatMap((text, line) => utterancesOf(text).map((part, i) => ({ part, line, first: i === 0 })));
    let at = 0;
    const next = () => {
      if (mine !== turn) return;
      const item = parts[at++];
      held.clear();
      if (!item) return set(null);
      const utterance = utter(item.part);
      held.add(utterance);
      let moved = false;
      // an utterance that fails is skipped; one that both fails and ends moves on once
      const move = () => {
        if (moved) return;
        moved = true;
        next();
      };
      utterance.onstart = () => {
        if (mine === turn && item.first) set({ key, line: item.line });
      };
      utterance.onend = move;
      utterance.onerror = move;
      synth.speak(utterance);
    };
    set({ key, line: -1 });
    next();
  }

  return {
    read,
    stop,
    current: () => reading,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

let page: ReturnType<typeof createSpeaker<SpeechSynthesisUtterance>> | null | undefined;
/** The page's one speaker, in the browser's default voice; null in a browser that can't speak. */
export function speaker() {
  if (page === undefined) {
    page = typeof window !== "undefined" && "speechSynthesis" in window ? createSpeaker(window.speechSynthesis, (text) => new SpeechSynthesisUtterance(text)) : null;
  }
  return page;
}
// for useSyncExternalStore
export const subscribeReading = (listener: () => void) => speaker()?.subscribe(listener) ?? (() => {});
export const currentReading = () => speaker()?.current() ?? null;
