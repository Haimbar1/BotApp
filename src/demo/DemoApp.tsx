import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, Globe, Link as LinkIcon, Loader2, Phone, ShieldCheck } from "lucide-react";
import Chat from "../chat/Chat";
import Learned, { type Lesson } from "../chat/Learned";
import SignIn from "../my/SignIn";
import { DARK, FOCUS, PRIMARY, WhatsAppButton, WhatsAppIcon, api, officePhone, officeWhatsapp, store } from "../chat/ui";

// The public demo of a visitor's bot: /start (one field) → /d/<id> (talk to it). Server side: demo.ts.

interface Demo extends Lesson { id: string; site: string; businessName: string; welcome: string; suggestions: string[]; left: number }
const DEMO = "/api/public/demo";
/** Where the visitor came from: the marks the landing page passed on, or those of a link straight to here. */
const arrival = () => {
  const q = Object.fromEntries(new URLSearchParams(window.location.search));
  if (Object.keys(q).some((k) => /^(utm_|fbclid|gclid|ad_id|ref$)/.test(k))) return q;
  const host = document.referrer ? new URL(document.referrer).hostname : "";
  return !host || /(^|\.)smartesek\.com$/.test(host) ? q : { ...q, ref: host };
};
const keyOf = (id: string) => `demo_key_${id}`;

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
      const out = await api<{ demo: Demo; editKey: string }>(DEMO, { site: site.trim(), from: arrival() });
      store.set(keyOf(out.demo.id), out.editKey);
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
          <a href={officeWhatsapp("היי, אשמח להדגמה של בוט לעסק שלי")} target="_blank" rel="noopener noreferrer" className="mt-5 flex items-center justify-center gap-2 underline underline-offset-4">
            <WhatsAppIcon size={18} /> אין לי אתר, כתבו לי בוואטסאפ
          </a>
        </form>
      )}
    </main>
  );
}

/** The demo becomes their own bot: a phone, a Google account, and it's open. */
function Claim({ demo, editKey, clientId }: { demo: Demo; editKey: string; clientId: string }) {
  const [phone, setPhone] = useState("");
  const [left, setLeft] = useState(false); // the phone is with us; now the sign-in
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = async () => {
    setBusy(true);
    setError("");
    await api("/api/my-bot/interested", { demoId: demo.id, editKey, phone }).then(() => setLeft(true), (e) => setError(e.message));
    setBusy(false);
  };
  return (
    <>
      <h2 className="text-2xl font-black mb-2">אני רוצה את הבוט הזה</h2>
      <p className="mb-2 text-white/85">הבוט נשאר עם כל מה שלמד. מיד אחרי ההתחברות תוכלו:</p>
      <ul className="mb-4 space-y-2 font-semibold">
        <li className="flex items-center gap-3"><Globe size={19} className="shrink-0 text-emerald-300" aria-hidden /> לחבר אותו לאתר שלכם, עם קוד מוכן</li>
        <li className="flex items-center gap-3"><WhatsAppIcon size={19} className="text-emerald-300" /> לחבר אותו לוואטסאפ של העסק</li>
        <li className="flex items-center gap-3"><LinkIcon size={19} className="shrink-0 text-emerald-300" aria-hidden /> לשלוח ללקוחות קישור לדף של הבוט</li>
      </ul>
      <p className="mb-5 font-bold text-emerald-300">החודש הראשון חינם, בלי כרטיס אשראי. קודם מנסים.</p>
      <form onSubmit={(e) => { e.preventDefault(); next(); }}>
      <label htmlFor="phone" className="block mb-2 font-semibold">הטלפון שלכם, כדי שנוכל לעזור</label>
      <input id="phone" type="tel" dir="ltr" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setLeft(false); }} placeholder="050-123-4567" className="w-full h-12 px-4 mb-4 rounded-xl bg-white text-slate-900 placeholder:text-slate-500 outline-none focus:ring-4 focus:ring-emerald-400/60" />
      {!left && <button disabled={busy || !phone.trim()} className={`w-full min-h-12 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${PRIMARY}`}>{busy ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <ArrowLeft size={18} aria-hidden />} המשך</button>}
      {error && <p role="alert" className="mt-3 font-semibold text-red-200">{error}</p>}
      </form>
      {left && <p role="status" className="mb-3 font-semibold">קיבלנו. נשאר רק להיכנס עם Google:</p>}
      {left && <SignIn dark clientId={clientId} body={{ demoId: demo.id, editKey, phone }} link={`${window.location.origin}/d/${demo.id}#k=${editKey}`} />}
      <p className="mt-6 mb-3 font-semibold">רוצים לשאול קודם?</p>
    </>
  );
}

