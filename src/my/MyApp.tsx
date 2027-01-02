import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bot, Check, ChevronDown, Download, Globe, Inbox, Loader2, Phone, UserRound } from "lucide-react";
import Chat from "../chat/Chat";
import Learned, { type Lesson } from "../chat/Learned";
import { DARK, FOCUS, PRIMARY, WA_GREEN, WhatsAppButton, WhatsAppIcon, api, store } from "../chat/ui";
import SignIn, { CopyButton, MY_SESSION } from "./SignIn";

// /my: the page of a customer who opened a bot by themselves - try it, connect it, teach it, and see who wrote to it.
// Server side: myBot.ts. We (the system's admins) see the list of them all, and open one with ?bot=<id>.

interface MyBot extends Lesson {
  id: string; site: string; businessName: string; welcome: string; suggestions: string[]; extra: string; web: boolean; whatsapp: boolean; freeUntil: string;
  connected: { phone: string; lastAt: string; error: string } | null;
}
interface Row { id: string; businessName: string; site: string; ownerName: string; phone: string; createdAt: string; freeUntil: string; whatsapp: boolean }
interface DemoRow { id: string; businessName: string; site: string; used: number; createdAt: string }
interface Box {
  waiting: { id: string; sessionId: string; channel: string; phone: string; name: string; text: string; at: string }[];
  conversations: { id: string; channel: string; phone: string; name: string; at: string; messages: { from: "bot" | "customer" | "person"; text: string; at: string }[]; files: { id: string; name: string }[] }[];
}

const asBot = new URLSearchParams(window.location.search).get("bot") || "";
const suffix = asBot ? `?bot=${encodeURIComponent(asBot)}` : "";
const token = () => (!asBot && store.get(MY_SESSION)) || store.get("cyber_session_token");
const call = <T,>(path: string, body?: unknown) => api<T>(`/api/my-bot/${path}${suffix}`, body, token());

const when = (iso: string) => new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const day = (iso: string) => new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long" }).format(new Date(iso));
const local = (phone: string) => phone.replace(/\D/g, "").replace(/^972/, "0");
const WHERE: Record<string, string> = { web: "באתר", whatsapp: "בוואטסאפ" };

