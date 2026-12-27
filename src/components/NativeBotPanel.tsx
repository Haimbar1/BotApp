import React, { useEffect, useRef, useState } from "react";

// "🤖 הבוט החכם" tab of an agent: the bot answering here instead of n8n (server: botEngine.ts,
// botStore.ts, /api/bot-brain*). Turn it on for the website widget, its Q&A (filled automatically
// from the prompt the first time — the owners won't do it themselves), what it learned, exam booking
// hours (its notes for the staff aren't shown here — Haim, 2026-10-23; they reach the CRM's lead and
// WhastAppSystem's alerts), a test chat and the same knowledge for the voice bot.

type Request = (url: string, init?: RequestInit) => Promise<Response>;

interface Qa { id: string; q: string; a: string }
interface Lesson { id: string; text: string; source: "customer" | "owner"; quote?: string; active: boolean; createdAt: string }
interface Brain {
  agentId: string;
  nativeWeb: boolean;
  nativeWhatsapp?: boolean;
  lastWaMessageAt?: string;
  lastWaTiming?: { at: string; total: number; transcribe?: number; customer: number; ai: number[]; tools: { name: string; ms: number }[]; send: number; error?: string; nothingSent?: boolean; model?: string };
  nativeInstagram?: boolean;
  lastIgMessageAt?: string;
  lastIgEvent?: { at: string; what: string; why: string };
  lastIgError?: { at: string; what: string; message: string };
  nativeFacebook?: boolean;
  lastFbMessageAt?: string;
  lastFbError?: { at: string; what: string; message: string };
  qa: Qa[];
  booking: { enabled: boolean; hours: Record<string, string>; slotMinutes: number; daysAhead: number; link?: string; fromPortal?: { url: string; hasHours: boolean } };
  voiceNotes?: string;
  autofilledAt?: string;
  events?: BotEvent[];
  closedOnHolidays?: boolean;
  weather?: { enabled: boolean; city: string };
}
interface BotEvent { id: string; from: string; to?: string; title: string; details?: string; place?: string; effect: "closed" | "hours" | "info"; hours?: string }
interface ChatLine { role: "user" | "bot"; text: string; options?: string[] }

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
// the kinds of AI voice calls the CRM makes (botEngine.ts's VOICE_GOALS)
type VoicePurpose = "new_lead" | "confirm" | "general";
const VOICE_PURPOSE_LABELS: [VoicePurpose, string][] = [
  ["new_lead", "🆕 ליד חדש — קביעת תור"],
  ["confirm", "✅ אישור הגעה לתור"],
  ["general", "כללי (בלי מטרה)"],
];

const card = "bg-[#0C0D12] rounded-xl border border-slate-800 p-4 flex flex-col gap-3";
const input = "w-full bg-[#11131a] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-sky-500";
const btn = "px-3 py-1.5 rounded-lg text-[11px] font-black border transition cursor-pointer disabled:opacity-50 disabled:cursor-default";
const showDate = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const newQaId = () => `qa_${Math.random().toString(36).slice(2, 10)}`;

// Whether the tab holds unsaved changes — App asks before leaving it (another tab / another agent
// unmounts it, and the edits used to vanish without a word).
let unsavedNow = false;
export const smartBotHasUnsaved = () => unsavedNow;

