import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import Chat, { type ChatBot } from "../chat/Chat";
import { DARK, api } from "../chat/ui";

// /w/<id>: the chat of a customer's bot - inside their own site (public/bot-chat.js), or as a page of its own they send people to.
const PUBLIC = "/api/public/my-bot";

export default function SiteChat() {
  const id = window.location.pathname.split("/")[2];
  const [bot, setBot] = useState<ChatBot | null>(null);
  const [error, setError] = useState("");
  const framed = window.parent !== window;
  useEffect(() => {
    document.documentElement.lang = "he";
    document.title = "צ'אט";
    api<{ bot: ChatBot }>(`${PUBLIC}/${id}`).then((r) => { setBot(r.bot); document.title = r.bot.businessName; }).catch((e) => setError(e.message));
  }, []);
  if (!bot) {
    return <div dir="rtl" className="h-dvh flex items-center justify-center p-6 bg-white text-slate-900 font-semibold">{error || <Loader2 size={30} className="animate-spin" aria-label="טוען" />}</div>;
  }
  const chat = (
    <Chat
      base={`${PUBLIC}/${id}`} bot={bot} look="site" note="הנציג הדיגיטלי" keep={`site_chat_${id}`} className={framed ? "h-dvh font-sans" : "h-dvh w-full sm:h-[min(760px,88dvh)] sm:max-w-xl sm:rounded-3xl sm:shadow-2xl"}
      onClose={framed ? () => window.parent.postMessage("smartesek-chat-close", "*") : undefined}
    />
  );
  if (framed) return chat;
  return <main dir="rtl" className={`min-h-dvh flex flex-col items-center justify-center font-sans ${DARK}`}>{chat}</main>;
}
