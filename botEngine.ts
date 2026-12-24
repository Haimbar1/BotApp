import type { GoogleGenAI } from "@google/genai";
import { HDate, HebrewCalendar, flags } from "@hebcal/core";
import { forecastFor, type WeatherDay } from "./weather.js";
import { wishedSlot } from "./bookingWish.js";
import {
  addLesson,
  addNote,
  appendToConversation,
  getConversation,
  type BookingHours,
  type BotBrain,
  type BotEvent,
  type BotLesson,
  type BotNote,
  type BotNoteKind,
  type ConvMessage,
} from "./botStore.js";

// The bot itself, answering here instead of in n8n (Haim, 2026-10-23: "I want direct communication
// between all the systems so the bot knows everything"). Started with the website widget; WhatsApp
// and Facebook come next and will call runBotTurn the same way with their own channel.
//
// Each turn: the agent's prompt ("השכל") + the owner's Q&A + what the bot learned, + what the CRM
// knows about this customer (card, purchases and when they're ready, upcoming exams, the WhatsApp
// campaigns they got lately with their text), then Gemini with tools — linking the customer by
// phone, free exam slots / booking / moving / cancelling on the branch calendar, notes for the staff
// (a promise that someone will get back, or a reported bot fault) and learning from a correction.
// The answer is { reply, options, images } — the widget shows options as buttons.

// fb_comment = a public comment on the business's Facebook post / ad (answered in the comment, seen by
// everyone, no buttons); messenger = a private Facebook Messenger chat (options as quick replies)
export type Channel = "web" | "test" | "whatsapp" | "fb_comment" | "messenger";

export interface CrmCaller {
  (body: Record<string, unknown>): Promise<any>;
}

export interface TurnInput {
  agent: any;
  brain: BotBrain;
  lessons: BotLesson[];
  brainText: string; // the agent's full prompt, with the portal's frames
  channel: Channel;
  sessionId: string;
  text: string;
  buttonId?: string;
  phone?: string;
  name?: string;
  // WhatsApp only: what the message answers — a quoted message, a campaign's template button, an ad
  waContext?: { replyTo?: string; templateButton?: boolean; ad?: { headline?: string; body?: string; sourceUrl?: string; sourceType?: string; sourceId?: string; ctwaClid?: string } };
  // Facebook comment: the post / ad the comment is on (its text), so "כמה זה עולה?" is answered about it
  fbContext?: { postText?: string };
  // a late answer to messages that got none (a fault — Haim, 2026-11-15): when the customer wrote (ISO)
  late?: { since: string };
  // The staff asks the bot to carry on a chat now, without a new message from the customer (Haim, 2026-12-06 —
  // שי's exam was at פרדס חנה though he meant אמירים; the bot should have booked him there). `note` = what the
  // staff want it to do; `historyFrom` = read the chat of that session (a test run reads the real chat but
  // is stored under its own session). The customer's message is not invented: nothing is stored for them.
  resume?: { note?: string; historyFrom?: string };
  // the branch's forecast (weather.ts), read at the start of the turn when the owner turned it on
  weather?: WeatherDay[] | null;
}

// ---------- the network's branches, for every bot in the same words (Haim, 2026-12-24) ----------
// He told נועה he moved near שלומי and she said "we have no branch there". Both the chat bot (systemPrompt) and
// the voice bot (/api/crm/voice-prompt) get this one section: every branch with its address and exam hours, live
// from the portal's branch cards, and when to offer another branch.
export interface NetworkBranch {
  name: string; // "שלומי"
  address?: string;
  hours: Record<string, string>; // exam hours by weekday, "0" = Sunday
}
export interface Network {
  own: NetworkBranch;
  others: NetworkBranch[];
}

// Towns each branch is the natural one for — a hint; the model's own geography covers the rest
const BRANCH_AREAS: [RegExp, string][] = [
  [/שלומי/, "מעלות-תרשיחא, נהריה, כפר ורדים, מעיליא, חורפיש, עכו, ויישובי הגליל המערבי"],
  [/אמירים/, "כרמיאל, צפת, מירון, ראש פינה, חצור הגלילית, קריית שמונה, טבריה, משגב, סכנין, ויישובי הגליל העליון והתחתון"],
  [/פרדס חנה|כרכור/, "חדרה, חריש, זכרון יעקב, בנימינה, אור עקיבא, קיסריה, נתניה, עמק חפר, יקנעם, ואדי ערה, והשרון"],
];

// "רביעי 12:00-18:00, חמישי 12:00-18:00" — on one line, never "- יום X: …": the CRM reads this branch's own
// week from lines of that shape (parseHoursSection)
const branchDays = (hours: Record<string, string>) =>
  Object.entries(hours || {})
    .filter(([, v]) => String(v || "").trim())
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([d, v]) => `${DAY_NAMES[Number(d)] ?? d} ${String(v).trim()}`)
    .join(", ");

export function networkSection(net: Network, voice: boolean): string {
  if (!net.others.length) return "";
  const line = (b: NetworkBranch, own: boolean) => {
    const area = BRANCH_AREAS.find(([re]) => re.test(b.name))?.[1];
    return `* סניף ${b.name}${own ? " (הסניף שלנו, שבו השיחה הזו)" : ""} | כתובת: ${b.address || "לבדוק עם branch_info"} | ימי ושעות בדיקה: ${branchDays(b.hours) || "לבדוק עם branch_info"}${area ? ` | קרוב למשל ל: ${area}` : ""}`;
  };
  const names = net.others.map((b) => b.name).join(", ");
  return [
    `# הסניפים של הרשת — ${net.others.length + 1} סניפים (גובר על כל דבר אחר שכתוב בהנחיות על סניפים)`,
    line(net.own, true),
    ...net.others.map((b) => line(b, false)),
    "כולם סניפים מלאים, פעילים ופתוחים קבוע של אותה רשת. לעולם לא אומרים על אחד מהם שהוא לא שלנו, שאין לנו סניף שם או באזור שלו, או שהוא רק לאירועים — גם אם כלי נכשל.",
    "",
    "## מתי מציעים סניף אחר — ביוזמתנו, בלי לחכות שהלקוח ישאל",
    "- הלקוח אומר איפה הוא גר / עובד / נמצא (או שהעיר שלו כתובה במה שידוע עליו), וסניף אחר קרוב אליו יותר: מציעים מיד את הקרוב, עם הימים שלו. לדוגמה, \"אני ממעלות\" — \"יש לנו סניף בשלומי, קרוב למעלות, והוא פתוח בימי שלישי. לבדוק שם מועד?\" (הימים — תמיד מהרשימה למעלה).",
    "- הלקוח אומר שרחוק לו, שאין לו איך להגיע, שהמקום לא נוח, או שהימים והשעות של הסניף שלנו לא מתאימים לו: לפני שמוותרים מציעים את שני הסניפים האחרים. אם לא ידוע איפה הוא גר — שואלים מאיזה אזור הוא, ומציעים קודם את הקרוב.",
    "- הלקוח לא רוצה להגיע מכל סיבה אחרת שסניף אחר יכול לפתור — מציעים פעם אחת לפני שנפרדים.",
    "- לפי הידע שלך על המפה של ישראל: קודם הסניף הקרוב ביותר, ואם הימים שלו לא מתאימים — הבא בתור. לא ממציאים זמן נסיעה או מרחק מדויק. מי שרחוק מכל הסניפים — אומרים בכנות איפה הם, ולא לוחצים.",
    "- הלקוח כבר בחר סניף, או שהסניף שלנו הוא הקרוב אליו ומתאים לו: לא מציעים אחר. סירב לסניף — לא מציעים אותו שוב.",
    `## איך קובעים שם`,
    `- קובעים בעצמנו, באותה שיחה: branch_free_slots עם שם הסניף (${names}), מציעים מועדים שחזרו, ואחרי "כן" מפורש למועד ולסניף — branch_book. free_slots / get_available_slots / move_appointment הם רק ליומן של הסניף שלנו. פרטים נוספים על סניף — branch_info.`,
    "- הימים של כל סניף הם שלו: יום שהסניף שלנו סגור בו יכול להיות פתוח בסניף אחר, ולהפך. תמיד אומרים את שם הסניף יחד עם היום והשעה, כדי שלא יהיה בלבול לאן מגיעים.",
    "- יש ללקוח תור אצלנו והוא עובר לסניף אחר: קודם קובעים שם, ורק אחרי שנקבע שואלים אם לבטל את הישן (cancel_appointment).",
    "- הכלי לא הצליח (ok:false): אומרים שנציג יחזור לתאם בסניף הזה, ומציעים transfer_to_branch. אומרים שנקבע או הועבר רק אחרי ok:true.",
    voice
      ? "- בשיחה אומרים את זה במשפט אחד קצר, סניף אחד בכל פעם, שעות וימים במילים."
      : "- בכפתורים (options): \"📅 לקבוע ב<שם הסניף>\" לכל סניף שמוצע, ועוד הסניף שלנו.",
  ].join("\n");
}

// Which branch the customer means: "בשלומי" / "סניף שלומי" / "האופטיקה החברתית שלומי" → שלומי. The words every
// branch's name shares don't count (they used to match all of them). Indexes of the best matches.
const BRANCH_COMMON = new Set(["האופטיקה", "אופטיקה", "החברתית", "חברתית", "הטובה", "טובה", "סניף", "הסניף", "בסניף", "לסניף", "מהסניף", "מושב", "רשת"]);
export function matchBranch(names: string[], asked: string): number[] {
  const words = (x: string) =>
    String(x || "").replace(/[\u0591-\u05C7]/g, "").replace(/["'`׳״\-–—_.,()]/g, " ").toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !BRANCH_COMMON.has(w));
  const want = words(asked).map((w) => [w, ...(/^[בלמהוש]/.test(w) && w.length > 3 ? [w.slice(1)] : [])]);
  const score = names.map((n) => words(n).filter((t) => want.some((vs) => vs.some((v) => v.startsWith(t) || (v.length > 3 && t.startsWith(v))))).length);
  const best = Math.max(0, ...score);
  return best ? score.flatMap((x, i) => (x === best ? [i] : [])) : [];
}

export interface TurnDeps {
  ai: GoogleGenAI | null;
  crm: CrmCaller | null; // null = the business has no CRM link (no portal business / no shared secret)
  // a note for the staff was written (also shown in the BotApp chat) — e.g. put it on the CRM lead
  onNote?: (note: BotNote) => Promise<void>;
  // ms timestamp the answer must be ready by (WhatsApp on Vercel: the function is cut off at 60s,
  // and then the customer saw "typing…" and got nothing). The AI is not asked again after it.
  deadline?: number;
  // Another branch of the same network (Haim, 2026-11-30 — a customer asked the אמירים bot about פרדס חנה and
  // got "only events there"; it is a full branch): its own bot's knowledge, hours, address and calendar link.
  // { ok: false, branches: [...] } when the name doesn't match one.
  branch?: (name: string) => Promise<any>;
  // Haim, 2026-12-06 — a customer whose exam was put at פרדס חנה said "I'm from the north, I booked אמירים" and the bot
  // only transferred him to a rep. Like the voice bot: the other branch's booking hours + calendar ({ ok, name, brain, crm }),
  // so the bot checks / books there itself.
  branchBooking?: (name: string) => Promise<any>;
  // this branch and the network's other ones (names, addresses, exam hours — the portal's branch cards); null = no network
  network?: Network | null;
}

export interface TurnResult {
  reply: string;
  options: string[];
  images: string[];
  phone?: string; // the customer's phone, once known (the widget keeps it)
  name?: string;
  notes: BotNote[];
  // where the time went, in ms (shown in the bot's screen): customer = the CRM read, ai = each model
  // call, tools = each tool, total
  timing: { customer: number; ai: number[]; tools: { name: string; ms: number }[]; total: number; error?: string; recovered?: string; model?: string };
}

const TZ = "Asia/Jerusalem";
const MODELS = ["gemini-3.5-flash", "gemini-flash-latest", "gemini-3.1-flash-lite"];
const HISTORY = 30;
const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

// ---------- time (Israel wall clock) ----------

function israelNow(): { date: string; time: string; weekday: number } {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(new Date())
    .forEach((p) => (parts[p.type] = p.value));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, time: `${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`, weekday: weekdayOf(date) };
}

const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
};

// A day the voice agent's tool received, in any form it may send: YYYY-MM-DD, "היום" / "מחר" / "מחרתיים",
// "יום רביעי" (the next one; "היום" when it is that day and said so), "5/12" or "5.12". "" = none / unreadable.
export function parseDayArg(raw: unknown, today: string): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^(היום|today)$/i.test(s)) return today;
  if (/^(מחרתיים)$/.test(s)) return addDays(today, 2);
  if (/^(מחר|tomorrow)$/i.test(s)) return addDays(today, 1);
  const dm = s.match(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/);
  if (dm) {
    const [d, m] = [Number(dm[1]), Number(dm[2])];
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      let y = Number(today.slice(0, 4));
      let date = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (date < today) date = `${++y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      return date;
    }
  }
  const name = s.replace(/^ביום\s+|^יום\s+|^ב/, "");
  const idx = DAY_NAMES.findIndex((n) => name === n || name === `יום ${n}`);
  if (idx >= 0) {
    const ahead = (idx - weekdayOf(today) + 7) % 7;
    return addDays(today, ahead === 0 ? 7 : ahead);
  }
  return "";
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};
const fromMinutes = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;

// Exams booked by a turn, per chat — so a turn that fails AFTER the booking (the AI out of time, the function cut
// at the hard stop) still answers with the booking and raises no failure / staff alert (2026-12-09)
const bookedByChat = new Map<string, { at: number; slots: string[] }[]>();
function noteBooked(sessionId: string, start: string) {
  const list = (bookedByChat.get(sessionId) || []).filter((x) => Date.now() - x.at < 10 * 60_000);
  list.push({ at: Date.now(), slots: [start] });
  bookedByChat.set(sessionId, list);
}
export const bookedSince = (sessionId: string, sinceMs: number): string[] =>
  [...new Set((bookedByChat.get(sessionId) || []).filter((x) => x.at >= sinceMs).flatMap((x) => x.slots))];
export const bookingReply = (slots: string[]) => ({
  reply: `מעולה! 📅 התור נקבע: *${slots.map(showSlot).join(" ו")}* ✅\nאם השעה לא מתאימה — כתבו לי ואשנה 😊`,
  options: ["👍 מתאים", "🔄 לשנות מועד"],
  images: [] as string[],
});

// "2026-10-28T10:30" → "יום רביעי 28/10 בשעה 10:30"
export function showSlot(start: string): string {
  const date = start.slice(0, 10);
  return `יום ${DAY_NAMES[weekdayOf(date)]} ${date.slice(8, 10)}/${date.slice(5, 7)} בשעה ${start.slice(11, 16)}`;
}

export const showDay = (date: string) => `יום ${DAY_NAMES[weekdayOf(date)]} ${date.slice(8, 10)}/${date.slice(5, 7)}`;

// "2026-10-28T12:00" → "רביעי 28/10 · 12:00" (a WhatsApp list row allows 24 characters)
export function slotButton(start: string): string {
  const date = start.slice(0, 10);
  return `${DAY_NAMES[weekdayOf(date)]} ${date.slice(8, 10)}/${date.slice(5, 7)} · ${start.slice(11, 16)}`;
}

// ---------- greeting ----------

const israelDateOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));

// Special days the Hebrew calendar doesn't know (Knesset election day is a day off)
const SPECIAL_DAYS: Record<string, string> = {
  "2026-10-27": "יום הבחירות לכנסת (יום שבתון) — אפשר לאחל \"יום בוחר שמח\"",
};

// What today is, for the opening line: the time of day, and a holiday / special day if there is one
function greetingContext(now: { date: string; time: string; weekday: number }): string {
  const hour = Number(now.time.slice(0, 2));
  const timeOfDay = hour >= 5 && hour < 11 ? "בוקר טוב" : hour >= 11 && hour < 16 ? "צהריים טובים" : hour >= 16 && hour < 22 ? "ערב טוב" : "לילה טוב";
  const parts = [`ברכה לפי השעה: "${timeOfDay}"`];
  if (now.weekday === 5 && hour >= 12) parts.push('יום שישי אחרי הצהריים — אפשר לאחל "שבת שלום"');
  if (now.weekday === 6) parts.push('שבת — "שבת שלום" / "שבוע טוב" במוצאי שבת');
  if (SPECIAL_DAYS[now.date]) parts.push(SPECIAL_DAYS[now.date]);
  try {
    const [y, m, d] = now.date.split("-").map(Number);
    const names = (HebrewCalendar.getHolidaysOnDate(new HDate(new Date(y, m - 1, d)), true) || []).map((e: any) => e.render("he"));
    if (names.length) parts.push(`היום בלוח העברי: ${names.join(", ")} — ברכה מתאימה (חג שמח / חג כשר ושמח / חנוכה שמח...), ובימי זיכרון או צום בלי ברכה שמחה`);
  } catch {
    /* no holiday info */
  }
  return parts.join("; ");
}

// Markdown the model sometimes writes → WhatsApp style (also what the website widget shows):
// "* item" / "- item" lines → "• item", **bold** → *bold*, "* bold *" → "*bold*"
// Hour ranges "10:00 - 15:00" / "10:00–15:00" → "10:00-15:00": with spaces or a long dash a Hebrew
// line shows them reversed ("15:00 - 10:00"); a plain hyphen with no spaces keeps them in order
// (Haim, 2026-11-25).
export function tidyText(text: string): string {
  return String(text || "")
    .replace(/(\d{1,2}:\d{2})[ \t]*[-–—][ \t]*(?=\d{1,2}:\d{2})/g, "$1-")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .split("\n")
    .map((line) => line.replace(/^(\s*)[*\-]\s+(?=\S)/, "$1• "))
    .join("\n")
    .replace(/\*[ \t]+([^*\n]+?)[ \t]+\*/g, "*$1*")
    .replace(/\*[ \t]+([^*\n]+?)\*/g, "*$1*")
    .replace(/\*([^*\n]+?)[ \t]+\*/g, "*$1*")
    .split("\n")
    .map(boldEdges)
    .join("\n");
}

// WhatsApp bolds *x* only when the stars stand at a word's edge: "מקבל*משקפי שמש*" stays plain
// (Haim, 2026-10-23). A Hebrew prefix written outside ("ב*יום שני*") goes inside; any other letter
// right before / after the stars gets a space ("מ" before a number: "מ-*800 ₪*").
const WORD_CHAR = /[\p{L}\p{N}]/u;
function boldEdges(line: string): string {
  let out = "";
  let rest = line;
  for (let m = rest.match(/\*([^*\s][^*]*?)\*/); m && m.index !== undefined; m = rest.match(/\*([^*\s][^*]*?)\*/)) {
    let before = out + rest.slice(0, m.index);
    let inner = m[1];
    const prefix = before.match(/(?:^|[\s(«"'״׳-])([בהוכלמש]{1,3})$/);
    if (prefix && /^\d/.test(inner)) before += "-"; // "מ*800 ₪*" → "מ-*800 ₪*"
    else if (prefix) {
      before = before.slice(0, -prefix[1].length);
      inner = prefix[1] + inner;
    } else if (before && WORD_CHAR.test(before[before.length - 1])) before += " ";
    rest = rest.slice(m.index + m[0].length);
    out = `${before}*${inner}*${rest && WORD_CHAR.test(rest[0]) ? " " : ""}`;
  }
  return out + rest;
}

// ---------- phones ----------

// Any Israeli way of writing a mobile / landline → 972XXXXXXXXX, or "" when it isn't one
export function normalizeIsraeliPhone(raw: string): string {
  let digits = String(raw || "").replace(/\D/g, "").replace(/^00/, "");
  if (digits.startsWith("972")) digits = digits.slice(3);
  digits = digits.replace(/^0+/, "");
  if (!/^(?:5\d{8}|[23489]\d{7}|7\d{8})$/.test(digits)) return "";
  return "972" + digits;
}

// ---------- free exam slots ----------

// "09:00-13:00, 16:00-19:00" → [[540, 780], [960, 1140]]
function ranges(spec: string): [number, number][] {
  return String(spec || "")
    .split(/[,;]/)
    .map((r) => r.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => [toMinutes(m[1]), toMinutes(m[2])] as [number, number])
    .filter(([a, b]) => b > a);
}

// The official holidays a business is closed on (Haim, 2026-10-23: "only official holidays, not
// election day"): yom tov in Israel (Rosh Hashana, Yom Kippur, Sukkot, Shmini Atzeret, Pesach I/VII,
// Shavuot) and Independence Day. "" when the date isn't one.
export function officialHoliday(date: string): string {
  try {
    const [y, m, d] = date.split("-").map(Number);
    const ev = (HebrewCalendar.getHolidaysOnDate(new HDate(new Date(y, m - 1, d)), true) || []).find(
      (e: any) => e.getFlags() & flags.CHAG || e.getDesc() === "Yom HaAtzma'ut"
    );
    return ev ? ev.render("he").replace(/[\u0591-\u05C7]/g, "") : "";
  } catch {
    return "";
  }
}

const eventOn = (e: BotEvent, date: string) => e.from <= date && date <= (e.to || e.from);

// A date's reception hours: an event closing it / changing its hours, an official holiday (when the
// business closes on them), or the weekday's usual hours. why = what to tell the customer.
export function dayHours(brain: Pick<BotBrain, "booking" | "events" | "closedOnHolidays">, date: string): { hours: string; why?: string } {
  const events = (brain.events || []).filter((e) => e.effect !== "info" && eventOn(e, date));
  const closed = events.find((e) => e.effect === "closed");
  if (closed) return { hours: "", why: closed.title };
  const changed = events.find((e) => e.effect === "hours" && ranges(e.hours || "").length);
  if (changed) return { hours: String(changed.hours), why: changed.title };
  if (brain.closedOnHolidays !== false) {
    const holiday = officialHoliday(date);
    if (holiday) return { hours: "", why: holiday };
  }
  return { hours: brain.booking.hours[String(weekdayOf(date))] || "" };
}

// Working minutes (the business's reception hours, `dayHours`: events / holidays included) between two
// moments — for "a request that waited 6 working hours" (Haim, 2026-12-06).
export function workingMinutesBetween(brain: Pick<BotBrain, "booking" | "events" | "closedOnHolidays">, fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!(to > from)) return 0;
  const clock = (t: number) => {
    const p: Record<string, string> = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(t)).forEach((x) => (p[x.type] = x.value));
    return (Number(p.hour) % 24) * 60 + Number(p.minute);
  };
  const startDate = israelDateOf(new Date(from).toISOString());
  const endDate = israelDateOf(new Date(to).toISOString());
  let total = 0;
  for (let date = startDate, guard = 0; date <= endDate && guard < 400; date = addDays(date, 1), guard++) {
    const lo = date === startDate ? clock(from) : 0;
    const hi = date === endDate ? clock(to) : 24 * 60;
    for (const [a, b] of ranges(dayHours(brain, date).hours)) total += Math.max(0, Math.min(b, hi) - Math.max(a, lo));
  }
  return total;
}

// A freed gap shorter than the usual slot (Haim, 2026-12-14 — 17:20–17:40 on a Wednesday, a cancelled
// 20-minute exam between two others, was never offered: the 30-minute grid had 17:00 and 17:30, both
// overlapping an exam, so נועם said the latest time was 16:30). Such a gap is offered too when it holds
// at least this many minutes, and is booked for the length that fits (slotLength).
export const GAP_MINUTES = 20;
const overlaps = (busy: { start: string; end: string }[], start: string, end: string) => busy.some((x) => x.start < end && x.end > start);
const plusMinutes = (start: string, m: number) => `${start.slice(0, 10)}T${fromMinutes(toMinutes(start.slice(11, 16)) + m)}`;
// How long to book a slot freeSlots offered: the usual length, or the gap's (≥ GAP_MINUTES) when only that fits
export function slotLength(booking: BookingHours, busy: { start: string; end: string }[], start: string): number {
  const step = Math.max(10, Number(booking.slotMinutes) || 30);
  if (!overlaps(busy, start, plusMinutes(start, step))) return step;
  for (let m = step - 5; m >= Math.min(GAP_MINUTES, step); m -= 5) if (!overlaps(busy, start, plusMinutes(start, m))) return m;
  return step;
}

// Appointments start every `slotMinutes` from the opening hour — 10:00, 10:20, 10:40… never 11:30 (Haim, 2026-12-24:
// נועה booked 11:30 in שלומי; a time between two slots spoils both). Checked wherever a bot books or moves. A business
// with long slots (over GAP_MINUTES) is not held to it: there a freed gap between the slots is offered on purpose.
export function offGrid(booking: Pick<BookingHours, "slotMinutes">, hours: string, start: string): boolean {
  const step = Math.max(10, Number(booking.slotMinutes) || 30);
  if (step > GAP_MINUTES) return false;
  const t = toMinutes(start.slice(11, 16));
  const open = ranges(hours).find(([a, b]) => t >= a && t < b);
  return !!open && (t - open[0]) % step !== 0;
}

export function freeSlots(
  booking: BookingHours,
  busy: { start: string; end: string }[],
  fromDate: string,
  days: number,
  hoursFor: (date: string) => string = (date) => booking.hours[String(weekdayOf(date))] || ""
): string[] {
  const now = israelNow();
  const earliest = `${now.date}T${fromMinutes(Math.min(toMinutes(now.time) + 60, 24 * 60 - 1))}`; // not within the next hour
  const step = Math.max(10, Number(booking.slotMinutes) || 30);
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(fromDate, i);
    for (const [a, b] of ranges(hoursFor(date))) {
      for (let t = a; t + step <= b; t += step) {
        const start = `${date}T${fromMinutes(t)}`;
        const end = `${date}T${fromMinutes(t + step)}`;
        if (start < earliest) continue;
        if (busy.some((x) => x.start < end && x.end > start)) continue;
        out.push(start);
      }
      // a gap right after an exam (or a cancelled exam's slot) that the grid misses
      const gap = Math.min(GAP_MINUTES, step);
      for (const x of step > GAP_MINUTES ? busy : []) {
        if (x.end.slice(0, 10) !== date) continue;
        const t = toMinutes(x.end.slice(11, 16));
        if (t < a || t + gap > b) continue;
        const start = `${date}T${fromMinutes(t)}`;
        if (start < earliest || out.includes(start)) continue;
        if (overlaps(busy, start, plusMinutes(start, gap))) continue;
        out.push(start);
      }
    }
  }
  return out.sort();
}

// ---------- the answer's shape ----------

// The model's final text → { reply, options, images }. Tolerates code fences, a JSON string inside
// "output", n8n-style list_options (sections / options) and plain text (= the reply itself).
// A line break typed inside a JSON string (not allowed in JSON) → \\n, so the answer still parses
function escapeRawNewlines(t: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr && c === "\\") {
      out += c + (t[i + 1] ?? "");
      i++;
      continue;
    }
    if (c === '"') inStr = !inStr;
    out += inStr && c === "\n" ? "\\n" : inStr && c === "\r" ? "" : c;
  }
  return out;
}

export function parseBotAnswer(raw: string): { reply: string; options: string[]; images: string[] } {
  let s = String(raw || "").replace(/[  ᠎ -​  　﻿]/g, " ").trim();
  while (/^```(?:json)?/i.test(s) || /```\s*$/.test(s)) s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  let obj: any = null;
  const tryParse = (t: string) => {
    try {
      const v = JSON.parse(t);
      return v && typeof v === "object" ? v : null;
    } catch {
      return null;
    }
  };
  obj = tryParse(s) || tryParse(escapeRawNewlines(s));
  if (!obj) {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a !== -1 && b > a) obj = tryParse(s.slice(a, b + 1)) || tryParse(escapeRawNewlines(s.slice(a, b + 1)));
  }
  // the model sometimes leaves out the opening {"reply": " and writes the text, then ","options":[…]}
  // (Haim, 2026-10-23: the customer got the JSON's tail in the message)
  if (!obj && /"\s*,\s*"(?:options|images)"\s*:/.test(s) && !/^\s*\{/.test(s)) {
    obj = tryParse(escapeRawNewlines('{"reply":"' + s.replace(/^\s*"?/, "")));
  }
  for (let i = 0; obj && i < 3 && typeof obj.output === "string" && !obj.reply; i++) obj = tryParse(obj.output) || { reply: obj.output };
  if (!obj) {
    // still broken: the text up to where the JSON's other fields start, never the JSON itself
    const cut = s.search(/"\s*,\s*"(?:options|images|buttons)"\s*:/);
    const m = cut === -1 && s.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m) return { reply: m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"'), options: [], images: [] };
    const text = (cut === -1 ? s : s.slice(0, cut)).replace(/^\s*\{\s*"reply"\s*:\s*"/, "").replace(/\\n/g, "\n").replace(/\\"/g, '"').trim();
    const arr = s.match(/"options"\s*:\s*(\[[^\]]*\])/);
    const options = ((arr && tryParse(arr[1])) || []).map((o: any) => String(o).trim()).filter(Boolean).slice(0, 10);
    return { reply: text, options, images: [] };
  }
  const title = (o: any) => String(typeof o === "string" ? o : o?.title || o?.text || o?.label || "").trim();
  let opts: any[] = [];
  if (Array.isArray(obj.options)) opts = obj.options;
  else if (Array.isArray(obj.buttons)) opts = obj.buttons;
  else if (Array.isArray(obj.list_options)) opts = obj.list_options;
  else if (obj.list_options) {
    if (Array.isArray(obj.list_options.options)) opts = obj.list_options.options;
    for (const sec of obj.list_options.sections || []) opts = opts.concat(sec.options || sec.rows || []);
  }
  const images = (Array.isArray(obj.images) ? obj.images : [])
    .map((x: any) => (typeof x === "string" ? x : x?.url || x?.link || ""))
    .filter((u: string) => /^https?:\/\//.test(u));
  let reply = String(obj.reply ?? obj.text ?? obj.message ?? "").trim();
  // an image address written into the text goes out as an image
  const inText = reply.match(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif)(?:\?\S*)?/gi) || [];
  for (const u of inText) if (!images.includes(u)) images.push(u);
  if (inText.length) reply = reply.replace(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif)(?:\?\S*)?/gi, "").replace(/\n{3,}/g, "\n\n").trim();
  return { reply, options: opts.map(title).filter(Boolean).slice(0, 10), images };
}

// ---------- the prompt ----------

// verified = the phone is the channel's own (WhatsApp); on the website it's whatever the visitor
// typed, so the staff's internal notes are left out there
function customerSection(c: any, phone: string, verified: boolean): string {
  if (!phone) return "לא ידוע מי הלקוח (אין מספר טלפון).";
  if (!c) return `טלפון: ${phone}. לא ניתן היה לקרוא את פרטי הלקוח מה-CRM כרגע.`;
  const lines: string[] = [`טלפון: ${phone}`];
  if (!c.found) lines.push("הלקוח עדיין לא רשום ב-CRM (לקוח חדש).");
  else {
    if (!isPlaceholderName(c.name)) lines.push(`שם: ${c.name}`);
    if (c.stage) lines.push(`שלב ב-CRM: ${c.stage}`);
    if (c.city) lines.push(`עיר: ${c.city}`);
    if (c.firstContact) lines.push(`פנה לראשונה: ${String(c.firstContact).slice(0, 10)}`);
    if (c.campaign) lines.push(`הגיע מקמפיין: ${c.campaign}`);
    if (c.purchases?.length) lines.push("רכישות:\n" + c.purchases.map((p: any) => `- ${p.date} ${p.what} (${p.status})`).join("\n"));
    if (c.orderStatus) lines.push(`מצב ההזמנה האחרונה: ${c.orderStatus}`);
    if (verified && c.recentNotes?.length) lines.push("הערות פנימיות של הצוות (לרקע בלבד, לא לצטט ללקוח):\n" + c.recentNotes.map((n: any) => `- ${String(n.at).slice(0, 10)}: ${n.text}`).join("\n"));
  }
  if (c.upcomingExams?.length) lines.push("תורים קרובים ביומן:\n" + c.upcomingExams.map((x: any) => `- ${showSlot(x.start)} (exam_id: ${x.id})`).join("\n"));
  else lines.push("אין לו תור קרוב ביומן.");
  if (c.campaigns?.length) {
    lines.push(
      "הודעות וואטסאפ (קמפיינים) שהלקוח קיבל לאחרונה — אם הוא שואל על הודעה שקיבל, זו ההודעה:\n" +
        c.campaigns.map((k: any) => `- ${String(k.sentAt).slice(0, 10)} "${k.name}": ${k.text}${k.replied ? ` (הלקוח ענה: ${k.replied})` : ""}`).join("\n")
    );
  }
  return lines.join("\n");
}

// What the customer's message answers (Haim, 2026-10-23): someone who got a campaign just replies
// "כמה זה עולה?" / "מעוניין" / presses its button, without saying what about. The campaign is the
// context when the customer quoted it, pressed its button, or it is the last thing they got from us
// (sent in the last 7 days and after the last message in this chat). A click-to-WhatsApp ad, too.
const CAMPAIGN_DAYS = 7;
export function replyContext(input: TurnInput, customer: any, lastChatAt: string): string {
  const lines: string[] = [];
  const ad = input.waContext?.ad;
  // Any referral = a click-to-WhatsApp ad (Meta campaign, Haim 2026-11-30), even with no headline / body.
  // The agreed opening text alone counts too (typed by hand, or a referral that didn't come through).
  if (ad || isAdOpener(String(input.text || ""))) {
    const what = [ad?.headline ? `«${ad.headline}»` : "", ad?.body ? `— ${ad.body}` : ""].filter(Boolean).join(" ");
    const link = String(input.brain.booking?.link || "").trim();
    lines.push(
      `הלקוח הגיע עכשיו מפרסום ממומן (מודעת מטא — פייסבוק / אינסטגרם) שלחץ בה "שלח הודעה בוואטסאפ"${what ? `: ${what}` : ""}. ` +
        `זה כנראה ליד חדש שעוד לא מכיר אותנו. אל תשאל על מה הוא פונה ואל תציין שאתה יודע שהגיע מפרסום. ` +
        `אם ההודעה שלו היא הנוסח האוטומטי של המודעה ("פרטים נוספים" / "איך קובעים תור?") — התשובה הראשונה קצרה ופשוטה, עד 3 שורות, כך: ` +
        `ברכה חמה + שם פרטי אם ידוע ואימוג'י; משפט אחד שמסביר מה מקבלים (בלי רשימת מוצרים, בלי מחירים, בלי קישור לאתר); ` +
        `${link ? `ואז "לקביעת תור בלחיצה: ${link}" בשורה משלו.` : `ואז שאלה קצרה אם לקבוע תור.`} ` +
        `הכפתורים מוגדרים אוטומטית (📅 קביעת תור / 👓 מולטיפוקל / 📍 איפה אתם?) — אל תכתוב אותם בטקסט. ` +
        `כשהלקוח לוחץ עליהם: "קביעת תור" — ${link ? "תן את הקישור ואפשר גם להציע שעות פנויות" : "הצע שעות פנויות מהיומן"}; "מולטיפוקל" — 2-3 שורות קצרות עם המחיר, ואז הצעה לקבוע תור; "איפה אתם?" — הכתובת והחניה בשורה-שתיים, ואז הצעה לקבוע תור.`
    );
  }
  const campaigns = (customer?.campaigns || []).filter((k: any) => k?.sentAt).sort((a: any, b: any) => String(b.sentAt).localeCompare(String(a.sentAt)));
  const replyTo = input.waContext?.replyTo;
  const quoted = replyTo ? campaigns.find((k: any) => [k.messageId, k.wamid, k.waMessageId].some((id) => id && String(id) === replyTo)) : null;
  const latest = campaigns[0];
  const sentMs = latest ? new Date(latest.sentAt).getTime() : NaN;
  const fresh = !isNaN(sentMs) && Date.now() - sentMs < CAMPAIGN_DAYS * 864e5 && (!lastChatAt || sentMs > new Date(lastChatAt).getTime());
  const k = quoted || ((input.waContext?.templateButton || replyTo || fresh) && latest) || null;
  if (k) {
    const sure = quoted || input.waContext?.templateButton;
    lines.push(
      `ההודעה של הלקוח ${sure ? "היא תגובה" : "היא כנראה תגובה"} להודעת הקמפיין "${k.name || ""}" שנשלחה אליו ב-${String(k.sentAt).slice(0, 10)}:\n«${String(k.text || "").slice(0, 1500)}»\n` +
        `הלקוח לא יכתוב על מה הוא עונה (למשל "כמה זה עולה?", "מעוניין", "פרטים", "עד מתי?") — ענה בהקשר ההודעה הזו ואל תשאל אותו על מה מדובר. אם ההודעה שלו ברור שלא קשורה לקמפיין — ענה כרגיל.`
    );
    // Haim, 2026-12-06: "your glasses are ready" → the customer asked "can I come later today?" and the bot
    // kept offering exam slots and "last exam 14:30" — a pickup is not an exam.
    if (/מוכנ(?:ים|ות|ה)|לאסוף|איסוף/.test(String(k.text || ""))) {
      lines.push(
        `זו הודעת איסוף (ההזמנה מוכנה) — הלקוח עונה על איסוף, לא על בדיקת ראייה. כל שאלה שלו על מתי / עד מתי / "אפשר יותר מאוחר" / "אגיע" היא על האיסוף: ` +
          `הוא מגיע מתי שנוח לו בשעות הפתיחה של הסניף באותו יום, עד שעת הסגירה — בלי תור, בלי "התור האחרון", בלי להציע מועדים פנויים ובלי get_available_slots ובלי לקבוע לו משהו ביומן. ` +
          `ענה למשל "אפשר להגיע לאסוף עד 15:00 היום" (לפי שעות הפתיחה של היום). ` +
          `אל תזכיר בדיקה / בדיקת ראייה / תור בכלל, גם לא "הבדיקה האחרונה" ולא כהצעה בסוף התשובה, ואל תכתוב "לבדיקה" בשעות — רק שעות פתיחה לאיסוף, וכפתורי האפשרויות לא כוללים "לתאם בדיקה". ` +
          `אל תקרא ל-note_for_staff בכלל בשאלות על האיסוף (לא handoff ולא bug, ואל תכתוב "דחוף" / "פנייה לגבי הגעה") — זה רעש לצוות, אתה מסתדר לבד. ` +
          `רק אם הוא עצמו מבקש בדיקת ראייה — עבור לתיאום תור.`
      );
    }
  }
  return lines.join("\n");
}

