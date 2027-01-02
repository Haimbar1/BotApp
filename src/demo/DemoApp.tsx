import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Bot, Check, Copy, Globe, Loader2, MessageCircle, Phone, Plus, Send, ShieldCheck } from "lucide-react";

// The public demo of a visitor's bot: /start (one field) → /d/<id> (talk to it). Server side: demo.ts.
// Colours are the website's (smartesek.com/bots), which sends people here.

interface Demo { id: string; site: string; businessName: string; facts: string[]; welcome: string; suggestions: string[]; left: number }
interface Msg { from: "customer" | "bot"; text: string; failed?: boolean }

const OFFICE = "972547866119";
const DARK = "bg-[linear-gradient(to_bottom_left,hsl(230,60%,12%),hsl(240,50%,18%),hsl(250,45%,10%))]";
const PRIMARY = "bg-[hsl(230,80%,55%)] text-white hover:bg-[hsl(230,80%,48%)]";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(230,80%,55%)]";

const whatsapp = (text: string) => `https://wa.me/${OFFICE}?text=${encodeURIComponent(text)}`;
const keyOf = (id: string) => `demo_key_${id}`;
const stored = (k: string) => {
  try {
    return localStorage.getItem(k) || "";
  } catch {
    return "";
  }
};

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(
    `/api/public/demo${path}`,
    body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined
  ).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data) throw new Error(data?.error || "אין תשובה מהשרת. בדקו את החיבור ונסו שוב.");
  return data;
}

const Header = () => (
  <header className={`${DARK} text-white`}>
    <div className="max-w-6xl mx-auto flex items-center justify-between px-4 sm:px-6 h-16">
      <a href="https://www.smartesek.com/bots" className="font-black text-xl">עסק חכם</a>
      <a href="/" className="px-4 py-2 rounded-full border border-white/25 text-sm font-semibold hover:bg-white/10">כניסה למערכת</a>
    </div>
  </header>
);

/** /start — one field, then the wait while the site is read. */
function Start({ onReady }: { onReady: (d: Demo) => void }) {
  const asked = useRef(false);
  const [site, setSite] = useState(() => (new URLSearchParams(window.location.search).get("site") || "").slice(0, 300));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const create = async () => {
    if (!site.trim()) return setError("כתבו את כתובת האתר.");
    setBusy(true);
    setError("");
    try {
      const out = await api<{ demo: Demo; editKey: string }>("", { site: site.trim() });
      try {
        localStorage.setItem(keyOf(out.demo.id), out.editKey);
      } catch {
        /* private window: the demo works, only teaching it more doesn't */
      }
      window.history.replaceState({}, "", `/d/${out.demo.id}`);
      onReady(out.demo);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  // Coming from the website with the address already typed: start at once (once, in StrictMode too)
  useEffect(() => {
    if (site && !asked.current) {
      asked.current = true;
      create();
    }
  }, []);

  return (
    <main className={`${DARK} flex-1 flex items-center justify-center px-4 py-16 text-white`}>
      {busy ? (
        <div role="status" className="text-center max-w-md">
          <Loader2 size={44} className="mx-auto mb-6 animate-spin text-emerald-400" aria-hidden />
          <h1 className="text-3xl font-black mb-3">הבוט קורא את האתר שלכם</h1>
          <p className="text-white/75 break-all" dir="ltr">{site}</p>
          <p className="mt-4 text-white/75">זה לוקח עד דקה. אל תסגרו את הדף.</p>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); create(); }} className="w-full max-w-lg">
          <h1 className="text-4xl font-black mb-3">נכיר את העסק שלכם</h1>
          <p className="text-lg text-white/80 mb-8">הבוט ילמד מהאתר, ותוכלו לדבר איתו כאן. בלי התקנה ובלי לחבר וואטסאפ.</p>
          <label htmlFor="site" className="block mb-2 font-semibold">כתובת האתר</label>
          <input
            id="site" dir="ltr" inputMode="url" autoComplete="url" value={site} placeholder="www.mybusiness.co.il"
            onChange={(e) => setSite(e.target.value)}
            className="w-full h-14 px-4 rounded-xl bg-white text-slate-900 placeholder:text-slate-500 outline-none focus:ring-4 focus:ring-emerald-400/60"
          />
          {error && <p role="alert" className="mt-3 font-semibold text-red-200">{error}</p>}
          <button className={`mt-4 w-full h-14 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer ${PRIMARY}`}>
            בנו לי בוט <ArrowLeft size={18} aria-hidden />
          </button>
          <a href={whatsapp("היי, אשמח להדגמה של בוט לעסק שלי")} target="_blank" rel="noopener noreferrer" className="block mt-5 text-center underline underline-offset-4">
            אין לי אתר, אשמח שתכינו לי הדגמה
          </a>
        </form>
      )}
    </main>
  );
}

