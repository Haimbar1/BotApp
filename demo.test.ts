// npx tsx --test demo.test.ts — the demo routes with a fake site and a fake AI (no network). With
// DATABASE_URL they run on a real Postgres, otherwise in memory.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import type { AddressInfo } from "node:net";
import express from "express";
import { DEMO_LIMITS, fetchPublic, isPrivateIp, isPublicUrl, registerDemoRoutes } from "./demo.js";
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
  return params.config.responseMimeType
    ? { text: JSON.stringify({ businessName: "פרחי גליל", facts: ["זר גדול עולה 180 ₪", "פתוחים א'-ה' 9:00-19:00", "רחוב הגפן 4, כרמיאל"], welcome: "היי, הגעתם לפרחי גליל! איך אפשר לעזור?", suggestions: ["כמה עולה זר גדול?", "עד מתי אתם פתוחים?"] }) }
    : { text: "**זר גדול** עולה 180 ₪. נשמח לראות אתכם!" };
};

let base = "";
let server: any;
const call = async (path: string, body?: any, ip = "1.1.1.1") => {
  const r = await fetch(`${base}/api/public/demo${path}`, body && { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

before(async () => {
  if (process.env.DATABASE_URL) await initStorage({} as any, { settings: {}, agents: [] });
  const app = express();
  app.use(express.json());
  registerDemoRoutes(app, {
    scrape: async (url) => ({ ok: true, url, scrapedText: "פרחי גליל\u0000. זר גדול 180 שקלים 🌸. ".repeat(10) + "🌸".slice(0, 1) }),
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

  const said = await call(`/${demo.id}/chat`, { message: "כמה עולה זר?", history: [{ from: "bot", text: "היי" }, { from: "customer", text: "שלום" }] });
  assert.equal(said.body.left, DEMO_LIMITS.messages - 1);
  assert.match(said.body.reply, /^זר גדול עולה/);
  const last = asked.at(-1);
  assert.match(last.config.systemInstruction, /משלוח עולה 30 ₪/);
  assert.deepEqual(last.contents.map((c: any) => c.role), ["user", "user"]);

  const rest = await Promise.all(Array.from({ length: DEMO_LIMITS.messages + 5 }, () => call(`/${demo.id}/chat`, { message: "עוד" })));
  assert.equal(rest.filter((r) => r.status === 200).length, DEMO_LIMITS.messages - 1);
  assert.equal(rest.filter((r) => r.status === 429).length, 6);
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
