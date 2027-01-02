// What the public bot pages share: the website's colours (smartesek.com/bots), the WhatsApp button, calling the server.
export const DARK = "bg-[linear-gradient(to_bottom_left,hsl(230,60%,12%),hsl(240,50%,18%),hsl(250,45%,10%))]";
export const PRIMARY = "bg-[hsl(230,80%,55%)] text-white hover:bg-[hsl(230,80%,48%)]";
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(230,80%,55%)]";
// WhatsApp's own dark green: white text on its bright one is too faint to read
export const WA_GREEN = "bg-[#0B7A4B] text-white hover:bg-[#096640]";

const OFFICE = "972547866119";
export const officePhone = { href: `tel:+${OFFICE}`, text: "054-786-6119" };
export const officeWhatsapp = (text: string) => `https://wa.me/${OFFICE}?text=${encodeURIComponent(text)}`;

export const WhatsAppIcon = ({ size = 20, className = "" }: { size?: number; className?: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={`shrink-0 ${className}`}>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
  </svg>
);

/** Talking to us happens on WhatsApp, and the button says so. */
export const WhatsAppButton = ({ text, label = "כתבו לנו בוואטסאפ", className = "" }: { text: string; label?: string; className?: string }) => (
  <a href={officeWhatsapp(text)} target="_blank" rel="noopener noreferrer" className={`min-h-12 px-4 rounded-xl font-bold flex items-center justify-center gap-2 ${WA_GREEN} ${FOCUS} ${className}`}>
    <WhatsAppIcon /> {label}
  </a>
);

export async function api<T>(url: string, body?: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await fetch(url, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data) throw Object.assign(new Error(data?.error || "אין תשובה מהשרת. בדקו את החיבור ונסו שוב."), { status: res?.status });
  return data;
}

export const store = {
  get(k: string) {
    try {
      return localStorage.getItem(k) || "";
    } catch {
      return "";
    }
  },
  set(k: string, v: string) {
    try {
      if (v) localStorage.setItem(k, v);
      else localStorage.removeItem(k);
    } catch {
      /* a private window keeps nothing */
    }
  },
};
