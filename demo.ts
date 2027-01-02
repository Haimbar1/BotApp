// A demo page for every business (Haim, 2027-01-02): a visitor types their website, the bot learns it, and
// they talk to it on a page of ours (/d/<id>) in a WhatsApp / website look. Nothing is installed and no
// phone number is connected. A demo is not an agent: it never appears in the system and answers nowhere else.
//
// The AI of a demo runs on SmartEsek's own key (the visitor has no business, so no key, yet) -
// Haim's decision, 2027-01-02. DEMO_ENABLED=0 turns demos off. Everything here is capped: demos per visitor and per
// day, messages per demo, the length of each message, 30 days.
import { cleanArrival, did, type Arrival } from "./leadJourney.js";
import crypto from "crypto";
import { storagePool } from "./storage.js";
import { isPublicUrl } from "./publicFetch.js";
import { learnDeep, learnFirst, readMaterial, short, storable, type Generate, type Knowledge, type ReadPages } from "./botBrain.js";
import { dropFiles, readFile, savePart } from "./chatFiles.js";
import { partOf, registerChatRoutes, safely } from "./chatRoutes.js";

export const DEMO_LIMITS = {
  perVisitorPerDay: 5,
  perDay: Number(process.env.DEMO_DAILY_LIMIT) || 50,
  messages: 60, // a recorded question counts twice: once to write it down, once to answer
  extraChars: 20000,
  days: 30,
  fileDays: 2,
};

export interface Demo extends Knowledge {
  id: string;
  site: string;
  url: string;
  editKey: string;
  used: number;
  expiresAt: string;
  /** where they came from (leadJourney.ts), their phone once they left it, and the bot it became */
  from?: Arrival;
  leadPhone?: string;
  leadBot?: string;
}

export interface DemoDeps {
  /** generateContent with the model fallbacks; null = demos are off, or there is no key */
  ai: () => Promise<Generate | null>;
  /** tests only: a fake site */
  read?: ReadPages;
  /** whoever made this demo did something more, and we have their phone */
  onProgress?: (demo: Demo) => Promise<unknown>;
}

// ---- Storage: a table of its own; without a database, memory (local development only) ----
const memory = new Map<string, { demo: Demo | null; visitor: string; at: number; learnAt?: number; tries?: number }>();
let tableReady: Promise<unknown> | null = null;
async function db() {
  const pool = storagePool();
  if (!pool) return null;
  tableReady ||= pool
    .query(
      `CREATE TABLE IF NOT EXISTS botapp_demos (
        id TEXT PRIMARY KEY, visitor TEXT NOT NULL, data JSONB NOT NULL, used INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL);
       CREATE INDEX IF NOT EXISTS botapp_demos_created_idx ON botapp_demos (created_at);
       ALTER TABLE botapp_demos ADD COLUMN IF NOT EXISTS learn_at TIMESTAMPTZ;
       ALTER TABLE botapp_demos ADD COLUMN IF NOT EXISTS learn_tries INT NOT NULL DEFAULT 0;`
    )
    .catch((e) => {
      tableReady = null;
      throw e;
    });
  await tableReady;
  return pool;
}

async function countToday(visitor: string): Promise<{ total: number; mine: number }> {
  const pool = await db();
  if (pool) {
    const { rows } = await pool.query(
      "SELECT count(*)::int AS total, count(*) FILTER (WHERE visitor = $1)::int AS mine FROM botapp_demos WHERE created_at > now() - interval '1 day'",
      [visitor]
    );
    return rows[0];
  }
  const recent = [...memory.values()].filter((m) => m.at > Date.now() - 864e5);
  return { total: recent.length, mine: recent.filter((m) => m.visitor === visitor).length };
}

/** Takes its place in the daily count before the AI is called, so a failed try counts too. */
async function reserve(id: string, visitor: string, expiresAt: string) {
  const pool = await db();
  if (pool) await pool.query("INSERT INTO botapp_demos (id, visitor, data, expires_at) VALUES ($1, $2, '{}'::jsonb, $3)", [id, visitor, expiresAt]);
  else memory.set(id, { demo: null, visitor, at: Date.now() });
}

/** Writes only the given fields, so learning in the background and the owner's additions don't undo each other. */
export async function patchDemo(id: string, fields: Partial<Demo>) {
  const pool = await db();
  if (pool) await pool.query("UPDATE botapp_demos SET data = data || $2::jsonb WHERE id = $1", [id, storable(fields)]);
  else {
    const m = memory.get(id)!;
    m.demo = { ...(m.demo as Demo), ...fields };
  }
}

export async function readDemo(id: string): Promise<Demo | null> {
  if (!/^[\w-]{12}$/.test(id)) return null;
  const pool = await db();
  let d: any;
  if (pool) {
    const { rows } = await pool.query("SELECT data, used FROM botapp_demos WHERE id = $1 AND expires_at > now()", [id]);
    d = rows[0]?.data?.id ? { ...rows[0].data, used: rows[0].used } : null;
  } else d = memory.get(id)?.demo || null;
  // the first day's demos kept the site as one text
  return d && { topics: [], missing: [], url: `https://${d.site}`, ...d, pages: d.pages || [{ url: d.site, title: d.businessName, text: d.knowledge || "" }] };
}

