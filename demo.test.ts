// npx tsx --test demo.test.ts — the demo routes with a fake site and a fake AI (no network). With
// DATABASE_URL they run on a real Postgres, otherwise in memory.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import type { AddressInfo } from "node:net";
import express from "express";
import { DEMO_LIMITS, registerDemoRoutes } from "./demo.js";
import { fetchPublic, isPrivateIp, isPublicUrl } from "./publicFetch.js";
import { pageLines, readSite, relevantText } from "./siteReader.js";
import { initStorage } from "./storage.js";

const DNS: Record<string, string> = { "flowers.co.il": "93.184.216.34", "redirect.co.il": "93.184.216.34", "inner.co.il": "10.0.0.5" };
(dns as any).lookup = async (host: string) => {
  if (!DNS[host]) throw new Error("ENOTFOUND");
  return [{ address: DNS[host], family: 4 }];
};

const asked: any[] = [];
let on = true;
const generate = async (params: any) => {
  asked.push(params);
  if (params.config.responseSchema?.properties?.reply) return { text: JSON.stringify({ reply: "**זר גדול** עולה 180 ₪. נשמח לראות אתכם!", handoff: true }) };
  if (JSON.stringify(params.contents).includes("תמלל")) return { text: "כמה עולה זר גדול?" };
  return params.config.responseMimeType
    ? { text: JSON.stringify({ businessName: "פרחי גליל", facts: ["זר גדול עולה 180 ₪", "פתוחים א'-ה' 9:00-19:00", "רחוב הגפן 4, כרמיאל"], welcome: "היי, הגעתם לפרחי גליל! איך אפשר לעזור?", suggestions: ["כמה עולה זר גדול?", "עד מתי אתם פתוחים?"], missing: ["משלוח בשבת"] }) }
    : { text: "## מחירים\n- זר גדול עולה **180 ₪**\n- זר קטן 90 ₪\n## שעות פתיחה\n- א'-ה' 9:00-19:00" };
};

