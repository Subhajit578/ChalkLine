import axios from "axios";
import { API_URL, AI_URL } from "@/lib/config";
import { endSession, getToken } from "@/lib/session";
import { errorStatus, RequestFailed } from "@/lib/errors";
import { isDrawable } from "./shapeGuard";
import type { Shape } from "./Game";
import type { Person } from "./people";
import type { BoardChanges } from "./changes";
import type { TidyOp } from "./tidy";
import type { BoardDigest } from "./digest";

type ShapeRow = {
  id: string;
  type: string;
  data: Record<string, unknown>;
};

/** The board is not there to load: deleted, or no longer shared with us. */
export class BoardGoneError extends Error {}

/** Every shape saved on a board, oldest first - which is also z-order. */
export async function getExistingShapes(roomId: string): Promise<Shape[]> {
  let rows: ShapeRow[];
  try {
    const res = await axios.get(`${API_URL}/shapes/${roomId}`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    rows = res.data.shapes;
  } catch (err) {
    if (errorStatus(err) === 404) throw new BoardGoneError();
    throw err;
  }

  // keep the id: it is how we recognise our own shapes coming back to us,
  // and what delete and move address
  const shapes = rows.map((row) => ({ id: row.id, type: row.type, ...row.data }));
  const drawable = shapes.filter(isDrawable);
  if (drawable.length !== shapes.length) {
    console.warn(`[canvas] left out ${shapes.length - drawable.length} stored shape(s) that could not be drawn`);
  }
  return drawable;
}

/** What /ai/draw answers: shapes placed around (0,0), the ticket that credits them to the AI, and how many calls were dropped. */
/** `diagram` is the kind of drawing when the server laid one out: flowchart, tree, sequence, sticky_notes or wireframe. */
/** `anchored`: placed where the server put it (beside the image it labels), not in a clear spot. */
export type GenerationResult = { generationId: string; ticket: string; shapes: Shape[]; rejected: number; diagram?: string; anchored?: boolean };

/** A drawing as the server sent it, keeping only shapes this client can draw - the same check as loading a board. */
function generationOf(data: unknown): GenerationResult {
  const { generationId, ticket, shapes, rejected, diagram, anchored } = data as {
    generationId: string;
    ticket: string;
    shapes: ShapeRow[];
    rejected: number;
    diagram?: string;
    anchored?: boolean;
  };
  const drawable = shapes.map((row) => ({ id: row.id, type: row.type, ...row.data })).filter(isDrawable);
  return { generationId, ticket, shapes: drawable, rejected: rejected + shapes.length - drawable.length, diagram, anchored: anchored === true };
}

/** What a message typed into the AI chat asks for, picked by the model from its words alone; tidy only when `canTidy`. */
export async function aiPick(text: string, canTidy: boolean, signal?: AbortSignal): Promise<"draw" | "ask" | "tidy"> {
  const res = await axios.post(`${AI_URL}/ai/pick`, { text, canTidy }, { headers: { Authorization: `Bearer ${getToken()}` }, signal });
  return res.data.pick;
}

/** Ask the AI to draw on this board, on your default key and model. */
export async function aiDraw(roomId: string, prompt: string, signal?: AbortSignal): Promise<GenerationResult> {
  const res = await axios.post(
    `${AI_URL}/ai/draw`,
    { roomId, prompt },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  return generationOf(res.data);
}

/** Ask the AI to label an image's parts: `image` is its vision copy (base64), `box` where it is on the board, `taken` the boxes of what is near it, which the labels keep off. */
export async function aiAnnotate(
  roomId: string,
  prompt: string,
  image: string,
  box: { x: number; y: number; width: number; height: number },
  taken: { x: number; y: number; width: number; height: number }[],
  signal?: AbortSignal
): Promise<GenerationResult> {
  const res = await axios.post(
    `${AI_URL}/ai/annotate`,
    { roomId, prompt, image, box, taken },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  return generationOf(res.data);
}

/** A note as it is sent to be read: a picture of its strokes alone (base64), where it is on the board, and its colour. */
export type NoteToRead = { image: string; box: { x: number; y: number; width: number; height: number }; color: string };

/** Ask the AI to read handwriting: a text shape for each note it found words in, `read[i]` saying which note shape i is. */
export async function aiHandwriting(roomId: string, notes: NoteToRead[], signal?: AbortSignal): Promise<GenerationResult & { read: number[] }> {
  const res = await axios.post(
    `${AI_URL}/ai/handwriting`,
    { roomId, notes },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  const result = generationOf(res.data);
  // paired by id: generationOf leaves out a shape this client can't draw
  const { shapes, read } = res.data as { shapes: ShapeRow[]; read: number[] };
  const noteOf = new Map(shapes.map((row, i) => [row.id, read[i]]));
  return { ...result, read: result.shapes.map((s) => noteOf.get(s.id) ?? -1) };
}

/** Ask the AI to make an image from words, with your key's Images model. */
export async function aiImage(roomId: string, prompt: string, signal?: AbortSignal): Promise<GenerationResult> {
  const res = await axios.post(
    `${AI_URL}/ai/image`,
    { roomId, prompt },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  return generationOf(res.data);
}

/** Ask the AI for sticky notes about the board as `board` reads it, on the topic given, or about the board itself. */
export async function aiBrainstorm(roomId: string, prompt: string, board: BoardDigest, signal?: AbortSignal): Promise<GenerationResult> {
  const res = await axios.post(
    `${AI_URL}/ai/brainstorm`,
    { roomId, prompt, board },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  return generationOf(res.data);
}

/** A selected shape as Tidy describes it to the model: its type and box, never its text. */
export type TidyBox = { type: string; x: number; y: number; width: number; height: number };

/** Ask the AI which tidy operations fit the instruction; the board applies them itself. */
export async function aiTidy(
  roomId: string,
  prompt: string,
  boxes: TidyBox[],
  signal?: AbortSignal
): Promise<{ ops: TidyOp[]; rejected: number }> {
  const res = await axios.post(
    `${AI_URL}/ai/tidy`,
    { roomId, prompt, boxes },
    { headers: { Authorization: `Bearer ${getToken()}` }, signal }
  );
  return res.data;
}

/** One line of your chat with the AI about a board. */
export type ChatMessage = { id: number; role: "user" | "assistant"; text: string; createdAt: string };

/** Your chat on a board, oldest first. Only you ever see it. */
export async function getChat(roomId: string): Promise<ChatMessage[]> {
  const res = await axios.get(`${AI_URL}/ai/chat/${roomId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  return res.data.messages;
}

/** Deletes your chat on a board, and nobody else's. */
export async function clearChat(roomId: string): Promise<void> {
  await axios.delete(`${AI_URL}/ai/chat/${roomId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
}

export type WordsMode = "spelling" | "translate";

/** Fixes the spelling of, or translates, the words on shapes: the changes to make by shape id, and how many shapes went unanswered. */
export async function aiWords(
  roomId: string,
  body: { mode: WordsMode; language?: string; items: { id: string; text: string }[] },
  signal?: AbortSignal
): Promise<{ changes: { id: string; text: string }[]; skipped: number }> {
  const res = await axios.post(`${AI_URL}/ai/words`, { roomId, ...body }, { headers: { Authorization: `Bearer ${getToken()}` }, signal });
  return res.data;
}

/** Has the AI name an unnamed board from what's on it: the name it got, and the stand-in it replaced. */
export async function aiTitle(roomId: string, board: BoardDigest): Promise<{ slug: string; previous: string }> {
  const res = await axios.post(`${AI_URL}/ai/title`, { roomId, board }, { headers: { Authorization: `Bearer ${getToken()}` } });
  return res.data;
}

/** Renames a board, which only its owner may do. Like any rename, it ends auto-title. */
export async function renameRoom(roomId: string, slug: string): Promise<void> {
  await axios.patch(`${API_URL}/room/${roomId}`, { slug }, { headers: { Authorization: `Bearer ${getToken()}` } });
}

/** A question, or a summary or critique of the board (or the selection). */
export type AskKind = "ask" | "summary" | "critique";

/**
 * Asks about the board as this browser reads it, and hands the answer to
 * onText as it's written. The server keeps the question with its answer. A
 * fetch, not axios, which can't read a stream in a browser.
 */
export async function aiAsk(
  roomId: string,
  ask: { question: string; board: BoardDigest; kind: AskKind },
  onText: (text: string) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${AI_URL}/ai/ask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ roomId, ...ask }),
    signal,
  });
  if (!res.ok || !res.body) {
    if (res.status === 401) endSession();
    const message: unknown = await res.json().then((b) => b?.message, () => null);
    throw new RequestFailed(typeof message === "string" ? message : "");
  }
  // NDJSON: a line per piece of text, then {"done":true} or {"error":"…"}
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    const lines = (rest + (value ?? "")).split("\n");
    rest = done ? "" : lines.pop()!;
    for (const line of lines.filter((l) => l.trim())) {
      const piece = JSON.parse(line) as { text?: string; done?: boolean; error?: string };
      if (piece.error) throw new RequestFailed(piece.error);
      if (piece.text) onText(piece.text);
      if (piece.done) return;
    }
    if (done) throw new RequestFailed("The answer stopped partway - try again");
  }
}

/** A stored image's description, or null until a vision model has written one. */
export async function imageDescription(hash: string): Promise<string | null> {
  const res = await axios.get(`${API_URL}/files/${hash}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  return res.data.description ?? null;
}

/** The board's owner and members, with how many of its shapes each drew. */
export async function getPeople(roomId: string): Promise<Person[]> {
  const res = await axios.get(`${API_URL}/people/${roomId}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  return res.data.people;
}

/** What others added or changed on a board since you last left it. */
export async function getChanges(roomId: string): Promise<BoardChanges> {
  const res = await axios.get(`${API_URL}/changes/${roomId}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  return res.data;
}

/** Your private sticky note on a board, or null when you have none. */
export async function getNote(roomId: string): Promise<string | null> {
  const res = await axios.get(`${API_URL}/note/${roomId}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  return res.data.text;
}

/**
 * Saves your note on a board; blank text deletes it. A keepalive fetch rather
 * than axios, so the save sent as the tab closes still arrives.
 */
export async function saveNote(roomId: string, text: string): Promise<void> {
  const res = await fetch(`${API_URL}/note/${roomId}`, {
    method: "PUT",
    keepalive: true,
    headers: { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Could not save the note (HTTP ${res.status})`);
}
