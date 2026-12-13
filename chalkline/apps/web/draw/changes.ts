/** What others did on a board since you last left it, as GET /changes/:roomId answers: `by` is null for an account that's gone. */
export type BoardChanges = {
  since: string | null;
  added: { id: string; by: string | null }[];
  changed: { id: string; by: string | null }[];
  names: Record<string, string>;
  /** a list was cut, so the counts are short */
  more: boolean;
};

/** People named before the rest are counted. */
const NAMED = 3;

const shapes = (n: number) => `${n} shape${n === 1 ? "" : "s"}`;

/** Every shape the note is about. */
export function changedIds(changes: BoardChanges): Set<string> {
  return new Set([...changes.added, ...changes.changed].map((c) => c.id));
}

/**
 * Who did what, busiest first: "Sam added 4 shapes and changed 2 · ChalkLine
 * AI added 12 shapes". Three people are named, then "and 2 others"; anyone
 * without a name is "someone". Empty when nothing changed. Pure.
 */
export function changesSentence({ added, changed, names, more }: BoardChanges): string {
  const people = new Map<string, { name: string; added: number; changed: number }>();
  const tally = (list: BoardChanges["added"], kind: "added" | "changed") => {
    for (const { by } of list) {
      const name = (by && names[by]) || "someone";
      // everyone without a name is the same someone
      const key = name === "someone" ? "" : by!;
      const person = people.get(key) ?? { name, added: 0, changed: 0 };
      person[kind]++;
      people.set(key, person);
    }
  };
  tally(added, "added");
  tally(changed, "changed");
  const busiest = [...people.values()].sort((a, b) => b.added + b.changed - (a.added + a.changed) || a.name.localeCompare(b.name));
  const parts = busiest.slice(0, NAMED).map(({ name, added, changed }) =>
    added && changed ? `${name} added ${shapes(added)} and changed ${changed}` : added ? `${name} added ${shapes(added)}` : `${name} changed ${shapes(changed)}`
  );
  const rest = busiest.length - NAMED;
  if (rest > 0) parts.push(`and ${rest} other${rest === 1 ? "" : "s"}`);
  if (more && parts.length) parts.push("and more");
  return parts.join(" · ");
}