let base = "";
let server: any;
const session = "s-0123456789abcdef";
const call = async (path: string, body?: any, ip = "1.1.1.1") => {
  const r = await fetch(`${base}/api/public/demo${path}`, body && { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

before(async () => {
  if (process.env.DATABASE_URL) await initStorage({} as any, { settings: {}, agents: [] });
  const app = express();
  app.use(express.json());
  registerDemoRoutes(app, {
    read: async (url) => [{ url, title: "פרחי גליל", text: "פרחי גליל\u0000. זר גדול 180 שקלים 🌸. ".repeat(10) + "🌸".slice(0, 1) }],
    ai: async () => (on ? generate : null),
  });
  server = app.listen(Number(process.env.PORT) || 0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  setTimeout(() => process.exit(), 200).unref();
});

test("only public addresses are fetched", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.20.0.1", "192.168.1.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "nonsense"]) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ["93.184.216.34", "2606:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
  assert.equal(await isPublicUrl("https://flowers.co.il/a"), true);
  for (const u of ["https://inner.co.il", "http://2130706433/", "http://[::1]/", "https://flowers.co.il:8080", "ftp://flowers.co.il", "https://u:p@flowers.co.il", "https://missing.co.il"]) assert.equal(await isPublicUrl(u), false, u);
});

test("a redirect to a private address is not followed", async () => {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (u: string) => {
    seen.push(u);
    return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest" } });
  }) as any;
  await assert.rejects(fetchPublic("https://redirect.co.il", {}));
  globalThis.fetch = real;
  assert.deepEqual(seen, ["https://redirect.co.il"]);
});

test("make a demo, talk to it, teach it", async () => {
  const made = await call("", { site: "flowers.co.il" });
  assert.equal(made.status, 200);
  const { demo, editKey } = made.body;
  assert.equal(demo.businessName, "פרחי גליל");

  const seen = await call(`/${demo.id}`);
  assert.equal(seen.body.demo.left, DEMO_LIMITS.messages);
  assert.doesNotMatch(JSON.stringify(seen.body), /editKey|knowledge/);

  assert.equal((await call(`/${demo.id}/extra`, { text: "משלוח 30", editKey: "wrong" })).status, 403);
  assert.equal((await call(`/${demo.id}/extra`, { text: "משלוח עולה 30 ₪", editKey })).status, 200);

  const said = await call(`/${demo.id}/chat`, { session, message: "כמה עולה זר?", history: [{ from: "bot", text: "היי" }, { from: "customer", text: "שלום" }] });
  assert.equal(said.body.left, DEMO_LIMITS.messages - 1);
  assert.match(said.body.reply, /^זר גדול עולה/);
  const last = asked.at(-1);
  assert.match(last.config.systemInstruction, /משלוח עולה 30 ₪/);
  assert.deepEqual(last.contents.map((c: any) => c.role), ["user", "user"]);

  // the whole site, and all of it can be seen
  const deep = (await call(`/${demo.id}/learn`, {})).body.demo;
  assert.deepEqual([deep.learned, deep.details], [true, 3]);
  const all = (await call(`/${demo.id}/learned`)).body;
  assert.deepEqual(all.topics[0], { title: "מחירים", items: ["זר גדול עולה 180 ₪", "זר קטן 90 ₪"] });
  assert.doesNotMatch(JSON.stringify(all), /180 שקלים/);

  // a recorded question, and a file in two parts that stays with the conversation
  assert.equal((await call(`/${demo.id}/voice`, { session, audio: Buffer.from("RIFF" + "x".repeat(3000)).toString("base64") })).body.text, "כמה עולה זר גדול?");
  assert.equal((await call(`/${demo.id}/voice`, { session, audio: "AAAA" })).status, 400);
  const pdf = Buffer.from("%PDF-1.7 " + "x".repeat(91));
  const first = (await call(`/${demo.id}/file`, { session, name: "תוכנית.pdf", size: 100, n: 0, data: pdf.subarray(0, 60).toString("base64") })).body;
  assert.equal(first.done, false);
  assert.equal((await call(`/${demo.id}/chat`, { session, message: "", fileId: first.id })).status, 400);
  assert.equal((await call(`/${demo.id}/file`, { session: "s-another-session", fileId: first.id, n: 1, data: pdf.subarray(60).toString("base64") })).status, 400);
  assert.equal((await call(`/${demo.id}/file`, { session, fileId: first.id, n: 1, data: pdf.subarray(60).toString("base64") })).body.done, true);
  assert.equal((await call(`/${demo.id}/chat`, { session, message: "כמה יעלה?", fileId: first.id })).status, 200);
  await call(`/${demo.id}/chat`, { session, message: "ועם התקנה?" });
  assert.equal(asked.at(-1).contents.at(-1).parts[0].inlineData.data, pdf.toString("base64"));
  assert.equal((await call(`/${demo.id}/chat`, { session: "s-another-session", message: "מה בקובץ?", fileId: first.id })).status, 400);
  assert.equal((await call(`/${demo.id}/file`, { session, name: "a.pdf", size: 20, n: 0, data: Buffer.from("<script>alert(1)</scr").toString("base64") })).status, 400);

  // the owner teaches it from a file
  const taught = await call(`/${demo.id}/extra`, { editKey, file: { name: "מחירון.pdf", size: 100, n: 0, data: pdf.toString("base64") } });
  assert.match(taught.body.learned, /מחירון/);

  const before = (await call(`/${demo.id}`)).body.demo.left;
  const rest = await Promise.all(Array.from({ length: DEMO_LIMITS.messages + 5 }, () => call(`/${demo.id}/chat`, { session, message: "עוד" })));
  assert.equal(rest.filter((r) => r.status === 200).length, before);
  assert.equal(rest.filter((r) => r.status === 429).length, DEMO_LIMITS.messages + 5 - before);
});

test("the whole site is read: the useful pages first, footers once, apps from their scripts", async () => {
  const foot = "<footer><p>רחוב הגפן 4, כרמיאל</p><p>א'-ה' 9:00-19:00</p></footer>";
  const page = (t: string, rest = "") => `<html><head><title>${t}</title></head><body><nav><a href="/prices">מחירון</a></nav><p>תוכן של ${t} עם מספיק מילים כדי להישמר</p>${rest}${foot}</body></html>`;
  const site: Record<string, string> = {
    "https://f.co.il": page("בית", '<a href="/blog/a">א</a><a href="https://other.com/x">x</a><a href="/file.pdf">p</a>'),
    "https://f.co.il/prices": page("מחירון", "<table><tr><td>זר גדול</td><td>180 &#8362;</td></tr></table>"),
    "https://f.co.il/blog/a": page("בלוג"),
    "https://f.co.il/sitemap.xml": "<urlset><url><loc>https://f.co.il/faq?utm_source=x</loc></url><url><loc>https://evil.com/a</loc></url></urlset>",
    "https://f.co.il/faq": page("שאלות", '<script type="application/ld+json">{"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"יש משלוח?","acceptedAnswer":{"text":"כן, 30 ₪"}}]}</script>'),
  };
  const fetched: string[] = [];
  const pages = await readSite("https://f.co.il", { maxPages: 10, maxChars: 50000, ms: 5000, get: async (u) => (fetched.push(u), site[u] || "") });
  const text = pages.map((p) => p.text).join("\n");
  assert.equal(pages.length, 4);
  assert.match(text, /זר גדול \| 180 ₪/);
  assert.match(text, /שאלה: יש משלוח\? תשובה: כן, 30 ₪/);
  assert.equal(text.match(/רחוב הגפן 4/g)?.length, 1);
  assert.ok(!fetched.some((u) => /evil|other|pdf/.test(u)));
  assert.match(relevantText(pages, "כמה עולה הזר?", 200), /180/);

  const app: Record<string, string> = { "https://app.co.il": '<html><body><div id="root"></div><script src="/a.js"></script></body></html>', "https://app.co.il/a.js": 'const a="\\u05e9\\u05e2\\u05d5\\u05ea 9-17 \\u05db\\u05dc \\u05d9\\u05d5\\u05dd";var c="אחריות לעשר שנים";var b="x=>y";' };
  const read = await readSite("https://app.co.il", { maxPages: 3, maxChars: 9000, ms: 5000, get: async (u) => app[u] || "" });
  assert.match(read.map((p) => p.text).join(), /שעות 9-17/);
  assert.deepEqual(pageLines("<p>a1 &amp; b</p><script>x</script><li>ג2</li>"), ["a1 & b", "ג2"]);
});

test("caps, bad input and the off switch", async () => {
  assert.equal((await call("", { site: "inner.co.il" }, "2.2.2.2")).status, 400);
  assert.equal((await call("/aaaaaaaaaaaa")).status, 404);
  const many = [];
  for (let i = 0; i <= DEMO_LIMITS.perVisitorPerDay; i++) many.push((await call("", { site: "flowers.co.il" }, "3.3.3.3")).status);
  assert.deepEqual(many, [...Array(DEMO_LIMITS.perVisitorPerDay).fill(200), 429]);
  on = false;
  assert.equal((await call("", { site: "flowers.co.il" }, "4.4.4.4")).status, 503);
  on = true;
});
