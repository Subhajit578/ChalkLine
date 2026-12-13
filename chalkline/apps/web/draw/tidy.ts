/**
 * Tidy a selection: align, distribute and match sizes. Pure geometry on boxes;
 * the model only picks the operations (http-backend/src/ai/tidyTools.ts).
 */
export type TidyOp =
  | { name: "align"; args: { edge: "left" | "center" | "right" | "top" | "middle" | "bottom" } }
  | { name: "distribute"; args: { axis: "horizontal" | "vertical" } }
  | { name: "match_size"; args: { dimension: "width" | "height" | "both"; to: "largest" | "smallest" } };

export type Box = { left: number; top: number; right: number; bottom: number };

/** How match_size may change a shape: per axis, both axes by one factor, or not at all. */
export type Resize = "stretch" | "uniform" | "none";

/** The least room distribute leaves between shapes that could collide: when they don't fit their span, the row grows. */
export const MIN_GAP = 40;

/** Scale by (sx, sy) about the shape's own top-left, then move by (dx, dy). */
export type Change = { dx: number; dy: number; sx: number; sy: number };

/** No visible change: shapes sit on whole pixels, so a move under half of one rounds back to where it was. */
export function isIdentity(c: Change): boolean {
  return Math.abs(c.dx) < 0.5 && Math.abs(c.dy) < 0.5 && Math.abs(c.sx - 1) < 1e-6 && Math.abs(c.sy - 1) < 1e-6;
}

/** What each shape has to do for the ops to hold, applied in order. */
export function tidy(items: { box: Box; resize: Resize }[], ops: TidyOp[]): Change[] {
  const boxes = items.map(({ box }) => ({ ...box }));
  const changes: Change[] = items.map(() => ({ dx: 0, dy: 0, sx: 1, sy: 1 }));
  const width = (i: number) => boxes[i]!.right - boxes[i]!.left;
  const height = (i: number) => boxes[i]!.bottom - boxes[i]!.top;

  const move = (i: number, dx: number, dy: number) => {
    const b = boxes[i]!;
    b.left += dx;
    b.right += dx;
    b.top += dy;
    b.bottom += dy;
    changes[i]!.dx += dx;
    changes[i]!.dy += dy;
  };
  const resize = (i: number, sx: number, sy: number) => {
    const b = boxes[i]!;
    b.right = b.left + (b.right - b.left) * sx;
    b.bottom = b.top + (b.bottom - b.top) * sy;
    changes[i]!.sx *= sx;
    changes[i]!.sy *= sy;
  };

  for (const op of ops) {
    if (op.name === "align") {
      const union = {
        left: Math.min(...boxes.map((b) => b.left)),
        right: Math.max(...boxes.map((b) => b.right)),
        top: Math.min(...boxes.map((b) => b.top)),
        bottom: Math.max(...boxes.map((b) => b.bottom)),
      };
      boxes.forEach((b, i) => {
        const { edge } = op.args;
        if (edge === "left") move(i, union.left - b.left, 0);
        if (edge === "right") move(i, union.right - b.right, 0);
        if (edge === "center") move(i, (union.left + union.right - b.left - b.right) / 2, 0);
        if (edge === "top") move(i, 0, union.top - b.top);
        if (edge === "bottom") move(i, 0, union.bottom - b.bottom);
        if (edge === "middle") move(i, 0, (union.top + union.bottom - b.top - b.bottom) / 2);
      });
    } else if (op.name === "distribute") {
      const across = op.args.axis === "horizontal";
      const start = (i: number) => (across ? boxes[i]!.left : boxes[i]!.top);
      const size = (i: number) => (across ? width(i) : height(i));
      const order = boxes.map((_, i) => i).sort((a, b) => start(a) + size(a) / 2 - (start(b) + size(b) / 2));
      if (order.length < 2) continue;
      const first = order[0]!;
      const last = order[order.length - 1]!;
      const span = start(last) + size(last) - start(first);
      const even = (span - order.reduce((sum, i) => sum + size(i), 0)) / (order.length - 1);
      // shapes apart on the other axis (a column spread across) can't collide however close they come along this one
      const lo = (i: number) => (across ? boxes[i]!.top : boxes[i]!.left);
      const hi = (i: number) => (across ? boxes[i]!.bottom : boxes[i]!.right);
      const couldCollide = order.some((a, k) => order.slice(k + 1).some((b) => lo(a) < hi(b) && lo(b) < hi(a)));
      const gap = couldCollide ? Math.max(MIN_GAP, even) : even;
      let cursor = start(first);
      for (const i of order) {
        const delta = cursor - start(i);
        move(i, across ? delta : 0, across ? 0 : delta);
        cursor += size(i) + gap;
      }
    } else if (op.name === "match_size") {
      const { dimension, to } = op.args;
      const eligible = items.map((_, i) => i).filter((i) => items[i]!.resize !== "none" && width(i) > 0 && height(i) > 0);
      if (eligible.length < 2) continue;
      const pick = to === "largest" ? Math.max : Math.min;
      const targetWidth = pick(...eligible.map(width));
      const targetHeight = pick(...eligible.map(height));
      for (const i of eligible) {
        const fw = targetWidth / width(i);
        const fh = targetHeight / height(i);
        if (items[i]!.resize === "stretch") {
          resize(i, dimension === "height" ? 1 : fw, dimension === "width" ? 1 : fh);
        } else {
          const f = dimension === "width" ? fw : dimension === "height" ? fh : Math.min(fw, fh);
          resize(i, f, f);
        }
      }
    }
  }
  return changes;
}
