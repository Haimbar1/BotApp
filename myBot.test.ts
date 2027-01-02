// npx tsx --test myBot.test.ts - a demo becomes a bot, with a fake Google, portal, Meta and AI (no network).
// With DATABASE_URL on a real Postgres, otherwise in memory (then it writes data/bot-store.json).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.SSO_SHARED_SECRET = "test-shared-secret";
process.env.PORTAL_URL = "http://portal.test";
process.env.META_GRAPH_URL = "http://graph.test";
process.env.MY_BOT_DAILY_LIMIT = "14";
const { default: jwt } = await import("jsonwebtoken");
const { registerDemoRoutes } = await import("./demo.js");
const { myBotWhatsApp, registerMyBotRoutes, whatsappReply } = await import("./myBot.js");
const { initStorage } = await import("./storage.js");

const run = Date.now();
const DANA = `dana${run}@example.com`;
const TENANT = run % 1_000_000_000;
let portalTenant = TENANT;
const NUMBER = `9${run}`;
let asked: any[] = [];
const ai = { reply: "זר גדול עולה 180 ₪.", handoff: false, request: "", name: "", phone: "", fail: false };
const generate = async (p: any) => {
  asked.push(p);
  if (ai.fail) throw new Error("AI down");
  if (p.config.responseSchema?.properties?.reply) return { text: JSON.stringify(ai) };
  if (JSON.stringify(p.contents).includes("תמלל")) return { text: "עד מתי אתם פתוחים?" };
  return p.config.responseMimeType ? { text: JSON.stringify({ businessName: "פרחי דנה", facts: ["זר 180"], welcome: "היי!", suggestions: ["כמה עולה זר גדול?", "אפשר לקבל הצעת מחיר לחתונה גדולה?"], missing: [] }) } : { text: "## מחירים\n- זר 180 ₪" };
};
const vault: Record<string, string> = {};
const opened: any[] = [];
const sent: any[] = [];
const told: any[] = [];
const leads: string[] = [];
const cards: any[] = [];
const real = globalThis.fetch;
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url);
  if (u.startsWith("http://portal.test")) {
    const token = JSON.parse(init.body).token;
    if (!token) return json({ error: "invalid-token" }, 401);
    const c: any = jwt.verify(token, "test-shared-secret");
    opened.push(c);
    return json(c.typ === "bot-customer" ? { tenantId: portalTenant, created: true } : { url: "https://portal.smartesek.com/connect/whatsapp?state=x" });
  }
  if (u === "http://graph.test/media1") return json({ url: "http://graph.test/bytes", mime_type: "application/pdf" });
  if (u === "http://graph.test/bytes") return new Response("%PDF-1.7 plan");
  if (u.startsWith("http://graph.test")) {
    const b = JSON.parse(init.body);
    if (b.type) sent.push(b);
    return json({ messages: [{ id: "wamid.out" }] });
  }
  return real(url, init);
}) as any;

