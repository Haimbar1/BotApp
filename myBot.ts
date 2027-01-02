// A demo that became a real bot (Haim, 2027-01-02): the visitor signs in with Google, leaves a phone, and has a bot of
// their own at once - on their site (a line of code), and on WhatsApp through the portal's Embedded Signup. Their page is
// /my, the chat on their site is /w/<id>.
//
// The bot lives in a table of its own and not in the agents' list: that list is one document the system's screen saves
// whole. It answers with botBrain.ts, and nothing of it goes to n8n, WhastAppSystem or the CRM of another business.
// This table also says whose AI runs on SmartEsek's key (Haim: "עסק חכם, תמיד"): only who opened a bot here.
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { storagePool } from "./storage.js";
import { patchDemo, knowledgeView, learnedView, readDemo, recentDemos, teachPart, type Demo } from "./demo.js";
import { PAGE_STEPS, did, journeyText, type Arrival, type Step } from "./leadJourney.js";
import { answer, learnDeep, short, storable, transcribe, type ChatFile, type Generate, type Knowledge, type ReadPages, type Said } from "./botBrain.js";
import { listFiles, readFile, saveWhole } from "./chatFiles.js";
import { registerChatRoutes, safely } from "./chatRoutes.js";
import { addNote, appendToConversation, claimWaMessage, getConversation, listConversations, listNotes, markNoteDone, type ConvMessage } from "./botStore.js";
import { downloadMedia, incomingMessages, keepTyping, needsNoAnswer, sendWhatsApp, type IncomingWa } from "./whatsapp.js";
import { normalizeIsraeliPhone } from "./botEngine.js";

export const MY_LIMITS = {
  claimsPerDay: 30,
  messagesPerDay: Number(process.env.MY_BOT_DAILY_LIMIT) || 300,
  perVisitorPerHour: 60,
  learnsPerDay: 3,
  fileDays: 90,
  extraChars: 20000,
  /** the owner answered from the phone: the bot stays out of that conversation */
  quietMinutes: 60,
};

interface Data extends Knowledge {
  site: string;
  url: string;
  demoId: string;
  ownerName: string;
  web: boolean;
  whatsapp: boolean;
  /** the last WhatsApp message that got here, and why one wasn't answered */
  waAt?: string;
  waError?: string;
}
export interface MyBot { botId: string; tenantId: string; email: string; phone: string; number: string; createdAt: string; data: Data }

export interface LeadCard { key: string; phone: string; name: string; email: string; site: string; business: string; text: string; from?: Arrival; returning?: boolean }

export interface MyBotDeps {
  /** generateContent for this business: its own key, else SmartEsek's */
  ai: (tenantId: string) => Promise<Generate | null>;
  googleClientId: () => string;
  /** the system's own login, when that's how they came */
  session: (req: any) => { email?: string; tenantId?: string } | null;
  isSuper: (session: any) => boolean;
  vault: (tenantId: string) => Promise<Record<string, string>>;
  forgetVault: (tenantId: string) => void;
  /** the lead's card in our CRM: who, from which site, their bot, and what they did so far. `from` = make the card if there's none */
  lead: (who: LeadCard) => Promise<unknown>;
  /** tells us about a new customer */
  onNew: (bot: MyBot) => Promise<unknown>;
  /** tests only */
  google?: (credential: string) => Promise<{ email: string; name: string } | null>;
  read?: ReadPages;
}

const PORTAL_URL = process.env.PORTAL_URL || "https://portal.smartesek.com";
const newId = () => crypto.randomBytes(9).toString("base64url");
const isId = (s: string) => /^[\w-]{12}$/.test(s);