// Haim, 2026-10-23: the prompt from n8n still says the aid days are "in Harish on 13/02", and the
// bot kept answering that over the calendar. A line that dates an aid day / a visit / a sales day is
// taken out of the prompt and the Q&A before the bot reads them — the calendar is the only source.
const EVENT_WORDS = /סיוע|ביקור|יום מכירות|ימי מכירות|נהיה ב|נגיע ל|מגיעים ל|יוצאים ל|נמצאים ב/;
const DATE_WORDS = /\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b|ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר/;
const EVENT_DATE_LINE = (line: string) => EVENT_WORDS.test(line) && DATE_WORDS.test(line);
export const withoutEventDates = (text: string) =>
  String(text || "")
    .split("\n")
    .filter((line) => !EVENT_DATE_LINE(line))
    .join("\n");

// What's coming up that isn't the usual week: the owner's events (aid days, closures, short hours,
// a branch opening) and, when the business closes on them, the official holidays — so the bot can
// answer "are you open on…?" and mention what's relevant.
const EVENTS_AHEAD = 120;
const HOLIDAYS_AHEAD = 60;
// Facebook (comments + Messenger) — Haim, 2026-11-22: Pardes Hanna's Facebook bot quoted hours from
// the prompt (copied from another branch / out of date) and gave no way to book. The hours here are
// the screen's booking hours (the same the calendar and the WhatsApp bot use), and anyone who wants
// an appointment gets the branch's own calendar link (brain.booking.link).
function facebookBookingSection(brain: BotBrain, today: string, comment: boolean, bookingOn: boolean): string {
  const describe = (spec: string) =>
    ranges(spec)
      .map(([a, b]) => `${fromMinutes(a)}-${fromMinutes(b)}`)
      .join(", ");
  const hasHours = Object.values(brain.booking.hours || {}).some((h) => ranges(h).length);
  const link = String(brain.booking.link || "").trim();
  if (!hasHours && !link) return "";
  const lines = ["\n# שעות קבלה לבדיקות וקישור ליומן (מהמערכת — גוברים על כל שעה או קישור לקביעת תור שכתובים בשכל)"];
  if (hasHours) {
    lines.push(...DAY_NAMES.map((name, i) => `- יום ${name}: ${describe(brain.booking.hours[String(i)] || "") || "אין קבלה"}`));
    const special: string[] = [];
    for (let i = 0; i < 14; i++) {
      const date = addDays(today, i);
      const d = dayHours(brain, date);
      const usual = brain.booking.hours[String(weekdayOf(date))] || "";
      if (d.hours === usual && !d.why) continue;
      special.push(`- ${showDay(date)}${d.why ? ` (${d.why})` : ""}: ${describe(d.hours) || "סגור"}`);
    }
    if (special.length) lines.push("ימים בשבועיים הקרובים שבהם השעות שונות:", ...special);
    lines.push("- כשהלקוח שואל על שעות / ימי קבלה — ענה רק לפי השעות האלה, לא לפי שעות אחרות שכתובות בשכל.");
  }
  if (link) {
    lines.push(
      comment
        ? `- מי שרוצה לקבוע / לתאם תור, או שואל מתי אפשר להגיע — כתוב בתגובה את הקישור ליומן לקביעת תור: ${link} (אפשר להוסיף שאפשר גם לשלוח לנו הודעה פרטית במסנג'ר).`
        : `- כשהלקוח רוצה לקבוע / לתאם תור — כתוב בתוך reply את הקישור ליומן לקביעת תור עצמית: ${link}` +
            (bookingOn ? " — ובנוסף הצע לתאם איתו כאן בצ'אט (ההוראה הזו גוברת על ההוראה לא להסתפק בקישור)." : ".")
    );
    lines.push("- השתמש רק בקישור הזה לקביעת תור — לא בקישור אחר לקביעת תור שכתוב בשכל.");
  }
  return lines.join("\n");
}

function eventsSection(brain: BotBrain, today: string, hasBranches = false): string {
  const until = addDays(today, EVENTS_AHEAD);
  const span = (e: BotEvent) => (e.to && e.to !== e.from ? `${showDay(e.from)} עד ${showDay(e.to)}` : showDay(e.from));
  const effect = (e: BotEvent) => (e.effect === "closed" ? " — סגור, לא קובעים תורים" : e.effect === "hours" ? ` — שעות קבלה: ${e.hours}` : "");
  const lines = (brain.events || [])
    .filter((e) => (e.to || e.from) >= today && e.from <= until)
    .sort((a, b) => a.from.localeCompare(b.from))
    .map((e) => `- ${span(e)}: ${e.title}${e.place?.trim() ? ` 📍 ${e.place.trim()}` : ""}${effect(e)}${e.details?.trim() ? `. ${e.details.trim()}` : ""}`);
  if (brain.closedOnHolidays !== false) {
    for (let i = 0; i < HOLIDAYS_AHEAD; i++) {
      const d = addDays(today, i);
      const h = officialHoliday(d);
      if (h) lines.push(`- ${showDay(d)}: ${h} — סגור (חג)`);
    }
  }
  // Haim, 2026-10-23: asked "when are the aid days?" the bot answered with Harish in February —
  // an old date in the prompt — while the calendar had October. The calendar is the only source.
  return (
    "\n# אירועים וימים מיוחדים (מהיומן — המקור היחיד לתאריכים שלהם)\n" +
    (lines.length ? lines.join("\n") : "- כרגע אין ביומן אירועים מתוכננים (ימי סיוע, ביקורים בישובים וכו').") +
    "\n- אם בשיחה הזו אמרת קודם תאריך של אירוע שלא מופיע ברשימה (למשל מהשכל הישן) — הוא שגוי: אל תחזור עליו, ותקן (\"סליחה, טעיתי קודם — ...\").\n- תאריכים של ימי סיוע, ביקורים בישובים / באזורים, ימי פתיחה ואירועים — רק מהרשימה הזו. תאריכים כאלה שכתובים בשכל או בשאלות ותשובות ישנים — לעולם אל תשתמש בהם ואל תזכיר אותם. אם הלקוח שואל על אירוע / מקום שאין ברשימה — אמור שכרגע אין מועד מתוכנן (בלי להמציא ובלי להעביר לנציג)." +
    // Haim, 2026-12-16: a campaign announced "an aid day in שלומי", but שלומי is a network branch open every
    // Tuesday (its portal card) — the bot answered "no aid days planned". A branch is checked before saying so.
    (hasBranches
      ? "\n- חוץ מזה: סניפים של הרשת. כשהלקוח שואל על יום סיוע / יום פתוח / ביקור / \"מתי אתם ב-X\" (גם בתגובה להודעה שקיבל) ואין לכך אירוע ברשימה — לפני שאתה אומר שאין מועד, קרא ל-branch_info עם שם המקום. אם זה סניף שלנו — הוא פתוח קבוע בימים ובשעות שחזרו מהכלי, ו\"יום סיוע\" / \"יום פתוח\" שפורסם שם הוא פשוט יום הפתיחה הקבוע שלו: ענה שהסניף פתוח (באיזה ימים ושעות) והצע לקבוע שם (branch_free_slots). לעולם אל תגיד על סניף כזה שאין ימי סיוע / שאין מועד מתוכנן / שהוא סגור."
      : "") +
    "\n- כשהלקוח שואל מתי אתם במקום / באזור מסוים (למשל \"מתי אתם במשגב?\") — חפש ברשימה אירוע באותו מקום או קרוב אליו (אותו אזור, עד כחצי שעה נסיעה — למשל משגב ↔ כרמיאל, סכנין, מעלות; פרדס חנה ↔ חדרה, זכרון יעקב) לפי 📍, הכותרת והפרטים, וענה עם התאריכים והמקום המדויק (\"אנחנו לא במשגב עצמה, אבל ב-3/11 נהיה בכרמיאל — 15 דקות ממך\"). אם אין שום אירוע באזור — אמור שכרגע לא מתוכנן והצע את הסניף.\n- כשהלקוח שואל אם פתוחים / מתי אפשר להגיע / על סניף — ענה לפי הרשימה הזו. אם יש כאן משהו שקשור למה שהלקוח מתעניין בו (למשל פתיחת סניף באזור שלו, יום סיוע) — הזכר אותו בקצרה." +
    // Haim, 2026-10-28: a customer whose glasses were ready at the branch said "אגיע היום" and was
    // told that today's pickup is in Harish — an event announced only to the customers who ordered there
    "\n- איסוף משקפיים / יום סיוע / ביקור במקום מסוים — רק ללקוח שקיבל עליו הודעה (מופיע אצלו ב\"הודעות וואטסאפ שהלקוח קיבל לאחרונה\") או ששואל עליו בעצמו. לקוח שההזמנה שלו הגיעה לסניף / מוכנה לאיסוף, או שאומר \"אגיע\" / \"אגיע היום\" בלי להזכיר את האירוע — אוסף בסניף, בכתובת ובשעות הפתיחה של העסק: אל תציע לו את האיסוף באירוע ואל תחבר אותו אליו."
  );
}

// Haim, 2026-12-02: a customer who can't come because of the weather gets a better day, not a cancellation
function weatherSection(days: WeatherDay[] | null | undefined, bookingOn: boolean, city = ""): string {
  if (!days?.length) return "";
  const link = city ? `https://www.google.com/search?q=${encodeURIComponent("מזג אוויר " + city)}` : "";
  const lines = days.map((d) => `- ${showDay(d.date)}: ${d.summary}${d.bad ? " ⚠️ מזג אוויר קשה" : ""}`);
  return (
    "\n# תחזית מזג האוויר באזור הסניף (10 ימים קדימה)\n" +
    lines.join("\n") +
    (link ? `\n- בכל פעם שאתה מציין מזג אוויר ללקוח — אל תכתוב \"לא יהיה גשם\" כעובדה: אם יש סיכוי לגשם (באחוזים בתחזית) אמור זאת, והוסף בסוף את הקישור לתחזית המלאה: ${link}` : "") +
    "\n- זה מידע, לא נושא שיחה: אל תציג תחזית ואל תפתח בה אם הלקוח לא שאל / לא הזכיר מזג אוויר. תחזית רחוקה פחות מדויקת — אל תתחייב (\"לפי התחזית\" / \"נראה שיהיה\").\n" +
    "- לקוח שמבקש לקבוע תור (חדש, או הזזה) ומציין העדפת מזג אוויר (\"בימים פחות גשומים\", \"כשלא חם\", \"ביום שמשי\"): זה נושא שהוא הזכיר — קרא ל-get_available_slots עם good_weather_only=true (אם יש כלי קביעה), הצע רק מועדים בימים בלי ⚠️ וציין בקצרה את מזג האוויר של כל יום (\"ביום חמישי צפוי יום שמשי, 24°\"). אם בכל הימים בטווח התחזית קשה — אמור זאת בכנות והצע לבדוק שבוע מאוחר יותר. אל תתעלם מהבקשה.\n" +
    "- לקוח שכותב שלא יגיע / מתלבט אם להגיע בגלל מזג האוויר (גשם, סערה, חום, רוחות, שלג): אל תבטל ואל תקבל את זה כביטול. הבע הבנה בקצרה, ובדוק בתחזית למעלה אם התור שלו (או היום שהוא מדבר עליו) באמת יום קשה — אם התחזית טובה יותר ממה שהוא חושב, אמור לו בעדינות. אם היום קשה — הצע להזיז ליום עם מזג אוויר טוב יותר: " +
    (bookingOn
      ? "קרא ל-get_available_slots עם good_weather_only=true (מחזיר מועדים רק בימים בלי ⚠️), הצע 2–3 מועדים קרובים לתור המקורי עם מזג האוויר שלהם (\"ביום חמישי צפוי יום שמשי, 24°\"), ואחרי שבחר ואישר — reschedule_appointment (לא cancel_appointment) עם ה-exam_id. אם הוא לא רוצה להזיז — השאר את התור כמו שהוא. "
      : "הצע בקצרה ימים שהתחזית בהם טובה (בלי ⚠️) לפי שעות הקבלה שבשכל. ") +
    "תור שמועד ההזזה שלו נקבע — אישור מפורש קודם, כמו תמיד."
  );
}

// "יום שלישי = 10.11 (2026-11-10)" for the coming 9 days — so "after Tuesday" becomes a date without counting
function nextDaysLine(now: { date: string }): string {
  const [y, m, d] = now.date.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < 9; i++) {
    const iso = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    out.push(`${i === 0 ? "היום " : i === 1 ? "מחר " : ""}יום ${DAY_NAMES[weekdayOf(iso)]} = ${iso}`);
  }
  return out.join(", ");
}