/** The latest demos, for us: who tried, and how much they talked to it. */
export async function recentDemos() {
  const pool = await db();
  const rows: any[] = pool
    ? (await pool.query("SELECT id, data->>'site' AS site, data->>'businessName' AS name, used, created_at AS at FROM botapp_demos WHERE data ? 'id' AND expires_at > now() ORDER BY created_at DESC LIMIT 100")).rows
    : [...memory].filter(([, m]) => m.demo).reverse().map(([id, m]) => ({ id, site: m.demo!.site, name: m.demo!.businessName, used: m.demo!.used, at: m.at }));
  return rows.map((r) => ({ id: r.id, site: r.site, businessName: r.name, used: r.used, createdAt: new Date(r.at).toISOString() }));
}

/** Counts one message; null when the demo has used all of its messages. */
async function countMessage(id: string): Promise<number | null> {
  const pool = await db();
  if (pool) {
    const { rows } = await pool.query("UPDATE botapp_demos SET used = used + 1 WHERE id = $1 AND used < $2 RETURNING used", [id, DEMO_LIMITS.messages]);
    return rows[0]?.used ?? null;
  }
  const d = memory.get(id)?.demo;
  return d && d.used < DEMO_LIMITS.messages ? ++d.used : null;
}

/** One deep reading at a time, and no more than 3 tries. */
async function claimLearning(id: string): Promise<boolean> {
  const pool = await db();
  if (pool) {
    const r = await pool.query("UPDATE botapp_demos SET learn_at = now(), learn_tries = learn_tries + 1 WHERE id = $1 AND learn_tries < 3 AND (learn_at IS NULL OR learn_at < now() - interval '70 seconds')", [id]);
    return (r.rowCount || 0) > 0;
  }
  const m = memory.get(id)!;
  if ((m.tries || 0) >= 3 || (m.learnAt || 0) > Date.now() - 70_000) return false;
  m.learnAt = Date.now();
  m.tries = (m.tries || 0) + 1;
  return true;
}

export const learnedView = (k: Knowledge) => ({ topics: k.topics, pages: k.pages.map((p) => ({ url: p.url, title: p.title })), extra: k.extra });
export const knowledgeView = (k: Knowledge) => ({
  businessName: k.businessName,
  facts: k.facts,
  welcome: k.welcome,
  suggestions: k.suggestions,
  missing: k.missing,
  learned: !!k.learnedAt,
  pagesRead: k.pages.length,
  details: k.topics.reduce((n, t) => n + t.items.length, 0),
});
const publicView = (d: Demo) => ({ id: d.id, site: d.site, ...knowledgeView(d), left: Math.max(0, DEMO_LIMITS.messages - d.used) });

/** The owner gives the bot a file to learn from (a price list): its text, once all of its parts are here. */
export async function teachPart(generate: Generate, owner: string, f: any, days: number, take: () => Promise<boolean>): Promise<{ id: string; text: string }> {
  const session = "owner-material";
  const sent = partOf(f);
  if (!sent.id) await dropFiles(owner, session);
  const part = await savePart({ ...sent, owner, session, days });
  if (!part.done) return { id: part.id, text: "" };
  const file = await readFile(owner, { id: part.id });
  const text = file && (await take()) ? await readMaterial(generate, file) : "";
  await dropFiles(owner, session);
  if (!text) throw new Error("the file gave no text");
  return { id: part.id, text: `מתוך "${file!.name}":\n${text}` };
}

