// The visitor's side of a chat window - text, a recorded question, a file. The same for a demo and for a customer's
// own bot on their site: `open` says which bot it is, whether it may answer, and what to do with the turn.
import { FileError, readFile, savePart } from "./chatFiles.js";
import { answer, short, transcribe, type Answer, type ChatFile, type Generate, type Knowledge, type Said } from "./botBrain.js";

export const MESSAGE_CHARS = 1000;
export interface OpenChat {
  knowledge: Knowledge;
  generate: Generate;
  mode: "demo" | "web";
  /** whose files these are, and how long they are kept */
  owner: string;
  fileDays: number;
  /** counts one use of the AI; the refusal to show when there is none left */
  take: () => Promise<{ refused?: string; left?: number }>;
  /** the conversation as we kept it; null = we don't keep it, the page sends it */
  history: (session: string) => Promise<{ said: Said[]; name?: string; phone?: string; quiet?: boolean } | null>;
  after?: (turn: { session: string; message: string; file: ChatFile | null; answer: Answer | null }) => Promise<unknown>;
}
type Opened = OpenChat | { status: number; error: string };

const isSession = (s: string) => /^[\w-]{12,60}$/.test(s);

export const safely = (tag: string, fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    await fn(req, res);
  } catch (e: any) {
    if (e instanceof FileError) return res.status(400).json({ error: e.message });
    console.error(`[${tag}]`, e?.message || e);
    if (!res.headersSent) res.status(500).json({ error: "משהו השתבש אצלנו. נסו שוב בעוד רגע." });
  }
};

/** A file's part as the page sends it. */
export const partOf = (b: any) => ({
  name: String(b?.name || ""),
  size: Number(b?.size) || 0,
  n: Math.max(0, Math.min(20, Number(b?.n) || 0)),
  data: Buffer.from(String(b?.data || ""), "base64"),
  id: b?.fileId ? String(b.fileId) : undefined,
});

export function registerChatRoutes(app: any, base: string, tag: string, open: (id: string, req: any) => Promise<Opened>) {
  const chat = (fn: (c: OpenChat, session: string, req: any, res: any) => Promise<unknown>) =>
    safely(tag, async (req, res) => {
      const c = await open(String(req.params.id), req);
      if ("error" in c) return res.status(c.status).json({ error: c.error });
      const session = String(req.body?.session || "");
      if (!isSession(session)) return res.status(400).json({ error: "רעננו את הדף ונסו שוב." });
      return fn(c, session, req, res);
    });

  app.post(`${base}/:id/chat`, chat(async (c, session, req, res) => {
    const fileId = String(req.body?.fileId || "");
    const message = short(req.body?.message, MESSAGE_CHARS);
    if (!message && !fileId) return res.status(400).json({ error: "כתבו הודעה." });
    const file = await readFile(c.owner, { session, ...(fileId ? { id: fileId } : {}) });
    if (fileId && !file) return res.status(400).json({ error: "הקובץ לא הגיע אלינו. נסו לשלוח אותו שוב." });
    const kept = await c.history(session);
    // a person took over this conversation: the bot keeps what was written and stays quiet
    if (kept?.quiet) {
      await c.after?.({ session, message, file: fileId ? file : null, answer: null });
      return res.json({ reply: "", left: null });
    }
    const took = await c.take();
    if (took.refused) return res.status(429).json({ error: took.refused });
    const said: Said[] = kept
      ? kept.said
      : (Array.isArray(req.body?.history) ? req.body.history : []).slice(-14).map((m: any) => ({ from: m?.from === "bot" ? "bot" : "customer", text: short(m?.text, 1200) }));
    const out = await answer(c.generate, c.knowledge, { mode: c.mode, message, history: said, file, newFile: !!fileId, name: kept?.name, phone: kept?.phone });
    await c.after?.({ session, message, file: fileId ? file : null, answer: out });
    res.json({ reply: out.reply, left: took.left ?? null });
  }));

  // a recorded question → its words; the page then sends them like any message
  app.post(`${base}/:id/voice`, chat(async (c, _session, req, res) => {
    const audio = Buffer.from(String(req.body?.audio || ""), "base64");
    if (audio.length < 2000 || audio.length > 3_000_000 || audio.toString("latin1", 0, 4) !== "RIFF") return res.status(400).json({ error: "לא נקלט קול. נסו שוב." });
    const took = await c.take();
    if (took.refused) return res.status(429).json({ error: took.refused });
    const text = await transcribe(c.generate, audio, "audio/wav");
    if (!text) return res.status(422).json({ error: "לא הצלחתי לשמוע. נסו שוב קרוב יותר למיקרופון, או כתבו." });
    res.json({ text: text.slice(0, MESSAGE_CHARS), left: took.left ?? null });
  }));

  app.post(`${base}/:id/file`, chat(async (c, session, req, res) => {
    res.json(await savePart({ ...partOf(req.body), owner: c.owner, session, days: c.fileDays }));
  }));
}