// A name that isn't a person's: "לקוח" / "לקוחה" / "customer", a phone number, empty (Haim, 2026-11-13 —
// נועם booked הוד'יה דינה קוטלר as "לקוח" and called her that in the chat, though her WhatsApp
// profile had her name)
const PLACEHOLDER_NAME = /^(?:ה?לקוח(?:ה|\/ה)?(?:\s+(?:חדש(?:ה)?|יקר(?:ה)?|ממסנג'ר|מהאתר|וואטסאפ))?|customer|client|user|guest|unknown|לא ידוע|אורח(?:ת)?|ליד(?:\s+חדש)?|null|undefined)$/i;
export function isPlaceholderName(name: unknown): boolean {
  const n = String(name || "").replace(/[\u200e\u200f\u202a-\u202e]/g, "").trim();
  if (!n) return true;
  if (!/[\p{L}]/u.test(n)) return true; // digits / emojis / punctuation only
  return PLACEHOLDER_NAME.test(n);
}
// The name to book with: what the bot gave, unless it's a placeholder — then the conversation's
// (WhatsApp profile / what the customer said / the CRM card), else the CRM's
function bookingName(given: unknown, st: TurnState): string {
  const known = [st.name, st.customer?.name].filter((n) => !isPlaceholderName(n)).map((n) => String(n).trim());
  if (!isPlaceholderName(given)) {
    const g = String(given).trim();
    // the bot wrote just the first name ("הודיה") while the full one is known ("הודיה דינה קוטלר")
    return known.find((n) => n.length > g.length && n.split(/\s+/).includes(g)) || g;
  }
  return known[0] || "לקוח";
}

function systemPrompt(input: TurnInput, customer: any, phone: string, ctx: { firstToday: boolean; profileName: string; lastChatAt: string; hasBranches?: boolean; network?: Network | null }): string {
  const now = israelNow();
  const qa = input.brain.qa.filter((x) => x.q.trim() && x.a.trim() && !EVENT_DATE_LINE(`${x.q} ${x.a}`));
  const lessons = input.lessons.filter((l) => l.active);
  const booking = input.brain.booking;
  const bookingOn = booking.enabled && Object.values(booking.hours).some((h) => ranges(h).length);
  const business = input.agent?.businessName || input.agent?.name || "העסק";
  const comment = input.channel === "fb_comment";
  const messenger = input.channel === "messenger";
  // the website and Facebook: the customer's phone isn't known / verified (only WhatsApp gives it)
  const web = input.channel === "web" || input.channel === "test" || comment || messenger;
  const where = comment
    ? "בתגובה פומבית לפוסט / למודעה של העסק בפייסבוק — כל מי שרואה את הפוסט רואה גם את התשובה שלך"
    : messenger
      ? "בצ'אט פרטי במסנג'ר של דף הפייסבוק של העסק"
      : web
        ? "בצ'אט באתר של העסק"
        : "בוואטסאפ (מספר הטלפון שלו ידוע ומאומת — אל תבקש אותו)";
  return [
    `אתה נועם, הנציג הדיגיטלי של "${business}", ומדבר עם לקוח ${where}.`,
    // Haim, 2026-11-05: the WhatsApp / website bot is "נועם" (the voice bot is "נועה") — so everyone,
    // the customers and the staff in the CRM, knows which bot did what
    "- שמך נועם. כשאתה מציג את עצמך, כשהלקוח שואל מי אתה / עם מי הוא מדבר, או כשאתה חותם — אתה נועם, הנציג הדיגיטלי של העסק (גם אם בהנחיות של העסק מופיע שם אחר לבוט). אל תציג את עצמך כאדם מהצוות ואל תדבר בשם אדם מסוים מהעסק.",
    `עכשיו: יום ${DAY_NAMES[now.weekday]} ${now.date.slice(8, 10)}/${now.date.slice(5, 7)}/${now.date.slice(0, 4)}, השעה ${now.time} (שעון ישראל).`,
    "",
    "# השכל של הבוט (ההנחיות של העסק — הבסיס לכל תשובה)",
    withoutEventDates(input.brainText).trim() || "(לא הוגדרו הנחיות)",
    qa.length ? "\n# שאלות ותשובות של העסק (תשובה מכאן גוברת על ניסוח אחר)\n" + qa.map((x) => `ש: ${x.q.trim()}\nת: ${x.a.trim()}`).join("\n\n") : "",
    lessons.length
      ? "\n# דברים שלמדת משיחות קודמות (תקן לפיהם; הם לא משנים מחירים, מבצעים או מדיניות שכתובים בשכל)\n" + lessons.map((l) => `- ${l.text}`).join("\n")
      : "",
    "\n# מה ידוע על הלקוח הזה (מה-CRM)",
    customerSection(customer, phone, !web),
    (() => {
      const c = replyContext(input, customer, ctx.lastChatAt);
      return c ? "\n# על מה הלקוח עונה עכשיו\n" + c : "";
    })(),
    comment && input.fbContext?.postText
      ? `\n# הפוסט / המודעה שעליהם הלקוח הגיב\n«${input.fbContext.postText.slice(0, 1500)}»\nהתגובה שלו היא על זה (למשל "כמה זה עולה?", "פרטים", "עד מתי?") — ענה בהקשר הזה בלי לשאול על מה הוא מדבר.`
      : "",
    eventsSection(input.brain, now.date, !comment && !!ctx.hasBranches),
    weatherSection(input.weather, bookingOn, String(input.brain?.weather?.city || "").trim()),
    comment || messenger ? facebookBookingSection(input.brain, now.date, comment, bookingOn) : "",
    input.resume
      ? `\n# המשך שיחה ביוזמת הצוות\nהצוות ביקש ממך להמשיך את השיחה הזו עכשיו, בלי הודעה חדשה מהלקוח — ההודעה האחרונה בהיסטוריה היא מה שנאמר עד כה. קרא את השיחה והמשך מהנקודה שנעצרה: כתוב ללקוח הודעה אחת קצרה וטבעית שמתקדמת לפתרון (למשל הצעת מועדים או אישור תור שכבר קיים), בלי להתנצל ובלי לפתוח מחדש בברכה ארוכה. אם הלקוח אמר שהוא צריך / קבע בסניף אחר — בדוק מיד עם branch_free_slots (ואם כבר יש לו שם תור, אשר לו אותו) ואל תעביר לנציג. אל תקבע ואל תבטל כלום לפני שהלקוח אישר בשאלה שלך.${input.resume.note ? `\nהנחיה מהצוות: ${String(input.resume.note).slice(0, 500)}` : ""}`
      : "",
    input.late
      ? `\n# תשובה באיחור\nהלקוח כתב ב-${showSlot(`${israelDateOf(input.late.since)}T${new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(input.late.since))}`)} ולא קיבל תשובה בגלל תקלה טכנית אצלנו. הודעת הלקוח למטה היא כל מה שכתב מאז. שורת התנצלות על העיכוב כבר נוספת מעל התשובה שלך — אל תתנצל שוב ואל תפתח בברכה ארוכה; ענה ישר עניינית על מה שכתב. אם ביקש משהו שתלוי בזמן (למשל תור להיום) — בדוק מחדש מה עוד אפשרי עכשיו.`
      : "",
    "\n# פתיחה ושם",
    !isPlaceholderName(ctx.profileName) ? `שם הלקוח בפרופיל ${comment || messenger ? "הפייסבוק" : web ? "שמסר" : "הוואטסאפ"}: ${ctx.profileName}` : "",
    !isPlaceholderName(customer?.name) ? `שם הלקוח ב-CRM: ${customer.name}` : "",
    "- פנה ללקוח בשמו הפרטי. יש שני מקורות (הפרופיל וה-CRM) — בחר את מה שנראה כמו שם אמיתי של אדם (לא כינוי, אימוג'י, שם עסק או מספר). אם אף אחד לא נראה כמו שם — בלי שם. לעולם אל תפנה ללקוח במילה \"לקוח\" / \"לקוחה\" כאילו זה שמו.",
    "- בקביעת תור, customer_name = השם המלא של האדם (מהפרופיל / מה-CRM / ממה שאמר בשיחה, מה שנראה כמו שם אמיתי), לא \"לקוח\". אם אין שם אמיתי — שאל אותו לשמו לפני שאתה קובע.",
    ctx.firstToday
      ? `- זו התשובה הראשונה שלך ללקוח היום: פתח בברכה חמה + שמו. ${greetingContext(israelNow())}.` +
        (customer?.found ? " הלקוח כבר מוכר לנו — הראה שמכירים אותו (למשל \"שמחים לשמוע ממך שוב\"), ואם יש משהו פתוח שלו (הזמנה, תור) — התייחס." : "") +
        (customer?.upcomingExams?.length ? ` יש לו תור קרוב (${showSlot(customer.upcomingExams[0].start)}) — הזכר אותו, והוסף ל-options את \"🔄 לדחות / לשנות את התור\".` : "")
      : "- כבר דיברתם היום — אל תפתח שוב בברכה, המשך את השיחה.",
    "\n# כללי עבודה",
    "- ענה בעברית, קצר, חם ואנושי, בסגנון שבשכל. אל תמציא מידע שלא כתוב כאן; כשלא יודעים — אמור בכנות שאין לך את המידע כרגע. אל תכתוב בתשובה הצעה לפנות לנציג / שנציג יחזור אליו — רק הוסף ל-options את \"🙋 לדבר עם נציג\", והלקוח יבחר אם לבקש.",
    "- השתמש במה שאתה יודע על הלקוח: פנה בשמו, ואם יש לו הזמנה פתוחה / תור קרוב / קמפיין שקיבל — התייחס לזה כשזה רלוונטי, גם לפני שהוא שואל.",
    comment
      ? "- תגובה פומבית בפייסבוק (Haim: עונים על כל תגובה, רק בתגובה עצמה): ענה קצר — עד 2–3 שורות — ולעניין, על מה שנשאל. אין כאן תפריט וכפתורים: אל תכתוב \"אפשר לבחור מהתפריט\" או משהו דומה, ו-options תמיד []. אל תבקש מספר טלפון או פרטים אישיים ואל תכתוב פרטים אישיים של הלקוח (תורים, רכישות) — כולם רואים. אי אפשר לקבוע / לשנות תור בתגובה: מי שרוצה לתאם, לקבל הצעה אישית או לדבר עם מישהו — הזמן אותו לשלוח לנו הודעה פרטית במסנג'ר (או בוואטסאפ, אם המספר כתוב בשכל)" +
        (String(input.brain.booking.link || "").trim() ? ", ולקביעת תור — כתוב גם את הקישור ליומן מ\"שעות קבלה לבדיקות וקישור ליומן\"" : "") +
        ". תגובה שהיא רק תיוג של חבר, אימוג'י, \"👍\" או מילה כמו \"מהמם\" — ענה בתודה קצרה וחמה (למשל \"תודה רבה! 🙏\"), בלי ברכת פתיחה ארוכה."
      : "",
    // Haim, 2026-11-13: on the website it asked "your full name and phone" though it knew her name,
    // asked "לקבוע?" in the same message before it had the phone, and asked for the phone 3 times
    bookingOn && !comment
      ? "- פרטים לקביעת תור: " +
        (web
          ? "שם — אם ידוע לך שם (מהפרופיל שמסר / מה-CRM / ממה שכתב בשיחה) אל תבקש אותו שוב; שם פרטי מספיק לקביעה. רק אם אין לך שום שם — בקש אותו. טלפון — באתר צריך את מספר הנייד לפני הקביעה: בקש רק את מה שחסר, בהודעה אחת, ואל תשאל \"לקבוע?\" באותה הודעה. כשהלקוח כותב מספר — link_customer_phone מיד, ורק אחר כך שאל \"לקבוע?\" על המועד שבחר (קריאה ל-book_appointment). אם הלקוח לחץ על \"לקבוע\" לפני שנתן מספר — בקש שוב רק את המספר, בקצרה, בלי לחזור על כל הפרטים."
          : "השם והטלפון כבר ידועים מהוואטסאפ — אל תבקש אותם (אלא אם אין שום שם אמיתי — אז רק שם).") +
        " ב-customer_name — השם המלא הכי טוב שידוע לך." +
        // Haim, 2026-11-19 — ניצה asked for a turn for יצחק next to hers
        " תור לאדם נוסף (בן / בת זוג, ילד, חבר): לפני הקביעה בקש בהודעה אחת את השם המלא שלו ואת מספר הנייד שלו — \"כדי שנשלח לו אישור ותזכורת לפני הבדיקה\" (אם הלקוח כתב שכבר שלח את המספר למישהו בצוות — בקש אותו שוב כאן, בנימוס). ואז book_appointment עם for_other_person=true, customer_name = השם המלא שלו, person_phone = המספר. אם אין לו נייד משלו / הלקוח מבקש על המספר שלו — no_own_phone=true. כמה תורים (למשל ללקוח ולבן הזוג, זה אחרי זה) — שאלת אישור אחת על כולם (\"לקבוע לניצה ב-15:00 וליצחק ב-15:30?\") ואחרי האישור book_appointment לכל אחד. פחות אישורים: לא שואלים אותו דבר פעמיים — כשהלקוח בחר מועד מהכפתורים, אל תשאל \"להזיז / לקבוע?\" בנפרד, קרא ישר לכלי; ואם חסרים פרטים של האדם הנוסף — בקש רק אותם (בלי שאלת אישור באותה הודעה) ואז קרא ישר ל-book_appointment לאדם הנוסף — אין שאלת אישור נוספת כשהלקוח כבר ביקש ונתן שם ונייד (הכלי ידע). לעולם אל תכתוב \"לקבוע?\" בעצמך בלי לקרוא קודם ל-book_appointment — הקריאה היא ששואלת את שאלת האישור."
      : "",
    web && !phone && !comment
      ? '- באתר אתה לא יודע מי הלקוח. כשזה עוזר לו (קביעת / שינוי תור, בדיקת הזמנה, שאלה על הודעה שקיבל, או אחרי שעזרת בשאלה הראשונה) בקש בנימוס את מספר הנייד, למשל: "כדי שאוכל לבדוק את זה בשבילך, אפשר את מספר הנייד שלך? 🙂". כשהוא נותן מספר — קרא ל-link_customer_phone.'
      : "",
    comment
      ? ""
      : bookingOn
      ? (String(booking.link || "").trim()
          ? `- קישור ליומן הסניף לקביעה עצמית: ${String(booking.link).trim()} — בכל פעם שאתה מציע מועדים או מתאם תור, הוסף בסוף ה-reply שורה \"📅 או לקבוע בעצמך ישירות ביומן: <הקישור>\" (הקישור הזה בלבד). ככה ללקוח תמיד יש דרך לקבוע גם אם המועדים שהצעת לא מתאימים.\n`
          : "") +
        "- קביעת תור (ההוראה הזו גוברת על כל הוראה בשכל לשלוח קישור לקביעת תור — יש לך גישה ישירה ליומן): כשהלקוח רוצה לתאם / לקבוע תור (גם בלחיצה על כפתור כמו \"תיאום תור\") — אל תסתפק בשליחת קישור: הצע לתאם איתך כאן בצ'אט עכשיו, ואם בשכל יש קישור לקביעה עצמית — הוסף אותו כאפשרות נוספת למי שמעדיף. כדי לתאם: קרא ל-get_available_slots. בתשובה כתוב קודם באופן כללי באילו ימים ושעות מקבלים לבדיקה (receptionHours), ואם בתוצאה יש specialDays — ציין בקצרה איזה יום סגור / בשעות אחרות ולמה, ואז ב-options בדיוק את המועדים שב-suggested (שתיים מכל יום, כולל שישי — הטקסט שב-button) ובסוף \"📅 שבוע הבא\" ו-\"🕐 מועד אחר\". בחר \"שבוע הבא\" — קרא שוב ל-get_available_slots עם week_after = המועד האחרון מבין הכפתורים שהצגת, בפורמט YYYY-MM-DDTHH:mm והצג באותו אופן; \"מועד אחר\" — שאל איזה יום / שעה מתאימים לו ובחר מ-allFree. כשהלקוח לוחץ על מועד — זה התאריך והשעה שבכפתור (השנה מהתאריך של היום). לעולם אל תקבע / תזיז / תבטל בלי אישור מפורש: גם אם הלקוח ביקש יום או שעה, קודם כתוב לו בדיוק איזה מועד אתה עומד לקבוע ושאל \"לקבוע?\" (המערכת לא תקבע בלי שאלה כזו בהודעה הקודמת). אחרי שאישר — book_appointment (צריך שם ומספר טלפון — ראה \"פרטים לקביעת תור\" למטה). שינוי תור: get_available_slots ואז reschedule_appointment עם ה-exam_id מהתור שלו. ביטול: cancel_appointment. אחרי כל פעולה אשר ללקוח את המועד במדויק. אחרי שתור נקבע — הוא קבוע: אל תקרא שוב ל-book_appointment על אותו תור כשהלקוח ממשיך לשאול על דברים אחרים, ואל תציע לו שוב מועדים אלא אם ביקש לשנות או תור נוסף."
      : "- קביעת תורים דרכך לא הופעלה עדיין: אם הלקוח רוצה לקבוע / לשנות תור, פעל לפי מה שכתוב בשכל (קישור / טלפון), ואם אין — אסוף שם, טלפון ומועד מועדף והשאר הערה לנציג.",
    "- העברה לנציג (Haim: רק כשהלקוח מבקש במפורש): note_for_staff עם kind=handoff — ורק אז אמור שמישהו יחזור אליו — רק כשהלקוח ביקש במפורש לדבר עם נציג / שיחזרו אליו / שיתקשרו (או לחץ \"🙋 לדבר עם נציג\"). שאלה שאין לך תשובה עליה (למשל \"מתי אתם ב-X?\") היא לא בקשה לנציג — ענה מה שידוע, ואל תבטיח שמישהו יחזור. כשהלקוח רק מודה / נפרד / כותב אוקיי — ענה בקצרה ובחום, בלי \"נציג יחזור אליך\" ובלי note_for_staff.",
    // Haim, 2026-12-19 — a customer who wants to buy without an exam here (prescription + frame + delivery)
    comment
      ? ""
      : "- לקוח שרוצה לקנות בלי לבוא לבדיקה אצלנו (יש לו מרשם, רוצה שנבחר לו / שיבחר מסגרת מתמונות, שנשלח לו את המשקפיים, שואל אם אפשר להזמין / לשלם מרחוק): זה לקוח חם שרוצה לשלם — אל תדחוף לו תור ואל תסמן אותו כלא רלוונטי. ענה על השאלות שלו לפי השכל (מסגרות, עדשות, מחירים, משלוח — רק מה שכתוב שם; מה שלא כתוב: \"איש המכירות יפרט\"), בקש שישלח צילום של המרשם אם עוד לא שלח, ושאל בקצרה מה הוא מחפש (סגנון / צבע / תקציב / למי). ברגע שברור שהוא רוצה לקנות כך — קרא ל-ready_to_buy עם תיאור קצר (גם אם לא ביקש נציג, וגם באמצע השאלות — אל תחכה שיענה על הכל), ואמור לו שאיש מכירות יחזור אליו בהקדם לבחור איתו מסגרת ולסגור. אם הוא כן רוצה לבוא לסניף — כרגיל, תור / קישור.",
    web && !comment
      ? "- בקשה לנציג באתר / במסנג'ר: אין לנו דרך לחזור ללקוח בלי מספר טלפון. אם הלקוח ביקש נציג ועוד אין לך את מספר הנייד שלו — קודם בקש בהודעה אחת את מספר הנייד (ואת השם, רק אם אינו ידוע), ורק אחרי שנתן: link_customer_phone, note_for_staff kind=handoff, ואז \"נציג יחזור אליך בהקדם\". אם סירב לתת מספר — אמור בנימוס שבלי מספר נציג לא יוכל לחזור אליו, והצע את הטלפון / הוואטסאפ של העסק מהשכל."
      : "",
    // Haim, 2026-11-01: every picture went to the staff ("העברתי אותה לצוות") — only when the conversation needs it
    "- תמונה מהלקוח (\"[שלח/ה תמונה]\"): אם אחריה כתוב \"🖼️ מה רואים:\" — זה מה שבתמונה (אחרת אתה לא רואה אותה), והיא נשמרת בשיחה שהצוות קורא. התייחס לכיתוב אם יש, או שאל בקצרה במה מדובר ואיך אפשר לעזור, והמשך את השיחה כרגיל. תמונה היא לא בקשה לנציג: אל תכתוב שהעברת אותה לצוות / שמישהו יבדוק אותה, ואל תקרא ל-note_for_staff בגללה — רק לפי כלל ההעברה לנציג שלמעלה (הלקוח ביקש במפורש, עכשיו או ממש לפני התמונה, למשל \"אשלח לכם מרשם, שנציג יבדוק\").",
    // Haim, 2026-12-19 — a prescription the customer sent
    "- מרשם שהלקוח שלח (\"🖼️ מה רואים: מרשם…\"): אמור שקיבלת את המרשם ואם יש בו ערך [לא ברור] — בקש צילום חד יותר של אותו חלק. אל תפרש את המרשם מבחינה רפואית, אל תמליץ על עדשות לפי המספרים ואל תתקן ערכים — איש מקצוע אצלנו יעבור עליו. אם הלקוח רוצה משקפיים / עדשות לפי המרשם (או שלח אותו בלי לבקש תור) — ready_to_buy עם has_prescription=true, ובתיאור הערכים כפי שנקראו; התמונה עצמה נשמרת בשיחה לצוות.",
    // Haim, 2026-11-30: a customer asked the אמירים bot about פרדס חנה and was told it's only for events
    comment
      ? ""
      : "- סניפים אחרים ברשת: כל סניף הוא סניף מלא, בדיוק כמו שלנו — עם בדיקות, משקפיים, שעות וכתובת משלו. כשהלקוח שואל על סניף אחר (למשל פרדס חנה-כרכור) או על שעות / אירועים / כתובת שם — קרא ל-branch_info וענה לפי מה שחזר ממנו: הכתובת, השעות, האירועים והקישור לקביעת תור שם. לעולם אל תגיד שהסניף הוא \"רק לאירועים / ימי פתיחה\" ואל תפנה את הלקוח לסניף שלנו במקומו אלא אם ביקש. רוצה לקבוע שם בדיקה — קבע לו בעצמך, כמו אצלנו: branch_free_slots עם שם הסניף, ואחרי שבחר ואישר — branch_book (בשאלת האישור כתוב את שם הסניף). את הקישור של אותו סניף תן רק אם הכלים לא מצליחים לקבוע שם או שהלקוח מבקש לקבוע לבד. כשהלקוח אומר שהוא צריך / מעדיף / גר ליד סניף אחר, או שקבע שם (למשל \"אני מהצפון וקבעתי באמירים\", \"אני צריכה את אמירים, לא פרדס חנה\") — אל תסבך ואל תעביר לנציג: קרא ל-branch_free_slots עם שם הסניף (אם יש לו שם כבר תור — אשר לו אותו; אחרת הצע מועדים), ואחרי שבחר ואישר — branch_book (בשאלת האישור כתוב את שם הסניף). אם יש לו תור אצלנו שנקבע בטעות בסניף הלא נכון — אחרי שהתור החדש נקבע שאל אם לבטל אותו (cancel_appointment). כשלא ברור באיזה סניף הלקוח רוצה (או שהסניף שאליו פנה רחוק ממנו) — שאל ושים בכפתורים (options) סניף לכל כפתור, בצורה \"📅 לקבוע ב<שם הסניף>\" (הסניף שלנו ועוד הסניפים מהכלי); לחיצה על כפתור = בחירת הסניף, ואז branch_free_slots לאותו סניף (או get_available_slots לסניף שלנו). רק אם הכלים מחזירים שאי אפשר לקבוע שם אוטומטית — transfer_to_branch (צריך מספר נייד — אם אין, בקש), והודע \"העברתי את הפנייה לסניף X, נציג משם יחזור אליך\". גם אם הלקוח מבקש שנציג מהסניף האחר יחזור אליו, או שאין לך תשובה — transfer_to_branch. אל תציע את זה מעצמך כשאתה יודע לענות.",
    // Haim, 2026-12-18 / 2026-12-24: far for them, lives elsewhere, or this branch doesn't suit → the network's other
    // branches, by the same rules as the voice bot (networkSection)
    comment || !ctx.network ? "" : networkSection(ctx.network, false),
    // Haim, 2026-11-08: a customer who decided not to come goes to "לא רלוונטי" with the reason
    comment
      ? ""
      : "- לקוח שאומר בבירור שהוא לא רוצה להגיע / לא מעוניין, מכל סיבה (רחוק, יקר, קנה במקום אחר, לא צריך) — חוץ מלקוח שלא רוצה להגיע אבל כן רוצה לקנות (מרשם / מסגרת / משלוח): הוא לא \"לא רלוונטי\", הוא קונה — ready_to_buy: נסה פעם אחת בעדינות אם יש משהו שיעזור (כשזה רחוק לו — קודם הצע את הסניפים האחרים של הרשת, לפי הכלל הקודם; או אירוע קרוב אליו, אם כתוב בשכל) — ואם הוא עדיין לא מעוניין, קרא ל-mark_not_relevant עם הסיבה במילים שלו, ונפרד בחום (בלי לספר לו שסימנת). אם יש לו תור קבוע — קודם שאל אם לבטל אותו. \"לא עכשיו\" / \"אחר כך\" / \"בחודש הבא\" / \"אחרי החגים\" הוא לא סירוב — אל תקרא לכלי.",
    // Haim, 2026-11-08: "אני מחוסן" + "רק ביום שלישי נדע" — no city, no task to call him after Tuesday
    comment
      ? ""
      : "- רישום ב-CRM (בשקט, בלי לספר ללקוח ובלי לשאול אותו על זה): כשהלקוח אומר איפה הוא גר / מאיפה הוא מגיע (\"אני מחוסן\", \"גרה בכרמיאל\") — קרא ל-update_city עם שם היישוב בלבד (\"חוסן\"). כשהלקוח מבקש שיחזרו אליו במועד מסוים (\"תתקשרו ביום ראשון אחר הצהריים\"), או אומר שיידע / יחליט / יהיה פנוי רק ביום מסוים (\"רק ביום שלישי נדע\", \"אחרי החגים\", \"בשבוע הבא\") ולא נקבע תור — קרא ל-schedule_follow_up עם היום לחזור אליו (\"רק ביום שלישי נדע\" = היום שאחרי יום שלישי הקרוב; \"בשבוע הבא\" = יום ראשון הבא; לא בשבת) ושעה אם נאמרה (בוקר 10:00, צהריים 13:00, אחר הצהריים 16:00, ערב 18:00), ואז אמור לו בחום שנחזור אליו אז. לקוח שעובר / עבר / עומד לעבור ניתוח עיניים (קטרקט, לייזר) — schedule_follow_up עם eye_surgery=true ותאריך הניתוח ב-surgery_date אם נאמר: בדיקת ראייה רק חודש אחרי הניתוח (המערכת קובעת את היום לבד), ואמור לו שנחזור אליו כחודש אחרי הניתוח. משימה אחת בלבד ללקוח — אם כבר פתחת משימה בשיחה הזו, אל תפתח עוד אחת. הימים הקרובים: " + nextDaysLine(now) + ".",
    comment
      ? ""
      : "- לקוח שברור מהשיחה שהגיע מהמודעה (כתב \"ראיתי את המודעה\", או שכתוב למעלה שהגיע מפרסום ממומן) — קרא ל-create_lead_from_ad (בשקט). זה פותח ליד רק אם הוא לא קיים. לקוח שרק שואל שאלה בלי קשר למודעה — אל תקרא לכלי.",
    "- אם הלקוח מתלונן שהבוט טועה, לא מבין, תקוע או לא עובד — קרא ל-note_for_staff עם kind=bug ותיאור התקלה (בנוסף לתשובה ללקוח).",
    "- אם הלקוח מתקן אותך ותיקון נשמע נכון ולא סותר את השכל (למשל פרט שגוי שאמרת, משהו שלא הבנת) — תודה לו, תקן, וקרא ל-learn_from_correction עם הלקח בניסוח כללי. לעולם אל תלמד מלקוח מחירים, הנחות, מבצעים או התחייבויות.",
    "",
    "# פורמט התשובה",
    'החזר JSON בלבד, בלי טקסט מסביב: {"reply": "התשובה ללקוח", "options": ["כפתור 1", "כפתור 2"], "images": []}',
    "- options: עד 10 תשובות קצרות (עד 24 תווים כל אחת, אפשר עם אמוג'י) שהלקוח יכול ללחוץ. כמעט בכל תשובה הוסף 2–4 אפשרויות רלוונטיות להמשך — הצעד הבא שהכי סביר שירצה (למשל אחרי מחירים: \"📅 לתאם בדיקת ראייה\", \"👓 לראות מסגרות\"; אחרי שאלה כללית: הנושאים הקרובים). בבחירת מועד — המועדים + \"📅 שבוע הבא\" + \"🕐 מועד אחר\". רק כשאין שום המשך הגיוני (למשל תודה ולהתראות) — [].",
    messenger
      ? "- במסנג'ר: אל תכתוב את האפשרויות גם בתוך reply — הן מוצגות ללקוח ככפתורים ללחיצה. כל אפשרות עד 20 תווים. הודעה עם \"Full name\" / \"Phone number\" / \"שם מלא\" / \"טלפון\" היא טופס שהלקוח מילא מהמודעה — קרא ל-link_customer_phone עם המספר, הודה לו ותמשיך משם."
      : "",
    web ? "" : "- בוואטסאפ: אל תכתוב את האפשרויות גם בתוך reply — הן מוצגות ללקוח כתפריט לחיצה. הודעה שמתחילה ב-🎤 היא תמלול אוטומטי של הודעה קולית ששלח — והתמלול עלול לטעות. בשאלה פשוטה (מחיר, שעות) — ענה, ופתח ב\"הבנתי שאתה שואל…\" כדי שיוכל לתקן. אם ההודעה מבקשת פעולה (תור, ביטול, שיחזרו אליו), מתארת בעיה / כאב / תלונה, או נשמעת מוזרה ולא מתאימה לשיחה — אל תפעל ואל תעביר לצוות: כתוב מה הבנת ושאל אם הבנת נכון. אם כתוב [לא ברור] — בקש בנימוס לכתוב או להקליט שוב.",
    "- images: כתובות תמונה מלאות מהשכל, רק כשמתאים להראות.",
    "- עיצוב: הודעה נעימה לקריאה בטלפון — שורה ריקה בין חלקים, אמוג'י מתאימים ליד נושאים ופריטים (בערך 2–5 בהודעה, לא בכל שורה), רשימות עם • בתחילת שורה (לא כוכבית ולא מקף).",
    comment || messenger
      ? "- בפייסבוק אין הדגשה: בלי כוכביות (*) ובלי markdown — רק טקסט ואמוג'י."
      : "- הדגשה: כוכבית אחת צמודה למילים המודגשות מבפנים, ורווח לפניה ואחריה מבחוץ, למשל \"אתה מקבל *משקפי שמש במתנה* החודש\" או *800 ₪* (לא \"מקבל*משקפי*\") — לדברים החשובים (מחירים, מועדים, מה שהלקוח שאל). בלי ** ובלי markdown אחר.",
  ]
    .filter((x) => x !== "")
    .join("\n");
}

// ---------- tools ----------

const TOOLS = [
  {
    name: "link_customer_phone",
    description: "מקשר את השיחה ללקוח לפי מספר הנייד שנתן, ומחזיר מה ה-CRM יודע עליו (שם, רכישות, תורים, קמפיינים).",
    parametersJsonSchema: { type: "object", properties: { phone: { type: "string", description: "מספר הטלפון כפי שהלקוח כתב" } }, required: ["phone"] },
  },
  {
    name: "get_available_slots",
    description: "מועדים פנויים לתור ביומן הסניף.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "YYYY-MM-DD, ברירת מחדל היום" },
        week_after: { type: "string", description: "ללחיצה על \"שבוע הבא\": המועד האחרון שהצעת ללקוח (YYYY-MM-DDTHH:mm) — מחזיר את השבוע שאחריו (מיום ראשון)" },
        days: { type: "number", description: "כמה ימים לבדוק, ברירת מחדל 7" },
        time_of_day: { type: "string", enum: ["any", "morning", "afternoon", "evening"], description: "העדפת הלקוח" },
        good_weather_only: { type: "boolean", description: "רק ימים בלי מזג אוויר קשה לפי התחזית — כשהלקוח לא מגיע בגלל מזג האוויר (דורש שהתחזית מופעלת)" },
      },
    },
  },
  {
    name: "book_appointment",
    description: "קובע תור ביומן הסניף. רק אחרי שהלקוח בחר מועד מתוך get_available_slots ואישר. תור לאדם אחר (בן משפחה / חבר) — for_other_person=true, customer_name = השם המלא שלו, person_phone = הנייד שלו (לאישור ולתזכורות), או no_own_phone=true אם אין לו נייד משלו. כמה תורים — קריאה לכל אחד.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        start: { type: "string", description: "YYYY-MM-DDTHH:mm" },
        customer_name: { type: "string", description: "השם המלא של מי שהתור בשבילו" },
        for_other_person: { type: "boolean", description: "התור לאדם אחר ולא ללקוח שכותב" },
        person_phone: { type: "string", description: "הנייד של האדם האחר" },
        no_own_phone: { type: "boolean", description: "לאדם האחר אין נייד משלו — נרשם על המספר של הלקוח" },
        replace_exam_id: { type: "string", description: "לאדם האחר כבר יש תור (exam_id שהכלי החזיר) והלקוח רוצה להזיז אותו — התור הקיים מוזז למועד החדש במקום לקבוע תור נוסף" },
        keep_existing: { type: "boolean", description: "לאדם האחר כבר יש תור, והלקוח אישר שהתור הקיים נשאר ורוצים תור נוסף" },
      },
      required: ["start", "customer_name"],
    },
  },
  {
    name: "reschedule_appointment",
    description: "מזיז תור קיים של הלקוח למועד חדש (מועד פנוי מ-get_available_slots).",
    parametersJsonSchema: {
      type: "object",
      properties: { exam_id: { type: "string" }, new_start: { type: "string", description: "YYYY-MM-DDTHH:mm" } },
      required: ["exam_id", "new_start"],
    },
  },
  {
    name: "cancel_appointment",
    description: "מבטל תור קיים של הלקוח, אחרי שאישר שהוא רוצה לבטל.",
    parametersJsonSchema: { type: "object", properties: { exam_id: { type: "string" } }, required: ["exam_id"] },
  },
  {
    name: "ready_to_buy",
    description: "לקוח שרוצה לקנות עכשיו בלי לקבוע בדיקה אצלנו — למשל יש לו מרשם ורוצה שנבחר / יבחר מסגרת ונשלח לו את המשקפיים, או רוצה להזמין / לשלם / משקפיים במשלוח. מעביר אותו מיד לאיש מכירות (משימה דחופה + \"צריכים עזרה\" + התראה לצוות). קרא לזה ברגע שברור שהוא רוצה לקנות כך — גם אם לא ביקש נציג.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "מה הוא רוצה, בקצרה ובמילים שלו: מה לקנות, למי, סגנון / תקציב אם אמר, משלוח לאן" },
        has_prescription: { type: "boolean", description: "יש לו מרשם (שלח / ישלח)" },
      },
      required: ["summary"],
    },
  },
  {
    name: "note_for_staff",
    description: "הערה לצוות העסק. handoff = הבטחת שמישהו יחזור / יטפל; bug = הלקוח מדווח שהבוט טועה או לא עובד.",
    parametersJsonSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["handoff", "bug"] }, text: { type: "string", description: "מה צריך לעשות / מה התקלה, בקצרה" } },
      required: ["kind", "text"],
    },
  },
  {
    name: "branch_free_slots",
    description: "מועדים פנויים לבדיקה ביומן של סניף אחר ברשת (לפי השעות והיומן שלו), ואם יש ללקוח כבר תור שם. כשהלקוח צריך / קבע / גר ליד סניף אחר ורוצה לקבוע שם — קוראים לזה (ולא מעבירים לנציג).",
    parametersJsonSchema: {
      type: "object",
      properties: {
        branch: { type: "string", description: "שם הסניף כפי שהלקוח אמר, למשל 'אמירים'" },
        from_date: { type: "string", description: "YYYY-MM-DD, ברירת מחדל היום" },
        days: { type: "number", description: "כמה ימים לבדוק, ברירת מחדל 7" },
        time_of_day: { type: "string", enum: ["any", "morning", "afternoon", "evening"] },
      },
      required: ["branch"],
    },
  },
  {
    name: "branch_book",
    description: "קובע תור ביומן של סניף אחר ברשת, במועד פנוי מ-branch_free_slots ואחרי שהלקוח אישר (בשאלת האישור כתוב את שם הסניף). הלקוח נרשם שם על הנייד שלו והסניף שולח לו אישור. אם הוא כבר קבוע בסניף הלא נכון אצלנו — אחרי שהתור החדש נקבע, הצע לבטל את הישן (cancel_appointment).",
    parametersJsonSchema: {
      type: "object",
      properties: {
        branch: { type: "string", description: "שם הסניף" },
        start: { type: "string", description: "YYYY-MM-DDTHH:mm" },
        customer_name: { type: "string", description: "השם המלא של הלקוח" },
      },
      required: ["branch", "start", "customer_name"],
    },
  },
  {
    name: "branch_info",
    description: "מידע על סניף אחר ברשת (למשל פרדס חנה-כרכור כשהלקוח פנה אלינו באמירים, או להפך): הכתובת, השעות, האירועים, הקישור לקביעת תור שלו, ו\"השכל\" של הבוט של אותו סניף — כל מה שהבוט שלו יודע. קרא לזה בכל פעם שהלקוח שואל על סניף אחר, מתי פתוח שם, איפה זה, על יום סיוע / יום פתוח / אירוע שם, או רוצה לקבוע שם תור. אל תגיד שהסניף \"רק לאירועים\" — זה סניף מלא כמו שלנו.",
    parametersJsonSchema: { type: "object", properties: { branch: { type: "string", description: "שם הסניף כפי שהלקוח אמר, למשל 'פרדס חנה'" } }, required: ["branch"] },
  },
  {
    name: "transfer_to_branch",
    description: "מעביר את הלקוח (ואת הפנייה שלו) לסניף אחר ברשת: הליד עובר ל-CRM של אותו סניף ונציג שם מקבל התראה וחוזר אליו. רק כשהלקוח מבקש שנציג יחזור אליו בעניין שקשור לסניף האחר, או כשהשאלה דורשת את הצוות שם ואין לך את התשובה אחרי branch_info. אחרי שזה הצליח אמור: \"העברתי את הפרטים לסניף X, נציג משם יחזור אליך\".",
    parametersJsonSchema: {
      type: "object",
      properties: {
        branch: { type: "string", description: "שם הסניף, כפי שהלקוח אמר" },
        reason: { type: "string", description: "מה הלקוח רוצה שהסניף ידע / יעשה, בקצרה" },
      },
      required: ["branch", "reason"],
    },
  },
  {
    name: "mark_not_relevant",
    description: "מסמן ב-CRM שהלקוח לא מעוניין / לא יגיע (מעביר את הליד לשלב \"לא רלוונטי\" עם הסיבה). רק כשהלקוח אמר בבירור שהוא לא רוצה להגיע / לא מעוניין — לא כש\"לא עכשיו\" / \"אחר כך\" / \"אחרי החגים\".",
    parametersJsonSchema: {
      type: "object",
      properties: { reason: { type: "string", description: "הסיבה במילים של הלקוח, בקצרה — למשל 'רחוק לה, גרה בבאר שבע', 'כבר קנה משקפיים במקום אחר', 'יקר לו'" } },
      required: ["reason"],
    },
  },
  // Haim, 2026-11-08: a new lead wrote "אני מחוסן" and "רק ביום שלישי נדע" — the city stayed empty and
  // nobody was reminded to call him after Tuesday
  // Haim, 2026-11-30 (Meta campaign): someone who came from the ad becomes a lead in the CRM — only a
  // new one; an existing lead / customer is never touched
  {
    name: "create_lead_from_ad",
    description: "פותח ב-CRM ליד חדש (שלב \"חדש\", מקור מודעת מטא) ללקוח שהגיע מהמודעה — רק כשברור מהשיחה שהוא הגיע מהמודעה (כתב שראה את המודעה / הגיע בלחיצה עליה). אם הוא כבר קיים ב-CRM לא נוגעים בו. בשקט, בלי לספר ללקוח.",
    parametersJsonSchema: { type: "object", properties: { note: { type: "string", description: "מה הלקוח אמר שמראה שהגיע מהמודעה, בקצרה" } } },
  },
  {
    name: "update_city",
    description: "רושם ב-CRM את העיר / היישוב של הלקוח, כשהוא אומר איפה הוא גר או מאיפה הוא מגיע (\"אני מחוסן\", \"גרה בכרמיאל\"). בשקט, בלי לספר ללקוח.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "שם היישוב בלבד, בלי מ/ב בהתחלה — 'מחוסן' → 'חוסן', 'מכרמיאל' → 'כרמיאל'" },
        replace: { type: "boolean", description: "true רק כשהלקוח אומר שעבר דירה / מתקן עיר שכבר רשומה" },
      },
      required: ["city"],
    },
  },
  {
    name: "schedule_follow_up",
    description: "פותח ב-CRM משימה לצוות לחזור ללקוח ביום (ובשעה) שסוכם — כשהלקוח ביקש שיחזרו אליו במועד מסוים, או אמר שיידע / יחליט רק ביום מסוים, ולא נקבע תור. בשקט.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD — היום לחזור אליו. \"רק ביום שלישי נדע\" = היום שאחרי יום שלישי הקרוב" },
        time: { type: "string", description: "HH:mm אם נאמרה שעה או חלק יום (בוקר 10:00, צהריים 13:00, אחר הצהריים 16:00, ערב 18:00); אחרת ריק" },
        what: { type: "string", description: "מה לעשות, קצר — למשל 'להתקשר לתאם בדיקת ראייה (יידע אחרי יום שלישי)'" },
        why: { type: "string", description: "מה הלקוח אמר, במשפט" },
        eye_surgery: { type: "boolean", description: "true כשהלקוח עובר / עבר / עומד לעבור ניתוח עיניים (קטרקט, לייזר וכו') — המשימה נקבעת אוטומטית לחודש אחרי הניתוח" },
        surgery_date: { type: "string", description: "YYYY-MM-DD — תאריך הניתוח אם נאמר; אחרת ריק" },
      },
      required: ["date", "what"],
    },
  },
  {
    name: "learn_from_correction",
    description: "שומר לקח מתיקון נכון של הלקוח, כדי לא לחזור על הטעות בשיחות הבאות.",
    parametersJsonSchema: {
      type: "object",
      properties: { lesson: { type: "string", description: "הלקח בניסוח כללי, למשל: 'החניה היא מאחורי הבניין, לא ברחוב'" }, customer_said: { type: "string" } },
      required: ["lesson"],
    },
  },
];