let base = "";
let server: any;
let wa: any;
let demo: any;
let editKey = "";
let token = "";
let botId = "";
const sessions: Record<string, any> = { ours: { email: "us@example.com", admin: true }, portalUser: { email: "other@example.com", tenantId: String(TENANT) }, stranger: { email: "x@example.com", tenantId: "777" } };
const call = async (path: string, body?: any, bearer = "") => {
  const r = await real(`${base}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any, headers: r.headers };
};
const payload = (m: any) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { metadata: { phone_number_id: NUMBER }, contacts: [{ wa_id: "972541111111", profile: { name: "רון" } }], messages: [{ from: "972541111111", ...m }] } }] }] });
const arrive = async (m: any) => wa.handle(await wa.byNumber(NUMBER), payload(m), Date.now() + 20_000);

before(async () => {
  if (process.env.DATABASE_URL) await initStorage({} as any, { settings: {}, agents: [] });
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  const read = async (url: string) => [{ url, title: "פרחי דנה", text: "זר גדול 180 שקלים. ".repeat(20) }];
  registerDemoRoutes(app, { ai: async () => generate, read });
  const deps: any = {
    ai: async () => generate, googleClientId: () => "client", read,
    session: (req: any) => sessions[String(req.headers.authorization || "").replace("Bearer ", "")] || null,
    isSuper: (s: any) => !!s.admin, vault: async (t: string) => (t === String(TENANT) ? vault : {}), forgetVault: () => {},
    lead: async (w: any) => { cards.push(w); if (w.returning) leads.push(w.phone); },
    onNew: async (b: any) => told.push(b),
    google: async (c: string) => (c.includes("@") ? { email: c, name: "דנה כהן" } : null),
  };
  registerMyBotRoutes(app, deps);
  wa = myBotWhatsApp(deps);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // a site by its address, so nothing is looked up
  ({ demo, editKey } = (await call("/api/public/demo", { site: "http://93.184.216.34" })).body);
});
after(() => {
  server.close();
  setTimeout(() => process.exit(), 200).unref();
});

test("only the demo's maker opens a bot, with a real account and phone - once", async () => {
  const claim = { credential: DANA, demoId: demo.id, editKey, phone: "054-111-2222" };
  assert.equal((await call("/api/my-bot/open")).body.open, true);
  assert.equal((await call("/api/my-bot", { ...claim, credential: "forged" })).status, 401);
  assert.equal((await call("/api/my-bot", { ...claim, editKey: "guess" })).status, 403);
  assert.equal((await call("/api/my-bot", { ...claim, phone: "123" })).status, 400);
  assert.equal((await call("/api/my-bot", { credential: DANA })).body.code, "no-bot");
  assert.equal(opened.length, 0);
  assert.equal((await call("/api/my-bot/interested", { ...claim, editKey: "guess" })).status, 403);
  assert.equal((await call("/api/my-bot/interested", { ...claim, phone: "12" })).status, 400);
  for (const phone of ["054-111-2222", "+972541112222", "0541112223", "0541112224", "0541112225"]) await call("/api/my-bot/interested", { ...claim, phone });
  assert.deepEqual(leads, ["972541112222", "972541112223", "972541112224"]); // once a number, 3 a demo
  const made = await call("/api/my-bot", claim);
  assert.deepEqual([made.status, made.body.existing], [200, false]);
  assert.deepEqual([opened[0].typ, opened[0].email, opened[0].businessName], ["bot-customer", DANA, "פרחי דנה"]);
  assert.equal(told[0].phone, "972541112222");
  const card = cards.at(-1);
  assert.equal(card.phone, "972541112222");
  assert.ok(card.name && card.email, "the Google name and address are on the card");
  assert.match(card.text, /הבוט שלו: https:\/\/app\.smartesek\.com\/my\?bot=/);
  assert.match(card.text, /השאיר\/ה טלפון[\s\S]*נכנס\/ה עם Google/);
  const again = await call("/api/my-bot", { credential: DANA });
  assert.equal(again.body.existing, true);
  assert.equal(opened.length, 1);
  token = again.body.token;
  assert.throws(() => jwt.verify(token, "test-shared-secret")); // it opens nothing in the other systems
});

test("we open a bot for a customer from a demo, and send them a link into it", async () => {
  const d = (await call("/api/public/demo", { site: "http://93.184.216.34" })).body.demo;
  const ask = { demoId: d.id, name: "רון", phone: "0542223333" };
  assert.equal((await call("/api/my-bot/for-customer", ask)).status, 403);
  assert.equal((await call("/api/my-bot/for-customer", ask, token)).status, 403);
  assert.ok((await call("/api/my-bot/all", undefined, "ours")).body.demos.some((x: any) => x.id === d.id));
  portalTenant = TENANT + 1;
  const { id } = (await call("/api/my-bot/for-customer", ask, "ours")).body;
  portalTenant = TENANT;
  assert.deepEqual([opened.at(-1).ref, opened.at(-1).email], [d.id, undefined]);
  assert.deepEqual((await call("/api/my-bot/for-customer", ask, "ours")).body, { id, existing: true });
  const link = (await call(`/api/my-bot/link?bot=${id}`, {}, "ours")).body;
  assert.equal(link.phone, "972542223333");
  assert.equal((await call("/api/my-bot/me", undefined, link.token)).body.bot.id, id);
  assert.equal((await call("/api/my-bot/link", {}, link.token)).status, 403); // the customer can't make links or change the account
  assert.equal((await call("/api/my-bot/email", { email: "x@y.co" }, link.token)).status, 403);
  assert.equal((await call(`/api/my-bot/email?bot=${id}`, { email: DANA }, "ours")).status, 409);
  const ron = `ron${run}@example.com`;
  assert.equal((await call(`/api/my-bot/email?bot=${id}`, { email: ron }, "ours")).status, 200);
  assert.equal((await call("/api/my-bot", { credential: ron })).body.existing, true);
  opened.length = 1;
});

test("its page: the owner, whoever has the business in the portal, and us - nobody else", async () => {
  const me = (await call("/api/my-bot/me", undefined, token)).body.bot;
  botId = me.id;
  assert.deepEqual([me.businessName, me.connected, me.web], ["פרחי דנה", null, true]);
  assert.equal((await call("/api/my-bot/me")).status, 401);
  assert.equal((await call("/api/my-bot/me", undefined, "stranger")).status, 401);
  assert.equal((await call("/api/my-bot/me", undefined, "portalUser")).body.bot.id, botId);
  assert.equal((await call(`/api/my-bot/me?bot=${botId}`, undefined, "ours")).body.bot.id, botId);
  assert.equal((await call(`/api/my-bot/me?bot=${botId}`, undefined, "stranger")).status, 401);
  assert.equal((await call("/api/my-bot/all", undefined, token)).status, 403);
  assert.ok((await call("/api/my-bot/all", undefined, "ours")).body.bots.some((b: any) => b.id === botId));
  await call("/api/my-bot/extra", { text: "משלוח 30 ₪" }, token);
  const set = (await call("/api/my-bot/settings", { welcome: "ברוכים הבאים", suggestions: ["כמה עולה זר גדול?", "", "אפשר לקבל הצעת מחיר לחתונה גדולה?"], tenantId: "1" }, token)).body.bot;
  assert.deepEqual([set.welcome, set.suggestions.length, set.extra, set.tenantId], ["ברוכים הבאים", 2, "משלוח 30 ₪", String(TENANT)]);
  assert.equal((await call("/api/my-bot/learn", {}, token)).body.bot.learned, true);
});

test("on the site: remembers the conversation, hands over with a phone, and the owner's test stays apart", async () => {
  const url = `/api/public/my-bot/${botId}`;
  const session = "s-0123456789abcdef";
  assert.deepEqual(Object.keys((await call(url)).body.bot), ["businessName", "welcome", "suggestions"]);
  await call(`${url}/chat`, { session, message: "כמה עולה זר?" });
  Object.assign(ai, { handoff: true, request: "זר לחתונה", name: "רון", phone: "054-3333333" });
  await call(`${url}/chat`, { session, message: "תחזרו אליי, רון 054-3333333" });
  assert.match(JSON.stringify(asked.at(-1).contents), /כמה עולה זר\?.*180/s);
  assert.match(asked.at(-1).config.systemInstruction, /משלוח 30/);
  await call(`${url}/chat`, { session: "t-0123456789abcdef", message: "בדיקה" });
  Object.assign(ai, { handoff: false, request: "", name: "", phone: "" });
  const box = (await call("/api/my-bot/inbox", undefined, token)).body;
  assert.deepEqual(box.waiting.map((w: any) => [w.name, w.phone, w.text]), [["רון", "972543333333", "זר לחתונה"]]);
  assert.deepEqual(box.conversations.map((c: any) => [c.id, c.messages.length]), [[session, 4]]);
  await call("/api/my-bot/done", { id: box.waiting[0].id }, token);
  assert.equal((await call("/api/my-bot/inbox", undefined, token)).body.waiting.length, 0);
  await call("/api/my-bot/settings", { web: false }, token);
  assert.equal((await call(url)).status, 404);
  assert.equal((await call(`${url}/chat`, { session, message: "היי" })).status, 404);
  await call("/api/my-bot/settings", { web: true }, token);
});

test("on WhatsApp: found by the portal's number, answers with the ready questions, reads a plan", async () => {
  assert.equal(await wa.byNumber(NUMBER), null);
  Object.assign(vault, { META_PHONE_NUMBER_ID: NUMBER, META_WA_ACCESS_TOKEN: "wa-token", META_WA_DISPLAY_PHONE: "+972 54-111-2222" });
  assert.equal((await wa.byNumber(NUMBER, true)).botId, botId); // connected a moment ago
  await arrive({ id: `a${run}`, type: "text", text: { body: "היי" } });
  await arrive({ id: `a${run}`, type: "text", text: { body: "היי" } }); // Meta delivers twice
  assert.equal(sent.length, 1);
  const rows = sent[0].interactive.action.sections[0].rows;
  assert.deepEqual([rows.length, rows[1].id, rows[1].description], [2, "q_1", "אפשר לקבל הצעת מחיר לחתונה גדולה?"]);
  assert.ok(rows.every((r: any) => [...r.title].length <= 24));
  // a question picked from the list arrives whole, not as its cut title
  await arrive({ id: `b${run}`, type: "interactive", interactive: { list_reply: { id: "q_1", title: rows[1].title } } });
  assert.equal(asked.at(-1).contents.at(-1).parts.at(-1).text, "אפשר לקבל הצעת מחיר לחתונה גדולה?");
  await arrive({ id: `c${run}`, type: "document", document: { id: "media1", mime_type: "application/pdf", filename: "תוכנית.pdf", caption: "כמה יעלה?" } });
  assert.equal(asked.at(-1).contents.at(-1).parts[0].inlineData.mimeType, "application/pdf");
  const conv = (await call("/api/my-bot/inbox", undefined, token)).body.conversations.find((c: any) => c.channel === "whatsapp");
  assert.deepEqual([conv.name, conv.phone, conv.files[0].name], ["רון", "972541111111", "תוכנית.pdf"]);
  const file = await real(`${base}/api/my-bot/file/${conv.files[0].id}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.match(String(file.headers.get("content-disposition")), /^attachment/);
  assert.equal((await call(`/api/my-bot/file/${conv.files[0].id}`)).status, 401);
});