// ---- Storage; without a database, memory (local development only) ----
const memory = new Map<string, MyBot & { day?: string; used?: number; learns?: number }>();
let ready: Promise<unknown> | null = null;
async function db() {
  const pool = storagePool();
  if (!pool) return null;
  ready ||= pool
    .query(
      `CREATE TABLE IF NOT EXISTS botapp_selfserve (
         bot_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, data JSONB NOT NULL,
         phone_number_id TEXT NOT NULL DEFAULT '', day DATE, used INT NOT NULL DEFAULT 0, learns INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
       CREATE INDEX IF NOT EXISTS botapp_selfserve_number_idx ON botapp_selfserve (phone_number_id);`
    )
    .catch((e) => {
      ready = null;
      throw e;
    });
  await ready;
  return pool;
}
const fromRow = (r: any): MyBot => ({ botId: r.bot_id, tenantId: r.tenant_id, email: r.email, phone: r.phone, number: r.phone_number_id, createdAt: new Date(r.created_at).toISOString(), data: r.data });
const COLUMNS = { botId: "bot_id", tenantId: "tenant_id", email: "email", number: "phone_number_id" } as const;
async function find(by: keyof typeof COLUMNS, value: string): Promise<MyBot | null> {
  if (!value) return null;
  const pool = await db();
  if (!pool) return [...memory.values()].find((b) => b[by] === value) || null;
  const { rows } = await pool.query(`SELECT * FROM botapp_selfserve WHERE ${COLUMNS[by]} = $1 LIMIT 1`, [value]);
  return rows[0] ? fromRow(rows[0]) : null;
}
async function all(): Promise<MyBot[]> {
  const pool = await db();
  return pool ? (await pool.query("SELECT * FROM botapp_selfserve ORDER BY created_at DESC LIMIT 1000")).rows.map(fromRow) : [...memory.values()].reverse();
}
async function insert(b: MyBot): Promise<boolean> {
  const pool = await db();
  if (!pool) return memory.set(b.botId, { ...b }), true;
  const r = await pool.query("INSERT INTO botapp_selfserve (bot_id, tenant_id, email, phone, data) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT DO NOTHING", [b.botId, b.tenantId, b.email, b.phone, storable(b.data)]);
  return (r.rowCount || 0) > 0;
}
/** Only the given fields, so reading the site and the owner's changes don't undo each other. */
async function patch(botId: string, fields: Partial<Data>) {
  const pool = await db();
  if (pool) await pool.query("UPDATE botapp_selfserve SET data = data || $2::jsonb WHERE bot_id = $1", [botId, storable(fields)]);
  else Object.assign(memory.get(botId)!.data, fields);
}
/** Whose Google account opens the bot; false = that account has another bot. */
async function setEmail(b: MyBot, email: string): Promise<boolean> {
  const other = await find("email", email);
  if (other) return other.botId === b.botId;
  const pool = await db();
  if (pool) await pool.query("UPDATE botapp_selfserve SET email = $2 WHERE bot_id = $1", [b.botId, email]);
  else memory.get(b.botId)!.email = email;
  return true;
}
async function setNumber(b: MyBot, number: string) {
  if (b.number === number) return;
  b.number = number;
  const pool = await db();
  if (pool) await pool.query("UPDATE botapp_selfserve SET phone_number_id = $2 WHERE bot_id = $1", [b.botId, number]);
  else memory.get(b.botId)!.number = number;
}
/** Counts one use for today; false = today's are over. */
async function count(botId: string, what: "used" | "learns", max: number): Promise<boolean> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const pool = await db();
  if (pool) {
    const other = what === "used" ? "learns" : "used";
    const r = await pool.query(
      `UPDATE botapp_selfserve SET ${what} = CASE WHEN day = $2::date THEN ${what} + 1 ELSE 1 END, ${other} = CASE WHEN day = $2::date THEN ${other} ELSE 0 END, day = $2::date
        WHERE bot_id = $1 AND (day IS DISTINCT FROM $2::date OR ${what} < $3)`,
      [botId, today, max]
    );
    return (r.rowCount || 0) > 0;
  }
  const m = memory.get(botId)!;
  if (m.day !== today) Object.assign(m, { day: today, used: 0, learns: 0 });
  return (m[what] || 0) < max && !!(m[what] = (m[what] || 0) + 1);
}
async function claimsToday(): Promise<number> {
  const pool = await db();
  if (pool) return (await pool.query("SELECT count(*)::int AS n FROM botapp_selfserve WHERE created_at > now() - interval '1 day'")).rows[0].n;
  return [...memory.values()].filter((b) => Date.parse(b.createdAt) > Date.now() - 864e5).length;
}

// ---- The portal (botCustomers.js there), called with a token signed by the secret the systems share ----
async function portal(path: string, claims: Record<string, unknown>): Promise<{ status: number; data: any }> {
  const token = jwt.sign(claims, process.env.SSO_SHARED_SECRET as string, { expiresIn: "1m" });
  const r = await fetch(`${PORTAL_URL}/api/sso/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), signal: AbortSignal.timeout(20_000) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
// The demo offers "אני רוצה את הבוט הזה" only when the portal can open a business: 401 = it's there and refused an empty call
let canClaim = { at: 0, yes: false };
async function claimOpen(): Promise<boolean> {
  if (!process.env.SSO_SHARED_SECRET) return false;
  if (Date.now() - canClaim.at > (canClaim.yes ? 10 * 60_000 : 30_000)) {
    const status = await fetch(`${PORTAL_URL}/api/sso/bot-customer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(6000) }).then((r) => r.status, () => 0);
    canClaim = { at: Date.now(), yes: status === 401 };
  }
  return canClaim.yes;
}

// ---- Who is asking. A key of its own, so this token opens nothing in the other systems ----
const sessionKey = () => {
  if (!process.env.SSO_SHARED_SECRET) throw new Error("SSO_SHARED_SECRET is missing");
  return crypto.createHmac("sha256", process.env.SSO_SHARED_SECRET).update("my-bot-session").digest("hex");
};