export default function NativeBotPanel({ agentId, request, stopped = false }: { agentId: string; request: Request; stopped?: boolean }) {
  const [brain, setBrain] = useState<Brain | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [crmLinked, setCrmLinked] = useState(true);
  const [botId, setBotId] = useState("");
  const [sameBotId, setSameBotId] = useState<string[]>([]);
  // what the website itself gets from /api/public/bot-engine for this bot id right now
  const [siteSees, setSiteSees] = useState<{ native: boolean; matches?: { agentId: string; name: string; nativeWeb: any }[] } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [autofilling, setAutofilling] = useState(false);
  const [newLesson, setNewLesson] = useState("");
  const autofillTried = useRef<string>("");
  // unsaved edits, for the automatic Q&A fill that finishes later (it must not replace them)
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  unsavedNow = dirty;
  useEffect(() => () => {
    unsavedNow = false;
  }, []);

  // closing / reloading the page with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const json = (r: Response) => r.json().catch(() => ({}));

  const load = async () => {
    const r = await request(`/api/bot-brain?agentId=${encodeURIComponent(agentId)}`);
    const d: any = await json(r);
    if (!r.ok || !d.success) {
      setMessage(d.message || "טעינת הבוט נכשלה");
      return;
    }
    setBrain(d.brain);
    setLessons(d.lessons || []);
    setCrmLinked(d.crmLinked !== false);
    setBotId(d.botId || "");
    setSameBotId(d.sameBotId || []);
    setDirty(false);
    checkSite(d.botId || "");
    return d.brain as Brain;
  };

  const checkSite = async (id: string) => {
    if (!id) return setSiteSees(null);
    try {
      const r = await fetch(`/api/public/bot-engine?bot_id=${encodeURIComponent(id)}&debug=1`, { cache: "no-store" });
      setSiteSees(await r.json());
    } catch {
      setSiteSees(null);
    }
  };

  // `switchKey`: the switch that was pressed — only it changes on the server; every other save
  // keeps the switches as stored (a screen opened earlier would otherwise turn them back)
  const save = async (next: Brain, quiet = false, switchKey?: "nativeWeb" | "nativeWhatsapp" | "nativeFacebook" | "nativeInstagram") => {
    setSaving(true);
    try {
      const r = await request("/api/bot-brain", { method: "PUT", body: JSON.stringify({ agentId, brain: switchKey ? { ...next, switch: switchKey } : next }) });
      const d: any = await json(r);
      if (!r.ok || !d.success) throw new Error(d.message || "השמירה נכשלה");
      setBrain(d.brain);
      setDirty(false);
      if (!quiet) setMessage("נשמר ✓");
      checkSite(botId);
    } catch (e: any) {
      setMessage(e?.message || "השמירה נכשלה");
    } finally {
      setSaving(false);
    }
  };

  // Q&A written by the AI from the prompt; added after what's there (no duplicate questions)
  const autofill = async (current: Brain, automatic: boolean) => {
    setAutofilling(true);
    setMessage(automatic ? "ממלא שאלות ותשובות מתוך השכל של הבוט…" : "");
    try {
      const r = await request("/api/bot-brain/autofill", { method: "POST", body: JSON.stringify({ agentId }) });
      const d: any = await json(r);
      if (!r.ok || !d.success) throw new Error(d.message || "המילוי האוטומטי נכשל");
      // the AI takes a while — merge into what is stored NOW (the switch may have been flipped meanwhile)
      const fresh: any = await json(await request(`/api/bot-brain?agentId=${encodeURIComponent(agentId)}`));
      if (fresh?.brain) current = fresh.brain;
      const merge = (base: Brain): Brain => {
        const known = new Set(base.qa.map((x) => x.q.trim()));
        const added = (d.qa || []).filter((x: any) => !known.has(String(x.q).trim())).map((x: any) => ({ id: newQaId(), q: x.q, a: x.a }));
        const hours = Object.keys(base.booking.hours || {}).some((k) => base.booking.hours[k]) ? base.booking.hours : { ...base.booking.hours, ...(d.hours || {}) };
        return { ...base, qa: [...base.qa, ...added], booking: { ...base.booking, hours }, autofilledAt: new Date().toISOString() };
      };
      const addedCount = merge(current).qa.length - current.qa.length;
      if (dirtyRef.current) {
        // the owner is editing: add to what's on the screen and let their "שמור" save it all —
        // saving the server's copy here used to throw their unsaved edits away
        setBrain((b) => (b ? merge(b) : b));
        setMessage(addedCount ? `נוספו ${addedCount} שאלות ותשובות מתוך השכל — לחצו "שמור שינויים 💾" כדי לשמור ✨` : "לא נמצאו שאלות חדשות להוסיף");
        return;
      }
      await save(merge(current), true);
      setMessage(addedCount ? `נוספו ${addedCount} שאלות ותשובות מתוך השכל — עברו עליהן ותקנו מה שצריך ✨` : "לא נמצאו שאלות חדשות להוסיף");
    } catch (e: any) {
      setMessage(e?.message || "המילוי האוטומטי נכשל");
    } finally {
      setAutofilling(false);
    }
  };

  useEffect(() => {
    setBrain(null);
    setMessage("");
    load().then((b) => {
      // the first time the tab opens for a bot with no Q&A, the bot writes its own
      if (b && !b.qa.length && !b.autofilledAt && autofillTried.current !== agentId) {
        autofillTried.current = agentId;
        autofill(b, true);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  if (!brain) return <div className="p-6 text-xs text-slate-400 text-center">{message || "טוען…"}</div>;

  const edit = (patch: Partial<Brain>) => {
    setBrain({ ...brain, ...patch });
    setDirty(true);
  };
  const setQa = (id: string, patch: Partial<Qa>) => edit({ qa: brain.qa.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const events = brain.events || [];
  const setEvent = (id: string, patch: Partial<BotEvent>) => edit({ events: events.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const addEvent = () =>
    edit({ events: [...events, { id: `ev_${Math.random().toString(36).slice(2, 10)}`, from: new Date().toISOString().slice(0, 10), to: "", title: "", details: "", effect: "closed", hours: "" }] });
  const setHours = (day: number, value: string) => edit({ booking: { ...brain.booking, hours: { ...brain.booking.hours, [String(day)]: value } } });

  const saveButton = (
    <button type="button" disabled={saving || !dirty} className={`${btn} px-5 py-2 text-xs ${dirty ? "bg-emerald-600 border-emerald-500 text-white" : "border-slate-700 text-slate-400"}`} onClick={() => save(brain)}>
      {saving ? "שומר…" : dirty ? "שמור שינויים 💾" : "נשמר ✓"}
    </button>
  );

  const lessonAction = async (body: any) => {
    const r = await request("/api/bot-brain/lessons", { method: "POST", body: JSON.stringify({ agentId, ...body }) });
    const d: any = await json(r);
    if (d.success) setLessons(d.lessons || []);
  };


  return (
    <div className="flex flex-col gap-4 pt-4" dir="rtl">
      {stopped && (
        <div className="rounded-xl border border-red-500/50 bg-red-500/10 px-4 py-3 text-right text-xs font-bold text-red-200 leading-relaxed">
          ⛔ הבוט מסומן "לא פעיל" ברשימת הבוטים, ולכן הוא לא עונה לאף אחד: לא באתר, לא בוואטסאפ ולא בפייסבוק (וגם n8n לא עונה). ההודעות בוואטסאפ עדיין מגיעות לתיבת ההודעות. כדי שיענה צריך להחזיר אותו ל"פעיל". צ'אט הבדיקה כאן ממשיך לעבוד.
        </div>
      )}
      {/* Engine on/off */}
      <div className={`${card} sm:flex-row sm:items-center sm:justify-between`}>
        <div className="text-right">
          <h3 className="text-sm font-black text-white">🤖 הבוט החכם — עונה ישירות מהמערכת</h3>
          <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
            במקום n8n: הבוט רואה את כרטיס הלקוח ב-CRM, רכישות והזמנות, תורים ביומן והקמפיינים שקיבל בוואטסאפ, קובע ומזיז תורים, משאיר הערות לנציג ולומד מתיקונים.
            {!crmLinked && <span className="text-amber-300"> (הבוט לא משויך לעסק בפורטל — אין חיבור ל-CRM וליומן)</span>}
          </p>
          <p className="text-[10.5px] text-slate-500 mt-1" dir="rtl">
            מזהה הבוט באתר: <span dir="ltr" className="font-mono text-slate-300">{botId || "—"}</span> (זה ה-data-bot-id בקוד ההטמעה)
            {sameBotId.length > 0 && <span className="text-amber-300"> · שים לב: גם {sameBotId.join(", ")} עם אותו מזהה — האתר עונה מהבוט שהמתג שלו דלוק</span>}
          </p>
          {!(brain.booking.enabled && Object.values(brain.booking.hours).some((h) => String(h).trim())) && (
            <p className="text-[11px] mt-1 font-bold text-amber-300">
              📅 הבוט עדיין לא קובע תורים בעצמו (רק שולח קישור / משאיר הערה לנציג) — כדי שיקבע: למטה ב"📅 הבוט קובע, מזיז ומבטל תורים" לסמן, למלא שעות לכל יום, ו"שמור שינויים 💾".
            </p>
          )}
          {siteSees && (
            <p className={`text-[11px] mt-1 font-bold ${siteSees.native ? "text-emerald-300" : "text-amber-300"}`}>
              האתר רואה כרגע: {siteSees.native ? "🟢 הבוט החדש עונה" : "⚪ n8n עונה"}
              {!siteSees.native && brain.nativeWeb && " — למרות שהמתג דלוק. העתק את השורה הזו לקלוד: " + JSON.stringify(siteSees)}
            </p>
          )}
        </div>
        <div className="flex flex-col items-stretch sm:items-end gap-1.5 shrink-0">
          <span className={`text-xs font-black ${brain.nativeWeb ? "text-emerald-300" : "text-slate-300"}`}>
            מי עונה ללקוחות באתר עכשיו: {brain.nativeWeb ? "🟢 הבוט החדש" : "⚪ הבוט הישן (n8n)"}
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => save({ ...brain, nativeWeb: !brain.nativeWeb }, false, "nativeWeb")}
            className={`${btn} px-4 py-2 text-xs ${brain.nativeWeb ? "border-slate-600 text-slate-200 bg-slate-800/60" : "border-emerald-500 text-white bg-emerald-600 hover:bg-emerald-500"}`}
          >
            {saving ? "שומר…" : brain.nativeWeb ? "↩ החזר את האתר לבוט הישן (n8n)" : "🚀 העבר את הבוט באתר לבוט החדש"}
          </button>
        </div>
      </div>

      {message && <div className="text-[11px] text-sky-200 bg-sky-500/10 border border-sky-500/30 rounded-lg px-3 py-2">{message}</div>}

      {brain && botId && <WhatsAppCard botId={botId} brain={brain} saving={saving} request={request} onSwitch={(on) => save({ ...brain, nativeWhatsapp: on }, false, "nativeWhatsapp")} />}

      {brain && <FacebookCard agentId={agentId} brain={brain} saving={saving} request={request} onSwitch={(on) => save({ ...brain, nativeFacebook: on }, false, "nativeFacebook")} />}
      {brain && <InstagramCard agentId={agentId} brain={brain} saving={saving} request={request} onSwitch={(on) => save({ ...brain, nativeInstagram: on }, false, "nativeInstagram")} />}

      {/* Q&A */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-black text-white">❓ שאלות ותשובות ({brain.qa.length})</h4>
          <div className="flex gap-2">
            <button type="button" disabled={autofilling} className={`${btn} border-violet-500/40 text-violet-200 bg-violet-500/10`} onClick={() => autofill(brain, false)}>
              {autofilling ? "ממלא…" : "✨ מלא אוטומטית מהשכל"}
            </button>
            <button type="button" className={`${btn} border-slate-700 text-slate-200`} onClick={() => edit({ qa: [{ id: newQaId(), q: "", a: "" }, ...brain.qa] })}>
              + שאלה
            </button>
          </div>
        </div>
        <p className="text-[10.5px] text-slate-500">תשובה מכאן גוברת על ניסוח אחר בשכל. הלקוחות (בעלי העסק) יכולים להוסיף ולתקן כאן.</p>
        <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto">
          {brain.qa.map((x) => (
            <div key={x.id} className="grid grid-cols-1 sm:grid-cols-[1fr_2fr_auto] gap-2 items-start">
              <input className={input} value={x.q} placeholder="שאלה" onChange={(e) => setQa(x.id, { q: e.target.value })} />
              <textarea className={`${input} min-h-[38px]`} rows={2} value={x.a} placeholder="תשובה" onChange={(e) => setQa(x.id, { a: e.target.value })} />
              <button type="button" className={`${btn} border-red-500/30 text-red-300`} onClick={() => edit({ qa: brain.qa.filter((y) => y.id !== x.id) })}>
                מחק
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Lessons */}
      <div className={card}>
        <h4 className="text-xs font-black text-white">🧠 מה הבוט למד ({lessons.filter((l) => l.active).length} פעילים)</h4>
        <p className="text-[10.5px] text-slate-500">כשלקוח מתקן את הבוט בצדק, הבוט שומר לקח ולא חוזר על הטעות. אפשר לכבות לקח שגוי או להוסיף לקח בעצמכם.</p>
        <div className="flex gap-2">
          <input className={input} value={newLesson} placeholder='למשל: "החניה מאחורי הבניין"' onChange={(e) => setNewLesson(e.target.value)} />
          <button
            type="button"
            className={`${btn} border-sky-500/40 text-sky-200 shrink-0`}
            disabled={!newLesson.trim()}
            onClick={async () => {
              await lessonAction({ text: newLesson });
              setNewLesson("");
            }}
          >
            הוסף
          </button>
        </div>
        <div className="flex flex-col gap-1.5 max-h-72 overflow-y-auto">
          {lessons.map((l) => (
            <div key={l.id} className={`flex items-start justify-between gap-2 text-[11px] border border-slate-800 rounded-lg px-3 py-2 ${l.active ? "text-slate-100" : "text-slate-500 line-through"}`}>
              <div>
                <div>{l.text}</div>
                <div className="text-[10px] text-slate-500 no-underline">
                  {l.source === "customer" ? "מלקוח" : "מכם"} · {showDate(l.createdAt)}
                  {l.quote ? ` · "${l.quote.slice(0, 80)}"` : ""}
                </div>
              </div>
              <div className="flex gap-1 shrink-0">
                <button type="button" className={`${btn} border-slate-700 text-slate-300`} onClick={() => lessonAction({ id: l.id, active: !l.active })}>
                  {l.active ? "כבה" : "הפעל"}
                </button>
                <button type="button" className={`${btn} border-red-500/30 text-red-300`} onClick={() => lessonAction({ id: l.id, remove: true })}>
                  מחק
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Booking hours */}
      <div className={card}>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={brain.booking.enabled} onChange={(e) => edit({ booking: { ...brain.booking, enabled: e.target.checked } })} />
          <span className="text-xs font-black text-white">📅 הבוט קובע, מזיז ומבטל תורים ביומן הסניף</span>
        </label>
        {brain.booking.fromPortal ? (
          <>
            {/* Haim, 2026-12-15: the branch's hours are edited only in the portal's "כרטיס סניף" */}
            <p className="text-[10.5px] text-slate-400">
              הבוט מציע רק מועדים פנויים ביומן, בשעות של כרטיס הסניף בפורטל — שם (ורק שם) משנים שעות פתיחה ושעות לקביעת תורים, והן מגיעות לבוט, לנועה, ליומן ב-CRM ולאתר.{" "}
              <a href={brain.booking.fromPortal.url} target="_blank" rel="noreferrer" className="text-sky-400 underline">
                ✏️ לשינוי השעות בכרטיס הסניף
              </a>
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
              {DAYS.map((d, i) => (
                <div key={d} className="flex items-center gap-2 text-[11px] text-slate-300">
                  <span className="w-12 shrink-0">{d}</span>
                  <span dir="ltr" className={brain.booking.hours[String(i)] ? "text-white" : "text-slate-500"}>
                    {brain.booking.hours[String(i)] || "סגור"}
                  </span>
                </div>
              ))}
            </div>
            {!brain.booking.fromPortal.hasHours && <p className="text-[10.5px] text-amber-400">עדיין לא הוזנו שעות בכרטיס הסניף — הבוט לא יציע תורים עד שיוזנו.</p>}
          </>
        ) : (
          <>
            <p className="text-[10.5px] text-slate-500">
              הבוט מציע רק מועדים פנויים ביומן (לפי השעות כאן, בלי תורים וחסימות קיימים). פורמט: 10:00-13:00, 16:00-19:00 — ריק = סגור.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DAYS.map((d, i) => (
                <label key={d} className="flex items-center gap-2 text-[11px] text-slate-300">
                  <span className="w-12 shrink-0">{d}</span>
                  <input className={input} dir="ltr" value={brain.booking.hours[String(i)] || ""} placeholder="סגור" onChange={(e) => setHours(i, e.target.value)} />
                </label>
              ))}
            </div>
          </>
        )}
        <div className="flex flex-wrap gap-4 text-[11px] text-slate-300">
          <label className="flex items-center gap-2">
            אורך תור (דקות)
            <input type="number" className={`${input} w-20`} value={brain.booking.slotMinutes} onChange={(e) => edit({ booking: { ...brain.booking, slotMinutes: Number(e.target.value) } })} />
          </label>
          <label className="flex items-center gap-2">
            כמה ימים קדימה
            <input type="number" className={`${input} w-20`} value={brain.booking.daysAhead} onChange={(e) => edit({ booking: { ...brain.booking, daysAhead: Number(e.target.value) } })} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-[11px] text-slate-300">
          🔗 קישור ליומן לקביעת תור עצמית (של הסניף הזה)
          <input
            className={input}
            dir="ltr"
            value={brain.booking.link || ""}
            placeholder="https://cal.com/..."
            readOnly={!!brain.booking.fromPortal}
            title={brain.booking.fromPortal ? "משתנה בכרטיס הסניף בפורטל" : undefined}
            onChange={(e) => edit({ booking: { ...brain.booking, link: e.target.value } })}
          />
        </label>
        <p className="text-[10.5px] text-slate-500">
          בפייסבוק (תגובות ומסנג'ר) הבוט עונה על שעות לפי השעות כאן (לא לפי מה שכתוב בשכל), ומי שרוצה לקבוע תור מקבל את הקישור הזה.
        </p>
      </div>

      <CalendarSeen agentId={agentId} request={request} />

      {/* Events and special days */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-black text-white">🗓️ אירועים וימים מיוחדים ({events.length})</h4>
          <button type="button" className={`${btn} border-sky-500/40 text-sky-200 bg-sky-500/10`} onClick={addEvent}>
            + אירוע
          </button>
        </div>
        <p className="text-[10.5px] text-slate-500">
          ימי סיוע, סגירה, שעות מקוצרות, או משהו שהבוט פשוט צריך לדעת (למשל פתיחת סניף חדש). הבוט עונה לפי זה כששואלים אם אתם פתוחים, מזכיר את זה כשזה קשור ללקוח, ובימים סגורים לא קובע תורים.
          אירוע שעבר נשאר כאן אבל הבוט כבר לא רואה אותו.
        </p>
        <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
          <input type="checkbox" checked={brain.closedOnHolidays !== false} onChange={(e) => edit({ closedOnHolidays: e.target.checked })} />
          סגור בחגים הרשמיים — ראש השנה, יום כיפור, סוכות, שמיני עצרת, פסח (א׳ וז׳), שבועות, יום העצמאות (הבוט לא קובע בהם תורים)
        </label>
        <div className="border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2">
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input type="checkbox" checked={!!brain.weather?.enabled} onChange={(e) => edit({ weather: { enabled: e.target.checked, city: brain.weather?.city || "" } })} />
            🌦️ תחזית מזג אוויר — הבוט מציע ימים עם מזג אוויר טוב כשלקוח מבקש "ימים פחות גשומים", ומציע הזזה ליום טוב יותר במקום ביטול כשלא יכול להגיע בגלל מזג האוויר. (הלשונית: "🤖 הבוט החכם" ← כרטיס "🗓️ אירועים וימים מיוחדים")
          </label>
          {brain.weather?.enabled && (
            <label className="flex items-center gap-2 text-[11px] text-slate-300">
              יישוב הסניף
              <input className={`${input} w-48`} value={brain.weather?.city || ""} placeholder="למשל: כרמיאל" onChange={(e) => edit({ weather: { enabled: true, city: e.target.value } })} />
            </label>
          )}
        </div>
        {events.map((ev) => (
          <div key={ev.id} className={`border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2 ${(ev.to || ev.from) < new Date().toISOString().slice(0, 10) ? "opacity-50" : ""}`}>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
              <input className={`${input} flex-1 min-w-[160px]`} value={ev.title} placeholder="מה — למשל: ימי סיוע בצפון / פתיחת סניף בפרדס חנה" onChange={(e) => setEvent(ev.id, { title: e.target.value })} />
              <label className="flex items-center gap-1">
                מ-
                <input type="date" className={`${input} w-36`} value={ev.from} onChange={(e) => setEvent(ev.id, { from: e.target.value })} />
              </label>
              <label className="flex items-center gap-1">
                עד
                <input type="date" className={`${input} w-36`} value={ev.to || ""} onChange={(e) => setEvent(ev.id, { to: e.target.value })} />
              </label>
              <select className={`${input} w-auto`} value={ev.effect} onChange={(e) => setEvent(ev.id, { effect: e.target.value as BotEvent["effect"] })}>
                <option value="closed">🚫 סגור — אין תורים</option>
                <option value="hours">🕐 שעות אחרות</option>
                <option value="info">ℹ️ רק לידיעת הבוט</option>
              </select>
              {ev.effect === "hours" && <input className={`${input} w-36`} dir="ltr" value={ev.hours || ""} placeholder="10:00-13:00" onChange={(e) => setEvent(ev.id, { hours: e.target.value })} />}
              <button type="button" className={`${btn} border-red-500/40 text-red-300`} onClick={() => edit({ events: events.filter((x) => x.id !== ev.id) })}>
                מחק
              </button>
            </div>
            <input className={input} value={ev.place || ""} placeholder="📍 איפה (לא חובה) — עיר / מקום. כשלקוח שואל מתי אתם באזור שלו, הבוט בודק אם יש אירוע קרוב" onChange={(e) => setEvent(ev.id, { place: e.target.value })} />
            <textarea className={`${input} min-h-[44px]`} rows={2} value={ev.details || ""} placeholder="פרטים לבוט (לא חובה) — למשל: הכתובת, מה מציעים, למי לפנות בינתיים" onChange={(e) => setEvent(ev.id, { details: e.target.value })} />
          </div>
        ))}
      </div>

      {/* Save */}
      <div className="flex justify-end">{saveButton}</div>

      {/* Unsaved changes: the save button stays in view wherever the owner is on the page — the Q&A
          is at the top and the only button was far below it, so an edited answer was easily left unsaved */}
      {dirty && (
        <div className="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 flex items-center justify-between gap-3 bg-amber-950/95 border border-amber-500/50 rounded-xl px-4 py-2.5 shadow-2xl" dir="rtl">
          <span className="text-[11px] font-bold text-amber-200">יש שינויים בבוט החכם שעוד לא נשמרו</span>
          {saveButton}
        </div>
      )}

      <TestChat agentId={agentId} request={request} onNotes={load} />

      {/* Voice bot */}
      <div className={card}>
        <h4 className="text-xs font-black text-white">📞 פרומפט לבוט הקולי</h4>
        <p className="text-[10.5px] text-slate-500">
          אותו ידע (שכל + שאלות ותשובות + מה שנלמד + אירועים), מנוסח לשיחת טלפון — בלי תמונות, קישורים וכפתורים — עם מטרה לכל סוג שיחה. ה-CRM שולח אותו לסוכן הקולי בכל שיחה, יחד עם מה שידוע על הלקוח — אין צורך להעתיק. אפשר לערוך אותו ידנית או עם AI.
        </p>
        <textarea className={`${input} min-h-[60px]`} rows={2} value={brain.voiceNotes || ""} placeholder="הנחיות נוספות לשיחה הקולית בלבד (לא חובה) — גוברות על כל השאר" onChange={(e) => edit({ voiceNotes: e.target.value })} />
        <VoicePromptEditor key={agentId} agentId={agentId} request={request} onMessage={setMessage} />
      </div>
    </div>
  );
}

// The voice prompt of each kind of call, editable (Haim, 2026-10-26): starts from the one written from
// the knowledge (pictures / links / buttons already taken out); the owner edits it by hand or tells the
// AI what to change ("✨ תיקון עם AI" — shown in the box, saved only with "שמור"). {{booking_hours}} and
// {{events}} stay as placeholders, filled on every call; "חזרה לאוטומטי" drops the owner's version.
function VoicePromptEditor({ agentId, request, onMessage }: { agentId: string; request: Request; onMessage: (m: string) => void }) {
  const [purpose, setPurpose] = useState<VoicePurpose>("new_lead");
  const [text, setText] = useState<string | null>(null); // null = not opened yet
  const [saved, setSaved] = useState("");
  const [edited, setEdited] = useState(false);
  const [firstMessage, setFirstMessage] = useState("");
  const [instruction, setInstruction] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"" | "load" | "save" | "ai">("");
  const json = (r: Response) => r.json().catch(() => ({}));
  const dirty = text !== null && text !== saved;

  const load = async (p = purpose) => {
    setBusy("load");
    setNote("");
    try {
      const d: any = await json(await request(`/api/bot-brain/voice-prompt?agentId=${encodeURIComponent(agentId)}&purpose=${p}`));
      setText(d.template || "");
      setSaved(d.template || "");
      setEdited(!!d.edited);
      setFirstMessage(d.firstMessage || "");
    } finally {
      setBusy("");
    }
  };
  const save = async (value: string) => {
    setBusy("save");
    try {
      const d: any = await json(await request("/api/bot-brain/voice-prompt", { method: "POST", body: JSON.stringify({ agentId, purpose, prompt: value }) }));
      if (!d.success) return onMessage(d.message || "השמירה נכשלה");
      onMessage(value ? "הפרומפט הקולי נשמר ✓ — השיחות הבאות ידברו לפיו" : "חזר לפרומפט האוטומטי ✓");
      await load();
    } finally {
      setBusy("");
    }
  };
  const aiEdit = async () => {
    if (!text || !instruction.trim()) return;
    setBusy("ai");
    setNote("");
    try {
      const d: any = await json(await request("/api/bot-brain/voice-prompt/ai-edit", { method: "POST", body: JSON.stringify({ agentId, purpose, prompt: text, instruction }) }));
      if (!d.success) return onMessage(d.message || "התיקון עם AI נכשל");
      setText(d.prompt);
      setNote(d.note || "");
      setInstruction("");
      onMessage("ה-AI עדכן את הפרומפט — בדקו ולחצו \"שמור\"");
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="flex gap-2 flex-wrap">
        {VOICE_PURPOSE_LABELS.map(([p, label]) => (
          <button
            key={p}
            type="button"
            disabled={!!busy}
            className={`${btn} ${purpose === p ? "border-sky-500/60 text-sky-200" : "border-slate-700 text-slate-400"}`}
            onClick={() => {
              if (dirty && !window.confirm("יש שינויים שלא נשמרו. לעבור בלי לשמור?")) return;
              setPurpose(p);
              if (text !== null) load(p);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {text === null ? (
        <button type="button" disabled={!!busy} className={`${btn} border-slate-700 text-slate-200 self-start`} onClick={() => load()}>
          {busy === "load" ? "טוען…" : "הצג וערוך את הפרומפט הקולי"}
        </button>
      ) : (
        <>
          <div className="text-[10.5px] text-slate-500">
            {edited ? "✏️ פרומפט שנערך ידנית — שינויים בשכל של הבוט לא נכנסים אליו (חוץ מהשעות והאירועים)." : "🤖 אוטומטי — נכתב מהשכל של הבוט ומתעדכן איתו. עריכה ושמירה הופכות אותו לשלכם."}
            {" "}
            <span dir="ltr">{"{{booking_hours}}"}</span> = שעות הקבלה והתור האחרון (מכרטיס הסניף בפורטל), <span dir="ltr">{"{{events}}"}</span> = אירועים וחגים,{" "}
            <span dir="ltr">{"{{customer_context}}"}</span> = מה שה-CRM יודע על הלקוח — מתמלאים לבד בכל שיחה.
            {purpose === "new_lead" && " בשיחות ללידים חדשים ה-CRM משתמש בפרומפט שכתוב בסוכן ב-ElevenLabs (ומוסיף לו רק את השעות), אלא אם סומן בהגדרות השיחות שם להשתמש בפרומפט של הבוט החכם."}
          </div>
          {firstMessage && <div className="text-[10.5px] text-slate-400">משפט פתיחה: {firstMessage}</div>}
          <textarea className={`${input} min-h-[260px] font-mono text-[10.5px]`} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2">
            <input
              className={input}
              value={instruction}
              disabled={busy === "ai"}
              placeholder='✨ תיקון עם AI — מה לשנות? למשל "תוריד את כל מה שקשור לתמונות" / "בשישי התור האחרון 13:40"'
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && aiEdit()}
            />
            <button type="button" disabled={!!busy || !instruction.trim()} className={`${btn} border-violet-500/50 text-violet-200 shrink-0`} onClick={aiEdit}>
              {busy === "ai" ? "מתקן…" : "✨ תקן"}
            </button>
          </div>
          {note && <div className="text-[11px] text-amber-300">⚠️ {note}</div>}
          <div className="flex gap-2 flex-wrap">
            <button type="button" disabled={!!busy || !dirty} className={`${btn} border-emerald-500/50 text-emerald-200`} onClick={() => save(text)}>
              {busy === "save" ? "שומר…" : "שמור"}
            </button>
            {dirty && (
              <button type="button" disabled={!!busy} className={`${btn} border-slate-700 text-slate-300`} onClick={() => { setText(saved); setNote(""); }}>
                בטל שינויים
              </button>
            )}
            {edited && (
              <button
                type="button"
                disabled={!!busy}
                className={`${btn} border-rose-500/40 text-rose-200`}
                onClick={() => window.confirm("למחוק את הגרסה שערכתם ולחזור לפרומפט שנכתב אוטומטית מהשכל של הבוט?") && save("")}
              >
                חזרה לאוטומטי
              </button>
            )}
            <button type="button" className={`${btn} border-sky-500/40 text-sky-200`} onClick={() => navigator.clipboard?.writeText(text).then(() => onMessage("הפרומפט הקולי הועתק ✓"))}>
              העתק
            </button>
          </div>
        </>
      )}
    </>
  );
}

// The owner talks to the bot as a customer. Reads the CRM like a real chat (enter a phone to be
// "that customer"), but books nothing and writes nothing to the CRM; a correction here teaches the bot.
function TestChat({ agentId, request, onNotes }: { agentId: string; request: Request; onNotes: () => void }) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [text, setText] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState(() => Math.random().toString(36).slice(2, 10));
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight });
  }, [lines, busy]);

  const send = async (t: string) => {
    const message = t.trim();
    if (!message || busy) return;
    setLines((l) => [...l, { role: "user", text: message }]);
    setText("");
    setBusy(true);
    try {
      const r = await request("/api/bot-brain/test-chat", { method: "POST", body: JSON.stringify({ agentId, sessionId: session, message, phone: phone || undefined }) });
      const d: any = await r.json().catch(() => ({}));
      setLines((l) => [...l, { role: "bot", text: d.reply || d.message || "שגיאה", options: d.options }]);
      if (d.notes?.length) onNotes();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-black text-white">🧪 נסו את הבוט</h4>
        <div className="flex gap-2 items-center">
          <input className={`${input} w-40`} dir="ltr" value={phone} placeholder="טלפון של לקוח (לא חובה)" onChange={(e) => setPhone(e.target.value)} />
          <button
            type="button"
            className={`${btn} border-slate-700 text-slate-300`}
            onClick={() => {
              setLines([]);
              setSession(Math.random().toString(36).slice(2, 10));
            }}
          >
            שיחה חדשה
          </button>
        </div>
      </div>
      <p className="text-[10.5px] text-slate-500">שיחת בדיקה: קוראת מה-CRM כמו שיחה אמיתית, אבל לא קובעת תורים ולא כותבת ל-CRM. תיקון שתכתבו כאן — הבוט ילמד ממנו.</p>
      <div ref={boxRef} className="h-72 overflow-y-auto flex flex-col gap-2 bg-[#07080d] rounded-lg p-3 border border-slate-850">
        {lines.map((l, i) => (
          <div key={i} className={`max-w-[85%] ${l.role === "user" ? "self-start" : "self-end"}`}>
            <div className={`px-3 py-2 rounded-xl text-xs whitespace-pre-wrap ${l.role === "user" ? "bg-[#1d2235] text-slate-100" : "bg-sky-900/40 border border-sky-500/20 text-sky-50"}`}>{l.text}</div>
            {l.options && l.options.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {l.options.map((o) => (
                  <button key={o} type="button" className={`${btn} border-blue-500 text-blue-200 bg-blue-500/10`} onClick={() => send(o)}>
                    {o}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="self-end text-[11px] text-slate-400">הבוט כותב…</div>}
      </div>
      <div className="flex gap-2">
        <input className={input} value={text} placeholder="כתבו הודעה כמו לקוח…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send(text)} />
        <button type="button" disabled={busy || !text.trim()} className={`${btn} bg-sky-600 border-sky-500 text-white shrink-0`} onClick={() => send(text)}>
          שלח
        </button>
      </div>
    </div>
  );
}

// WhatsApp: (1) the number's messages come through BotApp — n8n still answers, nothing changes for
// the customers; (2) the switch: the new bot answers instead of n8n (server: /api/webhooks/whatsapp).
const BOTAPP_WEBHOOK = "https://app.smartesek.com/api/webhooks/whatsapp";
const BOTAPP_VERIFY_TOKEN = "smartesek-botapp";

function WhatsAppCard({ botId, brain, saving, request, onSwitch }: { botId: string; brain: Brain; saving: boolean; request: Request; onSwitch: (on: boolean) => void }) {
  const [webhook, setWebhook] = useState<string | null>(null);
  const [connected, setConnected] = useState<boolean>(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = async () => {
    const r = await request(`/api/whatsapp/config?botId=${encodeURIComponent(botId)}`);
    const d: any = await r.json().catch(() => ({}));
    setWebhook(String(d?.config?.webhookCallbackUrl || ""));
    setConnected(!!(d?.config?.phoneNumberId && d?.config?.systemUserAccessToken));
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId]);

  const throughBotApp = webhook === BOTAPP_WEBHOOK;

  const route = async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await request("/api/whatsapp/subscribe-webhook", { method: "POST", body: JSON.stringify({ botId, callbackUrl: BOTAPP_WEBHOOK, verifyToken: BOTAPP_VERIFY_TOKEN }) });
      const d: any = await r.json().catch(() => ({}));
      if (!d.success) throw new Error(d.message || "החיבור נכשל");
      setNote("✓ ההודעות מהוואטסאפ עוברות עכשיו דרך BotApp (בינתיים n8n ממשיך לענות כרגיל)");
      await load();
    } catch (e: any) {
      setNote(e?.message || "החיבור נכשל");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={card}>
      <h4 className="text-xs font-black text-white">💬 וואטסאפ</h4>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px]">
        <div className="text-slate-300">
          <b>שלב 1 —</b> ההודעות מהמספר עוברות דרך BotApp:{" "}
          {webhook === null ? "בודק…" : throughBotApp ? <span className="text-emerald-300 font-bold">כן ✓</span> : <span className="text-amber-300 font-bold">עדיין ישר ל-n8n</span>}
          <div className="text-[10.5px] text-slate-500">לא משנה כלום ללקוחות — כל עוד שלב 2 כבוי, n8n ממשיך לענות כמו היום.</div>
          <div className={`text-[10.5px] font-bold ${brain.lastWaMessageAt ? "text-emerald-300" : "text-amber-300"}`}>
            {brain.lastWaMessageAt
              ? `הודעת וואטסאפ אחרונה שהגיעה ל-BotApp: ${showDate(brain.lastWaMessageAt)} — המסלול עובד`
              : "עוד לא הגיעה ל-BotApp אף הודעת וואטסאפ — שלחו הודעה למספר ורעננו את הדף"}
          </div>
        </div>
        {!throughBotApp && (
          <button type="button" disabled={busy || webhook === null} className={`${btn} border-sky-500 text-white bg-sky-600 shrink-0`} onClick={route}>
            {busy ? "מחבר…" : "חבר את הוואטסאפ דרך BotApp"}
          </button>
        )}
      </div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px] border-t border-slate-800 pt-2">
        <div className="text-slate-300">
          <b>שלב 2 —</b> מי עונה ללקוחות בוואטסאפ: {brain.nativeWhatsapp ? <span className="text-emerald-300 font-bold">🟢 הבוט החדש</span> : <span className="font-bold">⚪ הבוט הישן (n8n)</span>}
          <div className="text-[10.5px] text-slate-500">הבוט החדש גם מתמלל הודעות קוליות — התמלול מופיע כטקסט (🎤) בכל מקום שמציג את השיחה.</div>
        </div>
        <button
          type="button"
          disabled={saving || (!brain.nativeWhatsapp && !throughBotApp)}
          title={!brain.nativeWhatsapp && !throughBotApp ? "קודם שלב 1" : ""}
          onClick={() => onSwitch(!brain.nativeWhatsapp)}
          className={`${btn} px-4 py-2 shrink-0 ${brain.nativeWhatsapp ? "border-slate-600 text-slate-200 bg-slate-800/60" : "border-emerald-500 text-white bg-emerald-600"}`}
        >
          {brain.nativeWhatsapp ? "↩ החזר את הוואטסאפ ל-n8n" : "🚀 העבר את הוואטסאפ לבוט החדש"}
        </button>
      </div>
      {connected && <WaRoute agentId={brain.agentId} request={request} refresh={`${brain.nativeWhatsapp}`} />}
      {brain.lastWaTiming && <WaTiming t={brain.lastWaTiming} />}
      {connected && <AnswerMissed agentId={brain.agentId} request={request} />}
      {connected && <ContinueChat agentId={brain.agentId} request={request} />}
      {!connected && webhook !== null && <div className="text-[10.5px] text-amber-300">לבוט הזה לא נראה חיבור וואטסאפ (לשונית "וואטסאפ הגדרות").</div>}
      {note && <div className="text-[11px] text-sky-200">{note}</div>}
    </div>
  );
}

// Facebook (comments + Messenger): (1) the Meta app's Page webhook points at BotApp — n8n still
// answers; (2) the switch: the new bot answers (server: /api/webhooks/facebook). The Page and its
// token come from the business's portal vault.
function FacebookCard({ agentId, brain, saving, request, onSwitch }: { agentId: string; brain: Brain; saving: boolean; request: Request; onSwitch: (on: boolean) => void }) {
  const [st, setSt] = useState<{ business: boolean; pageId: string; hasToken: boolean; hasMessengerToken?: boolean; pageName: string; error: string; webhook: string } | null>(null);
  useEffect(() => {
    request(`/api/facebook/status?agentId=${encodeURIComponent(agentId)}`)
      .then((r) => r.json())
      .then((d) => d?.success && setSt(d))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);
  const pageOk = !!(st?.pageId && st.hasToken && st.pageName && !st.error);
  // the first comment / message shows by itself: no need to reload the page to see step 1 done
  const [arrivedAt, setArrivedAt] = useState("");
  const lastAt = brain.lastFbMessageAt || arrivedAt;
  const arriving = !!lastAt;
  useEffect(() => setArrivedAt(""), [agentId]);
  useEffect(() => {
    if (arriving || !pageOk) return;
    let live = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      request(`/api/facebook/status?arrived=1&agentId=${encodeURIComponent(agentId)}`)
        .then((r) => r.json())
        .then((d) => live && d?.lastFbMessageAt && setArrivedAt(d.lastFbMessageAt))
        .catch(() => {});
    }, 10000);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, arriving, pageOk]);
  type ConnectedApp = { id: string; name: string; ok: boolean; already?: boolean; error?: string; otherWebhook?: string };
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState<{ apps: ConnectedApp[]; error?: string } | null>(null);
  const connect = async () => {
    setConnecting(true);
    setConnected(null);
    try {
      const r = await request("/api/facebook/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId }) });
      const d = await r.json();
      setConnected({ apps: d?.apps || [], error: d?.apps ? undefined : d?.message || "החיבור נכשל" });
    } catch {
      setConnected({ apps: [], error: "אין תשובה מהשרת, נסו שוב" });
    }
    setConnecting(false);
  };

  return (
    <div className={card}>
      <h4 className="text-xs font-black text-white">📘 פייסבוק — תגובות ומסנג'ר</h4>
      <div className="text-[11px] text-slate-300">
        דף הפייסבוק:{" "}
        {st === null ? (
          "בודק…"
        ) : pageOk ? (
          <span className="text-emerald-300 font-bold">{st.pageName} ✓</span>
        ) : (
          <span className="text-amber-300 font-bold">
            {!st.business
              ? "הבוט לא משויך לעסק בפורטל"
              : !st.pageId || !st.hasToken
                ? "חסר מזהה דף / טוקן בפורטל (\"מזהים וחיבורים\" ← פייסבוק)"
                : `הטוקן לא עובד: ${st.error}`}
          </span>
        )}
        <div className="text-[10.5px] text-slate-500">הטוקן צריך את ההרשאות pages_messaging, pages_manage_engagement, pages_read_engagement ו-pages_manage_metadata.</div>
        {st && (
          <div className={`text-[10.5px] font-bold ${st.hasMessengerToken ? "text-emerald-300" : "text-amber-300"}`}>
            {st.hasMessengerToken
              ? "טוקן מסנג'ר ✓ — הבוט עונה גם במסנג'ר"
              : "אין טוקן מסנג'ר בפורטל (\"טוקן לתשובות במסנג'ר\") — בינתיים הבוט עונה רק על תגובות, ומסנג'ר נשאר ב-n8n"}
          </div>
        )}
      </div>
      <div className="text-[11px] text-slate-300 border-t border-slate-800 pt-2">
        <b>שלב 1 —</b> התגובות וההודעות מגיעות ל-BotApp:{" "}
        {arriving ? <span className="text-emerald-300 font-bold">כן ✓</span> : <span className="text-amber-300 font-bold">עדיין ישר ל-n8n</span>}
        <div className="text-[10.5px] text-slate-500">
          באפליקציה ב-developers.facebook.com ← Webhooks ← Page: כתובת <span dir="ltr" className="select-all text-slate-300">{st?.webhook || "https://app.smartesek.com/api/webhooks/facebook"}</span>, Verify Token{" "}
          <span dir="ltr" className="select-all text-slate-300">{BOTAPP_VERIFY_TOKEN}</span>, עם feed, messages ו-messaging_postbacks. כל עוד שלב 2 כבוי — n8n ממשיך לענות כמו היום.
        </div>
        {pageOk && (
          <button type="button" disabled={connecting} onClick={connect} className={`${btn} mt-2 ${arriving ? "border-slate-600 text-slate-200 bg-slate-800/60" : "border-emerald-500 text-white bg-emerald-600"}`}>
            {connecting ? "מחבר…" : arriving ? "🔌 חבר שוב את הדף" : "🔌 חבר את הדף"}
          </button>
        )}
        {connected && (
          <div className="text-[10.5px] mt-1 space-y-0.5">
            {connected.error && <div className="text-rose-300 font-bold">{connected.error}</div>}
            {connected.apps.map((a, i) => (
              <div key={i} className={a.ok ? "text-emerald-300" : "text-rose-300"}>
                {a.ok ? (a.already ? "✓ הדף כבר היה מחובר לאפליקציה" : "✓ הדף חובר לאפליקציה") : "✗ החיבור נכשל לאפליקציה"} <bdi>{a.name || a.id || "?"}</bdi>
                {a.error && <>: <bdi>{a.error}</bdi></>}
                {a.otherWebhook && <div className="text-amber-300">האפליקציה הזאת לא שולחת ל-BotApp. הכתובת שלה: <bdi>{a.otherWebhook}</bdi></div>}
              </div>
            ))}
            {!arriving && connected.apps.some((a) => a.ok) && <div className="text-slate-300 font-bold">עכשיו כתבו תגובה בדף מחשבון פרטי. תוך דקה שלב 1 יתעדכן כאן לבד.</div>}
          </div>
        )}
        {arriving && <div className="text-[10.5px] font-bold text-emerald-300">תגובה / הודעה אחרונה שהגיעה ל-BotApp: {showDate(lastAt)}</div>}
      </div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px] border-t border-slate-800 pt-2">
        <div className="text-slate-300">
          <b>שלב 2 —</b> מי עונה בפייסבוק: {brain.nativeFacebook ? <span className="text-emerald-300 font-bold">🟢 הבוט החדש</span> : <span className="font-bold">⚪ הבוט הישן (n8n)</span>}
          <div className="text-[10.5px] text-slate-500">תגובה — תשובה קצרה בתגובה עצמה, בלי תפריט. מסנג'ר — שיחה מלאה, האפשרויות ככפתורים.</div>
        </div>
        <button
          type="button"
          disabled={saving || (!brain.nativeFacebook && (!arriving || !pageOk))}
          title={!brain.nativeFacebook && !arriving ? "קודם שלב 1" : !brain.nativeFacebook && !pageOk ? "קודם דף וטוקן בפורטל" : ""}
          onClick={() => onSwitch(!brain.nativeFacebook)}
          className={`${btn} px-4 py-2 shrink-0 ${brain.nativeFacebook ? "border-slate-600 text-slate-200 bg-slate-800/60" : "border-emerald-500 text-white bg-emerald-600"}`}
        >
          {brain.nativeFacebook ? "↩ החזר את הפייסבוק ל-n8n" : "🚀 העבר את הפייסבוק לבוט החדש"}
        </button>
      </div>
      {brain.lastFbError && (
        <div className="text-[10.5px] text-rose-300" dir="auto">
          ⚠️ פייסבוק דחה {brain.lastFbError.what} ({showDate(brain.lastFbError.at)}): {brain.lastFbError.message}
        </div>
      )}
    </div>
  );
}

// Why Instagram's last event got no answer, as the server notes it
const IG_WHY: Record<string, string> = {
  "nothing to answer in it": "אין בו הודעה של לקוח",
  "written by one of our own accounts": "נכתב מאחד החשבונות של העסק, ולהם הבוט לא עונה",
  "the Instagram switch is off": "הבוט באינסטגרם היה כבוי",
  "taken already": "כבר טופל",
  "5 answers this hour already": "כבר נענה 5 פעמים בשעה הזאת",
  "answering failed": "התשובה נכשלה",
};

// Instagram (comments + direct messages) of the account linked to the business's Page. n8n never
// answered there, so the switch can be turned on before the first event arrives.
function InstagramCard({ agentId, brain, saving, request, onSwitch }: { agentId: string; brain: Brain; saving: boolean; request: Request; onSwitch: (on: boolean) => void }) {
  const [st, setSt] = useState<{ account: { id: string; username: string } | null; missing: string[]; error: string; slow?: boolean; inbox?: { error: string; lastAt: string } | null } | null>(null);
  const [arrivedAt, setArrivedAt] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [lines, setLines] = useState<{ ok: boolean; text: string }[]>([]);
  const [event, setEvent] = useState<Brain["lastIgEvent"] | null>(null);
  const lastEvent = event || brain.lastIgEvent;
  const [again, setAgain] = useState(0);
  const lastAt = brain.lastIgMessageAt || arrivedAt;
  useEffect(() => {
    let live = true;
    setSt(null);
    setArrivedAt("");
    setEvent(null);
    setLines([]);
    request(`/api/instagram/status?agentId=${encodeURIComponent(agentId)}`)
      .then((r) => r.json())
      .then((d) => live && setSt(d?.success ? d : { account: null, missing: [], error: "הבדיקה נכשלה" }))
      .catch(() => live && setSt({ account: null, missing: [], error: "אין תשובה מהשרת" }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, again]);
  // Meta being slow right now doesn't hold the switch
  const accountOk = !!st?.account || !!st?.slow;
  useEffect(() => {
    if (lastAt || !accountOk) return;
    let live = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      request(`/api/instagram/status?arrived=1&agentId=${encodeURIComponent(agentId)}`)
        .then((r) => r.json())
        .then((d) => {
          if (!live) return;
          if (d?.lastIgMessageAt) setArrivedAt(d.lastIgMessageAt);
          if (d?.lastIgEvent) setEvent(d.lastIgEvent);
        })
        .catch(() => {});
    }, 10000);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, lastAt, accountOk]);
  const connect = async () => {
    setConnecting(true);
    setLines([]);
    try {
      const d = await (await request("/api/facebook/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, instagram: true }) })).json();
      const apps: any[] = d?.apps || [];
      setLines(
        apps.length
          ? apps.flatMap((a) => [
              { ok: a.ok, text: a.ok ? `✓ מחובר לאפליקציה ${a.name || a.id}` : `✗ החיבור נכשל (${a.name || a.id || "?"}): ${a.error}` },
              ...(a.otherWebhook ? [{ ok: false, text: `האינסטגרם של האפליקציה הזאת נשלח לכתובת אחרת: ${a.otherWebhook}` }] : []),
            ])
          : [{ ok: false, text: d?.message || "החיבור נכשל" }]
      );
    } catch {
      setLines([{ ok: false, text: "אין תשובה מהשרת, נסו שוב" }]);
    }
    setConnecting(false);
  };
  return (
    <div className={card}>
      <h4 className="text-xs font-black text-white">📸 אינסטגרם — תגובות והודעות פרטיות</h4>
      <div className="text-[11px] text-slate-300">
        החשבון:{" "}
        {st === null ? (
          "בודק…"
        ) : st.account ? (
          <span className="text-emerald-300 font-bold"><bdi>@{st.account.username || st.account.id}</bdi> ✓</span>
        ) : (
          <span className="text-amber-300 font-bold">{st.error || "אין חשבון אינסטגרם עסקי שמחובר לדף הפייסבוק. מחברים בדף הפייסבוק ← הגדרות ← חשבונות מקושרים ← Instagram"}</span>
        )}
        {st && !st.account && (
          <button type="button" onClick={() => setAgain(again + 1)} className={`${btn} mr-2 border-slate-600 text-slate-200 bg-slate-800/60`}>🔄 בדוק שוב</button>
        )}
        {!!st?.missing.length && (
          <div className="text-[10.5px] text-amber-300 font-bold">
            חסרות לטוקן הרשאות: <bdi dir="ltr">{st.missing.join(", ")}</bdi>. בלעדיהן אינסטגרם ידחה את התשובות.
          </div>
        )}
      </div>
      {accountOk && (
        <div className="text-[11px] text-slate-300 border-t border-slate-800 pt-2">
          <b>שלב 1 —</b> התגובות וההודעות מגיעות ל-BotApp:{" "}
          {lastAt ? <span className="text-emerald-300 font-bold">כן ✓ (אחרונה: {showDate(lastAt)})</span> : <span className="text-amber-300 font-bold">עוד לא הגיעה אף אחת</span>}
          {!lastAt && (
            <div className="text-[10.5px] text-slate-500">
              באפליקציה ב-developers.facebook.com ← Webhooks ← <b>Instagram</b>: כתובת <span dir="ltr" className="select-all text-slate-300">https://app.smartesek.com/api/webhooks/facebook</span>, Verify Token{" "}
              <span dir="ltr" className="select-all text-slate-300">{BOTAPP_VERIFY_TOKEN}</span>, עם comments ו-messages. האפליקציה צריכה להיות במצב Live. ובאינסטגרם בטלפון ← הגדרות ← הודעות ותגובות לסטורי ← בקרת הודעות ← כלים מחוברים ← להדליק "אפשר גישה להודעות".
            </div>
          )}
          {lastEvent && (
            <div className="text-[10.5px] text-slate-400" dir="auto">
              האירוע האחרון מאינסטגרם ({showDate(lastEvent.at)}): <bdi>{lastEvent.what}</bdi> — {lastEvent.why ? `לא נענה: ${lastEvent.why.split(" · ").map((w) => IG_WHY[w] || w).join(", ")}` : "טופל ✓"}
            </div>
          )}
          {st?.inbox && (
            <div className={`text-[10.5px] ${st.inbox.error ? "text-amber-300 font-bold" : "text-slate-400"}`} dir="auto">
              {st.inbox.error ? `אינסטגרם לא נותן לבוט גישה להודעות הפרטיות: ${st.inbox.error}` : `גישה להודעות הפרטיות: יש ✓${st.inbox.lastAt ? ` (ההודעה האחרונה בתיבה: ${showDate(st.inbox.lastAt)})` : " (התיבה ריקה)"}`}
            </div>
          )}
          <button type="button" disabled={connecting} onClick={connect} className={`${btn} mt-2 border-slate-600 text-slate-200 bg-slate-800/60`}>
            {connecting ? "מחבר…" : "🔌 חבר את האינסטגרם"}
          </button>
          {lines.map((l, i) => (
            <div key={i} className={`text-[10.5px] mt-1 ${l.ok ? "text-emerald-300" : "text-rose-300"}`} dir="auto">{l.text}</div>
          ))}
        </div>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px] border-t border-slate-800 pt-2">
        <div className="text-slate-300">
          <b>שלב 2 —</b> הבוט עונה באינסטגרם: {brain.nativeInstagram ? <span className="text-emerald-300 font-bold">🟢 כן</span> : <span className="font-bold">⚪ לא</span>}
        </div>
        <button
          type="button"
          disabled={saving || (!brain.nativeInstagram && !accountOk)}
          onClick={() => onSwitch(!brain.nativeInstagram)}
          className={`${btn} px-4 py-2 shrink-0 ${brain.nativeInstagram ? "border-slate-600 text-slate-200 bg-slate-800/60" : "border-emerald-500 text-white bg-emerald-600"}`}
        >
          {brain.nativeInstagram ? "כבה את הבוט באינסטגרם" : "🚀 הפעל את הבוט באינסטגרם"}
        </button>
      </div>
      {brain.lastIgError && (
        <div className="text-[10.5px] text-rose-300" dir="auto">
          ⚠️ אינסטגרם דחה {brain.lastIgError.what} ({showDate(brain.lastIgError.at)}): {brain.lastIgError.message}
        </div>
      )}
    </div>
  );
}

const TOOL_NAMES: Record<string, string> = {
  link_customer_phone: "זיהוי הלקוח",
  get_available_slots: "בדיקת יומן",
  book_appointment: "קביעת תור",
  reschedule_appointment: "הזזת תור",
  cancel_appointment: "ביטול תור",
  note_for_staff: "הערה לצוות",
  learn_from_correction: "לימוד",
};
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} שנ׳`;

// How long the last WhatsApp answer took, and where the time went
// Who answers this bot's WhatsApp number right now — the same decision the webhook makes
// (server: /api/whatsapp/route). A bot marked "לא פעיל" that still got answers showed nothing.
function WaRoute({ agentId, request, refresh }: { agentId: string; request: Request; refresh: string }) {
  const [r, setR] = useState<any>(null);
  const load = () =>
    request(`/api/whatsapp/route?agentId=${encodeURIComponent(agentId)}`)
      .then((x) => x.json())
      .then(setR)
      .catch(() => setR({ error: true }));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, refresh]);
  if (!r) return <div className="text-[10.5px] text-slate-500">בודק מי עונה על המספר…</div>;
  if (r.error || !r.success || r.mode === "none") return null;
  const name = (a: any) => `"${a.name}"${a.self ? " (הבוט הזה)" : ""}${a.status === "Not Active" ? " — לא פעיל" : ""}`;
  return (
    <div className="text-[11px] border-t border-slate-800 pt-2 text-slate-300 flex items-center justify-between gap-2">
      <div>
        <b>מי עונה עכשיו על המספר:</b>{" "}
        {r.mode === "native" && r.answeredBy ? (
          <span className={r.answeredBy.self ? "text-emerald-300 font-bold" : "text-amber-300 font-bold"}>🤖 נועם, בשם הבוט {name(r.answeredBy)}</span>
        ) : r.mode === "stopped" ? (
          <span className="text-red-300 font-bold">⛔ אף אחד, הבוט מסומן "לא פעיל"</span>
        ) : (
          <span className="font-bold">⚪ n8n (הבוט הישן)</span>
        )}
        {r.numberBot && !(r.answeredBy && r.answeredBy.id === r.numberBot.id) && (
          <div className="text-[10.5px] text-slate-500">המספר רשום אצל הבוט {name(r.numberBot)}</div>
        )}
        {r.lookupError && <div className="text-[10.5px] text-red-300">שגיאה בחיפוש: {r.lookupError}</div>}
      </div>
      <button type="button" className={`${btn} shrink-0`} onClick={load}>רענן</button>
    </div>
  );
}

function WaTiming({ t }: { t: NonNullable<Brain["lastWaTiming"]> }) {
  const parts = [
    t.transcribe ? `תמלול ${sec(t.transcribe)}` : "",
    t.customer ? `CRM ${sec(t.customer)}` : "",
    t.ai.length ? `בינה מלאכותית ${t.ai.map(sec).join(" + ")}` : "",
    ...t.tools.map((x) => `${TOOL_NAMES[x.name] || x.name} ${sec(x.ms)}`),
    `שליחה ${sec(t.send)}`,
    t.model ? `מודל ${t.model}${t.model !== "gemini-3.5-flash" ? " (גיבוי)" : ""}` : "",
  ].filter(Boolean);
  return (
    <div className="text-[10.5px] text-slate-400 border-t border-slate-800 pt-2">
      ⏱️ התשובה האחרונה ({showDate(t.at)}) לקחה <b className={t.total > 15000 ? "text-amber-300" : "text-emerald-300"}>{sec(t.total)}</b>: {parts.join(" · ")}
      {t.error && <div className="text-red-300 mt-1">⚠️ {t.nothingSent ? "לא נשלחה ללקוח תשובה" : "נשלחה תשובה חלופית"} — {t.error}</div>}
    </div>
  );
}

// "📨 לענות למי שלא קיבל תשובה" (Haim, 2026-11-15): the customers who wrote since midnight and got
// nothing (or only the bot's failure apology) — first the list, then the bot answers them with an
// apology for the delay, a batch at a time (server: /api/bot-brain/answer-missed)
function AnswerMissed({ agentId, request }: { agentId: string; request: Request }) {
  const [list, setList] = useState<{ phone: string; name: string; since: string; count: number; last: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const call = async (send: boolean) => {
    const r = await request("/api/bot-brain/answer-missed", { method: "POST", body: JSON.stringify({ agentId, send }) });
    return r.json().catch(() => ({ success: false, message: "הבקשה נכשלה" }));
  };
  const check = async () => {
    setBusy(true);
    setNote("");
    try {
      const d: any = await call(false);
      if (!d.success) throw new Error(d.message || "הבדיקה נכשלה");
      setList(d.customers || []);
      if (!d.customers?.length) setNote("✓ אין היום לקוחות שנשארו בלי תשובה");
    } catch (e: any) {
      setNote(e?.message || "הבדיקה נכשלה");
    } finally {
      setBusy(false);
    }
  };
  const answerAll = async () => {
    if (!list?.length || !confirm(`הבוט יענה עכשיו ל-${list.length} לקוחות, עם התנצלות על העיכוב. להמשיך?`)) return;
    setBusy(true);
    let answered = 0;
    const failed: string[] = [];
    try {
      for (let round = 0; round < 20; round++) {
        setNote(`עונה… (${answered} נענו עד עכשיו)`);
        const d: any = await call(true);
        answered += d.answered?.length || 0;
        failed.push(...(d.failed || []).map((f: any) => `${f.phone}: ${f.reason}`));
        if (!d.success) throw new Error(d.message || "נכשל");
        if (!d.remaining) break;
      }
      setNote(`✓ הבוט ענה ל-${answered} לקוחות${failed.length ? ` · לא הצליח: ${failed.join(" · ")}` : ""}`);
      setList(null);
    } catch (e: any) {
      setNote(`${answered ? `הבוט ענה ל-${answered} לקוחות. ` : ""}${e?.message || "נכשל"}${failed.length ? ` · ${failed.join(" · ")}` : ""}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-[11px] border-t border-slate-800 pt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={check} className={`${btn} px-3 py-1.5 border-slate-600 text-slate-200`}>
          📨 מי לא קיבל היום תשובה?
        </button>
        {!!list?.length && (
          <button type="button" disabled={busy} onClick={answerAll} className={`${btn} px-3 py-1.5 border-emerald-500 text-white bg-emerald-600`}>
            לענות עכשיו ל-{list.length} לקוחות
          </button>
        )}
      </div>
      {!!list?.length && (
        <div className="max-h-48 overflow-y-auto flex flex-col gap-1">
          {list.map((c) => (
            <div key={c.phone} className="text-slate-300">
              <b>{c.name || c.phone}</b> <span className="text-slate-500">{c.phone} · {showDate(c.since)} · {c.count} הודעות</span> — {c.last}
            </div>
          ))}
        </div>
      )}
      {note && <div className="text-sky-200">{note}</div>}
    </div>
  );
}

// "🤖 המשך את השיחה עם לקוח" (Haim, 2026-12-06): the bot picks a customer's WhatsApp chat up from where it
// stopped, with no new message from them — first a preview (nothing sent, nothing booked), then send
// (server: /api/bot-brain/continue; only within Meta's 24h window)
function ContinueChat({ agentId, request }: { agentId: string; request: Request }) {
  const [phone, setPhone] = useState("");
  const [instr, setInstr] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<{ reply: string; options: string[]; windowOpen: boolean } | null>(null);
  const call = async (send: boolean) => {
    const r = await request("/api/bot-brain/continue", { method: "POST", body: JSON.stringify({ agentId, phone, note: instr || undefined, send }) });
    return r.json().catch(() => ({ success: false, message: "הבקשה נכשלה" }));
  };
  const run = async (send: boolean) => {
    if (send && !confirm("הבוט ישלח עכשיו הודעה ללקוח בוואטסאפ. להמשיך?")) return;
    setBusy(true);
    setNote("");
    try {
      const d: any = await call(send);
      if (!d.success) throw new Error(d.message || "נכשל");
      if (send) {
        setNote("✓ ההודעה נשלחה ללקוח");
        setPreview(null);
      } else setPreview({ reply: d.reply, options: d.options || [], windowOpen: !!d.windowOpen });
    } catch (e: any) {
      setNote(e?.message || "נכשל");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-[11px] border-t border-slate-800 pt-2 flex flex-col gap-2">
      <div className="text-slate-300 font-bold">🤖 המשך את השיחה עם לקוח (בלי שהוא כתב משהו חדש)</div>
      <div className="flex flex-wrap items-center gap-2">
        <input dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="050-0000000" className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 w-36" />
        <input value={instr} onChange={(e) => setInstr(e.target.value)} placeholder="הנחיה לבוט (לא חובה), למשל: תקבע לו באמירים" className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 flex-1 min-w-[200px]" />
        <button type="button" disabled={busy || !phone.trim()} onClick={() => run(false)} className={`${btn} px-3 py-1.5 border-slate-600 text-slate-200`}>👀 תצוגה מקדימה</button>
        {preview && (
          <button type="button" disabled={busy || !preview.windowOpen} onClick={() => run(true)} className={`${btn} px-3 py-1.5 border-emerald-500 text-white bg-emerald-600`}>
            שלח ללקוח
          </button>
        )}
      </div>
      {preview && (
        <div className="bg-slate-900 border border-slate-700 rounded p-2 text-slate-200 whitespace-pre-wrap">
          {preview.reply}
          {!!preview.options.length && <div className="mt-1 text-sky-300">{preview.options.map((o) => `[ ${o} ]`).join("  ")}</div>}
          {!preview.windowOpen && <div className="mt-1 text-amber-300">⚠️ עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח — אי אפשר לשלוח</div>}
        </div>
      )}
      {note && <div className="text-sky-200">{note}</div>}
    </div>
  );
}

// What the bot reads from the branch calendar right now — the only source it answers event dates from
function CalendarSeen({ agentId, request }: { agentId: string; request: Request }) {
  const [data, setData] = useState<any>(null);
  const load = async () => {
    setData(null);
    const r = await request(`/api/bot-brain/calendar-events?agentId=${encodeURIComponent(agentId)}`);
    setData(await r.json().catch(() => ({ success: false, message: "קריאה נכשלה" })));
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);
  const showDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  return (
    <div className={card}>
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-black text-white">📆 מה הבוט רואה ביומן הסניף (120 הימים הקרובים)</h4>
        <button type="button" className={`${btn} border-slate-700 text-slate-300`} onClick={load}>רענן</button>
      </div>
      <p className="text-[10.5px] text-slate-500">
        מכאן בלבד הבוט עונה על ימי סיוע, ביקורים בישובים ופתיחות. נכנס לכאן אירוע שנוסף ב-CRM ("אירוע / חסימה") או אירוע של "כל היום" ביומן גוגל — לא אירוע עם שעות שהוקלד ישירות בגוגל, ולא אירוע שכבר עבר.
      </p>
      {!data ? (
        <div className="text-[11px] text-slate-400">טוען…</div>
      ) : !data.success ? (
        <div className="text-[11px] text-red-300">{data.message || "קריאת היומן נכשלה"}</div>
      ) : !data.linked ? (
        <div className="text-[11px] text-amber-300">הבוט לא משויך לעסק בפורטל — אין לו גישה ליומן.</div>
      ) : data.configured === false ? (
        <div className="text-[11px] text-amber-300">יומן הסניף לא מחובר ב-CRM.</div>
      ) : !data.events.length ? (
        <div className="text-[11px] text-amber-300">הבוט לא רואה אף אירוע — הוא יענה שכרגע אין מועד מתוכנן.</div>
      ) : (
        <div className="flex flex-col gap-1 text-[11px] text-slate-200">
          {data.events.map((e: any) => (
            <div key={e.id}>
              • {showDay(e.from)}{e.to && e.to !== e.from ? `–${showDay(e.to)}` : ""}{e.startTime ? ` ${e.startTime}–${e.endTime}` : ""}: <b>{e.title}</b>
              {e.place ? ` 📍 ${e.place}` : ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
