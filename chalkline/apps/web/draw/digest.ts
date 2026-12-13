import type { Diagram, NodeShape } from "./diagram.ts";

/**
 * What the browser sends when the AI reads a board: the diagram without
 * shape ids, its text cut to size and the whole capped. Pure. The limits are
 * BoardDigestSchema's in @repo/common, which the web app can't import; an API
 * test fails if they drift.
 */
export const DIGEST_NODES = 300;
export const DIGEST_LINKS = 600;
export const DIGEST_SEQUENCES = 20;
export const DIGEST_MESSAGES = 300;
export const DIGEST_LOOSE = 200;
export const DIGEST_WORDS = 200;
/** Characters per name, label or word. */
export const DIGEST_TEXT = 300;
/** Characters of text in all, about 6,000 tokens. */
export const DIGEST_CHARS = 24_000;

export type BoardDigest = {
  nodes: { ref: string; name: string; shape: NodeShape; hash?: string; parent?: string; focus?: true }[];
  links: { from: string; to: string; label?: string; directed: boolean; dashed?: true }[];
  sequences: { participants: string[]; messages: { from: number; to: number; label: string; reply?: true }[]; focus?: true }[];
  loose: { from?: string; to?: string; label?: string; directed: boolean }[];
  words: { text: string; focus?: true }[];
  left: { freehand: number; cut: number };
};

/**
 * The digest of a diagram. `focused` holds the shape ids the question is
 * about (the selection, or what changed), with the boxes at the ends of any
 * line among them; those go in first, so a cap never cuts them, and are
 * marked.
 */
export function digestOf(diagram: Diagram, focused: ReadonlySet<string> = new Set()): BoardDigest {
  // a line in focus is about the boxes at its ends
  const idOf = new Map(diagram.nodes.map((n) => [n.ref, n.id]));
  const focus = new Set(focused);
  for (const l of [...diagram.links, ...diagram.loose]) {
    if (!focused.has(l.id)) continue;
    for (const ref of [l.from, l.to]) if (ref && idOf.has(ref)) focus.add(idOf.get(ref)!);
  }
  const digest: BoardDigest = { nodes: [], links: [], sequences: [], loose: [], words: [], left: { ...diagram.other, cut: 0 } };
  let budget = DIGEST_CHARS;
  const short = (text: string) => {
    const chars = Array.from(text.trim());
    return chars.length > DIGEST_TEXT ? `${chars.slice(0, DIGEST_TEXT - 1).join("")}…` : chars.join("");
  };
  // whether texts still fit, taking them from the budget if they do; anything that doesn't is counted as cut
  const fits = (under: boolean, ...texts: string[]) => {
    const size = texts.reduce((n, t) => n + t.length, 0);
    if (!under || size > budget) {
      digest.left.cut++;
      return false;
    }
    budget -= size;
    return true;
  };
  const mark = (on: boolean) => (on ? { focus: true as const } : {});
  const kept = new Set<string>();
  let messages = 0;

  for (const wanted of [true, false]) {
    for (const n of diagram.nodes) {
      if (focus.has(n.id) !== wanted) continue;
      const name = short(n.name);
      if (!fits(digest.nodes.length < DIGEST_NODES, name)) continue;
      kept.add(n.ref);
      digest.nodes.push({ ref: n.ref, name, shape: n.shape, ...(n.hash && { hash: n.hash }), ...(n.parent ? { parent: n.parent } : {}), ...mark(wanted) });
    }
    for (const s of diagram.sequences) {
      const on = s.participants.some((p) => focus.has(p.id)) || s.messages.some((m) => focus.has(m.id));
      if (on !== wanted) continue;
      const names = s.participants.map((p) => short(p.name));
      if (!fits(digest.sequences.length < DIGEST_SEQUENCES, ...names)) continue;
      s.participants.forEach((p) => kept.add(p.ref));
      const sequence: BoardDigest["sequences"][number] = { participants: names, messages: [], ...mark(on) };
      for (const m of s.messages) {
        const label = short(m.label);
        if (!fits(messages < DIGEST_MESSAGES, label)) continue;
        messages++;
        sequence.messages.push({ from: m.from, to: m.to, label, ...(m.reply ? { reply: true as const } : {}) });
      }
      digest.sequences.push(sequence);
    }
    for (const w of diagram.words) {
      if (focus.has(w.id) !== wanted) continue;
      const text = short(w.text);
      if (fits(digest.words.length < DIGEST_WORDS, text)) digest.words.push({ text, ...mark(wanted) });
    }
  }
  // a group that didn't fit leaves its steps ungrouped, rather than inside a box that isn't there
  for (const n of digest.nodes) if (n.parent && !kept.has(n.parent)) delete n.parent;

  for (const l of diagram.links) {
    const label = short(l.label);
    if (!fits(kept.has(l.from) && kept.has(l.to) && digest.links.length < DIGEST_LINKS, label)) continue;
    digest.links.push({ from: l.from, to: l.to, ...(label ? { label } : {}), directed: l.directed, ...(l.dashed ? { dashed: true as const } : {}) });
  }
  for (const l of diagram.loose) {
    const label = short(l.label);
    if (!fits(digest.loose.length < DIGEST_LOOSE, label)) continue;
    const end = (r: string | null) => (r !== null && kept.has(r) ? r : undefined);
    const [from, to] = [end(l.from), end(l.to)];
    digest.loose.push({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(label ? { label } : {}), directed: l.directed });
  }
  return digest;
}