export function registerDemoRoutes(app: any, deps: DemoDeps) {
  // Who is asking, for the daily cap only: a keyed hash of the address, never the address itself
  const visitorOf = (req: any) => {
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    return crypto.createHmac("sha256", process.env.SSO_SHARED_SECRET || "demo").update(ip).digest("hex").slice(0, 24);
  };
  const route = (fn: (req: any, res: any) => Promise<unknown>) => safely("DEMO", fn);
  const GONE = "ההדגמה לא נמצאה או שפג תוקפה.";
  // Kept for the lead's card; a failure here never reaches the visitor
  const progress = async (demo: Demo, step: "asked" | "taught", detail = "") => {
    try {
      await did(demo.id, step, detail);
      if (demo.leadPhone) await deps.onProgress?.(demo);
    } catch (e: any) {
      console.error("[DEMO] the lead's progress wasn't kept:", e?.message);
    }
  };
  const gone = (res: any) => res.status(404).json({ error: GONE });

  app.post("/api/public/demo", route(async (req, res) => {
    const generate = await deps.ai();
    if (!generate) return res.status(503).json({ error: "ההדגמות לא זמינות כרגע. כתבו לנו ונכין לכם אחת." });
    const typed = short(req.body?.site, 300);
    const site = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    if (!typed || !(await isPublicUrl(site))) return res.status(400).json({ error: "לא מצאנו אתר בכתובת הזאת. בדקו שהיא נכונה." });

    const visitor = visitorOf(req);
    const today = await countToday(visitor);
    if (today.mine >= DEMO_LIMITS.perVisitorPerDay || today.total >= DEMO_LIMITS.perDay) {
      console.warn(`[DEMO] refused: ${today.mine} today for this visitor, ${today.total} in all`);
      return res.status(429).json({ error: "נוצרו היום הרבה הדגמות. נסו שוב מחר, או כתבו לנו ונכין לכם אחת." });
    }
    const id = crypto.randomBytes(9).toString("base64url");
    const expiresAt = new Date(Date.now() + DEMO_LIMITS.days * 864e5).toISOString();
    await reserve(id, visitor, expiresAt);

    const learned = await learnFirst(generate, site, deps.read);
    if (!learned) return res.status(422).json({ error: "לא הצלחנו לקרוא את האתר. ייתכן שהוא חוסם סריקה. כתבו לנו ונכין לכם הדגמה." });
    const demo: Demo = { ...learned, id, site: new URL(site).hostname.replace(/^www\./, ""), url: site, editKey: crypto.randomBytes(18).toString("base64url"), used: 0, expiresAt, from: cleanArrival(req.body?.from) };
    await patchDemo(id, demo);
    await did(id, "demo").catch((e) => console.error("[DEMO] the step wasn't kept:", e?.message));
    console.log(`[DEMO] ${id} created for ${demo.site} (${demo.pages.length} pages)`);
    res.json({ demo: publicView(demo), editKey: demo.editKey });
  }));

  app.get("/api/public/demo/:id", route(async (req, res) => {
    const demo = await readDemo(req.params.id);
    return demo ? res.json({ demo: publicView(demo) }) : gone(res);
  }));

  // The whole site, read while the visitor already talks to the bot. The page calls it once and waits.
  app.post("/api/public/demo/:id/learn", route(async (req, res) => {
    const demo = await readDemo(req.params.id);
    if (!demo) return gone(res);
    const generate = await deps.ai();
    if (!demo.learnedAt && generate && (await claimLearning(demo.id))) {
      const learned = await learnDeep(generate, demo.url, demo, deps.read);
      await patchDemo(demo.id, learned);
      console.log(`[DEMO] ${demo.id} read ${learned.pages?.length} pages, ${learned.topics?.reduce((n, t) => n + t.items.length, 0)} details`);
    }
    res.json({ demo: publicView((await readDemo(demo.id)) || demo) });
  }));

  // Everything it learned, for whoever wants to check it
  app.get("/api/public/demo/:id/learned", route(async (req, res) => {
    const demo = await readDemo(req.params.id);
    return demo ? res.json(learnedView(demo)) : gone(res);
  }));

  // Only whoever made the demo (the key stays in their browser) can teach it more: a text, or a file part by part
  app.post("/api/public/demo/:id/extra", route(async (req, res) => {
    const demo = await readDemo(req.params.id);
    if (!demo) return gone(res);
    if (String(req.body?.editKey || "") !== demo.editKey) return res.status(403).json({ error: "רק מי שיצר את ההדגמה יכול ללמד אותה." });
    let text = short(req.body?.text, DEMO_LIMITS.extraChars);
    if (req.body?.file) {
      const generate = await deps.ai();
      if (!generate) return res.status(503).json({ error: "הבוט לא זמין כרגע." });
      const got = await teachPart(generate, `demo:${demo.id}`, req.body.file, DEMO_LIMITS.fileDays, async () => (await countMessage(demo.id)) !== null);
      if (!got.text) return res.json({ id: got.id, done: false });
      text = got.text;
    }
    if (!text) return res.status(400).json({ error: "כתבו מה הבוט צריך לדעת." });
    const extra = [demo.extra, text].filter(Boolean).join("\n").slice(-DEMO_LIMITS.extraChars);
    await patchDemo(demo.id, { extra });
    await progress(demo, "taught");
    res.json({ done: true, learned: text });
  }));

  registerChatRoutes(app, "/api/public/demo", "DEMO", async (id, req) => {
    const demo = await readDemo(id);
    if (!demo) return { status: 404, error: GONE };
    const generate = await deps.ai();
    if (!generate) return { status: 503, error: "הבוט לא זמין כרגע." };
    return {
      knowledge: demo, generate, mode: "demo", owner: `demo:${demo.id}`, fileDays: DEMO_LIMITS.fileDays,
      history: async () => null,
      take: async () => {
        const used = await countMessage(demo.id);
        return used === null ? { refused: "הגעתם לסוף ההדגמה. רוצים להמשיך? דברו איתנו." } : { left: DEMO_LIMITS.messages - used };
      },
      // the link can be shared (and we open it too): only its maker's questions are theirs
      after: async (t) => {
        if (String(req.body?.editKey || "") === demo.editKey) await progress(demo, "asked", [t.file && `[קובץ: ${t.file.name}]`, t.message].filter(Boolean).join(" "));
      },
    };
  });
}