/** Ours: we open the bot for this customer and go on to connect it. */
function ForCustomer({ demo, ready }: { demo: Demo; ready: boolean }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "w-full h-12 px-4 rounded-xl bg-white text-slate-900 outline-none focus:ring-4 focus:ring-emerald-400/60";
  const open = async () => {
    setBusy(true);
    setError("");
    try {
      const out = await api<{ id: string }>("/api/my-bot/for-customer", { demoId: demo.id, name, phone }, store.get("cyber_session_token"));
      window.location.href = `/my?bot=${out.id}`;
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <section className={`p-6 rounded-3xl text-white ${DARK}`}>
      <h2 className="text-2xl font-black mb-2">לפתוח את הבוט הזה ללקוח</h2>
      <p className="mb-5 text-white/85">רק אתם רואים את זה. הבוט נפתח עם כל מה שלמד, ומשם מחברים לו וואטסאפ ואתר.</p>
      {!ready ? <p className="font-semibold text-amber-200">עוד לא זמין: העדכון בפורטל עדיין לא עלה.</p> : (
        <form onSubmit={(e) => { e.preventDefault(); open(); }} className="space-y-4">
          <label className="block"><span className="block mb-2 font-semibold">שם הלקוח</span><input value={name} onChange={(e) => setName(e.target.value)} className={input} /></label>
          <label className="block"><span className="block mb-2 font-semibold">הטלפון שלו</span><input type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} className={input} /></label>
          <button disabled={busy} className={`w-full min-h-12 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${PRIMARY}`}>{busy && <Loader2 size={18} className="animate-spin" aria-hidden />} פתיחת הבוט וחיבור וואטסאפ</button>
          {error && <p role="alert" className="font-semibold text-red-200">{error}</p>}
        </form>
      )}
    </section>
  );
}

const CALM = [
  "הבוט עונה רק למי שכתב לכם. הוא לא פונה לאף אחד ביוזמתו.",
  "החיבור נעשה בדף הרשמי של Meta.",
  "ממשיכים לענות מהטלפון כרגיל, ואפשר לנתק את הבוט בכל רגע.",
];

