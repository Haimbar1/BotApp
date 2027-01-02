import { useEffect, useRef, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { FOCUS, api, store } from "../chat/ui";

// Signing in to a customer's own bot with Google: from the demo (opens the bot), and on /my.
export const MY_SESSION = "mybot_session";

// Google refuses to sign in inside Facebook's / Instagram's own browser
const INSIDE_APP = /FBAN|FBAV|Instagram|Line\/|; wv\)/.test(navigator.userAgent);

export function CopyButton({ text, label, className = "", onCopy }: { text: string; label: string; className?: string; onCopy?: () => void }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    onCopy?.();
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 2500);
    } catch {
      window.prompt(label, text);
    }
  };
  return (
    <button type="button" onClick={copy} className={`h-11 px-5 rounded-xl font-bold inline-flex items-center justify-center gap-2 cursor-pointer ${FOCUS} ${className}`}>
      {done ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />} <span aria-live="polite">{done ? "הועתק" : label}</span>
    </button>
  );
}

export default function SignIn({ clientId, body = {}, link, dark }: { clientId: string; body?: Record<string, string>; /** this page, to open in a real browser */ link: string; dark?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(body);
  latest.current = body;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);

  const enter = async (credential: string) => {
    setBusy(true);
    setError("");
    try {
      const out = await api<{ token: string }>("/api/my-bot", { credential, ...latest.current });
      store.set(MY_SESSION, out.token);
      window.location.href = "/my";
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  useEffect(() => {
    if (INSIDE_APP) return;
    let tries = 0;
    // Google's script loads by itself, after the page
    const timer = setInterval(() => {
      const google = (window as any).google?.accounts?.id;
      if (google && box.current) {
        clearInterval(timer);
        google.initialize({ client_id: clientId, callback: (r: any) => enter(r.credential) });
        google.renderButton(box.current, { theme: "outline", size: "large", shape: "pill", text: "continue_with", locale: "he", width: Math.min(320, box.current.clientWidth || 320) });
      } else if (++tries > 40) {
        clearInterval(timer);
        setMissing(true);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [clientId]);

  const alert = dark ? "text-red-200" : "text-red-700";
  if (INSIDE_APP) {
    return (
      <div>
        <p className="mb-3">הכניסה עם Google לא עובדת מתוך פייסבוק או אינסטגרם. העתיקו את הקישור ופתחו אותו בדפדפן.</p>
        <CopyButton text={link} label="העתקת הקישור" className={dark ? "bg-white text-slate-900" : "border border-slate-300"} />
      </div>
    );
  }
  return (
    <div>
      <div ref={box} className={`min-h-11 flex ${busy ? "hidden" : ""}`} />
      {busy && <p role="status" className="min-h-11 flex items-center gap-2 font-semibold"><Loader2 size={20} className="animate-spin" aria-hidden /> פותחים את הבוט...</p>}
      {missing && <p role="alert" className={`font-semibold ${alert}`}>כפתור הכניסה של Google לא נטען. רעננו את הדף, או כבו חוסם פרסומות.</p>}
      {error && <p role="alert" className={`mt-3 font-semibold ${alert}`}>{error}</p>}
    </div>
  );
}
