/**
 * End-to-end checks against the running API and socket server.
 *
 *   pnpm dev            (in another terminal)
 *   pnpm smoke
 *
 * Exercises the rules that are easy to break without noticing: who may join
 * a board, what the socket server refuses, what a failed request answers
 * with. It talks to the real servers and the real database, creating guest
 * accounts and one room and deleting them again at the end.
 *
 * No dependencies: fetch and WebSocket are built into Node 22.
 */
import { createHash, randomBytes } from "node:crypto";

const API = process.env.API_URL ?? "http://localhost:3001";
const AI = process.env.AI_URL ?? "http://localhost:3002";
const WS = process.env.WS_URL ?? "ws://localhost:8080";

let failures = 0;
let skipped = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  - ${detail}` : ""}`);
  if (!ok) failures++;
}
const show = (value) => JSON.stringify(value)?.slice(0, 160);
// Every AI request here comes from one address, which may make 60 a minute. Rather than raise that for this
// run, it sends at most 40 in any minute: a request waits until the one 40 before it is a minute old.
const AI_A_MINUTE = 40;
const aiAt = [];
/** Waits until `n` AI requests can go out together, and counts them as sent. */
async function room(n = 1) {
  const wait = (aiAt.at(n - 1 - AI_A_MINUTE) ?? 0) + 60_000 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  for (let i = 0; i < n; i++) aiAt.push(Date.now());
}

async function api(method, path, options) {
  if (method === "POST" && /^\/ai\/(?!keys)/.test(path)) await room();
  return send(method, path, options);
}

async function send(method, path, { token, body } = {}) {
  // AI routes and search are the AI server's
  const res = await fetch((/^\/(ai|search)\b/.test(path) ? AI : API) + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

/** A socket whose incoming messages can be awaited by predicate. */
class Sock {
  constructor() {
    this.inbox = [];
    this.waiters = [];
    this.closeCode = null;
    this.ws = new WebSocket(WS);
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error(`could not connect to ${WS}`));
    });
    this.ws.onmessage = (event) => {
      this.inbox.push(JSON.parse(event.data));
      this.settle();
    };
    this.ws.onclose = (event) => {
      this.closeCode = event.code;
      this.settle();
    };
  }
  settle() {
    this.waiters = this.waiters.filter((waiter) => !waiter());
  }
  send(message) {
    this.ws.send(typeof message === "string" ? message : JSON.stringify(message));
  }
  /** The first message matching `match` (removed from the inbox), or null. */
  next(match, ms = 6000) {
    return new Promise((resolve) => {
      const attempt = () => {
        const index = this.inbox.findIndex(match);
        if (index === -1) return false;
        clearTimeout(timer);
        resolve(this.inbox.splice(index, 1)[0]);
        return true;
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter !== attempt);
        resolve(null);
      }, ms);
      if (!attempt()) this.waiters.push(attempt);
    });
  }
  /** The close code, or null if still open after `ms`. */
  closed(ms = 6000) {
    return new Promise((resolve) => {
      const attempt = () => {
        if (this.closeCode === null) return false;
        clearTimeout(timer);
        resolve(this.closeCode);
        return true;
      };
      const timer = setTimeout(() => resolve(null), ms);
      if (!attempt()) this.waiters.push(attempt);
    });
  }
  async authed(token) {
    await this.opened;
    this.send({ type: "auth", token });
    return (await this.next((m) => m.type === "ready")) !== null;
  }
  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const is = (type) => (m) => m.type === type;
const rect = { type: "rect", data: { x: 10, y: 20, width: 30, height: 40, color: "ink" } };