const Card = ({ title, icon, children, aside }: { title: string; icon?: ReactNode; children: ReactNode; aside?: ReactNode }) => (
  <section className="p-6 rounded-3xl bg-white border border-slate-200">
    <div className="flex items-center gap-3 mb-4">
      {icon}
      <h2 className="flex-1 text-xl font-black">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

function Switch({ on, label, change }: { on: boolean; label: string; change: (on: boolean) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy}
      onClick={async () => { setBusy(true); await change(!on).finally(() => setBusy(false)); }}
      className={`h-11 flex items-center gap-2 font-semibold cursor-pointer disabled:opacity-50 rounded-lg ${FOCUS}`}
    >
      {on ? "פעיל" : "כבוי"}
      <span aria-hidden className={`w-12 h-7 p-1 rounded-full transition-colors ${on ? "bg-emerald-600" : "bg-slate-400"}`}>
        <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${on ? "-translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

function Connect({ bot, setBot, save }: { bot: MyBot; setBot: (b: MyBot) => void; save: (f: object) => Promise<void> }) {
  const code = `<script src="${window.location.origin}/bot-chat.js" data-bot="${bot.id}" async></script>`;
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  const refresh = () => call<{ bot: MyBot }>("connected", {}).then((r) => setBot(r.bot));

  // The window opens from the click itself - a browser blocks one that opens later
  const connect = async () => {
    const popup = window.open("about:blank", "smartesek-wa-connect", "width=520,height=720");
    setError("");
    setState("פותחים את החלון של Meta...");
    let origin = "";
    const end = (note: string) => {
      window.removeEventListener("message", heard);
      clearInterval(watch);
      setState(note);
    };
    const heard = (e: MessageEvent) => {
      if (!popup || e.origin !== origin || e.source !== popup) return;
      if (e.data?.type === "smartesek:whatsapp-connected") {
        end("");
        refresh().catch((err) => setError(err.message));
      }
    };
    const watch = setInterval(() => {
      if (!popup?.closed) return;
      end("");
      refresh().catch(() => {});
    }, 700);
    try {
      const { url } = await call<{ url: string }>("connect", {});
      origin = new URL(url).origin;
      if (!popup) return void (window.location.href = url);
      window.addEventListener("message", heard);
      popup.location.href = url;
      setState("ממשיכים בחלון שנפתח.");
    } catch (e: any) {
      popup?.close();
      end("");
      setError(e.message);
    }
  };

  const page = `${window.location.origin}/w/${bot.id}`;
  const tell = (step: "link" | "code") => void call("step", { step }).catch(() => {});
  const webPage = bot.web && (
      <Card title="הדף של הבוט שלכם" icon={<Bot size={22} className="text-[hsl(230,80%,50%)]" aria-hidden />}>
        <p className="mb-3 text-slate-700">דף מוכן עם הבוט, בלי להתקין כלום. אפשר לשלוח את הקישור ללקוחות, או לשים אותו בפייסבוק ובאינסטגרם.</p>
        <p dir="ltr" className="p-3 rounded-xl bg-slate-100 font-semibold break-all">{page.replace("https://", "")}</p>
        <div className="flex flex-wrap gap-3 mt-4">
          <a href={page} target="_blank" rel="noopener noreferrer" onClick={() => tell("link")} className={`h-11 px-5 rounded-xl font-bold flex items-center ${PRIMARY} ${FOCUS}`}>פתיחת הדף</a>
          <CopyButton text={page} onCopy={() => tell("link")} label="העתקת הקישור" className="border border-slate-300" />
        </div>
      </Card>
  );
  const site = (
      <Card title="קוד לאתר שלכם" icon={<Globe size={22} className="text-[hsl(230,80%,50%)]" aria-hidden />} aside={<Switch on={bot.web} label="הבוט באתר" change={(web) => save({ web })} />}>
        <p className="mb-3 text-slate-700">מדביקים את השורה הזאת באתר, לפני <code dir="ltr">&lt;/body&gt;</code>. אפשר לשלוח אותה למי שמטפל לכם באתר.</p>
        <pre dir="ltr" tabIndex={0} className={`p-4 rounded-xl bg-slate-900 text-slate-50 text-sm whitespace-pre-wrap break-all ${FOCUS}`}>{code}</pre>
        <div className="flex flex-wrap gap-3 mt-4">
          <CopyButton text={code} onCopy={() => tell("code")} label="העתקת הקוד" className={PRIMARY} />
        </div>
      </Card>
  );
  return (
    <div className="space-y-6">
      {!asBot && webPage}
      {!asBot && site}
      <Card title="בוואטסאפ" icon={<WhatsAppIcon size={24} className="text-[#0B7A4B]" />} aside={bot.connected && <Switch on={bot.whatsapp} label="הבוט בוואטסאפ" change={(whatsapp) => save({ whatsapp })} />}>
        {bot.connected ? (
          <>
            <p className="flex items-center gap-2 font-bold"><Check size={20} className="text-emerald-600" aria-hidden /> מחובר {bot.connected.phone && <span dir="ltr">{bot.connected.phone}</span>}</p>
            <p className="mt-2 text-slate-700">
              {bot.connected.error ? "ההודעה האחרונה לא נענתה. כתבו לנו ונבדוק." : bot.connected.lastAt ? `הודעה אחרונה הגיעה ב-${when(bot.connected.lastAt)}.` : "שלחו הודעה למספר הזה מטלפון אחר, והבוט יענה."}
            </p>
            <p className="mt-2 text-slate-700">רוצים לענות לבד לזמן מה? כבו אותו כאן, והכול חוזר להיות אצלכם בטלפון.</p>
          </>
        ) : (
          <>
            <ul className="space-y-2 mb-5 text-slate-700">
              <li>מתחברים בדף הרשמי של Meta, עם המספר שכבר ב-WhatsApp Business שלכם.</li>
              <li>ממשיכים לענות מהטלפון כרגיל.</li>
              <li>הבוט עונה רק למי שכותב לכם, ואפשר לכבות אותו כאן בכל רגע.</li>
            </ul>
            <button type="button" onClick={connect} disabled={!!state} className={`w-full sm:w-auto min-h-12 px-6 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${WA_GREEN} ${FOCUS}`}><WhatsAppIcon /> חיבור הוואטסאפ שלי</button>
            <p role="status" className="mt-3 min-h-6 font-semibold text-slate-700">{state}</p>
            {error && <p role="alert" className="font-semibold text-red-700">{error}</p>}
            <p className="text-slate-700">מעדיפים שנעשה את זה יחד? <a className={`font-bold underline underline-offset-4 ${FOCUS}`} target="_blank" rel="noopener noreferrer" href={`https://wa.me/972547866119?text=${encodeURIComponent(`היי, אשמח לעזרה בחיבור הוואטסאפ לבוט של ${bot.businessName}`)}`}>כתבו לנו בוואטסאפ</a></p>
          </>
        )}
      </Card>
      {asBot && <Handover bot={bot} />}
      {asBot && webPage}
      {asBot && site}
    </div>
  );
}

/** Ours: the customer's way in - their own link (they connect the WhatsApp from it), or later their Google account. */
function Handover({ bot }: { bot: MyBot }) {
  const [link, setLink] = useState<{ url: string; phone: string } | null>(null);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    call<{ token: string; phone: string }>("link", {}).then((r) => setLink({ url: `${window.location.origin}/my#s=${r.token}`, phone: r.phone })).catch((e) => setNote(e.message));
  }, []);
  const text = `היי, הבוט של ${bot.businessName} מוכן. בקישור הזה אפשר לנסות אותו ולחבר את הוואטסאפ של העסק: ${link?.url}`;
  return (
    <Card title="הלקוח מחבר בעצמו" icon={<UserRound size={22} className="text-[hsl(230,80%,50%)]" aria-hidden />}>
      <p className="mb-4 text-slate-700">החיבור דורש את הטלפון של הלקוח ואת חשבון הפייסבוק שלו. אם הוא לא לידכם, שלחו לו קישור אישי: הוא נכנס ישר לדף של הבוט שלו ולוחץ על "חיבור הוואטסאפ שלי". הקישור תקף שבועיים, ומי שמחזיק בו נכנס לבוט.</p>
      {link && (
        <div className="flex flex-wrap gap-3">
          <a href={`https://wa.me/${link.phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" className={`min-h-11 px-5 rounded-xl font-bold flex items-center gap-2 ${WA_GREEN} ${FOCUS}`}><WhatsAppIcon size={18} /> שליחה ללקוח בוואטסאפ</a>
          <CopyButton text={link.url} label="העתקת הקישור" className="border border-slate-300" />
        </div>
      )}
      <form className="mt-6 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); call("email", { email }).then(() => setNote("נשמר. הלקוח נכנס ב-app.smartesek.com/my."), (err) => setNote(err.message)); }}>
        <label className="flex-1 min-w-52"><span className="block mb-2 font-bold">כניסה קבועה עם Google (לא חובה)</span>
          <input type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@gmail.com" className={`w-full h-11 px-3 rounded-xl border border-slate-300 placeholder:text-slate-600 ${FOCUS}`} /></label>
        <button disabled={!email} className={`h-11 px-5 rounded-xl font-bold cursor-pointer disabled:opacity-40 ${PRIMARY} ${FOCUS}`}>שמירה</button>
      </form>
      <p role="status" className="mt-2 font-semibold text-slate-700">{note}</p>
    </Card>
  );
}

function Knows({ bot, setBot, save }: { bot: MyBot; setBot: (b: MyBot) => void; save: (f: object) => Promise<void> }) {
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState("");
  const started = useRef(false);
  const [form, setForm] = useState({ welcome: bot.welcome, suggestions: bot.suggestions.join("\n"), extra: bot.extra });
  const [note, setNote] = useState("");
  const area = `w-full p-3 rounded-xl border border-slate-300 ${FOCUS}`;
  const id = useId();

  const learn = async () => {
    setReading(true);
    setFailed("");
    try {
      setBot((await call<{ bot: MyBot }>("learn", {})).bot);
    } catch (e: any) {
      setFailed(e.message);
    } finally {
      setReading(false);
    }
  };
  useEffect(() => {
    if (bot.learned || started.current) return;
    started.current = true;
    learn();
  }, []);
  // what was learned or added meanwhile shows in the boxes
  useEffect(() => setForm({ welcome: bot.welcome, suggestions: bot.suggestions.join("\n"), extra: bot.extra }), [bot.welcome, bot.suggestions.join("\n"), bot.extra]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNote("שומר...");
    await save({ ...form, suggestions: form.suggestions.split("\n") }).then(() => setNote("נשמר."), (err) => setNote(err.message));
  };
  return (
    <div className="space-y-6">
      <Learned
        site={bot.site} lesson={bot} reading={reading} failed={!!failed} retry={learn} allUrl={`/api/my-bot/learned${suffix}`} token={token()}
        teach={(body) => call("extra", body)} onTaught={() => call<{ bot: MyBot }>("me").then((r) => setBot(r.bot)).catch(() => {})}
      />
      {failed && <p role="alert" className="font-semibold text-red-700">{failed}</p>}
      <Card title="מה הבוט אומר">
        <form onSubmit={submit} className="space-y-5">
          <label className="block"><span className="block mb-2 font-bold">הודעת פתיחה</span>
            <textarea rows={2} maxLength={300} value={form.welcome} onChange={(e) => setForm({ ...form, welcome: e.target.value })} className={area} /></label>
          <div>
            <label htmlFor={`${id}-q`} className="block mb-2 font-bold">שאלות מוכנות, שאלה בכל שורה</label>
            <textarea id={`${id}-q`} aria-describedby={`${id}-h`} rows={5} value={form.suggestions} onChange={(e) => setForm({ ...form, suggestions: e.target.value })} className={area} />
            <p id={`${id}-h`} className="mt-1 text-sm text-slate-700">הן מופיעות מתחת לכל תשובה. עד 8 שאלות.</p>
          </div>
          {bot.extra && (
            <label className="block"><span className="block mb-2 font-bold">מה שהוספתם לבוט</span>
              <textarea rows={6} maxLength={20000} value={form.extra} onChange={(e) => setForm({ ...form, extra: e.target.value })} className={area} /></label>
          )}
          <div className="flex items-center gap-4">
            <button className={`h-11 px-6 rounded-xl font-bold cursor-pointer ${PRIMARY} ${FOCUS}`}>שמירה</button>
            <p role="status" className="font-semibold text-slate-700">{note}</p>
          </div>
        </form>
      </Card>
      {bot.learned && (
        <button type="button" disabled={reading} onClick={learn} className={`min-h-11 px-4 rounded-xl border border-slate-300 bg-white font-bold cursor-pointer disabled:opacity-50 ${FOCUS}`}>האתר השתנה? לקרוא אותו שוב</button>
      )}
    </div>
  );
}

const Reply = ({ channel, phone }: { channel: string; phone: string }) =>
  phone ? (
    <span className="flex flex-wrap gap-2">
      <a href={`https://wa.me/${phone.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" className={`min-h-11 px-4 rounded-xl font-bold flex items-center gap-2 ${WA_GREEN} ${FOCUS}`}><WhatsAppIcon size={18} /> {channel === "whatsapp" ? "מעבר לשיחה" : "כתיבה בוואטסאפ"}</a>
      <a href={`tel:+${phone.replace(/\D/g, "")}`} className={`min-h-11 px-4 rounded-xl border border-slate-300 font-bold flex items-center gap-2 ${FOCUS}`}><Phone size={17} aria-hidden /> <span dir="ltr">{local(phone)}</span></a>
    </span>
  ) : (
    <span className="text-slate-700">לא השאיר טלפון.</span>
  );

function Talks({ box, reload }: { box: Box | null; reload: () => Promise<void> }) {
  const [error, setError] = useState("");
  const safe = (job: () => Promise<unknown>) => job().catch((e) => setError(e.message));
  const download = async (f: { id: string; name: string }) => {
    const r = await fetch(`/api/my-bot/file/${f.id}${suffix}`, { headers: { Authorization: `Bearer ${token()}` } });
    if (!r.ok) throw new Error("הקובץ כבר נמחק.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  if (!box) return <Loader2 size={30} className="mx-auto mt-10 animate-spin" aria-label="טוען" />;
  const files = (session: string) =>
    (box.conversations.find((c) => c.id === session)?.files || []).map((f) => (
      <button key={f.id} type="button" onClick={() => safe(() => download(f))} className={`max-w-full min-h-11 px-4 rounded-xl border border-slate-300 font-bold flex items-center gap-2 cursor-pointer ${FOCUS}`}><Download size={17} className="shrink-0" aria-hidden /> <span className="truncate">{f.name}</span></button>
    ));
  return (
    <div className="space-y-6">
      {error && <p role="alert" className="font-semibold text-red-700">{error}</p>}
      <Card title={box.waiting.length ? `מחכים לכם (${box.waiting.length})` : "מחכים לכם"} icon={<UserRound size={22} className="text-amber-700" aria-hidden />}>
        {!box.waiting.length && <p className="text-slate-700">אף אחד לא מחכה. מי שיבקש נציג או הצעת מחיר יופיע כאן.</p>}
        <ul className="divide-y divide-slate-200">
          {box.waiting.map((w) => (
            <li key={w.id} className="py-4 first:pt-0 last:pb-0">
              <p className="font-bold">{w.name || "לקוח"} <span className="font-normal text-slate-700">{WHERE[w.channel]}, {when(w.at)}</span></p>
              <p className="my-2 whitespace-pre-wrap">{w.text}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Reply channel={w.channel} phone={w.phone} />
                {files(w.sessionId)}
                <button type="button" onClick={() => safe(() => call("done", { id: w.id }).then(reload))} className={`min-h-11 px-4 rounded-xl border border-slate-300 font-bold flex items-center gap-2 cursor-pointer ${FOCUS}`}><Check size={17} aria-hidden /> טופל</button>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="כל השיחות" icon={<Inbox size={22} className="text-[hsl(230,80%,50%)]" aria-hidden />}>
        {!box.conversations.length && <p className="text-slate-700">עוד לא כתבו לבוט. חברו אותו לאתר או לוואטסאפ, והשיחות יופיעו כאן.</p>}
        <div className="divide-y divide-slate-200">
          {box.conversations.map((c) => (
            <details key={c.id} className="group py-1">
              <summary className={`py-3 flex items-center gap-3 cursor-pointer list-none rounded-lg ${FOCUS}`}>
                <span className="flex-1 min-w-0">
                  <span className="block font-bold truncate">{c.name || (c.phone ? <bdi>{local(c.phone)}</bdi> : "גולש באתר")}</span>
                  <span className="block truncate text-slate-700">{c.messages.at(-1)?.text}</span>
                </span>
                <span className="text-sm text-slate-700">{WHERE[c.channel]}<br />{when(c.at)}</span>
                <ChevronDown size={18} className="shrink-0 group-open:rotate-180" aria-hidden />
              </summary>
              <div className="my-2 p-4 max-h-96 overflow-y-auto flex flex-col gap-2 rounded-2xl bg-slate-100">
                {c.messages.map((m, i) => (
                  <p key={i} className={`max-w-[86%] px-4 py-2 rounded-2xl whitespace-pre-wrap break-words ${m.from === "customer" ? "self-start bg-[#DCF8C6]" : "self-end bg-white"}`}>
                    {m.from === "person" && <span className="block text-sm font-bold text-slate-700">עניתם מהטלפון</span>}{m.text}
                  </p>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pb-3"><Reply channel={c.channel} phone={c.phone} />{files(c.id)}</div>
            </details>
          ))}
        </div>
      </Card>
    </div>
  );
}

const TABS = [["connect", "חיבור"], ["knows", "מה הוא יודע"], ["talks", "שיחות"]] as const;
type Tab = (typeof TABS)[number][0];

function Mine({ bot: first }: { bot: MyBot }) {
  const [bot, setBot] = useState(first);
  const [tab, setTab] = useState<Tab>(first.learned || asBot ? "connect" : "knows");
  const [box, setBox] = useState<Box | null>(null);
  const reload = () => call<Box>("inbox").then(setBox);
  const save = async (f: object) => setBot((await call<{ bot: MyBot }>("settings", f)).bot);
  useEffect(() => {
    document.title = `הבוט של ${bot.businessName}`;
    const load = () => document.visibilityState === "visible" && reload().catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 lg:py-12">
      <h1 className="text-3xl sm:text-4xl font-black">הבוט של {bot.businessName}</h1>
      <p className="mt-2 mb-8 text-lg text-slate-700">{bot.connected ? "מחובר לוואטסאפ." : "מוכן. אפשר כבר לשלוח ללקוחות את הדף שלו."}{new Date(bot.freeUntil) > new Date() && ` חינם עד ${day(bot.freeUntil)}.`}</p>
      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-8 lg:gap-12 items-start">
        <div className="min-w-0">
          <div role="group" aria-label="מה להציג" className="grid grid-cols-3 gap-1 p-1 mb-6 rounded-2xl bg-slate-200">
            {TABS.map(([k, label]) => (
              <button
                key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}
                className={`min-h-11 rounded-xl font-bold flex items-center justify-center gap-2 cursor-pointer ${FOCUS} ${tab === k ? "bg-white shadow-sm" : "text-slate-700 hover:text-slate-900"}`}
              >
                {label} {k === "talks" && !!box?.waiting.length && <span className="min-w-6 px-1.5 rounded-full bg-amber-300 text-amber-950 text-sm" aria-label={`${box.waiting.length} מחכים`}>{box.waiting.length}</span>}
              </button>
            ))}
          </div>
          {tab === "connect" && <Connect bot={bot} setBot={setBot} save={save} />}
          {tab === "knows" && <Knows bot={bot} setBot={setBot} save={save} />}
          {tab === "talks" && <Talks box={box} reload={reload} />}
        </div>
        <div className="w-full max-w-lg mx-auto lg:sticky lg:top-6">
          <h2 className="text-xl font-black mb-3">נסו אותו</h2>
          <Chat base={`/api/public/my-bot/${bot.id}`} bot={bot} look="whatsapp" note="שיחת ניסיון, רק אתם רואים" keep={`my_test_${bot.id}`} test className="h-[600px] max-h-[82dvh] rounded-3xl shadow-xl shadow-slate-400/30" />
        </div>
      </div>
    </div>
  );
}

const Everyone = ({ rows, demos }: { rows: Row[]; demos: DemoRow[] }) => (
  <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 lg:py-12">
    <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
      <h1 className="text-3xl font-black">בוטים של לידים ({rows.length})</h1>
      <a href="/start" className={`min-h-11 px-5 rounded-xl font-bold flex items-center ${PRIMARY} ${FOCUS}`}>הדגמה לליד חדש</a>
    </div>
    {!rows.length && <p className="text-lg text-slate-700">עוד אין. פתחו בוט מאחת ההדגמות שלמטה.</p>}
    <ul className="divide-y divide-slate-200 rounded-3xl bg-white border border-slate-200 px-6">
      {rows.map((r) => (
        <li key={r.id} className="py-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex-1 min-w-52">
            <a href={`/my?bot=${r.id}`} className={`text-lg font-black underline underline-offset-4 ${FOCUS}`}>{r.businessName}</a>
            <p className="text-slate-700">{r.ownerName && `${r.ownerName}, `}<bdi>{r.site}</bdi>, נפתח ב-{when(r.createdAt)}</p>
            <p className="text-slate-700">{r.whatsapp ? "וואטסאפ מחובר" : "וואטסאפ עוד לא מחובר"}. {new Date(r.freeUntil) > new Date() ? `חינם עד ${day(r.freeUntil)}` : `החודש החינמי נגמר ב-${day(r.freeUntil)}`}</p>
          </div>
          <Reply channel="web" phone={r.phone} />
        </li>
      ))}
    </ul>
    <h2 className="text-2xl font-black mt-12 mb-2">הדגמות מהחודש האחרון ({demos.length})</h2>
    <p className="mb-4 text-slate-700">נכנסים להדגמה, מנסים, ואם היא טובה פותחים ממנה בוט לליד.</p>
    <ul className="divide-y divide-slate-200 rounded-3xl bg-white border border-slate-200 px-6">
      {demos.map((d) => (
        <li key={d.id} className="py-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex-1 min-w-52">
            <p className="text-lg font-bold">{d.businessName}</p>
            <p className="text-slate-700"><bdi>{d.site}</bdi>, {when(d.createdAt)}, {d.used ? `${d.used} הודעות` : "עוד לא דיברו איתו"}</p>
          </div>
          <a href={`/d/${d.id}`} className={`min-h-11 px-4 rounded-xl border border-slate-300 font-bold flex items-center hover:border-[hsl(230,80%,55%)] ${FOCUS}`}>להדגמה ולפתיחת בוט</a>
        </li>
      ))}
    </ul>
  </div>
);

export default function MyApp() {
  const [bot, setBot] = useState<MyBot | null>(null);
  const [rows, setRows] = useState<{ bots: Row[]; demos: DemoRow[] } | null>(null);
  const [clientId, setClientId] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    const back = new URLSearchParams(window.location.search).get("wa_status") === "connected";
    // the customer's own link from us: it signs them in, and leaves the address
    const own = window.location.hash.match(/^#s=([\w.-]+)$/)?.[1];
    if (own) {
      store.set(MY_SESSION, own);
      window.history.replaceState({}, "", "/my");
    }
    if (back) window.history.replaceState({}, "", `/my${suffix}`);
    // "בוטים של לידים" in the system: the list, also when this browser is signed in to a bot of its own
    const list = new URLSearchParams(window.location.search).has("all");
    if (token()) {
      if (!list) try {
        return setBot((back ? await call<{ bot: MyBot }>("connected", {}) : await call<{ bot: MyBot }>("me")).bot);
      } catch (e: any) {
        if (e.status !== 401) return setError(e.message);
        store.set(MY_SESSION, "");
      }
      const all = await api<{ bots: Row[]; demos: DemoRow[] }>("/api/my-bot/all", undefined, store.get("cyber_session_token")).catch(() => null);
      if (all) return setRows(all);
    }
    setClientId((await api<{ googleClientId: string }>("/api/my-bot/open")).googleClientId);
  };
  useEffect(() => {
    document.documentElement.lang = "he";
    document.title = "הבוט שלי | עסק חכם";
    load().catch((e) => setError(e.message));
  }, []);

  const signedIn = !!store.get(MY_SESSION) && bot && !asBot;
  return (
    <div dir="rtl" className="min-h-screen flex flex-col font-sans">
      <header className={`${DARK} text-white`}>
        <div className="max-w-6xl mx-auto flex items-center justify-between px-4 sm:px-6 h-16">
          <a href="https://www.smartesek.com/bots" className="font-black text-xl">עסק חכם</a>
          {signedIn && <button type="button" onClick={() => { store.set(MY_SESSION, ""); window.location.href = "/my"; }} className="px-4 py-2 rounded-full border border-white/25 text-sm font-semibold hover:bg-white/10 cursor-pointer">יציאה</button>}
          {asBot && <a href="/my?all=1" className="px-4 py-2 rounded-full border border-white/25 text-sm font-semibold hover:bg-white/10">כל הבוטים של הלידים</a>}
          {rows && <a href="/" className="px-4 py-2 rounded-full border border-white/25 text-sm font-semibold hover:bg-white/10">חזרה למערכת הבוטים</a>}
        </div>
      </header>
      <main className="flex-1 bg-[hsl(225,25%,97%)] text-slate-900">
        {bot ? <Mine bot={bot} /> : rows ? <Everyone rows={rows.bots} demos={rows.demos} /> : (
          <div className="max-w-md mx-auto px-4 py-16">
            {error ? <p role="alert" className="text-xl font-black">{error}</p> : !clientId ? <Loader2 size={36} className="mx-auto animate-spin" aria-label="טוען" /> : (
              <>
                <Bot size={44} className="mb-5 text-[hsl(230,80%,50%)]" aria-hidden />
                <h1 className="text-3xl font-black mb-3">כניסה לבוט שלי</h1>
                <p className="mb-6 text-lg text-slate-700">נכנסים עם חשבון Google שאיתו פתחתם את הבוט.</p>
                <SignIn clientId={clientId} link={window.location.href} />
                <p className="mt-8 mb-3">עוד אין לכם בוט? <a href="/start" className={`font-bold underline underline-offset-4 ${FOCUS}`}>מתחילים מהדגמה</a></p>
                <WhatsAppButton text="היי, אשמח לעזרה עם הבוט שלי" />
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
