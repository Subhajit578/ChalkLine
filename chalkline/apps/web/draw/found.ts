/**
 * Opening a board at what a search found: the shapes go in the part of the
 * address after the #, which never reaches a server.
 */

/** Shapes one link names, and the longest an id can be (as protocol.ts allows). */
export const MAX_FOUND = 40;
const MAX_ID = 100;

/** The address that opens a board at these shapes; the board alone when there are none. */
export function foundLink(shareId: string, ids: readonly string[]): string {
  const find = ids.slice(0, MAX_FOUND).map(encodeURIComponent).join(",");
  return `/canvas/${shareId}${find ? `#find=${find}` : ""}`;
}

/** The shapes an address asks to be opened at, or null when it names none it could mean. */
export function readFound(hash: string): string[] | null {
  if (!hash.startsWith("#find=")) return null;
  const parts = hash.slice("#find=".length).split(",");
  if (parts.length > MAX_FOUND) return null;
  try {
    const ids = parts.map(decodeURIComponent);
    return ids.every((id) => id.length >= 1 && id.length <= MAX_ID) ? ids : null;
  } catch {
    // a % that isn't an escape
    return null;
  }
}
