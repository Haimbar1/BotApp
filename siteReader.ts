// Reads a whole website for the bot (Haim, 2027-01-02: "if it didn't learn much, it should learn a lot - this
// is a very important part"): the sitemap and the links, the pages a customer asks about first, footers included
// (that's where the hours and the address are), structured data, and sites built as a JavaScript app.
import { readText } from "./publicFetch.js";

export interface SitePage { url: string; title: string; text: string }
type Get = (url: string, ms: number) => Promise<string>;

const HEBREW = /[\u0590-\u05ff]/;
const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—", hellip: "…", rlm: "", lrm: "", shy: "", bull: "•", middot: "·", copy: "©", reg: "®", euro: "€", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', times: "×", deg: "°" };
export const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
  });

const clean = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => decode(tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"))?.slice(1).find((x) => x != null) || "");

/** The visible text of a page, a line per block. */
export function pageLines(html: string): string[] {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript|template|iframe|head|select)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/?(p|div|br|li|ul|ol|h[1-6]|tr|table|section|article|header|footer|nav|main|dl|dt|dd|form|button|figure|blockquote|a)\b[^>]*>/gi, "\n");
  return decode(body.replace(/<[^>]*>/g, " "))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").replace(/^[\s|]+|[\s|]+$/g, ""))
    .filter((l) => l.length > 1);
}

/** What the site tells search engines about itself: questions and answers, hours, address, prices. */
export function structuredLines(html: string): string[] {
  const out: string[] = [];
  const walk = (n: any, depth: number) => {
    if (!n || typeof n !== "object" || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    if (n.acceptedAnswer?.text && n.name) return void out.push(`שאלה: ${clean(String(n.name))} תשובה: ${clean(String(n.acceptedAnswer.text))}`);
    const offer = Array.isArray(n.offers) ? n.offers[0] : n.offers;
    const price = offer?.price ?? offer?.lowPrice;
    if (n.name && price != null) out.push(`${clean(String(n.name))}: מחיר ${price} ${offer.priceCurrency || ""}`.trim());
    const bits: string[] = [];
    if (n.telephone) bits.push(`טלפון ${n.telephone}`);
    if (n.email) bits.push(`דוא"ל ${n.email}`);
    if (n.address) bits.push(`כתובת ${typeof n.address === "string" ? n.address : [n.address.streetAddress, n.address.addressLocality].filter(Boolean).join(", ")}`);
    if (n.openingHours) bits.push(`שעות ${[].concat(n.openingHours).join(", ")}`);
    for (const h of [].concat(n.openingHoursSpecification || []) as any[]) {
      bits.push(`${[].concat(h.dayOfWeek || []).map((d: any) => String(d).split("/").pop()).join(",")} ${h.opens || ""}-${h.closes || ""}`);
    }
    if (bits.length) out.push(clean(`${n.name || ""} ${bits.join(" · ")}`));
    for (const v of Object.values(n)) walk(v, depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]), 0);
    } catch {
      /* broken structured data is common */
    }
  }
  return [...new Set(out)].map((l) => l.slice(0, 700)).slice(0, 80);
}