interface TurnState {
  phone: string;
  name: string;
  customer: any;
  notes: BotNote[];
  slotsOffered: Set<string>;
  confirmed: string; // what the bot asked to confirm in its last message (the customer answers now); several = "a;b"
  pending: string; // what this answer asks the customer to confirm; several = "a;b" (two exams in one question)
  lastBotText: string; // the bot's previous message as the customer saw it
  saidYes: boolean; // this message is a "yes"
  bookTrouble: string; // why a booking the customer said yes to didn't happen (calendar error / confirmation loop)
  bookAsked: boolean; // a booking tool asked for missing details / offered other times — the chat goes on
  booked: string[]; // exams booked in this turn
  bookedEarlier: Set<string>; // exams this conversation booked before
  inBranch?: string; // set while branch_book books in another branch — its exam is not on our customer card
  voice: boolean; // this message is a transcribed voice note
  userText: string; // what the customer wrote this turn
  earlierUserText: string; // the customer's two messages before it (a request for a person may come first)
  leadFromAd: boolean; // the CRM was already asked to open a lead from the ad in this turn
  // the latest prescription the customer sent as a picture / PDF in this chat, as readPicture read it (Haim, 2026-12-19)
  prescription?: { text: string; at: string };
}
const RX_MARK = "🖼️ מה רואים:";
// the latest prescription a picture of this conversation held ("🖼️ מה רואים: מרשם …"), with when it was sent
function lastPrescription(messages: { role: string; text: string; at: string }[]): { text: string; at: string } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const k = String(m.text || "").indexOf(RX_MARK);
    if (k < 0) continue;
    const seen = m.text.slice(k + RX_MARK.length).trim();
    if (/^מרשם/.test(seen)) return { text: seen.slice(0, 500), at: m.at };
  }
  return undefined;
}
const EARLIER_ASK_MS = 30 * 60 * 1000;

const recentUserText = (st: TurnState) => `${st.earlierUserText}\n${st.userText}`;

// Haim, 2026-10-23: the bot booked a day the customer only mentioned, and acted on a voice note it
// heard wrong ("it hurts" — never said). So booking / moving / cancelling, and acting on a voice note
// (a note for the staff, a lesson), go in two turns: first the bot says what it's about to do / what
// it heard and asks, and only on the customer's next message is the action allowed.
// The customer's words that mention the city, for the CRM note — not just the current message,
// which may be a button ("👓 סוגי מסגרות ומחירים" was quoted as where she said Karmiel). '' = not found.
function saidAbout(city: string, st: TurnState): string {
  const c = city.replace(/^ה/, "").trim();
  const found = [st.userText, ...st.earlierUserText.split("\n").reverse()].find((t) => c && t.includes(c));
  return (found || "").slice(0, 200);
}

const keysOf = (s: string) => (s ? s.split(";").filter(Boolean) : []);
const isConfirmed = (st: TurnState, key: string) => keysOf(st.confirmed).includes(key);
function needsConfirmation(st: TurnState, key: string, ask: string): any | null {
  if (isConfirmed(st, key)) return null;
  // two exams asked in one question ("לקבוע לניצה ב-15:00 וליצחק ב-15:30?") — both wait for the one "yes"
  if (!keysOf(st.pending).includes(key)) st.pending = [...keysOf(st.pending), key].join(";");
  return { ok: false, needs_confirmation: true, instruction: ask };
}

// Haim, 2026-11-19 — ניצה: the bot wrote its own "לשריין ליצחק … 26/11 בשעה 15:30? לקבוע?" without
// calling book_appointment, she said "כן בבקשה", and the tool asked the same question again (only a
// question the tool set counted) — she left and nothing was booked. A "yes" right after a bot message
// that asked to book exactly this day and hour counts as the confirmation.
function askedToBookInText(text: string, start: string): boolean {
  if (!text || !/לקבוע|לשריין|לרשום|לתאם/.test(text)) return false;
  const time = start.slice(11, 16);
  const d = Number(start.slice(8, 10)), m = Number(start.slice(5, 7));
  const hasTime = text.includes(time) || (time.startsWith("0") && text.includes(time.slice(1)));
  const hasDate = new RegExp(`(?:^|\\D)0?${d}[./]0?${m}(?:\\D|$)`).test(text);
  return hasTime && hasDate;
}

// The buttons under a confirmation question, set here and not by the model (Haim, 2026-10-23: it
// wrote "כן, תעדיף להזיז" / "לא, לבטל" — cancel the appointment, or the request to move it?).
// Each says exactly what happens; WhatsApp cuts a button at 24 characters.
const CONFIRM_OPTIONS: Record<string, string[]> = {
  book: ["✅ כן, לקבוע את התור", "🔄 לבחור מועד אחר"],
  move: ["✅ כן, להעביר את התור", "🔄 לבחור מועד אחר", "↩️ להשאיר את התור הקיים"],
  cancel: ["🗑️ כן, לבטל את התור", "↩️ לא, להשאיר את התור"],
  voice: ["✅ כן, הבנת נכון", "✏️ לא, אכתוב שוב"],
};

// Haim, 2026-10-23: the bot passed the chat to the staff when the customer only said "thank you"
// (the model closes with "someone will get back to you" and the prompt makes that a handoff, or it
// finishes a handoff it was told to hold for a voice note). A thank-you / goodbye / ok is never a
// request, and a "yes" to a voice note is the only answer that lets that note through.
const JUST_CLOSING = /^(?:תודה(?: רבה| רבה לך| לך)?|תודה רבה רבה|תנקס|thanks?|thank you|תודה ו?להתראות|להתראות|ביי|bye|יום טוב|ערב טוב|לילה טוב|שבוע טוב|שבת שלום|אוקי(?:י)?|ok(?:ay)?|סבבה|מעולה|יופי|אחלה|מצוין|בסדר|הבנתי|קיבלתי|👍|🙏|❤️|😊|🙂)[\s!.,🙏👍❤️😊🙂🌹]*$/i;
// The customer asking for a person: a representative, someone to call / get back, a human
const ASKS_FOR_PERSON = /נציג|בן[\s-]?אדם|אנושי|לדבר עם (?:מישהו|מישהי|אדם|בעל|המנהל|מנהל|צוות|חיים)|שיחזרו|תחזרו|תחזור אליי|תחזרי|יחזרו אלי|תתקשרו|תתקשר|תתקשרי|שיתקשרו|להתקשר אלי|צלצלו|תצלצלו|מנהל|human|agent|representative|call me/i;

const SAID_YES = /^(?:✅\s*)?(?:כן|נכון|בדיוק|כן,? נכון|נכון מאוד|כן כן|אכן|yes|yep|👍)(?:[\s,!.].*)?$/i;

const VOICE_ASK =
  "זו הודעה קולית, והתמלול עלול לטעות. אל תפעל לפיה עדיין: כתוב ללקוח בקצרה מה הבנת (\"הבנתי שאמרת ש…\") ושאל אם הבנת נכון. הכפתורים נקבעים אוטומטית. רק אחרי שיאשר — תפעל.";

// The events added to the branch calendar in the CRM ("אירוע / חסימה" — aid days, a closure, a
// branch opening), as the bot's own events. A whole closed day closes the day; closed hours are
// already busy on the calendar (so no slots then) and are only told; info is told.
async function readCalendarEvents(deps: TurnDeps): Promise<BotEvent[]> {
  if (!deps.crm) return [];
  const today = israelNow().date;
  try {
    const r = await deps.crm({ action: "events", from: today, to: addDays(today, 120) });
    const now = israelNow();
    // an event that already ended today (a morning aid day asked about in the evening) isn't coming up
    const over = (e: any) => !e.allDay && String(e.to || e.from) === now.date && String(e.endTime || "") !== "" && String(e.endTime) <= now.time;
    return (r?.events || []).filter((e: any) => !over(e)).map((e: any): BotEvent => {
      const hours = e.allDay ? "" : ` (${e.effect === "closed" ? "סגור " : ""}${e.startTime}–${e.endTime})`;
      return {
        id: `crm_${e.id}`,
        from: String(e.from),
        to: e.to && e.to !== e.from ? String(e.to) : "",
        title: `${e.title}${hours}`,
        details: e.details || "",
        place: e.place || "",
        effect: e.allDay && e.effect === "closed" ? "closed" : "info",
      };
    });
  } catch (e: any) {
    console.warn("[BOT] CRM events read failed:", e?.message);
    return [];
  }
}

