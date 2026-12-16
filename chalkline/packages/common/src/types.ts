import {z} from "zod";
import { MAX_TEXT_LENGTH } from "./protocol";

/**
 * Username: letters, digits, dot, dash, underscore. "@" is excluded so a
 * username can never equal someone's email (sign-in accepts either).
 */
const Username = z
    .string()
    .trim()
    .min(3, "Username must be at least 3 characters")
    .max(20, "Username must be at most 20 characters")
    .regex(/^[A-Za-z0-9._-]+$/, "Username can only use letters, numbers, dots, dashes and underscores")

/** Trimmed and lowercased, so differing case doesn't create two accounts. */
const Email = z.string().trim().toLowerCase().max(254).email("Enter a valid email address")

/** New password. The max is only because bcrypt ignores everything past 72 bytes. */
const NewPassword = z.string().min(8, "Use at least 8 characters").max(200, "Use at most 200 characters")

export const CreateUserSchema = z.object({
    email: Email,
    username: Username,
    password: NewPassword,
})
/**
 * Signing in.
 *
 * `identifier` is a username or an email, because guests never have an email
 * and existing accounts were created typing one. Accepting both means the
 * change to username-first logins locks nobody out.
 *
 * `email` is still accepted so that any client not yet updated keeps working.
 */
export const SigninUserSchema = z.object({
    identifier: z.string().min(3).max(254).optional(),
    email: z.string().min(3).max(254).optional(),
    // no minimum: older accounts predate the 8-character rule
    password: z.string().min(1).max(200)
}).refine((d) => Boolean(d.identifier || d.email), {
    message: "A username or email is required",
})

/** Turning a guest into a real account: the credentials it never had. */
export const ClaimAccountSchema = z.object({
    email: Email,
    password: NewPassword,
})

/**
 * Canvas name (create and rename). Display only; the link is the shareId.
 * Characters that break URL paths are excluded because old name links still resolve.
 */