const SKIP = /\.(pdf|docx?|xlsx?|pptx?|zip|png|jpe?g|webp|gif|svg|ico|css|js|mjs|json|xml|mp4|mp3|woff2?)$|\/(wp-json|wp-admin|wp-login|feed|cart|checkout|login|signin|register|my-account|account|tag|author|search|cdn-cgi)(\/|$)|\/page\/\d+/i;
/** One address per page: no hash, no tracking, no closing slash. "" = not a page of this site. */
export function pageAddress(link: string, base: string): string {
  try {
    const u = new URL(decode(link.trim()), base);
    if (!/^https?:$/.test(u.protocol) || host(u.href) !== host(base) || SKIP.test(u.pathname)) return "";
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (!/^(p|id|page_id|cat|category|product|lang)$/i.test(k)) u.searchParams.delete(k);
    return u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}
const host = (u: string) => new URL(u).hostname.replace(/^www\./, "").toLowerCase();

const WANTED = /pric|cost|מחיר|תעריפ|מסלול|menu|תפריט|service|שירות|טיפול|about|אודות|עלינו|contact|קשר|faq|שאלות|shipping|deliver|משלוח|return|החזר|hours|שעות|product|מוצר|categor|קטגורי|branch|סניף|location|מיקום|project|פרויקט|solution|פתרונ|how|איך|guarantee|warranty|אחריות/i;
const LESS = /blog|news|article|מאמר|חדשות|event|gallery|גלריה|privacy|פרטיות|accessib|נגישות|cookie/i;
const score = (u: string) => {
  let p = u;
  try {
    p = decodeURIComponent(new URL(u).pathname);
  } catch {
    /* a badly encoded address keeps its raw form */
  }
  return (WANTED.test(p) ? 10 : 0) - (LESS.test(p) ? 8 : 0) - p.split("/").filter(Boolean).length;
};

const links = (html: string, base: string) =>
  [...html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => pageAddress(m[1] ?? m[2] ?? "", base)).filter(Boolean);

async function sitemapPages(start: string, get: Get, deadline: number): Promise<string[]> {
  const origin = new URL(start).origin;
  const robots = await get(`${origin}/robots.txt`, 4000);
  const named = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  const maps = new Set(named.length ? named : [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`]);
  const found = new Set<string>();
  let wave = [...maps].filter((u) => safeHost(u) === host(start)).slice(0, 5);
  for (let depth = 0; depth < 2 && wave.length && Date.now() < deadline; depth++) {
    const xmls = await Promise.all(wave.map((u) => get(u, 5000)));
    wave = [];
    for (const xml of xmls) {
      for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)) {
        const u = decode(m[1]);
        if (/\.xml(\?|$)/i.test(u)) {
          if (!maps.has(u) && safeHost(u) === host(start) && wave.length < 6) wave.push(u), maps.add(u);
        } else if (found.size < 600) {
          const page = pageAddress(u, start);
          if (page) found.add(page);
        }
      }
    }
  }
  return [...found];
}
const safeHost = (u: string) => {
  try {
    return host(u);
  } catch {
    return "";
  }
};

/** A site built as a JavaScript app has no text in its HTML: its words are in the scripts. */
async function scriptText(html: string, base: string, get: Get, deadline: number): Promise<string> {
  const same = (u: string) => {
    try {
      const full = new URL(decode(u), base).href;
      return safeHost(full) === host(base) ? full : "";
    } catch {
      return "";
    }
  };
  const first = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)/gi)].map((m) => same(m[1])).filter(Boolean).slice(0, 6);
  const seen = new Set(first);
  const codes = await Promise.all(first.map((u) => get(u, Math.min(8000, deadline - Date.now()))));
  const more = codes.flatMap((c, i) => [...c.matchAll(/["'`](?:\.\/|\/)?((?:assets\/)?[\w./-]+\.js)["'`]/g)].map((m) => same(m[1].startsWith("assets/") ? `/${m[1]}` : new URL(m[1], first[i]).href)));
  const next = [...new Set(more)].filter((u) => u && !seen.has(u)).slice(0, 15);
  if (next.length && deadline - Date.now() > 2000) codes.push(...(await Promise.all(next.map((u) => get(u, Math.min(6000, deadline - Date.now()))))));
  const words = new Set<string>();
  for (const code of codes) {
    const text = code.replace(/\\u([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, " ");
    for (const piece of text.split(/["`]/)) {
      if (piece.length > 1 && piece.length < 1500 && HEBREW.test(piece) && !/=>|function\b|\breturn\b|;\w+=/.test(piece)) words.add(piece.replace(/\s+/g, " ").trim());
    }
  }
  return [...words].join("\n").slice(0, 60000);
}

export interface ReadOptions { maxPages: number; maxChars: number; ms: number; get?: Get }

/** The site's pages, the useful ones first. [] = the site didn't answer. */
export async function readSite(start: string, { maxPages, maxChars, ms, get = (u, t) => readText(u, t) }: ReadOptions): Promise<SitePage[]> {
  const deadline = Date.now() + ms;
  const left = (max: number) => Math.min(max, Math.max(500, deadline - Date.now()));
  const home = await get(start, left(9000));
  if (!home) return [];
  const startAddress = pageAddress(start, start) || start;
  const queue = new Map<string, number>();
  const done = new Set<string>([startAddress]);
  // links on the home page matter more than an address only the sitemap knows
  const add = (urls: string[], bonus: number) => urls.forEach((u) => !done.has(u) && queue.size < 800 && queue.set(u, Math.max(queue.get(u) ?? -99, score(u) + bonus)));
  add(links(home, start), 4);
  const raw: { url: string; html: string }[] = [{ url: start, html: home }];
  const map = sitemapPages(start, (u, t) => get(u, left(t)), deadline).then((u) => add(u, 0)).catch(() => {});
  const llms = get(new URL("/llms.txt", start).href, left(4000));
  // a site with few links on its home page waits for the sitemap; the others start reading at once
  if (queue.size < 4) await map;
  let chars = 0;
  const worker = async () => {
    while (Date.now() < deadline - 500 && done.size <= maxPages && chars < maxChars * 12) {
      const next = [...queue.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!next) return;
      queue.delete(next);
      done.add(next);
      const html = await get(next, left(6000));
      if (!html || !/<\w/.test(html)) continue;
      raw.push({ url: next, html });
      chars += html.length;
      add(links(html, next), 0);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (Date.now() < deadline - 2000 && done.size <= maxPages) {
    await map;
    await Promise.all(Array.from({ length: 8 }, worker));
  }

  // a menu or a footer repeats on every page: kept once
  const pages = raw.map(({ url, html }) => ({ url, title: clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").slice(0, 160), about: attr(html.match(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*>/i)?.[0] || "", "content"), lines: [...structuredLines(html), ...pageLines(html)] }));
  const times = new Map<string, number>();
  for (const p of pages) for (const l of new Set(p.lines)) times.set(l, (times.get(l) || 0) + 1);
  const often = Math.max(3, Math.ceil(pages.length * 0.4));
  const shown = new Set<string>();
  const texts = new Set<string>();
  const out: SitePage[] = [];
  let total = 0;
  const push = (p: SitePage, cap = 20000) => {
    const text = p.text.slice(0, Math.min(cap, maxChars - total)).trim();
    if (text.length < 20 || texts.has(text)) return; // a JavaScript app answers every address with the same page
    texts.add(text);
    total += text.length;
    out.push({ ...p, text });
  };
  const own = await llms;
  if (own && !/^\s*</.test(own)) push({ url: new URL("/llms.txt", start).href, title: "סיכום האתר", text: own });
  for (const p of pages) {
    const keep = p.lines.filter((l, i) => {
      if (l === p.lines[i - 1]) return false;
      if ((times.get(l) || 0) < often) return true;
      if (shown.has(l)) return false;
      shown.add(l);
      return true;
    });
    push({ url: p.url, title: p.title, text: [p.about, ...keep].filter(Boolean).join("\n") });
  }
  const visible = new Set(raw.flatMap((r) => pageLines(r.html))).size;
  if (visible < 25 && deadline - Date.now() > 1500) {
    const text = await scriptText(home, start, get, deadline);
    if (text) push({ url: start, title: pages[0].title, text }, 50000);
  }
  return out;
}

// ---- The pieces of the site that bear on a question ----
const STOP = new Set(["של", "על", "את", "אני", "אתם", "הוא", "היא", "זה", "יש", "לי", "לכם", "מה", "כמה", "איך", "אם", "גם", "או", "לא", "כן", "עם", "the", "and", "for", "you"]);
/** Each word with the forms it may take in the text: "הזר" is also "זר", "מחירים" is also "מחיר". */
const wordsOf = (s: string): string[][] =>
  [...new Set(s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])].filter((w) => !STOP.has(w)).map((w) => {
    const forms = [w];
    if (w.length > 2 && /^[והבלמשכ]/.test(w)) forms.push(w.slice(1));
    for (const f of [...forms]) if (f.length > 4 && /(ים|ות|ית|יה)$/.test(f)) forms.push(f.slice(0, -2));
    return forms;
  });

export function relevantText(pages: SitePage[], question: string, maxChars: number): string {
  const pieces: { page: SitePage; text: string; low: string; i: number }[] = [];
  for (const page of pages) {
    let cur = "";
    for (const line of [...page.text.split("\n"), null]) {
      if (line === null || cur.length + line.length > 900) {
        if (cur) pieces.push({ page, text: cur, low: `${page.title} ${cur}`.toLowerCase(), i: pieces.length });
        cur = "";
      }
      if (line) cur += (cur ? "\n" : "") + line.slice(0, 2000);
    }
  }
  const all = pieces.reduce((n, p) => n + p.text.length, 0);
  let chosen = pieces;
  if (all > maxChars) {
    const has = (p: { low: string }, forms: string[]) => forms.some((f) => p.low.includes(f));
    const words = wordsOf(question).map((forms) => ({ forms, rare: Math.log(1 + pieces.length / (1 + pieces.filter((p) => has(p, forms)).length)) }));
    // nothing in common with the question: the first pages, which are the useful ones
    const ranked = pieces.map((p) => ({ p, s: words.reduce((n, { forms, rare }) => n + (has(p, forms) ? rare : 0), 0) })).sort((a, b) => b.s - a.s);
    let size = 0;
    chosen = ranked.filter(({ p }) => (size += p.text.length) <= maxChars).map(({ p }) => p).sort((a, b) => a.i - b.i);
  }
  return chosen.map((p) => `[${p.page.title || p.page.url}]\n${p.text}`).join("\n\n");
}