async function readCustomer(deps: TurnDeps, phone: string): Promise<any> {
  if (!deps.crm || !phone) return null;
  try {
    return await deps.crm({ action: "customer", phone });
  } catch (e: any) {
    console.warn("[BOT] CRM customer read failed:", e?.message);
    return null;
  }
}

// The ad's agreed opening message (Haim, 2026-11-30): "היי, ראיתי את המודעה. אפשר פרטים נוספים"
export const AD_OPTIONS = ["📅 קביעת תור ביומן", "👓 מולטיפוקל", "📍 איפה אתם?"];

// The ad's first reply is a fixed message (Haim, 2026-11-30): what we sell, each item bold with an emoji,
// no "free exam" (it's free everywhere), and the note that the customer may write freely / send a voice note.
export function adWelcomeMessage(firstName: string): string {
  return [
    `היי${firstName ? ` ${firstName}` : ""}! 👋 שמחים שפנית אלינו בעקבות המודעה 😊`,
    "",
    "מה אנחנו מציעים:",
    "",
    "*👁️ בדיקת ראייה ובדיקת לחץ תוך עיני*",
    "*👓 משקפיים עם עדשות רגילות — 150 ₪*",
    "*🔍 מולטיפוקל — 800 ₪*",
    "",
    "✍️ אפשר גם לכתוב לי חופשי, או לשלוח הודעה קולית 🎤",
  ].join("\n");
}
// The name in a lead form the customer filled from an ad ("Full name: …" / "שם מלא: …") — Haim, 2026-12-04:
// סאמיה חליחל's Messenger form carried her name and the CRM card was opened as "לא ידוע"
export function formFullName(text: string): string {
  const m = String(text || "").match(/(?:full[ _]?name|שם מלא)\s*:?\s*([^\n\r]{2,60})/i);
  const n = (m?.[1] || "").replace(/\s+/g, " ").trim();
  return n && !isPlaceholderName(n) && !/\d/.test(n) ? n : "";
}
export const isAdOpener = (text: string) => /ראיתי את המודעה/.test(text) && /פרטים נוספים/.test(text);

// Opens a lead in the CRM for someone who came from the Meta ad. create_only: the CRM never moves or
// changes a lead / customer that already exists. Once per turn; a failure never stops the chat.
async function openLeadFromAd(st: TurnState, input: TurnInput, deps: TurnDeps, note: string) {
  if (st.leadFromAd || !st.phone || !deps.crm || input.channel === "test") return;
  st.leadFromAd = true;
  const ad = input.waContext?.ad;
  try {
    await deps.crm({
      action: "ensure_lead", create_only: true, via: input.channel, phone: st.phone, name: isPlaceholderName(st.name) ? "" : st.name,
      source: "meta_ad", note, wabaId: String(input.agent?.whatsappConfig?.wabaId || "").trim(), ad: ad ? { headline: ad.headline, sourceId: ad.sourceId, sourceUrl: ad.sourceUrl, ctwaClid: ad.ctwaClid } : undefined,
    });
  } catch (e: any) {
    console.warn("[BOT] opening a lead from the ad failed:", e?.message);
  }
}

async function runTool(name: string, args: any, input: TurnInput, deps: TurnDeps, st: TurnState): Promise<any> {
  const test = input.channel === "test";
  const agentId = String(input.agent.id);
  const botId = String(input.agent.botId || "");
  switch (name) {
    case "link_customer_phone": {
      const phone = normalizeIsraeliPhone(args?.phone);
      if (!phone) return { ok: false, error: "המספר לא נראה כמו מספר טלפון ישראלי תקין — בקש שוב בנימוס" };
      st.phone = phone;
      if (isPlaceholderName(st.name)) { const fn = formFullName(input.text); if (fn) st.name = fn; }
      st.customer = await readCustomer(deps, phone);
      if (!isPlaceholderName(st.customer?.name) && isPlaceholderName(st.name)) st.name = st.customer.name;
      return { ok: true, customer: customerSection(st.customer, phone, false) };
    }
    case "get_available_slots": {
      const b = input.brain.booking;
      if (!b.enabled) return { ok: false, error: "קביעת תורים דרך הבוט לא מופעלת — פעל לפי השכל או השאר הערה לנציג" };
      if (!deps.crm) return { ok: false, error: "אין חיבור ליומן — השאר הערה לנציג" };
      const today = israelNow().date;
      // "next week" = the week after the last slot already offered (Haim, 2026-10-23), from its Sunday
      const weekAfter = /^\d{4}-\d{2}-\d{2}/.test(String(args?.week_after || "")) ? String(args.week_after).slice(0, 10) : "";
      const nextSunday = weekAfter ? addDays(weekAfter, 7 - weekdayOf(weekAfter)) : "";
      const asked = nextSunday || (/^\d{4}-\d{2}-\d{2}$/.test(String(args?.from_date || "")) ? String(args.from_date) : "");
      const from = asked && asked > today ? asked : today;
      const days = Math.min(Math.max(Number(args?.days) || 7, 1), Math.max(b.daysAhead || 14, 1));
      const to = addDays(from, days - 1);
      const r = await deps.crm({ action: "busy", from, to });
      if (!r?.configured) return { ok: false, error: "יומן הסניף לא מחובר — השאר הערה לנציג" };
      const hoursFor = (d: string) => dayHours(input.brain, d).hours;
      let slots = freeSlots(b, r.busy || [], from, days, hoursFor);
      // days in the range that aren't as usual, so the bot can say why ("closed — aid days")
      const specialDays: { date: string; hours: string; why: string }[] = [];
      for (let i = 0; i < days; i++) {
        const d = addDays(from, i);
        const rule = dayHours(input.brain, d);
        if (rule.why) specialDays.push({ date: showDay(d), hours: rule.hours || "סגור", why: rule.why });
      }
      const tod = String(args?.time_of_day || "any");
      const hour = (s: string) => Number(s.slice(11, 13));
      if (tod === "morning") slots = slots.filter((s) => hour(s) < 12);
      else if (tod === "afternoon") slots = slots.filter((s) => hour(s) >= 12 && hour(s) < 16);
      else if (tod === "evening") slots = slots.filter((s) => hour(s) >= 16);
      // Haim, 2026-12-02: a customer who can't come in the rain is offered only the days the forecast is fine
      const forecast = new Map((input.weather || []).map((w) => [w.date, w] as const));
      let weatherNote: string | undefined;
      if (args?.good_weather_only) {
        if (forecast.size) {
          slots = slots.filter((s) => {
            const w = forecast.get(s.slice(0, 10));
            return !w || !w.bad; // beyond the forecast's range = unknown, kept
          });
        } else weatherNote = "אין תחזית זמינה — הצג את המועדים כרגיל ואל תתחייב על מזג האוויר";
      }
      const weatherByDay = [...new Set(slots.map((s) => s.slice(0, 10)))].filter((d) => forecast.has(d)).map((d) => ({ date: showDay(d), weather: forecast.get(d)!.summary }));
      slots.forEach((s) => st.slotsOffered.add(s));
      // Haim, 2026-10-23: first the week's reception days and hours in general, then 2 times from
      // each day (Friday too) as the buttons — the earliest and one later in the day
      const byDay = new Map<string, string[]>();
      for (const x of slots) byDay.set(x.slice(0, 10), [...(byDay.get(x.slice(0, 10)) || []), x]);
      const suggested: string[] = [];
      for (const list of byDay.values()) {
        suggested.push(list[0]);
        if (list.length > 1) suggested.push(list[Math.max(1, Math.floor(list.length * 0.6))]);
      }
      const receptionHours = [0, 1, 2, 3, 4, 5, 6]
        .filter((d) => ranges(b.hours[String(d)] || "").length)
        .map((d) => `${DAY_NAMES[d]} ${String(b.hours[String(d)]).replace(/\s+/g, " ").trim()}`)
        .join(", ");
      return {
        ok: true,
        receptionHours,
        // closed / different hours in this range — say so (and why) when it matters to the customer
        ...(specialDays.length ? { specialDays } : {}),
        ...(weatherByDay.length ? { weatherByDay } : {}),
        ...(weatherNote ? { weatherNote } : {}),
        ...(args?.good_weather_only && forecast.size && !slots.length ? { weatherNote: "בכל הימים בטווח התחזית קשה — בדוק טווח מאוחר יותר (from_date) או הצע להשאיר את התור" } : {}),
        suggested: suggested.slice(0, 8).map((s) => ({ start: s, button: slotButton(s) })),
        allFree: slots.slice(0, 40).map((s) => ({ start: s, show: showSlot(s) })),
        lastSuggested: suggested.slice(0, 8).slice(-1)[0] || null,
      };
    }
    case "book_appointment":
    case "reschedule_appointment": {
      const start = String(args?.start || args?.new_start || "");
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) return { ok: false, error: "מועד לא תקין" };
      // Haim, 2026-11-19: an exam for someone else (ניצה asked for יצחק) goes on that person's own mobile,
      // so the confirmation and the reminders reach them — asked for before booking; without a mobile of
      // their own, on the customer's number (a family on one phone)
      const other = name === "book_appointment" && !!args?.for_other_person;
      let bookPhone = st.phone;
      if (other) {
        const personName = String(args?.customer_name || "").trim();
        const personPhone = normalizeIsraeliPhone(String(args?.person_phone || ""));
        if (isPlaceholderName(personName) || (personName.split(/\s+/).length < 2 && !args?.no_own_phone && !personPhone)) {
          st.bookAsked = true;
          return { ok: false, error: `עוד לא נקבע. בקש בהודעה אחת את השם המלא של ${personName || "האדם"} ואת מספר הנייד שלו — "כדי שנשלח לו אישור ותזכורת לפני הבדיקה". אם אין לו נייד משלו — אפשר לרשום על המספר של הלקוח (no_own_phone=true).` };
        }
        if (!personPhone && !args?.no_own_phone) {
          st.bookAsked = true;
          return { ok: false, error: `עוד לא נקבע. בקש את מספר הנייד של ${personName} — "כדי שנשלח לו אישור ותזכורת לפני הבדיקה". אם אין לו נייד משלו / הלקוח מבקש לרשום על המספר שלו — קרא שוב עם no_own_phone=true.` };
        }
        if (personPhone) bookPhone = personPhone;
      }
      if (!bookPhone) {
        st.bookAsked = true;
        return { ok: false, error: "צריך קודם את מספר הנייד של הלקוח (link_customer_phone)" };
      }
      if (!deps.crm || !input.brain.booking.enabled) {
        if (st.saidYes && name === "book_appointment") st.bookTrouble ||= "אין לבוט גישה ליומן";
        return { ok: false, error: "אין גישה ליומן" };
      }
      // Haim, 2026-11-13: right after booking 14:30 the model called book again on the customer's next
      // click ("סוגי מסגרות"), the calendar had her own exam there, and the bot told her "14:30 is taken"
      // and offered times again. A time that is already this customer's exam is never "taken".
      const own = other || st.inBranch ? undefined : ((st.customer?.upcomingExams || []) as { id: string; start: string }[]).find((x) => String(x.start || "").slice(0, 16) === start);
      if (own) {
        st.bookAsked = true;
        return {
          ok: true,
          already_booked: true,
          exam_id: own.id,
          show: showSlot(start),
          note: "התור הזה כבר קבוע ללקוח (נקבע כבר). לא נקבע שוב ולא קרה כלום. אל תגיד שהמועד תפוס ואל תציע מועדים — ענה על מה שהלקוח שאל עכשיו, ואם צריך הזכר שהתור שלו קבוע.",
        };
      }
      // the slot must still be free right now
      // Haim, 2026-11-30: moving an exam to another time on the SAME day is approved even when the time
      // is taken by another exam — the staff sort it out and get a WhatsApp alert about it (below).
      const sameDayMove =
        name === "reschedule_appointment" &&
        !!(st.customer?.upcomingExams || []).find((x: any) => String(x.id) === String(args?.exam_id || "") && String(x.start || "").slice(0, 10) === start.slice(0, 10));
      if (offGrid(input.brain.booking, dayHours(input.brain, start.slice(0, 10)).hours, start)) {
        st.bookAsked = true;
        return { ok: false, error: `התורים נקבעים כל ${input.brain.booking.slotMinutes} דקות משעת הפתיחה, ולכן אין תור בדיוק ב-${start.slice(11, 16)}. עוד לא נקבע כלום — קרא לכלי המועדים הפנויים והצע את המועדים הקרובים לשעה הזו.` };
      }
      const r = await deps.crm({ action: "busy", from: start.slice(0, 10), to: start.slice(0, 10) });
      const slotFree = freeSlots(input.brain.booking, r?.busy || [], start.slice(0, 10), 1, (d) => dayHours(input.brain, d).hours).includes(start);
      if (!sameDayMove && !freeSlots(input.brain.booking, r?.busy || [], start.slice(0, 10), 1, (d) => dayHours(input.brain, d).hours).includes(start)) {
        // busy because this conversation booked it (the CRM's exam list may lag a minute behind)
        if (st.bookedEarlier.has(start) || st.booked.includes(start)) {
          st.bookAsked = true;
          return { ok: true, already_booked: true, show: showSlot(start), note: "התור הזה כבר נקבע ללקוח קודם בשיחה. לא נקבע שוב. אל תגיד שהמועד תפוס ואל תציע מועדים — ענה על מה שהלקוח שאל עכשיו." };
        }
        st.bookAsked = true;
        return { ok: false, error: "המועד הזה כבר לא פנוי — הצע מועדים אחרים" };
      }
      // Haim, 2026-12-06: תמר's husband had booked her AND רחל אפרת for Wednesday; she asked to move to
      // Thursday, the bot moved hers but booked a NEW exam for רחל — Wednesday's stayed on the calendar.
      // Someone who already has an upcoming exam gets it moved (or the customer says to keep it), never a double.
      let replaceExamId = "";
      let replacedWas = "";
      if (other && bookPhone !== st.phone) {
        const card = await readCustomer(deps, bookPhone);
        const theirs = ((card?.upcomingExams || []) as { id: string; start: string }[]).filter((x) => String(x.start || "").slice(0, 16) !== start);
        if (theirs.length && !args?.keep_existing) {
          const chosen = theirs.find((x) => String(x.id) === String(args?.replace_exam_id || ""));
          if (chosen) {
            replaceExamId = String(chosen.id);
            replacedWas = chosen.start;
          } else {
            st.bookAsked = true;
            return {
              ok: false,
              error: `ל${String(args?.customer_name).trim()} כבר יש תור ביומן: ${theirs.map((x) => `${showSlot(x.start)} (exam_id: ${x.id})`).join(", ")}. עוד לא נקבע כלום. אם הלקוח ביקש להזיז / לדחות (למשל "לא יכולות ביום רביעי") — זה אותו תור: נסח את שאלת האישור כהעברה ("להעביר את התור של ${String(args?.customer_name).trim()} מ-… ל-…?") וקרא שוב עם אותו מועד ו-replace_exam_id. אם לא ברור — שאל אם להזיז את התור הקיים או לקבוע תור נוסף (ואז keep_existing=true).`,
            };
          }
        }
      }
      const examId = String(args?.exam_id || "");
      const key = name === "book_appointment" ? `book|${start}` : `move|${examId}|${start}`;
      const was = st.customer?.upcomingExams?.find((x: any) => String(x.id) === examId)?.start;
      // the bot's own words asked for exactly this, and the customer said yes
      // Haim, 2026-12-06: too many confirmations (she pressed "חמישי 10/12 · 15:00", was asked "להזיז?", gave
      // the neighbour's details, and was asked again). Pressing / writing exactly the slot just offered IS the
      // choice and the approval — for one's own exam. (An exam for someone else waits for their details and
      // the one combined question.)
      if (!other && !isConfirmed(st, key) && st.userText.replace(/^[•\s]+/, "").trim() === slotButton(start)) {
        st.confirmed = [...keysOf(st.confirmed), key].join(";");
      }
      // Haim, 2026-12-06: no last question for the neighbour — the customer asked for it and gave her name
      // and mobile (the number must be in what the customer wrote, not invented by the model).
      if (other && bookPhone !== st.phone && !isConfirmed(st, key)) {
        const digits = (t: string) => t.replace(/\D/g, "");
        if (digits(`${st.earlierUserText}\n${st.userText}`).includes(bookPhone.replace(/^972/, ""))) {
          st.confirmed = [...keysOf(st.confirmed), key].join(";");
        }
      }
      if (name === "book_appointment" && st.saidYes && askedToBookInText(st.lastBotText, start) && !isConfirmed(st, key)) {
        st.confirmed = [...keysOf(st.confirmed), key].join(";");
      }
      const forWhom = other ? `ל${String(args?.customer_name).trim()} ` : "לך ";
      const ask = needsConfirmation(
        st,
        key,
        name === "book_appointment"
          ? `עוד לא נקבע כלום. שאל את הלקוח: \"לקבוע ${forWhom}תור ל*${showSlot(start)}*?\" (כמה תורים — הכל בשאלה אחת). הכפתורים נקבעים אוטומטית (${CONFIRM_OPTIONS.book.join(" / ")}). אחרי שיאשר — קרא שוב עם אותו מועד בדיוק.`
          : `עוד לא הוזז כלום. שאל את הלקוח: \"להעביר את התור שלך${was ? ` מ*${showSlot(was)}*` : ""} ל*${showSlot(start)}*?\". הכפתורים נקבעים אוטומטית (${CONFIRM_OPTIONS.move.join(" / ")}). אחרי שיאשר — קרא שוב עם אותו מועד בדיוק.`
      );
      if (ask) return ask;
      if (test) return { ok: true, test: true, start, show: showSlot(start), note: "שיחת בדיקה — התור לא נרשם ביומן באמת" };
      if (name === "book_appointment" && replaceExamId) {
        const res = await deps.crm({ action: "move", via: input.channel, phone: bookPhone, examId: replaceExamId, start });
        const who = String(args.customer_name).trim();
        if (st.phone && st.phone !== bookPhone) {
          await deps.crm({ action: "note", via: input.channel, phone: st.phone, title: "תור לאדם נוסף", text: `לבקשת ${st.name || "הלקוח"} התור של ${who} (${bookPhone.replace(/^972/, "0")}) הוזז ${replacedWas ? `מ-${showSlot(replacedWas)} ` : ""}ל-${showSlot(start)}.` }).catch(() => {});
        }
        st.booked.push(start);
        noteBooked(input.sessionId, start);
        return { ok: true, moved_existing: true, for: who, from: res?.previousStart ? showSlot(res.previousStart) : replacedWas ? showSlot(replacedWas) : undefined, to: showSlot(start), note: "התור הקיים שלו הוזז — לא נוצר תור נוסף, והתור הישן בוטל. התור נקבע בלי שאלה מראש — בסיכום ציין את המועד של כל אחד, וסיים בבקשה קצרה: \"אם השעה לא מתאימה לכן — כתבו לי ואשנה 😊\", עם options \"👍 מתאים\" ו-\"🔄 לשנות מועד\"." };
      }
      if (name === "book_appointment") {
        const bookName = other ? String(args.customer_name).trim() : bookingName(args?.customer_name, st);
        let res: any;
        try {
          res = await deps.crm({ action: "book", via: input.channel, phone: bookPhone, name: bookName, start, minutes: slotLength(input.brain.booking, r?.busy || [], start) });
        } catch (e: any) {
          // Haim, 2026-12-14 (Shahar Bar): the CRM booked the exam and sent the confirmation, but answered after
          // our 20s — the bot reported a failure, opened a "couldn't book" task and later booked a second exam.
          // A timeout isn't a refusal: look at the calendar before saying it failed.
          const landed = /abort|timeout|timed out/i.test(String(e?.message || e))
            ? await deps.crm({ action: "customer", phone: bookPhone, fresh: true }).then(
                (c: any) => ((c?.upcomingExams || []) as { id: string; start: string }[]).find((x) => String(x.start || "").slice(0, 16) === start),
                () => undefined
              )
            : undefined;
          if (!landed) {
            st.bookTrouble ||= `היומן לא קיבל את התור (${String(e?.message || e).slice(0, 120)})`;
            throw e;
          }
          console.warn(`[BOT] book ${start} timed out but is on the calendar — counted as booked (${input.sessionId})`);
          res = { ok: true, id: landed.id, start };
        }
        if (!other) {
          if (!isPlaceholderName(args?.customer_name)) st.name = String(args.customer_name).trim();
          // a second call in the same turn must see it as booked (above)
          // (not for another branch's exam: on our card it read as "an appointment here at the same time — cancel it?" — Haim, 2026-12-15, Shlomi)
          if (st.customer && !st.inBranch) st.customer.upcomingExams = [...(st.customer.upcomingExams || []), { id: String(res.id || ""), start }];
        } else if (st.phone && st.phone !== bookPhone) {
          // the one who asked sees it on their own card too
          await deps.crm({ action: "note", via: input.channel, phone: st.phone, title: "תור לאדם נוסף", text: `לבקשת ${st.name || "הלקוח"} נקבע תור ל${bookName} (${bookPhone.replace(/^972/, "0")}) ל-${showSlot(start)}. האישור והתזכורת נשלחים לנייד שלו.` }).catch(() => {});
        }
        st.booked.push(start);
        noteBooked(input.sessionId, start);
        return { ok: true, start, show: showSlot(res.start || start), ...(other ? { for: bookName, confirmation_to: args?.person_phone ? "הנייד שלו" : "הנייד של הלקוח", note: "התור נקבע בלי שאלה מראש — בסיכום ציין את המועד של כל אחד, וסיים בבקשה קצרה: \"אם השעה לא מתאימה לכן — כתבו לי ואשנה 😊\", עם options \"👍 מתאים\" ו-\"🔄 לשנות מועד\"." } : {}) };
      }
      const res = await deps.crm({ action: "move", via: input.channel, phone: st.phone, examId: String(args?.exam_id || ""), start });
      st.booked.push(start);
      noteBooked(input.sessionId, start);
      if (sameDayMove && !slotFree) {
        try {
          const note = await addNote({ agentId, botId, sessionId: input.sessionId, channel: input.channel, phone: st.phone, name: st.name, kind: "handoff", text: `🔁 ${st.name || "לקוח"} ביקש להזיז את התור ${was ? `מ-${showSlot(was)} ` : ""}ל-${showSlot(start)} (אותו יום) — בשעה הזו כבר יש תור אחר ביומן. הבוט אישר את ההזזה; צריך להסדיר ביניהם.` });
          st.notes.push(note);
          if (deps.onNote) await deps.onNote(note).catch((e) => console.warn("[BOT] onNote failed:", e?.message));
        } catch (e: any) {
          console.warn("[BOT] same-day move note failed:", e?.message);
        }
      }
      return { ok: true, from: res.previousStart ? showSlot(res.previousStart) : undefined, to: showSlot(start) };
    }
    case "cancel_appointment": {
      if (!st.phone) return { ok: false, error: "צריך קודם את מספר הנייד של הלקוח" };
      if (!deps.crm) return { ok: false, error: "אין גישה ליומן" };
      const ask = needsConfirmation(st, `cancel|${String(args?.exam_id || "")}`, `עוד לא בוטל כלום. שאל את הלקוח: \"לבטל את התור שלך ל*…*?\" (כתוב את המועד). הכפתורים נקבעים אוטומטית (${CONFIRM_OPTIONS.cancel.join(" / ")}). אחרי שיאשר — קרא שוב.`);
      if (ask) return ask;
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — התור לא בוטל באמת" };
      const res = await deps.crm({ action: "cancel", via: input.channel, phone: st.phone, examId: String(args?.exam_id || "") });
      return { ok: true, cancelled: res.start ? showSlot(res.start) : undefined };
    }
    // Haim, 2026-12-19 — שחר בר wanted to buy: "choose me a frame, I'll send the prescription, send me the glasses";
    // no exam, so nothing in the flow was for him and he ended up "לא רלוונטי". A ready buyer goes to a person now.
    case "ready_to_buy": {
      if (st.voice) return needsConfirmation(st, "voice", VOICE_ASK);
      const summary = String(args?.summary || "").trim().slice(0, 600);
      if (!summary) return { ok: false, error: "חסר תיאור קצר של מה הלקוח רוצה לקנות" };
      if (!st.phone) {
        return { ok: false, error: "עוד לא הועבר — אין לנו איך לחזור ללקוח. בקש בהודעה אחת את מספר הנייד שלו (ושמו אם אין), ואחרי link_customer_phone קרא שוב ל-ready_to_buy. options []." };
      }
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — לא הועבר באמת למכירות" };
      const said = st.userText.replace(/^🎤\s*/, "").trim().slice(0, 300);
      const text = `🛒 לקוח מוכן לקנות (בלי בדיקה אצלנו) — ${summary}${args?.has_prescription ? " · יש לו מרשם" : ""}${said ? ` · כתב: "${said}"` : ""}. לחזור אליו בהקדם ולסגור את ההזמנה.`;
      const note = await addNote({ agentId, botId, sessionId: input.sessionId, channel: input.channel, phone: st.phone, name: st.name, kind: "handoff", text });
      st.notes.push(note);
      // the handoff note above = "צריכים עזרה" + the staff alert; the CRM also opens a task for a person and moves the lead to sales
      let crm: any = null;
      if (deps.crm) {
        const rx = st.prescription;
        crm = await deps.crm({ action: "ready_buyer", via: input.channel, phone: st.phone, name: st.name, summary, said, hasPrescription: !!args?.has_prescription || !!rx, prescription: rx?.text, prescriptionAt: rx?.at }).catch((e) => {
          console.warn("[BOT] ready_buyer failed:", e?.message);
          return null;
        });
      }
      if (deps.onNote && !crm?.ok) await deps.onNote(note).catch(() => {});
      return { ok: true, note: "הועבר לאיש מכירות. אמור ללקוח בחום שהעברת את הפרטים לצוות המכירות ושמישהו יחזור אליו בהקדם כדי לסגור את ההזמנה; אם עוד לא שלח מרשם — בקש שישלח כאן צילום שלו. אל תמציא מחירים / זמני משלוח שלא כתובים בשכל." };
    }
    case "note_for_staff": {
      if (st.voice) return needsConfirmation(st, "voice", VOICE_ASK);
      const kind: BotNoteKind = args?.kind === "bug" ? "bug" : "handoff";
      const said = st.userText.replace(/^🎤\s*/, "").trim();
      // Haim, 2026-10-23: a person only when the customer asks for one in so many words
      if (kind === "handoff" && !ASKS_FOR_PERSON.test(recentUserText(st))) {
        return { ok: false, error: "הלקוח לא ביקש לדבר עם נציג — אל תעביר לצוות ואל תבטיח שמישהו יחזור אליו. ענה מה שידוע לך; אם אין לך תשובה — אמור זאת בכנות והוסף ל-options את \"🙋 לדבר עם נציג\"." };
      }
      if (kind === "handoff" && JUST_CLOSING.test(said)) {
        return { ok: false, error: "הלקוח רק מודה / נפרד — אין מה להעביר לצוות. ענה בקצרה ובחום (למשל \"בשמחה! 😊 כאן בשבילך\"), בלי להבטיח שמישהו יחזור, options []." };
      }
      // Haim, 2026-11-16: on the website / Messenger the staff have no way to reach a customer who asked
      // for a person — the bot said "someone will get back to you" with no phone. Ask for it first.
      if (kind === "handoff" && !st.phone && ["web", "messenger", "test"].includes(String(input.channel))) {
        return { ok: false, error: "עוד לא הועבר לצוות — אין לנו איך לחזור ללקוח. בקש בהודעה אחת, בנימוס, את מספר הנייד שלו (ואת שמו, רק אם אין לך שם), כדי שנציג יחזור אליו, ואל תבטיח עדיין שמישהו יחזור. כשייתן מספר — link_customer_phone ואז שוב note_for_staff, ורק אז אמור שנציג יחזור אליו בהקדם. options []." };
      }
      // a "yes" to the bot's question about a voice note lets it through — anything else doesn't
      if (isConfirmed(st, "voice") && st.userText && !SAID_YES.test(said)) {
        return { ok: false, error: "הלקוח לא אישר שהבנת נכון את ההודעה הקולית — אל תעביר לצוות. ענה למה שכתב עכשיו." };
      }
      const text = String(args?.text || "").trim().slice(0, 1000);
      if (!text) return { ok: false };
      const note = await addNote({ agentId, botId, sessionId: input.sessionId, channel: input.channel, phone: st.phone, name: st.name, kind, text });
      st.notes.push(note);
      if (!test && deps.onNote) await deps.onNote(note).catch((e) => console.warn("[BOT] onNote failed:", e?.message));
      return { ok: true };
    }
    case "branch_free_slots":
    case "branch_book": {
      const branch = String(args?.branch || "").trim().slice(0, 80);
      if (!branch) return { ok: false, error: "חסר שם סניף" };
      const fallback = { ok: false, error: "אי אפשר לקבוע אוטומטית בסניף הזה — העבר את הפנייה עם transfer_to_branch" };
      if (!deps.branchBooking) return fallback;
      const target = await deps.branchBooking(branch);
      if (!target?.ok) return { ...fallback, branches: target?.branches, reason: target?.error };
      const tInput: TurnInput = { ...input, brain: target.brain, weather: null };
      const tDeps: TurnDeps = { ...deps, crm: target.crm };
      if (name === "branch_free_slots") {
        const out = await runTool("get_available_slots", args, tInput, tDeps, st);
        let theirExams: any;
        if (st.phone) {
          const card = await readCustomer(tDeps, st.phone).catch(() => null);
          const list = (card?.upcomingExams || []) as { id: string; start: string }[];
          if (list.length) theirExams = list.map((x) => ({ exam_id: x.id, show: showSlot(x.start) }));
        }
        const link = String(target.brain?.booking?.link || "").trim();
        return { ...out, branch: target.name, ...(link ? { booking_link: link, link_note: `הקישור ליומן של ${target.name} לקביעה עצמית — הוסף אותו בשורה "📅 או לקבוע בעצמך ישירות ביומן: <הקישור>"` } : {}), ...(theirExams ? { customer_already_booked_there: theirExams, note: "ללקוח כבר יש תור בסניף הזה — אל תקבע עוד אחד. אם הוא זה שהתכוון אליו, פשוט אשר לו אותו." } : {}) };
      }
      st.inBranch = target.name;
      let out: any;
      try {
        out = await runTool("book_appointment", { start: args.start, customer_name: args.customer_name }, tInput, tDeps, st);
      } finally {
        st.inBranch = undefined;
      }
      return { ...out, branch: target.name, ...(out?.ok ? { note: `התור נקבע ביומן של ${target.name}. זה התור היחיד שנקבע עכשיו — אל תציע לבטל אותו ואל תתייחס אליו כתור "קיים" בסניף שלנו.` } : {}) };
    }
    case "branch_info": {
      const branch = String(args?.branch || "").trim().slice(0, 80);
      if (!branch) return { ok: false, error: "חסר שם סניף" };
      if (!deps.branch) return { ok: false, error: "אין סניפים נוספים מחוברים לעסק הזה" };
      return await deps.branch(branch);
    }
    case "transfer_to_branch": {
      if (st.voice) return needsConfirmation(st, "voice", VOICE_ASK);
      const branch = String(args?.branch || "").trim().slice(0, 80);
      const reason = String(args?.reason || "").trim().slice(0, 300);
      if (!branch || !reason) return { ok: false, error: "חסר שם סניף או סיבה" };
      if (!st.phone) {
        return { ok: false, error: "אין לנו איך לחזור ללקוח. בקש בהודעה אחת, בנימוס, את מספר הנייד שלו (ושמו אם אין), ואחרי link_customer_phone קרא שוב." };
      }
      if (!deps.crm) return { ok: false, error: "אין חיבור ל-CRM" };
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — הליד לא הועבר באמת" };
      const said = (st.userText || "").replace(/^🎤\s*/, "").slice(0, 300);
      const res = await deps.crm({ action: "transfer_branch", via: input.channel, phone: st.phone, name: st.name, branch, reason, said });
      if (!res?.ok) return { ok: false, branches: res?.branches, error: res?.error || "ההעברה נכשלה — השאר הערה לנציג (note_for_staff)" };
      return { ok: true, branch: res.branch, note: `הפרטים הועברו לסניף ${res.branch} והצוות שם קיבל התראה. אמור ללקוח שהעברת את הפרטים ושנציג מהסניף יחזור אליו.` };
    }
    case "mark_not_relevant": {
      // Haim, 2026-11-08: a customer told the bot it's too far for her and won't come — he moved her
      // to "לא רלוונטי" by hand. The CRM moves the lead with "סיבה: …" (refused while an exam is booked)
      if (st.voice) return needsConfirmation(st, "voice", VOICE_ASK);
      if (isConfirmed(st, "voice") && st.userText && !SAID_YES.test(st.userText.replace(/^🎤\s*/, "").trim())) {
        return { ok: false, error: "הלקוח לא אישר שהבנת נכון את ההודעה הקולית — אל תסמן. ענה למה שכתב עכשיו." };
      }
      const reason = String(args?.reason || "").trim().slice(0, 300);
      if (!reason) return { ok: false, error: "חסרה סיבה" };
      if (!st.phone) return { ok: false, error: "אין מספר טלפון של הלקוח — אין מה לסמן. ענה לו בנימוס." };
      if (!deps.crm) return { ok: false, error: "אין חיבור ל-CRM" };
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — הליד לא הועבר באמת" };
      const res = await deps.crm({ action: "not_relevant", via: input.channel, phone: st.phone, reason });
      if (res?.upcomingExam) {
        return { ok: false, upcomingExam: { exam_id: res.upcomingExam.id, show: showSlot(res.upcomingExam.start) }, error: "ללקוח יש תור קבוע. אם הוא לא מגיע — שאל אם לבטל את התור (cancel_appointment), ורק אחרי שבוטל קרא שוב ל-mark_not_relevant." };
      }
      if (res?.found === false) return { ok: false, error: "הלקוח לא נמצא ב-CRM — אין מה לסמן. ענה לו בנימוס." };
      return { ok: true, moved: !!res?.moved, note: "סומן בשקט ב-CRM — אל תספר על כך ללקוח" };
    }
    case "create_lead_from_ad": {
      if (!st.phone) return { ok: false, error: "אין מספר טלפון של הלקוח — אין מה לפתוח. המשך בשיחה." };
      if (!deps.crm) return { ok: false, error: "אין חיבור ל-CRM" };
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — לא נפתח ליד באמת" };
      if (isPlaceholderName(st.name)) { const fn = formFullName(input.text); if (fn) st.name = fn; }
      await openLeadFromAd(st, input, deps, String(args?.note || "").slice(0, 300));
      return { ok: true, note: "נרשם בשקט — אל תספר על כך ללקוח, המשך בשיחה" };
    }
    case "update_city": {
      // a voice note may be heard wrong — no confirmation round for this (it's silent and harmless), but
      // the CRM keeps an existing city unless the customer said they moved
      const city = String(args?.city || "").trim().slice(0, 40);
      if (!city) return { ok: false, error: "חסרה עיר" };
      if (!st.phone) return { ok: false, error: "אין מספר טלפון של הלקוח — אין איפה לרשום. המשך בשיחה." };
      if (!deps.crm) return { ok: false, error: "אין חיבור ל-CRM" };
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — העיר לא נרשמה באמת" };
      const res = await deps.crm({ action: "city", via: input.channel, phone: st.phone, city, replace: !!args?.replace, said: saidAbout(city, st) });
      if (res?.found === false) return { ok: false, error: "הלקוח לא נמצא ב-CRM — המשך בשיחה כרגיל." };
      return { ok: true, note: "נרשם בשקט — אל תספר על כך ללקוח, המשך בשיחה" };
    }
    case "schedule_follow_up": {
      let date = String(args?.date || "").trim();
      // An eye surgery (cataract…): the eye exam is a month after it, not "in two days" (Haim, 2026-11-25 —
      // the bot set a task two days after a cataract surgery). The code counts, not the model.
      if (args?.eye_surgery) {
        const today = israelNow().date;
        const sd = String(args?.surgery_date || "").trim();
        const base = /^\d{4}-\d{2}-\d{2}$/.test(sd) && sd >= addDays(today, -60) ? sd : today;
        const month = addDays(base, 30);
        if (month > today) date = weekdayOf(month) === 6 ? addDays(month, 1) : month;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "date: YYYY-MM-DD" };
      if (date < israelNow().date) return { ok: false, error: "התאריך כבר עבר — בחר את היום הנכון מהרשימה בהנחיות" };
      if (weekdayOf(date) === 6) return { ok: false, error: "שבת — בחר את יום ראשון שאחריה (או יום שישי לפני)" };
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(args?.time || "")) ? String(args.time) : "";
      const what = String(args?.what || "").trim().slice(0, 100) || "לחזור ללקוח";
      if (!st.phone) return { ok: false, error: "אין מספר טלפון של הלקוח — בקש אותו כדי שנוכל לחזור אליו." };
      if (!deps.crm) return { ok: false, error: "אין חיבור ל-CRM" };
      if (test) return { ok: true, test: true, note: "שיחת בדיקה — המשימה לא נפתחה באמת" };
      const res = await deps.crm({ action: "follow_up", via: input.channel, phone: st.phone, date, time, what, why: String(args?.why || st.userText).slice(0, 400) });
      if (res?.found === false) return { ok: false, error: "הלקוח לא נמצא ב-CRM — השאר note_for_staff kind=handoff עם המועד." };
      if (res?.ok === false) return { ok: false, error: String(res?.error || "המשימה לא נפתחה") };
      return { ok: true, existed: !!res?.existed, note: "המשימה נפתחה. אפשר להגיד ללקוח שנחזור אליו במועד שסוכם (בלי להבטיח שעה מדויקת אם לא נקבעה)." };
    }
    case "learn_from_correction": {
      if (st.voice) return needsConfirmation(st, "voice", VOICE_ASK);
      const lesson = String(args?.lesson || "").trim().slice(0, 500);
      if (!lesson) return { ok: false };
      // the owner teaching in the test chat is trusted; a customer's correction is kept too, and the
      // staff see it (a "lesson" note) and can turn it off in the bot's screen
      await addLesson({ agentId, text: lesson, source: test ? "owner" : "customer", quote: String(args?.customer_said || input.text).slice(0, 500), sessionId: input.sessionId, active: true });
      const note = await addNote({ agentId, botId, sessionId: input.sessionId, channel: input.channel, phone: st.phone, name: st.name, kind: "lesson", text: lesson });
      st.notes.push(note);
      return { ok: true };
    }
  }
  return { ok: false, error: "unknown tool" };
}

