import { useEffect, useState } from "react";
import { Bot, ChevronLeft } from "lucide-react";

// "בוטים של לידים" above the agents' list: the bots people opened from the demo page aren't agents, so they aren't in
// that list (Haim, 2027-01-02 - he looked for one there). Only for us: the server refuses everyone else.
export default function LeadBots({ token }: { token: string }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!token) return;
    let gone = false;
    const read = () =>
      fetch("/api/my-bot/all", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (!gone && Array.isArray(d?.bots)) setCount(d.bots.length); })
        .catch(() => {});
    read();
    window.addEventListener("focus", read); // back from that page, or from a demo in another tab
    return () => { gone = true; window.removeEventListener("focus", read); };
  }, [token]);
  if (count === null) return null;
  return (
    <a href="/my?all=1" dir="rtl" className="min-h-11 px-3 flex items-center gap-2 rounded-lg bg-[#161821] border border-slate-800 hover:border-sky-500 text-slate-100 text-xs font-bold transition-colors">
      <Bot className="w-4 h-4 text-sky-400 shrink-0" aria-hidden />
      <span className="flex-1">בוטים של לידים ({count})</span>
      <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" aria-hidden />
    </a>
  );
}