/** The signed-in Google account, if the token was made for our own sign-in and the address is verified. */
async function googleAccount(credential: string, clientId: string): Promise<{ email: string; name: string } | null> {
  const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, { signal: AbortSignal.timeout(10_000) });
  const g: any = await r.json().catch(() => null);
  if (!r.ok || !clientId || g?.aud !== clientId || String(g.email_verified) !== "true" || !g.email) return null;
  return { email: String(g.email).toLowerCase().trim(), name: short(g.name, 60) };
}

/** The first month is free (Haim, 2027-01-02); then we send a bill by hand. */
const freeUntil = (b: MyBot) => {
  const d = new Date(b.createdAt);
  d.setMonth(d.getMonth() + 1);
  return d.toISOString();
};
const owner = (b: MyBot) => `bot:${b.botId}`;
const agentId = (b: MyBot) => `my_${b.botId}`;
const message = (role: "user" | "bot", text: string, extra: object = {}): ConvMessage & { human?: boolean } => ({ id: crypto.randomUUID(), role, text, at: new Date().toISOString(), ...extra });

/** The conversation as the bot reads it; quiet = a person answered in it lately. */
async function said(b: MyBot, session: string) {
  const c = await getConversation(b.botId, session);
  const messages = (c?.messages || []) as (ConvMessage & { human?: boolean })[];
  const person = messages.filter((m) => m.human).at(-1);
  return {
    said: messages.slice(-14).map((m): Said => ({ from: m.role === "bot" ? "bot" : "customer", text: m.text })),
    name: c?.name || "",
    phone: c?.phone || "",
    quiet: !!person && Date.parse(person.at) > Date.now() - MY_LIMITS.quietMinutes * 60_000,
  };
}

async function keep(b: MyBot, t: { session: string; channel: "web" | "whatsapp"; test?: boolean; message: string; fileId?: string; file?: ChatFile | null; reply?: string; handoff?: string; name?: string; phone?: string }) {
  const phone = normalizeIsraeliPhone(t.phone || "");
  const messages = [message("user", [t.file && `[קובץ: ${t.file.name}]`, t.message].filter(Boolean).join(" "))];
  if (t.reply) messages.push(message("bot", t.reply));
  await appendToConversation({ botId: b.botId, sessionId: t.session, agentId: agentId(b), channel: t.channel, phone, name: t.name, test: t.test }, messages);
  if (t.handoff && !t.test) {
    const known = await getConversation(b.botId, t.session);
    await addNote({ agentId: agentId(b), botId: b.botId, sessionId: t.session, channel: t.channel, kind: "handoff", text: t.handoff, phone: phone || known?.phone || "", name: t.name || known?.name || "" });
  }
}

// one visitor must not use up the business's whole day (per server instance - a brake, not an exact count)
const visits = new Map<string, number[]>();
function tooMany(key: string): boolean {
  const hour = Date.now() - 3600_000;
  if (visits.size > 5000) visits.clear();
  const times = (visits.get(key) || []).filter((t) => t > hour);
  visits.set(key, [...times, Date.now()]);
  return times.length >= MY_LIMITS.perVisitorPerHour;
}

// ---- WhatsApp ----
const LIST_TITLE = "שאלות נפוצות";
/** The reply, with the ready questions in a list under it. */
export function whatsappReply(to: string, reply: string, questions: string[]): any[] {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  const text = (body: string) => ({ ...base, type: "text", text: { body: body.slice(0, 4096) } });
  if (!questions.length) return [text(reply)];
  const long = [...reply].length > 1000;
  const cut = (s: string, n: number) => ([...s].length <= n ? s : `${[...s].slice(0, n - 1).join("")}…`);
  const rows = questions.slice(0, 10).map((q, i) => ({ id: `q_${i}`, title: cut(q, 24), ...([...q].length > 24 ? { description: cut(q, 72) } : {}) }));
  const list = { ...base, type: "interactive", interactive: { type: "list", body: { text: long ? "אפשר לשאול אותי גם:" : reply }, action: { button: LIST_TITLE, sections: [{ title: LIST_TITLE, rows }] } } };
  return long ? [text(reply), list] : [list];
}