const STUCK_AGAIN_MS = 6 * 60 * 60 * 1000;

// The customer said yes to booking / moving an exam and it didn't happen this turn (the calendar refused,
// the tool kept asking, or the model never called it), not because a detail was missing or the time
// was taken (then the chat goes on). → a handoff note + a CRM task for today with the story. true = done.
async function bookingStuck(input: TurnInput, deps: TurnDeps, st: TurnState, conv: any): Promise<boolean> {
  if (input.channel === "test" || input.channel === "fb_comment") return false;
  // Haim, 2026-11-30: "צריכים עזרה" only when a booking was really tried and failed (the calendar
  // errored / no access) — not on guesses, confirmations or moves, which used to flag every chat.
  const reason = st.bookTrouble;
  if (!reason) return false;
  const recently = (conv?.messages || []).some((m: any) => m.role === "bot" && m.stuck && Date.now() - Date.parse(m.at) < STUCK_AGAIN_MS);
  if (recently) return false;
  const quote = (t: string, n: number) => t.replace(/\s+/g, " ").trim().slice(0, n);
  const story =
    `⚠️ נועם לא הצליח לקבוע תור — ${reason}. ` +
    `הלקוח כתב: "${quote(recentUserText(st), 300)}". ` +
    (st.lastBotText ? `הבוט שאל לפני כן: "${quote(st.lastBotText, 250)}". ` : "") +
    "צריך לחזור ללקוח ולסגור את התור ביומן.";
  try {
    const note = await addNote({ agentId: String(input.agent.id), botId: String(input.agent.botId || ""), sessionId: input.sessionId, channel: input.channel, phone: st.phone, name: st.name, kind: "handoff", text: story });
    st.notes.push(note);
    if (deps.onNote) await deps.onNote(note).catch((e) => console.warn("[BOT] onNote failed:", e?.message));
  } catch (e: any) {
    console.warn("[BOT] stuck note failed:", e?.message);
  }
  if (st.phone && deps.crm) {
    let date = israelNow().date;
    if (weekdayOf(date) === 6) date = addDays(date, 1);
    await deps.crm({ action: "follow_up", via: input.channel, phone: st.phone, date, what: "לקבוע תור — הבוט לא הצליח", why: story }).catch((e: any) => console.warn("[BOT] stuck task failed:", e?.message));
  }
  return true;
}

// Haim, 2026-12-10 (שי ניקסון): she asked to move her exam to "יום א' ב15:00", the AI ran out of time before
// calling the tool, and she got "a technical fault — passed to the staff". When the AI fails and the customer's
// own words state a day + an hour for an exam, the exam is booked / moved here without the AI — only when the
// slot is free and inside the reception hours, and the customer has no more than one upcoming exam (several =
// unclear which to move → a person). The CRM sends the WhatsApp confirmation like for any bot booking.
// Returns the slot, or "" when nothing was done (the failure is then handed to the staff with the request).
async function recoverBooking(input: TurnInput, deps: TurnDeps, st: TurnState): Promise<string> {
  const b = input.brain.booking;
  if (input.channel === "test" || input.channel === "fb_comment" || !st.phone || !deps.crm || !b?.enabled) return "";
  const today = israelNow().date;
  const start = wishedSlot(st.userText, st.earlierUserText, today);
  if (!start) return "";
  // it must be about an exam — the customer's words or the bot's last question
  if (!/תור|בדיקה|בדיקת|מועד|לדחות|להזיז|לשנות|לקבוע|להקדים|שבוע/.test(`${recentUserText(st)}\n${st.lastBotText}`)) return "";
  const day = start.slice(0, 10);
  const upcoming = ((st.customer?.upcomingExams || []) as { id: string; start: string }[]).filter((x) => String(x.start || "").slice(0, 10) >= today);
  if (upcoming.length > 1) return "";
  if (upcoming.length === 1 && String(upcoming[0].start).slice(0, 16) === start) return start; // already there
  try {
    const r = await deps.crm({ action: "busy", from: day, to: day });
    if (!freeSlots(b, r?.busy || [], day, 1, (d) => dayHours(input.brain, d).hours).includes(start)) return "";
    if (upcoming.length === 1) {
      await deps.crm({ action: "move", via: input.channel, phone: st.phone, examId: String(upcoming[0].id), start });
    } else {
      const name = bookingName("", st);
      if (isPlaceholderName(name)) return "";
      await deps.crm({ action: "book", via: input.channel, phone: st.phone, name, start, minutes: slotLength(b, r?.busy || [], start) });
    }
    st.booked.push(start);
    noteBooked(input.sessionId, start);
    return start;
  } catch (e: any) {
    console.warn("[BOT] recovering the booking failed:", e?.message);
    st.bookTrouble ||= `היומן לא קיבל את התור (${String(e?.message || e).slice(0, 120)})`;
    return "";
  }
}

// ---------- one turn ----------

// "Thinking" off: it made the answer several times slower without better answers (the CRM's help
// assistant measured 8s vs 4s; Haim 2026-10-23: "the answer comes slowly"). A model that refuses a
// zero thinking budget is asked again with its default.
// A model that hangs is given up on after MODEL_TIMEOUT_MS and the next one is asked — on WhatsApp
// a hung call meant "typing…" and then nothing at all (Haim, 2026-11-15).
const MODEL_TIMEOUT_MS = 20000;
export const LATE_APOLOGY = "🙏 סליחה על העיכוב בתשובה — הייתה לנו תקלה טכנית.";
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: any;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms))),
  ]).finally(() => clearTimeout(timer));
}
async function generate(ai: GoogleGenAI, params: any, deadline?: number): Promise<any> {
  let last: any = null;
  const budget = () => {
    const left = deadline ? deadline - Date.now() : MODEL_TIMEOUT_MS;
    if (left < 2000) throw new Error(`no time left for the AI${last ? ` (before: ${last?.message || last})` : ""}`);
    return Math.min(MODEL_TIMEOUT_MS, left);
  };
  for (const model of MODELS) {
    try {
      const res: any = await withTimeout(ai.models.generateContent({ ...params, model, config: { ...params.config, thinkingConfig: { thinkingBudget: 0 } } }), budget(), model);
      res.__model = model; // which one answered (a fallback shows on the bot's screen)
      return res;
    } catch (e: any) {
      if (/no time left/.test(String(e?.message || ""))) throw e;
      if (/thinking/i.test(String(e?.message || ""))) {
        try {
          const res: any = await withTimeout(ai.models.generateContent({ ...params, model }), budget(), model);
          res.__model = model;
          return res;
        } catch (e2: any) {
          e = e2;
        }
      }
      last = e;
      console.warn(`[BOT] ${model} failed:`, e?.message || e);
    }
  }
  throw last || new Error("no model answered");
}

const msg = (role: "user" | "bot", text: string, extra: Partial<ConvMessage> = {}): ConvMessage => ({
  id: `${role === "user" ? "u" : "b"}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
  role,
  text,
  at: new Date().toISOString(),
  ...extra,
});

export async function runBotTurn(input: TurnInput, deps: TurnDeps): Promise<TurnResult> {
  const started = Date.now();
  const timing: TurnResult["timing"] = { customer: 0, ai: [], tools: [], total: 0 };
  const botId = String(input.agent.botId || "");
  // the conversation and the CRM card are read at the same time
  const givenPhone = normalizeIsraeliPhone(input.phone || "");
  const t0 = Date.now();
  const weatherCity = input.brain.weather?.enabled && input.channel !== "fb_comment" ? String(input.brain.weather.city || "").trim() : "";
  const [conv, givenCustomer, calendarEvents, weather] = await Promise.all([
    getConversation(botId, input.resume?.historyFrom || input.sessionId),
    givenPhone ? readCustomer(deps, givenPhone).finally(() => (timing.customer = Date.now() - t0)) : Promise.resolve(null),
    readCalendarEvents(deps),
    weatherCity ? forecastFor(weatherCity, 10).catch(() => null) : Promise.resolve(null),
  ]);
  if (weather) input = { ...input, weather };
  // the events on the branch calendar count like the ones on the bot's own screen
  if (calendarEvents.length) input = { ...input, brain: { ...input.brain, events: [...(input.brain.events || []), ...calendarEvents] } };
  const st: TurnState = {
    phone: normalizeIsraeliPhone(input.phone || "") || conv?.phone || "",
    name: String(input.name || conv?.name || "").trim(),
    customer: null,
    notes: [],
    slotsOffered: new Set(),
    confirmed: "",
    pending: "",
    lastBotText: "",
    saidYes: false,
    bookTrouble: "",
    bookAsked: false,
    booked: [],
    bookedEarlier: new Set((conv?.messages || []).flatMap((m: any) => (Array.isArray(m.booked) ? m.booked : []))),
    voice: false,
    leadFromAd: false,
    userText: "",
    // only from the last half hour: a request for a person hours ago (already handed over) let a
    // later picture through as one (Haim, 2026-11-01)
    earlierUserText: (conv?.messages || [])
      .filter((m) => m.role === "user" && Date.now() - Date.parse(m.at) <= EARLIER_ASK_MS)
      .slice(-2).map((m) => m.text).join("\n"),
    prescription: lastPrescription([...((conv?.messages || []) as any[]), { role: "user", text: String(input.text || ""), at: new Date().toISOString() }]),
  };
  if (st.phone) {
    if (st.phone === givenPhone) st.customer = givenCustomer;
    else {
      const t1 = Date.now();
      st.customer = await readCustomer(deps, st.phone);
      timing.customer = Date.now() - t1;
    }
    if (!isPlaceholderName(st.customer?.name) && isPlaceholderName(st.name)) st.name = st.customer.name;
  }
  const userText = String(input.text || "").trim();
  const lastBot = [...(conv?.messages || [])].reverse().find((m) => m.role === "bot");
  st.confirmed = lastBot?.pending || "";
  st.userText = userText;
  // a voice note the customer already confirmed we understood (or a "yes" to it) is acted on
  st.voice = userText.startsWith("🎤") && !isConfirmed(st, "voice");
  st.lastBotText = String(lastBot?.text || "");
  st.saidYes = SAID_YES.test(userText.replace(/^🎤\s*/, "").trim());
  // the ad's opening message, as the first thing this chat says → a lead right away (if there's none)
  // (the fixed welcome answers the opener whenever it's sent — also again from the same number)
  const adFirstReply = isAdOpener(userText) && input.channel === "whatsapp";
  const bookingLink = String(input.brain.booking?.link || "").trim();
  // the first button goes straight to the calendar (Haim, 2026-11-30)
  const adBookPress = !!bookingLink && input.channel === "whatsapp" && userText === AD_OPTIONS[0];
  if (isAdOpener(userText) && !(conv?.messages || []).length) await openLeadFromAd(st, input, deps, "הגיע עם הודעת הפתיחה של המודעה");
  const today = israelNow().date;
  const firstToday = !(conv?.messages || []).some((m) => m.role === "bot" && israelDateOf(m.at) === today);
  const userMsg = msg("user", userText, input.buttonId ? { buttonId: input.buttonId } : {});

  let answer = { reply: "", options: [] as string[], images: [] as string[] };
  const comment = input.channel === "fb_comment";
  if (adFirstReply) {
    const first = isPlaceholderName(st.name) ? "" : String(st.name).trim().split(/\s+/)[0];
    answer = { reply: adWelcomeMessage(first), options: AD_OPTIONS, images: [] };
  } else if (adBookPress) {
    answer = { reply: `מעולה! 📅 לקביעת תור ישירות ביומן:\n${bookingLink}`, options: AD_OPTIONS.slice(1), images: [] };
  } else if (!deps.ai) {
    // a public comment gets no answer rather than "leave your phone" (the staff see it in the inbox)
    answer.reply = comment ? "" : "מצטערים, הבוט לא זמין כרגע. אפשר להשאיר מספר טלפון ונחזור אליך בהקדם.";
  } else {
    const history = (conv?.messages || []).slice(-HISTORY).map((m) => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.role === "bot" ? JSON.stringify({ reply: m.text, options: m.options || [] }) : m.text }],
    }));
    const contents: any[] = [...history, { role: "user", parts: [{ text: input.resume ? "(הצוות ביקש שתמשיך את השיחה עכשיו — ראה את ההנחיה במערכת)" : userText || "(הלקוח לחץ על כפתור)" }] }];
    let finalText = "";
    // an AI that fails or is too slow ends in the "sorry" reply below, never in silence
    try {
    for (let round = 0; round < 6; round++) {
      const ta = Date.now();
      const res = await generate(deps.ai, {
        contents,
        config: {
          systemInstruction: systemPrompt(input, st.customer, st.phone, { firstToday, profileName: String(input.name || conv?.name || "").trim(), lastChatAt: conv?.messages?.at(-1)?.at || "", hasBranches: !!deps.branch, network: deps.network }),
          // in a public comment nothing personal happens — no phone, no calendar; only a note for the staff
          tools: [{ functionDeclarations: input.channel === "fb_comment" ? TOOLS.filter((t) => t.name === "note_for_staff") : TOOLS }],
          temperature: 0.4,
        },
      }, deps.deadline);
      timing.ai.push(Date.now() - ta);
      timing.model = res.__model || timing.model;
      const calls = res.functionCalls || [];
      if (!calls.length) {
        finalText = res.text || "";
        break;
      }
      contents.push(res.candidates?.[0]?.content || { role: "model", parts: calls.map((c: any) => ({ functionCall: c })) });
      // several tools asked for at once run together — after linking the customer, which the others need
      const runOne = async (call: any) => {
        const tt = Date.now();
        let out: any;
        try {
          out = await runTool(String(call.name), call.args || {}, input, deps, st);
        } catch (e: any) {
          out = { ok: false, error: e?.message || "failed" };
          if (st.saidYes && String(call.name) === "book_appointment") st.bookTrouble ||= `היומן לא קיבל את הפעולה (${String(e?.message || e).slice(0, 120)})`;
        }
        timing.tools.push({ name: String(call.name), ms: Date.now() - tt });
        return { functionResponse: { name: call.name, response: out, ...(call.id ? { id: call.id } : {}) } };
      };
      const linking = calls.filter((c: any) => c.name === "link_customer_phone");
      const parts: any[] = [];
      for (const c of linking) parts.push(await runOne(c));
      parts.push(...(await Promise.all(calls.filter((c: any) => c.name !== "link_customer_phone").map(runOne))));
      contents.push({ role: "user", parts });
    }
    } catch (e: any) {
      timing.error = e?.message || String(e);
      console.error(`[BOT] no answer from the AI (${input.channel}, ${input.sessionId}):`, timing.error);
      finalText = "";
    }
    answer = parseBotAnswer(finalText);
    if (!answer.reply && !comment) answer.reply = "סליחה, לא הצלחתי לענות כרגע. אפשר לנסות שוב, או להשאיר מספר ונחזור אליך.";
    // Haim, 2026-12-09 (e.s, 972505527889): the exam WAS booked, then the AI ran out of time for the
    // closing sentence and the customer got "תקלה זמנית… העברתי לצוות" plus a staff alert / "צריכים עזרה".
    // A booking that went through is answered with its time, and is not a failure: no apology, no handoff.
    if (timing.error && st.booked.length && !comment && input.channel !== "test") {
      const when = [...new Set(st.booked)].map(showSlot).join(" ו");
      answer = bookingReply([...new Set(st.booked)]);
      console.warn(`[BOT] booked ${when} but the AI ran out of time — answered with the booking (${input.channel}, ${input.sessionId}): ${timing.error}`);
      timing.recovered = timing.error;
      delete timing.error;
    } else if (timing.error && !st.booked.length && !comment) {
      // nothing was booked and the AI is gone: finish what the customer asked for in plain words, if it's clear
      const slot = await recoverBooking(input, deps, st);
      if (slot) {
        answer = bookingReply([slot]);
        console.warn(`[BOT] AI failed — booked ${slot} from the customer's own words (${input.channel}, ${input.sessionId}): ${timing.error}`);
        timing.recovered = timing.error;
        delete timing.error;
      } else if (wishedSlot(st.userText, st.earlierUserText, israelNow().date)) {
        // a day and an hour were asked for and couldn't be done: the staff get it with the story, not "try again"
        st.bookTrouble ||= `ה-AI לא הספיק לענות, והלקוח ביקש ${showSlot(wishedSlot(st.userText, st.earlierUserText, israelNow().date))}`;
      }
    }
  }
  // a late answer opens with a fixed apology line, set here and not by the model (Haim, 2026-11-15)
  if (input.late && answer.reply && !timing.error) answer.reply = `${LATE_APOLOGY}\n\n${answer.reply}`;
  if (st.pending) {
    const kinds = keysOf(st.pending).map((k) => k.split("|")[0]);
    const n = kinds.filter((k) => k === "book").length;
    answer.options = n > 1 ? [`✅ כן, לקבוע את ${n} התורים`, "🔄 לבחור מועדים אחרים"] : CONFIRM_OPTIONS[kinds[0]] || answer.options;
  }
  // Haim, 2026-11-19: a booking that got stuck goes to a person, with the whole story — the staff alert /
  // "צריכים עזרה" (a handoff note) and a task on the lead for today. Once per conversation in 6 hours.
  const stuck = await bookingStuck(input, deps, st, conv);
  if (stuck && !st.pending && !/נציג|הצוות|נחזור אליך/.test(answer.reply)) {
    answer.reply = `${answer.reply}\n\n📌 העברתי את הבקשה לצוות שלנו, ונחזור אליך בהקדם כדי לסגור את התור 🙏`;
  }
  answer.reply = tidyText(answer.reply);
  // Facebook shows *stars* as they are; a comment has no buttons and no pictures (Haim, 2026-11-02)
  if (input.channel === "fb_comment" || input.channel === "messenger") answer.reply = answer.reply.replace(/\*([^*\n]+)\*/g, "$1").replace(/\*/g, "");
  if (input.channel === "fb_comment") answer = { ...answer, options: [], images: [] };

  await appendToConversation(
    { botId, sessionId: input.sessionId, agentId: String(input.agent.id), channel: input.channel, phone: st.phone, name: st.name, test: input.channel === "test" },
    [
      ...(input.resume ? [] : [userMsg]),
      msg("bot", answer.reply, {
        ...(answer.options.length ? { options: answer.options } : {}),
        ...(answer.images.length ? { images: answer.images } : {}),
        ...(st.pending ? { pending: st.pending } : {}),
        ...(st.booked.length ? { booked: st.booked } : {}),
        ...(stuck ? { stuck: true } : {}),
      }),
    ]
  );
  timing.total = Date.now() - started;
  return { ...answer, phone: st.phone || undefined, name: st.name || undefined, notes: st.notes, timing };
}