test("an AI that fails, the owner answering from the phone, and the switch", async () => {
  ai.fail = true;
  await arrive({ id: `d${run}`, type: "text", text: { body: "שאלה" } });
  ai.fail = false;
  assert.match(sent.at(-1).text.body, /^סליחה/);
  assert.match((await call("/api/my-bot/inbox", undefined, token)).body.waiting[0].text, /לא הצליח לענות/);
  const n = sent.length;
  await wa.handle(await wa.byNumber(NUMBER), { entry: [{ changes: [{ value: { message_echoes: [{ id: `e${run}`, to: "972541111111", type: "text", text: { body: "מדברת דנה" } }] } }] }] }, 0);
  await arrive({ id: `f${run}`, type: "text", text: { body: "תודה דנה" } });
  assert.equal(sent.length, n);
  const conv = (await call("/api/my-bot/inbox", undefined, token)).body.conversations.find((c: any) => c.channel === "whatsapp");
  assert.deepEqual(conv.messages.slice(-2).map((m: any) => [m.from, m.text]), [["person", "מדברת דנה"], ["customer", "תודה דנה"]]);
  await call("/api/my-bot/settings", { whatsapp: false }, token);
  await arrive({ id: `g${run}`, from: "972542222222", type: "text", text: { body: "היי" } });
  assert.equal(sent.length, n);
  // the number moved to another business in the portal: not ours any more
  vault.META_PHONE_NUMBER_ID = "other";
  assert.equal(await wa.byNumber(NUMBER), null);
});

test("a day's messages are capped", async () => {
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => call(`/api/public/my-bot/${botId}/chat`, { session: `s-many-sessions-${i}`, message: "היי" })));
  assert.ok(all.some((r) => r.status === 200) && all.some((r) => r.status === 429));
  assert.equal(whatsappReply("1", "א".repeat(1500), ["ש"]).length, 2);
});
