import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Check, ChevronDown, Loader2, Paperclip, Plus, X } from "lucide-react";
import { FILE_TYPES, sendFile } from "./media";
import { FOCUS, PRIMARY, api } from "./ui";

// What the bot learned: a short summary, all of it on request, and teaching it what's missing.

export interface Lesson { facts: string[]; missing: string[]; learned: boolean; pagesRead: number; details: number }
interface All { topics: { title: string; items: string[] }[]; pages: { url: string; title: string }[]; extra: string }

const nice = (u: string) => {
  try {
    const url = new URL(u);
    return decodeURIComponent(url.hostname.replace(/^www\./, "") + url.pathname).replace(/\/$/, "");
  } catch {
    return u;
  }
};

function Everything({ url, token, onClose }: { url: string; token?: string; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const [all, setAll] = useState<All | null>(null);
  const [error, setError] = useState("");
  const [find, setFind] = useState("");
  useEffect(() => {
    box.current?.showModal();
    api<All>(url, undefined, token).then(setAll).catch((e) => setError(e.message));
  }, []);
  const q = find.trim();
  const topics = (all?.topics || []).map((t) => ({ ...t, items: q ? t.items.filter((i) => i.includes(q) || t.title.includes(q)) : t.items })).filter((t) => t.items.length);
  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="all-title" className="m-auto w-[min(46rem,94vw)] h-[min(46rem,90dvh)] p-0 rounded-3xl bg-white text-slate-900 backdrop:bg-slate-950/60">
      <div className="h-full flex flex-col">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-slate-200">
          <h2 id="all-title" className="flex-1 text-xl font-black">כל מה שהבוט למד</h2>
          <button type="button" aria-label="סגירה" onClick={() => box.current?.close()} className={`w-11 h-11 rounded-full flex items-center justify-center hover:bg-slate-100 cursor-pointer ${FOCUS}`}><X size={22} aria-hidden /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {error && <p role="alert" className="font-semibold text-red-700">{error}</p>}
          {!all && !error && <Loader2 size={30} className="mx-auto animate-spin" aria-label="טוען" />}
          {all && (
            <>
              <input aria-label="חיפוש במה שהבוט למד" value={find} onChange={(e) => setFind(e.target.value)} placeholder="חיפוש, למשל: מחיר" className={`w-full h-11 px-4 mb-5 rounded-xl border border-slate-300 placeholder:text-slate-600 ${FOCUS}`} />
              {all.extra && !q && (
                <section className="mb-6 p-4 rounded-2xl bg-emerald-50">
                  <h3 className="font-black mb-2">מה שהוספתם</h3>
                  <p className="whitespace-pre-wrap">{all.extra}</p>
                </section>
              )}
              {topics.map((t) => (
                <section key={t.title} className="mb-6">
                  <h3 className="text-lg font-black mb-2">{t.title}</h3>
                  <ul className="space-y-1.5 pr-5 list-disc marker:text-emerald-600">{t.items.map((i) => <li key={i}>{i}</li>)}</ul>
                </section>
              ))}
              {!topics.length && <p className="text-slate-700">{q ? "לא נמצא. אפשר להוסיף את זה לבוט." : "הבוט עונה מתוך טקסט האתר. הרשימה המסודרת עוד לא מוכנה."}</p>}
              {all.pages.length > 0 && !q && (
                <details className="mt-8 pt-5 border-t border-slate-200">
                  <summary className={`font-bold cursor-pointer ${FOCUS}`}>העמודים שקרא ({all.pages.length})</summary>
                  <ul className="mt-3 space-y-1 text-sm text-slate-700">{all.pages.map((p, i) => <li key={i} dir="ltr" className="text-right break-all">{nice(p.url)}</li>)}</ul>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

function Teach({ missing, teach, onTaught }: { missing: string[]; teach: (body: any) => Promise<any>; onTaught: () => void }) {
  const [text, setText] = useState("");
  const [state, setState] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const run = async (what: string, job: () => Promise<unknown>, ok: string) => {
    setState(what);
    setError("");
    setDone("");
    try {
      await job();
      setDone(ok);
      onTaught();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setState("");
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    run("מוסיף...", async () => { await teach({ text }); setText(""); }, "נוסף. שאלו אותו על זה.");
  };
  const upload = (f?: File) => f && run("קורא את הקובץ...", () => sendFile(f, (file) => teach({ file })), `הבוט למד את "${f.name}".`);
  return (
    <form onSubmit={save} className="mt-6 pt-6 border-t border-slate-200">
      <label htmlFor="extra" className="block mb-2 font-bold text-slate-900">{missing.length ? "מה שלא מצא באתר. ספרו לו" : "חסר משהו? ספרו לבוט"}</label>
      {missing.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {missing.map((m) => (
            <button key={m} type="button" onClick={() => { setText((t) => `${t ? `${t}\n` : ""}${m}: `); area.current?.focus(); }} className={`px-3 py-1.5 rounded-full bg-amber-100 text-amber-950 font-semibold text-sm cursor-pointer hover:bg-amber-200 ${FOCUS}`}>
              {m}
            </button>
          ))}
        </div>
      )}
      <textarea
        id="extra" ref={area} rows={3} maxLength={8000} value={text} onChange={(e) => { setText(e.target.value); setDone(""); }}
        placeholder="למשל: בשישי פתוחים עד 13:00, משלוח עולה 30 ₪"
        className={`w-full p-3 rounded-xl border border-slate-300 text-slate-900 placeholder:text-slate-600 ${FOCUS}`}
      />
      <div className="flex flex-wrap items-center gap-3 mt-2">
        <button disabled={!text.trim() || !!state} className={`h-11 px-5 rounded-xl font-bold flex items-center gap-2 cursor-pointer disabled:opacity-40 ${PRIMARY} ${FOCUS}`}><Plus size={17} aria-hidden /> הוספה לבוט</button>
        <input ref={pick} type="file" accept={FILE_TYPES} hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
        <button type="button" disabled={!!state} onClick={() => pick.current?.click()} className={`h-11 px-4 rounded-xl border border-slate-300 font-bold text-slate-900 flex items-center gap-2 cursor-pointer hover:border-[hsl(230,80%,55%)] disabled:opacity-40 ${FOCUS}`}><Paperclip size={17} aria-hidden /> העלאת מחירון או מסמך</button>
      </div>
      <p role="status" className="mt-2 min-h-6 font-semibold text-emerald-800">{state ? <span className="text-slate-700">{state}</span> : done}</p>
      {error && <p role="alert" className="font-semibold text-red-700">{error}</p>}
    </form>
  );
}

export default function Learned({ site, lesson, reading, failed, retry, allUrl, token, teach, onTaught = () => {} }: {
  site: string; lesson: Lesson; reading: boolean; failed?: boolean; retry?: () => void; allUrl: string; token?: string;
  teach?: (body: any) => Promise<any>; onTaught?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="p-6 rounded-3xl bg-white border border-slate-200 text-slate-900">
      <h2 className="text-xl font-black">מה הבוט למד מהאתר <span dir="ltr">{site}</span></h2>
      <p role="status" className="mt-1 mb-4 flex items-center gap-2 text-slate-700">
        {reading ? (
          <><Loader2 size={17} className="animate-spin shrink-0" aria-hidden /> ממשיך לקרוא את כל האתר. אפשר כבר לדבר איתו.</>
        ) : lesson.learned ? (
          <>קרא {lesson.pagesRead === 1 ? "עמוד אחד" : `${lesson.pagesRead} עמודים`} ורשם {lesson.details} פרטים.</>
        ) : failed ? (
          <>קריאת כל האתר לא הושלמה. {retry && <button type="button" onClick={retry} className={`font-bold underline underline-offset-4 cursor-pointer ${FOCUS}`}>לנסות שוב</button>}</>
        ) : null}
      </p>
      <ul className="space-y-3">{lesson.facts.map((f) => <li key={f} className="flex gap-3"><Check size={20} className="shrink-0 mt-0.5 text-emerald-600" aria-hidden /> {f}</li>)}</ul>
      <button type="button" onClick={() => setOpen(true)} className={`mt-5 w-full min-h-12 px-4 rounded-xl border border-slate-300 font-bold flex items-center justify-center gap-2 cursor-pointer hover:border-[hsl(230,80%,55%)] ${FOCUS}`}>
        <BookOpen size={19} aria-hidden /> לראות את כל מה שלמד <ChevronDown size={17} aria-hidden />
      </button>
      {teach && <Teach missing={reading ? [] : lesson.missing} teach={teach} onTaught={onTaught} />}
      {open && <Everything url={allUrl} token={token} onClose={() => setOpen(false)} />}
    </section>
  );
}