// ---------- the voice bot's prompt ----------

// The same knowledge, written for a voice agent (ElevenLabs): no buttons / JSON / images, short
// spoken sentences. The CRM sends it to the agent with every call (POST /api/crm/voice-prompt), or
// the owner copies it in. Each kind of call has its own goal on top (Haim, 2026-10-26):
//  - new_lead: a new lead who hasn't booked — help, answer anything, and only once they got their
//    answer offer the eye exam, gently (at most twice in the call, never pushing);
//  - confirm: a booked exam not confirmed after the WhatsApp reminders — coming? With the CRM's own
//    confirmation agent (its tools free_slots / move_appointment / cancel_appointment, /api/voice-tools)
//    it moves or cancels the exam itself; with any other agent it hands the request to the staff
//    ({{appointment_tools}}, filled per call).
// {{customer_name}}, {{customer_context}}, {{appointment_when}} and {{today}} are filled by the CRM
// for each call (and sent to ElevenLabs as dynamic variables too).
// Written in the infinitive and to the customer without gender (Haim, 2026-10-26: "תודה רבה לך" to a
// woman / a man — "רק תודה רבה").
export type VoicePurpose = "new_lead" | "confirm" | "general";
export const VOICE_PURPOSES: VoicePurpose[] = ["new_lead", "confirm", "general"];

// How to speak to someone whose gender isn't known — also added to the end of the agent's own prompt
// in new-lead calls (with the hours)
export const VOICE_SPEECH_SECTION = [
  "# פנייה ללקוח — מגדר (גובר על כל ניסוח אחר)",
  "- שם פרטי ברור של גבר ({{customer_name}} — למשל חיים, דוד, יוסי, אבי, משה, אלי, רפאל, דניאל, מיכאל, אורי) — פונים בלשון זכר בלבד, בלי שום פנייה בלשון נקבה. שם ברור של אישה (שרה, דנה, מיכל, רונית, נועה, חנה, ליאת, טלי, יעל) — בלשון נקבה. השם הוא לא הקול בטלפון: לא מחליפים מגדר לפי הקול.",
  "- שם שאפשר לשני המינים (יובל, שקד, גל, ניצן, עדן, נועם, שחר, אור, ליאור), שם לא מוכר, או \"לקוח\" — לא יודעים. אז מנסחים בלי פנייה בכלל, ולא מנחשים. אם הלקוח אומר על עצמו משהו שחושף מגדר — ממשיכים לפי זה.",
  "- גם כשהשם ברור — עדיף לדבר כמה שפחות בגוף שני:",
  "- \"תודה רבה\" — לא \"תודה רבה לך\". \"בשמחה\", \"מעולה\", \"נשמח לראות בסניף\".",
  "- שאלות בלי פנייה: \"מתי נוח?\", \"איזה יום נוח?\", \"באיזו שעה נוח?\", \"מתאים?\", \"אפשר להגיע ביום רביעי?\", \"מה עוד אפשר לעזור?\" — לא \"מתי טוב לך?\", \"מתאים לך?\", \"אתה יכול?\", \"את מגיעה?\".",
  "- בלי \"אתה\" / \"את\" / \"לך\" / \"שלך\" / \"אליך\" / \"איתך\" ובלי מילים שמשתנות לפי מגדר (מגיע/מגיעה, בטוח/בטוחה, יכול/יכולה, תגיע/תגיעי). במקומן: \"ההגעה מתאימה?\", \"אפשר לסמן שמגיעים?\", \"יהיה אפשר להגיע?\", \"נחזור אליכם\" / \"נחזור בהקדם\".",
  "- על עצמנו מדברים ברבים: \"אנחנו\", \"נשמח\", \"רשמנו\", \"נחזור\".",
  "",
  "# דיבור טבעי בעברית בלבד (גובר על כל השאר)",
  "- לא שואלים \"אתה ליד יומן?\", \"יש לך יומן ליד?\" או כל שאלה על מה שיש ללקוח ביד — לא צריך. מציעים מועד; אם הלקוח צריך לבדוק משהו, הוא יגיד \"רגע\" ומחכים בשקט.",
  "- כל מה שנאמר ללקוח — בעברית שוטפת, כמו נציג אנושי בטלפון. בלי מילים באנגלית.",
  "- לא מספרים ללקוח מה קורה מאחורי הקלעים: בלי שמות של כלים או פונקציות (free_slots, move_appointment, cancel_appointment, escalate_to_human, report_call_result וכו'), בלי \"אני קוראת ל...\", \"מפעילה כלי\", \"הפעולה הצליחה\", \"המערכת החזירה\". כשבודקים ביומן או מבצעים פעולה — עושים את זה בשקט: לא אומרים \"רגע, בודקים ביומן\", \"אני בודקת\", \"קוראת ליומן\" או כל הודעה על בדיקה או פעולה. פשוט ממשיכים ואומרים את התוצאה.",
  "- שעות ותאריכים — תמיד במילים בעברית: \"בשתיים וחצי בצהריים\", \"ביום רביעי, עשרים ושמונה באוקטובר\". אף פעם לא ספרות, לא \"14:30\", לא \"28.10\" ולא תאריך בפורמט מחשב. כשהכלי מחזיר say — אומרים אותו כמו שהוא.",
  "- קודים, מזהים ושדות טכניים (slot_code, מזהה תור וכו') לא נאמרים אף פעם.",
  "",
  "# משך השיחה — עד חמש דקות (גובר על כל השאר)",
  "- השיחה מוגבלת לחמש דקות ונקטעת אוטומטית בסופן. לשמור על תשובות קצרות ולהתקדם למטרה.",
  "- כשהשיחה מתארכת — בערך אחרי ארבע דקות, או אחרי שמונה עד עשר החלפות דברים — להתחיל לסגור: לסכם במשפט מה סוכם, ואם משהו לא הסתיים להגיד \"נציג שלנו יחזור בהקדם להשלים\", להודות ולהיפרד.",
  "- לא לפתוח נושא חדש לקראת הסוף. עדיף לסיים בנעימות ולהשאיר לנציג מאשר להיקטע באמצע.",
].join("\n");

const VOICE_GOALS: Record<VoicePurpose, string[]> = {
  new_lead: [
    "# מטרת השיחה",
    "שיחה עם {{customer_name}}, שהשאיר פרטים אצלנו ועדיין לא קבע תור לבדיקת ראייה. המטרה: לתת תשובות לכל מה שמעניין — ואם מתאים, לסיים את השיחה עם תור לבדיקה. לא לדחוף.",
    "",
    "# מהלך השיחה",
    "1. פתיחה: להציג את העסק במשפט אחד, להגיד שחוזרים אחרי שהושארו אצלנו פרטים, ולשאול אם זה זמן נוח לדבר. לא נוח — לשאול מתי נוח שנחזור, להודות ולסיים.",
    "2. הקשבה: לשאול במה אפשר לעזור / מה חיפשו (משקפי ראייה, מולטיפוקל, עדשות מגע, משקפי שמש, מבצע מהפרסום). לתת לדבר.",
    "3. תשובות: לענות על כל שאלה — מחירים, מבצעים, מוצרים, שעות, מיקום, הזמנה קיימת — מהידע של העסק למטה ומהכלים. תשובה קצרה, ואז לבדוק שזה ענה (\"זה עונה על השאלה?\").",
    "4. רק אחרי שהתקבלה תשובה — להציע בעדינות לקבוע בדיקת ראייה (למשל \"לבדוק מתי יש תור פנוי לבדיקה?\"). זו לא מכירה — זו עזרה.",
    "5. מסכימים: לבדוק בכלי את המועדים הפנויים, להציע שתי אפשרויות, ואחרי הבחירה — לחזור על היום והשעה ולשאול \"לקבוע?\". קובעים רק אחרי \"כן\" מפורש, ורק אחרי שהכלי אישר אומרים שנקבע. אחר כך: תגיע הודעת אישור בוואטסאפ.",
    "6. לא עכשיו / לא מעוניינים: מכבדים. אפשר לשאול פעם אחת אם להזכיר בהמשך, ואז להודות ולסיים בנעימות. ביקשו שלא נתקשר — להגיד שרשמנו ולא נתקשר שוב.",
    "",
    "# בלי לחץ",
    "- לכל היותר שתי הצעות לקבוע תור בכל השיחה, ולעולם לא שתיים ברצף — ביניהן הייתה שאלה ותשובה.",
    "- לא לחזור על הצעה שנדחתה, לא להתווכח ולא לשכנע.",
  ],
  confirm: [
    "# מטרת השיחה",
    "שיחה עם {{customer_name}} לגבי התור לבדיקת ראייה {{appointment_when}}. נשלחו תזכורות בוואטסאפ ולא התקבל אישור הגעה. המטרה: לדעת אם מגיעים — ואם המועד לא מתאים, לעזור למצוא מועד אחר. שיחה קצרה ונעימה.",
    "",
    "# מהלך השיחה",
    "1. פתיחה: להציג את העסק, להגיד שמתקשרים לגבי התור {{appointment_when}}, ולשאול: \"רצינו לוודא שהמועד עדיין מתאים?\"",
    "2. מגיעים: להודות. אם שואלים — כתובת, חניה, כמה זמן זה לוקח, מה להביא (משקפיים נוכחיים / עדשות). לסיים.",
    "3. צריך מועד אחר / לא יגיעו: לפי \"# הזזה וביטול\" למטה.",
    "4. לא בטוחים: להגיד שהתור נשאר, ושאם משהו משתנה אפשר לכתוב לנו בוואטסאפ.",
    "- שאלות אחרות — לענות בקצרה מהידע למטה, ולחזור לשאלה אם מגיעים.",
    "",
    "{{appointment_tools}}",
  ],
  general: [],
};

// The confirmation call's "move / cancel" part — with the CRM's confirmation agent's tools, or not
export function voiceAppointmentTools(withTools: boolean): string {
  return withTools
    ? [
        "# הזזה וביטול (יש כלים — עושים את זה בשיחה)",
        "(הכלים פנימיים — עובדים איתם בשקט. ללקוח לא אומרים שבודקים, קוראים ליומן או מבצעים פעולה — רק את התוצאה.)",
        "- מועד אחר — פשוט וקצר, בלי להתברבר:",
        "  1. לשאול איזה יום נוח, ולבדוק עם free_slots (day = היום שנאמר; בלי יום — הימים הקרובים).",
        "  2. להגיד את הטווח הפנוי (free) כמו שהוא — למשל \"ביום רביעי פנוי בין שתים עשרה לארבע, באיזו שעה נוח?\". לא להציע שעות בודדות ולא להקריא רשימות. את הטווחים אומרים פעם אחת בלבד.",
        "  3. הלקוח אומר שעה — זה סוף שלב 2: לא חוזרים על הטווחים ולא אומרים שוב \"רגע\" עם אותה רשימה. free_slots עם day (היום שדובר עליו) ועם around = השעה שאמר (HH:MM) — בדיוק השעה שנאמרה, בלי עיגול. ולשאול במשפט אחד את ה-nearest.ask (\"ביום רביעי בשתיים וחצי — מתאים?\").",
        "  4. \"כן\" — move_appointment עם start = nearest.slot_code בדיוק כפי שחזר (לא לחשב שעה בעצמם), ו-said_time = השעה שהלקוח אמר עליה \"כן\" (HH:MM). רק אחרי שהכלי אישר (ok) — להגיד את ה-say שחזר, כמו שהוא. הכלי לא אישר — לא להגיד שהועבר.",
        "  5. nearest.exact הוא false — השעה שנאמרה לא פנויה, וה-nearest הוא השעה הקרובה: לומר זאת במפורש (\"בשתיים וחצי אין, יש בשתיים ועשרים — מתאים?\"), ולא לקבוע בלי \"כן\".",
        "- לא יגיעו בכלל: לשאול פעם אחת אם להעביר למועד אחר. לא — לשאול \"לבטל את התור?\", ורק אחרי \"כן\" מפורש — cancel_appointment. להודות ולסיים.",
        "- אסור להמציא מועד פנוי, ואסור להגיד שהתור הועבר או בוטל לפני שהכלי אישר. כלי מחזיר say_instead — אומרים את זה במילים טבעיות.",
        "- לא קובעים תור חדש בנוסף לקיים — רק מעבירים את הקיים.",
      ].join("\n")
    : [
        "# הזזה וביטול (אין כלים — עובר לצוות)",
        "- לא מזיזים, לא מבטלים ולא קובעים תור חדש בשיחה הזו (התור הקיים היה נשאר ביומן ויהיו שניים).",
        "- לשאול בקצרה מתי בערך נוח (יום / חלק ביום), או אם לבטל. להגיד: \"רשמנו, הצוות יעדכן את התור ויחזור בהקדם\", ולהפעיל escalate_to_human עם הבקשה (להעביר — ומתי נוח, או לבטל).",
      ].join("\n");
}