function DemoPage({ demo: first }: { demo: Demo }) {
  const [demo, setDemo] = useState(first);
  const [look, setLook] = useState<"whatsapp" | "site">("whatsapp");
  const [copied, setCopied] = useState(false);
  const [reading, setReading] = useState(!first.learned);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<{ open: boolean; googleClientId: string; us: boolean } | null>(null);
  const started = useRef(false);
  const editKey = store.get(keyOf(demo.id));
  const link = `${window.location.origin}/d/${demo.id}`;

  // The whole site is read while the visitor already talks to the bot
  const learn = async () => {
    setReading(true);
    setFailed(false);
    try {
      let next = (await api<{ demo: Demo }>(`${DEMO}/${demo.id}/learn`, {})).demo;
      // another tab is reading it: look again for a minute
      for (let i = 0; i < 12 && !next.learned; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        next = (await api<{ demo: Demo }>(`${DEMO}/${demo.id}`)).demo;
      }
      setDemo(next);
      setFailed(!next.learned);
    } catch {
      setFailed(true);
    } finally {
      setReading(false);
    }
  };
  useEffect(() => {
    const ours = store.get("cyber_session_token");
    if (editKey || ours) api<{ open: boolean; googleClientId: string; us: boolean }>("/api/my-bot/open", undefined, ours).then(setOpen).catch(() => {});
  }, []);
  useEffect(() => {
    if (!first.learned && !started.current) {
      started.current = true;
      learn();
    }
  }, []);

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
            <p className="mt-2 text-lg text-slate-700">הוא רץ אצלנו, רק להדגמה. שום וואטסאפ לא מחובר.</p>
          </div>
          <button type="button" onClick={copy} className={`h-11 px-5 rounded-xl bg-white border border-slate-300 font-bold flex items-center gap-2 cursor-pointer hover:border-[hsl(230,80%,55%)] ${FOCUS}`}>
            {copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />} {copied ? "הקישור הועתק" : "העתקת קישור להדגמה"}
          </button>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-8 lg:gap-12 items-start">
          <div className="w-full max-w-lg mx-auto">
            <div role="group" aria-label="איך זה ייראה" className="grid grid-cols-2 gap-1 p-1 mb-3 rounded-2xl bg-slate-200">
              {([["whatsapp", "כך זה בוואטסאפ"], ["site", "כך זה באתר"]] as const).map(([k, label]) => (
                <button
                  key={k} type="button" aria-pressed={look === k} onClick={() => setLook(k)}
                  className={`h-11 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer ${FOCUS} ${look === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-700 hover:text-slate-900"}`}
                >
                  {k === "whatsapp" ? <WhatsAppIcon size={18} /> : <Globe size={18} aria-hidden />} {label}
                </button>
              ))}
            </div>
            <Chat
              base={`${DEMO}/${demo.id}`} bot={demo} look={look} note="הדגמה של הבוט" keep={`demo_chat_${demo.id}`}
              left={demo.left} limitNote="ההדגמה הסתיימה" extra={editKey ? { editKey } : undefined} className="h-[640px] max-h-[82dvh] rounded-3xl shadow-xl shadow-slate-400/30"
            />
          </div>
          <div className="min-w-0 space-y-6">
            {open?.us && <ForCustomer demo={demo} ready={open.open} />}
            <Learned
              site={demo.site} lesson={demo} reading={reading} failed={failed} retry={learn} allUrl={`${DEMO}/${demo.id}/learned`}
              teach={editKey ? (body) => api(`${DEMO}/${demo.id}/extra`, { ...body, editKey }) : undefined}
            />
            {!open?.us && <section className={`p-6 rounded-3xl text-white ${DARK}`}>
              {open?.open && editKey ? <Claim demo={demo} editKey={editKey} clientId={open.googleClientId} /> : <h2 className="text-2xl font-black mb-5">רוצים אותו אצלכם בעסק?</h2>}
              <WhatsAppButton text={`היי, ניסיתי את הבוט של ${demo.businessName} ואשמח להמשיך: ${link}`} />
              <a href={officePhone.href} className="mt-3 min-h-12 px-4 rounded-xl font-bold flex items-center justify-center gap-2 border border-white/30 hover:bg-white/10">
                <Phone size={18} aria-hidden /> <span dir="ltr">{officePhone.text}</span>
              </a>
              <h3 className="flex items-center gap-2 font-bold mt-7 mb-3"><ShieldCheck size={20} className="text-emerald-400" aria-hidden /> חוששים לחבר את הוואטסאפ?</h3>
              <ul className="space-y-2 text-white/85">{CALM.map((c) => <li key={c}>{c}</li>)}</ul>
              <p className="mt-3 text-white/85">אפשר גם להתחיל רק עם הבוט באתר, ולחבר וואטסאפ אחר כך.</p>
            </section>}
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
    // the maker's own link, opened in another browser: it carries the key, which stays here and leaves the address
    const key = window.location.hash.match(/^#k=([\w-]{24})$/)?.[1];
    if (id && key) {
      store.set(keyOf(id), key);
      window.history.replaceState({}, "", window.location.pathname);
    }
    if (id) api<{ demo: Demo }>(`${DEMO}/${id}`).then((r) => setDemo(r.demo)).catch((e) => setError(e.message));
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
