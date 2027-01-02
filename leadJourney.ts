// What a visitor of the demo page did, step by step, for the lead's card in SmartEsek's own CRM (Haim, 2027-01-02: "so
// that if he drops out I have everything there was until then, and know exactly what this lead did").
// Kept by the demo they started from, also before we have a phone; sent once there is one (myBot.ts: progress()).
import { storagePool } from "./storage.js";

const STEPS = {
  demo: "יצר/ה הדגמה מהאתר",
  asked: "שאל/ה את הבוט בהדגמה",
  taught: "הוסיף/ה לבוט מידע",
  phone: "השאיר/ה טלפון",
  google: "נכנס/ה עם Google",
  opened: "נפתח בוט קבוע",
  page: "נכנס/ה לדף הניהול של הבוט",
  tested: "ניסה/תה את הבוט בדף הניהול",
  link: "פתח/ה או העתיק/ה את הדף של הבוט",
  code: "העתיק/ה את הקוד לאתר",
  wa_start: "התחיל/ה לחבר וואטסאפ",
  wa_on: "וואטסאפ מחובר",
  live_web: "הגיעה הודעה ראשונה בצ'אט של הבוט",
  live_wa: "הגיעה הודעה ראשונה בוואטסאפ",
} as const;
export type Step = keyof typeof STEPS;
export const PAGE_STEPS: Step[] = ["link", "code"]; // the ones the page itself reports
interface Done { step: Step; times: number; detail: string; at: string }

const memory = new Map<string, Done>();
let ready: Promise<unknown> | null = null;
async function db() {
  const pool = storagePool();
  if (!pool) return null;
  ready ||= pool
    .query("CREATE TABLE IF NOT EXISTS botapp_lead_steps (demo_id TEXT NOT NULL, step TEXT NOT NULL, times INT NOT NULL DEFAULT 1, detail TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (demo_id, step))")
    .catch((e) => {
      ready = null;
      throw e;
    });
  await ready;
  return pool;
}

/** true = the first time. `detail` lines are kept newest first. */
export async function did(demoId: string, step: Step, detail = ""): Promise<boolean> {
  const line = detail.replace(/[\u0000\s]+/g, " ").trim().slice(0, 140);
  const pool = await db();
  if (pool) {
    const r = await pool.query(
      `INSERT INTO botapp_lead_steps AS s (demo_id, step, detail) VALUES ($1, $2, $3)
       ON CONFLICT (demo_id, step) DO UPDATE SET times = s.times + 1, detail = left(concat_ws(E'\\n', nullif(excluded.detail, ''), nullif(s.detail, '')), 900)
       RETURNING times`,
      [demoId, step, line]
    );
    return r.rows[0].times === 1;
  }
  const key = `${demoId}|${step}`;
  const had = memory.get(key);
  memory.set(key, had ? { ...had, times: had.times + 1, detail: [line, had.detail].filter(Boolean).join("\n").slice(0, 900) } : { step, times: 1, detail: line, at: new Date().toISOString() });
  return !had;
}

async function steps(demoId: string): Promise<Done[]> {
  const pool = await db();
  const rows = pool
    ? (await pool.query("SELECT step, times, detail, at FROM botapp_lead_steps WHERE demo_id = $1 ORDER BY at", [demoId])).rows.map((r: any) => ({ ...r, at: new Date(r.at).toISOString() }))
    : [...memory].filter(([k]) => k.startsWith(`${demoId}|`)).map(([, d]) => d);
  return rows.filter((d: Done) => d.step in STEPS);
}

const when = (iso: string) => new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** Where they stopped, in one line. */
function standing(has: (s: Step) => boolean): string {
  if (has("wa_on") || has("live_wa")) return "הבוט מחובר לוואטסאפ";
  if (has("wa_start")) return "התחיל/ה לחבר וואטסאפ ולא סיים/ה";
  if (has("code")) return "העתיק/ה את הקוד לאתר. וואטסאפ עוד לא מחובר";
  if (has("opened")) return "הבוט פתוח, עוד לא חובר לאתר או לוואטסאפ";
  if (has("google")) return "נכנס/ה עם Google, והבוט עוד לא נפתח";
  return "השאיר/ה טלפון ועוד לא נכנס/ה עם Google";
}

export async function journeyText(demoId: string, about: { business: string; url: string; botUrl: string; hasBot: boolean; remark?: string }): Promise<string> {
  const done = await steps(demoId);
  const asked = done.find((d) => d.step === "asked")?.detail.split("\n").filter(Boolean).slice(0, 6) || [];
  return [
    `עסק: "${about.business}"`,
    `האתר שממנו נבנה הבוט: ${about.url}`,
    `${about.hasBot ? "הבוט שלו" : "ההדגמה שלו"}: ${about.botUrl}`,
    about.remark || "",
    `איפה זה עומד: ${standing((s) => (s === "opened" && about.hasBot) || done.some((d) => d.step === s))}`,
    `\nמה עשה/תה עד עכשיו:`,
    ...done.map((d) => `• ${when(d.at)} ${STEPS[d.step]}${d.times > 1 && (d.step === "asked" || d.step === "taught") ? ` (${d.times} פעמים)` : ""}`),
    ...(asked.length ? ["\nמה שאל/ה בהדגמה:", ...asked.map((q) => `• ${q}`)] : []),
  ].filter(Boolean).join("\n");
}

// ---- Where they came from: the marks of the link that led to the landing page (smartesek: src/lib/arrival.ts) ----
const FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ad_id", "fbclid", "gclid", "ref"] as const;
export type Arrival = Partial<Record<(typeof FIELDS)[number], string>>;
export function cleanArrival(v: any): Arrival {
  const out: Arrival = {};
  for (const k of FIELDS) {
    const s = typeof v?.[k] === "string" ? v[k].replace(/[\u0000-\u001f]/g, " ").trim().slice(0, k === "fbclid" ? 500 : 150) : "";
    if (s && !/^\{\{.*\}\}$/.test(s)) out[k] = s; // {{campaign.name}} that Facebook didn't fill in
  }
  return out;
}

/** The fields of the CRM's POST /api/leads. "X (אתר)" is a form it knows: it turns it into an ad / a post / X, with a note saying how it's known. */
export function leadSource(a: Arrival = {}) {
  const src = (a.utm_source || a.ref || "").toLowerCase();
  const meta = /insta|^ig$/.test(src) ? "אינסטגרם" : /face|^fb|^l\.fb|^meta$/.test(src) || (a.fbclid && !src) ? "פייסבוק" : "";
  const paid = /paid|cpc|ppc|^ads?$/i.test(a.utm_medium || "") || !!a.ad_id;
  const source = meta
    ? paid ? `${meta} - מודעה ממומנת` : /post|organic|social/i.test(a.utm_medium || "") ? `${meta} - פוסט או שיתוף` : `${meta} (אתר)`
    : a.gclid || (/google/.test(src) && paid) ? "מודעה בגוגל (אתר)"
    : /google/.test(src) ? "גוגל (אתר)"
    : /whats|^wa$|^l\.wl\.co$/.test(src) ? "וואטסאפ (אתר)"
    : src ? `${(a.utm_source || a.ref)!} (אתר)`
    : "הדגמת בוט";
  return { source, campaign: a.utm_campaign, ad: a.utm_content, audience: a.utm_term, adId: a.ad_id, fbclid: a.fbclid };
}