async function main() {
  const tokens = [];      // guest accounts to delete at the end
  const sockets = [];
  const sock = () => { const s = new Sock(); sockets.push(s); return s; };
  let registered = null;  // { token, password }

  try {
    /* ── sign-up validation ─────────────────────────────────────────── */
    const name = `smoke${randomBytes(4).toString("hex")}`;
    const email = `${name}@example.com`;
    const password = "correct-horse-battery";

    let r = await api("POST", "/signup", { body: { email: "not-an-email", username: name, password } });
    check("signup: a bad email is a 400 with a sentence", r.status === 400 && typeof r.data?.message === "string", show(r));
    r = await api("POST", "/signup", { body: { email, username: name, password: "" } });
    check("signup: an empty password is refused", r.status === 400, show(r));
    r = await api("POST", "/signup", { body: { email, username: "someone@else.com", password } });
    check("signup: a username cannot contain @", r.status === 400, show(r));

    r = await api("POST", "/signup", { body: { email: email.toUpperCase(), username: name, password } });
    check("signup: a valid account is created", r.status === 201, show(r));
    r = await api("POST", "/signup", { body: { email, username: name, password } });
    check("signup: a duplicate is a 409 with a string message", r.status === 409 && typeof r.data?.message === "string", show(r));

    r = await api("POST", "/signin", { body: { identifier: name, password } });
    check("signin: by username", r.status === 200 && typeof r.data?.token === "string", show(r));
    if (r.data?.token) registered = { token: r.data.token, password };
    r = await api("POST", "/signin", { body: { identifier: email, password } });
    check("signin: by email, whatever its case at signup", r.status === 200, show(r));
    r = await api("POST", "/signin", { body: { identifier: name, password: "wrong-password" } });
    check("signin: a wrong password is a 401", r.status === 401, show(r));

    /* ── two guests, one room ───────────────────────────────────────── */
    const guestA = await api("POST", "/guest");
    const guestB = await api("POST", "/guest");
    check("guest accounts can be created", guestA.status === 200 && guestB.status === 200, show(guestA));
    const A = guestA.data.token;
    const B = guestB.data.token;
    tokens.push(A, B);

    const roomName = `smoke-${randomBytes(3).toString("hex")}`;
    r = await api("POST", "/room", { token: A, body: { slug: "x" } });
    check("room: a too-short name is a 400", r.status === 400 && typeof r.data?.message === "string", show(r));
    r = await api("POST", "/room", { token: A, body: { slug: roomName } });
    check("room: created with a share id", r.status === 201 && typeof r.data?.shareId === "string", show(r));
    const roomId = String(r.data.roomId);
    const shareId = r.data.shareId;
    r = await api("POST", "/room", { token: A, body: { slug: roomName } });
    check("room: a duplicate name is a 409", r.status === 409, show(r));
    r = await api("PATCH", `/room/${roomId}`, { token: A, body: { slug: "a/b?c" } });
    check("room: a rename with URL characters is refused", r.status === 400, show(r));

    // names are unique site-wide, so two people starting unnamed boards at once must not clash
    const [u1, u2] = await Promise.all([api("POST", "/room", { token: A, body: {} }), api("POST", "/room", { token: B, body: {} })]);
    check("room: an unnamed board gets a stand-in name", u1.status === 201 && /^Untitled board [0-9a-z]{4}$/.test(u1.data?.slug ?? ""), show(u1));
    check("room: two unnamed boards never clash", u2.status === 201 && u2.data?.slug !== u1.data?.slug, show(u2));
    r = await api("GET", `/room/${u1.data?.shareId}`, { token: A });
    check("room: an unnamed board may be auto-titled", r.data?.room?.autoTitle === true, show(r));
    r = await api("GET", `/room/${shareId}`, { token: A });
    check("room: a named board is never auto-titled", r.data?.room?.autoTitle === false, show(r));
    await api("PATCH", `/room/${u1.data?.roomId}`, { token: A, body: { slug: `named-${randomBytes(3).toString("hex")}` } });
    r = await api("GET", `/room/${u1.data?.shareId}`, { token: A });
    check("room: renaming a board stops auto-title", r.data?.room?.autoTitle === false, show(r));

    /* ── who may get in ─────────────────────────────────────────────── */
    r = await api("GET", `/shapes/${roomId}`, { token: B });
    check("http: a non-member cannot read a board", r.status === 404, show(r));
    r = await api("POST", `/room/${encodeURIComponent(roomName)}/join`, { token: B });
    check("http: knowing a board's name does not let a stranger join", r.status === 404, show(r));

    const b = sock();
    check("ws: auth message is accepted", await b.authed(B));
    b.send({ type: "join_room", roomId });
    r = await b.next(is("error"));
    check("ws: a non-member cannot join a room by id", r?.code === "forbidden", show(r));
    b.send({ type: "shape", roomId, id: "smoke-1", shape: rect });
    r = await b.next(is("error"));
    check("ws: drawing in a room you have not joined is refused", r !== null, show(r));

    r = await api("POST", `/room/${shareId}/join`, { token: B });
    check("http: the share link id lets them join", r.status === 200 && r.data?.joined === true, show(r));
    b.send({ type: "join_room", roomId });
    check("ws: a member can join", (await b.next(is("joined"))) !== null);

    const a = sock();
    await a.authed(A);
    a.send({ type: "join_room", roomId });
    check("ws: the owner can join", (await a.next(is("joined"))) !== null);

    /* ── drawing ────────────────────────────────────────────────────── */
    a.send({ type: "shape", roomId, id: "smoke-1", shape: rect, seq: 7 });
    r = await a.next(is("ack"));
    check("ws: a numbered change is acknowledged once stored", r?.seq === 7, show(r));
    r = await b.next(is("shape"));
    check("ws: a shape reaches the other person", r?.id === "smoke-1" && r?.shape?.type === "rect", show(r));

    b.send({ type: "shape", roomId, id: "smoke-poison", shape: { type: "pencil", data: { points: null, color: "ink" } } });
    r = await b.next(is("error"));
    const leaked = await a.next((m) => m.type === "shape" && m.id === "smoke-poison", 800);
    check("ws: a malformed shape is refused and never relayed", r !== null && leaked === null, show(leaked));
    await b.next(is("resync"), 500);   // the sender is told to reload; not what this checks

    b.send({ type: "update_shape", roomId, update: { id: "smoke-1", shapeType: "rect", data: { x: 99, y: 20, width: 30, height: 40, color: "ink" } } });
    r = await a.next(is("update_shape"));
    check("ws: an update reaches the other person", r?.update?.data?.x === 99, show(r));

    b.send({ type: "stroke_start", roomId, strokeId: "st-1", color: "ink" });
    b.send({ type: "stroke_points", roomId, strokeId: "st-1", points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] });
    r = await a.next(is("stroke_points"));
    check("ws: live stroke points are relayed in batches", r?.points?.length === 2, show(r));

    // a second shape with a type the update then lies about
    a.send({ type: "shape", roomId, id: "smoke-2", shape: rect });
    await b.next(is("shape"));
    b.send({ type: "update_shape", roomId, update: { id: "smoke-2", shapeType: "circle", data: { centerX: 1, centerY: 1, radius: 5 } } });
    r = await b.next(is("resync"), 8000);
    check("ws: an update that does not match the stored type triggers a reload", r !== null, show(r));

    await new Promise((resolve) => setTimeout(resolve, 500));
    r = await api("GET", `/shapes/${roomId}`, { token: A });
    const stored = r.data?.shapes ?? [];
    check(
      "db: valid changes were stored, refused ones were not",
      stored.length === 2 &&
        stored.find((s) => s.id === "smoke-1")?.data?.x === 99 &&
        stored.find((s) => s.id === "smoke-2")?.type === "rect" &&
        stored.find((s) => s.id === "smoke-2")?.data?.width === 30,
      show(stored)
    );

    /* ── AI: drawing and tidying ────────────────────────────────────── */
    const guestC = await api("POST", "/guest");
    tokens.push(guestC.data.token);
    const draw = (token, body = { roomId, prompt: "Client and API, connected" }) => api("POST", "/ai/draw", { token, body });
    const twoBoxes = [{ type: "rect", x: 0, y: 0, width: 10, height: 10 }, { type: "rect", x: 50, y: 30, width: 10, height: 10 }];
    const tidy = (token, boxes = twoBoxes) => api("POST", "/ai/tidy", { token, body: { roomId, prompt: "line them up", boxes } });
    r = await draw(guestC.data.token);
    check("ai: no drawing on a board you are not on", r.status === 404, show(r));
    r = await draw(B);
    check("ai: a member with no key is asked to add one", r.status === 400 && /Add an AI key/.test(r.data?.message), show(r));
    r = await draw(B, { roomId, prompt: "   " });
    check("ai: an empty prompt is refused", r.status === 400, show(r));
    r = await draw(B, { roomId, prompt: "x".repeat(1001) });
    check("ai: a prompt over 1000 characters is refused", r.status === 400, show(r));
    r = await tidy(B, twoBoxes.slice(0, 1));
    check("ai: tidy needs at least two shapes", r.status === 400 && /two/.test(r.data?.message), show(r));
    r = await tidy(B, Array.from({ length: 201 }, () => twoBoxes[0]));
    check("ai: tidy takes at most 200 shapes", r.status === 400, show(r));
    const MOCK_KEY = "mock-valid-key-for-development";
    const aiKey = (await api("POST", "/ai/keys", { token: A, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } })).data?.key;
    r = await draw(A);
    check("ai: a key with no model chosen is a clear 400", r.status === 400 && /Choose a model/.test(r.data?.message), show(r));
    await api("PATCH", `/ai/keys/${aiKey?.id}`, { token: A, body: { defaultModel: "mock-small" } });
    r = await draw(A);
    check("ai: a model that ignores tools draws nothing, and says so", r.status === 422 && /model/i.test(r.data?.message), show(r));
    await api("PATCH", `/ai/keys/${aiKey?.id}`, { token: A, body: { defaultModel: "mock-large" } });
    r = await draw(A);
    const gen = r.data;
    check(
      "ai: key → factory → validated tool calls → shapes and a ticket",
      r.status === 200 && gen?.shapes?.length === 3 && typeof gen?.ticket === "string" && gen.usage?.output > 0,
      show(r)
    );
    check(
      "ai: the server puts words inside their shapes and runs connectors between them",
      gen?.shapes?.map((s) => s.data.label ?? s.type).join() === "Client,API,arrow",
      show(gen?.shapes)
    );
    r = await tidy(A);
    check("ai: tidy answers with operations for the browser to apply", r.status === 200 && r.data?.ops?.[0]?.name === "align" && !("shapes" in r.data), show(r));
    const pick = (text, canTidy = false) => api("POST", "/ai/pick", { token: A, body: { text, canTidy } });
    r = await pick("What does this board show?");
    check("ai: a question typed into the chat is picked as ask", r.status === 200 && r.data?.pick === "ask", show(r));
    r = await pick("Can you draw a login flow?");
    check("ai: a message asking for a drawing is picked as draw, even as a question", r.status === 200 && r.data?.pick === "draw", show(r));
    r = await pick("line them up", true);
    check("ai: tidy words with shapes selected are picked as tidy", r.status === 200 && r.data?.pick === "tidy", show(r));
    r = await pick("   ");
    check("ai: an empty chat message is refused before any model", r.status === 400, show(r));
    r = await api("GET", "/rooms", { token: gen.ticket });
    check("ai: a ticket does not work as a session token", r.status === 401, show(r));

    // moved by a whole offset, as the browser moves a drawing to a clear spot: still the AI's
    const moved = ({ type, data }) => ({
      type,
      data: data.points
        ? { ...data, points: data.points.map((p) => ({ x: p.x + 437, y: p.y - 91 })) }
        : { ...data, x: data.x + 437, y: data.y - 91 },
    });
    let seq = 100;
    for (const shape of gen.shapes) {
      a.send({ type: "shape", roomId, id: shape.id, shape: moved(shape), ticket: gen.ticket, seq: ++seq });
      await a.next((m) => m.type === "ack" && m.seq === seq);
    }
    r = await b.next((m) => m.type === "shape" && m.id === gen.shapes[0].id);
    check("ai: the shape reaches others as an ordinary shape, no ticket", r !== null && !("ticket" in r), show(r));

    const people = async () => (await api("GET", `/people/${roomId}`, { token: A })).data?.people ?? [];
    const aiOf = (list) => list.find((p) => p.username === "ChalkLine AI");
    let list = await people();
    check("ai: ChalkLine AI is listed as a contributor, for shapes moved to a clear spot", aiOf(list)?.shapes === gen.shapes.length, show(list));
    const shapesOfB = (list) => list.find((p) => p.username === guestB.data.username)?.shapes;

    // B replays A's ticket for an id of a fresh generation: stored, but as B's own
    const other = (await draw(A)).data;
    b.send({ type: "shape", roomId, id: other.shapes[0].id, shape: rect, ticket: gen.ticket, seq: 200 });
    await b.next((m) => m.type === "ack" && m.seq === 200);
    b.send({ type: "shape", roomId, id: other.shapes[1].id, shape: rect, ticket: other.ticket, seq: 201 });
    await b.next((m) => m.type === "ack" && m.seq === 201);
    list = await people();
    check(
      "ai: someone else's ticket, or a ticket for other ids, credits the sender",
      aiOf(list)?.shapes === gen.shapes.length && shapesOfB(list) === 2,
      show(list)
    );

    // A's own ticket, but the shape was changed on the way: stored as A's, not the AI's
    const shapesOfA = (list) => list.find((p) => p.username === guestA.data.username)?.shapes ?? 0;
    const shapesBefore = shapesOfA(list);
    const recoloured = { type: other.shapes[2].type, data: { ...other.shapes[2].data, color: "red" } };
    a.send({ type: "shape", roomId, id: other.shapes[2].id, shape: recoloured, ticket: other.ticket, seq: 202 });
    await a.next((m) => m.type === "ack" && m.seq === 202);
    list = await people();
    check(
      "ai: a generated shape changed before it is sent is credited to the sender",
      aiOf(list)?.shapes === gen.shapes.length && shapesOfA(list) === shapesBefore + 1,
      show(list)
    );

    // undo: what Game.undoLastGeneration sends
    a.send({ type: "delete_shapes", roomId, ids: [...gen.shapes.map((s) => s.id), other.shapes[2].id], seq: 300 });
    await a.next((m) => m.type === "ack" && m.seq === 300);
    list = await people();
    check("ai: once its shapes are undone, ChalkLine AI leaves the list", aiOf(list) === undefined, show(list));
    b.send({ type: "delete_shapes", roomId, ids: [other.shapes[0].id, other.shapes[1].id], seq: 301 });
    await b.next((m) => m.type === "ack" && m.seq === 301);

    for (let i = 0; i < 9; i++) await draw(guestC.data.token);
    r = await draw(guestC.data.token);
    check("ai: the eleventh AI request in a minute is turned away", r.status === 429 && /Slow down/.test(r.data?.message), show(r));

    /* ── export: the mock's drawings, read back off the board ───────── */
    // the browser's own reader and exporters (TypeScript, hence --experimental-strip-types), on what the server laid out
    const web = (file) => import(new URL(`../apps/web/${file}`, import.meta.url));
    const [{ diagramOf, layoutOf }, { toMermaid }, { toPlantUml }, { boxOf }] = await Promise.all(
      ["draw/diagram.ts", "draw/mermaid.ts", "draw/plantuml.ts", "tests/draw/board.ts"].map(web)
    );
    const guestD = await api("POST", "/guest");
    const D = guestD.data.token;
    tokens.push(D);
    const roomD = (await api("POST", "/room", { token: D, body: {} })).data;
    const keyD = (await api("POST", "/ai/keys", { token: D, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } })).data?.key;
    await api("PATCH", `/ai/keys/${keyD?.id}`, { token: D, body: { defaultModel: "mock-large" } });
    const readBack = async (prompt) => {
      const drawn = await api("POST", "/ai/draw", { token: D, body: { roomId: String(roomD?.roomId), prompt } });
      const diagram = diagramOf((drawn.data?.shapes ?? []).map(({ id, type, data }) => ({ ...data, id, type })), boxOf);
      const names = new Map(diagram.nodes.map((n) => [n.ref, n.name]));
      const text = { mermaid: toMermaid(diagram).text, plantuml: toPlantUml(diagram).text };
      return { diagram, layout: layoutOf(diagram).layout, name: (ref) => names.get(ref), ...text, shown: text.mermaid ? `${text.mermaid}\n${text.plantuml}` : show(drawn) };
    };
    const pairs = (t) => t.children.flatMap((c) => [`${t.node.name}>${c.node.name}`, ...pairs(c)]);

    let back = await readBack("a login flow");
    const flowDiagram = back.diagram;
    check(
      "export: the mock's flowchart reads back as its steps, its arrows and their Yes and No",
      back.layout?.kind === "flow" &&
        back.diagram.links.map((l) => `${back.name(l.from)}>${back.name(l.to)}${l.label ? `:${l.label}` : ""}`).join() ===
          "Start>Enter password,Enter password>Valid?,Valid?>Signed in:Yes,Valid?>Enter password:No,Signed in>End" &&
        back.mermaid.includes('-->|"Yes"|') && back.plantuml.includes(" : No"),
      back.shown
    );
    back = await readBack("an org chart");
    check(
      "export: the mock's org chart reads back as the same tree, a work breakdown in PlantUML",
      back.layout?.kind === "org" &&
        pairs(back.layout.tree).join() === "Ada Park\nCEO>CTO,CTO>Web team,CTO>Data team,Ada Park\nCEO>COO,COO>Operations,Ada Park\nCEO>CFO" &&
        back.plantuml.startsWith("@startwbs"),
      back.shown
    );
    back = await readBack("a mind map");
    check(
      "export: the mock's mind map reads back around its topic, both sides kept",
      back.layout?.kind === "mind" &&
        pairs(back.layout.tree).sort().join() ===
          ["Machine learning>Supervised", "Machine learning>Unsupervised", "Machine learning>Reinforcement", "Machine learning>Tools", "Supervised>Regression",
            "Supervised>Classification", "Unsupervised>Clustering", "Tools>Python", "Tools>PyTorch"].sort().join() &&
        back.mermaid.startsWith("mindmap\n") && /^\+\+ /m.test(back.plantuml) && /^-- /m.test(back.plantuml),
      back.shown
    );
    back = await readBack("a checkout sequence");
    const seqBack = back.layout?.kind === "sequence" ? back.layout.sequence : null;
    check(
      "export: the mock's sequence reads back in order, replies dashed and a message to itself",
      seqBack?.participants.map((p) => p.name).join() === "Shopper,Web app,API,Payments" &&
        seqBack.messages.map((m) => `${m.from}>${m.to}:${m.label}${m.reply ? "*" : ""}`).join() ===
          "0>1:Check out,1>2:POST /orders,2>3:Charge card,3>2:Approved*,2>2:Save order,2>1:201 Created*,1>0:Show receipt*" &&
        back.mermaid.includes("p4-->>p3: Approved") && back.plantuml.includes("p3 -> p3 : Save order"),
      back.shown
    );

    /* ── wireframes and sticky notes, read back off the board ───────── */
    // a fresh guest, so these requests stay clear of the AI limit the checks above lean on
    const guestE = await api("POST", "/guest");
    const E = guestE.data.token;
    tokens.push(E);
    const roomE = String((await api("POST", "/room", { token: E, body: {} })).data?.roomId);
    const keyE = (await api("POST", "/ai/keys", { token: E, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } })).data?.key;
    await api("PATCH", `/ai/keys/${keyE?.id}`, { token: E, body: { defaultModel: "mock-large" } });
    const drawnOn = (res) => {
      const shapes = (res.data?.shapes ?? []).map(({ id, type, data }) => ({ ...data, id, type }));
      const diagram = diagramOf(shapes, boxOf);
      const frames = diagram.nodes.filter((n) => shapes.some((s) => s.id === n.id && s.fill === "none" && !n.parent));
      const shapeOf = (n) => shapes.find((s) => s.id === n.id);
      return { res, shapes, diagram, frames, shapeOf, firstLine: (ref) => diagram.nodes.find((n) => n.ref === ref)?.name.split("\n")[0] };
    };
    const drawE = async (prompt) => drawnOn(await api("POST", "/ai/draw", { token: E, body: { roomId: roomE, prompt } }));
    let w = await drawE("a wireframe of a login screen and a home screen");
    check(
      "wireframe: two phone screens, every part inside its screen, an arrow each way between them with its words",
      w.res.status === 200 && w.frames.length === 2 && w.frames.every((f) => w.shapeOf(f).width === 360) &&
        w.diagram.nodes.every((n) => w.frames.includes(n) || n.parent) &&
        w.diagram.links.map((l) => `${w.firstLine(l.from)}>${w.firstLine(l.to)}:${l.label}`).join() === "Log in>Home:Sign in,Home>Log in:Sign out" &&
        w.shapes.some((s) => s.label === "Sign in" && s.fill === "solid" && s.color === "blue"),
      show(w.res)
    );
    w = await drawE("a dashboard for a web shop");
    check(
      "wireframe: a desktop dashboard is one 960-wide screen, its parts all inside it, nothing in it read as an arrow",
      w.res.status === 200 && w.frames.length === 1 && w.shapeOf(w.frames[0]).width === 960 && w.diagram.nodes.every((n) => w.frames.includes(n) || n.parent) &&
        w.diagram.links.length === 0 && w.diagram.loose.length === 0,
      show(w.res)
    );
    w = await drawE("brainstorm launch risks");
    const tinted = w.diagram.nodes.filter((n) => w.shapeOf(n)?.fill === "solid");
    check(
      "brainstorm: notes in three themed frames, each tinted in its frame's colour, yellow mapped to amber, named as notes",
      w.res.status === 200 && w.res.data?.diagram === "sticky_notes" && w.frames.map((f) => w.shapeOf(f).color).join() === "blue,green,amber" && tinted.length === 7 &&
        tinted.every((n) => n.parent && w.shapeOf(n).color === w.shapeOf(w.diagram.nodes.find((f) => f.ref === n.parent)).color),
      show(w.res)
    );
    const flowBoard = (await web("draw/digest.ts")).digestOf(flowDiagram);
    const brainstorm = (token, body) => api("POST", "/ai/brainstorm", { token, body: { roomId: roomE, prompt: "risks", board: flowBoard, ...body } });
    w = drawnOn(await brainstorm(E));
    check(
      "brainstorm: the button's request reads the board, a note on each box, under the topic",
      w.res.status === 200 && w.shapes.some((s) => s.type === "text" && s.text === "risks") &&
        ["Start", "Enter password", "Valid?", "Signed in", "End"].every((n) => w.shapes.some((s) => s.label === `What if ${n} fails?`)),
      show(w.res)
    );
    w = drawnOn(await brainstorm(E, { prompt: "" }));
    const notOn = await brainstorm(B);
    const noBoard = await brainstorm(E, { board: undefined });
    check(
      "brainstorm: no topic means the board itself; not on the board is a 404, no board a 400",
      w.res.status === 200 && !w.shapes.some((s) => s.type === "text") && notOn.status === 404 && noBoard.status === 400,
      show([w.res.status, notOn.status, noBoard.status])
    );

    /* ── Ask: your chat about a board is yours alone ────────────────── */
    const { digestOf } = await web("draw/digest.ts");
    const board = digestOf(flowDiagram);
    const roomIdD = String(roomD?.roomId);
    const askD = (body) => api("POST", "/ai/ask", { token: D, body: { roomId: roomIdD, question: "What's on this board?", board, ...body } });
    const chatOf = (token) => api("GET", `/ai/chat/${roomIdD}`, { token });
    // NDJSON: a line per piece of the answer, then done
    const linesOf = (res) => String(typeof res.data === "string" ? res.data : JSON.stringify(res.data)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const textOf = (res) => linesOf(res).map((l) => l.text ?? "").join("");
    r = await askD();
    const streamed = linesOf(r);
    const answered = textOf(r);
    check(
      "ask: the answer streams in pieces, from the board the browser read, then says it's done",
      r.status === 200 && streamed.filter((l) => l.text).length > 1 && streamed.at(-1)?.done === true &&
        /^This board has 5 boxes:/.test(answered) && ["Start", "Enter password", "Valid?", "Signed in", "End"].every((n) => answered.includes(n)),
      show(r)
    );
    r = await chatOf(D);
    check(
      "ask: the question and its answer are kept, in order",
      r.status === 200 && r.data?.messages?.map((m) => m.role).join() === "user,assistant" && r.data.messages[0].text === "What's on this board?",
      show(r)
    );
    await api("POST", `/room/${roomD?.shareId}/join`, { token: B });
    r = await chatOf(B);
    check("ask: another member of the board sees none of it", r.status === 200 && r.data?.messages?.length === 0, show(r));
    r = await chatOf(guestC.data.token);
    check("ask: someone not on the board can't read a chat there", r.status === 404, show(r));
    const cleared = await api("DELETE", `/ai/chat/${roomIdD}`, { token: B });
    r = await chatOf(D);
    check("ask: clearing your chat leaves everyone else's", cleared.status === 204 && r.data?.messages?.length === 2, show([cleared.status, r.data]));
    r = await askD({ question: "x".repeat(1001) });
    check("ask: a question over 1000 characters is refused", r.status === 400, show(r));
    r = await askD({ board: { ...board, words: Array.from({ length: 100 }, () => ({ text: "x".repeat(300) })) } });
    check("ask: a board past the size limit is refused", r.status === 400 && /too big/.test(r.data?.message), show(r));
    const stopper = new AbortController();
    await room();
    const stopped = await fetch(`${AI}/ai/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${D}` },
      body: JSON.stringify({ roomId: roomIdD, question: "Stop me partway", board }),
      signal: stopper.signal,
    });
    const reading = stopped.body.getReader();
    await reading.read();
    stopper.abort();
    await reading.read().catch(() => {});
    let kept = null;
    // the server keeps it once it sees the tab go
    for (let i = 0; i < 20 && !kept; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const mine = (await chatOf(D)).data?.messages ?? [];
      if (mine.at(-2)?.text === "Stop me partway") kept = mine.at(-1);
    }
    check(
      "ask: an answer stopped partway keeps what arrived, marked as stopped",
      stopped.status === 200 && /^This\b.* \(stopped\)$/.test(kept?.text ?? "") && kept.text.length < answered.length,
      show(kept)
    );
    // Critique: what checking the board finds reaches the model, which the mock repeats
    const refOf = (name) => board.nodes.find((n) => n.name === name)?.ref;
    const flawed = { ...board, links: board.links.filter((l) => l.label !== "No"), loose: [{ from: refOf("Signed in"), directed: true }] };
    r = await askD({ question: "Critique this board", board: flawed, kind: "critique" });
    check(
      "critique: checking the board finds the arrow to nothing and the decision with one way out",
      r.status === 200 &&
        textOf(r).includes(`- An arrow from ${refOf("Signed in")} points at nothing.`) &&
        textOf(r).includes(`- Decision ${refOf("Valid?")} has only one way out.`),
      show(textOf(r))
    );
    r = await askD({ question: "Summarise this board", kind: "summary" });
    check("summary: the summary comes from the board", r.status === 200 && textOf(r) === "This board shows Start, Enter password, Valid?, Signed in, End.", show(r));
    await api("DELETE", `/ai/chat/${roomIdD}`, { token: D });
    r = await chatOf(D);
    check("ask: clearing your own chat empties it", r.status === 200 && r.data?.messages?.length === 0, show(r));

    /* ── auto-title ─────────────────────────────────────────────────── */
    // A, whose mock key draws, has AI requests to spare; D has used its ten this minute
    const unnamed = async () => (await api("POST", "/room", { token: A, body: {} })).data;
    const [t1, t2] = [await unnamed(), await unnamed()];
    const title = (token, room) => api("POST", "/ai/title", { token, body: { roomId: String(room?.roomId), board } });
    await api("POST", `/room/${t1?.shareId}/join`, { token: B });
    r = await title(B, t1);
    check("title: only the board's owner can have it named", r.status === 403, show(r));
    r = await title(A, t1);
    const named = r.data?.slug;
    check("title: an unnamed board is named from what's on it", r.status === 200 && /^Mock board( [2-5])?$/.test(named ?? "") && r.data?.previous === t1?.slug, show(r));
    r = await title(A, t2);
    check("title: a name already taken gets a number", r.status === 200 && /^Mock board [2-5]$/.test(r.data?.slug ?? "") && r.data?.slug !== named, show(r));
    r = await title(A, t1);
    check("title: a board is named once", r.status === 409, show(r));
    const undone = await api("PATCH", `/room/${t1?.roomId}`, { token: A, body: { slug: t1?.slug } });
    r = await title(A, t1);
    check("title: undo puts the stand-in back, and it stays", undone.status === 200 && undone.data?.slug === t1?.slug && r.status === 409, show(r));

    /* ── fix spelling and translate ─────────────────────────────────── */
    // the registered account hasn't asked the AI anything yet
    const R = registered?.token;
    const keyR = (await api("POST", "/ai/keys", { token: R, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } })).data?.key;
    await api("PATCH", `/ai/keys/${keyR?.id}`, { token: R, body: { defaultModel: "mock-large" } });
    const roomR = String((await api("POST", "/room", { token: R, body: {} })).data?.roomId);
    const words = (body) => api("POST", "/ai/words", { token: R, body: { roomId: roomR, mode: "spelling", items: [{ id: "a", text: "teh cart" }], ...body } });
    r = await words({ mode: "translate" });
    check("words: translating needs a language", r.status === 400 && /language/.test(r.data?.message), show(r));
    r = await words({ items: Array.from({ length: 301 }, (_, i) => ({ id: `s${i}`, text: "word" })) });
    check("words: at most 300 shapes at once", r.status === 400, show(r));
    r = await words({ items: [{ id: "a", text: "teh cart" }, { id: "b", text: "fine" }, { id: "c", text: "We recieve it" }] });
    check(
      "words: the slips come back fixed, for the ids sent and only those",
      r.status === 200 && JSON.stringify(r.data?.changes) === JSON.stringify([{ id: "a", text: "the cart" }, { id: "c", text: "We receive it" }]) && r.data?.skipped === 0,
      show(r)
    );
    r = await words({ mode: "translate", language: "Spanish", items: [{ id: "x1", text: "Cart" }, { id: "x2", text: "Pay" }] });
    check("words: translating changes every item", r.status === 200 && r.data?.changes?.map((c) => `${c.id}=${c.text}`).join() === "x1=[Spanish] Cart,x2=[Spanish] Pay", show(r));
    r = await api("POST", "/ai/words", { token: B, body: { roomId: roomR, mode: "spelling", items: [{ id: "a", text: "teh" }] } });
    check("words: someone not on the board gets a 404", r.status === 404, show(r));

    /* ── AI limits: two at once ─────────────────────────────────────── */
    // The mock takes a second and a half, so three sent together overlap. They go out through send, once
    // there is room for all three: api could hold one of them back.
    const drawR = (how = api) => how("POST", "/ai/draw", { token: R, body: { roomId: roomR, prompt: "Client and API, connected" } });
    await room(3);
    const together = await Promise.all([drawR(send), drawR(send), drawR(send)]);
    const waiting = together.filter((res) => res.status === 429);
    check(
      "ai limits: of three requests sent together, two run and the third is told to wait for one",
      together.filter((res) => res.status === 200).length === 2 && waiting.length === 1 && /still running/.test(waiting[0]?.data?.message),
      show(together.map((res) => [res.status, res.data?.message]))
    );
    r = await drawR();
    check("ai limits: once they have finished, the next request runs", r.status === 200, show(r));

    /* ── "asking the AI" badge ──────────────────────────────────────── */
    const busyCount = (n) => (m) => m.type === "ai_busy" && m.userIds?.length === n;
    const a2 = sock();
    await a2.authed(A);
    a2.send({ type: "join_room", roomId });
    await a2.next(is("joined"));
    a2.send({ type: "ai_status", roomId, busy: true });
    check("ai-busy: the room hears who is asking the AI", (await b.next(busyCount(1))) !== null);
    const b2 = sock();
    await b2.authed(B);
    b2.send({ type: "join_room", roomId });
    check("ai-busy: someone joining mid-generation is told", (await b2.next(busyCount(1))) !== null);
    a2.send({ type: "ai_status", roomId, busy: false });
    check("ai-busy: finishing clears it", (await b.next(busyCount(0))) !== null);
    a2.send({ type: "ai_status", roomId, busy: true });
    await b.next(busyCount(1));
    a2.close();
    check("ai-busy: a tab closing mid-generation clears it", (await b.next(busyCount(0))) !== null);
    b2.close();

    /* ── what changed since your last visit ─────────────────────────── */
    const idOf = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url")).userId;
    // the visit is written as the socket leaves, without waiting
    const visited = async (token, room) => {
      for (let i = 0; i < 20; i++) {
        if ((await api("GET", `/changes/${room}`, { token })).data?.since) return true;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return false;
    };
    const visitBoard = (await api("POST", "/room", { token: A, body: {} })).data;
    const visitRoom = String(visitBoard?.roomId);
    await api("POST", `/room/${visitBoard?.shareId}/join`, { token: B });
    r = await api("GET", `/changes/${visitRoom}`, { token: B });
    check("changes: a first visit shows nothing", r.status === 200 && r.data?.since === null && r.data.added.length === 0 && r.data.changed.length === 0, show(r));
    const va = sock();
    await va.authed(A);
    va.send({ type: "join_room", roomId: visitRoom });
    await va.next(is("joined"));
    const tag = randomBytes(3).toString("hex");
    const visitIds = [1, 2, 3, 4].map((n) => `changed-${tag}-${n}`);
    let vseq = 0;
    const acked = async (message) => {
      va.send({ ...message, roomId: visitRoom, seq: ++vseq });
      return (await va.next((m) => m.type === "ack" && m.seq === vseq)) !== null;
    };
    for (const id of visitIds.slice(0, 3)) await acked({ type: "shape", id, shape: rect });
    // B looks in and leaves; then A leaves and comes back
    const vb = sock();
    await vb.authed(B);
    vb.send({ type: "join_room", roomId: visitRoom });
    await vb.next(is("joined"));
    vb.close();
    check("changes: leaving a board records the visit", await visited(B, visitRoom));
    va.send({ type: "leave_room", roomId: visitRoom });
    const aVisited = await visited(A, visitRoom);
    va.send({ type: "join_room", roomId: visitRoom });
    await va.next(is("joined"));
    const movedTo = (x) => ({ ...rect.data, x });
    const wrote =
      (await acked({ type: "shape", id: visitIds[3], shape: rect })) &&
      (await acked({ type: "update_shape", update: { id: visitIds[0], shapeType: "rect", data: movedTo(50) } })) &&
      (await acked({ type: "update_shapes", updates: visitIds.slice(1, 3).map((id) => ({ id, shapeType: "rect", data: movedTo(60) })) }));
    r = await api("GET", `/changes/${visitRoom}`, { token: B });
    const allByA = (list) => list.every((c) => c.by === idOf(A));
    check(
      "changes: back on the board, B sees what A added and changed",
      wrote &&
        r.status === 200 &&
        r.data.added.map((c) => c.id).join() === visitIds[3] &&
        r.data.changed.map((c) => c.id).sort().join() === visitIds.slice(0, 3).sort().join() &&
        allByA([...r.data.added, ...r.data.changed]) &&
        typeof r.data.names?.[idOf(A)] === "string" &&
        r.data.more === false,
      show(r)
    );
    r = await api("GET", `/changes/${visitRoom}`, { token: A });
    check("changes: your own work is left out", aVisited && r.status === 200 && r.data.added.length === 0 && r.data.changed.length === 0, show(r));
    r = await api("GET", `/changes/${visitRoom}`, { token: guestC.data.token });
    check("changes: someone not on the board gets a 404", r.status === 404, show(r));
    va.close();

    /* ── AI key vault ───────────────────────────────────────────────── */
    const C = guestC.data.token;
    r = await api("POST", "/ai/keys", { token: C, body: { provider: "mock", label: "Bad", apiKey: "mock-wrong-key-0123456789" } });
    check("keys: a key the provider refuses is a 400", r.status === 400 && /refused/.test(r.data?.message), show(r));
    r = await api("POST", "/ai/keys", { token: C, body: { provider: "cohere", label: "X", apiKey: MOCK_KEY } });
    check("keys: an unknown provider is refused", r.status === 400, show(r));
    r = await api("POST", "/ai/keys", { token: C, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } });
    const keyId = r.data?.key?.id;
    check(
      "keys: a good key is saved, masked, first one is the default",
      r.status === 201 && r.data.key.masked.endsWith(MOCK_KEY.slice(-4)) && r.data.key.isDefault && r.data.models?.length === 2,
      show(r)
    );
    check("keys: the saved key is never sent back", !JSON.stringify(r.data).includes(MOCK_KEY));
    r = await api("GET", "/ai/keys", { token: C });
    check("keys: listing never contains the key", r.status === 200 && r.data.keys.length === 1 && !JSON.stringify(r.data).includes(MOCK_KEY), show(r));
    r = await api("GET", `/ai/keys/${keyId}/models`, { token: C });
    check("keys: the server can open the key to use it", r.status === 200 && r.data.models?.[0] === "mock-large", show(r));
    r = await api("PATCH", `/ai/keys/${keyId}`, { token: C, body: { defaultModel: "mock-large", label: "Renamed" } });
    check("keys: label and model can change", r.status === 200 && r.data.key.defaultModel === "mock-large" && r.data.key.label === "Renamed", show(r));
    const theirs = await Promise.all([
      api("GET", `/ai/keys/${keyId}/models`, { token: B }),
      api("PATCH", `/ai/keys/${keyId}`, { token: B, body: { label: "Mine now" } }),
      api("DELETE", `/ai/keys/${keyId}`, { token: B }),
    ]);
    check("keys: someone else's key is a 404 for every action", theirs.every((x) => x.status === 404), show(theirs.map((x) => x.status)));
    for (let i = 2; i <= 10; i++) {
      await api("POST", "/ai/keys", { token: C, body: { provider: "mock", label: `Mock ${i}`, apiKey: MOCK_KEY } });
    }
    r = await api("POST", "/ai/keys", { token: C, body: { provider: "mock", label: "Eleven", apiKey: MOCK_KEY } });
    check("keys: at most 10 keys per account", r.status === 400 && /10 keys/.test(r.data?.message), show(r));
    r = await api("DELETE", `/ai/keys/${keyId}`, { token: C });
    const left = (await api("GET", "/ai/keys", { token: C })).data?.keys ?? [];
    check("keys: deleting the default hands it to another key", r.status === 204 && left.length === 9 && left.filter((k) => k.isDefault).length === 1, show(left.length));

    /* ── owner-only, and limits ─────────────────────────────────────── */
    b.send({ type: "clear_room", roomId });
    r = await b.next(is("error"));
    check("ws: only the owner can clear a board", r !== null, show(r));

    const stranger = sock();
    await stranger.opened;
    stranger.send({ type: "join_room", roomId });
    check("ws: a socket that skips auth is closed", (await stranger.closed()) === 4401);

    const forged = sock();
    await forged.opened;
    forged.send({ type: "auth", token: "not.a.token" });
    check("ws: a bad token is closed", (await forged.closed()) === 4401);

    const big = sock();
    await big.authed(B);
    big.send(JSON.stringify({ type: "ping", pad: "x".repeat(3 * 1024 * 1024) }));
    check("ws: a frame over the size cap closes the socket", (await big.closed()) !== null);

    /* ── uploads ────────────────────────────────────────────────────── */
    const png = Buffer.concat([
      Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
      randomBytes(8),   // trailing bytes a decoder ignores, so every run uploads something new
    ]);
    const hash = createHash("sha256").update(png).digest("hex");
    const meta = { mimeType: "image/png", size: png.length, width: 1, height: 1 };
    const put = (url, body) => fetch(url, { method: "PUT", headers: { "Content-Type": "image/png" }, body });

    r = await api("POST", "/files/presign", { token: A, body: { hash, ...meta } });
    let storageUp = r.status === 200 && r.data?.exists === false;
    if (storageUp) {
      try {
        const oversized = await put(r.data.uploadUrl, Buffer.concat([png, Buffer.alloc(4096)]));
        check("upload: the URL only takes the size it was signed for", !oversized.ok, String(oversized.status));
        const uploaded = await put(r.data.uploadUrl, png);
        check("upload: the browser can PUT to the pending key", uploaded.ok, String(uploaded.status));
      } catch {
        storageUp = false;
      }
    }
    if (!storageUp) {
      skipped++;
      console.log("SKIP  uploads - object storage is not reachable (docker compose up -d)");
    } else {
      check("upload: the pending key is not the public one", new URL(r.data.uploadUrl).pathname.includes("/tmp/"));
      r = await api("POST", "/files/confirm", { token: A, body: { hash, width: 1, height: 1 } });
      check("upload: genuine bytes are confirmed", r.status === 200 && typeof r.data?.url === "string", show(r));
      const served = r.data?.url ? await fetch(r.data.url) : null;
      check(
        "upload: the stored object is the bytes, typed by the server",
        served?.ok === true &&
          served.headers.get("content-type") === "image/png" &&
          createHash("sha256").update(Buffer.from(await served.arrayBuffer())).digest("hex") === hash,
        String(served?.status)
      );

      // someone claims a hash and uploads different bytes under it
      const claimed = createHash("sha256").update(randomBytes(32)).digest("hex");
      r = await api("POST", "/files/presign", { token: B, body: { hash: claimed, ...meta } });
      await put(r.data.uploadUrl, png);
      r = await api("POST", "/files/confirm", { token: B, body: { hash: claimed, width: 1, height: 1 } });
      check("upload: bytes that do not match their hash are refused", r.status === 422, show(r));
      r = await api("POST", "/files/confirm", { token: B, body: { hash: claimed, width: 1, height: 1 } });
      check("upload: and the pending object is gone afterwards", r.status === 409, show(r));

      // not an image at all, hashed honestly
      const html = Buffer.from(`<script>alert(${Date.now()})</script>`);
      const htmlHash = createHash("sha256").update(html).digest("hex");
      r = await api("POST", "/files/presign", { token: B, body: { hash: htmlHash, mimeType: "image/png", size: html.length, width: 1, height: 1 } });
      await put(r.data.uploadUrl, html);
      r = await api("POST", "/files/confirm", { token: B, body: { hash: htmlHash, width: 1, height: 1 } });
      check("upload: a file that is not an image is refused", r.status === 422, show(r));

      /* ── image descriptions ───────────────────────────────────────── */
      const info = (token, h) => api("GET", `/files/${h}`, { token });
      // described in the background, so give it a few seconds
      const described = async (token, h) => {
        for (let i = 0; i < 40; i++) {
          const res = await info(token, h);
          if (res.data?.description) return res;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return info(token, h);
      };
      r = await described(A, hash);
      check("describe: an upload by someone with a key is described in the background", r.status === 200 && r.data?.description === "A test picture, 1 by 1 pixels.", show(r));
      // B has no key: their upload stays undescribed, until someone with a key adds the same picture
      const plain = Buffer.concat([png.subarray(0, png.length - 8), randomBytes(8)]);
      const plainHash = createHash("sha256").update(plain).digest("hex");
      r = await api("POST", "/files/presign", { token: B, body: { hash: plainHash, ...meta, size: plain.length } });
      await put(r.data.uploadUrl, plain);
      await api("POST", "/files/confirm", { token: B, body: { hash: plainHash, width: 1, height: 1 } });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      r = await info(B, plainHash);
      check("describe: an upload by someone without a key isn't described", r.status === 200 && r.data?.description === null && r.data?.width === 1, show(r));
      r = await api("POST", "/files/presign", { token: A, body: { hash: plainHash, ...meta, size: plain.length } });
      const again = await described(A, plainHash);
      check("describe: someone with a key adding the same picture gets it described", r.data?.exists === true && again.data?.description === "A test picture, 1 by 1 pixels.", show(again));
      const unknown = await info(A, createHash("sha256").update(randomBytes(16)).digest("hex"));
      const malformed = await info(A, "not-a-hash");
      const anonymous = await api("GET", `/files/${hash}`);
      check("describe: an unknown or malformed hash is a 404, no login a 401", unknown.status === 404 && malformed.status === 404 && anonymous.status === 401, show([unknown.status, malformed.status, anonymous.status]));

      // reading a board: an arrow to an image is read as one, and the image is described as it's read
      const fresh = Buffer.concat([png.subarray(0, png.length - 8), randomBytes(8)]);
      const freshHash = createHash("sha256").update(fresh).digest("hex");
      r = await api("POST", "/files/presign", { token: B, body: { hash: freshHash, ...meta, size: fresh.length } });
      await put(r.data.uploadUrl, fresh);
      await api("POST", "/files/confirm", { token: B, body: { hash: freshHash, width: 1, height: 1 } });
      const guestF = await api("POST", "/guest");
      const F = guestF.data.token;
      tokens.push(F);
      const roomF = String((await api("POST", "/room", { token: F, body: {} })).data?.roomId);
      const keyF = (await api("POST", "/ai/keys", { token: F, body: { provider: "mock", label: "Mock", apiKey: MOCK_KEY } })).data?.key;
      await api("PATCH", `/ai/keys/${keyF?.id}`, { token: F, body: { defaultModel: "mock-large" } });
      const pictured = (await web("draw/digest.ts")).digestOf(
        diagramOf(
          [
            { type: "rect", id: "phone", x: 0, y: 0, width: 100, height: 40, color: "ink", label: "Phone" },
            { type: "image", id: "pic", x: 300, y: 0, width: 100, height: 60, hash: freshHash, color: "ink" },
            { type: "arrow", id: "see", color: "ink", points: [{ x: 106, y: 20 }, { x: 294, y: 20 }] },
          ],
          boxOf,
        ),
      );
      r = await api("POST", "/ai/ask", { token: F, body: { roomId: roomF, question: "What's on this board?", board: pictured } });
      const seen = await info(F, freshHash);
      check(
        "describe: an arrow to an image reads as one, and Ask describes the image as it reads the board",
        pictured.links.length === 1 && pictured.nodes[1]?.shape === "image" && r.status === 200 &&
          textOf(r) === "This board has 1 box: Phone. Images: A test picture, 1 by 1 pixels." && seen.data?.description === "A test picture, 1 by 1 pixels.",
        show([pictured.links, textOf(r), seen.data])
      );

      /* ── making an image ──────────────────────────────────────────── */
      const asked = `a blue kite ${randomBytes(4).toString("hex")}`;
      const makeImage = (token, room = roomF) => api("POST", "/ai/image", { token, body: { roomId: room, prompt: asked } });
      r = await makeImage(F);
      check("image: with no Images model chosen, the answer says how to get one", r.status === 400 && /Images model/.test(r.data?.message), show(r));
      await api("PATCH", `/ai/keys/${keyF?.id}`, { token: F, body: { imageModel: "mock-image" } });
      const notOnF = await makeImage(B);
      r = await makeImage(F);
      const made = r.data?.shapes?.[0];
      const kept = made ? await info(F, made.data.hash) : null;
      check(
        "image: the mock's image is stored with what was asked for as its description, and lands 480 wide as a generation",
        r.status === 200 && r.data?.diagram === "image" && r.data?.shapes?.length === 1 && made?.type === "image" &&
          made.data.width === 480 && made.data.height === 480 && typeof r.data?.ticket === "string" &&
          kept?.data?.description === asked && kept?.data?.width === 512,
        show([r, kept?.data])
      );
      check("image: someone not on the board gets a 404", notOnF.status === 404, show(notOnF));
      if (made) {
        const f = sock();
        await f.authed(F);
        f.send({ type: "join_room", roomId: roomF });
        await f.next(is("joined"));
        f.send({ type: "shape", roomId: roomF, id: made.id, shape: { type: "image", data: { ...made.data, x: 640, y: -120 } }, ticket: r.data.ticket, seq: 1 });
        await f.next((m) => m.type === "ack" && m.seq === 1);
        const listF = (await api("GET", `/people/${roomF}`, { token: F })).data?.people ?? [];
        check("image: placed with its ticket, it's credited to ChalkLine AI", listF.find((p) => p.username === "ChalkLine AI")?.shapes === 1, show(listF));
        // "kite <hex>": words nobody wrote on the board, only in the picture's description
        const pictureFound = await api("POST", "/search", { token: F, body: { q: asked.slice(7) } });
        check(
          "search: a picture is found by the words of its description",
          pictureFound.status === 200 && pictureFound.data.results.some((row) => String(row.roomId) === roomF && row.shapeIds.join() === made.id),
          show(pictureFound)
        );
      }
    }

    /* ── annotating an image ────────────────────────────────────────── */
    // no storage needed: the browser sends its own copy of the picture. E, as a new guest would put a third run in an hour past /guest's limit
    const pictureBox = { x: 1000, y: 400, width: 300, height: 200 };
    const annotate = (token, image = png.toString("base64")) => api("POST", "/ai/annotate", { token, body: { roomId: roomE, prompt: "", image, box: pictureBox } });
    r = await annotate(E);
    const callouts = (r.data?.shapes ?? []).map(({ id, type, data }) => ({ ...data, id, type }));
    const onPicture = (p) => p.x >= pictureBox.x - 12 && p.x <= pictureBox.x + pictureBox.width + 12 && p.y >= pictureBox.y - 12 && p.y <= pictureBox.y + pictureBox.height + 12;
    check(
      "annotate: the mock's three labels land in red beside the image sent, each arrow ending on it",
      r.status === 200 && r.data?.diagram === "annotations" && r.data?.anchored === true && typeof r.data?.ticket === "string" &&
        callouts.filter((s) => s.type === "rect").length === 3 && callouts.every((s) => s.color === "red") &&
        callouts.filter((s) => s.type === "rect").every((s) => s.x + s.width <= pictureBox.x || s.x >= pictureBox.x + pictureBox.width) &&
        callouts.filter((s) => s.type === "arrow").every((s) => onPicture(s.points.at(-1))),
      show(r)
    );
    const labelled = diagramOf([{ type: "image", id: "pic", ...pictureBox, hash: "ab".repeat(32), color: "ink" }, ...callouts], boxOf);
    const pictureRef = labelled.nodes.find((n) => n.shape === "image")?.ref;
    check(
      "annotate: read back, each label has an arrow to the image",
      labelled.links.length === 3 && labelled.links.every((l) => l.directed && l.to === pictureRef && labelled.nodes.find((n) => n.ref === l.from)?.shape === "box"),
      show(labelled.links)
    );
    const notOnE = await annotate(B);
    const tooBig = await annotate(E, "A".repeat(3_200_000));
    check("annotate: someone not on the board gets a 404, a body over 3 MB a 413", notOnE.status === 404 && tooBig.status === 413, show([notOnE.status, tooBig.status]));

    /* ── handwriting to text ────────────────────────────────────────── */
    // three notes as the browser sends them: a picture of each (any image does for the mock), where it is and its colour
    const noteAt = (x, y, height, color) => ({ image: png.toString("base64"), box: { x, y, width: 200, height }, color });
    const handwriting = (token, notes) => api("POST", "/ai/handwriting", { token, body: { roomId: roomE, notes } });
    r = await handwriting(E, [noteAt(40.4, 900.6, 50, "blue"), noteAt(400, 900, 150, "red"), noteAt(800, 900, 40, "ink")]);
    const typed = r.data?.shapes ?? [];
    check(
      "handwriting: of three notes the mock reads two, which come back as text at their notes' corners, in their colour and as tall as the writing",
      r.status === 200 && r.data?.diagram === "handwriting" && String(r.data?.read) === "0,1" && typeof r.data?.ticket === "string" && typed.every((s) => s.type === "text") &&
        JSON.stringify(typed.map((s) => [s.data.x, s.data.y, s.data.text, s.data.fontSize, s.data.color])) === JSON.stringify([[40, 901, "Mock note 1", 40, "blue"], [400, 900, "Mock note 2", 72, "red"]]),
      show(r)
    );
    if (typed.length === 2) {
      const h = sock();
      await h.authed(E);
      h.send({ type: "join_room", roomId: roomE });
      await h.next(is("joined"));
      typed.forEach((s, i) => h.send({ type: "shape", roomId: roomE, id: s.id, shape: { type: s.type, data: s.data }, ticket: r.data.ticket, seq: i + 1 }));
      await h.next((m) => m.type === "ack" && m.seq === 2);
      const listE = (await api("GET", `/people/${roomE}`, { token: E })).data?.people ?? [];
      check("handwriting: placed with their ticket, the texts are credited to ChalkLine AI", listE.find((p) => p.username === "ChalkLine AI")?.shapes === 2, show(listE));
    }
    // B for what is refused before the board is looked up: E's AI requests are near a minute's limit
    const nineNotes = await handwriting(B, Array.from({ length: 9 }, () => noteAt(0, 0, 50, "ink")));
    const notAPicture = await handwriting(B, [{ ...noteAt(0, 0, 50, "ink"), image: "AAAA" }]);
    const notOnNotes = await handwriting(B, [noteAt(0, 0, 50, "ink")]);
    // a model the capability check found can't see (mock-blind in capabilities.json) is refused before any call
    await api("PATCH", `/ai/keys/${keyE?.id}`, { token: E, body: { defaultModel: "mock-blind" } });
    const blind = await handwriting(E, [noteAt(0, 0, 50, "ink")]);
    await api("PATCH", `/ai/keys/${keyE?.id}`, { token: E, body: { defaultModel: "mock-large" } });
    check(
      "handwriting: nine notes or something that isn't a picture is a 400, someone not on the board gets a 404, and a model that can't see is told so",
      nineNotes.status === 400 && /At most 8/.test(nineNotes.data?.message) && notAPicture.status === 400 && notOnNotes.status === 404 &&
        blind.status === 400 && /can't see images/.test(blind.data?.message),
      show([nineNotes, notAPicture.status, notOnNotes.status, blind])
    );

    // room() did its job (a second's leeway for the timer)
    check(
      "ai limits: this run kept to 40 AI requests in any minute, clear of the 60 one address may make",
      aiAt.every((from, i) => (aiAt[i + AI_A_MINUTE] ?? Infinity) - from > 59_000),
      show(aiAt.map((at) => Math.round((at - aiAt[0]) / 1000)))
    );

    /* ── search across boards ───────────────────────────────────────── */
    {
      // D owns a new board, B joins it by its link, E never does (no new guests: /guest allows 20 an hour).
      // D holds a mock key, so D's searches also go by meaning; B holds none, so B's go by words alone
      const word = `q${randomBytes(4).toString("hex")}`;
      const newWord = `n${randomBytes(4).toString("hex")}`;
      const board = (await api("POST", "/room", { token: D, body: { slug: `search-${word}` } })).data;
      const searchRoom = String(board?.roomId);
      const search = (token, q) => api("POST", "/search", { token, body: { q } });
      const found = (res) => (res.data?.results ?? []).find((row) => row.roomId === board?.roomId);
      const sd = sock();
      await sd.authed(D);
      sd.send({ type: "join_room", roomId: searchRoom });
      await sd.next(is("joined"));
      let sseq = 0;
      const stored = async (message) => {
        sd.send({ ...message, roomId: searchRoom, seq: ++sseq });
        return (await sd.next((m) => m.type === "ack" && m.seq === sseq)) !== null;
      };
      const ids = { box: `find-${word}-box`, note: `find-${word}-note`, far: `find-${word}-far` };
      const boxData = (label) => ({ x: 0, y: 0, width: 220, height: 80, color: "ink", label });
      const words = (x, y, text) => ({ type: "text", data: { x, y, text, fontSize: 20, fontFamily: "sans-serif", color: "ink" } });
      const drew =
        (await stored({ type: "shape", id: ids.box, shape: { type: "rect", data: boxData(`Rate limiting ${word}`) } })) &&
        (await stored({ type: "shape", id: ids.note, shape: words(240, 20, "Token bucket, 100 requests a minute") })) &&
        (await stored({ type: "shape", id: ids.far, shape: words(5000, 3000, "Zebra migration plan") }));
      await api("POST", `/room/${board?.shareId}/join`, { token: B });

      r = await search(D, word);
      let hit = found(r);
      check(
        "search: the owner finds a board by a word on it, the word marked and its shapes named",
        drew && r.status === 200 && r.data.results.length === 1 && hit?.shareId === board.shareId && hit.slug === `search-${word}` && hit.owned === true &&
          hit.more === 0 && r.data.unread === 0 && hit.snippet.some((part) => part.hit && part.text === word) &&
          hit.shapeIds.join() === [ids.box, ids.note].join(),
        show(r)
      );
      check("search: with a key that embeds, a word on the board is matched by meaning as well", hit?.by === "both" && r.data?.meaning?.state === "on", show(r));
      const repeated = await search(D, word);
      check("search: the same search again gives the same rows in the same order", JSON.stringify(repeated.data?.results) === JSON.stringify(r.data?.results), show(repeated));
      r = await search(D, "throttling");
      hit = found(r);
      check(
        "search: by meaning, a board is found with none of the words searched on it",
        r.status === 200 && hit?.by === "meaning" && hit.shapeIds.join() === [ids.box, ids.note].join() && !hit.snippet.some((part) => part.hit) && r.data.meaning.state === "on",
        show(r)
      );
      r = await search(D, "xyzzy plugh");
      check("search: nonsense finds nothing, by words or by meaning", r.status === 200 && r.data.results.length === 0 && r.data.meaning.state === "on", show(r));
      r = await search(B, word);
      hit = found(r);
      check(
        "search: someone who joined the board finds it too, as someone else's; with no key, by words alone",
        r.status === 200 && hit?.owned === false && typeof hit.owner === "string" && hit.by === "words" && r.data.meaning.state === "off",
        show(r)
      );
      r = await search(E, word);
      const strangerByMeaning = await search(E, "throttling");
      check(
        "search: someone not on the board finds nothing of it, by words or by meaning",
        r.status === 200 && r.data.results.length === 0 && strangerByMeaning.data?.meaning?.state === "on" && strangerByMeaning.data.results.length === 0,
        show([r.data, strangerByMeaning.data])
      );
      r = await search(B, "zebra");
      hit = found(r);
      check("search: a far-off note is a piece of its own", hit?.shapeIds.join() === ids.far && hit.snippet.some((part) => part.hit && part.text === "Zebra"), show(r));
      const begins = await search(B, "limit");
      const middle = await search(B, "imiting");
      const both = await search(B, `bucket ${word}`);
      const apart = await search(B, `zebra ${word}`);
      check(
        "search: a word is matched from its beginning, and every word must be in the same piece",
        found(begins) !== undefined && middle.status === 200 && found(middle) === undefined && found(both) !== undefined && found(apart) === undefined,
        show([begins.data, middle.data, apart.data])
      );

      const edited = await stored({ type: "update_shape", update: { id: ids.box, shapeType: "rect", data: boxData(`Quota policy ${newWord}`) } });
      const byNew = await search(D, newWord);
      const byOld = await search(B, word);
      const oldMeaning = await search(D, "throttling");
      check(
        "search: an edited label is found by its new words and no longer by its old, by words or by meaning",
        edited && found(byNew)?.by === "both" && found(byOld) === undefined && oldMeaning.status === 200 && found(oldMeaning) === undefined,
        show([byNew.data, byOld.data, oldMeaning.data])
      );
      // the mock turns away a question with ⚠ in it, as a busy provider would
      r = await search(D, `${newWord} ⚠`);
      check(
        "search: when searching by meaning fails, word matches still answer, with the provider's sentence",
        r.status === 200 && found(r)?.by === "words" && r.data.meaning.state === "failed" && /rate limiting this key/.test(r.data.meaning.message),
        show(r)
      );
      const erased = await stored({ type: "delete_shape", id: ids.far });
      r = await search(D, "zebra");
      check("search: a deleted shape's words are no longer found", erased && r.status === 200 && found(r) === undefined, show(r));

      const refused = await Promise.all([
        search(D, ""),
        search(D, "x".repeat(201)),
        api("POST", "/search", { token: D, body: { q: newWord, roomId: searchRoom } }),
        api("POST", "/search", { token: D, body: {} }),
      ]);
      const anonymous = await api("POST", "/search", { body: { q: newWord } });
      check(
        "search: an empty or overlong search, or one naming a board, is a 400 with a sentence; no login a 401",
        refused.every((res) => res.status === 400 && typeof res.data?.message === "string") && anonymous.status === 401,
        show([...refused.map((res) => [res.status, res.data?.message]), anonymous.status])
      );

      const keys = (row) => Object.keys(row ?? {}).sort().join();
      const mine = (await api("GET", "/rooms", { token: D })).data;
      const theirs = (await api("GET", "/rooms", { token: B })).data;
      check(
        "rooms: the list answers the fields it always did",
        keys(mine?.rooms?.find((room) => room.id === board?.roomId)) === "createdAt,id,owned,shareId,slug" &&
          keys(theirs?.joined?.find((room) => room.id === board?.roomId)) === "createdAt,id,joinedAt,owned,owner,ownerAvatar,shareId,slug",
        show([mine?.rooms?.[0], theirs?.joined?.[0]])
      );

      sd.close();
      r = await api("DELETE", `/room/${searchRoom}`, { token: D });
      const afterOwner = await search(D, newWord);
      const afterMember = await search(B, newWord);
      check(
        "search: a deleted board is found by nobody",
        r.status === 204 && afterOwner.status === 200 && afterOwner.data.results.length === 0 && afterMember.status === 200 && afterMember.data.results.length === 0,
        show([r.status, afterOwner.data, afterMember.data])
      );
    }

    /* ── deleting a room that has a member ──────────────────────────── */
    r = await api("DELETE", `/room/${roomId}`, { token: B });
    check("room: a member cannot delete it", r.status === 403, show(r));
    r = await api("DELETE", `/room/${roomId}`, { token: A });
    check("room: the owner's delete answers, with 204", r.status === 204, show(r));
    r = await api("GET", "/rooms", { token: A });
    check("room: it is gone from the owner's list", !(r.data?.rooms ?? []).some((room) => String(room.id) === roomId), show(r));
    r = await api("GET", "/rooms", { token: B });
    check("room: and from the member's", !(r.data?.joined ?? []).some((room) => String(room.id) === roomId), show(r));

    // someone still on the board when it is deleted keeps drawing
    b.send({ type: "shape", roomId, id: "smoke-late", shape: rect });
    r = await b.next(is("resync"), 10000);
    check("ws: drawing on a deleted board tells everyone on it to reload", r !== null, show(r));
    r = await api("GET", `/shapes/${roomId}`, { token: B });
    check("http: and that reload finds the board gone", r.status === 404, show(r));
  } finally {
    for (const socket of sockets) socket.close();
    for (const token of tokens) await api("DELETE", "/account", { token, body: {} }).catch(() => {});
    if (registered) {
      await api("DELETE", "/account", { token: registered.token, body: { password: registered.password } }).catch(() => {});
    }
  }

  console.log(`\n${failures === 0 ? "All checks passed" : `${failures} check(s) FAILED`}${skipped ? `, ${skipped} group(s) skipped` : ""}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("smoke test could not run:", err.message);
  console.error(`is the dev stack up? expected the API at ${API} and the socket server at ${WS}`);
  process.exit(2);
});
