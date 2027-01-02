import { useEffect, useRef, useState } from "react";
import { Bot, FileText, Loader2, Mic, Paperclip, Send, Trash2, X } from "lucide-react";
import { FILE_TYPES, canRecord, record, sendFile, type Recording } from "./media";
import { FOCUS, PRIMARY, api, store } from "./ui";

// The chat window of a bot: on its demo page, on the owner's page, and on the customer's own site (/w/<id>).
// After every answer the ready questions are offered again; a question can also be recorded, and a PDF or a picture sent.

export interface ChatBot { businessName: string; welcome: string; suggestions: string[] }
interface Msg { from: "customer" | "bot"; text: string; file?: string; failed?: boolean }
const MAX_SECONDS = 60;
// "t-" = the owner trying it out: kept apart from the customers' conversations
const newSession = (test?: boolean) => `${test ? "t" : "s"}-${crypto.randomUUID()}`;

export const LOOKS = {
  whatsapp: { header: "bg-[#075E54]", page: "bg-[#ECE5DD]", mine: "bg-[#DCF8C6] text-slate-900" },
  site: { header: "bg-[hsl(230,80%,50%)]", page: "bg-slate-100", mine: "bg-[hsl(230,80%,55%)] text-white" },
} as const;

export default function Chat({ base, bot, look, note, keep, left: startLeft, limitNote, onClose, test, extra, className = "" }: {
  /** the bot's address on the server; /chat, /voice and /file are under it */
  base: string;
  bot: ChatBot;
  look: keyof typeof LOOKS;
  note: string;
  /** keeps the conversation in this browser under this name */
  keep?: string;
  left?: number;
  limitNote?: string;
  onClose?: () => void;
  test?: boolean;
  /** sent with every message */
  extra?: Record<string, string>;
  className?: string;
}) {
  const kept = useRef<{ session: string; messages: Msg[]; at: number } | null>(null);
  if (!kept.current) {
    try {
      const k = keep ? JSON.parse(store.get(keep) || "null") : null;
      if (k?.session && Date.now() - k.at < 7 * 864e5) kept.current = k;
    } catch {
      /* unreadable = a new conversation */
    }
    kept.current ||= { session: newSession(test), messages: [], at: Date.now() };
  }
  const { session } = kept.current;
  const [messages, setMessages] = useState<Msg[]>(kept.current.messages);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [left, setLeft] = useState(startLeft ?? Infinity);
  const [seconds, setSeconds] = useState(-1); // -1 = not recording
  const rec = useRef<Recording | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const l = LOOKS[look];
  const recording = seconds >= 0;
  const over = left <= 0;

  useEffect(() => {
    if (keep && messages.length) store.set(keep, JSON.stringify({ session, messages: messages.slice(-40), at: Date.now() }));
    // the customer's last message goes to the top, so the answer is read from its start
    const mine = box.current?.querySelectorAll<HTMLElement>("[data-mine]");
    const last = mine?.[mine.length - 1];
    if (last) box.current?.scrollTo({ top: last.offsetTop - 12, behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    if (!recording) return;
    if (seconds >= MAX_SECONDS) return void finish();
    const t = setTimeout(() => setSeconds((s) => s + 1), 1000);
    return () => clearTimeout(t);
  }, [seconds]);
  useEffect(() => () => rec.current?.cancel(), []);

  const send = async (value: string, attached: File | null = file, spoken = false) => {
    const message = value.trim();
    if ((!message && !attached) || (busy && !spoken) || over) return;
    const history = messages.filter((m) => !m.failed).map((m) => ({ from: m.from, text: m.file ? `[קובץ: ${m.file}] ${m.text}` : m.text }));
    setProblem("");
    setMessages((m) => [...m, { from: "customer", text: spoken ? `🎤 ${message}` : message, ...(attached ? { file: attached.name || "תמונה" } : {}) }]);
    setText("");
    setFile(null);
    setBusy(attached ? "קורא את הקובץ..." : "מקליד...");
    try {
      const fileId = attached ? (await sendFile(attached, (p) => api<{ id: string }>(`${base}/file`, { session, ...p }))).id : undefined;
      const out = await api<{ reply: string; left: number | null }>(`${base}/chat`, { ...extra, session, message, history, fileId });
      if (out.reply) setMessages((m) => [...m, { from: "bot", text: out.reply }]);
      if (out.left != null) setLeft(out.left);
    } catch (e: any) {
      setMessages((m) => [...m, { from: "bot", text: e.message, failed: true }]);
    } finally {
      setBusy("");
    }
  };

  const start = async () => {
    setProblem("");
    try {
      rec.current = await record();
      setSeconds(0);
    } catch (e: any) {
      setProblem(e.message);
    }
  };
  const stop = () => {
    const r = rec.current;
    rec.current = null;
    setSeconds(-1);
    return r;
  };
  const finish = async () => {
    const r = stop();
    if (!r) return;
    setBusy("מקשיב...");
    try {
      const out = await api<{ text: string; left: number | null }>(`${base}/voice`, { session, audio: await r.stop() });
      if (out.left != null) setLeft(out.left);
      await send(out.text, file, true);
    } catch (e: any) {
      setProblem(e.message || "ההקלטה לא נקלטה. נסו שוב.");
      setBusy("");
    }
  };

  const bubble = "max-w-[86%] px-4 py-2.5 rounded-2xl leading-relaxed whitespace-pre-wrap break-words shadow-sm";
  const round = `w-11 h-11 shrink-0 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-default ${FOCUS}`;
  return (
    <section aria-label="שיחה עם הבוט" dir="rtl" className={`flex flex-col overflow-hidden bg-white ${className}`}>
      <div className={`flex items-center gap-3 px-4 py-3 text-white ${l.header}`}>
        <span className="w-10 h-10 shrink-0 rounded-full bg-white/20 flex items-center justify-center"><Bot size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <p className="font-bold truncate">{bot.businessName}</p>
          <p className="text-sm text-white/85">{note}</p>
        </div>
        {onClose && <button type="button" aria-label="סגירת הצ'אט" onClick={onClose} className={`${round} hover:bg-white/15`}><X size={22} aria-hidden /></button>}
      </div>
      <div ref={box} aria-live="polite" className={`quiet-scroll relative flex-1 overflow-y-auto flex flex-col gap-3 p-4 ${l.page}`}>
        <p className={`${bubble} self-end rounded-tl-md bg-white text-slate-900`}>{bot.welcome}</p>
        {messages.map((m, i) => (
          <div key={i} {...(m.from === "customer" ? { "data-mine": "" } : {})} className={`${bubble} ${m.from === "customer" ? `self-start rounded-tr-md ${l.mine}` : `self-end rounded-tl-md ${m.failed ? "bg-red-50 text-red-800" : "bg-white text-slate-900"}`}`}>
            {m.file && <p className="flex items-center gap-2 font-semibold"><FileText size={18} className="shrink-0" aria-hidden /> <span className="break-all">{m.file}</span></p>}
            {m.text}
          </div>
        ))}
        {busy && <p className="self-end px-4 py-2.5 rounded-2xl bg-white text-slate-600 shadow-sm flex items-center gap-2"><Loader2 size={16} className="animate-spin" aria-hidden /> {busy}</p>}
      </div>
      <div className="border-t border-slate-200 p-3">
        {!over && !recording && bot.suggestions.length > 0 && (
          // always here, in two small rows; more than fits is reached by scrolling sideways
          <div role="group" aria-label="שאלות מוכנות" className="quiet-scroll -mx-3 -mt-1 mb-2 px-3 pt-1 pb-1.5 overflow-x-auto">
            <div className="w-max space-y-1.5">
              {[0, 1].map((row) => (
                <div key={row} className="flex gap-1.5">
                  {bot.suggestions.filter((_, i) => i % 2 === row).map((s) => (
                    <button
                      key={s} type="button" disabled={!!busy} onClick={() => send(s, null)}
                      className={`h-8 px-3 rounded-lg bg-slate-100 text-[13px] whitespace-nowrap text-slate-800 hover:bg-slate-200 cursor-pointer disabled:opacity-50 disabled:cursor-default ${FOCUS}`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
        {problem && <p role="alert" className="mb-2 text-sm font-semibold text-red-700">{problem}</p>}
        {file && !recording && (
          <p className="mb-2 flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 text-slate-900 text-sm font-semibold">
            <FileText size={17} className="shrink-0" aria-hidden /> <span className="flex-1 min-w-0 truncate">{file.name}</span>
            <button type="button" aria-label="הסרת הקובץ" onClick={() => setFile(null)} className={`p-1 rounded-full hover:bg-slate-200 cursor-pointer ${FOCUS}`}><X size={16} aria-hidden /></button>
          </p>
        )}
        {recording ? (
          <div className="flex items-center gap-2">
            <button type="button" aria-label="ביטול ההקלטה" onClick={() => stop()?.cancel()} className={`${round} text-slate-700 hover:bg-slate-100`}><Trash2 size={20} aria-hidden /></button>
            <p role="status" className="flex-1 flex items-center justify-center gap-2 h-11 rounded-full bg-red-50 text-red-800 font-bold">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 motion-safe:animate-pulse" aria-hidden /> מקליט
              <span dir="ltr" className="tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
            </p>
            <button type="button" aria-label="שליחת ההקלטה" onClick={finish} className={`${round} ${PRIMARY}`}><Send size={19} className="-scale-x-100" aria-hidden /></button>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="flex items-center gap-1.5">
            <input ref={pick} type="file" accept={FILE_TYPES} hidden onChange={(e) => { setFile(e.target.files?.[0] || null); setProblem(""); e.target.value = ""; }} />
            <button type="button" aria-label="צירוף קובץ PDF או תמונה" title="צירוף קובץ PDF או תמונה" disabled={!!busy || over} onClick={() => pick.current?.click()} className={`${round} text-slate-700 hover:bg-slate-100`}>
              <Paperclip size={21} aria-hidden />
            </button>
            <input
              aria-label="הודעה לבוט" value={text} maxLength={1000} disabled={over} onChange={(e) => setText(e.target.value)}
              placeholder={over ? limitNote : file ? "מה לעשות עם הקובץ?" : "כתבו או הקליטו שאלה"}
              className={`flex-1 min-w-0 h-11 px-4 rounded-full bg-slate-100 text-slate-900 placeholder:text-slate-600 ${FOCUS}`}
            />
            {!text.trim() && !file && canRecord() ? (
              <button type="button" aria-label="הקלטת שאלה" title="הקלטת שאלה" disabled={!!busy || over} onClick={start} className={`${round} ${PRIMARY}`}><Mic size={20} aria-hidden /></button>
            ) : (
              <button aria-label="שליחה" disabled={!!busy || (!text.trim() && !file) || over} className={`${round} ${PRIMARY}`}><Send size={19} className="-scale-x-100" aria-hidden /></button>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
