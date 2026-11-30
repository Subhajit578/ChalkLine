"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Avatar } from "./Avatar";
import { getPeople } from "@/draw/http";
import { rankPeople, type Person } from "@/draw/people";
import type { RoomConnection } from "@/draw/connection";
import type { Palette } from "@/draw/theme";
import { getToken, readClaims } from "@/lib/session";

/** faces in the stack before the rest fold into "+N" */
const STACK = 4;
const ONLINE = "#22c55e";

/**
 * The top contributors as a stack of faces in the corner; clicking it lists
 * everyone who drew on the board. A green dot marks who is in the room now.
 *
 * Counts come from the server and are reloaded when the list opens, so the
 * stack's order can lag behind what is being drawn until then.
 */
export function BoardPeople({
  roomId,
  connection,
  palette,
}: {
  roomId: string;
  connection: RoomConnection;
  palette: Palette;
}) {
  const [people, setPeople] = useState<Person[]>([]);
  const [online, setOnline] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [aiBusy, setAiBusy] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  // ids already reloaded for, so someone the server never lists cannot cause a loop
  const askedFor = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;
    getPeople(roomId)
      .then((list) => !cancelled && setPeople(list))
      .catch((err) => console.warn("[people] could not load who is on this board", err));
    return () => {
      cancelled = true;
    };
  }, [roomId, reloads]);

  useEffect(() => {
    connection.onPresence((ids) => setOnline(new Set(ids)));
    return () => connection.onPresence(null);
  }, [connection]);

  useEffect(() => {
    connection.onAiBusy(setAiBusy);
    return () => connection.onAiBusy(null);
  }, [connection]);

  // someone online we have no name for joined after the list loaded
  useEffect(() => {
    const known = new Set(people.map((p) => p.id));
    const unknown = [...online].filter((id) => !known.has(id) && !askedFor.current.has(id));
    if (unknown.length === 0) return;
    unknown.forEach((id) => askedFor.current.add(id));
    setReloads((n) => n + 1);
  }, [people, online]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const ranked = useMemo(() => rankPeople(people, online), [people, online]);

  if (ranked.length === 0) return null;

  const shown = ranked.slice(0, STACK);
  const more = ranked.length - shown.length;
  const onlineCount = ranked.filter((p) => online.has(p.id)).length;
  const surface: CSSProperties = {
    background: palette.panel,
    border: `1px solid ${palette.panelBorder}`,
    color: palette.panelText,
    backdropFilter: "blur(8px)",
  };
  const busyText = aiBusyText(aiBusy, people);

  return (
    // the canvas's top-right corner positions this; the list hangs from its right edge
    <div ref={rootRef} style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span role="status" aria-live="polite" style={busyText ? undefined : visuallyHidden}>
        {busyText && (
          <span
            className="ai-busy-pill"
            style={{ ...surface, display: "inline-block", padding: "6px 12px", borderRadius: 999, fontSize: 13, whiteSpace: "nowrap" }}
          >
            ✨ {busyText}
          </span>
        )}
      </span>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`People on this board: ${ranked.length}, ${onlineCount} online`}
        title="People on this board"
        onClick={() => {
          if (!open) setReloads((n) => n + 1);
          setOpen(!open);
        }}
        style={{
          ...surface,
          display: "flex",
          alignItems: "center",
          padding: 6,
          borderRadius: 999,
          cursor: "pointer",
        }}
      >
        {shown.map((p, i) => (
          <Face
            key={p.id}
            person={p}
            online={online.has(p.id)}
            size={30}
            palette={palette}
            style={{ marginLeft: i === 0 ? 0 : -8, zIndex: STACK - i }}
          />
        ))}
        {more > 0 && (
          <span style={{ padding: "0 6px 0 8px", fontSize: 12, fontWeight: 600, color: palette.panelMuted }}>
            +{more}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="People on this board"
          style={{
            ...surface,
            position: "absolute",
            top: "calc(100% + 8px)",
            right: 0,
            // over your note when both are open: the list is the short-lived one
            zIndex: 2,
            width: "min(280px, calc(100vw - 20px))",
            maxHeight: "min(420px, 70vh)",
            overflowY: "auto",
            padding: 6,
            borderRadius: 12,
          }}
        >
          <div style={{ padding: "6px 8px 8px", fontSize: 12, color: palette.panelMuted }}>
            {ranked.length} {ranked.length === 1 ? "person" : "people"} · {onlineCount} online
          </div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {ranked.map((p) => (
              <li key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 8px" }}>
                <Face person={p} online={online.has(p.id)} size={32} palette={palette} />
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 14,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {p.username}
                  {online.has(p.id) && <span style={visuallyHidden}> (online)</span>}
                </span>
                <span style={{ flex: "none", fontSize: 12, color: palette.panelMuted }}>
                  {p.shapes} {p.shapes === 1 ? "shape" : "shapes"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function aiBusyText(userIds: string[], people: Person[]): string | null {
  if (userIds.length === 0) return null;
  if (userIds.length > 1) return `${userIds.length} people are asking ChalkLine AI…`;
  const token = getToken();
  if (token && readClaims(token)?.userId === userIds[0]) return "Asking ChalkLine AI…";
  const name = people.find((p) => p.id === userIds[0])?.username ?? "Someone";
  return `${name} is asking ChalkLine AI…`;
}

function Face({
  person,
  online,
  size,
  palette,
  style,
}: {
  person: Person;
  online: boolean;
  size: number;
  palette: Palette;
  style?: CSSProperties;
}) {
  return (
    <span
      title={online ? `${person.username} (online)` : person.username}
      style={{
        position: "relative",
        display: "inline-flex",
        flex: "none",
        borderRadius: 999,
        // opaque, so overlapping faces in the stack do not show through each other
        background: `color-mix(in oklab, ${palette.accent} 22%, ${palette.canvas})`,
        boxShadow: `0 0 0 2px ${palette.canvas}`,
        ...style,
      }}
    >
      <Avatar id={person.avatar} username={person.username} size={size} />
      {online && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: Math.round(size * 0.3),
            height: Math.round(size * 0.3),
            borderRadius: 999,
            background: ONLINE,
            boxShadow: `0 0 0 2px ${palette.canvas}`,
          }}
        />
      )}
    </span>
  );
}

const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};