const APP = "https://app.smartesek.com";
/** Sends the lead's card as it is now. `make` = a card is made when there is none; `returning` = an older card comes back to "חדש". */
export async function demoProgress(deps: Pick<MyBotDeps, "lead">, demo: Demo, more: { name?: string; email?: string; bot?: MyBot; make?: boolean; returning?: boolean } = {}) {
  const botId = more.bot?.botId || demo.leadBot;
  const other = more.bot && more.bot.data.demoId !== demo.id ? `כבר היה לו בוט של ${more.bot.data.site}, ונכנס אליו. ההדגמה החדשה: ${APP}/d/${demo.id}` : "";
  await deps.lead({
    key: demo.id, phone: demo.leadPhone || "", name: more.name || "", email: more.email || "", site: demo.site, business: demo.businessName,
    text: await journeyText(demo.id, { business: demo.businessName, url: demo.url, botUrl: botId ? `${APP}/my?bot=${botId}` : `${APP}/d/${demo.id}`, hasBot: !!botId, remark: other }),
    ...(more.make ? { from: demo.from || {}, returning: more.returning } : {}),
  });
}
/** A step of someone who has a bot already; the card is sent again only when it's their first time (or `always`). */
async function botStep(deps: Pick<MyBotDeps, "lead">, b: MyBot, step: Step | null, always = false) {
  try {
    const first = step ? await did(b.data.demoId, step) : false;
    if (!b.phone || !(first || always)) return;
    const email = b.email.startsWith("ref:") ? "" : b.email;
    await deps.lead({
      key: b.data.demoId, phone: b.phone, name: b.data.ownerName, email, site: b.data.site, business: b.data.businessName,
      text: await journeyText(b.data.demoId, { business: b.data.businessName, url: b.data.url, botUrl: `${APP}/my?bot=${b.botId}`, hasBot: true }),
    });
  } catch (e: any) {
    console.error("[MY-BOT] the lead's card wasn't updated:", e?.message);
  }
}

export function myBotWhatsApp(deps: MyBotDeps) {
  /** The self-made bot this number belongs to. The portal decides: the number kept here is only where to look first. */
  async function byNumber(number: string, everywhere = false): Promise<MyBot | null> {
    if (!number) return null;
    const mine = async (b: MyBot) => String((await deps.vault(b.tenantId)).META_PHONE_NUMBER_ID || "").trim() === number;
    const known = await find("number", number);
    if (known && (await mine(known))) return known;
    if (!everywhere) return null;
    // nobody has this number: it may have been connected a moment ago, before the vault's copy here was refreshed
    for (const b of (await all()).filter((x) => !x.number)) {
      deps.forgetVault(b.tenantId);
      if (!(await mine(b))) continue;
      await setNumber(b, number);
      return b;
    }
    return null;
  }

  async function answerOne(b: MyBot, m: IncomingWa, token: string, deadline: number) {
    const session = `wa_${m.from}`;
    const turn = { session, channel: "whatsapp" as const, name: m.name, phone: m.from };
    const q = m.buttonId?.match(/^q_(\d+)$/);
    let text = (q && b.data.suggestions[Number(q[1])]) || m.text;
    const typing = keepTyping(m.phoneNumberId, token, m.id);
    const send = async (reply: string, questions: string[]) => {
      for (const payload of whatsappReply(m.from, reply, questions)) await sendWhatsApp(m.phoneNumberId, token, payload);
    };
    let file: ChatFile | null = null;
    try {
      const generate = await deps.ai(b.tenantId);
      if (!generate) throw new Error("no AI key");
      const before = await said(b, session);
      const media = m.mediaId ? await downloadMedia(m.mediaId, token) : null;
      if (media && (m.type === "audio" || m.type === "voice")) text = `🎤 ${(await transcribe(generate, media.data, media.mimeType)) || "[לא שומעים]"}`;
      else if (media) {
        const name = m.type === "document" ? m.raw?.document?.filename || "מסמך" : "תמונה";
        text = String(m.raw?.image?.caption || m.raw?.document?.caption || "");
        const id = await saveWhole(owner(b), session, name, media.data, MY_LIMITS.fileDays);
        file = id ? await readFile(owner(b), { id }) : null;
        if (!file) text = `[נשלח קובץ שלא ניתן לקרוא: ${name}] ${text}`.trim();
      }
      if (before.quiet) return await keep(b, { ...turn, message: text, file });
      if (!(await count(b.botId, "used", MY_LIMITS.messagesPerDay))) {
        const first = await claimWaMessage(`my_limit_${b.botId}_${m.from}_${new Date().toISOString().slice(0, 10)}`);
        const reply = first ? "תודה שכתבתם. נחזור אליכם בהקדם." : "";
        if (reply) await send(reply, []);
        return await keep(b, { ...turn, message: text, file, reply, handoff: first ? `הבוט הגיע למכסת ההודעות היומית. ${text}` : "" });
      }
      const out = await Promise.race([
        answer(generate, b.data, { mode: "whatsapp", message: text, history: before.said, file: file || (await readFile(owner(b), { session })), newFile: !!file, name: before.name || m.name, phone: m.from }),
        new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), Math.max(3000, deadline - Date.now()))),
      ]);
      await send(out.reply, b.data.suggestions);
      await keep(b, { ...turn, message: text, file, reply: out.reply, handoff: out.handoff ? out.request || text : "", name: out.name || m.name });
    } catch (e: any) {
      const why = short(e?.message, 200);
      console.error(`[MY-BOT] ${b.botId}: a WhatsApp message wasn't answered:`, why);
      const sorry = "סליחה, לא הצלחתי לענות כרגע. נחזור אליכם בהקדם.";
      const sent = await sendWhatsApp(m.phoneNumberId, token, whatsappReply(m.from, sorry, [])[0]).then(() => true, () => false);
      await keep(b, { ...turn, message: text, file, reply: sent ? sorry : "", handoff: `הבוט לא הצליח לענות. ${text}` });
      await patch(b.botId, { waError: why });
    } finally {
      typing.stop();
      await typing.first;
    }
  }

  async function handle(b: MyBot, payload: any, deadline: number) {
    const token = String((await deps.vault(b.tenantId)).META_WA_ACCESS_TOKEN || "").trim();
    for (const change of (payload?.entry || []).flatMap((e: any) => e?.changes || [])) {
      // typed by the owner in the WhatsApp Business app
      for (const e of change?.value?.message_echoes || []) {
        if (!e?.to || !(await claimWaMessage(`my_echo_${e.id}`))) continue;
        const text = e.text?.body || e.image?.caption || "[נשלח מהטלפון]";
        await appendToConversation({ botId: b.botId, sessionId: `wa_${e.to}`, agentId: agentId(b), channel: "whatsapp", phone: normalizeIsraeliPhone(e.to) }, [message("bot", text, { human: true })]);
      }
    }
    const messages = incomingMessages(payload).filter((m) => m.phoneNumberId === b.number && !needsNoAnswer(m) && (m.text || m.mediaId));
    if (!messages.length) return;
    await patch(b.botId, { waAt: new Date().toISOString(), waError: token ? "" : "no token" });
    if (!token || !b.data.whatsapp) return;
    for (const m of messages) if (await claimWaMessage(m.id)) await answerOne(b, m, token, deadline);
    await botStep(deps, b, "live_wa");
  }
  return { byNumber, handle };
}

