import type { BoardDigest } from "@repo/common/types";

const MAX_CHECKS = 20;

/** "n1", "n1 and n2", "n1, n2 and n3", up to "n1, … n11 and 9 more". */
function list(refs: string[]) {
  const shown = refs.length > 12 ? [...refs.slice(0, 11), `${refs.length - 11} more`] : refs;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/**
 * What checking a board finds, for Critique to start from: arrows to
 * nothing, boxes joined to nothing, decisions with one way out or an
 * unlabelled branch, repeated names, steps the start can't reach. Only
 * what's about the marked boxes, when something is marked. Boxes are named
 * by ref, never by their words: these lines sit outside the board's fence,
 * where board text could pass for instructions.
 */
export function checksOf(d: BoardDigest): string[] {
  const found: string[] = [];
  const marked = d.nodes.some((n) => n.focus) || d.sequences.some((s) => s.focus) || d.words.some((w) => w.focus);
  const focus = new Set(d.nodes.filter((n) => n.focus).map((n) => n.ref));
  const inScope = (ref: string | undefined) => ref !== undefined && (!marked || focus.has(ref));
  const parentOf = new Map(d.nodes.flatMap((n) => (n.parent ? [[n.ref, n.parent] as const] : [])));
  // an image is no step: never alone, repeated or stranded
  const steps = d.nodes.filter((n) => n.shape !== "image");
  const groups = new Set(parentOf.values());
  // reading it as a diagram needs links, and all of them: a cut can drop the one that joins a box up
  const whole = d.links.length > 0 && d.left.cut === 0;

  for (const l of d.loose) if (l.directed && !l.to && inScope(l.from)) found.push(`An arrow from ${l.from} points at nothing.`);

  if (whole) {
    const ends = new Set([...d.links, ...d.loose].flatMap((l) => [l.from, l.to]));
    // a box inside a group belongs to it, and a group holds its boxes
    const loners = steps.filter((n) => !n.parent && !groups.has(n.ref) && !ends.has(n.ref) && inScope(n.ref)).map((n) => n.ref);
    if (loners.length) found.push(`${list(loners)} ${loners.length > 1 ? "aren't" : "isn't"} connected to anything.`);

    for (const n of d.nodes) {
      if (n.shape !== "diamond" || !inScope(n.ref)) continue;
      const touching = d.links.filter((l) => l.from === n.ref || l.to === n.ref);
      // a plain line could be a way in or a way out
      if (!touching.length || touching.some((l) => !l.directed)) continue;
      const out = touching.filter((l) => l.from === n.ref);
      if (out.length < 2) found.push(`Decision ${n.ref} has ${out.length ? "only one way" : "no way"} out.`);
      else if (out.some((l) => !l.label)) found.push(`Decision ${n.ref} has an unlabelled branch.`);
    }
  }

  const named = new Map<string, string[]>();
  for (const n of steps) if (n.name.trim()) named.set(n.name.trim(), [...(named.get(n.name.trim()) ?? []), n.ref]);
  for (const refs of named.values()) if (refs.length > 1 && refs.some(inScope)) found.push(`${list(refs)} have the same words.`);

  // a start: a circle with arrows out and none in
  const starts = d.nodes
    .filter((n) => n.shape === "circle" && !d.links.some((l) => l.directed && l.to === n.ref) && d.links.some((l) => l.directed && l.from === n.ref))
    .map((n) => n.ref);
  if (whole && starts.length) {
    // where the starts lead: along arrows, either way along lines, into a group's boxes and out through the group
    const spread = (againstArrows: boolean) => {
      const seen = new Set(starts);
      const todo = [...starts];
      for (let ref = todo.pop(); ref !== undefined; ref = todo.pop()) {
        const next = [
          ...d.links.flatMap((l) => (l.from === ref ? [l.to] : l.to === ref && (againstArrows || !l.directed) ? [l.from] : [])),
          ...d.nodes.filter((n) => n.parent === ref).map((n) => n.ref),
          ...(parentOf.has(ref) ? [parentOf.get(ref)!] : []),
        ];
        for (const r of next) {
          if (seen.has(r)) continue;
          seen.add(r);
          todo.push(r);
        }
      }
      return seen;
    };
    // only on the starts' own diagram: a separate one beside it isn't stranded
    const [joined, reached] = [spread(true), spread(false)];
    const stranded = steps.filter((n) => joined.has(n.ref) && !reached.has(n.ref) && !groups.has(n.ref) && inScope(n.ref)).map((n) => n.ref);
    if (stranded.length) found.push(`${list(stranded)} can't be reached from ${starts.length > 1 ? "any start" : `the start, ${starts[0]}`}.`);
  }

  return found.slice(0, MAX_CHECKS);
}