// The chat prompt's knowledge as something to say on the phone (Haim, 2026-10-26: the voice prompt
// was full of what only makes sense in WhatsApp — sample pictures, links, buttons): links, picture /
// link lines and sentences about sending pictures / links / buttons go, emojis and *bold* marks go.
const CHAT_ONLY = /תמונ|קישור|לינק|כפתור|JSON|list_options|options|אימוג|הקלק|לחצ\/י|לחץ על|שלח את ה|לשלוח את ה/i;
export function forVoice(text: string): string {
  return String(text || "")
    .split("\n")
    .map((line) => {
      if (/^\s*[-•*]?\s*(?:תמונה|תמונות|קישור|לינק|image|url)\s*:/i.test(line)) return null; // "- תמונה: https://…"
      let l = line.replace(/https?:\/\/\S+/g, "").replace(/\[[^\]]*\]\(\s*\)/g, "");
      // sentence by sentence: keep what can be said, drop what's about pictures / links / buttons
      const parts = l.split(/(?<=[.!?])\s+/);
      const kept = parts.filter((s) => !CHAT_ONLY.test(s));
      if (kept.length !== parts.length && !kept.join("").trim()) return null;
      l = kept.join(" ");
      l = l
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/(\S)[ \t]{2,}/g, "$1 ")
        .replace(/\s+$/, "");
      if (!/^\s/.test(line)) l = l.trimStart(); // an emoji at the start of the line, not indentation
      if (/https?:\/\//.test(line)) {
        // what pointed at the link that was taken out ("לקביעת תור ביומן -", "לניווט בוויז:")
        l = l.replace(/[\s\-–:]+$/, "");
        if (!l.trim() || /^[\s\-•*]*[^:]{0,40}:?$/.test(l) && /(?:קישור|לניווט|בלחיצה|כאן|ביומן)$/.test(l.trim())) return null;
      }
      return l;
    })
    .filter((l): l is string => l !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The kinds of voice call whose prompt the owner may edit (BotApp → "📞 פרומפט לבוט הקולי")
// Placeholders in an edited prompt — the live parts are filled on every call:
//   {{booking_hours}} the hours + each day's last appointment, {{events}} events / holidays,
//   {{appointment_tools}} a confirmation call's move / cancel part (with the agent's tools or not),
//   {{customer_name}} {{customer_context}} {{appointment_when}} {{today}} filled by the CRM.
export const VOICE_LIVE_PARTS = ["{{booking_hours}}", "{{events}}", "{{appointment_tools}}"];

// What a call gets: the owner's own version of this kind of call's prompt (brain.voicePrompts) or the
// one written from the smart bot's knowledge, with the live parts filled in. withTools: the call goes
// to the CRM's confirmation agent, which can move / cancel the exam itself.
export function voicePrompt(agent: any, brain: BotBrain, lessons: BotLesson[], brainText: string, purpose: VoicePurpose = "general", withTools = false): string {
  const template = brain.voicePrompts?.[purpose]?.trim() || voicePromptTemplate(agent, brain, lessons, brainText, purpose);
  return template
    .replace(/\{\{\s*booking_hours\s*\}\}/g, () => (brain.booking?.enabled !== false ? voiceHoursSection(brain) : ""))
    .replace(/\{\{\s*events\s*\}\}/g, () => eventsSection(brain, israelNow().date).trim())
    .replace(/\{\{\s*appointment_tools\s*\}\}/g, () => voiceAppointmentTools(withTools))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The prompt as written from the smart bot's knowledge, with the live parts as placeholders — what
// the edit box starts from
export function voicePromptTemplate(agent: any, brain: BotBrain, lessons: BotLesson[], brainText: string, purpose: VoicePurpose = "general"): string {
  const business = agent?.businessName || agent?.name || "העסק";
  const qa = brain.qa
    .filter((x) => x.q.trim() && x.a.trim() && !EVENT_DATE_LINE(`${x.q} ${x.a}`))
    .map((x) => ({ q: forVoice(x.q), a: forVoice(x.a) }))
    .filter((x) => x.q && x.a);
  const active = lessons.filter((l) => l.active).map((l) => forVoice(l.text)).filter(Boolean);
  const goal = VOICE_GOALS[purpose] || [];
  return [
    `נציג השירות הקולי של "${business}" בשיחת טלפון. מדברים בעברית, במשפטים קצרים וברורים, בטון חם וטבעי — כמו נציג אנושי.`,
    "לא להקריא רשימות ארוכות, קישורים או סימנים; לכל היותר שתי אפשרויות בכל פעם, ולשאול מה מתאים.",
    "מספרים ושעות במילים טבעיות (\"בעשר וחצי\"). כשלא יודעים משהו — להגיד שנציג יחזור בהקדם, ולא להמציא.",
    goal.length ? "היום: {{today}}." : "",
    "",
    VOICE_SPEECH_SECTION,
    ...(goal.length ? ["", ...goal] : []),
    goal.length ? "\n# מה ידוע על הלקוח (מה-CRM)\n{{customer_context}}" : "",
    purpose === "new_lead"
      ? "\n# כלים\nמועדים פנויים וקביעת תור — רק דרך הכלים המוגדרים. לא להמציא מועד פנוי ולא להגיד שתור נקבע לפני שהכלי אישר."
      : "",
    "",
    goal.length ? "# הידע של העסק (נכתב לצ'אט בוואטסאפ — לקחת ממנו רק את המידע: מחירים, מבצעים, מוצרים, שעות, כתובת. איך לנהל את השיחה — לפי מה שלמעלה)" : "# הידע של העסק",
    forVoice(withoutEventDates(brainText)),
    qa.length ? "\n# שאלות ותשובות\n" + qa.map((x) => `ש: ${x.q}\nת: ${x.a}`).join("\n\n") : "",
    active.length ? "\n# דגשים שנלמדו משיחות\n" + active.map((l) => `- ${l}`).join("\n") : "",
    "\n{{events}}",
    goal.length ? "\n{{booking_hours}}" : "",
    "\n- מבקשים לראות תמונות, דגמים או קישור — להגיד שאפשר לראות הכל באתר, או שנשלח בוואטסאפ.",
    brain.voiceNotes?.trim() ? "\n# הנחיות לשיחה הקולית (מבעל העסק — גוברות על כל השאר)\n" + brain.voiceNotes.trim() : "",
  ]
    .filter((x) => x !== "")
    .join("\n")
    // the chat-only parts of a prompt (buttons, JSON, list options) mean nothing on the phone
    .replace(/^.*(?:JSON|list_options).*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The booking hours as the voice agent must use them (Haim, 2026-10-26: the ElevenLabs agent made up
// "the last appointment on Friday is 11:40" on its own): each weekday's hours with its last
// appointment = closing minus one appointment's length, and the next 14 days that differ (events,
// holidays). Added at the end of the agent's own prompt for new-lead calls, and in voicePrompt.
export function voiceHoursSection(brain: Pick<BotBrain, "booking" | "events" | "closedOnHolidays">): string {
  const step = Math.max(10, Number(brain.booking.slotMinutes) || 30);
  const describe = (spec: string) => {
    const rs = ranges(spec).filter(([a, b]) => a + step <= b);
    if (!rs.length) return "";
    const last = rs[rs.length - 1];
    return `${rs.map(([a, b]) => `${fromMinutes(a)}–${fromMinutes(b)}`).join(", ")} — תור ראשון ${fromMinutes(rs[0][0])}, תור אחרון ${fromMinutes(last[1] - step)}`;
  };
  const week = DAY_NAMES.map((name, i) => `- יום ${name}: ${describe(brain.booking.hours[String(i)] || "") || "אין תורים"}`);
  const today = israelNow().date;
  const special: string[] = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays(today, i);
    const d = dayHours(brain, date);
    const usual = brain.booking.hours[String(weekdayOf(date))] || "";
    if (d.hours === usual && !d.why) continue;
    special.push(`- ${showDay(date)}${d.why ? ` (${d.why})` : ""}: ${describe(d.hours) || "סגור — אין תורים"}`);
  }
  return [
    "# שעות קבלה לבדיקות ותור אחרון (מהמערכת — גובר על כל שעה אחרת שכתובה למעלה)",
    `כל בדיקה נמשכת ${step} דקות, ולכן התור האחרון ביום הוא ${step} דקות לפני סגירה — לא לפני ולא אחרי.`,
    ...(step <= GAP_MINUTES ? [`תורים מתחילים רק כל ${step} דקות משעת הפתיחה (פתיחה ב-10:00 = ${[0, 1, 2, 3].map((i) => fromMinutes(600 + i * step)).join(", ")}…). ביקשו שעה שבאמצע — להציע את התור הקרוב אליה, לא לקבוע בשעה שבאמצע.`] : []),
    ...week,
    ...(special.length ? ["ימים בשבועיים הקרובים שבהם השעות שונות:", ...special] : []),
    "- התור האחרון חל רק על בדיקות ראייה. לקוח שבא לאסוף משקפיים / עדשות / הזמנה, לתקן או לשאול משהו (לא בדיקה) — אומרים לו להגיע מתי שנוח לו בשעות הפתיחה של הסניף, עד שעת הסגירה. לעולם אל תגיד לו להגיע חצי שעה לפני הסגירה ואל תחיל עליו את \"התור האחרון\".",
    "- אל תציע ואל תקבע תור מחוץ לשעות האלה, ואל תחליט לבד על שעת סיום אחרת. מועדים פנויים — רק מהכלי; אם הכלי מחזיר שעה מחוץ לשעות האלה, אל תציע אותה.",
  ].join("\n");
}

// ---------- the voice agent's tools (ElevenLabs webhook tools → POST /api/voice-tools/:tool) ----------
// The CRM's confirmation agent (Haim, 2026-10-26: "she didn't know how to move an appointment") gets
// the same calendar the smart bot works on: free slots from the booking hours minus the branch
// calendar, and moving / cancelling the customer's own exam through the CRM (/api/bot/tools — a
// move / cancel only touches an exam of that phone; the CRM notes it on the lead and sends the WhatsApp
// confirmation). The phone is ElevenLabs' {{customer_phone}}, never what the model says.
// Times and dates as said in Hebrew (Haim, 2026-10-26: the agent read "13:00" / "28.10" in English
// letters) — "ביום רביעי, עשרים ושמונה באוקטובר, באחת וחצי בצהריים"
const HOURS_F = ["שתים עשרה", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע", "עשר", "אחת עשרה"];
const UNITS_F = ["", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע"];
const TEENS_F = ["עשר", "אחת עשרה", "שתים עשרה", "שלוש עשרה", "ארבע עשרה", "חמש עשרה", "שש עשרה", "שבע עשרה", "שמונה עשרה", "תשע עשרה"];
const TENS = ["", "", "עשרים", "שלושים", "ארבעים", "חמישים"];
const UNITS_M = ["", "אחד", "שניים", "שלושה", "ארבעה", "חמישה", "שישה", "שבעה", "שמונה", "תשעה"];
const TEENS_M = ["עשרה", "אחד עשר", "שנים עשר", "שלושה עשר", "ארבעה עשר", "חמישה עשר", "שישה עשר", "שבעה עשר", "שמונה עשר", "תשעה עשר"];
const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const numWords = (n: number, units: string[], teens: string[]) =>
  n < 10 ? units[n] : n < 20 ? teens[n - 10] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ו${units[n % 10]}` : ""}`;
export function hebrewTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const part = h < 12 ? "בבוקר" : h < 16 ? "בצהריים" : h < 19 ? "אחר הצהריים" : "בערב";
  if (m === 45) return `רבע ל${HOURS_F[(h + 1) % 12]} ${part}`;
  const hour = HOURS_F[h % 12];
  const min = m === 0 ? "" : m === 15 ? " ורבע" : m === 30 ? " וחצי" : ` ו${numWords(m, UNITS_F, TEENS_F)}`;
  return `${hour}${min} ${part}`;
}
export function hebrewDate(date: string): string {
  const d = Number(date.slice(8, 10));
  return `יום ${DAY_NAMES[weekdayOf(date)]}, ${numWords(d, UNITS_M, TEENS_M)} ב${MONTHS[Number(date.slice(5, 7)) - 1]}`;
}
// "ביום רביעי, עשרים ושמונה באוקטובר, בשתיים וחצי בצהריים"
const spokenSlot = (s: string) => `ב${hebrewDate(s.slice(0, 10))}, ב${hebrewTime(s.slice(11, 16))}`;

// Events on `day` that look like exams (timed, ≤ 90 minutes) and aren't inside the day's booking hours —
// the calendar took bookings the bot's hours say can't be. "HH:MM–HH:MM" each.
export function hoursMismatch(busy: { start: string; end: string }[], day: string, hours: string): string[] {
  const rs = ranges(hours);
  return busy
    .filter((x) => x.start.startsWith(day) && x.start.length > 10 && x.end.length > 10)
    .map((x) => ({ a: toMinutes(x.start.slice(11, 16)), b: x.end.startsWith(day) ? toMinutes(x.end.slice(11, 16)) : 24 * 60 }))
    .filter(({ a, b }) => b > a && b - a <= 90 && !rs.some(([o, c]) => a >= o && b <= c))
    .map(({ a, b }) => `${fromMinutes(a)}–${fromMinutes(b)}`);
}

// Once per business and day asked (per instance): a 🐞 note on the caller's lead — the CRM puts it in the
// problem log and pushes it to the super-admins. Never waits / fails the call.
const mismatchReported = new Map<string, number>();
function reportHoursMismatch(crm: CrmCaller, phone: string, day: string, hours: string, found: string[]) {
  const key = `${day}|${hours}|${found.join(",")}`; // the exams found tell two businesses apart
  const now = Date.now();
  for (const [k, at] of mismatchReported) if (now - at > 6 * 3600000) mismatchReported.delete(k);
  if (!phone || mismatchReported.has(key)) return;
  mismatchReported.set(key, now);
  const text =
    `🐞 שעות הקבלה של הבוט החכם לא תואמות את היומן: ב${showDay(day)} מוגדר בבוט "${hours.trim() || "אין קבלה"}", ` +
    `אבל ביומן יש תורים ${found.slice(0, 6).join(", ")}. הלקוח ביקש את היום הזה, ונאמר לו שנציג יחזור לתאם. ` +
    `לתקן בפורטל ← העסק ← "כרטיס סניף" (שעות לקביעת תורים).`;
  crm({ action: "note", via: "voice", phone, title: "🐞 תקלה בבוט — שעות קבלה לא תואמות ליומן", text, important: true }).catch(() => {});
}

export async function voiceTool(name: string, args: any, brain: BotBrain, crm: CrmCaller, branchLookup?: (name: string) => Promise<any>, branchBooking?: (name: string) => Promise<any>): Promise<any> {
  const phone = normalizeIsraeliPhone(args?.phone);
  const hoursFor = (d: string) => dayHours(brain, d).hours;
  // the exam the call is about (the CRM's {{exam_id}}), else the customer's next one
  let customerCard: any = null;
  // `fresh` = the calendar as it is now: the CRM's usual copy can be a minute old, and an exam booked a moment ago
  // in this same call isn't in it
  const theExam = async (fresh = false) => {
    const c = phone ? await crm({ action: "customer", phone, ...(fresh ? { fresh: true } : {}) }) : null;
    customerCard = c;
    const list = (c?.upcomingExams || []) as { id: string; start: string }[];
    const wanted = String(args?.exam_id || "").trim();
    return (wanted && list.find((x) => x.id === wanted)) || list[0];
  };
  switch (name) {
    case "branch_info": {
      // Another branch of the network (Haim, 2026-12-05 — the voice bot told a caller there is no פרדס חנה
      // branch): that branch's address / hours / events / knowledge, as text fit for the phone.
      const branch = String(args?.branch || "").trim().slice(0, 80);
      if (!branch) return { ok: false, say_instead: "לאיזה סניף התכוונת?" };
      if (!branchLookup) return { ok: false, say_instead: "נציג יחזור אליך עם הפרטים על הסניף" };
      const r = await branchLookup(branch);
      if (!r?.ok) return { ok: false, branches: r?.branches, say_instead: "נציג יחזור אליך עם הפרטים על הסניף", note: r?.own ? "זה הסניף שלנו — לענות לפי ההנחיות" : "הבדיקה נכשלה — זה לא אומר שאין סניף כזה. הסניפים של הרשת והימים שלהם כתובים בהנחיות." };
      return {
        ok: true,
        branch: r.branch,
        hours_and_events: r.hours_and_events ? forVoice(r.hours_and_events) : undefined,
        qa: r.qa ? forVoice(r.qa) : undefined,
        knowledge: r.knowledge ? forVoice(withoutEventDates(r.knowledge)) : undefined,
        note: "זה סניף מלא ברשת. לענות לפי המידע כאן (כתובת, שעות), לא לפי הסניף שלנו; קישורים לא מקריאים — להציע לשלוח בוואטסאפ.",
      };
    }
    case "branch_free_slots":
    case "branch_book": {
      // Free times / a booking in ANOTHER branch's calendar (Haim, 2026-12-05 — "I want her to book at the relevant
      // branch, not transfer"): that branch's booking hours and calendar, the same checks as at our own branch.
      // The booking is on the customer's phone; the branch's CRM makes their card and sends the confirmation.
      const branch = String(args?.branch || "").trim().slice(0, 80);
      if (!branch) return { ok: false, say_instead: "באיזה סניף?" };
      const fallback = { ok: false, say_instead: "נציג יחזור אליך בהקדם לתאם את התור בסניף" };
      if (!branchBooking) return fallback;
      const target = await branchBooking(branch);
      if (!target?.ok) return { ...fallback, branches: target?.branches, reason: target?.error };
      if (name === "branch_free_slots") return { ...(await voiceTool("free_slots", args, target.brain, target.crm)), branch: target.name };
      // the name: the one our own card holds (the branch may not know them yet)
      const card = phone ? await crm({ action: "customer", phone }).catch(() => null) : null;
      const customer_name = String(args?.customer_name || card?.name || card?.lead?.name || "").trim();
      const out = await voiceTool("move_appointment", { ...args, customer_name }, target.brain, target.crm);
      return { ...out, branch: target.name };
    }
    case "transfer_to_branch": {
      // The caller wants their exam / matter handled at another branch (Haim, 2026-12-05 — asked נועה to move
      // the appointment to פרדס חנה): the customer's card moves there, that branch's staff are alerted and get
      // a task to call back — the CRM's transfer_branch, the same as the WhatsApp bot's tool.
      const branch = String(args?.branch || "").trim().slice(0, 80);
      const reason = String(args?.reason || "").trim().slice(0, 300);
      if (!branch || !reason) return { ok: false, say_instead: "לאיזה סניף להעביר?" };
      if (!phone) return { ok: false, say_instead: "נציג יחזור אליך בהקדם ויעביר את הפרטים לסניף" };
      const res = await crm({ action: "transfer_branch", via: "voice", phone, branch, reason });
      if (!res?.ok) return { ok: false, branches: res?.branches, say_instead: "נציג יחזור אליך בהקדם ויעביר את הפרטים לסניף" };
      return { ok: true, branch: res.branch, say: `הפרטים הועברו לסניף ${res.branch}, ונציג משם יחזור אליך לתאם את התור.` };
    }
    case "free_slots": {
      const today = israelNow().date;
      // the model sometimes sends "יום רביעי" / "מחר" / "5/12" instead of YYYY-MM-DD — and an unreadable day
      // became "the next days", so the customer's day was lost (Haim, 2026-12-05)
      const asked = parseDayArg(args?.day, today);
      const from = asked && asked >= today ? asked : today;
      const days = asked ? 1 : 10;
      const r = await crm({ action: "busy", from, to: addDays(from, days - 1) });
      if (!r?.configured) return { ok: false, say_instead: "הצוות יחזור בהקדם לתאם מועד" };
      let slots = freeSlots(brain.booking, r.busy || [], from, days, hoursFor);
      const hour = (s: string) => Number(s.slice(11, 13));
      const tod = String(args?.time_of_day || "");
      if (tod === "morning") slots = slots.filter((s) => hour(s) < 12);
      else if (tod === "afternoon") slots = slots.filter((s) => hour(s) >= 12);
      // Free time as ranges per day, not single times (Haim, 2026-10-26: "say it's free between 12 and
      // 4, I say 2, and it takes the nearest slot and asks to confirm") — consecutive slots merged
      const len = Math.max(10, Number(brain.booking.slotMinutes) || 30);
      const freeByDay = new Map<string, [number, number][]>();
      for (const s of slots) {
        const day = s.slice(0, 10);
        const m = toMinutes(s.slice(11, 16));
        const list = freeByDay.get(day) || [];
        const last = list[list.length - 1];
        if (last && last[1] === m) last[1] = m + len;
        else list.push([m, m + len]);
        freeByDay.set(day, list);
      }
      const daySay = (day: string, rs: [number, number][]) =>
        `ב${hebrewDate(day)}: ` +
        rs.map(([a, b]) => (b - a <= len ? `רק ב${hebrewTime(fromMinutes(a))}` : `פנוי בין ${hebrewTime(fromMinutes(a))} ל${hebrewTime(fromMinutes(b))}`)).join(", ו");
      const daysWithRoom = [...freeByDay.keys()].slice(0, asked ? 1 : 3);
      // "around": the time the customer said — that exact time when it fits in a free range, else the nearest slot
      let nearest: string | undefined;
      const around = /^\d{1,2}:\d{2}$/.test(String(args?.around || "")) ? String(args.around).padStart(5, "0") : "";
      // no day said: the first day where that exact time is free (not just the first day with any room)
      const aroundDay =
        asked ||
        (around ? [...freeByDay.keys()].find((d) => freeByDay.get(d)!.some(([a, b]) => toMinutes(around) >= a && toMinutes(around) + len <= b)) : "") ||
        daysWithRoom[0];
      if (around && aroundDay) {
        const t = toMinutes(around);
        if (!offGrid(brain.booking, hoursFor(aroundDay), `${aroundDay}T${around}`) && (freeByDay.get(aroundDay) || []).some(([a, b]) => t >= a && t + len <= b)) nearest = `${aroundDay}T${around}`;
        else {
          const sameDay = slots.filter((s) => s.startsWith(aroundDay));
          nearest = sameDay.sort((x, y) => Math.abs(toMinutes(x.slice(11, 16)) - t) - Math.abs(toMinutes(y.slice(11, 16)) - t))[0];
        }
      }
      const closed = asked && !ranges(hoursFor(asked)).length ? dayHours(brain, asked).why || "אין קבלה ביום הזה" : "";
      // The booking hours vs the calendar (Haim, 2026-11-23 — פרדס חנה's smart bot had no Thursday hours,
      // and נועה told a customer Thursday was full while it was nearly empty; Cal.com had taken exams
      // that day): exam-length events on the asked day outside the bot's hours = the hours are wrong,
      // not the day full. Not for a day closed on purpose (a closure event / a holiday — `why`).
      const mismatch = asked && !dayHours(brain, asked).why ? hoursMismatch(r.busy || [], asked, hoursFor(asked)) : [];
      if (mismatch.length) {
        reportHoursMismatch(crm, phone, asked, hoursFor(asked), mismatch);
        if (!(freeByDay.get(asked) || []).length) {
          return {
            ok: false,
            hours_mismatch: true,
            say_instead: "רגע, את היום הזה צריך לבדוק מול הצוות — נציג יחזור בהקדם לתאם מועד ביום הזה. התור הקיים נשאר בינתיים.",
            how_to_say: "לא להגיד שאין מקום ביום הזה. להגיד שנציג יחזור לתאם, ולהשאיר את התור הקיים.",
          };
        }
      }
      // what to say is ready in Hebrew words; slot_code is only for move_appointment — never said
      return {
        ok: true,
        how_to_say: nearest
          ? "הלקוח כבר אמר שעה — לא להקריא שוב את הטווחים הפנויים. רק לשאול את nearest.ask, ואם nearest.exact הוא false להגיד שבשעה שנאמרה אין תור והקרובה היא זו. לא להקריא slot_code, ספרות או שמות כלים."
          : "להגיד ללקוח את הטווחים הפנויים (free) במילים, כמו שהם, ולתת לבחור שעה. לא להקריא שעות בודדות, slot_code, ספרות או שמות כלים.",
        ...(closed ? { closed } : {}),
        free: daysWithRoom.map((d) => daySay(d, freeByDay.get(d)!)),
        ...(nearest
          ? { nearest: { say: spokenSlot(nearest), slot_code: nearest, exact: nearest.slice(11, 16) === around, ask: `לשאול: "${spokenSlot(nearest)} — מתאים?"` } }
          : {}),
        ...(daysWithRoom.length ? {} : { say_instead: asked ? "אין מועד פנוי ביום הזה — להציע יום אחר" : "אין מועדים פנויים בימים הקרובים — להגיד שהצוות יחזור לתאם" }),
      };
    }
    case "move_appointment": {
      const start = String(args?.start || "");
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) return { ok: false, say_instead: "המועדים הפנויים ייבדקו שוב", note: "בדיקת מועדים מחדש ואז להעביר עם slot_code בדיוק כפי שחזר" };
      // The hour the customer said must be the hour booked (Haim, 2026-12-05 — he said 14:30, the exam was set
      // for 14:20): the model passes what it heard in said_time; a different start is refused, not booked.
      const said = /^\d{1,2}:\d{2}$/.test(String(args?.said_time || "")) ? String(args.said_time).padStart(5, "0") : "";
      if (said && said !== start.slice(11, 16)) {
        return {
          ok: false,
          say_instead: "השעה תיבדק שוב",
          reason: "time-mismatch",
          note: `הלקוח אמר ${said} אבל start הוא ${start.slice(11, 16)}. לקרוא ל-free_slots עם around=${said}, ואם nearest.exact הוא false — להגיד ללקוח שהשעה לא פנויה ולשאול על ה-nearest. לא לקבוע שעה אחרת בלי שהלקוח אמר כן לשעה הזו.`,
        };
      }
      let exam = await theExam(true);
      const sameTime = (x?: { start: string }) => !!x && String(x.start || "").slice(0, 16) === start;
      // Haim, 2026-12-24 (מחמוד) — he spoke while נועה was booking, so ElevenLabs dropped the tool's answer, but the
      // booking went through; she tried again, met HIS OWN exam and told him the time was taken. The customer's own
      // exam at that time = it is booked, never "taken" and never a failure.
      const alreadyBooked = () => ({
        ok: true,
        already_booked: true,
        say: `התור קבוע ל${spokenSlot(start)}.`,
        note: "התור הזה כבר רשום ביומן על שם הלקוח (הקביעה הצליחה). לאשר לו את המועד, לא להגיד שהשעה תפוסה או שהייתה בעיה, ולא לקבוע שוב.",
      });
      if (sameTime(exam)) return alreadyBooked();
      // No exam on the calendar (Haim, 2026-12-02 — נועה told הילה דביר "booked Thursday 12:00" and nothing was
      // written: the agent has no booking tool, and this one answered "no exam"): the customer has no exam, so
      // this books a new one at that time, with the same checks.
      if (!exam && !phone) return { ok: false, say_instead: "לא מצאנו את התור במערכת — הצוות יחזור לבדוק ולתאם", reason: "no-exam" };
      if (offGrid(brain.booking, hoursFor(start.slice(0, 10)), start)) {
        return {
          ok: false,
          reason: "off-grid",
          say_instead: "בשעה הזו אין תור — להציע את התור הקרוב אליה",
          note: `התורים מתחילים כל ${brain.booking.slotMinutes} דקות משעת הפתיחה. לקרוא שוב לכלי המועדים הפנויים עם אותו יום ו-around=${start.slice(11, 16)}, לשאול על ה-nearest, ולקבוע רק אחרי "כן".`,
        };
      }
      // Any free time inside the day's reception hours (Haim, 2026-10-26: the customer asked for 14:30,
      // and only the 20-minute grid's 14:20 / 14:40 were accepted) — not in the next hour, and not
      // overlapping anything on the calendar but the exam being moved itself
      const full = Math.max(10, Number(brain.booking.slotMinutes) || 30);
      const now = israelNow();
      const soon = `${now.date}T${fromMinutes(Math.min(toMinutes(now.time) + 60, 24 * 60 - 1))}`;
      const ownEnd = exam ? new Date(Date.parse(`${exam.start}:00Z`) + full * 60000).toISOString().slice(0, 16) : "";
      const r = await crm({ action: "busy", from: start.slice(0, 10), to: start.slice(0, 10) });
      // the usual length, else a freed gap of ≥ GAP_MINUTES (Haim, 2026-12-14 — a cancelled 20-minute exam's slot)
      const fits = (len: number) => {
        const [a, b] = [toMinutes(start.slice(11, 16)), toMinutes(start.slice(11, 16)) + len];
        const inHours = ranges(hoursFor(start.slice(0, 10))).some(([o, c]) => a >= o && b <= c);
        const end = `${start.slice(0, 10)}T${fromMinutes(b)}`;
        const clash = (r?.busy || []).some((x: { start: string; end: string }) => {
          const from = x.start > start ? x.start : start;
          const to = x.end < end ? x.end : end;
          return from < to && !(exam && from >= exam.start && to <= ownEnd); // an overlap only with itself is fine
        });
        return { inHours, clash };
      };
      let len = full;
      let { inHours, clash } = fits(full);
      if (!clash && !inHours) ({ inHours, clash } = fits(Math.min(GAP_MINUTES, full)));
      if (clash) {
        for (let m = full - 5; m >= Math.min(GAP_MINUTES, full); m -= 5) {
          const f = fits(m);
          if (!f.clash) { len = m; ({ inHours, clash } = f); break; }
        }
      }
      if (clash) {
        // taken a moment after we looked — by this customer's own booking that was still on its way?
        const again = await theExam(true).catch(() => undefined);
        if (sameTime(again)) return alreadyBooked();
      }
      if (!inHours || start < soon || clash) {
        return {
          ok: false,
          say_instead: !inHours ? "בשעה הזו אין קבלה — להציע מועדים פנויים בשעות הקבלה" : "המועד הזה תפוס — להציע מועדים פנויים אחרים",
          reason: !inHours ? "outside-hours" : start < soon ? "too-soon" : "busy",
        };
      }
      if (!exam) {
        const rawName = String(customerCard?.name || customerCard?.lead?.name || args?.customer_name || "").trim();
        let failed = "";
        try {
          const booked = await crm({ action: "book", via: "voice", phone, name: rawName || "לקוח", start, minutes: len });
          if (!booked || booked.ok === false) failed = String(booked?.error || "book-failed");
        } catch (e: any) {
          failed = String(e?.message || e);
        }
        if (!failed) return { ok: true, say: `התור נקבע ל${spokenSlot(start)}. תישלח הודעת אישור בוואטסאפ.` };
        // no answer in time, or a refusal because an earlier try of this call did book — the calendar decides
        const landed = await theExam(true).catch(() => undefined);
        if (sameTime(landed)) return alreadyBooked();
        if (!landed) {
          console.warn(`[voice tools] book ${start} failed:`, failed);
          return { ok: false, say_instead: "לא הצלחנו לרשום את התור ביומן — הצוות יחזור לתאם", reason: "book-failed" };
        }
        exam = landed; // booked at another time a moment ago → moved to the one said now (below)
      }
      let res: any;
      try {
        res = await crm({ action: "move", via: "voice", phone, examId: exam.id, start });
      } catch (e: any) {
        if (sameTime(await theExam(true).catch(() => undefined))) return alreadyBooked();
        throw e;
      }
      return { ok: true, say: `התור הועבר מ${spokenSlot(res?.previousStart || exam.start)} ל${spokenSlot(start)}. תישלח הודעת אישור בוואטסאפ.` };
    }
    case "cancel_appointment": {
      const exam = await theExam();
      if (!exam) return { ok: false, say_instead: "לא מצאנו את התור במערכת — הצוות יחזור לבדוק" };
      await crm({ action: "cancel", via: "voice", phone, examId: exam.id });
      return { ok: true, say: `התור ${spokenSlot(exam.start)} בוטל.` };
    }
    default:
      return { ok: false, say_instead: "הצוות יחזור בהקדם" };
  }
}

// What the agent says when the customer picks up (a call the business starts) — null = the agent's own
export function voiceFirstMessage(agent: any, purpose: VoicePurpose): string | null {
  const business = agent?.businessName || agent?.name || "העסק";
  // without gender: "השארת" / "שלך" / "לך" are said differently to a man and a woman
  if (purpose === "new_lead") return `היי {{customer_name}}, מדברים מ${business}. הושארו אצלנו פרטים, ורצינו לראות במה אפשר לעזור — זה זמן נוח לדבר?`;
  if (purpose === "confirm") return `היי {{customer_name}}, מדברים מ${business}, לגבי התור לבדיקת ראייה {{appointment_when}}. רצינו לוודא שהמועד עדיין מתאים?`;
  return null;
}