const LOOKS = {
  whatsapp: { label: "כך זה בוואטסאפ", icon: MessageCircle, header: "bg-[#075E54]", page: "bg-[#ECE5DD]", mine: "bg-[#DCF8C6] text-slate-900" },
  site: { label: "כך זה באתר", icon: Globe, header: "bg-[hsl(230,80%,50%)]", page: "bg-slate-100", mine: "bg-[hsl(230,80%,55%)] text-white" },
} as const;
type Look = keyof typeof LOOKS;

function Chat({ demo }: { demo: Demo }) {
  const [look, setLook] = useState<Look>("whatsapp");
  const [messages, setMessages] = useState<Msg[]>([{ from: "bot", text: demo.welcome }]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(demo.left);
  const box = useRef<HTMLDivElement>(null);
  const l = LOOKS[look];

  useEffect(() => {
    if (messages.length > 1) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [messages, busy]);

  const send = async (value: string) => {
    const message = value.trim();
    if (!message || busy || left <= 0) return;
    const history = messages.filter((m) => !m.failed);
    setMessages((m) => [...m, { from: "customer", text: message }]);
    setText("");
    setBusy(true);
    try {
      const out = await api<{ reply: string; left: number }>(`/${demo.id}/chat`, { message, history });
      setMessages((m) => [...m, { from: "bot", text: out.reply }]);
      setLeft(out.left);
    } catch (e: any) {
      setMessages((m) => [...m, { from: "bot", text: e.message, failed: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="שיחה עם הבוט" className="w-full max-w-lg mx-auto">
      <div role="group" aria-label="איך זה ייראה" className="grid grid-cols-2 gap-1 p-1 mb-3 rounded-2xl bg-slate-200">
        {(Object.keys(LOOKS) as Look[]).map((k) => {
          const Icon = LOOKS[k].icon;
          return (
            <button
              key={k} type="button" aria-pressed={look === k} onClick={() => setLook(k)}
              className={`h-11 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer ${FOCUS} ${look === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
            >
              <Icon size={17} aria-hidden /> {LOOKS[k].label}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col h-[600px] max-h-[78vh] rounded-3xl overflow-hidden shadow-xl shadow-slate-400/30 bg-white">
        <div className={`flex items-center gap-3 px-5 py-4 text-white ${l.header}`}>
          <span className="w-10 h-10 shrink-0 rounded-full bg-white/20 flex items-center justify-center"><Bot size={20} aria-hidden /></span>
          <div className="min-w-0">
            <p className="font-bold truncate">{demo.businessName}</p>
            <p className="text-sm text-white/85">הדגמה של הבוט</p>
          </div>
        </div>
        <div ref={box} aria-live="polite" className={`flex-1 overflow-y-auto flex flex-col gap-3 p-4 ${l.page}`}>
          {messages.map((m, i) => (
            <p
              key={i}
              className={`max-w-[84%] px-4 py-2.5 rounded-2xl leading-relaxed whitespace-pre-wrap break-words shadow-sm ${
                m.from === "customer" ? `self-start rounded-tr-md ${l.mine}` : `self-end rounded-tl-md ${m.failed ? "bg-red-50 text-red-800" : "bg-white text-slate-900"}`
              }`}
            >
              {m.text}
            </p>
          ))}
          {busy && <p className="self-end px-4 py-2.5 rounded-2xl bg-white text-slate-600 shadow-sm">מקליד...</p>}
          {messages.length === 1 && demo.suggestions.length > 0 && (
            <div className="mt-auto flex flex-col items-start gap-2">
              {demo.suggestions.map((s) => (
                <button
                  key={s} type="button" onClick={() => send(s)}
                  className={`px-4 py-2.5 rounded-2xl bg-white border border-slate-300 text-right text-slate-900 font-medium hover:border-[hsl(230,80%,55%)] cursor-pointer ${FOCUS}`}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="flex gap-2 p-3 border-t border-slate-200">
          <input
            aria-label="הודעה לבוט" value={text} maxLength={500} disabled={left <= 0} onChange={(e) => setText(e.target.value)}
            placeholder={left > 0 ? "שאלו אותו כמו לקוח" : "ההדגמה הסתיימה"}
            className={`flex-1 min-w-0 h-12 px-4 rounded-full bg-slate-100 text-slate-900 placeholder:text-slate-500 ${FOCUS}`}
          />
          <button
            aria-label="שליחה" disabled={busy || !text.trim() || left <= 0}
            className={`w-12 h-12 shrink-0 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-40 ${PRIMARY} ${FOCUS}`}
          >
            <Send size={19} className="-scale-x-100" aria-hidden />
          </button>
        </form>
      </div>
      {left <= 10 && (
        <p className="mt-3 text-center text-sm text-slate-600">
          {left > 0 ? `נשארו ${left} הודעות בהדגמה` : "הגעתם לסוף ההדגמה. רוצים להמשיך? דברו איתנו."}
        </p>
      )}
    </section>
  );
}

function Teach({ demo, editKey }: { demo: Demo; editKey: string }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    setError("");
    try {
      await api(`/${demo.id}/extra`, { text, editKey });
      setText("");
      setState("done");
    } catch (err: any) {
      setError(err.message);
      setState("idle");
    }
  };

  return (
    <form onSubmit={save} className="mt-6 pt-6 border-t border-slate-200">
      <label htmlFor="extra" className="block mb-2 font-bold text-slate-900">חסר משהו? ספרו לבוט</label>
      <textarea
        id="extra" rows={3} maxLength={8000} value={text}
        onChange={(e) => { setText(e.target.value); setState("idle"); }}
        placeholder="למשל: בשישי פתוחים עד 13:00, משלוח עולה 30 ₪"
        className={`w-full p-3 rounded-xl border border-slate-300 text-slate-900 placeholder:text-slate-500 ${FOCUS}`}
      />
      <div className="flex items-center gap-4 mt-2">
        <button disabled={!text.trim() || state === "busy"} className={`h-11 px-5 shrink-0 whitespace-nowrap rounded-xl font-bold flex items-center gap-2 cursor-pointer disabled:opacity-40 ${PRIMARY} ${FOCUS}`}>
          <Plus size={17} aria-hidden /> {state === "busy" ? "מוסיף..." : "הוספה לבוט"}
        </button>
        {state === "done" && <p role="status" className="font-semibold text-emerald-700">נוסף. שאלו אותו על זה.</p>}
      </div>
      {error && <p role="alert" className="mt-2 font-semibold text-red-700">{error}</p>}
    </form>
  );
}

const CALM = [
  "הבוט עונה רק למי שכתב לכם. הוא לא פונה לאף אחד ביוזמתו.",
  "החיבור נעשה בדף הרשמי של Meta.",
  "ממשיכים לענות מהטלפון כרגיל, ואפשר לנתק את הבוט בכל רגע.",
];

function DemoPage({ demo }: { demo: Demo }) {
  const [copied, setCopied] = useState(false);
  const editKey = stored(keyOf(demo.id));
  const link = `${window.location.origin}/d/${demo.id}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      window.prompt("הקישור להדגמה:", link);
    }
  };

  return (
    <main className="flex-1 bg-[hsl(225,25%,97%)] text-slate-900">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 lg:py-12">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <h1 className="text-3xl sm:text-4xl font-black">הבוט של {demo.businessName} מוכן לשיחה</h1>
            <p className="mt-2 text-lg text-slate-600">הוא רץ אצלנו, רק להדגמה. שום וואטסאפ לא מחובר.</p>
          </div>
          <button type="button" onClick={copy} className={`h-11 px-5 rounded-xl bg-white border border-slate-300 font-bold flex items-center gap-2 cursor-pointer hover:border-[hsl(230,80%,55%)] ${FOCUS}`}>
            {copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />} {copied ? "הקישור הועתק" : "העתקת קישור להדגמה"}
          </button>
        </div>
        <div className="grid lg:grid-cols-[1.1fr_1fr] gap-8 lg:gap-12 items-start">
          <Chat demo={demo} />
          <div className="space-y-6">
            <section className="p-6 rounded-3xl bg-white border border-slate-200">
              <h2 className="text-xl font-black mb-4">מה הוא למד מהאתר <span dir="ltr">{demo.site}</span></h2>
              <ul className="space-y-3">
                {demo.facts.map((f) => (
                  <li key={f} className="flex gap-3"><Check size={20} className="shrink-0 mt-0.5 text-emerald-600" aria-hidden /> {f}</li>
                ))}
              </ul>
              {editKey && <Teach demo={demo} editKey={editKey} />}
            </section>
            <section className={`p-6 rounded-3xl text-white ${DARK}`}>
              <h2 className="text-2xl font-black mb-5">רוצים אותו אצלכם בעסק?</h2>
              <div className="grid sm:grid-cols-2 gap-3">
                <a
                  href={whatsapp(`היי, ניסיתי את הבוט של ${demo.businessName} ואשמח להמשיך: ${link}`)}
                  target="_blank" rel="noopener noreferrer"
                  className={`min-h-12 px-4 rounded-xl font-bold flex items-center justify-center gap-2 ${PRIMARY}`}
                >
                  <MessageCircle size={18} aria-hidden /> כתבו לנו
                </a>
                <a href={`tel:+${OFFICE}`} className="min-h-12 px-4 rounded-xl font-bold flex items-center justify-center gap-2 border border-white/30 hover:bg-white/10">
                  <Phone size={18} aria-hidden /> <span dir="ltr">054-786-6119</span>
                </a>
              </div>
              <h3 className="flex items-center gap-2 font-bold mt-7 mb-3"><ShieldCheck size={20} className="text-emerald-400" aria-hidden /> חוששים לחבר את הוואטסאפ?</h3>
              <ul className="space-y-2 text-white/85">{CALM.map((c) => <li key={c}>{c}</li>)}</ul>
              <p className="mt-3 text-white/85">אפשר גם להתחיל רק עם הבוט באתר, ולחבר וואטסאפ אחר כך.</p>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}

export default function DemoApp() {
  const id = window.location.pathname.match(/^\/d\/([\w-]+)/)?.[1] || "";
  const [demo, setDemo] = useState<Demo | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    document.documentElement.lang = "he";
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.appendChild(robots);
    if (id) api<{ demo: Demo }>(`/${id}`).then((r) => setDemo(r.demo)).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    document.title = demo ? `הדגמה: הבוט של ${demo.businessName}` : "בוט לעסק שלכם | עסק חכם";
  }, [demo]);

  return (
    <div dir="rtl" className="min-h-screen flex flex-col font-sans">
      <Header />
      {demo ? (
        <DemoPage demo={demo} />
      ) : !id ? (
        <Start onReady={setDemo} />
      ) : (
        <main className="flex-1 flex flex-col items-center justify-center gap-6 px-4 text-center bg-[hsl(225,25%,97%)] text-slate-900">
          {error ? (
            <>
              <h1 className="text-2xl font-black">{error}</h1>
              <a href="/start" className={`px-6 py-3 rounded-xl font-bold ${PRIMARY}`}>יצירת הדגמה חדשה</a>
            </>
          ) : (
            <Loader2 size={36} className="animate-spin" aria-label="טוען" />
          )}
        </main>
      )}
    </div>
  );
}