export function registerMyBotRoutes(app: any, deps: MyBotDeps) {
  const route = (fn: (req: any, res: any) => Promise<unknown>) => safely("MY-BOT", fn);
  const mine = (fn: (b: MyBot, req: any, res: any) => Promise<unknown>) =>
    route(async (req, res) => {
      const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
      let b: MyBot | null = null;
      try {
        b = await find("botId", String((jwt.verify(bearer, sessionKey(), { algorithms: ["HS256"] }) as any).botId || ""));
      } catch {
        const s = deps.session(req);
        // we see any customer's bot; everyone else only their own
        if (s && deps.isSuper(s)) b = await find("botId", String(req.query?.bot || ""));
        else if (s) b = (await find("email", String(s.email || "").toLowerCase().trim())) || (await find("tenantId", String(s.tenantId || "")));
      }
      return b ? fn(b, req, res) : res.status(401).json({ error: "צריך להיכנס מחדש." });
    });

  async function view(b: MyBot) {
    const v = await deps.vault(b.tenantId);
    const number = String(v.META_PHONE_NUMBER_ID || "").trim();
    await setNumber(b, number);
    const d = b.data;
    return {
      id: b.botId, tenantId: b.tenantId, site: d.site, ...knowledgeView(d), extra: d.extra, web: d.web, whatsapp: d.whatsapp, freeUntil: freeUntil(b),
      connected: number ? { phone: v.META_WA_DISPLAY_PHONE || "", lastAt: d.waAt || "", error: d.waError || "" } : null,
    };
  }

  const isUs = (req: any) => {
    const s = deps.session(req);
    return !!s && deps.isSuper(s);
  };
  const enterToken = (b: MyBot, days: number) => jwt.sign({ botId: b.botId }, sessionKey(), { expiresIn: `${days}d` });

  /** A demo → a business in the portal and its bot. `who.email` is "ref:<demo>" when we open it and the customer hasn't signed in yet. */
  async function openFrom(demo: Demo, who: { email: string; name: string; phone: string }): Promise<{ bot: MyBot; isNew: boolean }> {
    const claims = who.email.startsWith("ref:") ? { ref: demo.id } : { email: who.email, name: who.name };
    const opened = await portal("bot-customer", { typ: "bot-customer", ...claims, businessName: demo.businessName, phone: who.phone });
    if (!opened.data?.tenantId) throw new Error(`the portal didn't open a business: ${opened.status} ${opened.data?.error || ""}`);
    const { id: demoId, editKey: _key, used: _used, expiresAt: _end, ...knowledge } = demo;
    const bot: MyBot = {
      botId: newId(), tenantId: String(opened.data.tenantId), email: who.email, phone: who.phone, number: "", createdAt: new Date().toISOString(),
      data: { ...knowledge, demoId, ownerName: who.name, web: true, whatsapp: true },
    };
    // pressed twice: the first one made it
    if (!(await insert(bot))) return { bot: (await find("email", who.email))!, isNew: false };
    await did(demo.id, "opened");
    console.log(`[MY-BOT] ${bot.botId} opened for business ${bot.tenantId}`);
    return { bot, isNew: true };
  }

  app.get("/api/my-bot/open", route(async (req, res) => res.json({ open: await claimOpen(), googleClientId: deps.googleClientId(), us: isUs(req) })));

  // We open the bot for a customer, from a demo we are happy with (Haim, 2027-01-02) - no sign-in of theirs is needed
  app.post("/api/my-bot/for-customer", route(async (req, res) => {
    if (!isUs(req)) return res.status(403).json({ error: "אין הרשאה." });
    const demo = await readDemo(String(req.body?.demoId || ""));
    if (!demo) return res.status(404).json({ error: "ההדגמה לא נמצאה או שפג תוקפה." });
    const typed = short(req.body?.phone, 30);
    const phone = normalizeIsraeliPhone(typed);
    if (typed && !phone) return res.status(400).json({ error: "מספר הטלפון לא תקין." });
    const email = `ref:${demo.id}`;
    const had = (await all()).find((b) => b.data.demoId === demo.id);
    const bot = had || (await openFrom(demo, { email, name: short(req.body?.name, 60), phone })).bot;
    await botStep(deps, bot, null, true); // a lead who left a phone and stopped: his card gets the bot
    res.json({ id: bot.botId, existing: !!had });
  }));

  // The phone, before the Google sign-in: whoever stops there is still a lead (Haim, 2027-01-02)
  app.post("/api/my-bot/interested", route(async (req, res) => {
    const demo = await readDemo(String(req.body?.demoId || ""));
    if (!demo || String(req.body?.editKey || "") !== demo.editKey) return res.status(403).json({ error: "רק מי שיצר את ההדגמה יכול להמשיך ממנה." });
    const phone = normalizeIsraeliPhone(String(req.body?.phone || ""));
    if (!phone) return res.status(400).json({ error: "כתבו מספר טלפון ישראלי תקין." });
    demo.leadPhone = phone;
    if (await claimWaMessage(`my_lead_${demo.id}_${phone}`)) {
      await patchDemo(demo.id, { leadPhone: phone });
      await did(demo.id, "phone");
      // up to 3 numbers of one demo; a CRM that is down doesn't stop the customer
      for (const n of [1, 2, 3]) {
        if (!(await claimWaMessage(`my_lead_${demo.id}#${n}`))) continue;
        await demoProgress(deps, demo, { make: true, returning: true }).catch((e) => console.error("[MY-BOT] the lead didn't reach the CRM:", e?.message));
        break;
      }
    }
    res.json({ ok: true });
  }));

  // Signs in, and the first time opens the bot from the demo
  app.post("/api/my-bot", route(async (req, res) => {
    const who = await (deps.google || ((c: string) => googleAccount(c, deps.googleClientId())))(String(req.body?.credential || ""));
    if (!who) return res.status(401).json({ error: "הכניסה עם Google לא הושלמה. נסו שוב." });
    const enter = (b: MyBot, existing: boolean) => res.json({ token: enterToken(b, 30), existing });
    const had = await find("email", who.email);
    const demo = await readDemo(String(req.body?.demoId || ""));
    const typed = normalizeIsraeliPhone(String(req.body?.phone || ""));
    // Signed in: the card gets the name and the e-mail - also of someone who has a bot already, which used to be missed
    const signedIn = async (bot: MyBot) => {
      if (!demo || !typed || String(req.body?.editKey || "") !== demo.editKey) return;
      try {
        demo.leadPhone = typed;
        await did(demo.id, "google");
        await patchDemo(demo.id, { leadPhone: typed, leadBot: bot.botId });
        await demoProgress(deps, demo, { ...who, bot, make: true });
      } catch (e: any) {
        console.error("[MY-BOT] the lead's card didn't get the name:", e?.message);
      }
    };
    if (had) {
      await signedIn(had);
      return enter(had, true);
    }
    if (!demo) return res.status(404).json({ error: "אין עדיין בוט לחשבון הזה. מתחילים מהדגמה קצרה.", code: "no-bot" });
    if (String(req.body?.editKey || "") !== demo.editKey) return res.status(403).json({ error: "רק מי שיצר את ההדגמה יכול להפוך אותה לבוט. צרו הדגמה משלכם.", code: "not-yours" });
    const phone = typed;
    if (!phone) return res.status(400).json({ error: "כתבו מספר טלפון ישראלי תקין." });
    if ((await claimsToday()) >= MY_LIMITS.claimsPerDay) {
      console.error("[MY-BOT] today's new bots are over the limit");
      return res.status(429).json({ error: "נפתחו היום הרבה בוטים. כתבו לנו בוואטסאפ ונפתח לכם." });
    }
    const { bot: b, isNew } = await openFrom(demo, { ...who, phone });
    if (!isNew) return enter(b, true);
    await Promise.all([signedIn(b), deps.onNew(b).catch((e) => console.error("[MY-BOT] telling us about a new customer failed:", e?.message))]);
    return enter(b, false);
  }));

  app.get("/api/my-bot/me", mine(async (b, req, res) => {
    const v = await view(b);
    // ours isn't the customer's step, but once a day it brings the card up to date
    if (isUs(req)) await botStep(deps, b, null, await claimWaMessage(`my_card_${b.botId}_${new Date().toISOString().slice(0, 10)}`));
    else await botStep(deps, b, "page");
    if (v.connected) await botStep(deps, b, "wa_on");
    res.json({ bot: v });
  }));
  // what only the page knows: the code or the link was copied
  app.post("/api/my-bot/step", mine(async (b, req, res) => {
    const step = PAGE_STEPS.find((s) => s === req.body?.step);
    if (step && !isUs(req)) await botStep(deps, b, step);
    res.json({ ok: true });
  }));
  app.get("/api/my-bot/learned", mine(async (b, _req, res) => res.json(learnedView(b.data))));

  app.post("/api/my-bot/settings", mine(async (b, req, res) => {
    const f: Partial<Data> = {};
    const body = req.body || {};
    if (typeof body.web === "boolean") f.web = body.web;
    if (typeof body.whatsapp === "boolean") f.whatsapp = body.whatsapp;
    if (short(body.welcome, 300)) f.welcome = short(body.welcome, 300);
    if (typeof body.extra === "string") f.extra = short(body.extra, MY_LIMITS.extraChars);
    if (Array.isArray(body.suggestions)) f.suggestions = [...new Set<string>(body.suggestions.map((s: unknown) => short(s, 90)).filter(Boolean))].slice(0, 8);
    await patch(b.botId, f);
    res.json({ bot: await view((await find("botId", b.botId))!) });
  }));

  // Ours only: a link that lets the customer into this bot's page (to connect their WhatsApp), and their Google account
  app.post("/api/my-bot/link", mine(async (b, req, res) => {
    if (!isUs(req)) return res.status(403).json({ error: "אין הרשאה." });
    res.json({ token: enterToken(b, 14), phone: b.phone });
  }));
  app.post("/api/my-bot/email", mine(async (b, req, res) => {
    if (!isUs(req)) return res.status(403).json({ error: "אין הרשאה." });
    const email = short(req.body?.email, 200).toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: "כתובת המייל לא תקינה." });
    if (!(await setEmail(b, email))) return res.status(409).json({ error: "לחשבון הזה כבר יש בוט אחר." });
    res.json({ ok: true });
  }));

  app.post("/api/my-bot/extra", mine(async (b, req, res) => {
    let text = short(req.body?.text, 8000);
    if (req.body?.file) {
      const generate = await deps.ai(b.tenantId);
      if (!generate) return res.status(503).json({ error: "הבוט לא זמין כרגע." });
      const got = await teachPart(generate, owner(b), req.body.file, 2, () => count(b.botId, "used", MY_LIMITS.messagesPerDay));
      if (!got.text) return res.json({ id: got.id, done: false });
      text = got.text;
    }
    if (!text) return res.status(400).json({ error: "כתבו מה הבוט צריך לדעת." });
    const extra = [b.data.extra, text].filter(Boolean).join("\n");
    if (extra.length > MY_LIMITS.extraChars) return res.status(400).json({ error: "יש כבר הרבה תוספות. מחקו מה שלא צריך ונסו שוב." });
    await patch(b.botId, { extra });
    if (!isUs(req)) await botStep(deps, b, "taught");
    res.json({ done: true, learned: text });
  }));

  // Reads the site again: after a demo that didn't finish, or when the site changed
  app.post("/api/my-bot/learn", mine(async (b, _req, res) => {
    const generate = await deps.ai(b.tenantId);
    if (!generate) return res.status(503).json({ error: "הבוט לא זמין כרגע." });
    if (!(await count(b.botId, "learns", MY_LIMITS.learnsPerDay))) return res.status(429).json({ error: "האתר כבר נקרא כמה פעמים היום. נסו מחר." });
    await patch(b.botId, await learnDeep(generate, b.data.url, b.data, deps.read));
    res.json({ bot: await view((await find("botId", b.botId))!) });
  }));

  app.post("/api/my-bot/connect", mine(async (b, req, res) => {
    const out = await portal("bot-connect-url", { typ: "bot-connect", tenantId: b.tenantId });
    if (!out.data?.url) return res.status(503).json({ error: "החיבור לוואטסאפ לא זמין כרגע. כתבו לנו ונחבר יחד." });
    if (!isUs(req)) await botStep(deps, b, "wa_start");
    res.json({ url: out.data.url });
  }));
  // back from Meta's window: read the vault afresh
  app.post("/api/my-bot/connected", mine(async (b, _req, res) => {
    deps.forgetVault(b.tenantId);
    const v = await view(b);
    if (v.connected) await botStep(deps, b, "wa_on");
    res.json({ bot: v });
  }));

  app.get("/api/my-bot/inbox", mine(async (b, _req, res) => {
    const [conversations, notes, files] = await Promise.all([listConversations(b.botId, { limit: 60 }), listNotes(b.botId, 100), listFiles(owner(b))]);
    res.json({
      waiting: notes.filter((n) => n.kind === "handoff" && !n.doneAt).map(({ id, sessionId, channel, phone, name, text, createdAt }) => ({ id, sessionId, channel, phone: phone || "", name: name || "", text, at: createdAt })),
      conversations: conversations.map((c) => ({
        id: c.sessionId, channel: c.channel, phone: c.phone, name: c.name, at: c.updatedAt,
        messages: c.messages.slice(-60).map((m: any) => ({ from: m.role === "bot" ? (m.human ? "person" : "bot") : "customer", text: m.text, at: m.at })),
        files: files.filter((f) => f.session === c.sessionId).map(({ id, name, size }) => ({ id, name, size })),
      })),
    });
  }));
  app.post("/api/my-bot/done", mine(async (b, req, res) => {
    await markNoteDone(b.botId, String(req.body?.id || ""), b.email, true);
    res.json({ ok: true });
  }));
  app.get("/api/my-bot/file/:id", mine(async (b, req, res) => {
    const f = await readFile(owner(b), { id: String(req.params.id) });
    if (!f) return res.status(404).json({ error: "הקובץ כבר נמחק." });
    // a stranger's file: saved, never opened inside our own address
    res.setHeader("Content-Type", f.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.send(f.data);
  }));

  // Ours only: everyone who opened a bot
  app.get("/api/my-bot/all", route(async (req, res) => {
    if (!isUs(req)) return res.status(403).json({ error: "אין הרשאה." });
    const bots = await all();
    const taken = new Set(bots.map((b) => b.data.demoId));
    res.json({ demos: (await recentDemos()).filter((d) => !taken.has(d.id)), bots: bots.map((b) => ({ id: b.botId, tenantId: b.tenantId, businessName: b.data.businessName, site: b.data.site, ownerName: b.data.ownerName, phone: b.phone, createdAt: b.createdAt, freeUntil: freeUntil(b), whatsapp: !!b.number })) });
  }));

  // ---- The chat on the customer's own site (/w/<id>), and the owner's test chat (sessions that start with "t-") ----
  const isTest = (session: string) => session.startsWith("t-");
  app.get("/api/public/my-bot/:id", route(async (req, res) => {
    const b = isId(String(req.params.id)) ? await find("botId", String(req.params.id)) : null;
    if (!b || !b.data.web) return res.status(404).json({ error: "הצ'אט לא פעיל כרגע." });
    res.json({ bot: { businessName: b.data.businessName, welcome: b.data.welcome, suggestions: b.data.suggestions } });
  }));
  registerChatRoutes(app, "/api/public/my-bot", "MY-BOT", async (id, req) => {
    const b = isId(id) ? await find("botId", id) : null;
    const test = isTest(String(req.body?.session || ""));
    if (!b || (!b.data.web && !test)) return { status: 404, error: "הצ'אט לא פעיל כרגע." };
    const generate = await deps.ai(b.tenantId);
    if (!generate) return { status: 503, error: "הבוט לא זמין כרגע." };
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    return {
      knowledge: b.data, generate, mode: "web", owner: owner(b), fileDays: MY_LIMITS.fileDays,
      history: (session) => said(b, session),
      take: async () =>
        tooMany(`${b.botId}|${ip}`) || !(await count(b.botId, "used", MY_LIMITS.messagesPerDay))
          ? { refused: "יש כרגע הרבה פניות. נסו שוב מאוחר יותר." }
          : {},
      after: async (t) => {
        await keep(b, {
          session: t.session, channel: "web", test, message: t.message, file: t.file, reply: t.answer?.reply,
          handoff: t.answer?.handoff ? t.answer.request || t.message : "", name: t.answer?.name, phone: t.answer?.phone,
        });
        await botStep(deps, b, test ? "tested" : "live_web");
      },
    };
  });
}
