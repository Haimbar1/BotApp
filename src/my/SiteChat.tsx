import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import Chat, { type ChatBot } from "../chat/Chat";
import { api } from "../chat/ui";

// /w/<id>: the chat of a customer's bot, shown inside their own site by public/bot-chat.js.
const PUBLIC = "/api/public/my-bot";

export default function SiteChat() {
  const id = window.location.pathname.split("/")[2];
  const [bot, setBot] = useState<ChatBot | null>(null);
  const [error, setError] = useState("");
  const framed = window.parent !== window;
  useEffect(() => {
    document.documentElement.lang = "he";
    document.title = "צ'אט";
    api<{ bot: ChatBot }>(`${PUBLIC}/${id}`).then((r) => setBot(r.bot)).catch((e) => setError(e.message));
  }, []);
  if (!bot) {
    return <div dir="rtl" className="h-dvh flex items-center justify-center p-6 bg-white text-slate-900 font-semibold">{error || <Loader2 size={30} className="animate-spin" aria-label="טוען" />}</div>;
  }
  return (
    <Chat
      base={`${PUBLIC}/${id}`} bot={bot} look="site" note="הנציג הדיגיטלי" keep={`site_chat_${id}`} className="h-dvh font-sans"
      onClose={framed ? () => window.parent.postMessage("smartesek-chat-close", "*") : undefined}
    />
  );
}