const RoomName = z
    .string()
    .trim()
    .min(3, "Use at least 3 characters")
    .max(20, "Use at most 20 characters")
    .regex(/^[^/\\?#%\u0000-\u001f]+$/, "Names cannot contain / \\ ? # or %")

export const CreateRoomSchema = z.object({ slug: RoomName })

/** A new canvas may come without a name: the server gives it a stand-in that auto-title can replace. */
export const NewRoomSchema = z.object({ slug: RoomName.optional() })

/**
 * Image formats the board accepts.
 *
 * An allowlist, not a blocklist. SVG is deliberately absent: it is a document
 * that can carry script, and rendering an untrusted one is a cross-site
 * scripting hole rather than a picture. HEIC is absent because only Safari can
 * decode it - accepting it would mean uploads that silently fail to render for
 * everyone else.
 */
export const ALLOWED_IMAGE_TYPES = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
] as const;

/**
 * Largest upload accepted, in bytes.
 *
 * The client downscales to ~2048px and re-encodes before uploading, so a phone
 * photo arrives a few hundred kilobytes rather than the 9MB it started at.
 * This ceiling is the backstop for a client that did not, or did not want to.
 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Asking for permission to upload one image.
 *
 * The hash is the SHA-256 of the bytes the client is about to send, which is
 * also the object key. Checked against a strict pattern because it is
 * interpolated into a storage path: anything accepting slashes or dots here
 * would let a caller write outside its own namespace.
 */
export const PresignUploadSchema = z.object({
    hash: z.string().regex(/^[a-f0-9]{64}$/, "hash must be a lowercase hex sha-256"),
    mimeType: z.enum(ALLOWED_IMAGE_TYPES),
    size: z.number().int().positive().max(MAX_IMAGE_BYTES),
    width: z.number().int().positive().max(20000),
    height: z.number().int().positive().max(20000),
});

/** Reporting that the upload finished, so the row can be written. */
export const ConfirmUploadSchema = z.object({
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    width: z.number().int().positive().max(20000),
    height: z.number().int().positive().max(20000),
});

/**
 * Choosing an avatar from the pool.
 *
 * Shape only - whether the id is actually one of the 72 is checked against
 * the manifest on the server, because a schema that listed them would have to
 * be regenerated alongside it and could drift out of step.
 *
 * The bound is a sanity limit on an id of the form "<style>/<nn>", not a
 * guarantee: it keeps a megabyte of junk out of a column that is interpolated
 * into an asset path.
 */
export const UpdateAvatarSchema = z.object({
    avatar: z.string().min(3).max(64),
})

/** Longest sticky note, in characters. The web app's box uses the same cap. */
export const MAX_NOTE_LENGTH = 2000;

/** Saving your sticky note on a board. Blank text deletes it. */
export const SaveNoteSchema = z.object({
    text: z.string().max(MAX_NOTE_LENGTH, `A note can be at most ${MAX_NOTE_LENGTH} characters`),
})

/** Most keys one account may store. */
export const MAX_AI_KEYS = 10;

/** Saving an AI provider key. Which providers exist is checked on the server. */
export const SaveAiKeySchema = z.object({
    provider: z.string().min(1).max(40),
    label: z.string().trim().min(1, "Give the key a name").max(40, "Keep the name under 40 characters"),
    apiKey: z.string().trim().min(20, "That doesn't look like a full API key").max(300, "That key is too long"),
    baseUrl: z.string().trim().url("Enter a full URL, like http://localhost:11434/v1").max(200).optional(),
})

/** Renaming a key, choosing its model or its images model, or making it the default. */
export const UpdateAiKeySchema = z.object({
    label: z.string().trim().min(1).max(40).optional(),
    defaultModel: z.string().min(1).max(100).nullable().optional(),
    imageModel: z.string().min(1).max(100).nullable().optional(),
    isDefault: z.literal(true).optional(),
})

/** Longest instruction the AI panel sends, for drawing and for tidying. */
export const MAX_AI_PROMPT = 1000;

/** Most shapes one tidy rearranges. */
export const MAX_TIDY_SHAPES = 200;

const AiRoomId = z.string().regex(/^[1-9]\d{0,8}$/, "Invalid Room Id");
const AiPrompt = z.string().trim().max(MAX_AI_PROMPT, `Keep it under ${MAX_AI_PROMPT} characters`);
const AiCoord = z.number().min(-1e9).max(1e9);

/** Asking the AI to draw on a board. */
export const AiDrawSchema = z.object({
    roomId: AiRoomId,
    prompt: AiPrompt.min(1, "Type what to draw"),
})

/** A message typed into the AI chat, for the model to say what it asks for; `canTidy`: two or more shapes are selected. */
export const AiPickSchema = z.object({
    text: AiPrompt.min(1, "Type a message"),
    canTidy: z.boolean(),
})

/** Asking the AI to tidy a selection: only each shape's type and box are sent, never its text. */
export const AiTidySchema = z.object({
    roomId: AiRoomId,
    prompt: AiPrompt,
    boxes: z
        .array(z.object({ type: z.string().min(1).max(20), x: AiCoord, y: AiCoord, width: AiCoord, height: AiCoord }))
        .min(2, "Select at least two shapes to tidy")
        .max(MAX_TIDY_SHAPES, `Tidy at most ${MAX_TIDY_SHAPES} shapes at a time`),
})

/**
 * What the browser sends when the AI reads a board (apps/web/draw/digest.ts
 * builds it, with the same limits; an API test checks they match). Boxes go
 * by refs like n3, never shape ids. Text is cut by character in the browser,
 * and an emoji is two UTF-16 units, which is what these lengths count.
 */
export const MAX_DIGEST_NODES = 300;
export const MAX_DIGEST_LINKS = 600;
export const MAX_DIGEST_SEQUENCES = 20;
export const MAX_DIGEST_MESSAGES = 300;
export const MAX_DIGEST_LOOSE = 200;
export const MAX_DIGEST_WORDS = 200;
export const MAX_DIGEST_TEXT = 300;
export const MAX_DIGEST_CHARS = 24_000;

const DigestRef = z.string().regex(/^n[1-9]\d{0,5}$/, "Invalid board reference");
const DigestText = z.string().max(MAX_DIGEST_TEXT * 2);
const Flag = z.literal(true).optional();
const Count = z.number().int().min(0).max(1e7);

export const BoardDigestSchema = z
    .object({
        nodes: z
            .array(z.object({
                ref: DigestRef,
                name: DigestText,
                shape: z.enum(["box", "diamond", "parallelogram", "triangle", "cylinder", "circle", "image"]),
                // an image's, which the server looks its description up by
                hash: z.string().regex(/^[a-f0-9]{64}$/, "Invalid image").optional(),
                parent: DigestRef.optional(),
                focus: Flag,
            }))
            .max(MAX_DIGEST_NODES),
        links: z
            .array(z.object({ from: DigestRef, to: DigestRef, label: DigestText.optional(), directed: z.boolean(), dashed: Flag }))
            .max(MAX_DIGEST_LINKS),
        sequences: z
            .array(z
                .object({
                    participants: z.array(DigestText).min(1).max(MAX_DIGEST_NODES),
                    messages: z
                        .array(z.object({ from: Count, to: Count, label: DigestText, reply: Flag }))
                        .max(MAX_DIGEST_MESSAGES),
                    focus: Flag,
                })
                .refine((s) => s.messages.every((m) => m.from < s.participants.length && m.to < s.participants.length), "A message names a participant that isn't there"))
            .max(MAX_DIGEST_SEQUENCES),
        loose: z
            .array(z.object({ from: DigestRef.optional(), to: DigestRef.optional(), label: DigestText.optional(), directed: z.boolean() }))
            .max(MAX_DIGEST_LOOSE),
        words: z.array(z.object({ text: DigestText, focus: Flag })).max(MAX_DIGEST_WORDS),
        left: z.object({ freehand: Count, cut: Count }),
    })
    .refine((d) => d.sequences.reduce((n, s) => n + s.messages.length, 0) <= MAX_DIGEST_MESSAGES, "The board has too many messages")
    .refine((d) => digestChars(d) <= MAX_DIGEST_CHARS, "The board is too big to send")

export type BoardDigest = z.infer<typeof BoardDigestSchema>

function digestChars(d: {
    nodes: { name: string }[];
    links: { label?: string }[];
    sequences: { participants: string[]; messages: { label: string }[] }[];
    loose: { label?: string }[];
    words: { text: string }[];
}): number {
    const sum = (texts: (string | undefined)[]) => texts.reduce((n, t) => n + (t?.length ?? 0), 0);
    return sum(d.nodes.map((n) => n.name)) + sum(d.links.map((l) => l.label)) + sum(d.loose.map((l) => l.label)) + sum(d.words.map((w) => w.text))
        + d.sequences.reduce((n, s) => n + sum(s.participants) + sum(s.messages.map((m) => m.label)), 0);
}

/**
 * A question about a board, with the board as the browser read it (the
 * selection marked as focus), or a summary or critique of it (of the marked
 * part, when there is one); `question` is then the line the chat shows, such as "Critique the selection".
 */
export const AiAskSchema = z.object({
    roomId: AiRoomId,
    question: AiPrompt.min(1, "Type a question"),
    board: BoardDigestSchema,
    kind: z.enum(["ask", "summary", "critique"]).default("ask"),
})

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Where something is on the board. */
const BoardBox = z.object({
    x: z.number().min(-1e9).max(1e9),
    y: z.number().min(-1e9).max(1e9),
    width: z.number().positive().max(1e9),
    height: z.number().positive().max(1e9),
});

/** The most boxes around an image an annotate request may name: the browser sends the nearest (`ANNOTATE_TAKEN` in draw/placement.ts). */
export const MAX_ANNOTATE_TAKEN = 200;

/**
 * Asking the AI to label an image's parts: a copy of the image the browser
 * made at a size models read without resizing (base64), where the image is
 * on the board, which the labels go beside, and the boxes of what else is
 * near it, which they keep off. Never shown to the model.
 */
export const AiAnnotateSchema = z.object({
    roomId: AiRoomId,
    prompt: AiPrompt.default(""),
    image: z.string().min(1).max(3_000_000, "That image is too detailed to annotate").regex(BASE64, "That image isn't base64"),
    box: BoardBox,
    taken: z.array(BoardBox).max(MAX_ANNOTATE_TAKEN).default([]),
})

/** Notes read in one request, and the most base64 one's picture may be: eight fit the 3 MB the route takes. */
export const MAX_HANDWRITING_NOTES = 8;
export const MAX_NOTE_IMAGE = 350_000;

/**
 * Handwriting to text: each note is a picture of its strokes alone (base64),
 * where it is on the board, and its strokes' colour, kept as any shape's is.
 */
export const AiHandwritingSchema = z.object({
    roomId: AiRoomId,
    notes: z
        .array(
            z.object({
                image: z.string().min(1).max(MAX_NOTE_IMAGE, "That handwriting is too detailed to read at once - select less of it").regex(BASE64, "That picture isn't base64"),
                box: BoardBox,
                color: z.string().min(1).max(40).default("ink"),
            })
        )
        .min(1, "Select some handwriting first")
        .max(MAX_HANDWRITING_NOTES, `At most ${MAX_HANDWRITING_NOTES} notes at a time`),
})

/** Asking the AI to make an image from words. */
export const AiImageSchema = z.object({
    roomId: AiRoomId,
    prompt: AiPrompt.min(1, "Describe the image to make"),
})

/** Brainstorming sticky notes: the topic, which may be empty, and the board as the browser read it (the selection marked as focus). */
export const AiBrainstormSchema = z.object({
    roomId: AiRoomId,
    prompt: AiPrompt.default(""),
    board: BoardDigestSchema,
})

/** Shapes Fix spelling or Translate takes at once; the web app's `wordsTarget` has the same cap. */
export const MAX_WORD_ITEMS = 300;

/** Fixing the spelling of, or translating, the words on shapes: each shape's id and its words as the browser sent them. */
export const AiWordsSchema = z
    .object({
        roomId: AiRoomId,
        mode: z.enum(["spelling", "translate"]),
        language: z.string().trim().min(2, "Choose a language").max(40, "Use a shorter language name").optional(),
        items: z
            .array(z.object({ id: z.string().min(1).max(100), text: z.string().min(1).max(MAX_TEXT_LENGTH) }))
            .min(1, "There are no words to work on")
            .max(MAX_WORD_ITEMS, `At most ${MAX_WORD_ITEMS} shapes at once`),
    })
    .refine((body) => body.mode !== "translate" || body.language, { message: "Choose a language to translate into", path: ["language"] })

/** Naming a board from what's on it, which only its owner may ask for, once. */
export const AiTitleSchema = z.object({
    roomId: AiRoomId,
    board: BoardDigestSchema,
})

/** Longest search, in characters; the dashboard's box has the same cap. */
export const MAX_SEARCH_QUERY = 200;

/**
 * Searching inside every board you can open. Strict: a request can't name a
 * board, so there is no board to check it against.
 */
export const SearchSchema = z.strictObject(
    {
        q: z
            .string("Type what to search for")
            .trim()
            .min(2, "Type at least two characters to search")
            .max(MAX_SEARCH_QUERY, `Keep a search under ${MAX_SEARCH_QUERY} characters`),
    },
    "A search takes only the words to look for",
)
