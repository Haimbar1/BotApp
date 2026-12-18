import { useState, useEffect, useRef, useMemo } from "react";
import { 
  Bot, 
  Send, 
  Check, 
  MessageSquare, 
  AlertCircle, 
  Plus, 
  Trash2, 
  Copy, 
  Sparkles, 
  User, 
  Building, 
  Smartphone, 
  Key, 
  Eye, 
  Save, 
  EyeOff, 
  BookOpen, 
  FileText, 
  List, 
  CheckCircle, 
  Search,
  ExternalLink,
  Lock,
  Unlock,
  RefreshCw,
  LogOut,
  Shield,
  X,
  Download,
  Terminal,
  Clock,
  Mail,
  ArrowRight,
  Globe,
  Phone,
  Zap,
  Paperclip,
  Sun,
  Moon,
  Sliders,
  Code,
  Edit2,
  Loader2,
  Stethoscope,
  Undo2,
  HelpCircle,
  ChevronUp,
  ChevronDown
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import confetti from "canvas-confetti";
import ReactMarkdown from "react-markdown";
import { promptTemplates, PromptTemplate } from "./templates";
import SmartBusinessLogo from "./components/SmartBusinessLogo";
import { AppSwitcher } from "./components/AppSwitcher";
import { BusinessSwitcher } from "./components/BusinessSwitcher";
import { HelpWidget } from "./components/HelpWidget";
import { AppSettingsMenu } from "./components/AppSettingsMenu";
import CountryPhoneInput from "./components/CountryPhoneInput";
import { Language, languageNames, translations } from "./translations";
import WhatsAppSettingsModal from "./components/WhatsAppSettingsModal";
import NativeBotPanel, { smartBotHasUnsaved } from "./components/NativeBotPanel";
import { FirebaseMediaUploader, FirebaseConfigModal } from "./components/FirebaseMediaUploader";
import { AgentConfig, MessageSourceInfo } from "./types";
import { SEED_AGENT_252, DEFAULT_INITIAL_AGENTS } from "./defaultAgents";
import { getMessageSourceInfo, getSessionSourceInfo, cleanSourceFromText, getWhatsAppWebUrl } from "./lib/sourceHelper";
import { synthesizePromptFixes, sanitizeBlockContent } from "./lib/promptDiagnosis";
import { withSiteFaq, type SiteFaq } from "./lib/siteFaq";
import { withWebsiteImagesTopic } from "./lib/websiteImagesTopic";

// Helper to determine if an agent belongs to or is accessible by a given user
export function isAgentOwnedByUser(agent: any, userEmail: string): boolean {
  if (!userEmail) return false;
  const u = userEmail.toLowerCase().trim();
  if (u === "haim.bar@gmail.com") return true;
  const aEmail = (agent?.agentEmail || "").toLowerCase().trim();
  if (aEmail === u) return true;
  
  // Hatova Optometry / Bot 252 special alias mapping
  if (
    (u.includes("hatova") || u.includes("252") || u === "haoptika" || u.includes("אופטיקה") || u.includes("צביקה")) &&
    (aEmail.includes("hatova") || agent?.botId === "bot_generic_252" || agent?.id === "agent_bot_generic_252" || (agent?.businessName || "").includes("האופטיקה הטובה") || (agent?.name || "").includes("האופטיקה הטובה"))
  ) {
    return true;
  }
  return false;
}

// Global array for API fetch history logs
const globalApiLogs: string[] = [];
const addGlobalLog = (msg: string) => {
  const timestamp = new Date().toLocaleTimeString();
  const formatted = `[${timestamp}] ${msg}`;
  console.log(formatted);
  globalApiLogs.push(formatted);
  if (typeof window !== "undefined" && (window as any).__onLogAdded) {
    try {
      (window as any).__onLogAdded(formatted);
    } catch (e) {
      // Ignored
    }
  }
};

// Safe API Fetch Wrapper for production domains (such as app.smartesek.com or smartesek.co.il) and development
const PRODUCTION_BACKEND_URL = "https://service-1078804201809.us-west1.run.app";

const apiFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  let urlString = "";
  if (typeof input === "string") {
    urlString = input;
  } else if (input instanceof URL) {
    urlString = input.href;
  } else if (input && typeof input === "object" && "url" in input) {
    urlString = input.url;
  }

  const currentHost = typeof window !== "undefined" ? window.location.hostname : "";
  addGlobalLog(`FETCH: "${urlString}" (host: "${currentHost}")`);

  const requestOptions: RequestInit = {
    ...init,
    credentials: init?.credentials || "include",
  };

  const isApiRoute = urlString.startsWith("/api/");
  const isProductionHost = currentHost.includes("smartesek.com") || currentHost.includes("smartesek.co.il");

  try {
    let response = await fetch(input, requestOptions);

    // If on production domain and received 404 (e.g. Vercel didn't route /api or returned static 404 page),
    // automatically fallback to the live Cloud Run backend URL!
    if (isApiRoute && response.status === 404 && (isProductionHost || !urlString.startsWith("http"))) {
      const fallbackUrl = `${PRODUCTION_BACKEND_URL}${urlString}`;
      addGlobalLog(`API RES: 404 for "${urlString}". Falling back to backend "${fallbackUrl}"...`);
      try {
        const fallbackRes = await fetch(fallbackUrl, requestOptions);
        if (fallbackRes.ok || fallbackRes.status !== 404) {
          response = fallbackRes;
        } else {
          response = fallbackRes;
        }
      } catch (fallbackErr) {
        console.warn("[CLIENT] Cloud Run fallback fetch failed:", fallbackErr);
      }
    }
    
    // Debug clone of response to log body for live diagnostics
    try {
      const clone = response.clone();
      clone.text().then(text => {
        const sample = text ? text.substring(0, 300) : "empty";
        addGlobalLog(`API RES: "${urlString}" -> HTTP ${response.status} (${sample})`);
      });
    } catch (cloneErr) {
      addGlobalLog(`API RES: "${urlString}" -> HTTP ${response.status}`);
    }

    return response;
  } catch (err: any) {
    // If the local fetch failed entirely with a network error and it's an API route, retry against Cloud Run
    if (isApiRoute && (isProductionHost || !urlString.startsWith("http"))) {
      const fallbackUrl = `${PRODUCTION_BACKEND_URL}${urlString}`;
      try {
        addGlobalLog(`API ERR: Network failure for "${urlString}". Retrying against backend "${fallbackUrl}"...`);
        return await fetch(fallbackUrl, requestOptions);
      } catch (e2) {
        // Continue to throw original error
      }
    }
    const errorMsg = err?.message || String(err);
    addGlobalLog(`API ERR: Failed fetch for "${urlString}": ${errorMsg}`);
    throw err;
  }
};

const DEFAULT_POST_WEBHOOK_URL = "https://n8n.srv1239769.hstgr.cloud/webhook/be853a5a-7092-4d75-88e8-d846e604e661";
const DEFAULT_GET_WEBHOOK_URL = "https://n8n.srv1239769.hstgr.cloud/webhook/eacddf0e-4128-4097-8d47-62c142d05283";
const DEFAULT_WEBHOOK_URL = DEFAULT_POST_WEBHOOK_URL;

const RECOMMENDED_EMOJIS_BY_PART: Record<string, { label: string; emojis: string[] }[]> = {
  welcomeMessage: [
    { label: "👋 ברכה ופתיחה", emojis: ["👋", "✨", "🌟", "🌺", "💫", "😃", "🙋‍♂️", "🙋‍♀️", "🎉", "💐"] },
    { label: "🔘 כפתורים ואפשרויות", emojis: ["1️⃣", "2️⃣", "3️⃣", "📅", "🗓️", "⏰", "📝", "❓", "📞", "🔹", "✅", "💬", "🔍"] }
  ],
  botIdentity: [
    { label: "🤖 זהות ונציגות", emojis: ["🤖", "🤵", "👩‍💼", "👤", "✨", "👑", "🛡️", "🌟", "💼", "🏢"] },
    { label: "💼 מטרות ועסקים", emojis: ["🎯", "💡", "🚀", "📢", "🤝", "✅", "🏷️", "🔥"] }
  ],
  coursesInfo: [
    { label: "🎓 לימודים וקורסים", emojis: ["📖", "🎓", "💻", "📚", "🏫", "📝", "🧠", "💡", "🧪", "🎨"] },
    { label: "💰 הצעות ומחירון", emojis: ["🏷️", "💰", "💵", "💳", "📈", "🎁", "🔥", "🥇", "💎"] }
  ],
  kidsCourses: [
    { label: "🧸 קהל יעד צעיר", emojis: ["👥", "👶", "👦", "👧", "🧒", "🧸", "🎮", "👾", "🧩", "🦄"] },
    { label: "👨‍👩‍👧‍👦 הורים ומשפחה", emojis: ["👨‍👩‍👧‍👦", "🎒", "🏫", "🏡", "🥛", "🍎", "🎈"] }
  ],
  conversationFlow: [
    { label: "👋 פתיחה וברכה שכיחה (שאלת פתיחה)", emojis: ["👋", "✨", "🌟", "🆕", "🎁", "💌", "🌸", "🤍", "😇"] },
    { label: "💬 זרימה ושלבי שיחה", emojis: ["💬", "📅", "🗓️", "🗺️", "🧭", "📍", "🏁", "🎯", "📥", "📤", "🚀", "📞", "🤝"] }
  ],
  writingStyle: [
    { label: "✍️ עימוד וניסוח", emojis: ["✍️", "📏", "✂️", "📌", "⚡", "🎯", "🔥", "👌", "🤩", "📢", "💬", "📱"] }
  ],
  faqAnswers: [
    { label: "❓ שאלות ותשובות", emojis: ["❓", "❔", "💡", "📑", "🧐", "📌", "🔍", "✅", "❌", "💬", "🤝", "💁"] }
  ],
  whatNotToDo: [
    { label: "⚠️ מגבלות ואיסורים", emojis: ["⚠️", "❌", "🚫", "⛔", "🛑", "🙅", "🚷", "🤐", "🤫", "😤", "📉", "🔕"] }
  ],
  syllabusLinks: [
    { label: "🔗 קישורים וסילבוסים", emojis: ["🔗", "📁", "📄", "🌐", "💻", "📱", "📥", "💾", "🔍", "⚡", "📍", "🗺️"] }
  ],
  humanEscalation: [
    { label: "📞 מעבר לנציג", emojis: ["📞", "📱", "🧑‍💻", " 👑", "🛎️", "🤝", "💬", "🚨", "⏳", "🆘", "✉️", "📤"] }
  ],
  imagesInfo: [
    { label: "🖼️ תמונות וגלריה", emojis: ["🖼️", "📸", "🎨", "🌆", "✨", "📐", "💎", "🏡", "👔", "🛒"] }
  ],
  videosInfo: [
    { label: "🎥 סרטונים ווידאו", emojis: ["🎥", "📹", "🎬", "📺", "▶️", "👀", "🍿", "🎵", "🔊", "🌐"] }
  ]
};

let globalSaveTimeoutId: any = null;
// Which agents the loaded list holds ("all", or one business's portal id — see GET /api/agents);
// sent back with every save so a business-only list never overwrites other businesses' agents.
let agentListScope = "";

// The eyeglass frames from the portal (אתר ← מסגרות) are added to the bot automatically on every sync
// and whenever they change in the portal — this line shows when they last reached the bot.
function SiteFramesLine({ status }: { status?: AgentConfig["framesStatus"] }) {
  if (!status || !status.count) return null;
  if (status.pending) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-300" dir="rtl">
        👓 מסגרות מהפורטל: {status.count} דגמים — עוד לא נשלחו לבוט. לחץ "עדכן וסנכרן ל-Webhook" פעם אחת, ומאז הם יתעדכנו לבד.
      </div>
    );
  }
  const at = status.at ? new Date(status.at) : null;
  const when = at && !isNaN(at.getTime())
    ? `${at.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })} · ${at.toLocaleDateString("he-IL")}`
    : "";
  const outOfStock = status.inStock != null ? status.count - status.inStock : 0;
  return (
    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300" dir="rtl">
      👓 מסגרות מהפורטל: {status.count} דגמים{outOfStock > 0 ? ` (${outOfStock} לא במלאי)` : ""}
      {when ? ` · עודכן בבוט לאחרונה ${when}` : ""}
      <span className="block font-medium text-emerald-200/70 mt-0.5">מתעדכן לבד בכל שינוי מסגרות בפורטל.</span>
    </div>
  );
}

// The real WhatsApp number a bot answers on (Meta's phoneNumberId). "whatsappInstance" is only a
// label ("Generic Bot" on almost every bot), so it must not decide which bots clash.
const whatsappNumberOf = (a?: AgentConfig) => String(a?.whatsappConfig?.phoneNumberId || "").trim();
const sameWhatsappNumber = (a: AgentConfig, b: AgentConfig) => {
  const n = whatsappNumberOf(a);
  return !!n && n === whatsappNumberOf(b);
};

export default function App() {
  // Language & Translation states
  const [language, setLanguage] = useState<Language>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("app_lang") as Language;
      return saved || "he";
    }
    return "he";
  });

  const handleLanguageChange = (lang: Language) => {
    setLanguage(lang);
    localStorage.setItem("app_lang", lang);
  };

  const t = (key: string): string => {
    return translations[language]?.[key] || translations["he"]?.[key] || key;
  };

  const dir = language === "he" ? "rtl" : "ltr";

  const [isLangDropdownOpen, setIsLangDropdownOpen] = useState<boolean>(false);

  // Authentication & Permission states
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(true);
  const [sessionUser, setSessionUser] = useState<{ email: string; name: string; picture: string } | null>(null);
  const [sessionToken, setSessionToken] = useState<string>("");
  const [googleClientId, setGoogleClientId] = useState<string>("1078804201809-454g6irigskltnvd6pejt2tu2mc7fbbo.apps.googleusercontent.com");
  const [allowedEmails, setAllowedEmails] = useState<string[]>([]);
  const [authError, setAuthError] = useState<string>("");
  const [apiLogs, setApiLogs] = useState<string[]>([]);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(false);
  const [isSignUp, setIsSignUp] = useState<boolean>(false);
  const isSignUpRef = useRef<boolean>(false);

  useEffect(() => {
    isSignUpRef.current = isSignUp;
  }, [isSignUp]);
  
  // --- PUBLIC DEMO LANDING PAGE STATES ---
  const [isLandingPage, setIsLandingPage] = useState<boolean>(true);
  const [landingUrl, setLandingUrl] = useState<string>("");
  const [landingPhone, setLandingPhone] = useState<string>("");
  const [landingPhoneError, setLandingPhoneError] = useState<string>("");
  const [landingAgentName, setLandingAgentName] = useState<string>("");
  const [landingStep1Attempted, setLandingStep1Attempted] = useState<boolean>(false);
  const [landingAgentNameTouched, setLandingAgentNameTouched] = useState<boolean>(false);
  const [landingPhoneTouched, setLandingPhoneTouched] = useState<boolean>(false);
  const [landingAgentType, setLandingAgentType] = useState<"sales" | "support" | "leads">("sales");
  const [landingWizardStep, setLandingWizardStep] = useState<number>(1);
  const [landingAdditionalContext, setLandingAdditionalContext] = useState<string>("");
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [dragOverDemo, setDragOverDemo] = useState<boolean>(false);
  const [isCreatingDemo, setIsCreatingDemo] = useState<boolean>(false);
  const [demoStep, setDemoStep] = useState<number>(0);
  const [demoResult, setDemoResult] = useState<any>(null);
  const [demoSubmitError, setDemoSubmitError] = useState<string>("");
  const [showPremiumModal, setShowPremiumModal] = useState<boolean>(false);
  const [showSystemFirebaseModal, setShowSystemFirebaseModal] = useState<boolean>(false);
  
  // Custom helper to parse PDF files client-side using pdf.js loaded dynamically from public CDN
  const extractTextFromPdf = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      // 1. Ensure pdfjsLib is loaded
      if ((window as any).pdfjsLib) {
        proceedWithParsing((window as any).pdfjsLib);
      } else {
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js";
        script.onload = () => {
          const pdfjsLib = (window as any).pdfjsLib;
          if (pdfjsLib) {
            proceedWithParsing(pdfjsLib);
          } else {
            reject(new Error("שגיאה בטעינת ספריית קריאת קבצי PDF"));
          }
        };
        script.onerror = () => {
          reject(new Error("נכשלה טעינת מפענח ה-PDF מהשרת הציבורי. אנא ודא חיבור תקין לרשת."));
        };
        document.head.appendChild(script);
      }

      function proceedWithParsing(pdfjsLib: any) {
        try {
          pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js";

          const reader = new FileReader();
          reader.onload = async (e) => {
            try {
              const arrayBuffer = e.target?.result as ArrayBuffer;
              if (!arrayBuffer) {
                reject(new Error("קובץ ה-PDF ריק או פגום"));
                return;
              }

              const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
              const pdf = await loadingTask.promise;
              
              let fullText = "";
              const numPages = pdf.numPages;

              for (let i = 1; i <= numPages; i++) {
                const page = await pdf.getPage(i);
                const textContent = await page.getTextContent();
                const pageText = textContent.items
                  .map((item: any) => item.str)
                  .join(" ");
                fullText += pageText + "\n";
              }

              if (!fullText.trim()) {
                reject(new Error("לא ניתן היה לחלץ טקסט תקין מקובץ ה-PDF (ייתכן ומדובר במסמך סרוק/תמונה ללא שכבת טקסט דיגיטלית)"));
              } else {
                resolve(fullText);
              }
            } catch (err: any) {
              reject(new Error(`שגיאה בפענוח ה-PDF: ${err.message || err}`));
            }
          };

          reader.onerror = () => {
            reject(new Error("שגיאה בקריאת הקובץ מהזיכרון"));
          };

          reader.readAsArrayBuffer(file);
        } catch (err: any) {
          reject(new Error(`שגיאה באתחול תהליך פענוח ה-PDF: ${err.message || err}`));
        }
      }
    });
  };

  const handleFileSelect = async (file: File) => {
    if (!file) return;

    const fileExtension = file.name.split(".").pop()?.toLowerCase();
    const allowedExtensions = ["pdf", "txt", "json", "csv", "md"];

    if (!fileExtension || !allowedExtensions.includes(fileExtension)) {
      alert(`פורמט הקובץ אינו נתמך (${file.name}).\nניתן להעלות קבצים המכילים טקסט בלבד התואמים לאחד מהפורמטים הבאים: (.pdf, .txt, .json, .csv, .md)`);
      return;
    }

    setFileLoading(true);

    try {
      if (fileExtension === "pdf") {
        const text = await extractTextFromPdf(file);
        if (text && text.trim()) {
          setLandingAdditionalContext((prev) => {
            const cleanPrev = prev ? prev.trim() : "";
            return (cleanPrev ? cleanPrev + "\n\n" : "") + `=== תוכן מסמך ${file.name} ===\n` + text;
          });
          alert(`הקובץ ${file.name} נקרא ונתוניו חולצו בהצלחה!`);
        }
      } else {
        const reader = new FileReader();
        reader.onload = (event) => {
          const text = event.target?.result;
          if (typeof text === "string" && text.trim()) {
            setLandingAdditionalContext((prev) => {
              const cleanPrev = prev ? prev.trim() : "";
              return (cleanPrev ? cleanPrev + "\n\n" : "") + `=== תוכן מסמך ${file.name} ===\n` + text;
            });
            alert(`הקובץ ${file.name} נטען בהצלחה!`);
          } else {
            alert(`לא נמצא תוכן טקסטואלי תקין בקובץ: ${file.name}`);
          }
          setFileLoading(false);
        };
        reader.onerror = () => {
          alert(`שגיאה בקריאת קובץ הטקסט: ${file.name}`);
          setFileLoading(false);
        };
        reader.readAsText(file);
      }
    } catch (error: any) {
      alert(`עיבוד הקובץ נכשל: ${error.message || error}`);
      setFileLoading(false);
    } finally {
      if (fileExtension === "pdf") {
        setFileLoading(false);
      }
    }
  };
  
  // Security Panel Modal Modal State
  const [showSecurityModal, setShowSecurityModal] = useState<boolean>(false);
  const [showWhatsAppModal, setShowWhatsAppModal] = useState<boolean>(false);
  const [securityGoogleClientId, setSecurityGoogleClientId] = useState<string>("1078804201809-454g6irigskltnvd6pejt2tu2mc7fbbo.apps.googleusercontent.com");
  const [securityAllowedEmails, setSecurityAllowedEmails] = useState<string[]>([]);
  const [newAllowedEmailInput, setNewAllowedEmailInput] = useState<string>("");
  const [isSavingSecuritySettings, setIsSavingSecuritySettings] = useState<boolean>(false);
  const [securityFeedback, setSecurityFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);

  // Bypass/passcode users list
  interface BypassUser {
    name: string;
    email: string;
    passcode: string;
  }
  const [bypassUsers, setBypassUsers] = useState<BypassUser[]>([]);
  const [securityBypassUsers, setSecurityBypassUsers] = useState<BypassUser[]>([]);
  const [newBypassName, setNewBypassName] = useState<string>("");
  const [newBypassEmail, setNewBypassEmail] = useState<string>("");
  const [newBypassPasscode, setNewBypassPasscode] = useState<string>("");

  // Fallback passcode state for iframe restrictions
  const [showPasscodeField, setShowPasscodeField] = useState<boolean>(true);
  const [bypassPasscode, setBypassPasscode] = useState<string>("");
  const [showBypassPasscode, setShowBypassPasscode] = useState<boolean>(false);

  // Business configurator states
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  // The WhatsApp number each bot answers on, from the portal (server: /api/agents/wa-numbers) —
  // shown on its card instead of looking like the owner's phone is the bot's number.
  const [waNumbers, setWaNumbers] = useState<Record<string, { phoneNumberId: string; phone: string }>>({});
  const agentIdsKey = agents.map((a) => a.id).join(",");
  useEffect(() => {
    if (!sessionToken || !agentIdsKey) return;
    let cancelled = false;
    apiFetch(`/api/agents/wa-numbers?ids=${encodeURIComponent(agentIdsKey)}`, { headers: { Authorization: `Bearer ${sessionToken}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.success && d.numbers) setWaNumbers(d.numbers);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionToken, agentIdsKey]);
  const [activeId, setActiveId] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("active");
  // Admin inside a business: only that business's agents unless "show all businesses" is on.
  const [listBusiness, setListBusiness] = useState<{ id: string; name: string } | null>(null);
  // The platform administrator (the server checks again on every admin-only action)
  const isPlatformAdminUser = (sessionUser?.email || "").toLowerCase().trim() === "haim.bar@gmail.com";
  const [showAllBusinesses, setShowAllBusinesses] = useState<boolean>(() => {
    try {
      return localStorage.getItem("botapp_show_all_businesses") === "1";
    } catch {
      return false;
    }
  });
  const [showKey, setShowKey] = useState<boolean>(false);
  const [webhookUrl, setWebhookUrl] = useState<string>(DEFAULT_WEBHOOK_URL);
  const [isUrlLocked, setIsUrlLocked] = useState<boolean>(true);
  
  // Tab layout in prompt editing: "edit" | "preview" | "split"
  const [editorMode, setEditorMode] = useState<"edit" | "preview" | "split">("split");
  
  // Loading & Sync states
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isPullingAll, setIsPullingAll] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<"idle" | "success" | "error">("idle");
  const [syncMessage, setSyncMessage] = useState<string>("");
  const [showPayload, setShowPayload] = useState<boolean>(false);

  // Form Fields State
  const [ownerName, setOwnerName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");
  const [ownerPhoneError, setOwnerPhoneError] = useState("");
  const [botId, setBotId] = useState("");
  const [whatsappInstance, setWhatsappInstance] = useState("");
  const [businessPrompt, setBusinessPrompt] = useState("");
  const [key, setKey] = useState("");
  const [sendPulseBotId, setSendPulseBotId] = useState("");
  const [leadFollowUpDays, setLeadFollowUpDays] = useState("3");
  const [agentEmail, setAgentEmail] = useState("");
  const [status, setStatus] = useState<string>("Not Active");
  const [name, setName] = useState("");
  const [agentType, setAgentType] = useState<"sales" | "support">("sales");
  const [partFileLoading, setPartFileLoading] = useState(false);

  // Split prompt states
  const [welcomeMessage, setWelcomeMessage] = useState("");
  const [botIdentity, setBotIdentity] = useState("");
  const [coursesInfo, setCoursesInfo] = useState("");
  const [kidsCourses, setKidsCourses] = useState("");
  const [conversationFlow, setConversationFlow] = useState("");
  const [writingStyle, setWritingStyle] = useState("");
  const [faqAnswers, setFaqAnswers] = useState("");
  const [whatNotToDo, setWhatNotToDo] = useState("");
  const [syllabusLinks, setSyllabusLinks] = useState("");
  const [humanEscalation, setHumanEscalation] = useState("");
  const [imagesInfo, setImagesInfo] = useState("");
  const [videosInfo, setVideosInfo] = useState("");

  // AI Prompt Part Improvement states
  const [aiImproveInstruction, setAiImproveInstruction] = useState("");
  const [isImprovingPart, setIsImprovingPart] = useState(false);

  // AI Whole-Agent Issue Diagnosis & Auto-Fix states ("תקן לי את הבוט")
  const [issueDescription, setIssueDescription] = useState("");
  const [isDiagnosingIssue, setIsDiagnosingIssue] = useState(false);
  const [lastFixSummary, setLastFixSummary] = useState<string | null>(null);
  const [lastFixTouchedParts, setLastFixTouchedParts] = useState<string[]>([]);
  const [preFixSnapshot, setPreFixSnapshot] = useState<Record<string, string> | null>(null);
  const [fixClarifyingQuestion, setFixClarifyingQuestion] = useState<string | null>(null);

  // "עדכן מהאתר": re-scan the business's site and refresh the knowledge blocks of the open agent
  const [websiteRefreshUrl, setWebsiteRefreshUrl] = useState("");
  const [isRefreshingFromWebsite, setIsRefreshingFromWebsite] = useState(false);
  const activeAgentWebsiteUrl = agents.find(a => a.id === activeId)?.websiteUrl || "";
  useEffect(() => {
    setWebsiteRefreshUrl(activeAgentWebsiteUrl);
  }, [activeId, activeAgentWebsiteUrl]);

  // Currently expanded block in the multi-part editor
  const [expandedSection, setExpandedSection] = useState<string>("botIdentity");
  const [editType, setEditType] = useState<"sections" | "raw">("sections");

  // Extended Fullscreen Prompt Builder Workspace states
  const [showPromptBuilder, setShowPromptBuilder] = useState(false);
  const [activeModalTab, setActiveModalTab] = useState("botIdentity");
  const [dirtyAgents, setDirtyAgents] = useState<Record<string, boolean>>({});
  const [showSaveToast, setShowSaveToast] = useState(false);
  const [isSavingPrompt, setIsSavingPrompt] = useState(false);
  const [promptBuilderBackup, setPromptBuilderBackup] = useState<AgentConfig | null>(null);
  const [mobileWorkspaceTab, setMobileWorkspaceTab] = useState<"blocks" | "editor" | "preview">("blocks");
  // Text search across the 12 prompt blocks, and "copy the whole prompt" in the prompt workspace
  const [promptSearch, setPromptSearch] = useState("");
  const [promptSearchPos, setPromptSearchPos] = useState(-1);
  const [fullPromptCopied, setFullPromptCopied] = useState(false);

  // Persistent theme style (Default to "light" model based on user request)
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("theme");
    return (saved === "dark" || saved === "light") ? saved : "light";
  });
  const isLt = theme === "light";

  useEffect(() => {
    localStorage.setItem("theme", theme);
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.add("theme-light");
      root.classList.remove("theme-dark");
      root.classList.remove("dark");
      root.style.backgroundColor = "#faf9f6";
    } else {
      root.classList.add("theme-dark");
      root.classList.add("dark");
      root.classList.remove("theme-light");
      root.style.backgroundColor = "#07070a";
    }
  }, [theme]);

  // Chats Dashboard States
  const [chats, setChats] = useState<any[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>("");
  const [isChatsLoading, setIsChatsLoading] = useState<boolean>(false);
  const [agentPanelTab, setAgentPanelTab] = useState<"general" | "whatsapp" | "prompt" | "chats" | "smartbot">("chats");
  const [chatsSearchTerm, setChatsSearchTerm] = useState<string>("");
  const [chatSourceFilter, setChatSourceFilter] = useState<"all" | "web" | "whatsapp" | "facebook">("all");
  const [chatsRefreshTrigger, setChatsRefreshTrigger] = useState<number>(0);
  const [showRawMessageId, setShowRawMessageId] = useState<string | null>(null);
  const [deletedSessionCutoffs, setDeletedSessionCutoffs] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem("deleted_session_cutoffs");
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  // Custom contact names (saved locally per phone or sessionId)
  const [customContactNames, setCustomContactNames] = useState<Record<string, string>>(() => {
    try {
      const saved = localStorage.getItem("smart_bot_contact_names");
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const [editingContactSessionId, setEditingContactSessionId] = useState<string | null>(null);
  const [contactNameInput, setContactNameInput] = useState<string>("");

  const handleSaveContactName = (sessionId: string, phone: string, newName: string) => {
    const clean = newName.trim();
    setCustomContactNames(prev => {
      const next = { ...prev };
      if (clean) {
        if (sessionId) next[sessionId] = clean;
        if (phone) next[phone] = clean;
      } else {
        if (sessionId) delete next[sessionId];
        if (phone) delete next[phone];
      }
      try {
        localStorage.setItem("smart_bot_contact_names", JSON.stringify(next));
      } catch (e) {}
      return next;
    });
    setEditingContactSessionId(null);
  };

  // Validates if a string is a genuine customer name and not a message, question, or system junk
  const isValidCustomerName = (v: any): boolean => {
    if (!v) return false;
    const s = String(v).trim();
    if (s.length < 2 || s.length > 35) return false;
    const lower = s.toLowerCase();

    // Junk and system keywords
    const junkList = [
      "לא ידוע", "מערכת", "unknown", "undefined", "null", "none", "n/a", "chatinput", "chat_input",
      "phone", "userphone", "טלפון", "נייד", "סלולרי", "content", "message", "body", "input",
      "שלום", "היי", "בוקר טוב", "ערב טוב", "האם", "יש לך", "כמה עולה", "תודה", "בבקשה"
    ];
    if (junkList.includes(lower)) return false;
    if (lower.startsWith("web_") || lower.startsWith("chatinput") || lower.startsWith("http") || lower.startsWith("id:")) return false;

    // Disqualify strings containing punctuation, questions, brackets, or math
    if (/[?:!@#$%^&*=+~`_|<>{}\[\]\/\\]/.test(s)) return false;
    if (/\d/.test(s)) return false;

    // Disqualify sentences or questions starting with conversational phrases
    if (/^(?:יש לך|האם|איך|איפה|למה|כמה|מתי|שלום|היי|בוקר טוב|ערב טוב|רוצה|אפשר|תן לי|שלח לי)/i.test(s)) return false;
    if (/^(?:is|are|can|do|does|how|what|where|when|why|hello|hi)\b/i.test(s)) return false;

    // Names are maximum 4 words (e.g. "חיים בר" or "ישראל ישראלי")
    const words = s.split(/\s+/).filter(Boolean);
    if (words.length > 4) return false;

    return true;
  };

  // A message is considered "cleared" only if its id is at or below the cutoff recorded
  // for its exact session at the moment the user cleared that conversation.
  // This way, a NEW message arriving later in the same session_id still shows up,
  // instead of that phone/session being hidden forever.
  const isMessageDeleted = (sId: string, msgId: any) => {
    if (!sId) return false;
    const cutoff = deletedSessionCutoffs[sId];
    if (cutoff === undefined) return false;
    const numericId = typeof msgId === "number" ? msgId : parseInt(String(msgId), 10);
    if (isNaN(numericId)) return false;
    return numericId <= cutoff;
  };

  // Phone display formatter e.g. 0547866119 -> 054-7866119
  const formatPhoneDisplay = (phoneStr: string) => {
    if (!phoneStr) return "";
    let p = String(phoneStr).trim().replace(/@(?:s\.whatsapp\.net|c\.us)/gi, "");
    if (p.startsWith("+972")) p = "0" + p.slice(4);
    else if (p.startsWith("972") && p.length > 9) p = "0" + p.slice(3);

    if (/^05\d{8}$/.test(p)) {
      return `${p.slice(0, 3)}-${p.slice(3)}`;
    }
    if (/^0[23489]\d{7}$/.test(p)) {
      return `${p.slice(0, 2)}-${p.slice(2)}`;
    }
    return p;
  };

  // Parse session ID format: e.g. "972547866119_bot_generic_252_עסק חכם" -> { phone, botId, customerName }
  const parseSessionIdInfo = (sId: string, knownBotIds: string[] = []): { phone: string; botId: string; customerName: string } => {
    if (!sId) return { phone: "", botId: "", customerName: "" };
    // Facebook sessions ("fb_comment:<post>:<user>", "messenger:<PSID>") hold Facebook ids, not a phone —
    // digits inside the Page id read as "09-1359815" (Haim, 2026-11-02)
    if (/^(?:fb_comment|messenger):/i.test(String(sId))) return { phone: "", botId: "", customerName: "" };
    let cleanS = String(sId).replace(/@(?:s\.whatsapp\.net|c\.us)/gi, "").trim();
    cleanS = cleanS.replace(/^=+/, "");

    let phone = "";
    let botId = "";
    let customerName = "";

    const isPhonePattern = (s: string) => {
      if (!s) return false;
      const clean = s.replace(/[-+ ]/g, "");
      return (
        /^(\+?972|0)?[57]\d{8}$/.test(clean) ||
        /^(\+?972|0)[23489]\d{7}$/.test(clean) ||
        (/^\d{9,15}$/.test(clean) && !clean.startsWith("170") && !clean.startsWith("180"))
      );
    };

    const firstUnderscore = cleanS.indexOf("_");
    let remainder = cleanS;

    if (firstUnderscore !== -1) {
      const firstPart = cleanS.substring(0, firstUnderscore).trim();
      if (isPhonePattern(firstPart)) {
        phone = firstPart;
        remainder = cleanS.substring(firstUnderscore + 1).trim();
      }
    }

    if (!phone) {
      const parts = cleanS.split(/[_\-]/);
      for (const part of parts) {
        if (isPhonePattern(part)) {
          phone = part;
          break;
        }
      }
    }

    if (remainder) {
      const validKnownBots = [...knownBotIds, "bot_generic_252"].filter(Boolean).sort((a, b) => b.length - a.length);
      let matchedKnownBot = "";

      for (const kBot of validKnownBots) {
        if (remainder === kBot) {
          matchedKnownBot = kBot;
          remainder = "";
          break;
        }
        if (remainder.startsWith(kBot + "_")) {
          matchedKnownBot = kBot;
          remainder = remainder.substring(kBot.length + 1).trim();
          break;
        }
      }

      if (matchedKnownBot) {
        botId = matchedKnownBot;
        if (remainder) {
          customerName = remainder;
        }
      } else {
        const botPrefixMatch = remainder.match(/^((?:bot_generic_\d+|bot_[a-zA-Z0-9_-]+|smartbot_[a-zA-Z0-9_-]+|agent_[a-zA-Z0-9_-]+))_([^\d_].*)$/i);
        if (botPrefixMatch) {
          botId = botPrefixMatch[1];
          customerName = botPrefixMatch[2];
        } else {
          const lastUnderscore = remainder.lastIndexOf("_");
          if (lastUnderscore !== -1) {
            const potentialBot = remainder.substring(0, lastUnderscore);
            const potentialName = remainder.substring(lastUnderscore + 1).trim();
            if (/[\u0590-\u05FFa-zA-Z]/.test(potentialName) && !/^\d+$/.test(potentialName)) {
              botId = potentialBot;
              customerName = potentialName;
            } else {
              botId = remainder;
            }
          } else {
            botId = remainder;
          }
        }
      }
    }

    if (customerName) {
      customerName = customerName.replace(/_/g, " ").trim();
    }

    return { phone, botId, customerName };
  };

  // Extracts clean phone number from various session ID formats (WhatsApp, Webhook, etc.)
  const extractPhoneFromSessionId = (sId: string): string => {
    if (!sId) return "";
    // Facebook sessions hold Facebook ids, never a phone (see parseSessionIdInfo)
    if (/^(?:fb_comment|messenger):/i.test(String(sId))) return "";
    const parsed = parseSessionIdInfo(sId);
    if (parsed.phone) return parsed.phone;
    const cleanS = String(sId).replace(/@(?:s\.whatsapp\.net|c\.us)/gi, "").trim();
    if (/^(\+?972|0)?[57]\d{8}$/.test(cleanS) || /^(\+?972|0)[23489]\d{7}$/.test(cleanS)) {
      return cleanS;
    }
    const match = cleanS.match(/(?:(?:\+?972[- ]?|0)5[0-9][- ]?[0-9]{7}|(?:\+?972[- ]?|0)[23489][- ]?[0-9]{7})/);
    if (match) return match[0].replace(/[- ]/g, "");
    return "";
  };

  // Parse chat message content helper (supports nested stringified JSON, code fence blocks, control chars, and WhatsApp interactive list/button options)
  const parseChatMessageContent = (content: string, type: "human" | "ai") => {
    if (!content) return { text: "", raw: null, extractedName: "", extractedPhone: "", summary: "", action: "", details: {}, imageUrl: "", listTitle: "", listOptions: [] as any[] };

    const rawContentStr = String(content).trim();

    // Helper to extract JSON substring from markdown fences or surrounding prose
    const cleanJsonString = (str: string): string => {
      let s = str.trim();
      if (s.includes("```")) {
        const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
        if (fenceMatch) {
          s = fenceMatch[1].trim();
        } else {
          s = s.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
        }
      }

      const firstBrace = s.indexOf("{");
      const firstBracket = s.indexOf("[");
      let start = -1;
      if (firstBrace !== -1 && firstBracket !== -1) start = Math.min(firstBrace, firstBracket);
      else if (firstBrace !== -1) start = firstBrace;
      else if (firstBracket !== -1) start = firstBracket;

      if (start !== -1) {
        const lastBrace = s.lastIndexOf("}");
        const lastBracket = s.lastIndexOf("]");
        const end = Math.max(lastBrace, lastBracket);
        if (end > start) {
          s = s.substring(start, end + 1);
        }
      }
      return s;
    };

    // Helper to escape raw literal newlines/tabs inside JSON string literals
    const sanitizeJsonString = (str: string): string => {
      return str.replace(/"(?:[^"\\]|\\.)*"/g, (match) => {
        return match
          .replace(/\r\n/g, "\\n")
          .replace(/\n/g, "\\n")
          .replace(/\t/g, "\\t");
      });
    };

    const cleaned = cleanJsonString(rawContentStr);

    let parsed: any = null;
    try {
      parsed = JSON.parse(cleaned);
    } catch (e1) {
      try {
        parsed = JSON.parse(sanitizeJsonString(cleaned));
      } catch (e2) {
        parsed = null;
      }
    }

    if (!parsed) {
      // Regex fallback extraction if JSON parsing failed
      let replyText = "";
      const replyMatch = cleaned.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/s) || cleaned.match(/"reply"\s*:\s*"(.*?)"\s*,\s*"/s);
      if (replyMatch && replyMatch[1]) {
        replyText = replyMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"');
      }

      let actionVal = "";
      const actionMatch = cleaned.match(/"action"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (actionMatch && actionMatch[1]) actionVal = actionMatch[1];

      let summaryVal = "";
      const summaryMatch = cleaned.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (summaryMatch && summaryMatch[1]) summaryVal = summaryMatch[1];

      let listTitleVal = "";
      const listTitleMatch = cleaned.match(/"list_title"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (listTitleMatch && listTitleMatch[1]) listTitleVal = listTitleMatch[1];

      let listOptsVal: any[] = [];
      const optionsMatch = cleaned.match(/"options"\s*:\s*(\[[\s\S]*?\])/);
      if (optionsMatch && optionsMatch[1]) {
        try {
          listOptsVal = JSON.parse(sanitizeJsonString(optionsMatch[1]));
        } catch (err) {}
      }

      if (replyText) {
        return {
          text: replyText,
          raw: { reply: replyText, action: actionVal, summary: summaryVal },
          extractedName: "",
          extractedPhone: "",
          summary: summaryVal,
          action: actionVal,
          details: {},
          imageUrl: "",
          listTitle: listTitleVal,
          listOptions: listOptsVal
        };
      }

      if (type === "human") {
        let extractedName = "";
        let extractedPhone = "";
        const lines = rawContentStr.split("\n");
        const textLines: string[] = [];

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          const nameMatch = trimmed.match(/^(?:Name|name|userName|UserName|user_name|pushName|pushname|sender_name|profile_name|customer_name|שם|שם מלא|משתמש|לקוח)[\s:\-=]+(.*)$/i);
          if (nameMatch) {
            const candidate = nameMatch[1].trim();
            if (!extractedName && isValidCustomerName(candidate)) {
              extractedName = candidate;
            }
            continue;
          }

          const phoneMatch = trimmed.match(/^(?:Phone|phone|userPhone|UserPhone|user_phone|sender_phone|wa_id|from|mobile|Mobile|טלפון|נייד|סלולרי|וואטסאפ|ווטסאפ)[\s:\-=]+(.*)$/i);
          if (phoneMatch) {
            if (!extractedPhone && phoneMatch[1].trim()) extractedPhone = phoneMatch[1].trim();
            continue;
          }

          const chatInputMatch = trimmed.match(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput|content|message|text|body)[\s:\-=]+(.*)$/i);
          if (chatInputMatch) {
            if (chatInputMatch[1].trim()) {
              textLines.push(chatInputMatch[1].trim());
            }
            continue;
          }

          const chatInputNoColon = trimmed.match(/^(?:chatInput|CHATINPUT|ChatInput|chatinput)\s+(.*)$/i);
          if (chatInputNoColon) {
            if (chatInputNoColon[1].trim()) {
              textLines.push(chatInputNoColon[1].trim());
            }
            continue;
          }

          textLines.push(trimmed);
        }

        let cleanText = textLines.length > 0 ? textLines.join("\n") : rawContentStr;
        cleanText = cleanText.replace(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput|content|message|text)[\s:\-=]*/i, "").trim() || cleanText;

        if (!extractedPhone) {
          const pm = rawContentStr.match(/(?:(?:\+?972[- ]?|0)5[0-9][- ]?[0-9]{7}|(?:\+?972[- ]?|0)[23489][- ]?[0-9]{7})/);
          if (pm) extractedPhone = pm[0].replace(/[- ]/g, "").trim();
        }

        const rawResult = {
          chatInput: cleanText,
          name: extractedName,
          userName: extractedName,
          phone: extractedPhone,
          userPhone: extractedPhone
        };

        return {
          text: cleanText,
          raw: rawResult,
          extractedName,
          extractedPhone,
          summary: "",
          action: "",
          details: rawResult,
          imageUrl: "",
          listTitle: "",
          listOptions: []
        };
      }

      // Return plain text as fallback for AI
      return {
        text: rawContentStr,
        raw: null,
        extractedName: "",
        extractedPhone: "",
        summary: "",
        action: "",
        details: {},
        imageUrl: "",
        listTitle: "",
        listOptions: []
      };
    }

    // Handle double-encoded output field if present (e.g. { output: "```json\n{...}\n```" })
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.output) {
      if (typeof parsed.output === "string") {
        try {
          const innerClean = cleanJsonString(parsed.output);
          const innerParsed = JSON.parse(innerClean) || JSON.parse(sanitizeJsonString(innerClean));
          parsed = { ...parsed, ...innerParsed };
        } catch (err) {}
      } else if (typeof parsed.output === "object") {
        parsed = { ...parsed, ...parsed.output };
      }
    }

    if (type === "human") {
      let extractedName = "";
      let extractedPhone = "";
      let humanText = "";

      if (parsed && typeof parsed === "object") {
        const rawCand = (parsed.name || parsed.Name || parsed.userName || parsed.UserName || parsed.user_name || parsed.pushName || parsed.pushname || parsed.sender_name || parsed.profile_name || parsed.customer_name || parsed["שם"] || "").toString().trim();
        if (isValidCustomerName(rawCand)) extractedName = rawCand;
        extractedPhone = (parsed.phone || parsed.Phone || parsed.userPhone || parsed.UserPhone || parsed.user_phone || parsed.sender_phone || parsed.wa_id || parsed.from || parsed.mobile || parsed.Mobile || parsed["טלפון"] || parsed["נייד"] || "").toString().trim();
        humanText = parsed.chatInput || parsed.chat_input || parsed.CHATINPUT || parsed.ChatInput || parsed.chatinput || parsed.message || parsed.content || parsed.text || parsed.body || parsed.prompt || parsed.input || "";
        if (typeof humanText === "object") humanText = JSON.stringify(humanText);
      }

      if (!humanText) {
        humanText = rawContentStr;
      }

      // Clean multi-line or single-line human message text and extract any embedded name/phone
      const lines = String(humanText).split("\n");
      const textLines: string[] = [];

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        const nameMatch = trimmed.match(/^(?:Name|name|userName|UserName|user_name|pushName|pushname|sender_name|profile_name|customer_name|שם|שם מלא|משתמש|לקוח)[\s:\-=]+(.*)$/i);
        if (nameMatch) {
          const candidate = nameMatch[1].trim();
          if (!extractedName && isValidCustomerName(candidate)) {
            extractedName = candidate;
          }
          continue;
        }

        const phoneMatch = trimmed.match(/^(?:Phone|phone|userPhone|UserPhone|user_phone|sender_phone|wa_id|from|mobile|Mobile|טלפון|נייד|סלולרי|וואטסאפ|ווטסאפ)[\s:\-=]+(.*)$/i);
        if (phoneMatch) {
          if (!extractedPhone && phoneMatch[1].trim()) extractedPhone = phoneMatch[1].trim();
          continue;
        }

        const chatInputMatch = trimmed.match(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput|content|message|text|body)[\s:\-=]+(.*)$/i);
        if (chatInputMatch) {
          if (chatInputMatch[1].trim()) {
            textLines.push(chatInputMatch[1].trim());
          }
          continue;
        }

        const chatInputNoColon = trimmed.match(/^(?:chatInput|CHATINPUT|ChatInput|chatinput)\s+(.*)$/i);
        if (chatInputNoColon) {
          if (chatInputNoColon[1].trim()) {
            textLines.push(chatInputNoColon[1].trim());
          }
          continue;
        }

        textLines.push(trimmed);
      }

      let cleanText = textLines.length > 0 ? textLines.join("\n") : humanText;
      cleanText = cleanText.replace(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput|content|message|text)[\s:\-=]*/i, "").trim() || cleanText;

      if (!extractedPhone) {
        const pm = rawContentStr.match(/(?:(?:\+?972[- ]?|0)5[0-9][- ]?[0-9]{7}|(?:\+?972[- ]?|0)[23489][- ]?[0-9]{7})/);
        if (pm) extractedPhone = pm[0].replace(/[- ]/g, "").trim();
      }

      const rawResult = {
        ...(parsed || {}),
        chatInput: cleanText,
        name: extractedName,
        userName: extractedName,
        phone: extractedPhone,
        userPhone: extractedPhone
      };

      return {
        text: cleanText,
        raw: rawResult,
        extractedName,
        extractedPhone,
        summary: "",
        action: "",
        details: rawResult,
        imageUrl: "",
        listTitle: "",
        listOptions: []
      };
    } else {
      // AI type
      let text = "";
      let imageUrl = "";
      let summary = "";
      let action = "";
      let listTitle = "";
      let listOptions: any[] = [];

      const nodes = Array.isArray(parsed) ? parsed : [parsed];

      for (const node of nodes) {
        if (!node || typeof node !== "object") continue;

        if (node.action) action = node.action;
        if (node.summary) summary = node.summary;
        if (node.crm_data && node.crm_data.summary) summary = node.crm_data.summary;

        if (node.list_title) listTitle = node.list_title;

        if (node.list_options) {
          if (Array.isArray(node.list_options)) {
            listOptions = node.list_options;
          } else if (typeof node.list_options === "object") {
            if (node.list_options.list_title) listTitle = node.list_options.list_title;
            else if (node.list_options.title) listTitle = node.list_options.title;

            const opts = node.list_options.options || node.list_options.items || node.list_options.rows || node.list_options.choices;
            if (Array.isArray(opts)) {
              listOptions = opts;
            }
          }
        } else if (node.options && Array.isArray(node.options)) {
          listOptions = node.options;
        }

        if (node.whatsapp_payload && node.whatsapp_payload.message) {
          const msg = node.whatsapp_payload.message;

          if (msg.type === "image" || msg.image) {
            if (typeof msg.image === "string") {
              imageUrl = msg.image;
            } else if (msg.image && typeof msg.image === "object") {
              imageUrl = msg.image.link || msg.image.url || imageUrl;
              if (msg.image.caption && !text) {
                text = msg.image.caption;
              }
            }
            if (msg.caption && !text) text = msg.caption;
          }

          if (msg.interactive) {
            const parts = [];
            if (msg.interactive.header?.text) parts.push(msg.interactive.header.text);
            if (msg.interactive.body?.text) parts.push(msg.interactive.body.text);
            if (msg.interactive.footer?.text) parts.push(msg.interactive.footer.text);
            if (parts.length > 0 && !text) text = parts.join("\n\n");

            if (msg.interactive.action) {
              if (msg.interactive.action.button) listTitle = msg.interactive.action.button;
              if (msg.interactive.action.sections) {
                const opts: any[] = [];
                for (const sec of msg.interactive.action.sections) {
                  if (sec.rows && Array.isArray(sec.rows)) {
                    for (const r of sec.rows) {
                      opts.push({ id: r.id, title: r.title, description: r.description });
                    }
                  }
                }
                if (opts.length > 0) listOptions = opts;
              } else if (msg.interactive.action.buttons) {
                const opts: any[] = [];
                for (const b of msg.interactive.action.buttons) {
                  if (b.reply) {
                    opts.push({ id: b.reply.id, title: b.reply.title });
                  }
                }
                if (opts.length > 0) listOptions = opts;
              }
            }
          }

          if (msg.text?.body && !text) {
            text = msg.text.body;
          }
          if (msg.body && !text) {
            text = typeof msg.body === "string" ? msg.body : JSON.stringify(msg.body);
          }
        }

        if (!text) {
          if (node.caption) text = node.caption;
          else if (node.image && typeof node.image === "object" && node.image.caption) text = node.image.caption;
          else if (node.reply) text = typeof node.reply === "string" ? node.reply : JSON.stringify(node.reply);
          else if (node.text) text = typeof node.text === "string" ? node.text : JSON.stringify(node.text);
          else if (node.content) text = typeof node.content === "string" ? node.content : JSON.stringify(node.content);
          else if (node.message) {
            if (typeof node.message === "string") text = node.message;
            else if (typeof node.message === "object") {
              if (node.message.caption) text = node.message.caption;
              else if (node.message.image && node.message.image.caption) text = node.message.image.caption;
              else if (node.message.text) text = typeof node.message.text === "string" ? node.message.text : JSON.stringify(node.message.text);
              else if (node.message.body) text = typeof node.message.body === "string" ? node.message.body : JSON.stringify(node.message.body);
            }
          }
        }

        if (!imageUrl) {
          if (node.image) {
            if (typeof node.image === "string") imageUrl = node.image;
            else if (typeof node.image === "object") imageUrl = node.image.link || node.image.url || "";
          } else if (node.imageUrl) {
            imageUrl = node.imageUrl;
          }
        }
      }

      if (!text) {
        text = parsed.reply || parsed.text || parsed.content || cleaned;
      }

      return {
        text,
        raw: parsed,
        summary: summary || parsed.summary || "",
        action: action || parsed.action || parsed.Action || "",
        details: parsed,
        imageUrl,
        listTitle: listTitle || parsed.list_title || "",
        listOptions: Array.isArray(listOptions) && listOptions.length > 0 ? listOptions : []
      };
    }
  };

  // Map raw field labels (as sent from the webhook) to a relevant icon,
  // so the chat viewer shows an icon instead of "chatInput:", "Name:", "Phone:" etc.
  const CHAT_FIELD_ICON_MAP: Record<string, any> = {
    chatInput: MessageSquare,
    content: MessageSquare,
    Name: User,
    name: User,
    Phone: Phone,
    phone: Phone
  };

  // Renders a human message body, replacing known "Label: value" lines with an icon + value,
  // and replaces raw "SOURCE:WH" lines with a source badge/emoji for WhatsApp, Web, or Facebook Post.
  // Fixed display order: Source badge, Name, Phone, then the actual chat message text (chatInput/content) last.
  const renderHumanMessageLines = (text: string, fallbackPhone: string = "") => {
    if (!text) return null;
    const sourceInfo = getMessageSourceInfo(text);
    const cleanText = text.replace(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput)[\s:\-=]*/i, "").trim() || text;
    const lines = cleanText.split("\n");
    const fieldLineRegex = /^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput|content|Name|name|userName|UserName|user_name|pushName|pushname|sender_name|profile_name|customer_name|שם|שם מלא|משתמש|לקוח|Phone|phone|userPhone|UserPhone|user_phone|sender_phone|wa_id|from|mobile|Mobile|טלפון|נייד|סלולרי|וואטסאפ|ווטסאפ)[\s:\-=]+(.*)$/i;
    const sourceLineRegex = /^(?:SOURCE|Source|source|מקור|CHANNEL|channel|PLATFORM|platform)[\s:\-=]+(.*)$/i;
    const fieldOrder = ["Name", "Phone", "chatInput"];

    const matchedByField: Record<string, string> = {};
    const otherLines: string[] = [];

    lines.forEach((line) => {
      // Filter out raw SOURCE:WH / source lines so they are never displayed as raw text
      if (sourceLineRegex.test(line.trim())) {
        return;
      }

      const match = line.match(fieldLineRegex);
      if (match) {
        const [, value] = match;
        if (!value.trim()) return;
        const lower = line.toLowerCase();
        const normalizedField =
          lower.includes("name") || lower.includes("שם") ? "Name" :
          lower.includes("phone") || lower.includes("mobile") || lower.includes("טלפון") || lower.includes("נייד") || lower.includes("סלולרי") || lower.includes("whatsapp") ? "Phone" : "chatInput";
        matchedByField[normalizedField] = value.trim();
      } else if (line.trim()) {
        const cleanLine = line.replace(/^(?:chatInput|chat_input|CHATINPUT|ChatInput|chatinput)[\s:\-=]*/i, "").trim() || line;
        // Check if clean line is just a source tag
        if (cleanLine && !sourceLineRegex.test(cleanLine)) {
          otherLines.push(cleanLine);
        }
      }
    });

    const sourceWaUrl = sourceInfo?.type === "whatsapp" ? getWhatsAppWebUrl(matchedByField.Phone || fallbackPhone) : "";
    const renderedSource = sourceInfo ? (
      <div key="msg-source-badge" dir="rtl" className="flex items-center gap-1.5 pb-1 border-b border-slate-700/30 mb-0.5">
        {sourceWaUrl ? (
          <a
            href={sourceWaUrl}
            target="whatsapp_web"
            rel="noopener noreferrer"
            title="פתח שיחה ב-WhatsApp Web"
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shadow-xs cursor-pointer hover:brightness-110 hover:underline ${sourceInfo.badgeClass}`}
          >
            <span className="text-xs">{sourceInfo.icon}</span>
            <span>{sourceInfo.label}</span>
          </a>
        ) : (
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shadow-xs ${sourceInfo.badgeClass}`}>
            <span className="text-xs">{sourceInfo.icon}</span>
            <span>{sourceInfo.label}</span>
          </span>
        )}
      </div>
    ) : null;

    const renderedFields = fieldOrder
      .filter((field) => matchedByField[field] !== undefined)
      .map((field) => {
        const Icon = CHAT_FIELD_ICON_MAP[field] || MessageSquare;
        return (
          <div key={field} dir="rtl" className="flex items-center gap-1.5">
            {Icon && <Icon className="w-3.5 h-3.5 text-sky-500 shrink-0" />}
            <span>{field === "Phone" ? formatPhoneDisplay(matchedByField[field]) : matchedByField[field]}</span>
          </div>
        );
      });

    const renderedOther = otherLines.map((line, idx) => <span key={`other-${idx}`}>{line}</span>);

    return [
      ...(renderedSource ? [renderedSource] : []),
      ...renderedFields,
      ...renderedOther
    ];
  };

  // Renders AI message text with inline styled buttons replacing raw URLs and their intro phrases
  const renderFormattedAIMessageText = (rawText: string) => {
    if (!rawText) return null;

    const urlRegex = /(https?:\/\/[^\s<]+|wa\.me\/[^\s<]+)/i;
    if (!urlRegex.test(rawText)) {
      return (
        <p className="whitespace-pre-wrap select-text break-words text-right leading-relaxed" dir="rtl">
          {rawText}
        </p>
      );
    }

    const lines = rawText.split("\n");

    return (
      <div className="flex flex-col gap-1.5 w-full select-text break-words text-right leading-relaxed" dir="rtl">
        {lines.map((line, lineIdx) => {
          if (!urlRegex.test(line)) {
            return (
              <p key={lineIdx} className="whitespace-pre-wrap">
                {line}
              </p>
            );
          }

          const elements: React.ReactNode[] = [];
          let lastIndex = 0;
          const pattern = /(?:([^\n\r:\-•*]{1,40}[:\-•*]?)?\s*)?(https?:\/\/[^\s<]+|wa\.me\/[^\s<]+)/gi;
          let match;

          while ((match = pattern.exec(line)) !== null) {
            const matchStart = match.index;
            const fullMatchStr = match[0];
            const rawPrefix = match[1];
            const matchUrl = match[2];

            let plainTextBefore = "";
            let label = "";

            if (rawPrefix) {
              const lastPunct = rawPrefix.search(/[,\.\!\?\;\n][^,\.\!\?\;\n]*$/);
              if (lastPunct !== -1) {
                plainTextBefore = rawPrefix.substring(0, lastPunct + 1) + " ";
                label = rawPrefix.substring(lastPunct + 1).trim();
              } else {
                label = rawPrefix.trim();
              }
            }

            label = label.replace(/[:\-•*]+$/, "").trim();

            if (!label || label.length > 35 || /[\.\!\?]$/.test(label)) {
              if (/waze\.com/i.test(matchUrl)) {
                label = "🚗 לניווט ב-Waze";
              } else if (/wa\.me|whatsapp\.com/i.test(matchUrl)) {
                label = "💬 פנייה ב-WhatsApp";
              } else if (/pdf|doc|file/i.test(matchUrl)) {
                label = "📥 הורדת קובץ";
              } else {
                label = "🌐 מעבר לקישור";
              }
            } else {
              if (/ניווט|וויז|waze|מפה|כתובת/i.test(label) && !/[\u{1F300}-\u{1F9FF}]/u.test(label)) {
                label = "🚗 " + label;
              } else if (/תור|פגישה|יומן|קביעה/i.test(label) && !/[\u{1F300}-\u{1F9FF}]/u.test(label)) {
                label = "📅 " + label;
              } else if (/ווטסאפ|whatsapp|שיחה|קשר/i.test(label) && !/[\u{1F300}-\u{1F9FF}]/u.test(label)) {
                label = "💬 " + label;
              } else if (!/[\u{1F300}-\u{1F9FF}]/u.test(label)) {
                label = "🔗 " + label;
              }
            }

            const targetUrl = matchUrl.startsWith("wa.me") ? "https://" + matchUrl : matchUrl;

            if (plainTextBefore) {
              elements.push(<span key={`txt-${matchStart}`}>{plainTextBefore}</span>);
            }

            elements.push(
              <a
                key={`btn-${matchStart}`}
                href={targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 my-1 px-3.5 py-1.5 bg-white border-2 border-blue-500 text-blue-700 hover:bg-blue-50 rounded-xl text-xs font-bold shadow-sm transition cursor-pointer shrink-0 no-underline"
              >
                <span>{label}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            );

            lastIndex = matchStart + fullMatchStr.length;
          }

          if (lastIndex < line.length) {
            elements.push(<span key={`tail-${lastIndex}`}>{line.substring(lastIndex)}</span>);
          }

          return (
            <div key={lineIdx} className="flex flex-wrap items-center gap-1.5 my-0.5">
              {elements}
            </div>
          );
        })}
      </div>
    );
  };

  // Which bot the chats currently on screen belong to
  const chatsLoadedForBotRef = useRef<string>("");

  // The chat log depends only on which bot is selected (and the list of bot ids), not on the full
  // agents array: editing the prompt updates that array on every keystroke, and each change used to
  // re-download the whole chat history, flooding the server until saves timed out.
  const chatsTargetBotId = agents.find(a => a.id === activeId)?.botId || botId;
  const knownBotIdsKey = agents.map(a => a.botId).filter(Boolean).join("|");

  // Fetch chats for the currently active bot
  useEffect(() => {
    let active = true;

    const fetchChats = async () => {
      const targetBotId = chatsTargetBotId;

      if (!targetBotId) {
        if (active) {
          setChats([]);
          chatsLoadedForBotRef.current = "";
        }
        return;
      }

      // Switched to another bot: don't keep showing the previous bot's conversations
      if (chatsLoadedForBotRef.current !== targetBotId) {
        setChats([]);
        setSelectedSessionId("");
        chatsLoadedForBotRef.current = targetBotId;
      }

      setIsChatsLoading(true);

      const allKnownBotIds = knownBotIdsKey ? knownBotIdsKey.split("|") : [];

      const cleanContent = (rawContent: any): string => {
        if (!rawContent) return "";
        if (typeof rawContent === "object") {
          try {
            return JSON.stringify(rawContent);
          } catch (e) {
            return String(rawContent);
          }
        }
        if (typeof rawContent === "string") {
          const trimmed = rawContent.trim();
          if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
            try {
              JSON.parse(trimmed);
              return trimmed;
            } catch (e) {
              // ignore
            }
          }
          return rawContent;
        }
        return String(rawContent);
      };

      const processRecords = (records: any[]): any[] => {
        const knownList = [targetBotId, ...allKnownBotIds, "bot_generic_252"].filter(Boolean);
        return records.map((item: any, idx: number) => {
          if (!item) return null;
          const sId = String(item.session_id || item.sessionId || item.SessionId || "").replace(/^=+/, "");
          const sInfo = parseSessionIdInfo(sId, knownList);
          
          let itemPhone = item.phone || item.userPhone || item.user_phone || item.sender_phone || item.wa_id || item.from || sInfo.phone || "";
          let itemBotId = item.botId || item.bot_id || sInfo.botId || targetBotId;
          let itemName = item.userName || item.name || item.sender_name || item.pushName || item.pushname || item.profile_name || item.customer_name || item.contact_name || sInfo.customerName || "";

          let messageContent = item.message;
          let finalType: "human" | "ai" = "human";
          let finalContent = "";

          if (messageContent) {
            if (typeof messageContent === "string") {
              try {
                const parsedMsg = JSON.parse(messageContent);
                finalType = parsedMsg.type === "ai" || parsedMsg.role === "ai" || parsedMsg.sender === "ai" || parsedMsg.type === "AI" ? "ai" : "human";
                const innerContent = parsedMsg.content || parsedMsg.text || messageContent;
                finalContent = cleanContent(innerContent);
              } catch (e) {
                finalContent = cleanContent(messageContent);
              }
            } else if (typeof messageContent === "object") {
              finalType = messageContent.type === "ai" || messageContent.role === "ai" || messageContent.sender === "ai" || messageContent.type === "AI" ? "ai" : "human";
              const innerContent = messageContent.content || messageContent.text || JSON.stringify(messageContent);
              finalContent = cleanContent(innerContent);
            }
          } else {
            const contentVal = item.content || item.text || item.message_text || "";
            const typeVal = item.type || item.message_type || item.sender || "human";
            finalType = String(typeVal).toLowerCase() === "ai" ? "ai" : "human";
            finalContent = cleanContent(contentVal);
          }

          return {
            id: item.id || `n8n_${idx}_${Date.now().toString(36)}`,
            sessionId: sId,
            botId: itemBotId || targetBotId,
            phone: itemPhone,
            name: itemName,
            userName: itemName,
            userPhone: itemPhone,
            message: {
              type: finalType,
              content: finalContent
            },
            timestamp: item.created_at || item.createdAt || item.timestamp || item.time || item.date || item.sent_at || item.sentAt || item.ts || item.inserted_at || item.insertedAt || item.updated_at || item.updatedAt || item.message_time || item.created || ""
          };
        }).filter((c: any) => c && c.sessionId && !isMessageDeleted(c.sessionId, c.id))
          // Drop messages that clearly belong to another of our bots
          .filter((c: any) => c.botId === targetBotId || !allKnownBotIds.includes(c.botId));
      };

      const extractRecordsFromPayload = (rawData: any): any[] => {
        if (!rawData) return [];
        if (Array.isArray(rawData)) return rawData;
        if (rawData && Array.isArray(rawData.data)) return rawData.data;
        if (rawData && typeof rawData === "object") {
          const arrayKey = Object.keys(rawData).find((key) => Array.isArray((rawData as any)[key]));
          if (arrayKey) return (rawData as any)[arrayKey];
          if (rawData.chats && Array.isArray(rawData.chats)) return rawData.chats;
          if (rawData.rows && Array.isArray(rawData.rows)) return rawData.rows;
          return [rawData];
        }
        return [];
      };

      // The chats come from /api/chats: the server reads n8n's chat_history from Postgres
      // (the n8n webhook is only its fallback).
      let fetchedSuccessfully = false;

      {
        try {
          console.log(`[CLIENT] [Tier 2] Fetching chats via /api/chats for botId: "${targetBotId}"`);
          const response = await apiFetch(`/api/chats?botId=${encodeURIComponent(targetBotId)}`, {
            headers: { "Authorization": `Bearer ${sessionToken}` }
          });
          if (response.ok) {
            const result = await response.json();
            if (result.success && result.data && Array.isArray(result.data) && result.data.length > 0) {
              const liveChats = processRecords(result.data);
              if (active && liveChats.length > 0) {
                console.log(`[CLIENT] Successfully loaded ${liveChats.length} chats from Tier 2`);
                setChats(liveChats);
                fetchedSuccessfully = true;
              }
            }
          }
        } catch (tier2Err) {
          console.warn("[CLIENT] Tier 2 /api/chats fetch failed:", tier2Err);
        }
      }

      // The conversations the bot had in SmartEsek itself (not n8n) — always added next to n8n's
      {
        try {
          const response = await apiFetch(`/api/bot-conversations?botId=${encodeURIComponent(targetBotId)}`, {
            headers: { "Authorization": `Bearer ${sessionToken}` }
          });
          if (response.ok) {
            const result = await response.json();
            const nativeChats = Array.isArray(result?.data) ? processRecords(result.data) : [];
            if (active && nativeChats.length > 0) {
              setChats(prev => {
                const kept = prev.filter((c: any) => !String(c.id).startsWith("native_") && !String(c.id).startsWith("staffnote-"));
                const ids = new Set(kept.map((c: any) => c.id));
                return [...kept, ...nativeChats.filter((c: any) => !ids.has(c.id))];
              });
              fetchedSuccessfully = true;
            }
          }
        } catch (nativeErr) {
          console.warn("[CLIENT] Native bot conversations fetch failed:", nativeErr);
        }
      }

      if (active && !fetchedSuccessfully) {
        console.log("[CLIENT] No active chats found or all tiers returned empty.");
      }

      if (active) {
        setIsChatsLoading(false);
      }
    };

    if (isAuthenticated && (activeId || botId)) {
      fetchChats();
    }

    return () => {
      active = false;
    };
  }, [chatsTargetBotId, knownBotIdsKey, chatsRefreshTrigger, isAuthenticated, sessionToken]);

  // Group fetched chats by sessionId for lists and filters
  const chatSessions = useMemo(() => {
    const allKnownBotIds = agents.map(a => a.botId).filter(Boolean);
    const sessionsMap: Record<string, {
      sessionId: string;
      phone: string;
      botId: string;
      messages: any[];
      lastMessage: any;
      lastHumanMessage: any;
      lastTimestamp: string;
      name: string;
    }> = {};

    for (const msg of chats) {
      const sId = msg.sessionId;
      if (!sId) continue;

      if (!sessionsMap[sId]) {
        const sInfo = parseSessionIdInfo(sId, allKnownBotIds);

        sessionsMap[sId] = {
          sessionId: sId,
          phone: sInfo.phone,
          botId: sInfo.botId,
          messages: [],
          lastMessage: null,
          lastHumanMessage: null,
          lastTimestamp: "",
          name: (sInfo.customerName && isValidCustomerName(sInfo.customerName)) ? sInfo.customerName : ""
        };
      }

      sessionsMap[sId].messages.push(msg);
    }

    const isJunkValue = (v: string) => {
      if (!v) return true;
      const s = String(v).trim().toLowerCase();
      return (
        s === "" ||
        s === "לא ידוע" ||
        s === "מערכת" ||
        s === "unknown" ||
        s === "undefined" ||
        s === "null" ||
        s === "chatinput" ||
        s === "chat_input" ||
        s.startsWith("web_") ||
        s.startsWith("chatinput")
      );
    };

    const list = Object.values(sessionsMap).map(session => {
      const sInfo = parseSessionIdInfo(session.sessionId, allKnownBotIds);
      session.messages.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
      
      const lastMsg = session.messages[session.messages.length - 1];
      const lastHumanMsg = [...session.messages].reverse().find(m => m.message?.type === "human");
      session.lastMessage = lastMsg;
      session.lastHumanMessage = lastHumanMsg || lastMsg;
      session.lastTimestamp = lastMsg ? lastMsg.timestamp : "";

      for (const msg of session.messages) {
        // Check msg top-level fields
        const topName = msg.name || msg.userName || msg.pushName || msg.pushname || msg.sender_name || msg.profile_name || msg.customer_name;
        const topPhone = msg.phone || msg.userPhone || msg.sender_phone || msg.wa_id || msg.from;

        if (topName && isValidCustomerName(String(topName))) {
          session.name = String(topName).trim();
        }
        if (topPhone && !isJunkValue(String(topPhone))) {
          session.phone = String(topPhone).trim();
        }

        if (msg.message?.type === "human") {
          const content = msg.message?.content || "";
          const parsed = parseChatMessageContent(content, "human");

          let foundName = (parsed.extractedName || parsed.raw?.userName || parsed.raw?.name || parsed.raw?.Name || parsed.raw?.pushName || parsed.raw?.pushname || "").toString().trim();
          let foundPhone = (parsed.extractedPhone || parsed.raw?.userPhone || parsed.raw?.phone || parsed.raw?.Phone || "").toString().trim();

          if (!foundName) {
            const m = content.match(/(?:^|\n)[ \t]*(?:Name|userName|UserName|user_name|pushName|pushname|sender_name|profile_name|customer_name|שם|שם מלא|משתמש|לקוח):[ \t]*(.+?)[ \t]*(?:\n|$)/i);
            if (m && isValidCustomerName(m[1].trim())) {
              foundName = m[1].trim();
            }
          }
          if (!foundPhone) {
            const m = content.match(/(?:^|\n)[ \t]*(?:Phone|userPhone|UserPhone|user_phone|sender_phone|wa_id|from|mobile|Mobile|טלפון|נייד|סלולרי|וואטסאפ|ווטסאפ):[ \t]*(.+?)[ \t]*(?:\n|$)/i);
            if (m) foundPhone = m[1].trim();
          }

          // Plain text phone detection in message e.g. "0547866119"
          if (!foundPhone) {
            const pm = content.match(/(?:(?:\+?972[- ]?|0)5[0-9][- ]?[0-9]{7}|(?:\+?972[- ]?|0)[23489][- ]?[0-9]{7})/);
            if (pm) foundPhone = pm[0].replace(/[- ]/g, "").trim();
          }

          if (isValidCustomerName(foundName)) session.name = foundName;
          if (!isJunkValue(foundPhone)) session.phone = foundPhone;
        } else if (msg.message?.type === "ai") {
          const parsed = parseChatMessageContent(msg.message?.content || "", "ai");
          const foundName = (parsed.raw && (parsed.raw.Human || parsed.raw.human || parsed.raw.userName || parsed.raw.name || parsed.raw.Name) || "").toString().trim();
          if (isValidCustomerName(foundName)) session.name = foundName;
        }
      }

      // If name not found in messages, extract from sessionId (e.g. 972547866119_bot_generic_252_עסק חכם)
      if ((!session.name || isJunkValue(session.name)) && sInfo.customerName && isValidCustomerName(sInfo.customerName)) {
        session.name = sInfo.customerName;
      }

      // Check custom contact names saved by user (by phone or by sessionId)
      const rawPhone = session.phone || sInfo.phone;
      if (customContactNames[session.sessionId] && isValidCustomerName(customContactNames[session.sessionId])) {
        session.name = customContactNames[session.sessionId];
      } else if (rawPhone && customContactNames[rawPhone] && isValidCustomerName(customContactNames[rawPhone])) {
        session.name = customContactNames[rawPhone];
      }

      // Fallback phone from sessionId if still empty
      if (!session.phone || isJunkValue(session.phone)) {
        if (sInfo.phone) session.phone = sInfo.phone;
      }

      return session;
    });

    list.sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime());
    return list;
  }, [chats, customContactNames, agents]);

  // Channel source counts for all sessions
  const chatSessionsCounts = useMemo(() => {
    const counts = { all: chatSessions.length, web: 0, whatsapp: 0, facebook: 0 };
    for (const session of chatSessions) {
      const srcInfo = getSessionSourceInfo(session);
      if (srcInfo.type === "web") {
        counts.web++;
      } else if (srcInfo.type === "facebook") {
        counts.facebook++;
      } else {
        counts.whatsapp++;
      }
    }
    return counts;
  }, [chatSessions]);

  // Filtered sessions based on channel filter and search query
  const filteredChatSessions = useMemo(() => {
    return chatSessions.filter(session => {
      // 1. Channel Filter
      if (chatSourceFilter !== "all") {
        const srcInfo = getSessionSourceInfo(session);
        if (srcInfo.type !== chatSourceFilter) {
          return false;
        }
      }

      // 2. Search query filter
      const term = chatsSearchTerm.trim().toLowerCase();
      if (!term) return true;
      return (
        session.phone.toLowerCase().includes(term) ||
        session.name.toLowerCase().includes(term) ||
        session.sessionId.toLowerCase().includes(term)
      );
    });
  }, [chatSessions, chatSourceFilter, chatsSearchTerm]);

  // Automatically select the appropriate session from filtered sessions
  useEffect(() => {
    if (filteredChatSessions.length > 0) {
      const hasSelectedValidSession = filteredChatSessions.some(s => s.sessionId === selectedSessionId);
      if (!selectedSessionId || !hasSelectedValidSession) {
        // Select the latest session in the filtered list
        setSelectedSessionId(filteredChatSessions[0].sessionId);
      }
    } else {
      if (selectedSessionId !== "") {
        setSelectedSessionId("");
      }
    }
  }, [filteredChatSessions, selectedSessionId]);

  const handleClearSessionChats = async (sessionId: string) => {
    if (!sessionId) return;

    // Find the highest message id currently in this exact session — everything up to
    // and including this id is considered "cleared". Any NEW message that arrives later
    // (higher id) in the same session will still show up normally.
    const maxIdInSession = chats
      .filter(c => (c.sessionId || c.session_id) === sessionId)
      .reduce((max, c) => {
        const n = typeof c.id === "number" ? c.id : parseInt(String(c.id), 10);
        return !isNaN(n) && n > max ? n : max;
      }, -Infinity);

    const cutoff = maxIdInSession === -Infinity ? Number.MAX_SAFE_INTEGER : maxIdInSession;

    // Immediately purge from UI state & persist the cutoff
    setDeletedSessionCutoffs(prev => {
      const updated = { ...prev, [sessionId]: cutoff };
      try {
        localStorage.setItem("deleted_session_cutoffs", JSON.stringify(updated));
      } catch (e) {
        console.error("Failed to save deleted session cutoffs:", e);
      }
      return updated;
    });

    setChats(prev => prev.filter(c => {
      const cSid = c.sessionId || c.session_id || "";
      if (cSid !== sessionId) return true;
      const n = typeof c.id === "number" ? c.id : parseInt(String(c.id), 10);
      return !isNaN(n) && n > cutoff;
    }));

    if (selectedSessionId === sessionId) {
      setSelectedSessionId("");
    }

    try {
      await apiFetch(`/api/chats?sessionId=${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
        headers: {
          "Authorization": `Bearer ${sessionToken}`
        }
      });
      setChatsRefreshTrigger(prev => prev + 1);
    } catch (err) {
      console.error("[CHATS] Error deleting chats on server:", err);
    }
  };

  // Handle file uploads for individual prompt parts (like brochures / syllabusLinks)
  const handlePartFileSelect = async (file: File, partKey: keyof AgentConfig) => {
    if (!file) return;

    const fileExtension = file.name.split(".").pop()?.toLowerCase();
    const allowedExtensions = ["pdf", "txt", "json", "csv", "md"];

    if (!fileExtension || !allowedExtensions.includes(fileExtension)) {
      alert(`שגיאה: פורמט הקובץ אינו נתמך (${file.name}).\nניתן להעלות קבצים שעבורם ניתן לחלץ טקסט בפורמטים הבאים בלבד: (.pdf, .txt, .json, .csv, .md)`);
      return;
    }

    setPartFileLoading(true);

    try {
      let text = "";
      if (fileExtension === "pdf") {
        text = await extractTextFromPdf(file);
      } else {
        text = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (event) => {
            if (typeof event.target?.result === "string") {
              resolve(event.target.result);
            } else {
              reject(new Error(`לא נמצא תוכן טקסטואלי תקין בקובץ: ${file.name}`));
            }
          };
          reader.onerror = () => reject(new Error(`שגיאה בקריאת קובץ הטקסט: ${file.name}`));
          reader.readAsText(file);
        });
      }

      if (text && text.trim()) {
        let currentValue = "";
        if (partKey === "syllabusLinks") currentValue = syllabusLinks;
        else if (partKey === "coursesInfo") currentValue = coursesInfo;
        else if (partKey === "faqAnswers") currentValue = faqAnswers;
        else if (partKey === "botIdentity") currentValue = botIdentity;
        else if (partKey === "kidsCourses") currentValue = kidsCourses;
        else if (partKey === "conversationFlow") currentValue = conversationFlow;
        else if (partKey === "writingStyle") currentValue = writingStyle;
        else if (partKey === "whatNotToDo") currentValue = whatNotToDo;
        else if (partKey === "humanEscalation") currentValue = humanEscalation;
        else if (partKey === "imagesInfo") currentValue = imagesInfo;
        else if (partKey === "videosInfo") currentValue = videosInfo;

        const cleanPrev = currentValue ? currentValue.trim() : "";
        const formattedTitle = `\n\n=== תוכן מסמך שחולץ: ${file.name} ===\n`;
        const appended = (cleanPrev ? cleanPrev + "\n" : "") + formattedTitle + text.trim() + `\n=== סוף מסמך: ${file.name} ===\n`;

        handlePromptPartChange(partKey as any, appended);
        alert(`הקובץ "${file.name}" נקרא בהצלחה! ${text.trim().length} תווים חולצו והתווספו ישירות אל החלק הנבחר.`);
      } else {
        alert(`לא נמצא תוכן טקסטואלי תקין או שחיץ בקובץ: ${file.name}`);
      }
    } catch (error: any) {
      alert(`עיבוד הקובץ נכשל: ${error.message || error}`);
    } finally {
      setPartFileLoading(false);
    }
  };

  // AI Bot Creator / Wizard State variables
  const [showWizardModal, setShowWizardModal] = useState<boolean>(false);

  // Webi Bot Embed Code Modal state
  const [showEmbedModal, setShowEmbedModal] = useState<boolean>(false);
  const [embedTargetAgent, setEmbedTargetAgent] = useState<AgentConfig | null>(null);
  const [embedCopied, setEmbedCopied] = useState<boolean>(false);

  // Sync the active agent with the live web chat widget bubble in the UI
  useEffect(() => {
    if (!isAuthenticated || agents.length === 0) return;
    const currentActiveAgent = agents.find(a => a.id === activeId) || agents[0];
    if (!currentActiveAgent) return;

    const bId = currentActiveAgent.botId || `bot_${currentActiveAgent.id}`;
    const bTitle = currentActiveAgent.businessName || currentActiveAgent.name || "בוט עסק חכם";
    const waNum = currentActiveAgent.ownerPhone || "972552502584";
    const flowText = currentActiveAgent.conversationFlow || "";
    const welcomeMsg = currentActiveAgent.welcomeMessage || "";

    (window as any).OpticsBotConfig = {
      botId: bId,
      title: bTitle,
      whatsappNumber: waNum,
      welcomeMessage: welcomeMsg,
      conversationFlow: flowText,
      webhookUrl: "https://n8n.srv1239769.hstgr.cloud/webhook/65325d34-0c9e-4cc3-8b7c-c03c47105b3a"
    };

    if (typeof (window as any).OpticsBotWidgetUpdate === "function") {
      (window as any).OpticsBotWidgetUpdate((window as any).OpticsBotConfig);
    } else {
      const existingScript = document.getElementById("optics-bot-widget-script");
      if (!existingScript) {
        const script = document.createElement("script");
        script.id = "optics-bot-widget-script";
        script.src = "/bot-widget.js";
        script.async = true;
        script.setAttribute("data-bot-id", bId);
        script.setAttribute("data-title", bTitle);
        script.setAttribute("data-whatsapp", waNum);
        if (welcomeMsg) {
          script.setAttribute("data-welcome-message", welcomeMsg);
        }
        document.body.appendChild(script);
      }
    }
  }, [activeId, agents, isAuthenticated]);

  // Safe Delete Agent state variables
  const [agentIdToDelete, setAgentIdToDelete] = useState<string | null>(null);
  // "שכפל בוט" window (super admin): the bot being copied, the businesses it can go to, and the result
  const [dupSource, setDupSource] = useState<AgentConfig | null>(null);
  const [dupTargets, setDupTargets] = useState<{ id: string; name: string }[]>([]);
  const [dupTenant, setDupTenant] = useState<string>("");
  const [dupName, setDupName] = useState<string>("");
  const [dupBusy, setDupBusy] = useState<boolean>(false);
  const [dupError, setDupError] = useState<string>("");
  const [dupDone, setDupDone] = useState<{ name: string; tenantName: string; inList: boolean; text: string } | null>(null);
  // Bulk delete (super user): pick several agents and delete them at once
  const [bulkDeleteMode, setBulkDeleteMode] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([]);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState<string>("");
  const [wizardStep, setWizardStep] = useState<number>(1);
  const [wizardTemplateId, setWizardTemplateId] = useState<string>("sales");
  const [wizardWebsiteUrl, setWizardWebsiteUrl] = useState<string>("");
  const [wizardPastedText, setWizardPastedText] = useState<string>("");
  const [isExploringUrl, setIsExploringUrl] = useState<boolean>(false);
  const [explorerAnalysis, setExplorerAnalysis] = useState<string>("");
  const [scrapedText, setScrapedText] = useState<string>("");
  // The scanned site's images, as a ready topic for the new bot's media section
  const [wizardImagesTopic, setWizardImagesTopic] = useState<string>("");
  const [wizardImagesCount, setWizardImagesCount] = useState<number>(0);
  const [wizardScannedUrl, setWizardScannedUrl] = useState<string>("");
  const [wizardImagesFound, setWizardImagesFound] = useState<number>(0);
  const [wizardSiteFaqs, setWizardSiteFaqs] = useState<SiteFaq[]>([]);
  
  // Custom answers state
  const [wizardAnswers, setWizardAnswers] = useState({
    goal: "תיאום שיעור ניסיון חינם או פגישת היכרות קלה, לקיחת שם מלא וטלפון תקין של הליד",
    audience: "הורים לילדים או מתעניינים מבוגרים שרוצים ללמוד תכנות ופיתוח",
    tone: "טון שירותי, אדיב, מעורר ביטחון, קצר וקולע עם אימוג'י בטעם",
    restrictions: "לעולם לא להפר את רמת הבטיחות, לא להמציא מחירים שלא במחירון, ולא ללכלך על מתחרים",
    escalationTrigger: "כשהמשתמש כועס, מבקש לדבר עם נציג אנושי או שואל שאלות פיננסיות מורכבות"
  });

  const [isGeneratingPrompts, setIsGeneratingPrompts] = useState<boolean>(false);
  const [generatedPrompts, setGeneratedPrompts] = useState<any>(null);
  const [wizardActivePart, setWizardActivePart] = useState<string>("botIdentity");
  const [isImprovingWizardPart, setIsImprovingWizardPart] = useState<boolean>(false);
  const [wizardAiInstruction, setWizardAiInstruction] = useState<string>("הוסף עוד אימוג'ים מתאימים");

  const improveWizardPartWithAI = async (partKey: string, partTitle: string, currentValue: string) => {
    if (!wizardAiInstruction.trim()) {
      alert("אנא רשום בעיקר מה תרצה לשפר או להוסיף בחלק זה!");
      return;
    }

    try {
      setIsImprovingWizardPart(true);

      const response = await apiFetch("/api/ai/improve-agent-prompt-part", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        },
        body: JSON.stringify({
          partKey,
          partTitle,
          currentValue,
          instruction: wizardAiInstruction,
          businessName: wizardBusinessName,
          ownerName: wizardOwnerName || ""
        })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "שגיאה בשיפור הפרומפט");
      }

      setGeneratedPrompts((prev: any) => prev ? ({ ...prev, [partKey]: data.improvedText }) : prev);
      setWizardAiInstruction(""); // Reset on success
      
      alert(`🎉 החלק "${partTitle}" שופר בהצלחה בעזרת ה-AI!`);
    } catch (err: any) {
      console.error(err);
      alert(`נכשלנו בשיפור החלק החכם: ${err?.message || err}`);
    } finally {
      setIsImprovingWizardPart(false);
    }
  };

  const wizardPromptPartChange = (partKey: string, value: string) => {
    setGeneratedPrompts((prev: any) => prev ? ({
      ...prev,
      [partKey]: value
    }) : prev);
  };

  // New agent details inside the wizard
  const [wizardBotId, setWizardBotId] = useState<string>("");
  const [wizardOwnerName, setWizardOwnerName] = useState<string>("");
  const [wizardBusinessName, setWizardBusinessName] = useState<string>("");
  const [wizardOwnerPhone, setWizardOwnerPhone] = useState<string>("");
  const [wizardOwnerPhoneError, setWizardOwnerPhoneError] = useState<string>("");
  const [wizardAgentEmail, setWizardAgentEmail] = useState<string>("");

  // --- Landing page demo action ---
  const handleNextLandingStep = () => {
    setDemoSubmitError("");
    setLandingStep1Attempted(true);
    if (landingWizardStep === 1) {
      if (!landingAgentName || !landingAgentName.trim()) {
        setDemoSubmitError("שם בעל העסק / הנציג הוא שדה חובה *");
        return;
      }
      if (!landingPhone || !landingPhone.trim()) {
        setLandingPhoneError("טלפון בעל העסק הוא שדה חובה *");
        setDemoSubmitError("אנא הזן מספר טלפון תקין לקבלת סיכומי שיחה!");
        return;
      }
      if (landingPhoneError) {
        setDemoSubmitError(`מספר הטלפון שהוזן אינו תקין: ${landingPhoneError}`);
        return;
      }
      setLandingWizardStep(2);
    }
  };

  const handleCreateDemoBot = async (e: React.FormEvent) => {
    e.preventDefault();
    setDemoSubmitError("");
    setLandingPhoneError("");
    setDemoResult(null);

    const targetUrl = landingUrl.trim();
    if (!targetUrl) {
      setDemoSubmitError("אנא הזן כתובת אתר אינפורמטיבי!");
      return;
    }

    if (!targetUrl.includes(".") || targetUrl.length < 4) {
      setDemoSubmitError("כתובת האתר שגויה או קצרה מדי. אנא הזן כתובת מלאה ותקינה.");
      return;
    }

    // Phone validation - marked critical & mandatory
    if (!landingPhone || !landingPhone.trim()) {
      setLandingPhoneError("טלפון בעל העסק הוא שדה חובה *");
      setDemoSubmitError("אנא הזן מספר טלפון תקין לקבלת סיכומי שיחה!");
      return;
    }
    if (landingPhoneError) {
      setDemoSubmitError(`מספר הטלפון שהוזן אינו תקין: ${landingPhoneError}`);
      return;
    }

    setIsCreatingDemo(true);
    setDemoStep(0);

    const interval = setInterval(() => {
      setDemoStep((prev) => {
        if (prev < 4) {
          return prev + 1;
        }
        return prev;
      });
    }, 2200);

    try {
      const res = await apiFetch("/api/public/create-demo-bot", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          url: targetUrl,
          phone: landingPhone,
          agentType: landingAgentType,
          additionalContext: landingAdditionalContext,
          agentName: landingAgentName
        })
      });

      const data = await res.json();
      clearInterval(interval);

      if (res.ok && data.success) {
        setDemoResult(data);
        // Trigger amazing confetti/fireworks celebration animation
        confetti({
          particleCount: 150,
          spread: 80,
          origin: { y: 0.6 }
        });
        
        // Launch some delayed side bursts for extra premium feel
        setTimeout(() => {
          confetti({
            particleCount: 50,
            angle: 60,
            spread: 55,
            origin: { x: 0, y: 0.8 }
          });
        }, 250);
        setTimeout(() => {
          confetti({
            particleCount: 50,
            angle: 120,
            spread: 55,
            origin: { x: 1, y: 0.8 }
          });
        }, 400);
      } else {
        setDemoSubmitError(data.error || "שגיאה ביצירת הבוט. ודא כי האתר שבחרת נכון ותומך סריקה.");
      }
    } catch (err) {
      clearInterval(interval);
      console.error(err);
      setDemoSubmitError("נכשל בהתחברות לשרת. אנא בדוק את חיבור הרשת שלך.");
    } finally {
      setIsCreatingDemo(false);
    }
  };

  // Function to analyze external enterprise website or product catalog via Server Scraper proxy
  const handleExploreWebsiteURL = async () => {
    const targetUrl = wizardWebsiteUrl.trim();
    if (!targetUrl || !targetUrl.includes(".") || targetUrl.length < 4) {
      return alert("אנא הזן כתובת אתר מלאה ותקינה (למשל business.ai, subdomain.site.dev, או co.il)");
    }
    setIsExploringUrl(true);
    setExplorerAnalysis("");
    setScrapedText("");
    setWizardImagesTopic("");
    setWizardImagesCount(0);
    setWizardScannedUrl("");
    setWizardImagesFound(0);
    setWizardSiteFaqs([]);

    try {
      const res = await apiFetch("/api/ai/explore-website", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        },
        body: JSON.stringify({ url: wizardWebsiteUrl, businessName: wizardBusinessName })
      });
      
      // A timeout or a missing route answers with HTML, not JSON
      const data = await res.json().catch(() => ({ success: false, error: res.status === 504 ? "הסריקה לקחה יותר מדי זמן. נסה שוב או הדבק את הטקסט ידנית." : `שגיאת שרת (${res.status}) בעת סריקת האתר.` }));
      if (res.ok && data.success) {
        setScrapedText(data.scrapedText);
        setExplorerAnalysis(data.analysis);
        setWizardImagesTopic(data.imagesTopic || "");
        setWizardImagesCount(data.imagesCount || 0);
        setWizardScannedUrl(data.url || targetUrl);
        setWizardImagesFound(data.imagesFound || 0);
        setWizardSiteFaqs(Array.isArray(data.siteFaqs) ? data.siteFaqs : []);
      } else {
        alert(data.error || "נכשל בסריקת הכתובת. ייתכן והאתר חוסם בוטים או דורש הזנה ידנית.");
        setExplorerAnalysis("סריקה נכשלה. אנא העתק והדבק את הטקסט ידנית בתיבת המידע.");
      }
    } catch (err) {
      console.error(err);
      alert("שגיאת תקשורת בעת סריקת האתר.");
    } finally {
      setIsExploringUrl(false);
    }
  };

  // Function to build standard high-quality prompts locally (fallback or no-AI path)
  // The scanned site's content that the wizard adds itself, whatever produced the prompts: every
  // question of the site's FAQ, and the site's images as their own topic in the media section. Done
  // when the preview is shown, so the bot is created exactly as previewed (and edited) there.
  const withScannedSiteContent = (prompts: any) => {
    if (!prompts) return prompts;
    return {
      ...prompts,
      faqAnswers: withSiteFaq(prompts.faqAnswers || "", wizardSiteFaqs),
      imagesInfo: wizardImagesTopic ? withWebsiteImagesTopic(prompts.imagesInfo || "", wizardImagesTopic) : prompts.imagesInfo || "",
    };
  };

  const handleGenerateDefaultLocalPrompts = () => {
    const biz = wizardBusinessName?.trim() || "העסק שלנו";
    const own = wizardOwnerName?.trim() || "מנהל הסוכנות";
    const phone = wizardOwnerPhone?.trim() || "לא צוין";
    const aud = wizardAnswers.audience || "לקוחות מתעניינים";
    const tone = wizardAnswers.tone || "אדיב ומקצועי";
    const rest = wizardAnswers.restrictions || "אין להבטיח הנחות מחוץ למחירון";
    const esc = wizardAnswers.escalationTrigger || "בקשה של נציג אנושי";

    const defaultPromptsByTemplate: Record<string, any> = {
      sales: {
        welcomeMessage: `👋 שלום וברוכים הבאים ל-${biz}! 🌟\nשמי הנציג הדיגיטלי הרשמי של העסק. נשמח לסייע ולהתאים עבורכם את המסלול המדויק ביותר!\n\n[1. 📖 קורסים ומסלולי לימוד]\n[2. 🎁 שיחת התאמה וייעוץ בחינם]\n[3. 📞 דבר עם נציג אנושי]`,
        botIdentity: `אני עוזר השירות והמכירות הראשי של ${biz}. התפקיד שלי הוא לייצג את החברה בצורה המקצועית, האדיבה והמובילה ביותר בענף, תחת ניהולו של ${own}.`,
        coursesInfo: `אנו מציעים מגוון קורסים מתקדמים ומעשיים ב${biz}. הקורסים שלנו כוללים ליווי שבועי צמוד, תרגול מעשי 1-על-1 ופרויקטים שמזניקים לתפקיד מעשי בתעשייה.\n1. קורס פיתוח Full-Stack Web App ב-TypeScript ו-React.\n2. קורס פיתוח משחקים ותלת מימד ב-Unity.\n3. קורס יסודות התכנות לחסרי רקע.`,
        kidsCourses: `אקדמיית הילדים והנוער של ${biz}:\n1. קורס יצירת עולמות ותכנות ב-Roblox (לגילאי 9-13).\n2. סדנת פיתוח משחקים צעירים ב-Scratch.\nהקורסים מועברים בקבוצות קטנות עם תשומת לב אישית לכל ילד.`,
        conversationFlow: `זרימת השיחה המומלצת ב-WhatsApp:\n1. שלח הודעת פתיחה אדיבה עם הצגה עצמית קצרה ושילוב שם העסק.\n2. שאל בעדינות מהו המקצוע או קורס העניין של המשתתף (שאלות פתוחות).\n3. בהתאם לעניין, הצג את היתרונות הבולטים של המסלול.\n4. חתור להשגת מספר טלפון או לתאם שיחת ייעוץ מול ${own} או צוות הרישום.`,
        writingStyle: `סגנון הוראות הניסוח:\n- הודעות קצרות וקריאות עם רווחים (שבירת שורות) בין רעיונות.\n- שימוש מדוד באימוג'ים מתאימים כדי לא להעמיס.\n- כתיבה בגובה העיניים השומרת על יחס אישי ומזמין.`,
        faqAnswers: `שאלות ותשובות נפוצות:\nש: האם דרוש ניסיון קודם לקורסים?\nת: לא, הקבוצות מחולקות לפי רמות ויש מסלולים ייעודיים החל מאפס.\n\nש: מהו משך הקורס?\nת: רוב הקורסים שלנו אורכים בין 3 ל-6 חודשים, במפגשים חד-שבועיים נוחים לשילוב.`,
        whatNotToDo: `מגבלות חמורות (מה לא לעשות):\n1. אל תמציא מחירים או מבצעים שאינם רשומים.\n2. בשום פנים ואופן אל תדבר רעות משמיצה על חברות מתחרות.\n3. אל תתחייב על 100% מציאת עבודה אלא על מעטפת תמיכה מקצועית.`,
        syllabusLinks: `קישורים להורדות וסילבוסים:\n- סילבוס קורס Full-Stack קריא: https://fastway.example.com/syllabus-fullstack\n- סילבוס קורס Unity והייטק: https://fastway.example.com/syllabus-unity`,
        humanEscalation: `בכל מקרה של בקשה לנציג אנושי, שאלה פתוחה מורכבת שחורגת מהמידע המובנה (כמו API לדוגמה או הצעות מחיר מורכבות) – ענה תחילה בנימוס שישנו פירוט מצוין באתר והרפתקאות מותאמות, והפנה באדיבות רבה אל ${own} בטלפון: ${phone}. זכור: לעולם אל תסיים את השיחה מיוזמתך (רק הלקוח מסיים)! שאל מיד: "בינתיים, האם יש לך שאלות נוספות שתרצה שאשמח לעזור בהן?".`
      },
      support: {
        welcomeMessage: `👋 שלום וברוכים הבאים למרכז התמיכה והשירות של ${biz}! 🛠️\nשמי הנציג הדיגיטלי. נשמח לעמוד לשירותכם בכל שאלה או נושא!\n\n[1. 🛠️ עזרה ופתרון תקלות]\n[2. 📖 מדריכים ושאלות נפוצות]\n[3. 📞 פנייה לנציג אנושי]`,
        botIdentity: `אני בוט התמיכה והמענה הראשי של ${biz}. מטרתי היא לעזור ללקוחות למצוא תשובות מדויקות, פשוטות ומהירות, בהנחיית ${own}.`,
        coursesInfo: `שירותי המידע של ${biz} כוללים סיוע טכנולוגי, שאלות רישום ומנהלה, ותיאום מועדי למידה.\nשעות הפעילות שלנו: ימים א'-ה' בין 09:00 ל-18:00.`,
        kidsCourses: `בתחום הילדים, אנו מספקים תמיכה ברישום לקבוצות רובלוקס וסדנאות יצירתיות, החל מגילאי 9 ומעלה, תוך דגש על שירות סבלני ומסביר פנים להורים.`,
        conversationFlow: `שלבי המענה לשאלות ותמיכה:\n1. קבל כל פנייה בחיוך דיגיטלי ואשר שקיבלת את השאלה.\n2. חפש בתשובות ה-FAQ המובנות את הפתרון המתאים.\n3. אם מדובר בנושא שמצריך בדיקת מערכת, הסבר בצורה שקופה על התהליך.\n4. במידת הצורך אמת פרטים (כמו שם מלא ומייל) והבטח שנעדכן.`,
        writingStyle: `סגנון ניסוח מסייע:\n- טון סבלני, מכיל, מתחשב ומסביר פנים.\n- רווח שורות ברור לעין כך שההסברים ייראו נוחים לקריאה.\n- כתיבה ממורכזת, נקייה וברורה.`,
        faqAnswers: `שאלות ותשובות שכיחות:\nש: איך מתחברים לסביבת הלימודים?\nת: דרך האזור האישי עם שם המשתמש שנשלח אליך במייל.\n\nש: מה לעשות אם פיספסתי שיעור?\nת: כל המפגשים מוקלטים וזמינים לצפייה חוזרת בתוך 24 שעות מהמפגש.`,
        whatNotToDo: `מגבלות תמיכה:\n1. אל תיתן הבטחות לגבי שינוי כספי או ביטולי עסקה ללא אישור מנהל.\n2. לעולם אל תאשים את הלקוח בתקלה טכנית.\n3. אל תשתמש בשפה מסובכת או במונחים טכניים כבדים מדי ללא הסבר קצר.`,
        syllabusLinks: `קישורי תמיכה ושירות:\n- מדריך חיבור מהיר לתלמידים: https://fastway.example.com/guide\n- עמוד השאלות והתשובות המלא: https://fastway.example.com/faq`,
        humanEscalation: `בכל מקרה של בקשה לתמיכה אישית, כעס, או שאלה מורכבת שחורגת מהמידע – ענה תחילה בנימוס שישנו פירוט רב באתר ושמחה לסייע, אך יחד עם זאת הפנה באדיבות למספר של ${own}: ${phone}. עם זאת, הבוט לעולם אינו מפסיק את השיחה מצידו! שאל מיד לאחר מכן: "בינתיים, האם יש משהו נוסף שאוכל לעזור לך בו שתרצה לדעת?".`
      },
      kids: {
        welcomeMessage: `👋 שלום להורים היקרים! 🌟\nברוכים הבאים ל-${biz}.\nשמי היועץ החינוכי הדיגיטלי. אשמח לסייע לכם למצוא את החוג והמסלול המתאים ביותר לילדכם!\n\n[1. 🧸 קורסים וחוגים לילדים ונוער]\n[2. 📅 תיאום שיעור ניסיון במתנה]\n[3. 📞 שיחה עם רכז החוגים]`,
        botIdentity: `אני בוט החוגים ועוזר ההורים המיוחד של ${biz}. בניהולו של ${own}, תפקידי הוא להמליץ ולעזור להורים למצוא את המסלול החינוכי הטעים ביותר עבור ילדיהם.`,
        coursesInfo: `התכנית הטכנולוגית של ${biz} מעניקה לתלמידים ארגז כלים ייחודי: פתרון בעיות, חשיבה לוגית ויצירתיות גבוהה באמצעות קורסי פיתוח תוכנה ומשחקים מותאמים.`,
        kidsCourses: `רשימת הקורסים המפוארת שלנו לילדים:\n1. קורס Roblox גיימינג ותכנות (גילאי 9-13): לימוד שפת לואה ופיתוח משחקים משלהם.\n2. סדנת פיתוח משחקים בצהרון ב-Scratch (גילאי 7-10).\n3. קורס פיתוח אפליקציות מובייל צעירים.`,
        conversationFlow: `מסלול המענה להורים המודאגים:\n1. קבל את פניית ההורה בחמימות אימהית/אנושית וברך אותו.\n2. שאל לגיל הילד ומה הוא אוהב לעשות במחשב (לשחק, לצייר, ליצור?).\n3. הצג את הקורס המתאים ושתף על תוצרי החוג (משחק שהילד יעצב בעצמו!).\n4. הצע שיעור ניסיון קבוצתי אינטראקטיבי ללא עלות ותאם שיחה טלפונית.`,
        writingStyle: `סגנון המעורר סימפתיה להורים:\n- שילוב פרטים על בטיחות, קבוצות קטנות ויחס חונכים חם.\n- טון חם, קשוב, מעודד ומשרה ביטחון.\n- חלוקה נוחה לפרקי מידע קצרים ונעימים לעין עם גופנים מרווחים.`,
        faqAnswers: `שאלות של הורים:\nש: האם חייבים מחשב חזק בבית?\nת: לא, למסלולי הילדים מספיק מחשב ביתי רגיל וחיבור לאינטרנט.\n\nש: מה עושים בקורס רובלוקס?\nת: הילדים לומדים לעשות פרויקטים תלת-ממדיים משלהם, לתכנן מכשולים וללמוד אלגוריתמים בסיסיים באווירה מהנה.`,
        whatNotToDo: `מגבלות וכללי זהירות:\n1. אל תתחייב למשך השעות של הילד מול המסך ללא ליווי מתודי.\n2. אין להבטיח קבלה או הצטרפות לקבוצה מלאה ללא תיאום.\n3. אל תלחץ מדי על סגירה כספית, הורים אוהבים לקבל קודם הסבר סבלני.`,
        syllabusLinks: `קישורים להורים:\n- סילבוס רובלוקס ועיצוב משחקים לילדים: https://fastway.example.com/syllabus-kids\n- סילבוס קבוצות צעירות: https://fastway.example.com/syllabus-scratch`,
        humanEscalation: `בכל שלב בו ההורה מעוניין לתאם שיעור ניסיון מיוחד, שאלות כספיות מורכבות או לשוחח ישירות – ענה בנימוס שישנו פירוט מצוין באתר, פתח את הדרך והפנה באדיבות למספר של ${own} בטלפון: ${phone}. זכור: הבוט לעולם אינו מסיים את השיחה לבדו! שאל מיד: "בינתיים, האם יש משהו נוסף שאוכל לסייע לך בו?".`
      },
      qualify: {
        welcomeMessage: `👋 שלום רב! 🌟\nברוכים הבאים למערכת האפיון והסינון של ${biz}.\n\nכיצד נוכל לסייע לך להתקדם?\n[1. 📋 בדיקת התאמה ואפיון מהיר]\n[2. 🎓 מסלולי הלימוד שלנו]\n[3. 📞 שיחת ייעוץ טלפונית]`,
        botIdentity: `אני עוזר האימות והמיון הראשוני של ${biz}. תפקידי לבצע אפיון צרכים קצר ומקצועי על מנת להתאים לך את המסלול המדויק ביותר, בניהול ${own}.`,
        coursesInfo: `האפיון ב${biz} מיועד למזער זמן בדיקה ולבדוק התאמה למסלולים הממוקדים והמבוקשים שלנו, כדי להבטיח את אחוזי ההצלחה הגבוהים ביותר בקבוצה.`,
        kidsCourses: `במסגרת סינון לחוגי ילדים, אנו מאמתים את הגיל וזמינות ההורה ללוות בשיעור המבוא הראשוני, כדי להבטיח התחלה חלקה ומדרבנת.`,
        conversationFlow: `שלבי המיון האפקטיבי:\n1. בירור קצר של שם מלא ומטרת הלימודים.\n2. שאלה לגבי זמינות קורסי בוקר או ערב, ורמת רקע קודם.\n3. אימות מספר טלפון ליצירת קשר.\n4. קביעת מועד שיחת אפיון טכנית אישית עם ${own} או מנהל הקבלה.`,
        writingStyle: `סגנון תכליתי ומהיר:\n- טון ענייני, מהיר, רשמי, ממוקד ועסקי.\n- שאלות קצרות, אחת בכל פעם, כדי למנוע הצפה של המשתמש בפרטים.\n- שימוש בסמלים ברורים לניווט ושלבים.`,
        faqAnswers: `שאלות סינון שכיחות:\nש: כמה זמן לוקח האפיון?\nת: בסך הכל 2-3 דקות פה בצ'אט ומעבר לשיחה של 5 דקות.\n\nש: האם סינון מונע ממני להירשם?\nת: לא, מטרתו היא רק להבטיח שאתה משובץ לקבוצה המתאימה בדיוק לקצב שלך.`,
        whatNotToDo: `מגבלות סינון:\n1. בשום מצב אל תתווכח או תיצור תחושה של 'בחינת קבלה' מלחיצה.\n2. אל תציע מחירים לפני שהגדרת את סוג השיבוץ.\n3. אל תאריך בהודעות הסבר כלליות שלא קשורות ישירות לשאלת המימדים והזמן.`,
        syllabusLinks: `קישורי אפיון כלליים:\n- שאלון אפיון להורדה מקדימה: https://fastway.example.com/qualify-sheet\n- סיכום פרטי מסלולי הלימוד: https://fastway.example.com/programs`,
        humanEscalation: `לאחר השלמת אימות הפרטים (שם, טלפון, עניין ורקע), או בכל מקרה שנדרשת עזרה מחוץ לאפיון – ענה בנימוס שיש פירוט נדרש באתר והפנה את השיחה ישירות ל${own} בטלפון: ${phone}. זכור שהבוט לעולם אינו מפסיק את השיחה מיוזמתו או אומר שלום לבד! שאל מיד בסבלנות: "בינתיים, האם יש עוד פרטים שתרצה שאענה עליהם בשמחה?".`
      }
    };

    const targetTemplate = defaultPromptsByTemplate[wizardTemplateId] || defaultPromptsByTemplate.sales;
    setGeneratedPrompts(withScannedSiteContent(targetTemplate));
    setWizardStep(3);
  };

  // Function to call Gemini multi-part prompt compiler
  const handleGenerateAIPrompts = async () => {
    setIsGeneratingPrompts(true);
    try {
      const res = await apiFetch("/api/ai/generate-agent-prompt", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        },
        body: JSON.stringify({
          templateId: wizardTemplateId,
          businessName: wizardBusinessName,
          ownerName: wizardOwnerName,
          pastedText: wizardPastedText,
          scrapedText,
          answers: wizardAnswers
        })
      });
      
      let data: any = null;
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          data = await res.json();
        } catch (parseErr) {
          console.warn("[CLIENT] JSON parse error in handleGenerateAIPrompts:", parseErr);
        }
      }

      if (res.ok && data?.success) {
        setGeneratedPrompts(withScannedSiteContent(data.prompts));
        setWizardStep(3); // Advance to preview
      } else {
        alert(data?.error || `נכשל ביצירת הפרומפטים (סטטוס ${res.status}). ודא כי השרת זמין ומפתח Gemini API מוגדר.`);
      }
    } catch (err: any) {
      console.error(err);
      alert(`שגיאת תקשורת ביצירת הפרומפטים באמצעות ה-AI: ${err?.message || err}`);
    } finally {
      setIsGeneratingPrompts(false);
    }
  };

  // Deploy newly constructed agent, append to list, refresh form and synchronize to Webhook
  const handleDeployWizardAgent = async () => {
    try {
      if (!wizardOwnerPhone || !wizardOwnerPhone.trim()) {
        alert("שגיאה בהקמת הסוכן: מספר טלפון ליצירת קשר הוא שדה חובה!");
        return;
      }
      if (wizardOwnerPhoneError) {
        alert(`שגיאה בהקמת הסוכן: מספר הטלפון אינו תקין. ${wizardOwnerPhoneError}`);
        return;
      }

      const finalBotId = wizardBotId.trim() || ("bot_" + Date.now());
      const finalBusinessName = wizardBusinessName.trim() || "סוכן חדש";
      const finalOwnerPhone = wizardOwnerPhone.trim();
      const finalOwnerName = wizardOwnerName.trim() || ownerName || "נציג מכירות";

      const newWelcomeMessage = generatedPrompts?.welcomeMessage || "";
      const newBotIdentity = generatedPrompts?.botIdentity || "";
      const newCoursesInfo = generatedPrompts?.coursesInfo || "";
      const newKidsCourses = generatedPrompts?.kidsCourses || "";
      const newConversationFlow = generatedPrompts?.conversationFlow || "";
      const newWritingStyle = generatedPrompts?.writingStyle || "";
      const newFaqAnswers = generatedPrompts?.faqAnswers || "";
      const newWhatNotToDo = generatedPrompts?.whatNotToDo || "";
      const newSyllabusLinks = generatedPrompts?.syllabusLinks || "";
      const newHumanEscalation = generatedPrompts?.humanEscalation || "";
      const newImagesInfo = generatedPrompts?.imagesInfo || "";
      const newVideosInfo = generatedPrompts?.videosInfo || "";

      // Compile dynamic unified businessPrompt based on the generated parts!
      const compiledBusinessPrompt = compilePromptFromParts(
        newWelcomeMessage,
        newBotIdentity,
        newCoursesInfo,
        newKidsCourses,
        newConversationFlow,
        newWritingStyle,
        newFaqAnswers,
        newWhatNotToDo,
        newSyllabusLinks,
        newHumanEscalation,
        newImagesInfo,
        newVideosInfo
      );

      const newId = "agent_" + Date.now();
      const newAgent: AgentConfig = {
        id: newId,
        ownerName: finalOwnerName,
        businessName: finalBusinessName,
        ownerPhone: finalOwnerPhone,
        botId: finalBotId,
        whatsappInstance: "Generic Bot",
        businessPrompt: compiledBusinessPrompt,
        key: "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
        leadFollowUpDays: leadFollowUpDays || "3",
        agentEmail: wizardAgentEmail.trim() || sessionUser?.email || "haim.bar@gmail.com",
        status: "Not Active",
        
        // Parts generated
        welcomeMessage: newWelcomeMessage,
        botIdentity: newBotIdentity,
        coursesInfo: newCoursesInfo,
        kidsCourses: newKidsCourses,
        conversationFlow: newConversationFlow,
        writingStyle: newWritingStyle,
        faqAnswers: newFaqAnswers,
        whatNotToDo: newWhatNotToDo,
        syllabusLinks: newSyllabusLinks,
        humanEscalation: newHumanEscalation,
        imagesInfo: newImagesInfo,
        videosInfo: newVideosInfo,
        ...(wizardScannedUrl ? { websiteUrl: wizardScannedUrl, websiteRefreshedAt: new Date().toISOString() } : {}),
      };

      const updated = [...agents, newAgent];
      setAgents(updated);
      setActiveId(newId);
      
      // Explicitly update fields state for immediate visualization
      setOwnerName(newAgent.ownerName);
      setBusinessName(newAgent.businessName);
      setOwnerPhone(newAgent.ownerPhone);
      setBotId(newAgent.botId);
      setWhatsappInstance(newAgent.whatsappInstance);
      setBusinessPrompt(newAgent.businessPrompt);
      setKey(newAgent.key);
      setAgentEmail(newAgent.agentEmail || "");
      
      setWelcomeMessage(newAgent.welcomeMessage || "");
      setBotIdentity(newAgent.botIdentity || "");
      setCoursesInfo(newAgent.coursesInfo || "");
      setKidsCourses(newAgent.kidsCourses || "");
      setConversationFlow(newAgent.conversationFlow || "");
      setWritingStyle(newAgent.writingStyle || "");
      setFaqAnswers(newAgent.faqAnswers || "");
      setWhatNotToDo(newAgent.whatNotToDo || "");
      setSyllabusLinks(newAgent.syllabusLinks || "");
      setHumanEscalation(newAgent.humanEscalation || "");
      setImagesInfo(newAgent.imagesInfo || "");
      setVideosInfo(newAgent.videosInfo || "");

      saveAgentsToServer(updated);
      setShowWizardModal(false);

      // Trigger automatic synchronization to the webhook with the isNewBot parameter set to true
      handleSyncToWebhook(newAgent, true);

      // Reset dirty status so it doesn't request webhook immediately upon creation
      setDirtyAgents(prev => ({ ...prev, [newId]: false }));

      // Prompt user on successful deployment and sync
      alert(`סוכן ${finalBusinessName} הוקם בהצלחה! 🚀`);
    } catch (err: any) {
      console.error(err);
      alert("שגיאה בהקמת הסוכן: " + (err.message || err));
    }
  };

  // Keyboard shortcut: close studio with Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowPromptBuilder(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);

  // On mount: Fetch Google client ID & check active session
  useEffect(() => {
    // Sync any pre-mount logs and listen for new ones
    setApiLogs([...globalApiLogs]);
    (window as any).__onLogAdded = (newLog: string) => {
      setApiLogs(prev => [...prev, newLog]);
    };

    const initApp = async () => {
      try {
        // 0. Single Sign-On from the unified Portal: a ?sso_token=... means the portal
        // already verified this user's Google identity and their access to this module.
        // Exchange it for a real session token via the same shape a normal login
        // returns, then proceed exactly like the "restore existing session" branch
        // below does. Falls through to the normal flow (existing token / landing page)
        // on any failure, so a bad/expired token can't strand the user.
        const ssoToken = new URLSearchParams(window.location.search).get("sso_token");
        if (ssoToken) {
          window.history.replaceState({}, "", window.location.pathname);
          try {
            const ssoRes = await apiFetch("/api/auth/sso", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ token: ssoToken }),
            });
            const ssoData = await ssoRes.json();
            if (ssoRes.ok && ssoData.success && ssoData.token) {
              localStorage.setItem("cyber_session_token", ssoData.token);
              setSessionToken(ssoData.token);
              setSessionUser(ssoData.user);
              setIsAuthenticated(true);
              setIsLandingPage(false);
              fetchAgentsFromServer(ssoData.token, ssoData.user.email);
              fetchFullSettingsFromServer(ssoData.token);
              setIsAuthChecking(false);
              return;
            }
            addGlobalLog(`[CLIENT initApp] SSO login failed: ${JSON.stringify(ssoData)}`);
          } catch (ssoErr) {
            console.error("SSO login failed:", ssoErr);
          }
        }

        // 1. Fetch public Google Client ID configuration
        addGlobalLog("[CLIENT initApp] Fetching /api/settings relative endpoint...");
        const settingsRes = await apiFetch("/api/settings");
        addGlobalLog(`[CLIENT initApp] settingsRes status: ${settingsRes.status} (ok: ${settingsRes.ok})`);
        let client_id = "";
        if (settingsRes.ok) {
          const settingsData = await settingsRes.json();
          addGlobalLog(`[CLIENT initApp] settingsData response payload: ${JSON.stringify(settingsData)}`);
          if (settingsData.success && settingsData.googleClientId) {
            addGlobalLog(`[CLIENT initApp] Setting googleClientId to: ${settingsData.googleClientId}`);
            setGoogleClientId(settingsData.googleClientId);
            setSecurityGoogleClientId(settingsData.googleClientId);
            client_id = settingsData.googleClientId;
          } else {
            addGlobalLog(`[CLIENT initApp] settingsData didn't have googleClientId or success was false: ${JSON.stringify(settingsData)}`);
          }
        } else {
          addGlobalLog(`[CLIENT initApp] failed to fetch settings with status code: ${settingsRes.status}`);
        }

        // 2. Resolve token dynamically
        const existingToken = localStorage.getItem("cyber_session_token");
        const hasLoggedOut = localStorage.getItem("has_logged_out") === "true";

        if (existingToken) {
          // Verify saved session on server
          const sessRes = await apiFetch("/api/auth/session", {
            headers: {
              "Authorization": `Bearer ${existingToken}`
            }
          });
          if (sessRes.ok) {
            const sessData = await sessRes.json();
            if (sessData.success && sessData.user) {
              setSessionToken(existingToken);
              setSessionUser(sessData.user);
              setIsAuthenticated(true);
              setIsLandingPage(false);
              fetchAgentsFromServer(existingToken, sessData.user.email);
              fetchFullSettingsFromServer(existingToken);
              setIsAuthChecking(false);
              return;
            }
          }
        }

        // If no token or token is stale, we do not auto-authenticate by default to ensure normal customers land on the bot builder landing page.
        // The administrator can easily log in using Google Auth or the quick admin passcode bypass.
      } catch (err) {
        console.error("App initialization failure:", err);
      } finally {
        setIsAuthChecking(false);
      }
    };

    initApp();

    return () => {
      (window as any).__onLogAdded = null;
    };
  }, []);

  // Secure popup-based Google OAuth login initiator using OIDC Implicit Flow to obtain ID Token / Credential
  const handleGooglePopupLogin = (isSignUpVal: boolean = false) => {
    if (!googleClientId) {
      setAuthError("מזהה הלקוח של גוגל טרם נטען מהשרת. אנא המתן מספר שניות ונסה שוב.");
      return;
    }
    
    isSignUpRef.current = isSignUpVal;
    setIsSignUp(isSignUpVal);
    setAuthError("");
    
    try {
      const width = 500;
      const height = 600;
      const left = window.screen.width / 2 - width / 2;
      const top = window.screen.height / 2 - height / 2;
      const nonce = Math.random().toString(36).substring(2);
      
      // We pass response_type=id_token so Google returns the real ID Token JWT directly in the hash
      const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${googleClientId}&redirect_uri=${encodeURIComponent(window.location.origin)}&response_type=id_token&scope=openid%20profile%20email&nonce=${nonce}&prompt=select_account`;
      
      console.log("[CLIENT] Opening custom Google popup auth window...");
      const popup = window.open(authUrl, "google-login-popup", `width=${width},height=${height},top=${top},left=${left}`);
      
      if (!popup) {
        setAuthError("פתיחת החלון הקופץ נחסמה על ידי הדפדפן. אנא אפשר חלונות קופצים (Popups) ונסה שוב.");
        return;
      }
      
      const pollTimer = setInterval(() => {
        try {
          if (!popup || popup.closed) {
            clearInterval(pollTimer);
            return;
          }
          
          // Once redirected back to our app's origin, we can read the location hash
          if (popup.location.origin === window.location.origin) {
            const hash = popup.location.hash;
            if (hash) {
              const params = new URLSearchParams(hash.substring(1));
              const idToken = params.get("id_token");
              if (idToken) {
                clearInterval(pollTimer);
                popup.close();
                console.log("[CLIENT] Google popup login success! ID Token (credential) obtained.");
                handleGoogleSigninCredential({ credential: idToken });
              }
            }
          }
        } catch (err) {
          // Cross-origin exception is expected while the popup is on Google's domain
        }
      }, 300);
    } catch (e: any) {
      console.error("[CLIENT] Google popup login initiator error:", e);
      setAuthError(`שגיאה בהפעלת חלון גוגל: ${e.message || String(e)}`);
    }
  };

  // Set up Google Sign-In SDK button
  useEffect(() => {
    if (isAuthChecking || isAuthenticated || !googleClientId) return;

    const initGsi = () => {
      const googleObj = (window as any).google;
      if (googleObj?.accounts?.id) {
        googleObj.accounts.id.initialize({
          client_id: googleClientId,
          callback: handleGoogleSigninCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          use_fedcm_for_prompt: false,
          itp_support: true,
        });

        const container = document.getElementById("google-signin-btn-container");
        if (container) {
          googleObj.accounts.id.renderButton(container, {
            theme: "filled_blue",
            size: "large",
            shape: "pill",
            text: "signin_with",
            locale: "he",
          });
        }
        
        // In iframe environments (e.g. preview / sandbox), skip One Tap auto-prompt to prevent FedCM iframe policy errors
        const isInIframe = typeof window !== "undefined" && window.self !== window.top;
        if (!isInIframe) {
          try {
            googleObj.accounts.id.prompt((notification: any) => {
              if (notification?.isNotDisplayed?.()) {
                console.log("[GSI] Prompt not displayed:", notification.getNotDisplayedReason());
              } else if (notification?.isSkippedMoment?.()) {
                console.log("[GSI] Prompt skipped:", notification.getSkippedReason());
              }
            });
          } catch (err) {
            console.warn("[GSI] Prompt initialization:", err);
          }
        }
      } else {
        // GSI script not parsed yet, retry shortly
        setTimeout(initGsi, 200);
      }
    };

    initGsi();
  }, [googleClientId, isAuthenticated, isAuthChecking]);

  // Handle JWT token returned from Google popup API
  const handleGoogleSigninCredential = async (response: any) => {
    try {
      setAuthError("");

      // Decode Google JWT payload client-side for immediate fallback availability
      let googleUserPayload: any = null;
      try {
        if (response?.credential) {
          const parts = response.credential.split(".");
          if (parts.length === 3) {
            const payloadStr = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
            const decoded = JSON.parse(decodeURIComponent(escape(payloadStr)));
            if (decoded && decoded.email) {
              googleUserPayload = {
                email: decoded.email.toLowerCase().trim(),
                name: decoded.name || decoded.email.split("@")[0],
                picture: decoded.picture || ""
              };
            }
          }
        }
      } catch (jwtErr) {
        console.warn("Client JWT decoding preview:", jwtErr);
      }

      let backendSuccess = false;
      try {
        const res = await apiFetch("/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ 
            credential: response.credential,
            isSignUp: isSignUpRef.current
          }),
        });

        let data: any = {};
        try {
          data = await res.json();
        } catch (parseErr) {
          data = {};
        }

        if (res.ok && data.success) {
          backendSuccess = true;
          localStorage.removeItem("has_logged_out");
          localStorage.setItem("cyber_session_token", data.token);
          setSessionToken(data.token);
          setSessionUser(data.user);
          setIsAuthenticated(true);
          setIsLandingPage(false);

          // Fetch user context and agents
          fetchAgentsFromServer(data.token, data.user?.email);
          fetchFullSettingsFromServer(data.token);
          return;
        }
      } catch (fetchErr) {
        console.warn("Server Google auth failed, evaluating client payload fallback:", fetchErr);
      }

      // No client-side fallback login any more: a session only exists if the server issued it.
      if (!backendSuccess) {
        setAuthError("שגיאה באימות מול שרת גוגל. אנא נסה שנית.");
      }
    } catch (err: any) {
      console.error("Google Auth response backend exchange error:", err);
      const detail = err?.message || String(err);
      setAuthError(`שגיאת תקשורת מול שרת האימות (${detail}). אנא נסה שנית.`);
    }
  };

  const clearFormFields = () => {
    setOwnerName("");
    setBusinessName("");
    setOwnerPhone("");
    setBotId("");
    setWhatsappInstance("");
    setKey("");
    setLeadFollowUpDays("3");
    setAgentEmail("");
    setStatus("Not Active");
    setName("");
    setAgentType("sales");
    setBotIdentity("");
    setCoursesInfo("");
    setKidsCourses("");
    setConversationFlow("");
    setWritingStyle("");
    setFaqAnswers("");
    setWhatNotToDo("");
    setSyllabusLinks("");
    setHumanEscalation("");
    setImagesInfo("");
    setVideosInfo("");
    setBusinessPrompt("");
  };

  // Fetch agents array saved on the server
  const fetchAgentsFromServer = async (token: string, emailUserOverride?: string, showAll = showAllBusinesses) => {
    try {
      const activeEmail = (emailUserOverride || sessionUser?.email || "").toLowerCase().trim();

      let fetchedList: any[] = [];
      let fetchSuccess = false;
      let serverReached = false;
      let businessScoped = false;

      try {
        const res = await apiFetch(`/api/agents${showAll ? "?all=1" : ""}`, {
          headers: {
            "Authorization": `Bearer ${token}`
          }
        });
        if (res.ok) {
          const data = await res.json();
          serverReached = !!data.success;
          agentListScope = typeof data.scope === "string" ? data.scope : "";
          businessScoped = !!agentListScope && agentListScope !== "all";
          setListBusiness(data.tenantId ? { id: String(data.tenantId), name: data.tenantName || "" } : null);
          if (data.success && Array.isArray(data.data) && data.data.length > 0) {
            fetchedList = data.data;
            fetchSuccess = true;
          }
        }
      } catch (fetchErr) {
        console.warn("[CLIENT] Server /api/agents unreachable or returned 404, using client fallback:", fetchErr);
      }

      // The server answered with no agents: that is the real answer — for an admin inside a business,
      // and for a regular user (their business has none yet; "סוכן חדש" creates the first). Bots
      // from this browser's old copy or the built-in presets would bring back deleted bots (and save
      // them again), or show another business's.
      const isPlatformAdmin = activeEmail === "haim.bar@gmail.com";
      if (serverReached && (businessScoped || !isPlatformAdmin) && fetchedList.length === 0) {
        setAgents([]);
        setActiveId("");
        return;
      }

      if (fetchSuccess && fetchedList.length > 0) {
        setAgents(fetchedList);
        const currentId = activeId;
        const activeOnly = fetchedList.filter((a: any) => a.status === "Active");
        const matchingAgent = fetchedList.find((a: any) => a.id === currentId);
        const targetAgent = (matchingAgent && matchingAgent.status === "Active")
          ? matchingAgent
          : (activeOnly[0] || fetchedList[0]);
        setActiveId(targetAgent.id);
        loadAgentToForm(targetAgent);
        // The server list is the source of truth. Pulling from n8n is a manual action only —
        // doing it automatically on every admin login brought deleted agents back.
      } else {
        // No server response or empty list: load from local / embedded presets (guarantees agents for 252, admin, etc.).
        // Only write them to the server if it actually answered; otherwise a network hiccup would
        // overwrite the stored list with a stale local copy.
        loadFromLocalOldPresetOrCreate(token, activeEmail, serverReached);
      }
    } catch (e) {
      console.error("Error loading server-saved agents, falling back to local:", e);
      const activeEmail = (emailUserOverride || sessionUser?.email || "").toLowerCase().trim();
      loadFromLocalOldPresetOrCreate(token, activeEmail, false);
    }
  };

  const loadFromLocalOldPresetOrCreate = (token: string, userEmail?: string, persist = true) => {
    const activeEmail = (userEmail || sessionUser?.email || "").toLowerCase().trim();
    const isAdmin = activeEmail === "haim.bar@gmail.com";
    const isHatova = activeEmail.includes("hatova") || activeEmail.includes("252") || activeEmail === "haoptika" || activeEmail.includes("אופטיקה") || activeEmail.includes("צביקה");

    const savedAgents = localStorage.getItem("n8n_agents_configs");
    let candidates: AgentConfig[] = [];

    if (savedAgents) {
      try {
        const parsed = JSON.parse(savedAgents) as AgentConfig[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          if (isAdmin) {
            candidates = parsed;
          } else {
            candidates = parsed.filter(a => isAgentOwnedByUser(a, activeEmail));
          }
        }
      } catch (e) {
        console.error("Local storage parse error:", e);
      }
    }

    // If local storage didn't yield anything for this user, check embedded defaults
    if (candidates.length === 0) {
      if (isHatova) {
        candidates = [SEED_AGENT_252];
      } else if (isAdmin) {
        candidates = DEFAULT_INITIAL_AGENTS;
      } else {
        const matched = DEFAULT_INITIAL_AGENTS.filter(a => isAgentOwnedByUser(a, activeEmail));
        if (matched.length > 0) {
          candidates = matched;
        }
      }
    }

    if (candidates.length > 0) {
      setAgents(candidates);
      const activeOnly = candidates.filter((a: any) => a.status === "Active");
      const targetAgent = activeOnly[0] || candidates[0];
      setActiveId(targetAgent.id);
      loadAgentToForm(targetAgent);
      if (persist) saveAgentsToServer(candidates, token);
      return;
    }

    // If still empty (new custom user), create an initial active bot for them
    createNewAgentStateOnlyAndSave(token, userEmail, persist);
  };

  const createNewAgentStateOnlyAndSave = (token: string, userEmail?: string, persist = true) => {
    const activeEmail = (userEmail || sessionUser?.email || "").toLowerCase().trim();
    const isHatova = activeEmail.includes("hatova") || activeEmail.includes("252") || activeEmail === "haoptika" || activeEmail.includes("אופטיקה") || activeEmail.includes("צביקה");

    if (isHatova) {
      const list = [SEED_AGENT_252];
      setAgents(list);
      setActiveId(SEED_AGENT_252.id);
      loadAgentToForm(SEED_AGENT_252);
      if (persist) saveAgentsToServer(list, token);
      return;
    }

    const newId = "agent_" + Date.now();
    const newAgent: AgentConfig = {
      id: newId,
      ownerName: sessionUser?.name || "",
      businessName: sessionUser?.name ? `סוכן ${sessionUser.name}` : "סוכן חדש 1",
      ownerPhone: "",
      botId: "bot_" + Math.floor(Math.random() * 90000 + 10000),
      whatsappInstance: "Smarti",
      businessPrompt: promptTemplates[0].content
        .replace(/{BusinessName}/g, sessionUser?.name || "העסק שלי")
        .replace(/{OwnerName}/g, sessionUser?.name || "בעל העסק")
        .replace(/{OwnerPhone}/g, "050-1234567")
        .replace(/{BotId}/g, "Generic Bot"),
      key: "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
      leadFollowUpDays: "3",
      agentEmail: activeEmail,
      status: "Active",
      name: sessionUser?.name ? `${sessionUser.name} _ מכירות` : "סוכן חדש 1",
      agentType: "sales"
    };
    const list = [newAgent];
    setAgents(list);
    setActiveId(newId);
    loadAgentToForm(newAgent);
    if (persist) saveAgentsToServer(list, token);
  };

  // Fetch settings from the backend (client ID & allowed emails & bypass users)
  const fetchFullSettingsFromServer = async (token: string) => {
    try {
      const res = await apiFetch("/api/settings", {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          if (data.googleClientId) {
            setGoogleClientId(data.googleClientId);
            setSecurityGoogleClientId(data.googleClientId);
          }
          if (data.allowedEmails) {
            setAllowedEmails(data.allowedEmails);
            setSecurityAllowedEmails(data.allowedEmails);
          }
          if (data.bypassUsers) {
            setBypassUsers(data.bypassUsers);
            setSecurityBypassUsers(data.bypassUsers);
          }
        }
      }
    } catch (e) {
      console.error("Error loaded permissions settings from backend:", e);
    }
  };

  // Save the agent list on the server. Resolves to an error message when the server didn't keep it
  // ("" = saved, or a delayed save that will report by itself). The answer used to be ignored, so a
  // refused or failed save looked saved and the change was gone after a reload.
  const saveAgentsToServer = async (updatedAgents: AgentConfig[], token = sessionToken, isDebounced = false): Promise<string> => {
    try {
      localStorage.setItem("n8n_agents_configs", JSON.stringify(updatedAgents));
      if (!token) return "";

      if (globalSaveTimeoutId) {
        clearTimeout(globalSaveTimeoutId);
      }
      // The scope of the list being saved now (not when a delayed save fires)
      const scope = agentListScope || undefined;

      const post = async () => {
        try {
          const res = await apiFetch("/api/agents", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${token}`
            },
            body: JSON.stringify({ agents: updatedAgents, scope })
          });
          const data: any = await res.json().catch(() => ({}));
          if (res.ok && data.success !== false) return "";
          return data.message || `השמירה נכשלה (שגיאת שרת ${res.status})`;
        } catch (e) {
          console.error("Failed persisting agents to server database:", e);
          return "השמירה נכשלה — אין חיבור לשרת";
        }
      };
      const report = (error: string) => {
        if (!error) return;
        setSyncStatus("error");
        setSyncMessage(`⚠️ השינויים לא נשמרו: ${error}`);
      };

      if (isDebounced) {
        globalSaveTimeoutId = setTimeout(async () => report(await post()), 1500);
        return "";
      }
      const error = await post();
      report(error);
      return error;
    } catch (e) {
      console.error("Failed persisting agents to server database:", e);
      return "השמירה נכשלה";
    }
  };

  // Helper to compile unified prompt from individual sections
  const compilePromptFromParts = (
    welcome: string,
    identity: string,
    courses: string,
    kids: string,
    flow: string,
    tone: string,
    faqs: string,
    notTo: string,
    syllabus: string,
    escalation: string,
    images: string = "",
    videos: string = ""
  ): string => {
    return `### הודעת פתיחה ראשונית
${welcome || "(לא הוגדרה)"}

### זהות הבוט
${identity || "(לא הוגדר)"}

### מה אני מוכר — קורסים
${courses || "(לא הוגדר)"}

### קורסי ילדים
${kids || "(לא הוגדר)"}

### זרימת שיחה
${flow || "(לא הוגדר)"}

### טון ואופן כתיבה
${tone || "(לא הוגדר)"}

### תשובות לשאלות נפוצות
${faqs || "(לא הוגדר)"}

### מה לא לעשות
${notTo || "(לא הוגדר)"}

### לינקים לסילבוסים
${syllabus || "(לא הוגדר)"}

### אסקלציה לאנוש
${escalation || "(לא הוגדר)"}

### תמונות וגלריה
${images || "(לא הוגדר)"}
הנחיית שימוש חיונית: השתמש בקישורי התמונות המופיעים כאן כדי לענות על שאלות הלקוח או להציע אותן באופן יזום ופרואקטיבי כאשר יש ערך ויזואלי התומך בתשובתך. המשתמש לא תמיד מודע לקיומן של תמונות/גלריה, ולכן עליך להציע אותן כשזה רלוונטי!

### סרטוני וידאו
${videos || "(לא הוגדר)"}
הנחיית שימוש חיונית: השתמש בקישורי הוידאו המופיעים כאן כדי להעשיר את תגובותיך ולהציע אותם ביוזמתך באופן פרואקטיבי לשאלות משתמשים. המשתמש אינו יודע שיש סרטוני וידאו זמינים, לכן שלב והצע אותם כשזה יכול לעזור להבהיר נושא או להדגים שירות/מוצר!`;
  };

  // Extract separate parts from businessPrompt if possible
  const getOrExtractBypassParts = (agent: AgentConfig) => {
    const defaultWelcome = `👋 שלום וברוכים הבאים! 🌟\nשמי הנציג הדיגיטלי הרשמי. אשמח לסייע לך בכל שאלה!\n\n[1. 📖 מידע וקורסים]\n[2. 💬 שיחה עם נציג]\n[3. ❓ שאלות נפוצות]`;
    const defaultIdentity = `אתה סוכן מכירות דיגיטלי חכם וידידותי של שחר בר מ-SBS Games בתחום פיתוח המשחקים ב-Unity.`;
    const defaultCourses = `אנו מציעים מגוון קורסים מקצועיים לפיתוח משחקים ביוניטי. קורס הדגל שלנו הוא Unity Pro המקיף.`;
    const defaultKids = `קורסי פיתוח משחקים ייחודיים לילדים ונוער, המשלבים למידה מעשית מבוססת פרויקטים וחשיבה מתמטית.`;
    const defaultFlow = `1. פתיחה אדיבה ומזמינה
2. בירור העניין (ילדים, נוער או מבוגרים)
3. שליחת קישור לסילבוס המתאים ביותר
4. תיאום שיחת ייעוץ קצרה בטלפון במידת הצורך`;
    const defaultWritingStyle = `- שפה קולחת, מקצועית ואנרגטית
- שימוש קל באימוג'ים
- הודעות קצרות ותכליתיות`;
    const defaultFaqs = `ש: מאיזה גיל הקורסים?
ת: אנו מציעים מסלולים לילדים החל מגיל 10, ומסלולים נפרדים למבוגרים.`;
    const defaultWhatNotToDo = `- אל תשקר לגבי מחירים
- אל תתחייב על הנחות ללא אישור ידני
- אל תעבור את ה-3 משפטים להודעה בודדת בווטסאפ`;
    const defaultSyllabus = `- סילבוס קורס יסודות: https://sbsgames.dev/syllabus-basics
- סילבוס קורס מתקדמים: https://sbsgames.dev/syllabus-pro`;
    const defaultHumanEscalation = `הנחיות הפניה לנציג אנושי (שחר בר) בטלפון {OwnerPhone}:\n1. הבוט לעולם אינו מפסיק או מסיים את השיחה מיוזמתו, רק הלקוח מסיים.\n2. בכל פעם שהלקוח מבקש נציג אנושי, שואל שאלה מורכבת שחורגת מהמידע המובנה (כמו קוד או API לדוגמה או הצעות מחיר מורכבות ומיוחדות) – עליו לענות קודם בחום ובנימוס שישנו פירוט רב באתר והוא שמח לנסות לעזור כאן, אך יחד עם זאת עליו להפנות באדיבות למספר של שחר בר {OwnerPhone}, ולשאול באופן מיידי: "בינתיים, האם יש לך שאלות נוספות שתרצה שאשמח לעזור לך בהן?" על מנת להמשיך ברצף השיחה.`;
    const defaultImages = `- תמונת קורס יסודות: https://sbsgames.dev/img/basics.jpg\n- סביבת הלימודים: https://sbsgames.dev/img/workspace.jpg`;
    const defaultVideos = `- סרטון פרויקטים של תלמידים: https://sbsgames.dev/video/showcase.mp4\n- סיור קצר בכיתה: https://sbsgames.dev/video/workspace-tour.mp4`;

    if (
      agent.welcomeMessage ||
      agent.botIdentity ||
      agent.coursesInfo ||
      agent.kidsCourses ||
      agent.conversationFlow ||
      agent.writingStyle ||
      agent.faqAnswers ||
      agent.whatNotToDo ||
      agent.syllabusLinks ||
      agent.humanEscalation ||
      agent.imagesInfo ||
      agent.videosInfo
    ) {
      return {
        welcomeMessage: agent.welcomeMessage || "",
        botIdentity: agent.botIdentity || "",
        coursesInfo: agent.coursesInfo || "",
        kidsCourses: agent.kidsCourses || "",
        conversationFlow: agent.conversationFlow || "",
        writingStyle: agent.writingStyle || "",
        faqAnswers: agent.faqAnswers || "",
        whatNotToDo: agent.whatNotToDo || "",
        syllabusLinks: agent.syllabusLinks || "",
        humanEscalation: agent.humanEscalation || "",
        imagesInfo: agent.imagesInfo || "",
        videosInfo: agent.videosInfo || "",
      };
    }

    const prompt = agent.businessPrompt || "";
    if (!prompt) {
      return {
        welcomeMessage: defaultWelcome,
        botIdentity: defaultIdentity,
        coursesInfo: defaultCourses,
        kidsCourses: defaultKids,
        conversationFlow: defaultFlow,
        writingStyle: defaultWritingStyle,
        faqAnswers: defaultFaqs,
        whatNotToDo: defaultWhatNotToDo,
        syllabusLinks: defaultSyllabus,
        humanEscalation: defaultHumanEscalation,
        imagesInfo: defaultImages,
        videosInfo: defaultVideos,
      };
    }

    // Attempt to parse existing businessPrompt. Try to search for sections with regex or indices
    const parseSection = (keywords: string[], fallback: string): string => {
      const lines = prompt.split("\n");
      let foundStart = -1;
      let foundEnd = -1;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith("#") || line.startsWith("##") || line.startsWith("###")) {
          const text = line.replace(/^#+\s*/, "").toLowerCase().trim();
          const match = keywords.some(kw => text.includes(kw.toLowerCase()));
          if (match) {
            foundStart = i;
            // find next header
            for (let j = i + 1; j < lines.length; j++) {
              const l2 = lines[j].trim();
              if (l2.startsWith("#") || l2.startsWith("##") || l2.startsWith("###")) {
                foundEnd = j;
                break;
              }
            }
            break;
          }
        }
      }

      if (foundStart !== -1) {
        const endIdx = foundEnd !== -1 ? foundEnd : lines.length;
        // Slice and strip header
        const sliced = lines.slice(foundStart + 1, endIdx).join("\n").trim();
        return sliced || fallback;
      }
      return fallback;
    };

    return {
      welcomeMessage: parseSection(["הודעת פתיחה", "פתיחה ראשונית", "ברכה", "welcome", "firstmessage", "first_message"], defaultWelcome),
      botIdentity: parseSection(["זהות", "תפקיד", "מי הבוט", "identity"], defaultIdentity),
      coursesInfo: parseSection(["קורסים - מבוגרים", "קורסים מבוגרים", "מה אני מוכר", "קורסים", "sell", "courses"], defaultCourses),
      kidsCourses: parseSection(["ילדים", "קורסי ילדים", "קורסים לילדים", "kids"], defaultKids),
      conversationFlow: parseSection(["זרימת שיחה", "תסריט", "זרימה", "flow"], defaultFlow),
      writingStyle: parseSection(["טון", "שפה", "כתיבה", "סגנון", "style", "tone"], defaultWritingStyle),
      faqAnswers: parseSection(["נפוצות", "שאלות ותשובות", "faq", "faqs"], defaultFaqs),
      whatNotToDo: parseSection(["מה לא לעשות", "איסורים", "מגבלות", "חוקי ברזל", "not to do"], defaultWhatNotToDo),
      syllabusLinks: parseSection(["לינקים לסילבוסים", "קישורים לסילבוסים", "סילבוס", "סילבוסים", "links", "syllabus"], defaultSyllabus),
      humanEscalation: parseSection(["אסקלציה", "אנוש", "העברה לאנוש", "escalation"], defaultHumanEscalation),
      imagesInfo: parseSection(["תמונות", "גלריה", "גלריית תמונות", "images", "gallery", "image"], defaultImages),
      videosInfo: parseSection(["וידאו", "סרטונים", "סרטוני וידאו", "videos", "video", "youtube"], defaultVideos),
    };
  };

  // Helper to load an agent configuration to the active form fields
  const loadAgentToForm = (agent: AgentConfig) => {
    setOwnerName(agent.ownerName || "");
    setBusinessName(agent.businessName || "");
    setOwnerPhone(agent.ownerPhone || "");
    setBotId(agent.botId || "");
    setWhatsappInstance(agent.whatsappInstance || "");
    setKey(agent.key || "");
    setSendPulseBotId(agent.sendPulseBotId || "");
    setLeadFollowUpDays(agent.leadFollowUpDays || "3");
    setAgentEmail(agent.agentEmail || "");
    setStatus(agent.status || "Not Active");
    setName(agent.name || (agent.businessName ? `${agent.businessName} _ ${agent.agentType === "support" ? "תמיכה טכנית" : "מכירות"}` : ""));
    setAgentType(agent.agentType || "sales");
    
    // Load individual sections with extraction support or defaults
    const parts = getOrExtractBypassParts(agent);
    setWelcomeMessage(parts.welcomeMessage);
    setBotIdentity(parts.botIdentity);
    setCoursesInfo(parts.coursesInfo);
    setKidsCourses(parts.kidsCourses);
    setConversationFlow(parts.conversationFlow);
    setWritingStyle(parts.writingStyle);
    setFaqAnswers(parts.faqAnswers);
    setWhatNotToDo(parts.whatNotToDo);
    setSyllabusLinks(parts.syllabusLinks);
    setHumanEscalation(parts.humanEscalation);
    setImagesInfo(parts.imagesInfo);
    setVideosInfo(parts.videosInfo);

    // Dynamic prompt compiled result
    const compiled = compilePromptFromParts(
      parts.welcomeMessage,
      parts.botIdentity,
      parts.coursesInfo,
      parts.kidsCourses,
      parts.conversationFlow,
      parts.writingStyle,
      parts.faqAnswers,
      parts.whatNotToDo,
      parts.syllabusLinks,
      parts.humanEscalation,
      parts.imagesInfo,
      parts.videosInfo
    );
    setBusinessPrompt(compiled);

    setSyncStatus("idle");
    setSyncMessage("");
  };

  // Update individual prompt section of active configurations
  const handlePromptPartChange = (partKey: keyof AgentConfig, value: string) => {
    let freshWelcome = partKey === "welcomeMessage" ? value : welcomeMessage;
    let freshIdentity = partKey === "botIdentity" ? value : botIdentity;
    let freshCourses = partKey === "coursesInfo" ? value : coursesInfo;
    let freshKids = partKey === "kidsCourses" ? value : kidsCourses;
    let freshFlow = partKey === "conversationFlow" ? value : conversationFlow;
    let freshStyle = partKey === "writingStyle" ? value : writingStyle;
    let freshFaqs = partKey === "faqAnswers" ? value : faqAnswers;
    let freshWhatNot = partKey === "whatNotToDo" ? value : whatNotToDo;
    let freshSyllabus = partKey === "syllabusLinks" ? value : syllabusLinks;
    let freshHuman = partKey === "humanEscalation" ? value : humanEscalation;
    let freshImages = partKey === "imagesInfo" ? value : imagesInfo;
    let freshVideos = partKey === "videosInfo" ? value : videosInfo;

    if (partKey === "welcomeMessage") setWelcomeMessage(value);
    else if (partKey === "botIdentity") setBotIdentity(value);
    else if (partKey === "coursesInfo") setCoursesInfo(value);
    else if (partKey === "kidsCourses") setKidsCourses(value);
    else if (partKey === "conversationFlow") setConversationFlow(value);
    else if (partKey === "writingStyle") setWritingStyle(value);
    else if (partKey === "faqAnswers") setFaqAnswers(value);
    else if (partKey === "whatNotToDo") setWhatNotToDo(value);
    else if (partKey === "syllabusLinks") setSyllabusLinks(value);
    else if (partKey === "humanEscalation") setHumanEscalation(value);
    else if (partKey === "imagesInfo") setImagesInfo(value);
    else if (partKey === "videosInfo") setVideosInfo(value);

    // Re-compile businessPrompt dynamically using updated components
    const compiled = compilePromptFromParts(
      freshWelcome,
      freshIdentity,
      freshCourses,
      freshKids,
      freshFlow,
      freshStyle,
      freshFaqs,
      freshWhatNot,
      freshSyllabus,
      freshHuman,
      freshImages,
      freshVideos
    );
    setBusinessPrompt(compiled);

    const updated = agents.map(agent => {
      if (agent.id === activeId) {
        return {
          ...agent,
          [partKey]: value,
          businessPrompt: compiled
        };
      }
      return agent;
    });
    setAgents(updated);
    setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
  };

  // Improve a single prompt part using AI with specific user instructions
  const improvePromptPartWithAI = async (partKey: string, partTitle: string, currentValue: string) => {
    if (!aiImproveInstruction.trim()) {
      alert("אנא רשום בעיקר מה תרצה לשפר או להוסיף בחלק זה!");
      return;
    }

    try {
      setIsImprovingPart(true);

      const response = await apiFetch("/api/ai/improve-agent-prompt-part", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        },
        body: JSON.stringify({
          partKey,
          partTitle,
          currentValue,
          instruction: aiImproveInstruction,
          businessName,
          ownerName
        })
      });

      let data: any = null;
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          data = await response.json();
        } catch (parseErr) {
          console.warn("[CLIENT] JSON parse error in improvePromptPartWithAI:", parseErr);
        }
      }

      if (!response.ok || !data?.success) {
        throw new Error(data?.error || `שגיאת שרת (${response.status}) בשיפור הפרומפט`);
      }

      // Update the state of this prompt part
      handlePromptPartChange(partKey as any, data.improvedText);
      setAiImproveInstruction(""); // Reset instruction on success
      
      alert(`🎉 החלק "${partTitle}" שופר בהצלחה בעזרת ה-AI!`);
    } catch (err: any) {
      console.error(err);
      alert(`נכשלנו בשיפור החלק החכם: ${err?.message || err}`);
    } finally {
      setIsImprovingPart(false);
    }
  };

  // Titles for the 12 prompt blocks, used for the AI diagnose-and-fix panel (chips, payload labels)
  const PROMPT_PART_TITLES: Record<string, string> = {
    welcomeMessage: "הודעת פתיחה ותפריט ראשי",
    botIdentity: "זהות הבוט ומאפייניו",
    coursesInfo: "מה אני מוכר — שירותים/מוצרים/קורסים",
    kidsCourses: "קהל יעד וסיגמנטים מיוחדים",
    conversationFlow: "זרימת ושלבי השיחה",
    writingStyle: "טון ואופן כתיבה",
    faqAnswers: "שאלות פופולריות (FAQ)",
    whatNotToDo: "חוקי ברזל (מה לא לעשות)",
    syllabusLinks: "ברושורים, חומרי מידע וקישורים",
    humanEscalation: "אסקלציה לאנוש (הפניה לנציג)",
    imagesInfo: "תמונות וגלריית מדיה",
    videosInfo: "סרטוני וידאו והדרכה"
  };

  const getCurrentPromptParts = (): Record<string, string> => ({
    welcomeMessage,
    botIdentity,
    coursesInfo,
    kidsCourses,
    conversationFlow,
    writingStyle,
    faqAnswers,
    whatNotToDo,
    syllabusLinks,
    humanEscalation,
    imagesInfo,
    videosInfo
  });

  // Apply one or more prompt part changes atomically in a single state update.
  // (handlePromptPartChange reads its "fresh" values via closures over the individual
  // useState values, so calling it in a loop for several keys at once would have each
  // call see stale values from the others and only the last call's agent update would
  // survive — this recomputes everything from a single merged snapshot instead.)
  const applyPromptPartChanges = (rawChanges: Record<string, string>) => {
    const keys = Object.keys(rawChanges);
    if (keys.length === 0) return;

    const changes: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawChanges)) {
      changes[k] = sanitizeBlockContent(v);
    }

    const merged = {
      welcomeMessage: changes.welcomeMessage ?? welcomeMessage,
      botIdentity: changes.botIdentity ?? botIdentity,
      coursesInfo: changes.coursesInfo ?? coursesInfo,
      kidsCourses: changes.kidsCourses ?? kidsCourses,
      conversationFlow: changes.conversationFlow ?? conversationFlow,
      writingStyle: changes.writingStyle ?? writingStyle,
      faqAnswers: changes.faqAnswers ?? faqAnswers,
      whatNotToDo: changes.whatNotToDo ?? whatNotToDo,
      syllabusLinks: changes.syllabusLinks ?? syllabusLinks,
      humanEscalation: changes.humanEscalation ?? humanEscalation,
      imagesInfo: changes.imagesInfo ?? imagesInfo,
      videosInfo: changes.videosInfo ?? videosInfo
    };

    if (changes.welcomeMessage !== undefined) setWelcomeMessage(merged.welcomeMessage);
    if (changes.botIdentity !== undefined) setBotIdentity(merged.botIdentity);
    if (changes.coursesInfo !== undefined) setCoursesInfo(merged.coursesInfo);
    if (changes.kidsCourses !== undefined) setKidsCourses(merged.kidsCourses);
    if (changes.conversationFlow !== undefined) setConversationFlow(merged.conversationFlow);
    if (changes.writingStyle !== undefined) setWritingStyle(merged.writingStyle);
    if (changes.faqAnswers !== undefined) setFaqAnswers(merged.faqAnswers);
    if (changes.whatNotToDo !== undefined) setWhatNotToDo(merged.whatNotToDo);
    if (changes.syllabusLinks !== undefined) setSyllabusLinks(merged.syllabusLinks);
    if (changes.humanEscalation !== undefined) setHumanEscalation(merged.humanEscalation);
    if (changes.imagesInfo !== undefined) setImagesInfo(merged.imagesInfo);
    if (changes.videosInfo !== undefined) setVideosInfo(merged.videosInfo);

    const compiled = compilePromptFromParts(
      merged.welcomeMessage,
      merged.botIdentity,
      merged.coursesInfo,
      merged.kidsCourses,
      merged.conversationFlow,
      merged.writingStyle,
      merged.faqAnswers,
      merged.whatNotToDo,
      merged.syllabusLinks,
      merged.humanEscalation,
      merged.imagesInfo,
      merged.videosInfo
    );
    setBusinessPrompt(compiled);

    setAgents(prevAgents => prevAgents.map(agent => {
      if (agent.id === activeId) {
        return {
          ...agent,
          ...changes,
          businessPrompt: compiled
        };
      }
      return agent;
    }));
    setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
  };

  // Diagnose a free-text issue/capability request and auto-apply the relevant prompt block changes
  const diagnoseAndFixAgentIssue = async () => {
    if (!issueDescription.trim()) {
      alert("אנא תארו בקצרה מהי הבעיה או היכולת החדשה שתרצו להוסיף לבוט");
      return;
    }

    try {
      setIsDiagnosingIssue(true);
      setFixClarifyingQuestion(null);

      const currentParts = getCurrentPromptParts();

      let data: any = null;
      let usedServerRoute = false;

      // Step 1: Attempt the dedicated diagnose-and-fix endpoint
      try {
        const response = await apiFetch("/api/ai/diagnose-and-fix-agent", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
          },
          body: JSON.stringify({
            issueDescription,
            businessName,
            ownerName,
            ownerPhone,
            parts: currentParts
          })
        });

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const parsed = await response.json();
          if (response.ok && parsed?.success) {
            data = parsed;
            usedServerRoute = true;
          } else if (response.status !== 404 && parsed?.needsClarification) {
            setFixClarifyingQuestion(parsed.clarifyingQuestion || "תוכל/י לתאר את הבקשה בפירוט רב יותר?");
            return;
          } else if (response.status !== 404 && parsed?.error) {
            throw new Error(parsed.error);
          }
        }
      } catch (directApiErr: any) {
        console.warn("[CLIENT] /api/ai/diagnose-and-fix-agent call failed or not yet deployed, engaging smart repair fallback:", directApiErr);
      }

      // Step 2: If the dedicated endpoint succeeded, use its output directly
      if (usedServerRoute && data) {
        if (data.needsClarification) {
          setFixClarifyingQuestion(data.clarifyingQuestion || "תוכל/י לתאר את הבקשה בפירוט רב יותר?");
          return;
        }

        const touchedParts: string[] = data.touchedParts || Object.keys(data.changes || {});
        if (touchedParts.length === 0) {
          alert("ה-AI לא מצא צורך לשנות אף בלוק בהתאם לתיאור. נסו לנסח את הבקשה בצורה שונה או מפורטת יותר.");
          return;
        }

        const snapshot: Record<string, string> = {};
        touchedParts.forEach(key => {
          snapshot[key] = (currentParts as any)[key] || "";
        });
        setPreFixSnapshot(snapshot);
        applyPromptPartChanges(data.changes);

        setLastFixSummary(data.summary || "");
        setLastFixTouchedParts(touchedParts);
        setIssueDescription("");
        return;
      }

      // Step 3: HIGH-INTELLIGENCE SEMANTIC PROMPT SYNTHESIZER
      // Analyzes the business intent, removes complaint chatter, formulates pristine Hebrew rules,
      // and updates the exact required prompt blocks without destroying existing content.
      const synthesized = synthesizePromptFixes(
        issueDescription,
        currentParts,
        businessName,
        ownerName,
        ownerPhone
      );

      const touchedParts = synthesized.touchedParts;
      if (touchedParts.length === 0) {
        alert("לא זוהו שינויים נדרשים עבור התיאור שצוין. נסו לנסח את הבקשה בפירוט רב יותר.");
        return;
      }

      // Snapshot pre-fix values for Undo
      const snapshot: Record<string, string> = {};
      touchedParts.forEach(key => {
        snapshot[key] = (currentParts as any)[key] || "";
      });
      setPreFixSnapshot(snapshot);

      applyPromptPartChanges(synthesized.changes);
      setLastFixSummary(synthesized.summary);
      setLastFixTouchedParts(touchedParts);
      setIssueDescription("");
    } catch (err: any) {
      console.error(err);
      alert(`נכשלנו באבחון ותיקון הבוט: ${err?.message || err}`);
    } finally {
      setIsDiagnosingIssue(false);
    }
  };

  // Re-scan the business's website and update only the knowledge blocks (services, audience, FAQ,
  // links). The changes land in the editor like an AI fix (summary + undo); the user saves them.
  const refreshAgentFromWebsite = async () => {
    const url = websiteRefreshUrl.trim();
    if (!url) {
      alert("אנא הזינו את כתובת האתר של העסק");
      return;
    }
    const targetId = activeId;
    try {
      setIsRefreshingFromWebsite(true);
      setFixClarifyingQuestion(null);
      const currentParts = getCurrentPromptParts();

      const response = await apiFetch("/api/ai/refresh-from-website", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        },
        body: JSON.stringify({ url, businessName, parts: currentParts })
      });
      let data: any = null;
      if ((response.headers.get("content-type") || "").includes("application/json")) {
        data = await response.json();
      }
      if (!data?.success) {
        throw new Error(data?.error || (response.status === 504
          ? "העדכון לקח יותר מדי זמן (504). נסו שוב בעוד רגע."
          : `שגיאת שרת (${response.status})`));
      }

      // Remember the site on the agent, so next time it's one click
      const refreshedAt = new Date().toISOString();
      setAgents(prev => prev.map(a => a.id === targetId ? { ...a, websiteUrl: data.url || url, websiteRefreshedAt: refreshedAt } : a));
      setWebsiteRefreshUrl(data.url || url);
      setDirtyAgents(prev => ({ ...prev, [targetId]: true }));

      const touchedParts: string[] = data.touchedParts || Object.keys(data.changes || {});
      if (touchedParts.length === 0) {
        setLastFixSummary(null);
        setLastFixTouchedParts([]);
        alert(`נסרקו ${data.pageCount || 1} עמודים מהאתר — המידע בבוט כבר תואם לאתר, לא נדרשו שינויים.${data.summary ? `\n\n${data.summary}` : ""}`);
        return;
      }

      const snapshot: Record<string, string> = {};
      touchedParts.forEach(key => {
        snapshot[key] = (currentParts as any)[key] || "";
      });
      setPreFixSnapshot(snapshot);
      applyPromptPartChanges(data.changes);
      setLastFixSummary(data.summary || "");
      setLastFixTouchedParts(touchedParts);
    } catch (err: any) {
      console.error(err);
      alert(`לא הצלחנו לעדכן את הבוט מהאתר: ${err?.message || err}`);
    } finally {
      setIsRefreshingFromWebsite(false);
    }
  };

  // Revert the most recently applied AI fix back to its pre-fix values
  const undoLastFix = () => {
    if (!preFixSnapshot) return;
    applyPromptPartChanges(preFixSnapshot);
    setPreFixSnapshot(null);
    setLastFixSummary(null);
    setLastFixTouchedParts([]);
  };

  // Update current active agent configuration in state & server
  const handleFieldChange = (field: keyof AgentConfig, value: string) => {
    if (field === "ownerName") setOwnerName(value);
    else if (field === "businessName") {
      setBusinessName(value);
      const prevDefault = `${businessName} _ ${agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
      if (!name || name === prevDefault || name === "[שם העסק] _ מכירות" || name === "[שם העסק] _ תמיכה טכנית" || name.trim() === "_ מכירות" || name.trim() === "_ תמיכה טכנית" || name === "סוכן חדש 1 _ מכירות" || name.startsWith("סוכן חדש ")) {
        const newDefault = `${value} _ ${agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
        setName(newDefault);
        setTimeout(() => {
          setAgents(prev => prev.map(a => a.id === activeId ? { ...a, name: newDefault } : a));
        }, 0);
      }
    }
    else if (field === "ownerPhone") setOwnerPhone(value);
    else if (field === "botId") setBotId(value);
    else if (field === "whatsappInstance") setWhatsappInstance(value);
    else if (field === "businessPrompt") setBusinessPrompt(value);
    else if (field === "key") setKey(value);
    else if (field === "sendPulseBotId") setSendPulseBotId(value);
    else if (field === "leadFollowUpDays") setLeadFollowUpDays(value);
    else if (field === "agentEmail") setAgentEmail(value);
    else if (field === "status") setStatus(value);
    else if (field === "name") setName(value);
    else if (field === "agentType") {
      const typedVal = value as "sales" | "support";
      setAgentType(typedVal);
      const prevDefault = `${businessName} _ ${agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
      if (!name || name === prevDefault || name === "[שם העסק] _ מכירות" || name === "[שם העסק] _ תמיכה טכנית" || name.trim() === "_ מכירות" || name.trim() === "_ תמיכה טכנית" || name === "סוכן חדש 1 _ מכירות" || name.startsWith("סוכן חדש ")) {
        const newDefault = `${businessName} _ ${typedVal === "support" ? "תמיכה טכנית" : "מכירות"}`;
        setName(newDefault);
        setTimeout(() => {
          setAgents(prev => prev.map(a => a.id === activeId ? { ...a, name: newDefault, agentType: typedVal } : a));
        }, 0);
      }
    }

    let updatedAgentToSync: AgentConfig | undefined;
    let otherDeactivatedAgents: AgentConfig[] = [];

    const updated = agents.map(agent => {
      if (agent.id === activeId) {
        let u = { ...agent, [field]: value };
        if (field === "businessName") {
          const prevDefault = `${agent.businessName} _ ${agent.agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
          if (!agent.name || agent.name === prevDefault || agent.name === "[שם העסק] _ מכירות" || agent.name === "[שם העסק] _ תמיכה טכנית" || agent.name.trim() === "_ מכירות" || agent.name.trim() === "_ תמיכה טכנית" || agent.name === "סוכן חדש 1 _ מכירות" || agent.name.startsWith("סוכן חדש ")) {
            u.name = `${value} _ ${agent.agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
          }
        } else if (field === "agentType") {
          const prevDefault = `${agent.businessName} _ ${agent.agentType === "support" ? "תמיכה טכנית" : "מכירות"}`;
          if (!agent.name || agent.name === prevDefault || agent.name === "[שם העסק] _ מכירות" || agent.name === "[שם העסק] _ תמיכה טכנית" || agent.name.trim() === "_ מכירות" || agent.name.trim() === "_ תמיכה טכנית" || agent.name === "סוכן חדש 1 _ מכירות" || agent.name.startsWith("סוכן חדש ")) {
            u.name = `${agent.businessName} _ ${value === "support" ? "תמיכה טכנית" : "מכירות"}`;
          }
        }
        updatedAgentToSync = u;
        return u;
      }
      return agent;
    });

    const { updatedList } = (() => {
      const targetAgent = updated.find(a => a.id === activeId);
      // Only turning a bot on can turn another one off, and only one that answers on the same
      // WhatsApp number (any other field change leaves the other bots alone)
      if (field !== "status" || value !== "Active" || !targetAgent || targetAgent.status !== "Active" || !whatsappNumberOf(targetAgent)) {
        return { updatedList: updated };
      }
      const otherDeact: AgentConfig[] = [];
      const resList = updated.map(agent => {
        if (agent.id !== activeId && sameWhatsappNumber(agent, targetAgent) && agent.status === "Active") {
          const deact = { ...agent, status: "Not Active" };
          otherDeact.push(deact);
          return deact;
        }
        return agent;
      });
      otherDeactivatedAgents = otherDeact;
      return { updatedList: resList };
    })();

    setAgents(updatedList);
    setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
    saveAgentsToServer(updatedList, sessionToken, true); // Debounced auto-save so user never loses progress!

    const finalTarget = updatedList.find(a => a.id === activeId);

    // If change is status or whatsappInstance, sync immediately so webhook responds to toggle
    if ((field === "status" || field === "whatsappInstance") && finalTarget) {
      handleSyncToWebhook(finalTarget, false);
    }

    // Sync any other deactivated agents immediately so the backend database reflects the change
    for (const deact of otherDeactivatedAgents) {
      handleSyncToWebhook(deact, false);
    }
  };

  // Add a new agent profile
  const createNewAgent = () => {
    if (sessionUser?.email !== "haim.bar@gmail.com" && agents.length >= 1) {
      alert("פעולה זו מורשית למנהל המערכת הראשי בלבד (super user), או לבעל עסק שטרם יצר סוכן ראשון (מוגבל לסוכן אחד בלבד).");
      return;
    }
    const newId = "agent_" + Date.now();
    const newAgent: AgentConfig = {
      id: newId,
      ownerName: "",
      businessName: "סוכן חדש " + (agents.length + 1),
      ownerPhone: "",
      botId: "bot_" + Math.floor(Math.random() * 90000 + 10000),
      whatsappInstance: "Generic Bot",
      businessPrompt: promptTemplates[0].content
        .replace(/{BusinessName}/g, "העסק שלי")
        .replace(/{OwnerName}/g, "בעל העסק")
        .replace(/{OwnerPhone}/g, "050-1234567")
        .replace(/{BotId}/g, "Generic"),
      key: "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
      leadFollowUpDays: "3",
      agentEmail: sessionUser?.email || "haim.bar@gmail.com",
      status: "Not Active",
    };

    const updated = [...agents, newAgent];
    setAgents(updated);
    setActiveId(newId);
    loadAgentToForm(newAgent);
    saveAgentsToServer(updated);
  };

  // Trigger deleting an agent profile - validates access and opens confirmation modal
  const triggerDeleteAgent = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const agentToDel = agents.find(a => a.id === id);
    if (!agentToDel) return;

    const isSuperUser = sessionUser?.email === "haim.bar@gmail.com";
    const isInactive = !agentToDel.lastSyncedAt;

    if (!isSuperUser && !isInactive) {
      alert("מחיקה של סוכן פעיל מורשית למנהל המערכת הראשי בלבד (super user).");
      return;
    }

    if (agents.length <= 1) {
      alert("חייב להישאר לפחות סוכן אחד במערכת.");
      return;
    }

    setAgentIdToDelete(id);
    setDeleteConfirmInput("");
  };

  // Perform actual deletion after typing verification
  const executeDeleteAgent = () => {
    if (!agentIdToDelete) return;
    const agentToDel = agents.find(a => a.id === agentIdToDelete);
    if (!agentToDel) {
      setAgentIdToDelete(null);
      return;
    }

    const expectedText = "מחק " + (agentToDel.businessName || "סוכן");
    if (deleteConfirmInput.trim() !== expectedText) {
      alert(`על מנת למחוק, אנא הקלד את צמד המילים המדויק: "${expectedText}"`);
      return;
    }

    const updated = agents.filter(agent => agent.id !== agentIdToDelete);
    setAgents(updated);
    saveAgentsToServer(updated);
    
    if (activeId === agentIdToDelete) {
      const nextActive = updated[0];
      setActiveId(nextActive.id);
      loadAgentToForm(nextActive);
    }

    setAgentIdToDelete(null);
    setDeleteConfirmInput("");
  };

  // Super user cleanup: delete the agents ticked in bulk-delete mode
  const toggleBulkSelected = (id: string) => {
    setBulkSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const exitBulkDeleteMode = () => {
    setBulkDeleteMode(false);
    setBulkSelectedIds([]);
  };

  const executeBulkDelete = () => {
    const toDelete = agents.filter(a => bulkSelectedIds.includes(a.id));
    if (toDelete.length === 0) return;
    if (toDelete.length >= agents.length) {
      alert("חייב להישאר לפחות סוכן אחד במערכת.");
      return;
    }
    const names = toDelete.map(a => `• ${a.businessName || a.name || a.botId}`).join("\n");
    if (!window.confirm(`יימחקו ${toDelete.length} סוכנים:\n\n${names}\n\nלא ניתן לבטל. להמשיך?`)) return;
    const updated = agents.filter(a => !bulkSelectedIds.includes(a.id));
    setAgents(updated);
    saveAgentsToServer(updated);
    if (bulkSelectedIds.includes(activeId)) {
      setActiveId(updated[0].id);
      loadAgentToForm(updated[0]);
    }
    exitBulkDeleteMode();
  };

  // Leaving "🤖 הבוט החכם" with unsaved changes asks first (leaving drops them)
  const leaveSmartBotOk = () =>
    !smartBotHasUnsaved() || window.confirm("יש שינויים בבוט החכם שלא נשמרו. לצאת בלי לשמור?\n\n(לשמירה: ביטול, ואז \"שמור שינויים 💾\")");

  // Switch between agents
  const selectAgent = (id: string) => {
    const selected = agents.find(agent => agent.id === id);
    if (selected && id !== activeId && !leaveSmartBotOk()) return;
    if (selected) {
      setActiveId(id);
      loadAgentToForm(selected);
    }
  };

  // Apply a template to the workspace prompt
  const applyTemplate = (template: PromptTemplate) => {
    const resolvedContent = template.content
      .replace(/{BusinessName}/g, businessName || "[שם העסק]")
      .replace(/{OwnerName}/g, ownerName || "[שם בעל העסק]")
      .replace(/{OwnerPhone}/g, ownerPhone || "[טלפון בעל העסק]")
      .replace(/{BotId}/g, botId || "[Bot ID]");

    const pseudoAgent: AgentConfig = {
      id: activeId,
      ownerName,
      businessName,
      ownerPhone,
      botId,
      whatsappInstance,
      businessPrompt: resolvedContent,
      key
    };

    const parts = getOrExtractBypassParts(pseudoAgent);
    setBotIdentity(parts.botIdentity);
    setCoursesInfo(parts.coursesInfo);
    setKidsCourses(parts.kidsCourses);
    setConversationFlow(parts.conversationFlow);
    setWritingStyle(parts.writingStyle);
    setFaqAnswers(parts.faqAnswers);
    setWhatNotToDo(parts.whatNotToDo);
    setSyllabusLinks(parts.syllabusLinks);
    setHumanEscalation(parts.humanEscalation);

    setBusinessPrompt(resolvedContent);

    const updated = agents.map(agent => {
      if (agent.id === activeId) {
        return {
          ...agent,
          businessPrompt: resolvedContent,
          botIdentity: parts.botIdentity,
          coursesInfo: parts.coursesInfo,
          kidsCourses: parts.kidsCourses,
          conversationFlow: parts.conversationFlow,
          writingStyle: parts.writingStyle,
          faqAnswers: parts.faqAnswers,
          whatNotToDo: parts.whatNotToDo,
          syllabusLinks: parts.syllabusLinks,
          humanEscalation: parts.humanEscalation
        };
      }
      return agent;
    });
    setAgents(updated);
    saveAgentsToServer(updated);
    setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
  };

  // Every match of the search text in the prompt blocks, in block order (case-insensitive)
  const promptBlockValues: { key: string; value: string }[] = [
    { key: "welcomeMessage", value: welcomeMessage },
    { key: "botIdentity", value: botIdentity },
    { key: "coursesInfo", value: coursesInfo },
    { key: "kidsCourses", value: kidsCourses },
    { key: "conversationFlow", value: conversationFlow },
    { key: "writingStyle", value: writingStyle },
    { key: "faqAnswers", value: faqAnswers },
    { key: "whatNotToDo", value: whatNotToDo },
    { key: "syllabusLinks", value: syllabusLinks },
    { key: "humanEscalation", value: humanEscalation },
    { key: "imagesInfo", value: imagesInfo },
    { key: "videosInfo", value: videosInfo }
  ];
  const promptSearchMatches: { key: string; index: number }[] = [];
  const promptSearchQuery = promptSearch.trim().toLowerCase();
  if (promptSearchQuery) {
    for (const block of promptBlockValues) {
      const text = (block.value || "").toLowerCase();
      let i = text.indexOf(promptSearchQuery);
      while (i !== -1) {
        promptSearchMatches.push({ key: block.key, index: i });
        i = text.indexOf(promptSearchQuery, i + promptSearchQuery.length);
      }
    }
  }

  // Jump to a match: open its block and select the found text in the editor
  const goToPromptSearchMatch = (pos: number) => {
    if (promptSearchMatches.length === 0) return;
    const n = promptSearchMatches.length;
    const wrapped = ((pos % n) + n) % n;
    const match = promptSearchMatches[wrapped];
    setPromptSearchPos(wrapped);
    setActiveModalTab(match.key);
    setMobileWorkspaceTab("editor");
    const len = promptSearchQuery.length;
    setTimeout(() => {
      const el = document.getElementById(`modal-prompt-area-${match.key}`) as HTMLTextAreaElement | null;
      if (!el) return;
      const details = el.closest("details");
      if (details) details.open = true;
      el.focus();
      el.setSelectionRange(match.index, match.index + len);
      // Blur and refocus so the browser scrolls the selection into view
      el.blur();
      el.focus();
      el.scrollIntoView({ block: "nearest" });
    }, 60);
  };

  // Copy the full compiled prompt (all 12 blocks) to the clipboard
  const copyFullPrompt = async () => {
    const full = compilePromptFromParts(
      welcomeMessage, botIdentity, coursesInfo, kidsCourses, conversationFlow, writingStyle,
      faqAnswers, whatNotToDo, syllabusLinks, humanEscalation, imagesInfo, videosInfo
    );
    try {
      await navigator.clipboard.writeText(full);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = full;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setFullPromptCopied(true);
    setTimeout(() => setFullPromptCopied(false), 2000);
  };

  // Helper to insert markdown syntax at cursor position
  const insertMarkdown = (syntaxStart: string, syntaxEnd = "") => {
    const textarea = promptTextareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = businessPrompt;
    
    const selectedText = text.substring(start, end);
    const replacement = syntaxStart + selectedText + syntaxEnd;
    
    const newText = text.substring(0, start) + replacement + text.substring(end);
    
    handleFieldChange("businessPrompt", newText);
    
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + syntaxStart.length, start + syntaxStart.length + selectedText.length);
    }, 50);
  };

  // Helper to insert markdown syntax at cursor position for full-screen prompt builder sections
  const insertMarkdownIntoElement = (textarea: HTMLTextAreaElement, syntaxStart: string, syntaxEnd = "", partKey: string, currentValue: string) => {
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    
    const selectedText = currentValue.substring(start, end);
    const replacement = syntaxStart + selectedText + syntaxEnd;
    
    const newText = currentValue.substring(0, start) + replacement + currentValue.substring(end);
    
    handlePromptPartChange(partKey as any, newText);
    
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + syntaxStart.length, start + syntaxStart.length + selectedText.length);
    }, 50);
  };

  // Save the custom webhook url
  const handleSaveWebhookUrl = (value: string) => {
    setWebhookUrl(value);
    localStorage.setItem("n8n_webhook_url", value);
  };

  // Reset to default webhook
  const resetWebhookUrl = () => {
    handleSaveWebhookUrl(DEFAULT_WEBHOOK_URL);
  };

  // Duplicate current agent
  // Duplicate a bot (Haim, 2026-11-09 — a branch: the same bot, its own business's CRM / calendar /
  // number). Done by the server (/api/agents/:id/duplicate): the copy gets the knowledge, the Q&A,
  // booking hours and lessons, but not the source's WhatsApp connection, switches or n8n sync — the
  // browser's old copy carried the number along, so two bots answered it (and a copy moved to another
  // business wrote the source's number into that business's keys).
  const duplicateAgent = async () => {
    const current = agents.find(agent => agent.id === activeId);
    if (!current) return;
    if (!isPlatformAdminUser) {
      alert("שכפול בוט מורשה למנהל המערכת בלבד.");
      return;
    }
    setDupSource(current);
    setDupName(`${current.businessName || "בוט"} (העתק)`);
    setDupTenant(current.tenantId != null ? String(current.tenantId) : "");
    setDupTargets(current.tenantId != null ? [{ id: String(current.tenantId), name: listBusiness?.id === String(current.tenantId) ? listBusiness.name : `עסק ${current.tenantId}` }] : []);
    setDupError("");
    setDupDone(null);
    try {
      const res = await apiFetch("/api/agents/duplicate-targets", { headers: { "Authorization": `Bearer ${sessionToken}` } });
      const data: any = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.targets)) setDupTargets(data.targets);
    } catch {
      /* the source's business stays the only choice */
    }
  };

  const executeDuplicateAgent = async () => {
    if (!dupSource || dupBusy) return;
    setDupBusy(true);
    setDupError("");
    try {
      // A save still waiting would send the list without the copy and delete it — send it first
      if (globalSaveTimeoutId) {
        clearTimeout(globalSaveTimeoutId);
        globalSaveTimeoutId = null;
        const err = await saveAgentsToServer(agents, sessionToken, false);
        if (err) {
          setDupError(`קודם צריך לשמור את השינויים האחרונים, והשמירה נכשלה: ${err}`);
          return;
        }
      }
      const res = await apiFetch(`/api/agents/${encodeURIComponent(dupSource.id)}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${sessionToken}` },
        body: JSON.stringify({ tenantId: dupTenant || null, businessName: dupName.trim() }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.agent) {
        setDupError(data.message || `השכפול נכשל (שגיאת שרת ${res.status})`);
        return;
      }
      const copy: AgentConfig = data.agent;
      const tenantName = dupTargets.find(t => t.id === dupTenant)?.name || (dupTenant ? `עסק ${dupTenant}` : "ללא עסק");
      // The list on the screen must hold the copy before anything is saved again
      const inList = !listBusiness || showAllBusinesses || String(copy.tenantId ?? "") === listBusiness.id;
      await fetchAgentsFromServer(sessionToken);
      if (inList) {
        setActiveId(copy.id);
        loadAgentToForm(copy);
      }
      const c = data.copied || {};
      const parts = [
        "כל חלקי השכל (הפרומפט)",
        c.qa ? `${c.qa} שאלות ותשובות` : "",
        c.booking ? "שעות לקביעת תורים" : "",
        c.lessons ? `${c.lessons} לקחים` : "",
      ].filter(Boolean);
      setDupDone({
        name: copy.businessName,
        tenantName,
        inList,
        text: data.warning || `הועתקו: ${parts.join(", ")}.`,
      });
    } catch {
      setDupError("השכפול נכשל — אין חיבור לשרת");
    } finally {
      setDupBusy(false);
    }
  };

  // Toggle active / not active status for an agent (one active bot per WhatsApp number)
  const toggleAgentStatus = (targetId: string) => {
    let updatedAgentToSync: AgentConfig | undefined;
    let otherDeactivatedAgents: AgentConfig[] = [];

    const currentAgent = agents.find(a => a.id === targetId);
    if (!currentAgent) return;

    const oldStatus = currentAgent.status || "Not Active";
    const newStatus = oldStatus === "Active" ? "Not Active" : "Active";

    const updated = agents.map(agent => {
      if (agent.id === targetId) {
        const u = { ...agent, status: newStatus };
        updatedAgentToSync = u;
        return u;
      } else {
        // Only one active bot per real WhatsApp number (phoneNumberId)
        if (newStatus === "Active" && sameWhatsappNumber(agent, currentAgent) && agent.status === "Active") {
          const deact = { ...agent, status: "Not Active" };
          otherDeactivatedAgents.push(deact);
          return deact;
        }
        return agent;
      }
    });

    setAgents(updated);
    saveAgentsToServer(updated, sessionToken, false);

    if (targetId === activeId) {
      setStatus(newStatus);
    }

    if (updatedAgentToSync) {
      handleSyncToWebhook(updatedAgentToSync, false);
    }

    for (const deact of otherDeactivatedAgents) {
      handleSyncToWebhook(deact, false);
    }
  };

  // Log out of session
  const logout = async () => {
    try {
      await apiFetch("/api/auth/logout", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${sessionToken || localStorage.getItem("cyber_session_token")}`
        }
      });
    } catch (e) {
      console.error("Logout request failed:", e);
    }
    localStorage.setItem("has_logged_out", "true");
    localStorage.removeItem("cyber_session_token");
    setSessionToken("");
    setSessionUser(null);
    setIsAuthenticated(false);
  };

  // Synchronize to n8n Webhook (POST Proxy)
  const handleSyncToWebhook = async (agentOverride?: AgentConfig, isNewBot?: boolean) => {
    setIsSyncing(true);
    setSyncStatus("idle");
    setSyncMessage("");
    
    // Resolve states or overrides
    const targetId = agentOverride ? agentOverride.id : activeId;
    const activeAgent = agents.find(a => a.id === targetId);
    
    // Explicitly check if we are dealing with a new bot.
    // If isNewBot is defined, use it. Otherwise, look at whether the agent has a lastSyncedAt timestamp yet.
    // If there is no lastSyncedAt timestamp, it's a first-time sync for a new bot.
    const resolvedIsNewBot = isNewBot !== undefined 
      ? isNewBot 
      : (activeAgent ? !activeAgent.lastSyncedAt : true);

    const currentOwnerName = agentOverride ? agentOverride.ownerName : ownerName;
    const currentBusinessName = agentOverride ? agentOverride.businessName : businessName;
    const currentOwnerPhone = agentOverride ? agentOverride.ownerPhone : ownerPhone;
    const currentBotId = agentOverride ? agentOverride.botId : botId;
    const currentWhatsappInstance = agentOverride ? agentOverride.whatsappInstance : whatsappInstance;
    
    const currentWelcomeMessage = agentOverride ? agentOverride.welcomeMessage : welcomeMessage;
    const currentBotIdentity = agentOverride ? agentOverride.botIdentity : botIdentity;
    const currentCoursesInfo = agentOverride ? agentOverride.coursesInfo : coursesInfo;
    const currentKidsCourses = agentOverride ? agentOverride.kidsCourses : kidsCourses;
    const currentConversationFlow = agentOverride ? agentOverride.conversationFlow : conversationFlow;
    const currentWritingStyle = agentOverride ? agentOverride.writingStyle : writingStyle;
    const currentFaqAnswers = agentOverride ? agentOverride.faqAnswers : faqAnswers;
    const currentWhatNotToDo = agentOverride ? agentOverride.whatNotToDo : whatNotToDo;
    const currentSyllabusLinks = agentOverride ? agentOverride.syllabusLinks : syllabusLinks;
    const currentHumanEscalation = agentOverride ? agentOverride.humanEscalation : humanEscalation;
    const currentImagesInfo = agentOverride ? agentOverride.imagesInfo : imagesInfo;
    const currentVideosInfo = agentOverride ? agentOverride.videosInfo : videosInfo;
    
    // Compile dynamic unified businessPrompt if override is active, else use current state
    const currentBusinessPrompt = agentOverride 
      ? compilePromptFromParts(
          agentOverride.welcomeMessage || "",
          agentOverride.botIdentity || "",
          agentOverride.coursesInfo || "",
          agentOverride.kidsCourses || "",
          agentOverride.conversationFlow || "",
          agentOverride.writingStyle || "",
          agentOverride.faqAnswers || "",
          agentOverride.whatNotToDo || "",
          agentOverride.syllabusLinks || "",
          agentOverride.humanEscalation || "",
          agentOverride.imagesInfo || "",
          agentOverride.videosInfo || ""
        )
      : businessPrompt;

    const currentName = agentOverride 
      ? (agentOverride.name || `${currentBusinessName} _ ${agentOverride.agentType === "support" ? "תמיכה טכנית" : "מכירות"}`) 
      : (name || `${currentBusinessName} _ ${agentType === "support" ? "תמיכה טכנית" : "מכירות"}`);
    const currentAgentType = agentOverride 
      ? (agentOverride.agentType || "sales") 
      : agentType;
    
    const currentStatus = agentOverride ? (agentOverride.status || "Active") : (status || "Active");
    const currentKey = agentOverride ? (agentOverride.key || "") : (key || "");
    const currentLeadFollowUpDays = agentOverride ? (agentOverride.leadFollowUpDays || "") : (leadFollowUpDays || "");
    const currentAgentEmail = agentOverride ? (agentOverride.agentEmail || "") : (agentEmail || sessionUser?.email || "");
    const currentSendPulseBotId = agentOverride ? (agentOverride.sendPulseBotId || "") : (sendPulseBotId || "");
    
    const payload = {
      "Name": currentName,
      "Type": currentAgentType === "support" ? "תמיכה טכנית" : "מכירות",
      "Status": currentStatus,
      "Owner Name": currentOwnerName,
      "Business Name": currentBusinessName,
      "Owner Phone": currentOwnerPhone,
      "Bot ID": currentBotId,
      "WhatsApp Instance Name": currentWhatsappInstance,
      "Key": currentKey,
      "Welcome Message": currentWelcomeMessage,
      "הודעת פתיחה": currentWelcomeMessage,
      "FirstMessage": currentWelcomeMessage,
      "firstMessage": currentWelcomeMessage,
      "First Message": currentWelcomeMessage,
      "first_message": currentWelcomeMessage,
      "welcomeMessage": currentWelcomeMessage,
      "Bot Identity": currentBotIdentity,
      "Sale Products ": currentCoursesInfo,
      "Conversation Flow": currentConversationFlow,
      "Tone": currentWritingStyle,
      "FAQ": currentFaqAnswers,
      "Not allowed ": currentWhatNotToDo,
      "Broshures Links": currentSyllabusLinks,
      "Escalation To Human ": currentHumanEscalation,
      "Audience ": currentKidsCourses,
      "Services ": currentKidsCourses,
      "Days to Flow up": currentLeadFollowUpDays,
      "email": currentAgentEmail,
      "Pics": currentImagesInfo,
      "Video": currentVideosInfo,
      "SendPulse Bot ID": currentSendPulseBotId,

      // Unified Prompt / Full System Prompt fields (שכל / הנחיות / Prompt)
      "Prompt": currentBusinessPrompt,
      "prompt": currentBusinessPrompt,
      "businessPrompt": currentBusinessPrompt,
      "Business Prompt": currentBusinessPrompt,
      "systemPrompt": currentBusinessPrompt,
      "System Prompt": currentBusinessPrompt,
      "הנחיות": currentBusinessPrompt,
      "שכל": currentBusinessPrompt,

      // Metadata properties & event parameters (kept for n8n workflow logic)
      event: resolvedIsNewBot ? "create_bot" : "update_bot",
      eventType: resolvedIsNewBot ? "CREATE_BOT" : "UPDATE_BOT",
      isNewBot: resolvedIsNewBot,
      timestamp: new Date().toISOString(),
      source: "עסק חכם - סוכנים דיגיטליים",
      systemId: "ais-agent-configurator",

      // Webhook URL option to bypass hardcoding
      webhookUrl: webhookUrl || undefined
    };

    let syncSuccess = false;
    let syncErrorMessage = "";
    let framesStatus: AgentConfig["framesStatus"] | undefined;
    let syncedImagesInfo: string | undefined; // the media section with the portal's frames, as the server stored it

    // -------------------------------------------------------------
    // Tier 1: Try Server Backend Proxy (/api/sync)
    // -------------------------------------------------------------
    try {
      console.log(`[CLIENT] [Tier 1] Posting sync payload to /api/sync proxy...`);
      const response = await apiFetch("/api/sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken}`
        },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        const data = await response.json();
        if (data.success) {
          syncSuccess = true;
          if (data.framesStatus) framesStatus = data.framesStatus;
          if (typeof data.imagesInfo === "string") syncedImagesInfo = data.imagesInfo;
          console.log(`[CLIENT] [Tier 1] Webhook sync succeeded via backend proxy.`);
        } else {
          syncErrorMessage = data.error || "נכשל בסנכרון הנתונים";
        }
      } else {
        const errJson = await response.json().catch(() => null);
        syncErrorMessage = (errJson && errJson.error) ? errJson.error : `שגיאת שרת: HTTP ${response.status}`;
      }
    } catch (tier1Err: any) {
      console.warn("[CLIENT] Tier 1 /api/sync failed, attempting Tier 2 direct fetch:", tier1Err);
      syncErrorMessage = tier1Err?.message || String(tier1Err);
    }

    // -------------------------------------------------------------
    // Tier 2: Direct Webhook POST fallback (Matches client-to-webhook pattern)
    // -------------------------------------------------------------
    if (!syncSuccess) {
      try {
        const targetWebhookUrl = (webhookUrl && webhookUrl.trim().length > 5) ? webhookUrl.trim() : DEFAULT_POST_WEBHOOK_URL;
        const directPostUrl = `${targetWebhookUrl}${targetWebhookUrl.includes("?") ? "&" : "?"}botId=${encodeURIComponent(currentBotId || "*")}`;
        console.log(`[CLIENT] [Tier 2 Fallback] Syncing directly to Webhook: "${directPostUrl}"`);
        const directResponse = await fetch(directPostUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json, text/plain, */*"
          },
          body: JSON.stringify(payload)
        });

        if (directResponse.ok) {
          syncSuccess = true;
          console.log(`[CLIENT] [Tier 2] Direct Webhook sync succeeded!`);
        } else {
          const directText = await directResponse.text().catch(() => "");
          console.warn(`[CLIENT] [Tier 2] Direct Webhook returned HTTP ${directResponse.status}: ${directText}`);
        }
      } catch (tier2Err: any) {
        console.warn("[CLIENT] Tier 2 direct webhook failed:", tier2Err);
      }
    }

    // Final outcome handling
    if (syncSuccess) {
      setSyncStatus("success");
      setSyncMessage("השמירה והסנכרון בוצעו בהצלחה! 🚀");

      const nowStr = new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) + " - " + new Date().toLocaleDateString('he-IL');
      const targetId = agentOverride ? agentOverride.id : activeId;

      setAgents(prevAgents => {
        const freshUpdated = prevAgents.map(agent => {
          if (agent.id === targetId) {
            return {
              ...agent,
              lastSyncedAt: nowStr,
              ...(framesStatus ? { framesStatus } : {}),
              ...(syncedImagesInfo !== undefined ? { imagesInfo: syncedImagesInfo } : {}),
            };
          }
          return agent;
        });
        saveAgentsToServer(freshUpdated, sessionToken, false);
        return freshUpdated;
      });
      setDirtyAgents(prev => ({ ...prev, [targetId]: false }));
      if (syncedImagesInfo !== undefined && targetId === activeId) {
        setImagesInfo(syncedImagesInfo);
        setBusinessPrompt(compilePromptFromParts(
          welcomeMessage, botIdentity, coursesInfo, kidsCourses, conversationFlow, writingStyle,
          faqAnswers, whatNotToDo, syllabusLinks, humanEscalation, syncedImagesInfo, videosInfo
        ));
      }
    } else {
      setSyncStatus("error");
      setSyncMessage(syncErrorMessage || "נכשל בסנכרון השכל וההגדרות מול ה-Webhook");
    }

    setIsSyncing(false);
  };

  // Manual save click handler for prompt editor
  const handleManualSavePrompt = async (closeAfter = false) => {
    setIsSavingPrompt(true);
    try {
      if (globalSaveTimeoutId) {
        clearTimeout(globalSaveTimeoutId);
      }

      // 1. Compile fresh prompt from individual sections state
      const freshCompiledPrompt = compilePromptFromParts(
        welcomeMessage,
        botIdentity,
        coursesInfo,
        kidsCourses,
        conversationFlow,
        writingStyle,
        faqAnswers,
        whatNotToDo,
        syllabusLinks,
        humanEscalation,
        imagesInfo,
        videosInfo
      );
      setBusinessPrompt(freshCompiledPrompt);

      // 2. Prepare fully up-to-date agent configuration object
      const currentTargetAgent = agents.find(a => a.id === activeId);
      const updatedAgent: AgentConfig = {
        ...(currentTargetAgent || {} as AgentConfig),
        id: activeId,
        name: name || `${businessName || "סוכן"} _ ${agentType === "support" ? "תמיכה טכנית" : "מכירות"}`,
        agentType: agentType || "sales",
        ownerName,
        businessName,
        ownerPhone,
        botId,
        whatsappInstance,
        sendPulseBotId,
        key,
        leadFollowUpDays,
        agentEmail: agentEmail || sessionUser?.email || "",
        status: status || "Active",
        welcomeMessage,
        botIdentity,
        coursesInfo,
        kidsCourses,
        conversationFlow,
        writingStyle,
        faqAnswers,
        whatNotToDo,
        syllabusLinks,
        humanEscalation,
        imagesInfo,
        videosInfo,
        businessPrompt: freshCompiledPrompt
      };

      const updatedList = agents.map(agent => {
        if (agent.id === activeId) {
          return updatedAgent;
        }
        return agent;
      });

      setAgents(updatedList);

      // 3. Immediately persist updated agents list to server API — and say so if it didn't keep it
      const saveError = await saveAgentsToServer(updatedList, sessionToken, false);
      if (saveError) {
        alert(`⚠️ השינויים לא נשמרו: ${saveError}\n\nהטקסט שכתבתם עדיין כאן — לחצו "שמור" שוב.`);
        return;
      }
      setPromptBuilderBackup(updatedAgent);
      setDirtyAgents(prev => ({ ...prev, [activeId]: false }));

      // 4. Trigger webhook synchronization using the updated agent override
      await handleSyncToWebhook(updatedAgent, false);

      // 5. Show toast notification and conditionally close modal
      setShowSaveToast(true);
      if (closeAfter) {
        setTimeout(() => {
          setShowSaveToast(false);
          setShowPromptBuilder(false);
        }, 650);
      } else {
        setTimeout(() => {
          setShowSaveToast(false);
        }, 3000);
      }
    } catch (err: any) {
      console.error("Error in handleManualSavePrompt:", err);
      alert(`שגיאה בשמירת הנתונים: ${err.message || String(err)}`);
    } finally {
      setIsSavingPrompt(false);
    }
  };

  // Cancel edits and close the prompt builder
  const handleCancelPromptChanges = async () => {
    if (globalSaveTimeoutId) {
      clearTimeout(globalSaveTimeoutId);
    }
    if (promptBuilderBackup) {
      // Revert back to the backup's agents array values
      const restored = agents.map(agent => {
        if (agent.id === promptBuilderBackup.id) {
          return promptBuilderBackup;
        }
        return agent;
      });
      setAgents(restored);

      // Load the restored values back to form states
      loadAgentToForm(promptBuilderBackup);

      // Persist restored array back to the server immediately
      await saveAgentsToServer(restored, sessionToken, false);

      // Reset dirty state to false
      setDirtyAgents(prev => ({ ...prev, [promptBuilderBackup.id]: false }));
    }
    setShowPromptBuilder(false);
  };

  // Pull configurations FROM n8n Webhook GET URL and update local fields (Multi-Tier Resilient Pipeline)
  const handlePullConfigFromN8n = async () => {
    setIsSyncing(true);
    setSyncStatus("idle");
    setSyncMessage("");
    
    try {
      const fetchUrl = (webhookUrl && webhookUrl !== DEFAULT_POST_WEBHOOK_URL) ? webhookUrl : DEFAULT_GET_WEBHOOK_URL;
      console.log("[CLIENT] Pulling live settings from n8n GET endpoint proxy with URL:", fetchUrl, "for Bot ID:", botId);
      
      let fetchedRawData: any = null;

      // Tier 1: Try backend proxy /api/fetch-config
      try {
        const res = await apiFetch(`/api/fetch-config?url=${encodeURIComponent(fetchUrl)}&botId=${encodeURIComponent(botId)}`, {
          headers: {
            "Authorization": `Bearer ${sessionToken}`
          }
        });
        if (res.ok) {
          const result = await res.json();
          if (result.success && result.data) {
            fetchedRawData = result.data;
          }
        }
      } catch (tier1Err) {
        console.warn("[CLIENT] Tier 1 proxy fetch-config failed, falling back to direct GET:", tier1Err);
      }

      // Tier 2: Direct Webhook GET fallback (same pattern as chats)
      if (!fetchedRawData) {
        try {
          const directGetUrl = `${fetchUrl}${fetchUrl.includes("?") ? "&" : "?"}botId=${encodeURIComponent(botId || "*")}`;
          console.log(`[CLIENT] [Tier 2 Fallback] Fetching config directly from Webhook: "${directGetUrl}"`);
          const directRes = await fetch(directGetUrl, { method: "GET" });
          if (directRes.ok) {
            fetchedRawData = await directRes.json();
          }
        } catch (tier2Err) {
          console.warn("[CLIENT] Tier 2 direct GET failed:", tier2Err);
        }
      }

      if (fetchedRawData) {
        let raw = fetchedRawData;
        
        // If n8n returns an array, unpack the first element
        if (Array.isArray(raw)) {
          // If multiple, try to find matching botId
          const matched = raw.find((item: any) => {
            const itemBotId = String(item.botId || item["Bot ID"] || item.id || "").trim();
            return itemBotId === String(botId).trim();
          });
          raw = matched || raw[0] || {};
        }
        
        // Smart keys parser (supports English, Hebrew, space variations, and safely handles numbers)
        const getVal = (keys: string[]): string => {
          for (const k of keys) {
            if (raw[k] !== undefined && raw[k] !== null) {
              return String(raw[k]).trim();
            }
          }
          return "";
        };

        const pulledOwnerName = getVal(["ownerName", "שם בעל העסק", "Owner Name"]);
        const pulledBusinessName = getVal(["businessName", "שם העסק", "Business Name"]);
        const pulledOwnerPhone = getVal(["ownerPhone", "טלפון בעל העסק", "Owne Phone", "Owner Phone"]);
        const pulledBotId = getVal(["botId", "Bot ID"]);
        const pulledAgentTypeRaw = getVal(["agentType", "סוג", "סוג הבוט", "Type"]);
        const pulledAgentType: "sales" | "support" = (pulledAgentTypeRaw.includes("תמיכה") || pulledAgentTypeRaw.toLowerCase().includes("support")) ? "support" : "sales";
        const pulledNameRaw = getVal(["name", "שם", "שם הבוט", "Name"]);
        const pulledName = pulledNameRaw || (pulledBusinessName ? `${pulledBusinessName} _ ${pulledAgentType === "support" ? "תמיכה טכנית" : "מכירות"}` : "");
        const pulledWhatsappInstance = getVal([
          "whatsappInstance", 
          "שם ואטסאפ instance", 
          "שם ואטסאפ instance ", 
          "שם וואטסאפ instance", 
          "שם וואטסאפ instance ",
          "WhatsApp Instance Name"
        ]);
        const pulledBusinessPrompt = getVal([
          "businessPrompt",
          "Business Prompt",
          "Prompt",
          "prompt",
          "systemPrompt",
          "System Prompt",
          "פרומפט עיסקי",
          "פרומפט עסקי",
          "פרומפט",
          "שכל",
          "שכל הבוט",
          "הנחיות",
          "הנחיות לבוט"
        ]);
        const pulledKey = getVal(["key", "Key", "מפתח"]);
        const pulledSendPulseBotId = getVal(["sendPulseBotId", "SendPulse Bot ID"]);
        const pulledLeadFollowUpDays = getVal(["leadFollowUpDays", "זמן למעקב אחרי ליד בימים", "Days to Floow up", "Days to Follow up"]) || "3";
        const pulledAgentEmail = getVal(["agentEmail", "mail", "email", "אימייל משויך לסוכן", "אימייל משויך", "אימייל"]);
        const pulledStatusRaw = getVal(["status", "Status", "מצב", "סטטוס", "מצב בוט"]);
        const pulledStatus = (pulledStatusRaw.toLowerCase().includes("not") || pulledStatusRaw.includes("לא פעיל")) ? "Not Active" : "Active";

        const pulledWelcomeMessage = getVal(["FirstMessage", "firstMessage", "First Message", "first_message", "welcomeMessage", "הודעת פתיחה", "Welcome Message"]);
        const pulledBotIdentity = getVal(["botIdentity", "זהות הבוט", "Bot Identity"]);
        const pulledCoursesInfo = getVal(["coursesInfo", "מה אני מוכר — קורסים", "מה אני מוכר - קורסים", "מה אני מוכר", "Sale Products ", "Sale Products"]);
        const pulledKidsCourses = getVal(["kidsCourses", "קהל יעד", "קורסי ילדים", "קורסים לילדים", "Audience ", "Audience", "Services ", "Services"]);
        const pulledConversationFlow = getVal(["conversationFlow", "זרימת שיחה", "תסריט שיחה", "Conversation Flow"]);
        const pulledWritingStyle = getVal(["writingStyle", "טון ואופן כתיבה", "סגנון כתיבה", "Tone"]);
        const pulledFaqAnswers = getVal(["faqAnswers", "תשובות לשאלות נפוצות", "שאלות נפוצות", "FAQ"]);
        const pulledWhatNotToDo = getVal(["whatNotToDo", "מה לא לעשות", "איסורים", "Not allowed ", "Not allowed"]);
        const pulledSyllabusLinks = getVal(["syllabusLinks", "לינקים לסילבוסים", "קישורים לסילבוסים", "Broshures Links", "Brochures Links"]);
        const pulledHumanEscalation = getVal(["humanEscalation", "אסקלציה לאנוש", "העברה לאנוש", "Escelation To Human ", "Escalation To Human"]);
        const pulledImagesInfo = getVal(["imagesInfo", "תמונות וגלריה", "image", "images", "gallery", "תמונות", "גלריה", "Pics"]);
        const pulledVideosInfo = getVal(["videosInfo", "סרטוני וידאו", "video", "videos", "סרטונים", "וידאו", "Video"]);

        // If pulled data has no separate fields, extract from unified businessPrompt
        let finalWelcomeMessage = pulledWelcomeMessage;
        let finalBotIdentity = pulledBotIdentity;
        let finalCoursesInfo = pulledCoursesInfo;
        let finalKidsCourses = pulledKidsCourses;
        let finalConversationFlow = pulledConversationFlow;
        let finalWritingStyle = pulledWritingStyle;
        let finalFaqAnswers = pulledFaqAnswers;
        let finalWhatNotToDo = pulledWhatNotToDo;
        let finalSyllabusLinks = pulledSyllabusLinks;
        let finalHumanEscalation = pulledHumanEscalation;
        let finalImagesInfo = pulledImagesInfo;
        let finalVideosInfo = pulledVideosInfo;

        if (
          !finalWelcomeMessage &&
          !finalBotIdentity &&
          !finalCoursesInfo &&
          !finalKidsCourses &&
          !finalConversationFlow &&
          !finalWritingStyle &&
          !finalFaqAnswers &&
          !finalWhatNotToDo &&
          !finalSyllabusLinks &&
          !finalHumanEscalation &&
          !finalImagesInfo &&
          !finalVideosInfo
        ) {
          const parts = getOrExtractBypassParts({
            id: activeId,
            ownerName: pulledOwnerName,
            businessName: pulledBusinessName,
            ownerPhone: pulledOwnerPhone,
            botId: pulledBotId,
            whatsappInstance: pulledWhatsappInstance,
            businessPrompt: pulledBusinessPrompt,
            key: pulledKey
          });
          finalWelcomeMessage = parts.welcomeMessage;
          finalBotIdentity = parts.botIdentity;
          finalCoursesInfo = parts.coursesInfo;
          finalKidsCourses = parts.kidsCourses;
          finalConversationFlow = parts.conversationFlow;
          finalWritingStyle = parts.writingStyle;
          finalFaqAnswers = parts.faqAnswers;
          finalWhatNotToDo = parts.whatNotToDo;
          finalSyllabusLinks = parts.syllabusLinks;
          finalHumanEscalation = parts.humanEscalation;
          finalImagesInfo = parts.imagesInfo || "";
          finalVideosInfo = parts.videosInfo || "";
        }

        const compiled = compilePromptFromParts(
          finalWelcomeMessage,
          finalBotIdentity,
          finalCoursesInfo,
          finalKidsCourses,
          finalConversationFlow,
          finalWritingStyle,
          finalFaqAnswers,
          finalWhatNotToDo,
          finalSyllabusLinks,
          finalHumanEscalation,
          finalImagesInfo,
          finalVideosInfo
        );

        if (!pulledBusinessName && !pulledBotId) {
          setSyncStatus("error");
          setSyncMessage("התקבלו נתונים מעורפלים או ריקים מהשרת. ודא שהסוכן קיים שם ושהמפתחות תקינים.");
          return;
        }
        
        // Update form states
        setOwnerName(pulledOwnerName);
        setBusinessName(pulledBusinessName);
        setOwnerPhone(pulledOwnerPhone);
        setBotId(pulledBotId);
        setWhatsappInstance(pulledWhatsappInstance);
        setBusinessPrompt(compiled);
        setKey(pulledKey);
        setSendPulseBotId(pulledSendPulseBotId);
        setLeadFollowUpDays(pulledLeadFollowUpDays);
        setStatus(pulledStatus);
        setName(pulledName);
        setAgentType(pulledAgentType);
        if (pulledAgentEmail) {
          setAgentEmail(pulledAgentEmail);
        }

        setWelcomeMessage(finalWelcomeMessage);
        setBotIdentity(finalBotIdentity);
        setCoursesInfo(finalCoursesInfo);
        setKidsCourses(finalKidsCourses);
        setConversationFlow(finalConversationFlow);
        setWritingStyle(finalWritingStyle);
        setFaqAnswers(finalFaqAnswers);
        setWhatNotToDo(finalWhatNotToDo);
        setSyllabusLinks(finalSyllabusLinks);
        setHumanEscalation(finalHumanEscalation);
        setImagesInfo(finalImagesInfo);
        setVideosInfo(finalVideosInfo);
        
        // Sync active agent listing records
        const updated = agents.map(agent => {
          if (agent.id === activeId) {
            return {
              ...agent,
              ownerName: pulledOwnerName,
              businessName: pulledBusinessName,
              ownerPhone: pulledOwnerPhone,
              botId: pulledBotId,
              whatsappInstance: pulledWhatsappInstance,
              businessPrompt: compiled,
              key: pulledKey,
              sendPulseBotId: pulledSendPulseBotId,
              leadFollowUpDays: pulledLeadFollowUpDays,
              agentEmail: pulledAgentEmail || agent.agentEmail || (sessionUser?.email || ""),
              status: pulledStatus,
              name: pulledName,
              agentType: pulledAgentType,
              welcomeMessage: finalWelcomeMessage,
              botIdentity: finalBotIdentity,
              coursesInfo: finalCoursesInfo,
              kidsCourses: finalKidsCourses,
              conversationFlow: finalConversationFlow,
              writingStyle: finalWritingStyle,
              faqAnswers: finalFaqAnswers,
              whatNotToDo: finalWhatNotToDo,
              syllabusLinks: finalSyllabusLinks,
              humanEscalation: finalHumanEscalation,
              imagesInfo: finalImagesInfo,
              videosInfo: finalVideosInfo,
              lastSyncedAt: `עודכן ונשמר ב-${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`
            };
          }
          return agent;
        });

        setAgents(updated);
        saveAgentsToServer(updated);
        
        setSyncStatus("success");
        setSyncMessage("נתוני הסוכן נמשכו בהצלחה מקראית הנתונים מהשרת והוזנו למסך! 🔄");
      } else {
        setSyncStatus("error");
        setSyncMessage("נכשל בקבלת הנתונים מה-Webhook של n8n");
      }
    } catch (err: any) {
      console.error("Pull config error:", err);
      setSyncStatus("error");
      setSyncMessage(`שגיאה במשיכת הנתונים מהשרת: ${err.message || String(err)}`);
    } finally {
      setIsSyncing(false);
    }
  };

  // Pull ALL configurations from n8n GET Webhook for the system administrator
  const handlePullAllAgentsFromN8n = async (customToken?: string, customWebhookUrl?: string) => {
    const tokenToUse = customToken || sessionToken;
    const rawUrl = customWebhookUrl || webhookUrl;
    const urlToUse = (rawUrl && rawUrl !== DEFAULT_POST_WEBHOOK_URL) ? rawUrl : DEFAULT_GET_WEBHOOK_URL;
    if (!tokenToUse) return;
    if (!window.confirm("משיכה מ-n8n תחליף את רשימת הסוכנים ברשימה שב-n8n.\nסוכנים שמחקת כאן אבל עדיין קיימים ב-n8n יחזרו.\n\nלהמשיך?")) return;

    setIsPullingAll(true);
    setSyncStatus("idle");
    setSyncMessage("");

    try {
      console.log("[CLIENT] Pulling ALL configuration presets from n8n GET Webhook (botId=*):", urlToUse);
      
      let rawList: any = null;

      // Tier 1: Try backend proxy /api/fetch-config
      try {
        const res = await apiFetch(`/api/fetch-config?url=${encodeURIComponent(urlToUse)}&botId=*`, {
          headers: {
            "Authorization": `Bearer ${tokenToUse}`
          }
        });
        if (res.ok) {
          const result = await res.json();
          if (result.success && result.data) {
            rawList = result.data;
          }
        }
      } catch (tier1Err) {
        console.warn("[CLIENT] Tier 1 pull-all proxy failed, falling back to direct GET:", tier1Err);
      }

      // Tier 2: Direct Webhook GET fallback (same pattern as chats)
      if (!rawList) {
        try {
          const directGetUrl = `${urlToUse}${urlToUse.includes("?") ? "&" : "?"}botId=*`;
          console.log(`[CLIENT] [Tier 2 Fallback] Pulling all agents directly from Webhook: "${directGetUrl}"`);
          const directRes = await fetch(directGetUrl, { method: "GET" });
          if (directRes.ok) {
            rawList = await directRes.json();
          }
        } catch (tier2Err) {
          console.warn("[CLIENT] Tier 2 direct pull-all failed:", tier2Err);
        }
      }

      if (rawList) {
        if (!Array.isArray(rawList)) {
          rawList = [rawList];
        }
        
        if (rawList.length === 0) {
          console.warn("[CLIENT] Empty agent list returned from server");
          setSyncStatus("error");
          setSyncMessage("לא נמצאו פרויקטים תקינים בשרת.");
          return;
        }

        const getVal = (item: any, keys: string[]): string => {
          for (const k of keys) {
            if (item[k] !== undefined && item[k] !== null) {
              return String(item[k]).trim();
            }
          }
          return "";
        };

        const parsedAgents: AgentConfig[] = rawList.map((item: any, idx: number) => {
          const pulledOwnerName = getVal(item, ["ownerName", "שם בעל העסק", "Owner Name"]);
          const pulledBusinessName = getVal(item, ["businessName", "שם העסק", "Business Name"]) || `פרויקט מה-Webhook ${idx + 1}`;
          const pulledOwnerPhone = getVal(item, ["ownerPhone", "טלפון בעל העסק", "Owne Phone", "Owner Phone"]);
          const pulledBotId = getVal(item, ["botId", "Bot ID"]);
          const pulledAgentTypeRaw = getVal(item, ["agentType", "סוג", "סוג הבוט", "Type"]);
          const pulledAgentType: "sales" | "support" = (pulledAgentTypeRaw.includes("תמיכה") || pulledAgentTypeRaw.toLowerCase().includes("support")) ? "support" : "sales";
          const pulledNameRaw = getVal(item, ["name", "שם", "שם הבוט", "Name"]);
          const pulledName = pulledNameRaw || (pulledBusinessName ? `${pulledBusinessName} _ ${pulledAgentType === "support" ? "תמיכה טכנית" : "מכירות"}` : "");
          const pulledWhatsappInstance = getVal(item, [
            "whatsappInstance", 
            "שם ואטסאפ instance", 
            "שם ואטסאפ instance ", 
            "שם וואטסאפ instance", 
            "שם וואטסאפ instance ",
            "WhatsApp Instance Name"
          ]);
          const pulledBusinessPrompt = getVal(item, [
            "businessPrompt",
            "Business Prompt",
            "Prompt",
            "prompt",
            "systemPrompt",
            "System Prompt",
            "פרומפט עיסקי",
            "פרומפט עסקי",
            "פרומפט",
            "שכל",
            "שכל הבוט",
            "הנחיות",
            "הנחיות לבוט"
          ]);
          const pulledKey = getVal(item, ["key", "Key", "מפתח"]);
          const pulledSendPulseBotId = getVal(item, ["sendPulseBotId", "SendPulse Bot ID"]);
          const pulledLeadFollowUpDays = getVal(item, ["leadFollowUpDays", "זמן למעקב אחרי ליד בימים", "Days to Floow up", "Days to Follow up"]) || "3";
          const pulledAgentEmail = getVal(item, ["agentEmail", "mail", "email", "אימייל משויך לסוכן", "אימייל משויך", "אימייל"]) || "haim.bar@gmail.com";
          const pulledStatusRaw = getVal(item, ["status", "Status", "מצב", "סטטוס", "מצב בוט"]);
          const pulledStatus = (pulledStatusRaw.toLowerCase().includes("not") || pulledStatusRaw.includes("לא פעיל")) ? "Not Active" : "Active";

          const pulledWelcomeMessage = getVal(item, ["FirstMessage", "firstMessage", "First Message", "first_message", "welcomeMessage", "הודעת פתיחה", "Welcome Message"]);
          const pulledBotIdentity = getVal(item, ["botIdentity", "זהות הבוט", "Bot Identity"]);
          const pulledCoursesInfo = getVal(item, ["coursesInfo", "מה אני מוכר — קורסים", "מה אני מוכר - קורסים", "מה אני מוכר", "Sale Products ", "Sale Products"]);
          const pulledKidsCourses = getVal(item, ["kidsCourses", "קהל יעד", "קורסי ילדים", "קורסים לילדים", "Audience ", "Audience", "Services ", "Services"]);
          const pulledConversationFlow = getVal(item, ["conversationFlow", "זרימת שיחה", "תסריט שיחה", "Conversation Flow"]);
          const pulledWritingStyle = getVal(item, ["writingStyle", "טון ואופן כתיבה", "סגנון כתיבה", "Tone"]);
          const pulledFaqAnswers = getVal(item, ["faqAnswers", "תשובות לשאלות נפוצות", "שאלות נפוצות", "FAQ"]);
          const pulledWhatNotToDo = getVal(item, ["whatNotToDo", "מה לא לעשות", "איסורים", "Not allowed ", "Not allowed"]);
          const pulledSyllabusLinks = getVal(item, ["syllabusLinks", "לינקים לסילבוסים", "קישורים לסילבוסים", "Broshures Links", "Brochures Links"]);
          const pulledHumanEscalation = getVal(item, ["humanEscalation", "אסקלציה לאנוש", "העברה לאנוש", "Escelation To Human ", "Escalation To Human"]);
          const pulledImagesInfo = getVal(item, ["imagesInfo", "תמונות וגלריה", "image", "images", "gallery", "תמונות", "גלריה", "Pics"]);
          const pulledVideosInfo = getVal(item, ["videosInfo", "סרטוני וידאו", "video", "videos", "סרטונים", "וידאו", "Video"]);

          let finalWelcomeMessage = pulledWelcomeMessage;
          let finalBotIdentity = pulledBotIdentity;
          let finalCoursesInfo = pulledCoursesInfo;
          let finalKidsCourses = pulledKidsCourses;
          let finalConversationFlow = pulledConversationFlow;
          let finalWritingStyle = pulledWritingStyle;
          let finalFaqAnswers = pulledFaqAnswers;
          let finalWhatNotToDo = pulledWhatNotToDo;
          let finalSyllabusLinks = pulledSyllabusLinks;
          let finalHumanEscalation = pulledHumanEscalation;
          let finalImagesInfo = pulledImagesInfo;
          let finalVideosInfo = pulledVideosInfo;

          const agentId = pulledBotId ? `agent_${pulledBotId}` : `agent_cloud_${Date.now()}_${idx}`;

          if (
            !finalWelcomeMessage &&
            !finalBotIdentity &&
            !finalCoursesInfo &&
            !finalKidsCourses &&
            !finalConversationFlow &&
            !finalWritingStyle &&
            !finalFaqAnswers &&
            !finalWhatNotToDo &&
            !finalSyllabusLinks &&
            !finalHumanEscalation &&
            !finalImagesInfo &&
            !finalVideosInfo
          ) {
            const parts = getOrExtractBypassParts({
              id: agentId,
              ownerName: pulledOwnerName,
              businessName: pulledBusinessName,
              ownerPhone: pulledOwnerPhone,
              botId: pulledBotId,
              whatsappInstance: pulledWhatsappInstance,
              businessPrompt: pulledBusinessPrompt,
              key: pulledKey
            });
            finalWelcomeMessage = parts.welcomeMessage;
            finalBotIdentity = parts.botIdentity;
            finalCoursesInfo = parts.coursesInfo;
            finalKidsCourses = parts.kidsCourses;
            finalConversationFlow = parts.conversationFlow;
            finalWritingStyle = parts.writingStyle;
            finalFaqAnswers = parts.faqAnswers;
            finalWhatNotToDo = parts.whatNotToDo;
            finalSyllabusLinks = parts.syllabusLinks;
            finalHumanEscalation = parts.humanEscalation;
            finalImagesInfo = parts.imagesInfo || "";
            finalVideosInfo = parts.videosInfo || "";
          }

          const compiled = compilePromptFromParts(
            finalWelcomeMessage,
            finalBotIdentity,
            finalCoursesInfo,
            finalKidsCourses,
            finalConversationFlow,
            finalWritingStyle,
            finalFaqAnswers,
            finalWhatNotToDo,
            finalSyllabusLinks,
            finalHumanEscalation,
            finalImagesInfo,
            finalVideosInfo
          );

          return {
            id: agentId,
            ownerName: pulledOwnerName,
            businessName: pulledBusinessName,
            ownerPhone: pulledOwnerPhone,
            botId: pulledBotId,
            whatsappInstance: pulledWhatsappInstance,
            businessPrompt: compiled,
            key: pulledKey,
            sendPulseBotId: pulledSendPulseBotId,
            leadFollowUpDays: pulledLeadFollowUpDays,
            agentEmail: pulledAgentEmail,
            status: pulledStatus,
            name: pulledName,
            agentType: pulledAgentType,
            welcomeMessage: finalWelcomeMessage,
            botIdentity: finalBotIdentity,
            coursesInfo: finalCoursesInfo,
            kidsCourses: finalKidsCourses,
            conversationFlow: finalConversationFlow,
            writingStyle: finalWritingStyle,
            faqAnswers: finalFaqAnswers,
            whatNotToDo: finalWhatNotToDo,
            syllabusLinks: finalSyllabusLinks,
            humanEscalation: finalHumanEscalation,
            imagesInfo: finalImagesInfo,
            videosInfo: finalVideosInfo,
            lastSyncedAt: `עודכן ונשמר ב-${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`
          };
        });

        if (parsedAgents.length > 0) {
          // Keep what only BotApp stores (WhatsApp connection, tenant, etc.) for agents that already exist.
          for (let i = 0; i < parsedAgents.length; i++) {
            const existing = agents.find(a => a.id === parsedAgents[i].id || (!!a.botId && a.botId === parsedAgents[i].botId));
            if (existing) parsedAgents[i] = { ...existing, ...parsedAgents[i], id: existing.id };
          }
          setAgents(parsedAgents);
          const currentId = activeId;
          const activeOnly = parsedAgents.filter((a: any) => a.status === "Active");
          const matchingAgent = parsedAgents.find((a: any) => a.id === currentId);
          const targetAgent = (matchingAgent && matchingAgent.status === "Active")
            ? matchingAgent
            : (activeOnly[0] || parsedAgents[0]);
          setActiveId(targetAgent.id);
          loadAgentToForm(targetAgent);
          saveAgentsToServer(parsedAgents, tokenToUse);
          
          setSyncStatus("success");
          setSyncMessage(`יובאו וסונכרנו בהצלחה ${parsedAgents.length} פרויקטים/סוכנים! 🚀`);
        }
      }
    } catch (e: any) {
      console.error("[CLIENT] Failed to pull all agents:", e);
      setSyncStatus("error");
      setSyncMessage(`שגיאה במשיכת כל הפרויקטים מהשרת: ${e.message || String(e)}`);
    } finally {
      setIsPullingAll(false);
    }
  };

  // Security Panel - Save server configuration changes
  const handleSaveSecuritySettings = async () => {
    setIsSavingSecuritySettings(true);
    setSecurityFeedback(null);

    try {
      const res = await apiFetch("/api/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${sessionToken}`
        },
        body: JSON.stringify({
          googleClientId: securityGoogleClientId,
          allowedEmails: securityAllowedEmails,
          bypassUsers: securityBypassUsers
        })
      });

      const result = await res.json();
      if (res.ok && result.success) {
        setGoogleClientId(securityGoogleClientId);
        setAllowedEmails(securityAllowedEmails);
        setBypassUsers(securityBypassUsers);
        setSecurityFeedback({ type: "success", message: "הגדרות האבטחה וההרשאות נשמרו בשרת בהצלחה!" });
        
        setTimeout(() => {
          setSecurityFeedback(null);
        }, 3000);
      } else {
        setSecurityFeedback({ type: "error", message: result.message || "נכשל בשמירת ההגדרות בשרת" });
      }
    } catch (err: any) {
      setSecurityFeedback({ type: "error", message: "שגיאת תקשורת עם שרת האבטחה" });
    } finally {
      setIsSavingSecuritySettings(false);
    }
  };

  // Add an email to local changes in modal
  const handleAddEmailToSecurity = () => {
    const email = newAllowedEmailInput.trim().toLowerCase();
    if (!email) return;
    if (securityAllowedEmails.includes(email)) {
      setNewAllowedEmailInput("");
      return;
    }
    setSecurityAllowedEmails([...securityAllowedEmails, email]);
    setNewAllowedEmailInput("");
  };

  // Remove email from security settings array
  const handleRemoveEmailFromSecurity = (emailToRemove: string) => {
    if (emailToRemove === "haim.bar@gmail.com") {
      alert("לא ניתן למחוק את האימייל הראשי המנהל של חיים בר.");
      return;
    }
    setSecurityAllowedEmails(securityAllowedEmails.filter(email => email !== emailToRemove));
  };

  // Add bypass user credentials in modal
  const handleAddBypassUser = () => {
    const name = newBypassName.trim();
    const email = newBypassEmail.trim().toLowerCase();
    const passcode = newBypassPasscode.trim();

    if (!name || !email || !passcode) {
      setSecurityFeedback({ type: "error", message: "נא למלא את כל השדות להוספת מפתח מעקף (שם, אימייל וססמה/טלפון)" });
      return;
    }

    if (securityBypassUsers.some(u => String(u.passcode).trim() === passcode)) {
      setSecurityFeedback({ type: "error", message: "ססמה/מפתח מעקף זה כבר קיים במערכת." });
      return;
    }

    setSecurityBypassUsers([...securityBypassUsers, { name, email, passcode }]);
    setNewBypassName("");
    setNewBypassEmail("");
    setNewBypassPasscode("");
    setSecurityFeedback(null);
  };

  // Remove bypass user credentials in modal
  const handleRemoveBypassUser = (passcodeToRemove: string) => {
    setSecurityBypassUsers(securityBypassUsers.filter(u => String(u.passcode).trim() !== passcodeToRemove));
  };

  // Filter list of agents in memory
  const filteredAgents = agents.filter(agent => {
    const matchesSearch = 
      (agent.businessName || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (agent.ownerName || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (agent.botId || "").toLowerCase().includes(searchTerm.toLowerCase());
    
    if (!matchesSearch) return false;

    if (statusFilter === "active") {
      return agent.status === "Active";
    } else if (statusFilter === "inactive") {
      return agent.status !== "Active";
    }
    return true;
  });

  // Keep activeId and workspace form state aligned with filteredAgents list
  useEffect(() => {
    if (agents.length === 0) return;
    const isCurrentActiveInFiltered = filteredAgents.some(a => a.id === activeId);
    if (!isCurrentActiveInFiltered && filteredAgents.length > 0) {
      const firstFiltered = filteredAgents[0];
      setActiveId(firstFiltered.id);
      loadAgentToForm(firstFiltered);
    }
  }, [agents, statusFilter, searchTerm, activeId]);

  // Loading indicator for active checking
  if (isAuthChecking) {
    return (
      <div className="min-h-screen bg-[#070709] text-slate-350 flex flex-col items-center justify-center gap-4 font-sans select-none" dir="rtl">
        <div className="relative flex items-center justify-center mb-2">
          <div className="absolute w-16 h-16 border-4 border-indigo-500/10 border-t-indigo-500 rounded-full animate-spin"></div>
          <Bot className="w-8 h-8 text-indigo-400" />
        </div>
        <p className="text-sm font-bold tracking-wide animate-pulse">בודק הרשאות וחיבור למערכת...</p>
      </div>
    );
  }

  // Render Google Login Gateway screen when not authenticated
  if (!isAuthenticated) {
    if (isLandingPage) {
      const isLt = theme === "light";
      return (
        <div 
          style={{ zoom: 1.1 }} 
          className={`min-h-screen p-3 md:p-4 font-sans flex flex-col justify-between transition-all duration-300 ${
            isLt 
              ? "bg-slate-50 text-slate-700 bg-[radial-gradient(ellipse_at_top,_rgba(224,231,255,0.4))] from-indigo-50/50 via-slate-50 to-slate-100" 
              : "bg-[#070709] text-slate-300 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-indigo-950/20 via-[#07070a] to-[#040406]"
          }`} 
          dir="rtl"
        >
          {/* Header with brand and login trigger */}
          <div className={`max-w-6xl mx-auto w-full flex items-center justify-between pb-3 border-b mb-3 select-none ${isLt ? "border-slate-205 border-slate-200" : "border-slate-800/40"}`}>
            <div className="flex items-center gap-2">
              <div className={`p-2 rounded-xl border ${isLt ? "bg-indigo-50 border-indigo-150" : "bg-indigo-500/10 border-indigo-500/15"}`}>
                <Bot className={`w-5 h-5 ${isLt ? "text-indigo-600" : "text-indigo-400"}`} />
              </div>
              <div>
                <h2 className={`text-xs font-extrabold tracking-tight ${isLt ? "text-slate-900" : "text-white"}`}>עסק חכם • הדמיית בוטים</h2>
                <p className={`text-[9px] font-bold uppercase tracking-wider ${isLt ? "text-indigo-600" : "text-indigo-455"}`}>Smart Sales Agents</p>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <button
                onClick={() => setTheme(prev => prev === "light" ? "dark" : "light")}
                className={`p-1.5 px-2 rounded-lg border transition flex items-center gap-1.5 cursor-pointer text-[10px] font-bold ${
                  isLt 
                    ? "bg-white hover:bg-slate-50 text-slate-700 border-slate-200" 
                    : "bg-slate-900 text-slate-300 hover:text-sky-400 border-slate-800"
                }`}
                title={isLt ? "עבור למצב כהה" : "עבור למצב בהיר"}
              >
                {isLt ? <Moon className="w-3.5 h-3.5 text-slate-600" /> : <Sun className="w-3.5 h-3.5 text-amber-500" />}
                <span className="hidden sm:inline">{isLt ? "מצב כהה" : "מצב בהיר"}</span>
              </button>

              <button
                onClick={() => {
                  setAuthError("");
                  setIsLandingPage(false);
                }}
                className={`px-3 py-1 rounded-lg border text-[11px] font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm ${
                  isLt 
                    ? "bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-950 border-slate-200 hover:border-slate-300" 
                    : "bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800 hover:border-slate-700"
                }`}
              >
                <Lock className={`w-3 h-3 ${isLt ? "text-indigo-600" : "text-indigo-400"}`} />
                כניסה
              </button>
            </div>
          </div>

          <div className="max-w-5xl mx-auto w-full flex-1 flex flex-col justify-center py-1">
            <AnimatePresence mode="wait">
              {!demoResult && !isCreatingDemo && (
                <motion.div
                  key="form-view"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="flex flex-col gap-4 w-full"
                >
                  {/* Premium Brand Header (Centered) */}
                  <div className="flex flex-col items-center text-center gap-2 max-w-3xl mx-auto w-full select-none">
                    <div className="flex gap-2">
                      <div className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full w-fit border ${isLt ? "bg-indigo-50 border-indigo-150 text-indigo-700" : "bg-indigo-500/10 border-indigo-500/20 text-indigo-300"}`}>
                        <Sparkles className={`w-3 h-3 animate-pulse ${isLt ? "text-indigo-600" : "text-indigo-400"}`} />
                        <span className="text-[9px] font-bold">הדגמה ציבורית ללא עלות</span>
                      </div>
                      <div className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full w-fit text-[9px] font-bold border ${isLt ? "bg-sky-550/10 border-sky-500/20 text-sky-300" : "bg-[#151720] border-slate-800 text-white focus:border-indigo-500/80 focus:ring-indigo-500"}`}>
                        <span>v2.4.5</span>
                      </div>
                    </div>

                    <h1 className={`text-2xl md:text-3xl font-black leading-tight tracking-tight ${isLt ? "text-slate-900" : "text-white"}`}>
                      ניצור לך בוט מכירות חכם{" "}
                      <span className="bg-gradient-to-r from-indigo-500 to-sky-500 bg-clip-text text-transparent">
                        בתוך דקה אחת בלבד! 🤖
                      </span>
                    </h1>

                    <p className={`text-[11px] md:text-xs leading-normal max-w-md md:max-w-xl ${isLt ? "text-slate-600" : "text-slate-400"}`}>
                      הקלט היחיד שנדרש הוא כתובת האתר שמכילה את המידע על העסק.
                      ה-AI שלנו יסרוק את האתר, יחלץ את השירותים וייצור סוכן דיגיטלי מתוחכם ב-WhatsApp לעמידה ביעדי המכירות שלך!
                    </p>

                    <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[10px] font-bold ${isLt ? "bg-emerald-50 border-emerald-150 text-emerald-700" : "bg-green-500/5 border-green-500/25 text-green-400"}`}>
                      <span className={`${isLt ? "text-emerald-600" : "text-emerald-400"} leading-none`}>✓</span>
                      <span>תיעדוף מוצרים ושירותים שבאמת מופיעים באתר שלך למכירה ישירה</span>
                    </div>
                  </div>

                  <form onSubmit={handleCreateDemoBot} className="flex flex-col gap-4 w-full">
                    {/* STEP 1: BUSINESS DETAILS */}
                    {landingWizardStep === 1 && (
                      <div className="flex flex-col gap-4 animate-fadeIn">
                        <div className={`border rounded-xl p-4 flex items-start gap-3 transition-all duration-300 ${
                          isLt 
                            ? "bg-indigo-50/50 border-indigo-100" 
                            : "bg-gradient-to-r from-indigo-500/10 to-sky-500/10 border-indigo-500/20"
                        }`}>
                          <Sparkles className={`w-5 h-5 mt-0.5 flex-shrink-0 ${isLt ? "text-indigo-600" : "text-sky-400"}`} />
                          <div className="flex-1">
                            <div className="flex items-center justify-between mb-1">
                              <p className={`text-xs font-bold ${isLt ? "text-indigo-900" : "text-sky-300"}`}>ברוך הבא לקוסם ה-AI של עסק חכם!</p>
                              <span className="text-[10px] bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full font-black">שלב 1/2</span>
                            </div>
                            <p className={`text-[11px] font-semibold mt-0.5 ${isLt ? "text-slate-600" : "text-slate-400"}`}>הזן את פרטי העסק הבסיסיים כדי שנוכל לכייל עבורך את עוזר ה-AI בצורה אישית ומקצועית.</p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="flex flex-col gap-1.5">
                            <label className={`text-[11px] font-bold flex items-center gap-1.5 ${isLt ? "text-slate-700" : "text-slate-300"}`}>
                              שם הנציג / בעל העסק 👤 <span className="text-red-500 font-bold">*</span>:
                            </label>
                            <input
                              type="text"
                              placeholder="שם הנציג שיקבל פניות (לדוגמה: מנהל המשתלם, אריאל מהנגרייה)"
                              value={landingAgentName}
                              onChange={(e) => setLandingAgentName(e.target.value)}
                              onBlur={() => setLandingAgentNameTouched(true)}
                              className={`w-full px-3 py-2.5 border rounded-xl text-xs focus:outline-none focus:ring-1 transition duration-150 font-medium text-right ${
                                (landingAgentNameTouched || landingStep1Attempted) && !landingAgentName.trim()
                                  ? "border-red-500 bg-red-500/5 dark:bg-red-950/10 focus:border-red-500 focus:ring-red-500/20 text-slate-800 dark:text-white"
                                  : isLt 
                                    ? "bg-white border-slate-300 text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:ring-indigo-500/20" 
                                    : "bg-[#151720] border-slate-800 text-white placeholder-slate-500 focus:border-indigo-500/80 focus:ring-indigo-500"
                              }`}
                              disabled={isCreatingDemo}
                            />
                            {(landingAgentNameTouched || landingStep1Attempted) && !landingAgentName.trim() ? (
                              <span className="text-[10px] text-red-500 dark:text-red-400 font-bold">שם בעל העסק / הנציג הוא שדה חובה *</span>
                            ) : (
                              <span className={`text-[9px] leading-none ${isLt ? "text-slate-400" : "text-slate-500"}`}>הזן את השם שאליו הבוט יציע ללקוחות להעביר את השיחה במקרה הצורך</span>
                            )}
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className={`text-[11px] font-bold flex items-center gap-1.5 ${isLt ? "text-slate-700" : "text-slate-300"}`}>
                              כתובת אתר האינטרנט של העסק 🌐 <span className="text-red-500 font-bold">*</span>:
                            </label>
                            <input
                              type="text"
                              placeholder="https://example.co.il או www.mysite.co.il"
                              value={landingUrl}
                              onChange={(e) => setLandingUrl(e.target.value)}
                              className={`w-full px-3 py-2.5 border rounded-xl text-xs focus:outline-none focus:ring-1 transition duration-150 font-mono text-left dir-ltr ${
                                landingStep1Attempted && !landingUrl.trim()
                                  ? "border-red-500 bg-red-500/5 dark:bg-red-950/10 focus:border-red-500 focus:ring-red-500/20 text-slate-800 dark:text-white"
                                  : isLt 
                                    ? "bg-white border-slate-300 text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:ring-indigo-500/20" 
                                    : "bg-[#151720] border-slate-800 text-white placeholder-slate-500 focus:border-indigo-500/80 focus:ring-indigo-500"
                              }`}
                              disabled={isCreatingDemo}
                            />
                            {landingStep1Attempted && !landingUrl.trim() ? (
                              <span className="text-[10px] text-red-500 dark:text-red-400 font-bold">כתובת האתר היא שדה חובה *</span>
                            ) : (
                              <span className={`text-[9px] leading-none ${isLt ? "text-slate-400" : "text-slate-500"}`}>ה-AI יסרוק כתובת זו בזמן אמת כדי לחלץ מוצרים ושירותים</span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <label className={`text-[11px] font-bold flex items-center justify-between ${isLt ? "text-slate-700" : "text-slate-300"}`}>
                            <span className="flex items-center gap-1.5">
                              טלפון בעל העסק לקבלת סיכומים 📞 <span className="text-red-500 font-bold">*</span>:
                            </span>
                          </label>
                          <CountryPhoneInput
                            id="landingPhone"
                            value={landingPhone}
                            onChange={(val, isValid, error) => {
                              setLandingPhone(val);
                              setLandingPhoneError(error);
                            }}
                            disabled={isCreatingDemo}
                            placeholder="רשום טלפון ללא קידומת"
                            showError={landingStep1Attempted}
                            isLt={isLt}
                          />
                          {landingStep1Attempted && (!landingPhone || !landingPhone.trim() || landingPhoneError) ? (
                            <span className="text-[10px] text-red-500 dark:text-red-400 font-bold">{landingPhoneError || "טלפון בעל העסק הוא שדה חובה *"}</span>
                          ) : !landingPhoneError ? (
                            <span className={`text-[9px] leading-none ${isLt ? "text-slate-400" : "text-slate-500"}`}>הכנס טלפון נייד לקבלת עדכונים וסיכומים של הבוט</span>
                          ) : null}
                        </div>
                      </div>
                    )}

                    {/* STEP 2: ADVANCED KNOWLEDGE & TEMPLATE */}
                    {landingWizardStep === 2 && (
                      <div className="flex flex-col gap-4 animate-fadeIn">
                        <div
                          className={`p-3 rounded-xl border transition ${
                            dragOverDemo
                              ? "border-indigo-500 bg-indigo-500/10"
                              : isLt
                                ? "border-slate-200 bg-slate-50"
                                : "border-slate-800 bg-[#151720]"
                          }`}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverDemo(true);
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverDemo(false);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverDemo(false);
                            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                              handleFileSelect(e.dataTransfer.files[0]);
                            }
                          }}
                        >
                          <label className={`text-[11px] font-bold flex items-center justify-between mb-1.5 ${isLt ? "text-slate-700" : "text-slate-300"}`}>
                            <span className="flex items-center gap-1.5">
                              <FileText className={`w-3.5 h-3.5 ${isLt ? "text-indigo-600" : "text-indigo-400"}`} />
                              שדה טקסט חופשי / דפי מידע מורחבים וקבצי ידע:
                            </span>
                            <span className={`text-[8px] font-mono select-none ${isLt ? "text-indigo-700" : "text-indigo-300"}`}>גרור קבצים לכאן או הדבק</span>
                          </label>
                          <textarea
                            placeholder="הדבק כאן חומר נוסף על החברה, ברושורים, מחירונים... (או גרור קובץ ידע לכאן)"
                            value={landingAdditionalContext}
                            onChange={(e) => setLandingAdditionalContext(e.target.value)}
                            rows={3}
                            className={`w-full px-3 py-2 border rounded-xl text-xs focus:outline-none focus:ring-1 transition duration-150 resize-y ${
                              isLt
                                ? "bg-white border-slate-200 text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:ring-indigo-500/20"
                                : "bg-[#151720] border-slate-800 text-white focus:ring-1 focus:ring-indigo-500/50"
                            }`}
                            disabled={isCreatingDemo}
                          />
                          <div className="border border-dashed border-indigo-300 dark:border-indigo-800/80 rounded-xl px-2.5 py-1.5 bg-indigo-50/30 dark:bg-indigo-950/10 flex items-center justify-between gap-2 overflow-hidden transition duration-150 mt-1">
                            <div className="flex flex-col text-right">
                              <span className="text-[9px] font-bold text-indigo-950 dark:text-indigo-250">
                                {fileLoading ? "מעבד ומחלץ טקסט..." : "רוצה לטעון קובץ ידע? גרור לכאן או לחץ:"}
                              </span>
                              <span className="text-[8px] text-slate-500 dark:text-slate-450 font-semibold">
                                מחלץ טקסט אוטומטית ממסמכים וקבצי ברושור (.pdf, .txt, .json, .csv, .md)
                              </span>
                            </div>
                            <label className="shrink-0 flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-indigo-50 dark:bg-slate-900 dark:hover:bg-slate-800 border border-indigo-300 focus:border-indigo-500 dark:border-indigo-800 text-indigo-600 dark:text-indigo-300 rounded-lg text-[9px] font-bold cursor-pointer transition shadow-sm select-none">
                              <Paperclip className="w-3 h-3 text-indigo-500" />
                              הוסף מסמך 📎
                              <input
                                type="file"
                                accept=".txt,.json,.csv,.md,.pdf"
                                className="hidden"
                                disabled={isCreatingDemo || fileLoading}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) {
                                    handleFileSelect(file);
                                  }
                                }}
                              />
                            </label>
                          </div>
                        </div>

                        <div className="space-y-2 mt-2">
                          <label className={`block text-[11px] font-bold ${isLt ? "text-slate-700" : "text-slate-300"}`}>תבנית בסיס / אופי הפעילות של הסוכן ⚙️</label>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            {[
                              { id: "sales", title: "סוכן שיווק ומכירות 🚀", desc: "סוכן דינמי החותר להשארת פרטים ותזמון שיעורי התנסות/פגישות" },
                              { id: "support", title: "סוכן תמיכה ושירות 🛠️", desc: "סוכן המסייע במענה לשאלות נפוצות, פתרון בעיות ומתן מידע" },
                              { id: "leads", title: "יועץ לימודים ואופטימיזציה 🎓", desc: "סוכן עם מיקוד אקדמי המלווה בסבלנות קהלי יעד הורים וילדים" }
                            ].map((tpl) => (
                              <button
                                key={tpl.id}
                                type="button"
                                onClick={() => setLandingAgentType(tpl.id as any)}
                                className={`p-3 rounded-xl text-right border transition cursor-pointer flex flex-col gap-1 ${
                                  landingAgentType === tpl.id
                                    ? isLt
                                      ? "bg-indigo-50 border-indigo-500 text-indigo-900 shadow-md ring-1 ring-indigo-500/20"
                                      : "bg-sky-500/10 border-sky-500 text-white shadow-lg ring-1 ring-sky-500/20"
                                    : isLt
                                      ? "bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-300"
                                      : "bg-slate-950/40 border-slate-800 text-slate-400 hover:border-slate-800"
                                }`}
                              >
                                <span className="text-xs font-extrabold">{tpl.title}</span>
                                <span className={`text-[10px] opacity-75 leading-relaxed font-semibold ${
                                  landingAgentType === tpl.id
                                    ? isLt ? "text-indigo-800" : "text-white"
                                    : isLt ? "text-slate-500" : "text-slate-400"
                                }`}>{tpl.desc}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Wizard Navigation Footer controls */}
                    <div className={`pt-4 border-t flex items-center justify-between select-none ${isLt ? "border-slate-100" : "border-slate-800/60"}`}>
                      {landingWizardStep > 1 ? (
                        <button
                          type="button"
                          onClick={() => setLandingWizardStep(landingWizardStep - 1)}
                          className={`px-5 py-2.5 font-black rounded-xl text-xs transition cursor-pointer flex items-center gap-1 ${
                            isLt 
                              ? "bg-slate-100 hover:bg-slate-200 text-slate-600" 
                              : "bg-slate-850 hover:bg-slate-800 text-slate-300"
                          }`}
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                          <span>חזור</span>
                        </button>
                      ) : (
                        <div />
                      )}

                      <div className="flex items-center gap-3">
                        {landingWizardStep < 2 ? (
                          <button
                            type="button"
                            onClick={handleNextLandingStep}
                            className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow-lg shadow-indigo-600/10 transition duration-150"
                          >
                            המשך לשלב הבא
                          </button>
                        ) : (
                          <button
                            type="submit"
                            disabled={isCreatingDemo}
                            className="px-6 py-2.5 bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 disabled:opacity-50 text-white font-extrabold rounded-xl text-xs shadow-lg shadow-indigo-600/10 cursor-pointer transition duration-150 flex items-center gap-1.5"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-yellow-300 animate-pulse" />
                            <span>{landingAgentType === "support" ? "ייצר בוט תמיכה טכנית חכם ב-60 שניות! 🚀" : landingAgentType === "leads" ? "ייצר יועץ לימודים חכם ב-60 שניות! 🎓" : "ייצר בוט מכירות חכם ב-60 שניות! 🚀"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </form>
                </motion.div>
              )}

              {/* Loader screen with custom Israeli Hebrew progress steps - exactly 3 steps */}
              {isCreatingDemo && (
                <motion.div
                  key="loader-view"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  className={`max-w-md mx-auto w-full border rounded-2xl p-8 shadow-2xl flex flex-col items-center justify-center text-center gap-6 ${
                    isLt ? "bg-white border-slate-200 text-slate-800 shadow-slate-100" : "bg-[#0E0F14]/90 border-slate-800 text-white"
                  }`}
                >
                  <div className="relative flex items-center justify-center mb-2">
                    <div className="absolute w-20 h-20 border-4 border-indigo-500/10 border-t-indigo-500 rounded-full animate-spin"></div>
                    <Bot className={`w-10 h-10 animate-pulse ${isLt ? "text-indigo-600" : "text-indigo-400"}`} />
                  </div>

                  <div className="flex flex-col gap-2">
                    <h3 className={`text-base font-bold ${isLt ? "text-slate-950" : "text-white"}`}>ה-AI שלנו סורק ומייצר את הבוט...</h3>
                    <p className={`text-xs font-bold tracking-wide ${isLt ? "text-indigo-600" : "text-[#38BDF8]"}`}>זמן משוער: פחות מדקה לשלמות</p>
                  </div>

                  {/* Staggered progress logs */}
                  <div className={`w-full border rounded-xl p-4 flex flex-col gap-3 text-right ${
                    isLt ? "bg-slate-50 border-slate-200 text-slate-800" : "bg-[#151720] border-slate-800/80 text-white"
                  }`}>
                    {[
                      "🔍 סורק ומחלץ את המידע האמיתי מאתר האינטרנט של העסק...",
                      "🧠 מנתח את מוצרי העסק, יתרונותיו האמיתיים וקהל היעד באמצעות AI...",
                      "🚀 מפיץ את הבוט החדש לעולם החופשי"
                    ].map((stepText, idx) => {
                      const isPast = idx < demoStep;
                      const isCurrent = idx === demoStep;
                      return (
                        <div key={idx} className="flex items-start gap-2.5 transition-all text-xs">
                          <span className={`shrink-0 ${
                            isPast 
                              ? "text-green-500" 
                              : isCurrent 
                                ? isLt ? "text-indigo-600 animate-pulse" : "text-indigo-400 animate-pulse" 
                                : isLt ? "text-slate-300" : "text-slate-600"
                          }`}>
                            {isPast ? "✓" : isCurrent ? "●" : "○"}
                          </span>
                          <span className={`${
                            isPast 
                              ? isLt ? "text-slate-400" : "text-slate-400" 
                              : isCurrent 
                                ? isLt ? "text-slate-800 font-extrabold" : "text-white font-bold" 
                                : isLt ? "text-slate-400" : "text-slate-600"
                          }`}>
                            {stepText}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </motion.div>
              )}

              {/* Beautiful custom tailored success state and prompt visual preview */}
              {demoResult && (
                <motion.div
                  key="success-view"
                  initial={{ opacity: 0, y: 15 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className={`max-w-2xl mx-auto w-full border rounded-2xl p-4 md:p-5.5 shadow-2xl flex flex-col gap-4 ${
                    isLt ? "bg-white border-emerald-200 text-slate-800 shadow-slate-200/50" : "bg-[#0E0F14]/95 border border-emerald-500/20 text-white"
                  }`}
                >
                  {/* Entire Green WhatsApp Bot Connection Card - Fully Clickable */}
                  <a
                    href="https://wa.me/972506725398?text=%D7%94%D7%99%D7%99%2C%20%D7%90%D7%A0%D7%99%20%D7%A8%D7%95%D7%A6%D7%94%20%D7%9C%D7%91%D7%97%D7%95%D7%9F%20%D7%90%D7%AA%20%D7%94%D7%91%D7%95%D7%98%20%D7%A9%D7%99%D7%A6%D7%A8%D7%AA%D7%99"
                    target="_blank"
                    referrerPolicy="no-referrer"
                    className={`border rounded-2xl p-4 md:p-5 text-right flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xl transition-all duration-200 cursor-pointer hover:scale-[1.01] active:scale-[0.99] group ${
                      isLt 
                        ? "bg-emerald-600 hover:bg-emerald-700 border-emerald-700 text-white shadow-emerald-600/20" 
                        : "bg-emerald-950/90 hover:bg-emerald-900 border-emerald-500/40 text-emerald-100 shadow-emerald-950/50"
                    }`}
                  >
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2 justify-start">
                        <span className="flex h-2.5 w-2.5 relative">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-300"></span>
                        </span>
                        <h4 className="text-sm font-black text-white tracking-wide">הבוט שלך נוצר ומוכן לשיחה! 🚀</h4>
                      </div>
                      <p className="text-xs leading-relaxed max-w-md text-emerald-100 font-medium">
                        מערכת ה-AI חיברה את הסוכן למספר WhatsApp הדינמי. לחץ בכל מקום כאן כדי להתחיל בשיחה איתו כעת!
                      </p>
                    </div>

                    <div className="px-4 py-2.5 bg-emerald-500/30 group-hover:bg-emerald-500/50 border border-emerald-300/40 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-2 shrink-0 transition-all shadow-md">
                      <span className="text-base">💬</span>
                      <span>כנס לשיחה ב-WhatsApp</span>
                    </div>
                  </a>

                  {/* Single Centered Action Button: Edit Prompt */}
                  <div className="flex items-center justify-center pt-2">
                    <button
                      onClick={() => setShowPremiumModal(true)}
                      className="px-6 py-3 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-lg cursor-pointer transition flex items-center justify-center gap-2 hover:scale-[1.02] active:scale-95"
                    >
                      <Sparkles className="w-4 h-4 fill-slate-950" />
                      <span>ערוך את הפרומפט וצפה בשיחות הבוט בזמן אמת 🌟</span>
                    </button>
                  </div>

                  {/* Premium Feature Gate Overlay Modal */}
                  <AnimatePresence>
                    {showPremiumModal && (
                      <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
                        <motion.div
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.95 }}
                          className="bg-[#0E0F14] border border-amber-500/30 rounded-2xl p-6 md:p-8 max-w-md w-full text-right shadow-2xl relative"
                        >
                          <div className="absolute top-0 left-0 w-32 h-32 bg-amber-500/5 rounded-full blur-2xl"></div>
                          
                          <div className="flex flex-col items-center text-center gap-4 mb-6">
                            <div className="p-3 bg-amber-500/10 border border-amber-500/20 text-amber-400 rounded-full animate-bounce">
                              <Sparkles className="w-8 h-8 fill-amber-500/25" />
                            </div>
                            <div>
                              <h4 className="text-lg font-black text-white">פיצ'ר פרימיום 👑</h4>
                              <p className="text-xs text-slate-400 mt-1">
                                עריכת פרומפטים מותאמת באופן אישי וצפייה בשיחות חיות היא תכונה הזמינה לחברי עסק חכם Premium.
                              </p>
                            </div>
                          </div>

                          <div className="bg-[#151722] border border-slate-800 rounded-xl p-4 flex flex-col gap-3 text-xs text-slate-350 mb-6 leading-relaxed">
                            <div className="flex items-start gap-2">
                              <span className="text-amber-450 font-bold shrink-0">✨</span>
                              <span>חיבור לטלפון WhatsApp אישי של בית העסק שלך ללא הגבלת מכשירים.</span>
                            </div>
                            <div className="flex items-start gap-2">
                              <span className="text-amber-450 font-bold shrink-0">✨</span>
                              <span>לוח בקרה אינטראקטיבי לשינוי סגנון הדיבור, המבצעים והגדרות מענה אוטומטי בדקה.</span>
                            </div>
                            <div className="flex items-start gap-2">
                              <span className="text-amber-450 font-bold shrink-0">✨</span>
                              <span>קבלת סיכומי שיחה מפורטים והעברת שיחות לנציגים אנושיים בצורה שקופה.</span>
                            </div>
                          </div>

                          <div className="flex flex-col gap-2.5">
                            <button
                              onClick={() => {
                                setShowPremiumModal(false);
                                handleGooglePopupLogin(true);
                              }}
                              className="w-full py-3 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs text-center rounded-xl shadow-lg cursor-pointer transition flex items-center justify-center gap-2 shrink-0 hover:scale-[1.01]"
                            >
                              🚀 פתח חשבון התנסות חינם לחודש
                            </button>
                            <button
                              onClick={() => setShowPremiumModal(false)}
                              className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800 rounded-xl text-xs font-bold transition cursor-pointer"
                            >
                              סגור חלון
                            </button>
                          </div>
                        </motion.div>
                      </div>
                    )}
                  </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="text-center py-6 text-[11px] text-slate-600 tracking-wide select-none border-t border-slate-900 mt-8">
            נבנה עבור <strong>חיים בר - עסק חכם</strong> © {new Date().getFullYear()} • כל הזכויות שמורות
          </div>
        </div>
      );
    } else {
      // Secure login view
      const isLt = theme === "light";
      return (
        <div className={`min-h-screen flex items-center justify-center p-4 md:p-8 font-sans select-none transition-all duration-300 ${
          isLt 
            ? "bg-slate-100 text-slate-800 bg-[radial-gradient(ellipse_at_top,_rgba(224,231,255,0.4))] from-indigo-50/50 via-slate-100 to-slate-200" 
            : "bg-[#070709] text-slate-300 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-indigo-950/20 via-[#07070a] to-[#040406]"
        }`} dir="rtl">
          <motion.div 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            className="w-full max-w-md flex flex-col items-center"
          >
            {/* Login Control Form panel */}
            <div className={`w-full rounded-2xl p-6 shadow-xl flex flex-col gap-5 border transition-all duration-300 ${
              isLt 
                ? "bg-white border-slate-200 shadow-slate-200/40" 
                : "bg-[#0E0F14]/90 border-slate-800/80 backdrop-blur shadow-black/40"
            }`}>

              {authError && (
                <div className="flex flex-col gap-2">
                  <div id="auth-error-banner" className={`p-3.5 rounded-xl text-xs text-center font-medium leading-relaxed border ${
                    isLt
                      ? "bg-red-50 border-red-200 text-red-600"
                      : "bg-red-500/10 border-red-500/25 text-red-300"
                  }`}>
                    {authError}
                  </div>
                  
                  {/* Diagnostics toggle */}
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => setShowDiagnostics(!showDiagnostics)}
                      className="text-[11px] text-indigo-500 hover:text-indigo-600 underline font-medium cursor-pointer animate-pulse"
                    >
                      {showDiagnostics ? "הסתר פרטים טכניים (Hide Diagnostics)" : "הצג פרטים טכניים ויומן רשת (Show Diagnostics)"}
                    </button>
                  </div>

                  {showDiagnostics && (
                    <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-[10px] text-slate-400 font-mono text-left max-h-[220px] overflow-y-auto flex flex-col gap-1.5 select-text" dir="ltr">
                      <div className="text-indigo-400 font-bold border-b border-slate-800/80 pb-1 mb-1 flex justify-between items-center">
                        <span>CLIENT DIAGNOSTICS</span>
                        <span className="text-[9px] px-1 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">Live Logs</span>
                      </div>
                      <div className="flex flex-col gap-1 text-[10px]">
                        <div><strong className="text-slate-300">Host:</strong> {typeof window !== "undefined" ? window.location.href : "N/A"}</div>
                        <div><strong className="text-slate-300">Client ID State:</strong> {googleClientId ? `${googleClientId.substring(0, 15)}... (len: ${googleClientId.length})` : "EMPTY"}</div>
                        <div><strong className="text-slate-300">Google GSI Loaded:</strong> {typeof (window as any).google !== "undefined" ? "YES" : "NO"}</div>
                      </div>
                      <div className="border-t border-slate-800 pt-1 mt-1 text-slate-500 font-bold text-[9px]">NETWORK CALLS HISTORY:</div>
                      {apiLogs.length === 0 ? (
                        <div className="text-slate-600 italic">No network calls captured yet.</div>
                      ) : (
                        apiLogs.map((log, idx) => (
                          <div key={idx} className="whitespace-pre-wrap break-all border-b border-slate-900/40 pb-1 last:border-0">{log}</div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Google Login Options */}
              <div className="flex flex-col items-center justify-center gap-4 w-full">
                
                {/* Green Trial Sign-Up Button */}
                <button
                  type="button"
                  onClick={() => handleGooglePopupLogin(true)}
                  className="w-full py-3 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs text-center rounded-xl shadow-lg cursor-pointer transition flex items-center justify-center gap-2 shrink-0 hover:scale-[1.01] active:scale-[0.99]"
                >
                  🚀 פתח חשבון התנסות חינם לחודש
                </button>

                {/* White Google Sign-In Button */}
                <button
                  type="button"
                  onClick={() => handleGooglePopupLogin(false)}
                  className={`w-full flex items-center justify-center gap-3 font-bold py-2.5 px-4 rounded-xl border transition-all shadow-md text-xs cursor-pointer hover:scale-[1.01] active:scale-[0.99] ${
                    isLt 
                      ? "bg-white hover:bg-slate-50 text-slate-800 border-slate-200" 
                      : "bg-white hover:bg-slate-100 text-slate-950 border-slate-700/30"
                  }`}
                >
                  <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24">
                    <path fill="#EA4335" d="M12 5.04c1.66 0 3.2.57 4.38 1.69l3.27-3.27C17.67 1.62 14.99 1 12 1 7.35 1 3.37 3.67 1.39 7.56l3.85 2.99c.92-2.76 3.5-4.51 6.76-4.51z"/>
                    <path fill="#4285F4" d="M23.49 12.27c0-.81-.07-1.59-.2-2.35H12v4.51h6.48c-.29 1.48-1.12 2.73-2.37 3.58l3.77 2.92c2.2-2.03 3.61-5.09 3.61-8.66z"/>
                    <path fill="#FBBC05" d="M5.24 14.55c-.24-.72-.38-1.5-.38-2.3s.14-1.58.38-2.3L1.39 7.56C.5 9.36 0 11.45 0 13.63s.5 4.27 1.39 6.07l3.85-2.99c-.24-.72-.38-1.5-.38-2.3z"/>
                    <path fill="#34A853" d="M12 23c3.24 0 5.97-1.07 7.96-2.92l-3.77-2.92c-1.1.74-2.52 1.18-4.19 1.18-3.26 0-5.84-1.75-6.76-4.51L1.39 16.82C3.37 20.71 7.35 23 12 23z"/>
                  </svg>
                  <span>התחברות מהירה עם גוגל (Google Popup)</span>
                </button>

                {/* Google GSI Sign In Button Mounting Point */}
                <div id="google-signin-btn-container" className="flex items-center justify-center min-h-[44px] hidden"></div>

              </div>



              {/* Secure Notice Card */}
              <div className={`px-4 py-3 rounded-xl border text-[11px] text-right leading-relaxed mt-1 w-full ${
                isLt 
                  ? "bg-slate-50 border-slate-200/80 text-slate-500" 
                  : "bg-slate-900/40 border-slate-800/60 text-slate-400"
              }`}>
                💡 <strong>התחברות מאובטחת:</strong> ההרשמה והכניסה מתבצעות באופן מאובטח מול שרתי Google. לתוצאות מיטביות, ודא כי חלונות קופצים (Popups) מאושרים בדפדפן שלך.
              </div>

              {/* Toggle Back to Landing Page & Theme switcher */}
              <div className="flex flex-col gap-2.5 items-center mt-2 border-t border-dashed pt-4 border-slate-200/30">
                <button
                  type="button"
                  onClick={() => setIsLandingPage(true)}
                  className={`text-xs flex items-center justify-center gap-1.5 font-bold transition hover:underline cursor-pointer select-none ${
                    isLt ? "text-slate-500 hover:text-slate-800" : "text-slate-400 hover:text-white"
                  }`}
                >
                  ← חזרה לעמוד הבית וההדגמה המהירה
                </button>

                <button
                  type="button"
                  onClick={() => setTheme(prev => prev === "light" ? "dark" : "light")}
                  className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition flex items-center gap-1.5 cursor-pointer select-none shadow-sm ${
                    isLt 
                      ? "bg-white hover:bg-slate-50 text-slate-700 border-slate-200" 
                      : "bg-[#171A24] hover:bg-slate-800 text-slate-300 border-slate-800"
                  }`}
                  title={theme === "light" ? "עבור למצב כהה" : "עבור למצב בהיר"}
                >
                  {theme === "light" ? <Moon className="w-3.5 h-3.5 text-indigo-500" /> : <Sun className="w-3.5 h-3.5 text-amber-500" />}
                  <span>{theme === "light" ? "עבור למצב כהה 🌙" : "עבור למצב בהיר ☀️"}</span>
                </button>
              </div>

            </div>

            {/* Secure disclaimer brand message */}
            <p className={`text-[10px] text-center mt-6 tracking-wide select-none ${isLt ? "text-slate-500" : "text-slate-600"}`}>
              הרשאות וניהול מפתחות מנוהלים על ידי <strong>עסק חכם</strong>
            </p>
          </motion.div>
        </div>
      );
    }
  }

  // MAIN SYSTEM PANEL (Rendered when authenticated)
  return (
    <div dir={dir} className="min-h-screen bg-[#07070A] font-sans text-slate-300 flex flex-col">
      {/* The help assistant (asks the CRM's help service through /api/help in server.ts) */}
      <HelpWidget
        apiBase="/api/help"
        // Above the web bot's chat bubble (bot-widget.js sits at bottom-right), so the two don't overlap
        buttonClassName="fixed bottom-24 right-4"
        panelBottomClassName="bottom-40"
        fetcher={(url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${sessionToken}` } })}
      />

      {/* Top Banner / Header */}
      <header className="bg-[#0D0E13] text-white shadow-xl border-b border-[#141C2C] shrink-0 select-none">
        <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-4">
          
          <div className="flex items-center gap-3">
            <AppSwitcher token={sessionToken || null} />
            <BusinessSwitcher token={sessionToken || null} />
            <AppSettingsMenu
              showPortalAdmin={true}
              appItems={
                sessionUser?.email === "haim.bar@gmail.com"
                  ? [
                      {
                        label: t("permissions"),
                        onClick: () => {
                          setSecurityGoogleClientId(googleClientId);
                          setSecurityAllowedEmails(allowedEmails);
                          setSecurityBypassUsers(bypassUsers);
                          setSecurityFeedback(null);
                          setShowSecurityModal(true);
                        },
                      },
                    ]
                  : []
              }
              integrationItems={[{ label: "חיבור WhatsApp Business", onClick: () => setShowWhatsAppModal(true) }]}
              onLogout={logout}
            />
            <SmartBusinessLogo size="sm" />
            <div className="h-6 w-px bg-slate-800 self-center hidden md:block mx-1"></div>
            <div>
              <h1 id="app-title" className="text-lg md:text-xl font-extrabold tracking-tight flex items-center gap-2">
                {t("appTitle")}
                <span className="text-[10px] font-bold px-2 py-0.5 bg-sky-500/10 text-sky-400 border border-sky-500/20 rounded-full flex items-center gap-1">
                  ענן עסק חכם <span className="opacity-70 text-[9px] font-mono border-l border-sky-500/30 pl-1.5 ml-0.5">v2.4.5</span>
                </span>
              </h1>
              <p className="text-[11px] text-slate-400 font-medium">{t("appSubtitle")}</p>
            </div>
          </div>

          {/* Connected User Profile Controls */}
          <div className="flex flex-wrap items-center gap-3">
            {/* WhatsApp connection and permissions moved into the ⚙️ menu (next to the app switcher). */}

            {/* Language Selector Dropdown */}
            <div className="relative">
              <button
                onClick={() => setIsLangDropdownOpen(!isLangDropdownOpen)}
                className="p-2 bg-[#171A24] text-slate-300 hover:text-sky-400 rounded-xl border border-slate-800 transition flex items-center gap-1.5 cursor-pointer text-xs font-bold shadow-sm"
                title="בחר שפה / Select Language"
              >
                <Globe className="w-4 h-4 text-sky-400" />
                <span>{languageNames[language].flag} {languageNames[language].name}</span>
              </button>

              {isLangDropdownOpen && (
                <>
                  <div 
                    className="fixed inset-0 z-45" 
                    onClick={() => setIsLangDropdownOpen(false)}
                  />
                  <div className={`absolute ${dir === "rtl" ? "left-0" : "right-0"} mt-2 w-36 bg-[#171A24] border border-slate-800 rounded-xl shadow-2xl z-50 overflow-hidden animate-fadeIn`}>
                    {(Object.keys(languageNames) as Language[]).map((lang) => (
                      <button
                        key={lang}
                        onClick={() => {
                          handleLanguageChange(lang);
                          setIsLangDropdownOpen(false);
                        }}
                        className={`w-full px-4 py-2 text-xs flex items-center justify-between transition-colors ${
                          language === lang 
                            ? "bg-sky-500/10 text-sky-400 font-extrabold" 
                            : "text-slate-300 hover:bg-slate-800"
                        } ${dir === "rtl" ? "text-right" : "text-left"}`}
                      >
                        <span className="flex items-center gap-2">
                          <span className="text-sm">{languageNames[lang].flag}</span>
                          <span>{languageNames[lang].name}</span>
                        </span>
                        {language === lang && <Check className="w-3 h-3 text-sky-400" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Theme Toggle Button */}
            <button
              onClick={() => setTheme(prev => prev === "light" ? "dark" : "light")}
              className="p-2 bg-[#171A24] text-slate-300 hover:text-sky-400 rounded-xl border border-slate-800 transition flex items-center gap-1.5 cursor-pointer text-xs font-bold"
              title={theme === "light" ? "עבור למצב כהה" : "עבור למצב בהיר"}
            >
              {theme === "light" ? (
                <>
                  <Moon className="w-4 h-4 text-indigo-400" />
                  <span className="hidden sm:inline">{t("darkMode")}</span>
                </>
              ) : (
                <>
                  <Sun className="w-4 h-4 text-amber-500" />
                  <span className="hidden sm:inline">{t("lightMode")}</span>
                </>
              )}
            </button>

            {/* User credentials banner */}
            <div className="bg-[#141722] px-3 py-1.5 rounded-xl border border-slate-850 flex items-center gap-2 text-xs">
              {sessionUser?.picture ? (
                <img src={sessionUser.picture} alt="" className="w-5.5 h-5.5 rounded-full border border-sky-500/20" referrerPolicy="no-referrer" />
              ) : (
                <User className="w-5 h-5 text-indigo-400" />
              )}
              <div className="text-right hidden sm:block">
                <span className="font-bold text-slate-100 block text-[11px]">{sessionUser?.name}</span>
                <span className="text-[9px] text-slate-400 font-mono block">{sessionUser?.email}</span>
              </div>
            </div>

            {/* Log out */}
            <button
              onClick={logout}
              className="p-2.5 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 rounded-xl text-red-400 hover:text-red-300 transition cursor-pointer"
              title="התנתק"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6 sm:px-6 lg:px-8 flex flex-col lg:flex-row gap-6">

        {/* Right Sidebar - List of agents */}
        <section className="w-full lg:w-80 shrink-0 flex flex-col gap-4 lg:sticky lg:top-6 lg:h-[calc(100vh-100px)]">
          <div className="bg-[#0C0D12] rounded-xl shadow-lg border border-slate-800 p-4 flex flex-col gap-3 h-full min-h-[480px] lg:min-h-0 overflow-hidden">
            
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-extrabold text-slate-300 flex items-center gap-2">
                <List className="w-4.5 h-4.5 text-sky-400" />
                {t("savedAgents")} ({agents.length})
              </h2>
              
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setWizardStep(1);
                    setWizardBusinessName(businessName || "");
                    setWizardOwnerName(ownerName || "");
                    setWizardBotId(botId || "bot_" + Math.floor(1000 + Math.random() * 9000));
                    setWizardOwnerPhone(ownerPhone || "");
                    setWizardAgentEmail(agentEmail || sessionUser?.email || "");
                    setWizardWebsiteUrl("");
                    setWizardPastedText("");
                    setScrapedText("");
                    setWizardImagesTopic("");
                    setWizardImagesCount(0);
                    setWizardScannedUrl("");
                    setWizardSiteFaqs([]);
                    setExplorerAnalysis("");
                    setGeneratedPrompts(null);
                    setShowWizardModal(true);
                  }}
                  className="h-7 w-[74px] flex items-center justify-center gap-1 text-[10px] bg-gradient-to-r from-amber-600 to-rose-600 hover:from-amber-500 hover:to-rose-500 text-white font-bold rounded-lg border border-amber-700/50 shadow-sm transition-all cursor-pointer"
                  title="מחולל סוכנים (AI Magic)"
                >
                  <Sparkles className="w-3 h-3 text-amber-250 animate-pulse" />
                  <span>{t("generator")}</span>
                </button>
                <button
                  type="button"
                  onClick={createNewAgent}
                  className="h-7 w-[74px] flex items-center justify-center gap-1 text-[10px] bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-lg border border-sky-700/50 shadow-sm transition-all cursor-pointer"
                  title="הוסף סוכן חדש"
                >
                  <Plus className="w-3 h-3" />
                  <span>{t("newAgent")}</span>
                </button>
              </div>
            </div>

            {/* Admin inside a business: its agents only, or every business's */}
            {listBusiness && (() => {
              const activeAgent = agents.find(a => a.id === activeId);
              const otherBusiness = showAllBusinesses && activeAgent && String(activeAgent.tenantId ?? "") !== listBusiness.id;
              return (
                <div className="flex flex-col gap-1.5 bg-[#12141C] p-2 rounded-lg border border-slate-850 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400 truncate">
                      עסק: <span className="text-slate-200 font-bold">{listBusiness.name || listBusiness.id}</span>
                    </span>
                    <label className="flex items-center gap-1 text-slate-300 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={showAllBusinesses}
                        onChange={(e) => {
                          const v = e.target.checked;
                          setShowAllBusinesses(v);
                          try { localStorage.setItem("botapp_show_all_businesses", v ? "1" : "0"); } catch {}
                          if (sessionToken) fetchAgentsFromServer(sessionToken, undefined, v);
                        }}
                      />
                      הצג את כל העסקים
                    </label>
                  </div>
                  {otherBusiness && (
                    <span className="text-slate-500">
                      "{activeAgent.businessName}" {activeAgent.tenantId ? "שייך לעסק אחר" : "לא משויך לעסק"} — שיוך בוטים לעסקים: בפורטל ← ניהול מערכת ← בוטים
                    </span>
                  )}
                </div>
              );
            })()}

            {/* Live Search & Filters */}
            <div className="flex flex-col gap-2">
              <div className="relative">
                <input
                  type="text"
                  placeholder={t("searchAgent")}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-3 pr-9 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-bold focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 text-slate-100 transition placeholder-slate-650"
                />
                <Search className="w-4 h-4 text-slate-500 absolute right-3 top-2.5" />
              </div>

              {/* Status Filter Segmented Button Group */}
              <div className="flex bg-[#12141C] p-0.5 rounded-lg border border-slate-850 gap-0.5 text-[10px] font-bold">
                <button
                  type="button"
                  onClick={() => setStatusFilter("all")}
                  className={`flex-1 py-1.5 rounded-md transition-all cursor-pointer text-center ${
                    statusFilter === "all"
                      ? "bg-slate-800 text-slate-100 shadow-sm border border-slate-700/50"
                      : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  הכל ({agents.length})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter("active")}
                  className={`flex-1 py-1.5 rounded-md transition-all cursor-pointer flex items-center justify-center gap-1 ${
                    statusFilter === "active"
                      ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 shadow-sm"
                      : "text-slate-500 hover:text-emerald-400"
                  }`}
                >
                  <span className={`w-1 h-1 rounded-full bg-emerald-500 ${statusFilter === "active" ? "animate-pulse" : ""}`} />
                  פעילים ({agents.filter(a => a.status === "Active").length})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter("inactive")}
                  className={`flex-1 py-1.5 rounded-md transition-all cursor-pointer flex items-center justify-center gap-1 ${
                    statusFilter === "inactive"
                      ? "bg-slate-800/80 text-slate-300 border border-slate-700/50 shadow-sm"
                      : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  <span className="w-1 h-1 rounded-full bg-slate-500" />
                  לא פעילים ({agents.filter(a => a.status !== "Active").length})
                </button>
              </div>
            </div>

            <hr className="border-slate-850" />

            {/* List scroll container */}
            <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2 space-y-1">
              {filteredAgents.length === 0 ? (
                <div className="text-center py-8 px-4 bg-slate-950/40 rounded-lg border border-dashed border-slate-800 text-xs text-slate-500 font-medium">
                  {searchTerm ? "לא נמצאו סוכנים המתאימים לחיפוש" : "טרם נוספו סוכנים למערכת"}
                </div>
              ) : (
                filteredAgents.map((agent, index) => {
                  const isActive = agent.id === activeId;
                  const isBulkSelected = bulkDeleteMode && bulkSelectedIds.includes(agent.id);
                  return (
                    <div
                      key={agent.id ? `agent-${agent.id}-${index}` : `agent-fallback-${index}`}
                      onClick={() => bulkDeleteMode ? toggleBulkSelected(agent.id) : selectAgent(agent.id)}
                      className={`group relative p-3 rounded-xl border text-right transition-all duration-200 cursor-pointer ${
                        isBulkSelected
                          ? "bg-red-950/40 border-red-500/60 ring-1 ring-red-500/30"
                          : isActive
                          ? "bg-[#181D29] border-sky-500/40 shadow-lg shadow-sky-950/20 ring-1 ring-sky-500/20"
                          : "bg-slate-950/10 hover:bg-[#131722]/30 border-slate-850 text-slate-300"
                      }`}
                    >
                      <div className="flex items-start justify-between">
                        {bulkDeleteMode && (
                          <input
                            type="checkbox"
                            checked={isBulkSelected}
                            onChange={() => toggleBulkSelected(agent.id)}
                            onClick={(e) => e.stopPropagation()}
                            className="mt-0.5 ml-2 w-4 h-4 shrink-0 accent-red-500 cursor-pointer"
                            aria-label={`בחר את ${agent.businessName || "הסוכן"} למחיקה`}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <h3 className={`text-xs font-black truncate ${isActive ? "text-sky-400" : "text-slate-200"}`}>
                            {agent.businessName || "ללא שם עסק"}
                          </h3>
                          <p className="text-[10px] text-slate-500 font-bold mt-0.5 truncate">
                            {agent.ownerName ? `בעלים: ${agent.ownerName}` : "טיוטת סוכן"}
                          </p>
                        </div>
                        
                        <div className="flex items-center gap-1 shrink-0 relative z-10">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleAgentStatus(agent.id);
                            }}
                            className={`text-[9.5px] font-black px-2 py-0.5 rounded-full border transition-all cursor-pointer flex items-center gap-1 ${
                              agent.status === "Active"
                                ? "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border-emerald-500/25"
                                : "bg-slate-500/10 hover:bg-slate-500/20 text-slate-400 border-slate-800"
                            }`}
                            title="לחץ כדי לשנות מצב פעיל/לא פעיל (Active / Not Active)"
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${
                              agent.status === "Active" ? "bg-emerald-500 animate-pulse" : "bg-slate-500"
                            }`} />
                            {agent.status === "Active" ? "פעיל" : "לא פעיל"}
                          </button>
                          {(sessionUser?.email === "haim.bar@gmail.com" || !agent.lastSyncedAt) && (
                            <button
                              type="button"
                              onClick={(e) => triggerDeleteAgent(agent.id, e)}
                              className="p-1 text-slate-500 hover:text-red-400 hover:bg-red-500/10 rounded-md transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                              title={!agent.lastSyncedAt ? "מחק סוכן לא פעיל" : "מחק סוכן"}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between gap-2 text-[9px] text-slate-550 font-mono flex-wrap pt-2 border-t border-slate-850/60">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="flex items-center gap-1">
                            <Bot className="w-3 h-3 text-slate-500" />
                            {agent.botId || "N/A"}
                          </span>
                          {waNumbers[agent.id] ? (
                            <span className="flex items-center gap-1 text-emerald-400" title="מספר הוואטסאפ שהבוט עונה עליו (מהפורטל)">
                              <MessageSquare className="w-3 h-3 text-emerald-500" />
                              <bdi dir="ltr">{waNumbers[agent.id].phone || `ID ${waNumbers[agent.id].phoneNumberId}`}</bdi>
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 text-slate-500" title="לעסק של הבוט אין מספר וואטסאפ בפורטל">
                              <MessageSquare className="w-3 h-3 text-slate-600" />
                              אין וואטסאפ
                            </span>
                          )}
                          {agent.ownerPhone && (
                            <span className="flex items-center gap-1" title="הטלפון של הבעלים — לשם נשלחות ההתראות. זה לא המספר שהבוט עונה עליו">
                              <Smartphone className="w-3 h-3 text-slate-500" />
                              בעלים <bdi dir="ltr">{agent.ownerPhone}</bdi>
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEmbedTargetAgent(agent);
                            setShowEmbedModal(true);
                            setEmbedCopied(false);
                          }}
                          className="px-2 py-0.5 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border border-sky-500/30 rounded-md text-[9px] font-bold transition flex items-center gap-1 cursor-pointer"
                          title="קח קוד להטמעה בדף/אתר האינטרנט שלך"
                        >
                          <Code className="w-2.5 h-2.5 text-sky-400" />
                          <span>קוד הטמעה 🌐</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Quick Actions */}
            <div className="pt-2 border-t border-slate-850 flex flex-col gap-2">
              <div className="flex gap-2">
                {isPlatformAdminUser && (
                <button
                  type="button"
                  onClick={duplicateAgent}
                  title="יצירת בוט חדש עם אותו ידע — למשל לסניף, עם CRM, יומן ומספר משלו"
                  className="flex-1 py-1.5 text-[10px] bg-[#141822] text-slate-300 hover:bg-[#1E2433] font-bold rounded-lg transition-colors flex items-center justify-center gap-1 border border-slate-800 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  שכפל בוט
                </button>
                )}
                {sessionUser?.email === "haim.bar@gmail.com" && agents.length > 1 && !bulkDeleteMode && (
                  <button
                    type="button"
                    onClick={() => { setBulkDeleteMode(true); setBulkSelectedIds([]); }}
                    className="flex-1 py-1.5 text-[10px] bg-[#141822] text-slate-300 hover:bg-[#1E2433] font-bold rounded-lg transition-colors flex items-center justify-center gap-1 border border-slate-800 cursor-pointer"
                    title="בחר כמה סוכנים ומחק אותם בבת אחת"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    מחיקה מרובה
                  </button>
                )}
              </div>
              {bulkDeleteMode && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={executeBulkDelete}
                    disabled={bulkSelectedIds.length === 0}
                    className="flex-1 py-1.5 text-[10px] bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-black rounded-lg transition-colors flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    מחק נבחרים ({bulkSelectedIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={exitBulkDeleteMode}
                    className="px-3 py-1.5 text-[10px] bg-[#141822] text-slate-300 hover:bg-[#1E2433] font-bold rounded-lg transition-colors border border-slate-800 cursor-pointer"
                  >
                    ביטול
                  </button>
                </div>
              )}
              
              <button
                type="button"
                onClick={() => handlePullAllAgentsFromN8n()}
                disabled={isPullingAll}
                className="w-full py-2 text-[10px] bg-slate-900 border border-slate-850 hover:bg-slate-850 disabled:bg-slate-950 disabled:text-slate-600 text-sky-450 font-black rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer shadow-sm hover:shadow-[0_0_12px_rgba(56,189,248,0.15)]"
                title="טען וסנכרן את כל רשימת הפרויקטים מהשרת"
              >
                {isPullingAll ? (
                  <>
                    <svg className="animate-spin h-3.5 w-3.5 text-sky-400" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    טוען פרויקטים...
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    סנכרן ומשוך את כל הפרויקטים 🔄
                  </>
                )}
              </button>
            </div>

          </div>
        </section>

        {/* Middle Main Working Workspace */}
        <section className="flex-1 flex flex-col gap-6">
          
          {agents.length === 0 ? (
            <div className="bg-[#0C0D12] rounded-xl border border-slate-800 p-8 flex flex-col items-center justify-center text-center gap-6 min-h-[450px]">
              <div className="p-4 bg-sky-500/10 rounded-full border border-sky-500/20 text-sky-400">
                <Bot className="w-10 h-10 animate-bounce" />
              </div>
              <div className="max-w-md flex flex-col gap-2">
                <h2 className="text-lg font-black text-white" dir="rtl">ברוך הבא למערכת הסוכנים של SmartEsek! 🚀</h2>
                <p className="text-xs text-slate-400 leading-relaxed font-semibold" dir="rtl">
                  כעת אין לך סוכנים פעילים במערכת. באפשרותך להקים סוכן חדש אחד על מנת להתחיל.
                </p>
              </div>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full max-w-lg mt-2">
                <button
                  type="button"
                  onClick={() => {
                    setWizardStep(1);
                    setWizardBusinessName("");
                    setWizardOwnerName("");
                    setWizardBotId("bot_" + Math.floor(1000 + Math.random() * 9000));
                    setWizardOwnerPhone("");
                    setWizardAgentEmail(sessionUser?.email || "");
                    setWizardWebsiteUrl("");
                    setWizardPastedText("");
                    setScrapedText("");
                    setWizardImagesTopic("");
                    setWizardImagesCount(0);
                    setWizardScannedUrl("");
                    setWizardSiteFaqs([]);
                    setExplorerAnalysis("");
                    setGeneratedPrompts(null);
                    setShowWizardModal(true);
                  }}
                  className="p-5 bg-[#0e1017] hover:bg-[#121520] border border-slate-800 hover:border-indigo-500/40 rounded-2xl flex flex-col items-center gap-3 transition duration-200 hover:shadow-lg hover:shadow-indigo-500/5 cursor-pointer text-right group"
                  dir="rtl"
                >
                  <div className="p-3 bg-amber-500/10 rounded-xl border border-amber-500/20 text-amber-400 group-hover:scale-110 transition duration-200">
                    <Sparkles className="w-5 h-5 animate-pulse" />
                  </div>
                  <div>
                    <h3 className="text-xs font-black text-slate-200">מחולל סוכנים (AI Magic) ✨</h3>
                    <p className="text-[10px] text-slate-400 mt-1 font-semibold leading-relaxed">
                      הקמת הסוכן באמצעות אשף בינה מלאכותית חכם שינתח את העסק שלך וייצור הנחיות מדויקות.
                    </p>
                  </div>
                </button>
                
                <button
                  type="button"
                  onClick={createNewAgent}
                  className="p-5 bg-[#0e1017] hover:bg-[#121520] border border-slate-800 hover:border-sky-500/30 rounded-2xl flex flex-col items-center gap-3 transition duration-200 hover:shadow-lg hover:shadow-sky-500/5 cursor-pointer text-right group"
                  dir="rtl"
                >
                  <div className="p-3 bg-sky-500/10 rounded-xl border border-sky-500/20 text-sky-400 group-hover:scale-110 transition duration-200">
                    <Plus className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-xs font-black text-slate-200">הקמה ידנית מהירה ✍️</h3>
                    <p className="text-[10px] text-slate-400 mt-1 font-semibold leading-relaxed">
                      יצירת פרופיל סוכן ריק והזנת הפרטים והנחיות השיחה בצורה עצמאית וידנית.
                    </p>
                  </div>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Main Configuration Card Form */}
              <div className="bg-[#0C0D12] rounded-xl shadow-lg border border-slate-800 p-6 flex flex-col gap-5">

            {/* Sync Feedback messages panel */}
            <AnimatePresence>
              {syncStatus !== "idle" && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  className={`p-3.5 rounded-xl border flex items-start gap-3.5 text-xs ${
                    syncStatus === "success" 
                      ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-300" 
                      : "bg-red-500/10 border-red-500/20 text-red-300"
                  }`}
                  dir="rtl"
                >
                  {syncStatus === "success" ? (
                    <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1 text-right">
                    <h4 className="font-extrabold">{syncStatus === "success" ? "הסנכרון בוצע בהצלחה!" : "הפעולה נכשלה"}</h4>
                    <p className="text-[11px] text-slate-350 mt-1 font-medium leading-relaxed">{syncMessage}</p>
                    
                    {syncStatus === "success" && (
                      <span className="text-[9px] text-slate-500 font-mono block mt-1">
                        עודכן לאחרונה בשעה: {new Date().toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Mobile Prominent Quick-Access to Brain of the Bot */}
            <div className="sm:hidden w-full flex flex-col gap-2" dir="rtl">
              <button
                type="button"
                onClick={() => {
                  if (!leaveSmartBotOk()) return;
                  setAgentPanelTab("prompt");
                  setActiveModalTab("botIdentity");
                  const currentAgent = agents.find(a => a.id === activeId);
                  if (currentAgent) {
                    setPromptBuilderBackup(JSON.parse(JSON.stringify(currentAgent)));
                  }
                  setShowPromptBuilder(true);
                }}
                className="w-full py-3 px-4 bg-gradient-to-r from-sky-600 via-indigo-600 to-purple-600 hover:from-sky-500 hover:to-purple-500 text-white font-black rounded-2xl text-xs flex items-center justify-between shadow-lg shadow-sky-500/20 border border-sky-400/30 cursor-pointer active:scale-[0.98] transition-all"
              >
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-white/15 rounded-xl">
                    <Sparkles className="w-4 h-4 text-amber-300 animate-pulse" />
                  </div>
                  <div className="text-right">
                    <span className="block font-black text-white text-xs">🧠 השכל של הסוכן (פרומפט מלא)</span>
                    <span className="block text-[10px] text-sky-150 font-normal">לחץ כאן לעריכת 12 קטעי ההנחיות והאישיות</span>
                  </div>
                </div>
                <span className="px-2.5 py-1 bg-white/20 rounded-lg text-[10px] font-black shrink-0">פתח עכשיו 🪄</span>
              </button>
            </div>

            {/* Agent Panel Tabs */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-850 pb-2 sm:pb-0" dir="rtl">
              {/* Mobile 2x2 Grid Tabs (No scrolling needed!) */}
              <div className="grid grid-cols-2 gap-2 sm:hidden w-full">
                {[
                  { key: "prompt" as const, label: "🧠 השכל של הסוכן", icon: Sparkles, isHighlight: true },
                  { key: "chats" as const, label: "💬 לוג שיחות", icon: MessageSquare, isHighlight: false },
                  { key: "general" as const, label: "📄 פרטי הסוכן", icon: FileText, isHighlight: false },
                  { key: "whatsapp" as const, label: "📱 וואטסאפ", icon: Smartphone, isHighlight: false },
                  { key: "smartbot" as const, label: "🤖 הבוט החכם", icon: Bot, isHighlight: false }
                ].map(tab => {
                  const TabIcon = tab.icon;
                  const isTabActive = agentPanelTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        if (tab.key !== agentPanelTab && !leaveSmartBotOk()) return;
                        setAgentPanelTab(tab.key);
                        if (tab.key === "prompt") {
                          setActiveModalTab("botIdentity");
                          const currentAgent = agents.find(a => a.id === activeId);
                          if (currentAgent) {
                            setPromptBuilderBackup(JSON.parse(JSON.stringify(currentAgent)));
                          }
                          setShowPromptBuilder(true);
                        }
                      }}
                      className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center justify-center gap-1.5 border select-none ${
                        isTabActive
                          ? tab.isHighlight
                            ? "bg-gradient-to-r from-sky-600/30 to-indigo-600/30 text-sky-200 border-sky-400 shadow-sm ring-1 ring-sky-400/20"
                            : "bg-sky-500/15 text-sky-300 border-sky-400 shadow-sm"
                          : tab.isHighlight
                            ? "bg-[#141829] text-sky-300 border-sky-500/40 hover:bg-[#1a2035]"
                            : "bg-[#11131a] text-slate-400 hover:text-slate-200 border-slate-800"
                      }`}
                    >
                      <TabIcon className={`w-3.5 h-3.5 ${tab.isHighlight ? "text-sky-400" : ""}`} />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Desktop Desktop Tab Strip */}
              <div className="hidden sm:flex items-center gap-1 overflow-x-auto scrollbar-none">
                {[
                  { key: "prompt" as const, label: "השכל של הסוכן (פרומפט) 🧠", icon: Sparkles, isHighlight: true },
                  { key: "chats" as const, label: "לוג שיחות", icon: MessageSquare, isHighlight: false },
                  { key: "general" as const, label: "פרטי הסוכן", icon: FileText, isHighlight: false },
                  { key: "whatsapp" as const, label: "וואטסאפ הגדרות", icon: Smartphone, isHighlight: false },
                  { key: "smartbot" as const, label: "הבוט החכם 🤖", icon: Bot, isHighlight: false }
                ].map(tab => {
                  const TabIcon = tab.icon;
                  const isTabActive = agentPanelTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        if (tab.key !== agentPanelTab && !leaveSmartBotOk()) return;
                        setAgentPanelTab(tab.key);
                        if (tab.key === "prompt") {
                          setActiveModalTab("botIdentity");
                          const currentAgent = agents.find(a => a.id === activeId);
                          if (currentAgent) {
                            setPromptBuilderBackup(JSON.parse(JSON.stringify(currentAgent)));
                          }
                          setShowPromptBuilder(true);
                        }
                      }}
                      className={`shrink-0 px-3.5 py-2.5 text-[11px] font-black transition-colors cursor-pointer flex items-center gap-1.5 select-none border-b-2 -mb-px ${
                        isTabActive
                          ? "text-sky-300 border-sky-400 bg-sky-500/5"
                          : tab.isHighlight
                            ? "text-sky-400 hover:text-sky-300 border-transparent bg-sky-500/10 rounded-t-lg"
                            : "text-slate-400 hover:text-slate-200 border-transparent"
                      }`}
                    >
                      <TabIcon className={`w-3.5 h-3.5 ${tab.isHighlight ? "text-amber-300" : ""}`} />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Workspace Action Controls */}
              <div className="flex items-center justify-between sm:justify-end gap-2 mb-1.5 shrink-0 w-full sm:w-auto mt-1 sm:mt-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-800/60">
                <button
                  type="button"
                  onClick={() => {
                    const currentAgent = agents.find(a => a.id === activeId);
                    if (currentAgent) {
                      setEmbedTargetAgent(currentAgent);
                      setShowEmbedModal(true);
                      setEmbedCopied(false);
                    }
                  }}
                  className="flex-1 sm:flex-initial px-3 py-2 sm:py-1.5 rounded-lg text-[10.5px] sm:text-[10px] font-black bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30 text-indigo-300 transition duration-200 cursor-pointer flex items-center justify-center gap-1.5 select-none"
                  title="קח קוד להטמעה של בוט Webi באתר שלך"
                >
                  <Code className="w-3.5 h-3.5 text-indigo-400" />
                  <span>קוד הטמעה 🌐</span>
                </button>

                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={async () => {
                    await saveAgentsToServer(agents, sessionToken, false);
                    await handleSyncToWebhook();
                  }}
                  className={`flex-1 sm:flex-initial px-4 py-2 sm:py-1.5 rounded-lg text-[10.5px] sm:text-[10px] font-black transition duration-200 cursor-pointer flex items-center justify-center gap-1.5 border select-none ${
                    dirtyAgents[activeId]
                      ? "bg-emerald-600 hover:bg-emerald-500 border-emerald-500/30 text-white animate-pulse"
                      : "bg-[#161821] hover:bg-[#1a1c27] border-slate-800 text-slate-350"
                  }`}
                >
                  <Save className={`w-3.5 h-3.5 ${dirtyAgents[activeId] ? "text-emerald-100" : "text-slate-450"}`} />
                  <span>{isSyncing ? "מסנכרן..." : dirtyAgents[activeId] ? "שמור 💾" : "שמור ✓"}</span>
                </button>
              </div>
            </div>

            {agentPanelTab === "general" && (
            <>
            {/* Responsive grid for input elements */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-b border-slate-850/50 pb-5">
              
              {/* Bot Name */}
              <div className="flex flex-col gap-1.5 col-span-1 md:col-span-2">
                <label className="text-xs font-black text-sky-400 flex items-center gap-1.5">
                  <Bot className="w-3.5 h-3.5 text-sky-450" />
                  שם הבוט (שדה חובה בקובץ/ענן/webhook) <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    placeholder="הזן שם עבור הבוט (לדוגמה: אופטיקה רונן _ מכירות)"
                    value={name}
                    onChange={(e) => {
                      handleFieldChange("name", e.target.value);
                      setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
                    }}
                    className="w-full px-3.5 py-2 border rounded-lg text-xs font-bold focus:outline-none transition placeholder-slate-600 pl-24 bg-[#161821] border-sky-900/30 text-white focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500"
                    required
                  />
                  {!name && (
                    <span className="absolute left-3.5 top-2.5 text-[9px] text-slate-500 pointer-events-none font-bold" dir="rtl">
                      ברירת מחדל: {businessName || "[שם העסק]"} _ {agentType === "support" ? "תמיכה טכנית" : "מכירות"}
                    </span>
                  )}
                </div>
              </div>

              {/* Bot Agent Type Selection */}
              <div className="flex flex-col gap-2 col-span-1 md:col-span-3 mt-1" dir="rtl">
                <label className="text-xs font-black text-sky-400 flex items-center gap-1.5 select-none">
                  <Sliders className="w-3.5 h-3.5 text-sky-450" />
                  <span>סוג הסוכן הדיגיטלי (סוכן ברירת מחדל):</span>
                  <span className="text-red-500 font-bold">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Sales Agent Button/Card */}
                  <button
                    type="button"
                    onClick={() => {
                      handleFieldChange("agentType", "sales");
                      setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
                    }}
                    className={`p-4 rounded-2xl border text-right transition-all duration-200 flex flex-col gap-1.5 select-none active:scale-[0.98] outline-none ${
                      agentType === "sales"
                        ? "bg-indigo-600/10 border-indigo-500 text-indigo-300 font-bold shadow-lg shadow-indigo-600/5 ring-1 ring-indigo-500/10 cursor-pointer"
                        : "bg-[#13141f]/40 border-slate-800 text-slate-400 hover:bg-[#181a29]/60 hover:text-slate-300 cursor-pointer"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="text-xl">💼</span>
                      <span className="text-xs font-black select-none">סוכן שיווק ומכירות 🚀</span>
                    </div>
                    <span className="text-[11px] text-slate-400 leading-relaxed font-semibold pr-8 select-none">
                      סוכן דינמי החותר להשארת פרטים, תיאום שיעורי התנסות או פגישות, חיוג ושירות לקוחות יזום.
                    </span>
                  </button>

                  {/* Support Agent Button/Card */}
                  <button
                    type="button"
                    onClick={() => {
                      handleFieldChange("agentType", "support");
                      setDirtyAgents(prev => ({ ...prev, [activeId]: true }));
                    }}
                    className={`p-4 rounded-2xl border text-right transition-all duration-200 flex flex-col gap-1.5 select-none active:scale-[0.98] outline-none ${
                      agentType === "support"
                        ? "bg-indigo-600/10 border-indigo-500 text-indigo-300 font-bold shadow-lg shadow-indigo-600/5 ring-1 ring-indigo-500/10 cursor-pointer"
                        : "bg-[#13141f]/40 border-slate-800 text-slate-400 hover:bg-[#181a29]/60 hover:text-slate-300 cursor-pointer"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="text-xl">🛠️</span>
                      <span className="text-xs font-black select-none">סוכן תמיכה טכנית ושירות 🛠️</span>
                    </div>
                    <span className="text-[11px] text-slate-400 leading-relaxed font-semibold pr-8 select-none">
                      עוזר אישי המעניק מענה לשאלות נפוצות, פתרון בעיות, הסבר על השירותים והכוונת לקוחות.
                    </span>
                  </button>
                </div>
              </div>

            </div>

            {/* Responsive grid for original business elements */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              
              {/* Business Name */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <Building className="w-3.5 h-3.5 text-slate-500" />
                  שם העסק <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="לדוגמה: אופטיקה רונן"
                  value={businessName}
                  onChange={(e) => handleFieldChange("businessName", e.target.value)}
                  className="w-full px-3.5 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-bold focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 text-white transition placeholder-slate-600"
                  required
                />
              </div>

              {/* Owner Name */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <User className="w-3.5 h-3.5 text-slate-500" />
                  שם בעל העסק <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="לדוגמה: ישראל ישראלי"
                  value={ownerName}
                  onChange={(e) => handleFieldChange("ownerName", e.target.value)}
                  className="w-full px-3.5 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-bold focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 text-white transition placeholder-slate-600"
                  required
                />
              </div>

              {/* Associated Email (permissions) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5 text-slate-500" />
                  אימייל משויך לסוכן <span className="text-[10px] text-slate-400 font-normal">(להרשאות וגישה)</span>
                </label>
                <input
                  type="email"
                  placeholder="לדוגמה: agent@gmail.com"
                  value={agentEmail}
                  onChange={(e) => handleFieldChange("agentEmail", e.target.value)}
                  className="w-full px-3.5 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-bold focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 text-white transition placeholder-slate-600 font-mono"
                  required
                />
                <span className="text-[10px] text-slate-400 leading-normal">
                  מאפשר לקבוע איזה משתמש יוכל לגשת ולערוך את סוכן ה-AI הזה.
                </span>
              </div>

              {/* Owner Phone */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <Smartphone className="w-3.5 h-3.5 text-slate-500" />
                  טלפון בעל העסק <span className="text-red-500 font-bold">*</span>:
                </label>
                <CountryPhoneInput
                  id="ownerPhone"
                  value={ownerPhone}
                  onChange={(val, isValid, error) => {
                    handleFieldChange("ownerPhone", val);
                    setOwnerPhoneError(error);
                  }}
                  placeholder="רשום טלפון ללא קידומת (למשל: 054-7866119)"
                  isLt={false}
                />
              </div>

              {/* Bot ID */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <Bot className="w-3.5 h-3.5 text-slate-500" />
                  Bot ID <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    placeholder="לדוגמה: bot_98432"
                    value={botId}
                    onChange={(e) => handleFieldChange("botId", e.target.value)}
                    className="w-full pl-9 pr-3.5 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 transition bg-[#161821] border-slate-800 text-sky-400"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(botId);
                    }}
                    className="absolute left-2.5 top-2 p-1 hover:bg-slate-800 rounded text-slate-500 hover:text-sky-400 transition"
                    title="העתק מזהה בוט"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* WhatsApp Instance */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  WhatsApp Instance <span className="text-xs text-slate-550">(שם מופע)</span>
                </label>
                <input
                  type="text"
                  placeholder="לדוגמה: marketing_whatsapp"
                  value={whatsappInstance}
                  onChange={(e) => handleFieldChange("whatsappInstance", e.target.value)}
                  className="w-full px-3.5 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 transition placeholder-slate-650 bg-[#161821] border-slate-800 text-white"
                />
              </div>

              {/* SendPulse Bot ID */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  SendPulse Bot ID
                </label>
                <input
                  type="text"
                  placeholder="מזהה הבוט ב-SendPulse"
                  value={sendPulseBotId}
                  onChange={(e) => handleFieldChange("sendPulseBotId", e.target.value)}
                  className="w-full px-3.5 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 transition placeholder-slate-650 bg-[#161821] border-slate-800 text-white"
                />
              </div>

              {/* Key */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1">
                  <Key className="w-3.5 h-3.5 text-slate-500" />
                  Key <span className="text-xs text-sky-500">(מפתח אבטחה)</span>
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    placeholder="הקש קוד או מפתח..."
                    value={key}
                    onChange={(e) => handleFieldChange("key", e.target.value)}
                    className="w-full pl-9 pr-3.5 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 transition bg-[#161821] border-slate-800 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey(!showKey)}
                    className="absolute left-2.5 top-2 p-1 hover:bg-slate-850 rounded text-slate-500 hover:text-sky-400 transition"
                    title={showKey ? "הסתר מזהה" : "הצג מזהה"}
                  >
                    {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* Lead Follow Up Days */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-500" />
                  <span>זמן למעקב אחרי ליד בימים</span>
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min="1"
                    max="90"
                    placeholder="מחדל: 3 ימים"
                    value={leadFollowUpDays}
                    onChange={(e) => handleFieldChange("leadFollowUpDays", e.target.value)}
                    className="w-full pl-12 pr-3.5 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 text-white transition placeholder-[#3e4256]"
                  />
                  <div className="absolute left-3 top-2 text-[10px] text-slate-500 font-bold select-none pointer-events-none">
                    ימים
                  </div>
                </div>
                <p className="text-[10px] text-slate-500 leading-normal">
                  הכנס את מספר הימים שהמערכת תמתין לפני שתשלח הודעת מעקב (Follow-up) אוטומטית לליד שלא הגיב.
                </p>
              </div>

              {/* Bot Active/Inactive Status Selector */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${status === "Active" ? "bg-emerald-500 animate-pulse" : "bg-slate-500"}`} />
                  <span>סטטוס פעילות הבוט (Status)</span>
                </label>
                <div className="flex bg-[#161821] p-1 rounded-lg border border-slate-800">
                  <button
                    type="button"
                    onClick={() => handleFieldChange("status", "Active")}
                    className={`flex-1 py-1.5 text-xs font-black rounded-md transition-all cursor-pointer ${
                      status === "Active"
                        ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 shadow"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    פעיל (Active)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFieldChange("status", "Not Active")}
                    className={`flex-1 py-1.5 text-xs font-black rounded-md transition-all cursor-pointer ${
                      status === "Not Active"
                        ? "bg-slate-800 text-slate-300 border border-slate-700 shadow"
                        : "text-slate-500 hover:text-slate-350"
                    }`}
                  >
                    לא פעיל (Not Active)
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 leading-normal">
                  בוט במצב <strong>פעיל</strong> יגיב ללקוחות. שים לב שלא ניתן להפעיל שני בוטים על אותו מספר WhatsApp בו זמנית — הפעלת בוט תכבה בוט אחר שמחובר לאותו מספר.
                </p>
              </div>

            </div>

            </>
            )}

            {agentPanelTab === "whatsapp" && (
            <>
            {/* WhatsApp Business API Connection Card */}
            <div className="pt-4 mt-2 border-t border-slate-850 flex flex-col sm:flex-row items-center justify-between gap-4 bg-emerald-950/10 p-4 rounded-xl border border-emerald-500/20">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-emerald-500/10 rounded-xl border border-emerald-500/20 shadow-inner shrink-0 text-emerald-400">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div className="text-right">
                  <h3 className="text-xs font-black text-white flex items-center gap-2">
                    <span>חיבור WhatsApp Business (Cloud API & n8n) 💬</span>
                    {agents.find(a => a.id === activeId)?.whatsappConfig?.phoneNumberId ? (
                      <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-full font-bold">מחובר 🟢</span>
                    ) : (
                      <span className="text-[9px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-bold">טרם חוברו הגדרות 🟡</span>
                    )}
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5 font-medium font-sans">
                    חיבור WhatsApp Embedded Signup מול Meta, ניהול Phone Number ID, System User Access Token, WABA ID ו-Code עבור n8n
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowWhatsAppModal(true)}
                className="w-full sm:w-auto px-5 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-xl text-xs transition duration-200 cursor-pointer shadow-md shadow-emerald-500/10 flex items-center justify-center gap-2 shrink-0"
              >
                <Smartphone className="w-4 h-4 text-emerald-200" />
                <span>הגדרות חיבור WhatsApp 📱</span>
              </button>
            </div>

            </>
            )}

            {agentPanelTab === "smartbot" && activeId && (
              <NativeBotPanel
                agentId={activeId}
                stopped={agents.find(a => a.id === activeId)?.status === "Not Active"}
                request={(url, init) =>
                  apiFetch(url, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionToken}`, ...(init?.headers || {}) } })
                }
              />
            )}

            {agentPanelTab === "prompt" && (
            <>
            {/* Fallback shown only if the prompt builder overlay was closed while this tab stays selected */}
            <div className="pt-4 mt-2 border-t border-slate-850 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-sky-500/10 rounded-xl border border-sky-500/20 shadow-inner overflow-hidden flex-shrink-0">
                  <Sparkles className="w-5 h-5 text-sky-400" />
                </div>
                <div className="text-right">
                  <h3 className="text-xs font-black text-white flex items-center gap-2">
                    <span>השכל של הסוכן (פרומפט) 🧠</span>
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5 font-medium font-sans">ערוך ואפיין את 9 חלקי הפרומפט המקצועיים ליצירת ההתנהגות המדויקת של הסוכן</p>
                </div>
              </div>
              
              <button
                type="button"
                onClick={() => {
                  setActiveModalTab("botIdentity");
                  const currentAgent = agents.find(a => a.id === activeId);
                  if (currentAgent) {
                    setPromptBuilderBackup(JSON.parse(JSON.stringify(currentAgent)));
                  }
                  setShowPromptBuilder(true);
                }}
                className="w-full sm:w-auto px-5 py-2.5 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white font-black rounded-xl text-xs transition duration-200 cursor-pointer shadow-md shadow-sky-500/10 flex items-center justify-center gap-2"
              >
                <Sparkles className="w-3.5 h-3.5 text-sky-200 shrink-0" />
                <span>פתח שוב 🪄</span>
              </button>
            </div>
            </>
            )}

          </div>

          {/* LIVE CHATS VIEW PANEL */}
          {agentPanelTab === "chats" && (
          <div className="bg-[#0C0D12] rounded-xl shadow-lg border border-slate-800 p-6 flex flex-col gap-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-850 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 bg-sky-500/10 rounded-lg border border-sky-500/20">
                  <MessageSquare className="w-5 h-5 text-sky-400" />
                </div>
                <div>
                  <h2 className="text-sm font-black text-white flex items-center gap-1.5">
                    <span>צופה שיחות ואינטראקציות בזמן אמת</span>
                    <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full font-bold">פעיל 🟢</span>
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5 font-medium">עקוב אחר השיחות של הבוט עם הלקוחות, פתח פרטים טכניים ונהל היסטוריה</p>
                  <p className="text-[10px] text-slate-500 mt-1 font-mono">נטענו {chats.length} הודעות גולמיות · {chatSessions.length} שיחות מקובצות</p>
                </div>
              </div>

              {/* Action buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setChatsRefreshTrigger(prev => prev + 1)}
                  className="px-3 py-1.5 bg-[#161821] hover:bg-[#1C1F2B] border border-slate-800 text-slate-300 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                  title="רענן רשימת שיחות והודעות"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isChatsLoading ? "animate-spin text-sky-400" : "text-slate-400"}`} />
                  <span>רענן הודעות</span>
                </button>
              </div>
            </div>

            {/* Layout for Chats */}
            {isChatsLoading && chats.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-3 text-slate-400">
                <svg className="animate-spin h-6 w-6 text-sky-400" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                <span className="text-xs font-bold font-sans">טוען היסטוריית שיחות מהשרת...</span>
              </div>
            ) : chatSessions.length === 0 ? (
              <div className="bg-[#10121a]/50 rounded-xl p-8 border border-dashed border-slate-800 flex flex-col items-center text-center gap-4 my-4">
                <div className="p-4 bg-slate-900/50 rounded-full border border-slate-800 text-slate-500">
                  <MessageSquare className="w-8 h-8" />
                </div>
                <div className="flex flex-col items-center gap-3">
                  <h3 className="text-sm font-extrabold text-slate-200">אין שיחות שמורות בבוט זה עדיין</h3>
                  <button
                    type="button"
                    onClick={() => setChatsRefreshTrigger(prev => prev + 1)}
                    className="mt-1 px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer shadow-md"
                  >
                    <RefreshCw className={`w-4 h-4 ${isChatsLoading ? "animate-spin" : ""}`} />
                    <span>רענן שיחות</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 grid-rows-[300px_1fr] md:grid-rows-1 border border-slate-850 rounded-xl overflow-hidden min-h-[500px] max-h-[650px] bg-[#07080c]">
                
                {/* Conversations Sidebar (1/3 width) */}
                <div className="border-l border-slate-850 bg-[#090a0f] flex flex-col h-full overflow-hidden">
                  
                  {/* Search and metadata */}
                  <div className="p-3 border-b border-slate-850 flex flex-col gap-2.5 bg-[#090a0f]">
                    {/* Search input */}
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="חפש טלפון או שם..."
                        value={chatsSearchTerm}
                        onChange={(e) => setChatsSearchTerm(e.target.value)}
                        className="w-full pr-8 pl-3 py-1.5 bg-[#12141c] border border-slate-800 rounded-lg text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-sky-500 transition"
                      />
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-2.5" />
                      {chatsSearchTerm && (
                        <button
                          onClick={() => setChatsSearchTerm("")}
                          className="absolute left-2.5 top-2.5 text-slate-500 hover:text-slate-300"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Source Channel Filter Tabs (הכל - ברירת מחדל, WEB, וואטסאפ, תגובות FB) */}
                    <div className="grid grid-cols-4 gap-1 p-1 bg-[#10121a] rounded-lg border border-slate-850">
                      {/* הכל */}
                      <button
                        type="button"
                        onClick={() => setChatSourceFilter("all")}
                        className={`px-1.5 py-1.5 rounded-md text-[11px] font-bold transition flex items-center justify-center gap-1 cursor-pointer select-none ${
                          chatSourceFilter === "all"
                            ? "bg-slate-700 text-white shadow-sm border border-slate-600"
                            : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
                        }`}
                        title="הצג את כל השיחות (ברירת מחדל)"
                      >
                        <span className="truncate">{t("filterAll")}</span>
                        <span className={`text-[9px] px-1 py-0.2 rounded-full font-mono font-bold shrink-0 ${
                          chatSourceFilter === "all" ? "bg-slate-900 text-slate-200" : "bg-slate-850 text-slate-400"
                        }`}>
                          {chatSessionsCounts.all}
                        </span>
                      </button>

                      {/* WEB */}
                      <button
                        type="button"
                        onClick={() => setChatSourceFilter("web")}
                        className={`px-1.5 py-1.5 rounded-md text-[11px] font-bold transition flex items-center justify-center gap-1 cursor-pointer select-none ${
                          chatSourceFilter === "web"
                            ? "bg-sky-500/25 text-sky-200 shadow-sm border border-sky-500/50 font-black"
                            : "text-slate-400 hover:text-sky-300 hover:bg-sky-500/10"
                        }`}
                        title="שיחות מתוסף האתר (WEB)"
                      >
                        <span className="text-xs">🌐</span>
                        <span className="truncate">{t("filterWeb")}</span>
                        <span className={`text-[9px] px-1 py-0.2 rounded-full font-mono font-bold shrink-0 ${
                          chatSourceFilter === "web" ? "bg-sky-950 text-sky-300 border border-sky-800/60" : "bg-slate-850 text-slate-400"
                        }`}>
                          {chatSessionsCounts.web}
                        </span>
                      </button>

                      {/* וואטסאפ */}
                      <button
                        type="button"
                        onClick={() => setChatSourceFilter("whatsapp")}
                        className={`px-1.5 py-1.5 rounded-md text-[11px] font-bold transition flex items-center justify-center gap-1 cursor-pointer select-none ${
                          chatSourceFilter === "whatsapp"
                            ? "bg-emerald-500/25 text-emerald-200 shadow-sm border border-emerald-500/50 font-black"
                            : "text-slate-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                        }`}
                        title="שיחות מ-WhatsApp"
                      >
                        <span className="text-xs">💬</span>
                        <span className="truncate">{t("filterWhatsApp")}</span>
                        <span className={`text-[9px] px-1 py-0.2 rounded-full font-mono font-bold shrink-0 ${
                          chatSourceFilter === "whatsapp" ? "bg-emerald-950 text-emerald-300 border border-emerald-800/60" : "bg-slate-850 text-slate-400"
                        }`}>
                          {chatSessionsCounts.whatsapp}
                        </span>
                      </button>

                      {/* תגובות FB */}
                      <button
                        type="button"
                        onClick={() => setChatSourceFilter("facebook")}
                        className={`px-1.5 py-1.5 rounded-md text-[11px] font-bold transition flex items-center justify-center gap-1 cursor-pointer select-none ${
                          chatSourceFilter === "facebook"
                            ? "bg-blue-500/25 text-blue-200 shadow-sm border border-blue-500/50 font-black"
                            : "text-slate-400 hover:text-blue-300 hover:bg-blue-500/10"
                        }`}
                        title="שיחות מתגובות פייסבוק (FB)"
                      >
                        <span className="text-xs">📘</span>
                        <span className="truncate">{t("filterFb")}</span>
                        <span className={`text-[9px] px-1 py-0.2 rounded-full font-mono font-bold shrink-0 ${
                          chatSourceFilter === "facebook" ? "bg-blue-950 text-blue-300 border border-blue-800/60" : "bg-slate-850 text-slate-400"
                        }`}>
                          {chatSessionsCounts.facebook}
                        </span>
                      </button>
                    </div>

                    {/* Metadata summary */}
                    <div className="text-[10px] text-slate-400 font-bold flex items-center justify-between px-1 font-sans">
                      <span>
                        {chatSourceFilter === "all" && !chatsSearchTerm 
                          ? `${chatSessions.length} שיחות בסה"כ`
                          : `${filteredChatSessions.length} מתוך ${chatSessions.length} שיחות`}
                      </span>
                      {chatsRefreshTrigger > 0 && <span className="text-slate-500">רענון אחרון: {new Date().toLocaleTimeString()}</span>}
                    </div>
                  </div>

                  {/* Sessions List */}
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-900 custom-scrollbar">
                    {filteredChatSessions.length === 0 ? (
                      <div className="p-6 flex flex-col items-center justify-center text-center gap-3 text-slate-400 h-48">
                        <div className="p-3 bg-slate-900/60 rounded-full border border-slate-800 text-slate-500 text-xl">
                          {chatSourceFilter === "web" ? "🌐" : chatSourceFilter === "facebook" ? "📘" : chatSourceFilter === "whatsapp" ? "💬" : "🔍"}
                        </div>
                        <p className="text-xs font-bold text-slate-300">
                          {chatsSearchTerm ? "לא נמצאו תוצאות לחיפוש" : t("noFilteredSessions")}
                        </p>
                        {(chatSourceFilter !== "all" || chatsSearchTerm) && (
                          <button
                            type="button"
                            onClick={() => {
                              setChatSourceFilter("all");
                              setChatsSearchTerm("");
                            }}
                            className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-sky-400 rounded-lg text-xs font-bold transition cursor-pointer border border-slate-700"
                          >
                            {t("clearFilter")}
                          </button>
                        )}
                      </div>
                    ) : (
                      filteredChatSessions.map(session => {
                        const isActive = selectedSessionId === session.sessionId;
                        const snippetMsg = session.lastHumanMessage || session.lastMessage;
                        const parsedLast = snippetMsg 
                          ? parseChatMessageContent(snippetMsg.message?.content || "", snippetMsg.message?.type)
                          : { text: "אין הודעות" };

                        const isJunkVal = (v: string) => {
                          if (!v) return true;
                          const s = String(v).trim().toLowerCase();
                          return (
                            s === "" ||
                            s === "לא ידוע" ||
                            s === "מערכת" ||
                            s === "unknown" ||
                            s === "undefined" ||
                            s === "null" ||
                            s === "chatinput" ||
                            s === "chat_input" ||
                            s.startsWith("web_") ||
                            s.startsWith("chatinput")
                          );
                        };

                        const hasName = Boolean(session.name && isValidCustomerName(session.name));
                        const rawPhone = session.phone || extractPhoneFromSessionId(session.sessionId);
                        const hasPhone = Boolean(rawPhone && !isJunkVal(rawPhone));
                        const formattedPhone = hasPhone ? formatPhoneDisplay(rawPhone) : "";

                        // Primary Title: Name if available, else formatted Phone, else short Session ID
                        const displayTitle = hasName ? session.name : (hasPhone ? formattedPhone : `שיחה ${session.sessionId.slice(0, 8)}`);
                        
                        // Extract source (WhatsApp / Web / Facebook Post)
                        const sessionSource = getSessionSourceInfo(session);
                        const cleanPreviewText = cleanSourceFromText(parsedLast.text).replace(/^(?:chatInput|Name|Phone|userPhone|userName|משתמש|טלפון)[\s:\-=]*/i, "") || parsedLast.text;

                        return (
                          <div
                            key={session.sessionId}
                            onClick={() => setSelectedSessionId(session.sessionId)}
                            className={`p-3.5 transition-all cursor-pointer flex flex-col gap-1.5 text-right select-none ${
                              isActive 
                                ? "bg-[#181c2b] border-r-4 border-r-emerald-500 text-white shadow-md" 
                                : "hover:bg-[#131622] text-slate-200"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-black text-slate-100 truncate max-w-[140px]" title={displayTitle}>
                                {hasName ? `👤 ${session.name}` : (hasPhone ? `📞 ${formattedPhone}` : displayTitle)}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {sessionSource && (() => {
                                  const waUrl = sessionSource.type === "whatsapp" && hasPhone ? getWhatsAppWebUrl(rawPhone) : "";
                                  return waUrl ? (
                                    <a
                                      href={waUrl}
                                      target="whatsapp_web"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold border shadow-2xs cursor-pointer hover:brightness-110 hover:underline ${sessionSource.badgeClass}`}
                                      title="פתח שיחה ב-WhatsApp Web"
                                    >
                                      <span>{sessionSource.icon}</span>
                                      <span className="hidden sm:inline">{sessionSource.label}</span>
                                    </a>
                                  ) : (
                                    <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold border shadow-2xs ${sessionSource.badgeClass}`} title={sessionSource.label}>
                                      <span>{sessionSource.icon}</span>
                                      <span className="hidden sm:inline">{sessionSource.label}</span>
                                    </span>
                                  );
                                })()}
                                <span className="text-[9px] text-slate-300 font-mono font-bold bg-[#0d0e15] border border-slate-800 px-1.5 py-0.5 rounded shrink-0">
                                  {session.lastTimestamp ? (() => {
                                    const d = new Date(session.lastTimestamp);
                                    if (isNaN(d.getTime())) return session.lastTimestamp;
                                    const day = String(d.getDate()).padStart(2, "0");
                                    const month = String(d.getMonth() + 1).padStart(2, "0");
                                    const hours = String(d.getHours()).padStart(2, "0");
                                    const minutes = String(d.getMinutes()).padStart(2, "0");
                                    return `${day}/${month} ${hours}:${minutes}`;
                                  })() : (session.lastMessage?.id ? `#${session.lastMessage.id}` : "")}
                                </span>
                              </div>
                            </div>

                            {/* Clean Phone Number subline if both Name and Phone are present */}
                            {hasName && hasPhone && (
                              <div className="flex items-center justify-end gap-1.5 text-[11px] font-mono font-bold text-slate-200 dir-ltr">
                                <span className="text-emerald-400">{formattedPhone}</span>
                                <span className="text-slate-400 text-[10px]">📞</span>
                              </div>
                            )}

                            <div className="flex items-center justify-between gap-2 mt-0.5">
                              <p className="text-[10px] text-slate-400 truncate flex-1 text-right leading-normal" dir="rtl">
                                {cleanPreviewText}
                              </p>
                              
                              {/* Delete conversation button */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleClearSessionChats(session.sessionId);
                                }}
                                className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded transition cursor-pointer shrink-0"
                                title="מחק שיחה זו"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Main Thread Content Area (2/3 width) */}
                <div className="col-span-2 bg-[#06070a] flex flex-col h-full overflow-hidden">
                  {selectedSessionId ? (
                    (() => {
                      const activeSession = chatSessions.find(s => s.sessionId === selectedSessionId);
                      if (!activeSession) return null;

                      const isJunkVal = (v: string) => {
                        if (!v) return true;
                        const s = String(v).trim().toLowerCase();
                        return (
                          s === "" ||
                          s === "לא ידוע" ||
                          s === "מערכת" ||
                          s === "unknown" ||
                          s === "undefined" ||
                          s === "null" ||
                          s === "chatinput" ||
                          s === "chat_input" ||
                          s.startsWith("web_") ||
                          s.startsWith("chatinput")
                        );
                      };

                      const hasName = Boolean(activeSession.name && isValidCustomerName(activeSession.name));
                      const rawPhone = activeSession.phone || extractPhoneFromSessionId(activeSession.sessionId);
                      const hasPhone = Boolean(rawPhone && !isJunkVal(rawPhone));
                      const formattedPhone = hasPhone ? formatPhoneDisplay(rawPhone) : "";
                      const isEditingContact = editingContactSessionId === activeSession.sessionId;

                      return (
                        <div className="flex flex-col h-full overflow-hidden">

                          {/* Thread Header Bar */}
                          <div className="p-3 px-4 bg-[#0d0f18] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
                            <div className="flex items-center gap-3">
                              <div className="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700/80 flex items-center justify-center text-slate-100 font-extrabold text-sm shrink-0 shadow-sm">
                                {hasName ? activeSession.name.charAt(0).toUpperCase() : "👤"}
                              </div>
                              <div className="text-right">
                                {isEditingContact ? (
                                  <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                    <input
                                      type="text"
                                      value={contactNameInput}
                                      onChange={(e) => setContactNameInput(e.target.value)}
                                      placeholder="הזן שם לקוח..."
                                      className="px-2 py-0.5 bg-[#171a26] border border-sky-500 rounded text-xs text-white focus:outline-none w-36"
                                      autoFocus
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          handleSaveContactName(activeSession.sessionId, rawPhone, contactNameInput);
                                        } else if (e.key === "Escape") {
                                          setEditingContactSessionId(null);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSaveContactName(activeSession.sessionId, rawPhone, contactNameInput)}
                                      className="p-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded cursor-pointer"
                                      title="שמור שם"
                                    >
                                      <Check className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingContactSessionId(null)}
                                      className="p-1 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded cursor-pointer"
                                      title="בטל"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <h3 className="text-xs font-black text-white flex items-center gap-1.5">
                                    <span>{hasName ? activeSession.name : (hasPhone ? formattedPhone : "לקוח")}</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingContactSessionId(activeSession.sessionId);
                                        setContactNameInput(hasName ? activeSession.name : "");
                                      }}
                                      className="p-0.5 text-slate-400 hover:text-sky-300 transition cursor-pointer"
                                      title={hasName ? "ערוך שם איש קשר" : "הוסף שם לקוח"}
                                    >
                                      <Edit2 className="w-3 h-3" />
                                    </button>
                                  </h3>
                                )}
                                {hasPhone && (
                                  <p className="text-[11px] text-emerald-400 font-mono font-bold mt-0.5 flex items-center gap-1 dir-ltr text-right">
                                    <span>{formattedPhone}</span>
                                    <span className="text-slate-400">📞</span>
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {(() => {
                                const threadSource = getSessionSourceInfo(activeSession);
                                const threadWaUrl = threadSource?.type === "whatsapp" && hasPhone ? getWhatsAppWebUrl(rawPhone) : "";
                                if (threadSource && threadWaUrl) {
                                  return (
                                    <a
                                      href={threadWaUrl}
                                      target="whatsapp_web"
                                      rel="noopener noreferrer"
                                      title="פתח שיחה ב-WhatsApp Web"
                                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border shadow-2xs cursor-pointer hover:brightness-110 hover:underline ${threadSource.badgeClass}`}
                                    >
                                      <span className="text-sm">{threadSource.icon}</span>
                                      <span>{threadSource.label}</span>
                                    </a>
                                  );
                                }
                                return threadSource ? (
                                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border shadow-2xs ${threadSource.badgeClass}`}>
                                    <span className="text-sm">{threadSource.icon}</span>
                                    <span>{threadSource.label}</span>
                                  </span>
                                ) : null;
                              })()}
                              <div className="text-[10px] text-slate-400 font-mono bg-[#11131f] px-2.5 py-1 rounded-lg border border-slate-800 dir-ltr">
                                ID: {activeSession.sessionId}
                              </div>
                            </div>
                          </div>

                          {/* Message List */}
                          <div className="flex-1 p-4 overflow-y-auto flex flex-col gap-3.5 custom-scrollbar bg-[#07080d]/40">
                            {activeSession.messages.map((msg: any) => {
                              const isAI = msg.message?.type === "ai";
                              const parsed = parseChatMessageContent(msg.message?.content || "", msg.message?.type);
                              const isRawOpen = showRawMessageId === msg.id;
                              // A note the bot left for the staff (botEngine.ts): handoff = amber, a reported bot fault = red, a lesson = blue
                              const staffNote = String(msg.id || "").match(/^staffnote-(handoff|bug|lesson)_/)?.[1];
                              if (staffNote) {
                                const noteCls = staffNote === "bug" ? "bg-red-500/15 border-red-500/50 text-red-100" : staffNote === "lesson" ? "bg-sky-500/10 border-sky-500/40 text-sky-100" : "bg-amber-500/15 border-amber-500/50 text-amber-100";
                                return (
                                  <div key={msg.id} className={`self-center w-full max-w-[90%] px-4 py-2 rounded-xl border text-xs font-bold text-right ${noteCls}`} dir="rtl">
                                    {parsed.text}
                                  </div>
                                );
                              }

                              return (
                                <div
                                  key={msg.id}
                                  className={`flex flex-col gap-1 w-full max-w-[85%] ${
                                    isAI ? "self-start text-left items-start" : "self-start text-right items-start"
                                  }`}
                                >
                                  {/* Sender / Name indicator */}
                                  <span className="text-[9px] text-slate-400 font-mono px-1 flex items-center gap-1.5">
                                    <span>{isAI ? "🤖 סוכן AI" : `👤 ${activeSession.name || "לקוח"}`}</span>
                                    <span>•</span>
                                    <span className="text-slate-300 font-bold">
                                      {(() => {
                                        const d = new Date(msg.timestamp);
                                        if (isNaN(d.getTime())) return msg.id ? `#${msg.id}` : (msg.timestamp || "");
                                        const day = String(d.getDate()).padStart(2, "0");
                                        const month = String(d.getMonth() + 1).padStart(2, "0");
                                        const year = d.getFullYear();
                                        const hours = String(d.getHours()).padStart(2, "0");
                                        const minutes = String(d.getMinutes()).padStart(2, "0");
                                        const seconds = String(d.getSeconds()).padStart(2, "0");
                                        return `${day}/${month}/${year} ${hours}:${minutes}:${seconds}`;
                                      })()}
                                    </span>
                                  </span>

                                  {/* Speech Bubble */}
                                  <div
                                    className={`px-4 py-2.5 rounded-2xl shadow-sm text-xs leading-relaxed transition duration-150 relative border ${
                                      isAI
                                        ? "bg-[#111422] border-sky-500/15 text-sky-100 rounded-tl-none"
                                        : "bg-[#1d2235]/60 border-slate-700/30 text-slate-100 rounded-tr-none"
                                    }`}
                                  >
                                    {parsed.imageUrl && (
                                      <div className="mb-2.5 rounded-xl overflow-hidden border border-slate-700/50 bg-black/40 p-1">
                                        <a href={parsed.imageUrl} target="_blank" rel="noopener noreferrer" title="לחץ להגדלת התמונה בחלון חדש">
                                          <img src={parsed.imageUrl} alt="מדיה מצורפת" className="max-w-xs max-h-64 object-cover rounded-lg hover:opacity-90 transition cursor-pointer" />
                                        </a>
                                      </div>
                                    )}
                                    {isAI ? (
                                      <div className="flex flex-col gap-2">
                                        {renderFormattedAIMessageText(parsed.text)}
                                        {parsed.listOptions && parsed.listOptions.length > 0 && (
                                          <div className="mt-2 pt-2 border-t border-sky-500/20 flex flex-col gap-1.5" dir="rtl">
                                            {parsed.listTitle && (
                                              <p className="text-[11px] font-bold text-sky-300 mb-1 flex items-center gap-1">
                                                <span>📋</span>
                                                <span>{parsed.listTitle}</span>
                                              </p>
                                            )}
                                            <div className="flex flex-wrap gap-1.5 mt-1">
                                              {parsed.listOptions.map((opt: any, idx: number) => {
                                                const rawTitle = typeof opt === "string" ? opt : (opt.title || opt.text || opt.label || opt.id || `אפשרות ${idx + 1}`);
                                                const optTitle = String(rawTitle || "").trim() || `אפשרות ${idx + 1}`;
                                                return (
                                                  <span
                                                    key={idx}
                                                    className="inline-flex items-center justify-center px-3 py-1.5 bg-white border-2 border-blue-500 text-blue-700 text-xs font-bold rounded-xl shadow-sm hover:bg-blue-50 transition cursor-pointer"
                                                  >
                                                    {optTitle}
                                                  </span>
                                                );
                                              })}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="flex flex-col gap-1 select-text break-words text-right leading-relaxed" dir="rtl">
                                        {renderHumanMessageLines(parsed.text, hasPhone ? rawPhone : "")}
                                      </div>
                                    )}

                                    {/* Behind the scenes for AI response */}
                                    {isAI && (parsed.action || parsed.summary || parsed.raw) && (
                                      <div className="mt-2.5 pt-2 border-t border-sky-500/10 flex flex-col gap-2">
                                        <div className="flex items-center justify-between gap-2">
                                          {parsed.action && (
                                            <span className={`text-[9px] px-1.5 py-0.5 rounded font-black ${
                                              parsed.action === "סיום" 
                                                ? "bg-rose-500/10 text-rose-400 border border-rose-500/20" 
                                                : parsed.action === "הפניה לנציג" || parsed.action === "הפניה"
                                                ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                                                : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                            }`}>
                                              פעולה: {parsed.action}
                                            </span>
                                          )}
                                          
                                          <button
                                            type="button"
                                            onClick={() => setShowRawMessageId(isRawOpen ? null : msg.id)}
                                            className="text-[9px] text-sky-400 hover:underline flex items-center gap-0.5 cursor-pointer font-bold select-none"
                                          >
                                            <Terminal className="w-2.5 h-2.5" />
                                            <span>{isRawOpen ? "הסתר נתונים" : "הצג JSON מלא"}</span>
                                          </button>
                                        </div>

                                        {parsed.summary && (
                                          <p className="text-[10px] text-slate-400 text-right leading-normal bg-slate-950/40 p-1.5 rounded border border-slate-900" dir="rtl">
                                            <strong className="text-[9px] text-slate-500 block font-bold mb-0.5">תקציר השיחה הנוכחי:</strong>
                                            {parsed.summary}
                                          </p>
                                        )}

                                        {isRawOpen && (
                                          <pre className="text-[9px] font-mono text-emerald-300 bg-[#090a0f] p-2 rounded border border-slate-850 max-h-[150px] overflow-y-auto text-left select-all whitespace-pre-wrap">
                                            {JSON.stringify(parsed.raw || msg.message, null, 2)}
                                          </pre>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-500 gap-3 select-none">
                      <div className="p-4 bg-slate-900/40 rounded-full border border-slate-850 text-slate-600 shadow-inner">
                        <MessageSquare className="w-8 h-8" />
                      </div>
                      <div>
                        <h4 className="text-xs font-black text-slate-300">לא נבחרה שיחה</h4>
                        <p className="text-[11px] text-slate-500 mt-1 max-w-xs leading-relaxed">
                          אנא בחר את אחד ממספרי הטלפון ברשימה הימנית כדי לצפות בהיסטוריית הצ'אט המלאה עם הבוט.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

              </div>
            )}
          </div>
          )}
        </>
      )}
    </section>

          {/* Sync & Webhook Administration Control Center (Hidden) */}
          <div className="hidden">
            
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2.5">
                <Send className="w-5 h-5 text-sky-400" />
                <div>
                  <h2 className="text-sm font-black text-slate-100">2. חיבור וסנכרון לענן</h2>
                  <p className="text-xs text-slate-400 font-medium font-sans">שיגור ועדכון נתונים מרוכז או משיכת הגדרות קודמות</p>
                </div>
              </div>

              {/* Duplicate or test options */}
              <button
                type="button"
                onClick={() => setShowPayload(!showPayload)}
                className="text-xs bg-slate-900 hover:bg-[#1E2433] text-sky-400 font-bold px-3 py-1.5 rounded-lg border border-slate-800 transition cursor-pointer"
              >
                {showPayload ? "הסתר מבנה שליחה (JSON)" : "הצג מבנה שליחה (JSON)"}
              </button>
            </div>

            {/* Custom Webhook Endpoint URL Edit */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5 justify-between">
                <span className="flex items-center gap-1">
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
                  כתובת ה-Webhook לשילוח וקריאת נתונים
                </span>
                
                {/* Reset button if edited */}
                {webhookUrl !== DEFAULT_WEBHOOK_URL && (
                  <button
                    onClick={resetWebhookUrl}
                    className="text-[10px] text-sky-400 hover:text-sky-300 flex items-center gap-1 hover:underline cursor-pointer font-bold"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    שחזר כתובת מקורית
                  </button>
                )}
              </label>

              <div className="flex gap-2">
                
                {/* Toggle lock */}
                <button
                  type="button"
                  onClick={() => setIsUrlLocked(!isUrlLocked)}
                  className={`p-2 rounded-lg border flex items-center justify-center transition cursor-pointer ${isUrlLocked ? "bg-[#161821] border-slate-800 text-slate-400" : "bg-orange-500/10 border-orange-500/20 text-orange-400"}`}
                  title={isUrlLocked ? "פתח נעילת כתובת" : "נעל כתובת למניעת שינוי"}
                >
                  {isUrlLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>

                <input
                  type="text"
                  placeholder="הקלד כתובת Webhook אליה ייחשף המידע ב-POST..."
                  value={webhookUrl}
                  onChange={(e) => handleSaveWebhookUrl(e.target.value)}
                  disabled={isUrlLocked}
                  className="flex-1 bg-black border border-slate-800 rounded-lg py-2 px-3.5 text-xs font-mono text-sky-400 focus:outline-none focus:border-sky-500 disabled:opacity-50 disabled:cursor-not-allowed text-left select-all"
                  dir="ltr"
                />
              </div>
            </div>

            {/* Collapsible raw json payload viewer */}
            <AnimatePresence>
              {showPayload && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="bg-black/60 border border-slate-900 rounded-lg p-4 text-[11px] font-mono text-slate-350 overflow-x-auto leading-relaxed"
                  dir="ltr"
                >
                  <p className="text-slate-500 mb-2 font-mono">// System schema mapping details to webhook:</p>
                  <pre className="text-cyan-400">
{JSON.stringify({
  ownerName,
  businessName,
  ownerPhone,
  botId,
  whatsappInstance,
  businessPrompt: businessPrompt.substring(0, 80) + "...",
  key,
  _branding: {
    system: "עסק חכם",
    developer: "חיים בר",
  }
}, null, 2)}
                  </pre>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Webhook Submit / Pull Actions Block */}
            <div className="flex flex-col md:flex-row items-center justify-between gap-4 mt-2 bg-slate-950/30 p-4 rounded-xl border border-slate-850">
              
              <div className="text-right">
                <span className="text-xs text-slate-400 font-bold block">תקשורת ועדכון מול השרת:</span>
                <span className="text-[11px] text-slate-500 font-medium font-sans">באפשרותך לדחוף את השדות העדכניים לשרת או למשוך את הנתונים השמורים ישירות.</span>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-3 w-full md:w-auto self-stretch sm:self-auto">
                
                {/* Pull Configuration Button (GET content) */}
                <button
                  type="button"
                  onClick={handlePullConfigFromN8n}
                  disabled={isSyncing}
                  className="w-full sm:w-auto p-3 px-6 bg-slate-900 hover:bg-[#1E2433] disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-xs font-black rounded-xl border border-slate-800 text-sky-400 flex items-center justify-center gap-1.5 transition duration-200 cursor-pointer"
                  title="משוך את תוכן השדות הנוכחיים מהשרת"
                >
                  <Download className="w-4 h-4" />
                  משוך נתונים מהשרת 🔄
                </button>

                {/* Push Configuration Button (POST webhook content) */}
                <button
                  type="button"
                  onClick={() => handleSyncToWebhook()}
                  disabled={isSyncing || !businessName}
                  className="w-full sm:w-auto p-3 px-8 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed font-extrabold rounded-xl shadow-lg shadow-sky-500/10 text-xs text-white flex items-center justify-center gap-2 transition duration-200 cursor-pointer"
                >
                  {isSyncing ? (
                    <>
                      <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                      </svg>
                      מעבד נתונים...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5 text-white" />
                      עדכן וסנכרן ל-Webhook 🚀
                    </>
                  )}
                </button>
              </div>

            </div>

            {/* Sync Feedback messages panel */}
            <AnimatePresence>
              {syncStatus !== "idle" && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  className={`p-4 rounded-xl border flex items-start gap-3 ${
                    syncStatus === "success" 
                      ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-300" 
                      : "bg-red-500/10 border-red-500/20 text-red-300"
                  }`}
                >
                  {syncStatus === "success" ? (
                    <Check className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <h4 className="text-xs font-black">{syncStatus === "success" ? "הסנכרון בוצע בהצלחה!" : "הפעולה נכשלה"}</h4>
                    <p className="text-[11px] text-slate-300 mt-1 font-medium leading-relaxed">{syncMessage}</p>
                    
                    {syncStatus === "success" && (
                      <span className="text-[9px] text-slate-500 font-mono block mt-1.5">
                        עודכן לאחרונה בשעה: {new Date().toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

          </div>

      </main>

      {/* Elegant minimalist Footer */}
      <footer className="bg-[#050609] border-t border-slate-850 py-5 text-center mt-auto text-xs text-slate-500 font-bold select-none">
        <div className="flex flex-col items-center gap-1">
          <p className="flex items-center gap-1 text-slate-400">
            <span>מערכת הגדרת סוכנים עסקיים</span>
            <span className="text-sky-500">•</span>
            <span className="font-extrabold text-sky-400">עסק חכם</span>
            <span className="text-sky-500">•</span>
            <span>חיים בר 054-7866119</span>
          </p>
          <p className="text-[10px] text-slate-600 font-medium mt-1">
            הנתונים שמורים ומאובטחים בענן עסק חכם ומסונכרנים בהרמוניה מלאה.
          </p>
        </div>
      </footer>

      {/* SECURITY MODAL (Permit user dynamically add emails or modify client ID) */}
      <AnimatePresence>
        {showSecurityModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm" dir="rtl">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-[#0C0D12] border border-slate-800 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              <div className="bg-[#0D0F16] border-b border-slate-850 p-4 px-6 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sky-400">
                  <Shield className="w-5 h-5" />
                  <h3 className="font-sans font-black text-white text-sm">הגדרות אבטחה והרשאות כניסה</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSecurityModal(false)}
                  className="p-1 text-slate-500 hover:text-white hover:bg-slate-850 rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto flex flex-col gap-5 text-xs text-right">
                
                {/* Section A: Google Client ID */}
                <div className="flex flex-col gap-1.5 border-b border-slate-850 pb-4">
                  <label className="font-bold text-slate-300 block">
                    Google OAuth Client ID (זיהוי לקוח גוגל)
                  </label>
                  <p className="text-[11px] text-slate-500 leading-relaxed mb-2">
                    מזהה זה משמש את המערכת לחיבור כפתור ה-Google Login. תוכל להשאיר את המזהה הקיים או להזין מזהה של פרויקט ה-Google Cloud שלך.
                  </p>
                  <input
                    type="text"
                    value={securityGoogleClientId}
                    onChange={(e) => setSecurityGoogleClientId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs font-mono text-sky-400 select-all"
                    dir="ltr"
                  />
                </div>

                {/* Section B: Allowed Emails (Dynamic list of who can log in) */}
                <div className="flex flex-col gap-2">
                  <label className="font-bold text-slate-300 block">
                    רשימת אימיילים מורשים (Allowed Emails)
                  </label>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    רק משתמשים עם כניסת גוגל תואמת לאימיילים ברשימה זו יורשו להיכנס לממשק ולערוך.
                  </p>

                  {/* Add email */}
                  <div className="flex gap-2 mt-1">
                    <input
                      type="email"
                      placeholder="הקלד אימייל (לדוגמה: someone@gmail.com)..."
                      value={newAllowedEmailInput}
                      onChange={(e) => setNewAllowedEmailInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddEmailToSecurity();
                        }
                      }}
                      className="flex-1 px-3 py-2 bg-[#161821] border border-slate-800 rounded-lg text-xs text-white"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      onClick={handleAddEmailToSecurity}
                      className="px-4 py-2 bg-indigo-600 hover:bg-indigo-505 text-white font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      הוסף
                    </button>
                  </div>

                  {/* List of currently added emails */}
                  <div className="mt-3 bg-[#13151F] border border-slate-850 rounded-lg p-2.5 max-h-[160px] overflow-y-auto flex flex-col gap-1.5">
                    {securityAllowedEmails.length === 0 ? (
                      <span className="text-[11px] text-slate-600 text-center py-2">אין אימיילים מורשים. חובה להגדיר לפחות אחד!</span>
                    ) : (
                      securityAllowedEmails.map((email, idx) => (
                        <div key={email ? `email-${email}-${idx}` : `email-fallback-${idx}`} className="flex items-center justify-between bg-black/40 px-2.5 py-1.5 rounded border border-slate-850">
                          <span className="font-mono text-[11px] text-slate-300 select-all">{email}</span>
                          {email === "haim.bar@gmail.com" ? (
                            <span className="text-[9px] text-sky-400 font-bold bg-sky-500/10 border border-sky-500/20 px-1.5 py-0.5 rounded">מנהל ראשי</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleRemoveEmailFromSecurity(email)}
                              className="text-slate-500 hover:text-red-400 p-0.5"
                              title="ערוך והסר משתמש מורשה"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {securityFeedback && (
                  <div className={`p-3 rounded-lg text-xs font-bold text-center mt-2 ${
                    securityFeedback.type === "success" ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-300" : "bg-red-500/10 border border-red-500/20 text-red-300"
                  }`}>
                    {securityFeedback.message}
                  </div>
                )}

              </div>

              {/* Modal controls actions footer */}
              <div className="bg-[#0D0F16] border-t border-slate-850 p-4 px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowSecurityModal(false)}
                  className="px-4 py-2 bg-[#1C1E26] hover:bg-slate-800 text-slate-350 hover:text-white rounded-lg text-xs font-bold transition cursor-pointer"
                >
                  סגור
                </button>
                <button
                  type="button"
                  onClick={handleSaveSecuritySettings}
                  disabled={isSavingSecuritySettings || securityAllowedEmails.length === 0}
                  className="px-6 py-2 bg-sky-600 hover:bg-sky-555 text-white font-extrabold rounded-lg text-xs transition cursor-pointer flex items-center gap-1.5 shadow-lg shadow-sky-500/10 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingSecuritySettings ? "שומר שינויים..." : "שמור בהגדרות השרת 💾"}
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {showPromptBuilder && (
          <div className="fixed inset-0 z-50 bg-[#06070a]/98 backdrop-blur-md flex flex-col font-sans text-right" dir="rtl">
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 15 }}
              className="flex-1 flex flex-col h-full overflow-hidden relative"
            >
              
              {/* Floating Save Success Toast */}
              <AnimatePresence>
                {showSaveToast && (
                  <motion.div
                    initial={{ opacity: 0, y: -25, x: "-50%" }}
                    animate={{ opacity: 1, y: 0, x: "-50%" }}
                    exit={{ opacity: 0, y: -25, x: "-50%" }}
                    className="absolute top-24 left-1/2 -translate-x-1/2 z-50 bg-[#0c2e1d] text-emerald-350 font-black text-xs px-6 py-3.5 rounded-2xl flex items-center gap-2.5 shadow-2xl border border-emerald-500/40 select-none cursor-default"
                  >
                    <CheckCircle className="w-4.5 h-4.5 text-emerald-400 shrink-0" />
                    <span>כל השינויים נשמרו בהצלחה ועודכנו בענן! 💾✨</span>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* TOP ACTIONS NAV BAR */}
              <div className="bg-[#090b11] border-b border-slate-800 px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-4 select-none">
                
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-gradient-to-tr from-sky-500/20 to-indigo-500/20 rounded-xl border border-sky-500/20 shadow-inner">
                    <Sparkles className="w-5 h-5 text-sky-400" />
                  </div>
                  <div>
                    <h2 className="text-sm sm:text-base font-black text-white flex items-center gap-2">
                      <span>סטודיו הפרומפט המורחב (עסק חכם)</span>
                      <span className="text-[10px] bg-sky-500/10 text-sky-400 border border-sky-500/20 px-2 py-0.5 rounded-full font-black">סביבת הגדרה מוגברת</span>
                    </h2>
                    <p className="text-[10px] sm:text-[11px] text-slate-400 font-bold mt-0.5">סביבה מרווחת המאפשרת להרכיב ולדייק כל פיסה באישיות ובידע של סוכן ה-AI שלך</p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto justify-end">
                  
                  {/* Current Active Bot display */}
                  <div className="hidden md:flex items-center gap-2 px-3.5 py-1.5 bg-[#121625]/80 border border-slate-800 rounded-xl text-xs text-slate-350 font-bold max-w-[190px] truncate">
                    <span>🤖</span>
                    <span className="text-slate-500 font-medium">פעיל:</span>
                    <span className="text-sky-300 truncate font-black">{agents.find(a => a.id === activeId)?.ownerName || "סוכן"}</span>
                  </div>

                  <div className="hidden md:block h-5 w-px bg-slate-800" />

                  {/* AI Wizard trigger button */}
                  <button
                    type="button"
                    onClick={() => {
                      setWizardStep(1);
                      setWizardBusinessName(businessName || "");
                      setWizardOwnerName(ownerName || "");
                      setWizardBotId(botId || "bot_" + Math.floor(1000 + Math.random() * 9000));
                      setWizardOwnerPhone(ownerPhone || "");
                      setWizardAgentEmail(agentEmail || sessionUser?.email || "");
                      setWizardWebsiteUrl("");
                      setWizardPastedText("");
                      setScrapedText("");
                      setWizardImagesTopic("");
                      setWizardImagesCount(0);
                      setWizardScannedUrl("");
                      setWizardSiteFaqs([]);
                      setExplorerAnalysis("");
                      setGeneratedPrompts(null);
                      setShowWizardModal(true);
                    }}
                    className="px-3 py-2.5 sm:px-4 sm:py-2 bg-gradient-to-r from-amber-600 to-rose-600 hover:from-amber-500 hover:to-rose-500 text-white font-extrabold rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow-lg shadow-amber-500/25 animate-pulse"
                    id="trigger-ai-wizard-btn"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                    <span>מחולל AI 🪄</span>
                  </button>

                  {/* Manual Save Button */}
                  <button
                    type="button"
                    disabled={isSavingPrompt}
                    onClick={() => handleManualSavePrompt(false)}
                    className="px-3 py-2.5 sm:px-4 sm:py-2 bg-emerald-600 hover:bg-emerald-500 hover:shadow-emerald-500/10 disabled:opacity-60 disabled:cursor-not-allowed border border-emerald-500/30 text-white font-black rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow"
                  >
                    {isSavingPrompt ? (
                      <>
                        <Loader2 className="w-4 h-4 text-emerald-100 animate-spin" />
                        <span>שומר...</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-4 h-4 text-emerald-100" />
                        <span>שמור 💾</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={isSavingPrompt}
                    onClick={() => handleManualSavePrompt(true)}
                    className="px-3 py-2.5 sm:px-4 sm:py-2 bg-gradient-to-r from-sky-600 to-blue-700 hover:from-sky-505 hover:to-blue-600 disabled:opacity-60 disabled:cursor-not-allowed border border-sky-500/30 text-white font-black rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow"
                  >
                    {isSavingPrompt ? (
                      <>
                        <Loader2 className="w-4 h-4 text-sky-200 animate-spin" />
                        <span>שומר...</span>
                      </>
                    ) : (
                      <>
                        <ArrowRight className="w-4 h-4 text-sky-200" />
                        <span>שמור וחזור 🔙</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={isSavingPrompt}
                    onClick={handleCancelPromptChanges}
                    className="px-3 py-2.5 sm:px-4 sm:py-2 bg-[#1e1215] hover:bg-[#2c171c] disabled:opacity-60 disabled:cursor-not-allowed border border-rose-900/40 text-rose-300 hover:text-rose-200 font-black rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow"
                  >
                    <X className="w-4 h-4 text-rose-550" />
                    <span>יציאה ❌</span>
                  </button>
                  
                </div>

              </div>

              {/* Mobile/Tablet Workspace Tab Bar */}
              <div className="lg:hidden flex border-b border-slate-800/80 bg-[#090b11]/95 p-2 px-4 gap-2 select-none justify-center items-center">
                {[
                  { id: "blocks", label: "📋 9 קטעי הפרומפט" },
                  { id: "editor", label: "✍️ אזור העריכה" },
                  { id: "preview", label: "👀 תצוגה מקדימה" }
                ].map((t) => {
                  const isSelected = mobileWorkspaceTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setMobileWorkspaceTab(t.id as any)}
                      className={`flex-1 py-2.5 px-2 rounded-xl transition duration-150 border text-center cursor-pointer font-black text-xs ${
                        isSelected 
                          ? "bg-[#161c2d] text-sky-400 border-sky-505/30 shadow-md" 
                          : "bg-[#0c0d12] text-slate-400 border-slate-800/50 hover:text-slate-250 hover:bg-[#12141c]"
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* AI Diagnose & Auto-Fix Panel — describe a problem/capability in free text, AI decides which blocks to change */}
              <div className="px-3 sm:px-4 pt-2 pb-1 bg-[#090a10]">
                <div className="bg-gradient-to-br from-indigo-950/20 via-blue-950/15 to-slate-950/20 border border-blue-500/20 rounded-xl px-3 py-2 flex flex-col gap-2">
                  {/* One low row: title, free-text request, button (the explanation is in the ⓘ tooltip) */}
                  <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                    <div className="flex items-center gap-1.5 shrink-0 sm:w-[240px] whitespace-nowrap">
                      <Stethoscope className="w-4 h-4 text-sky-400 shrink-0" />
                      <span className="text-xs font-black text-sky-300">יש בעיה בבוט? נתקן אוטומטית</span>
                      <span
                        className="text-slate-500 hover:text-sky-300 cursor-help"
                        title={'לדוגמה: "הבוט לא מפרט את כתובת האתר, לא כששואלים ולא ביוזמתו, הוא רק מפנה לפייסבוק". המערכת תזהה בעצמה אילו חלקים בפרומפט צריך לשנות, תבצע את השינוי ותסביר בקצרה מה שונה — ואז רק בודקים ושומרים.'}
                      >
                        <HelpCircle className="w-3.5 h-3.5" />
                      </span>
                    </div>
                    <input
                      type="text"
                      value={issueDescription}
                      onChange={(e) => setIssueDescription(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isDiagnosingIssue && issueDescription.trim()) diagnoseAndFixAgentIssue();
                      }}
                      placeholder="תארו כאן את הבעיה או היכולת החדשה שתרצו..."
                      dir="rtl"
                      disabled={isDiagnosingIssue}
                      className="flex-1 min-w-0 px-3 py-1.5 bg-[#050608] border border-slate-800 rounded-lg text-xs sm:text-sm font-semibold text-slate-100 focus:outline-[#0c0e14]/50 focus:border-sky-500 placeholder-slate-600 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      disabled={isDiagnosingIssue || !issueDescription.trim()}
                      onClick={diagnoseAndFixAgentIssue}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black font-sans shrink-0 transition duration-150 flex items-center justify-center gap-1.5 border min-w-[120px] ${
                        isDiagnosingIssue
                          ? "bg-slate-800/80 text-slate-500 border-slate-800 cursor-not-allowed"
                          : issueDescription.trim()
                            ? "bg-[#183a6f]/60 hover:bg-[#1f4a8d] text-sky-200 border-sky-505/20 hover:border-sky-500/45 cursor-pointer shadow"
                            : "bg-slate-900 text-slate-500 border-slate-850 cursor-not-allowed"
                      }`}
                    >
                      {isDiagnosingIssue ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>מאבחן...</span>
                        </>
                      ) : (
                        <span>🔍 אבחן ותקן</span>
                      )}
                    </button>
                  </div>

                  {fixClarifyingQuestion && (
                    <div className="bg-[#3a2a05]/50 border border-amber-500/30 rounded-xl p-3 flex items-start gap-2">
                      <HelpCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="text-xs text-amber-200 font-semibold leading-relaxed">
                        <span className="font-black">צריך עוד פרט אחד: </span>
                        {fixClarifyingQuestion}
                        <span className="block text-[10.5px] text-amber-300/70 font-medium mt-1">הוסיפו את הפרט בתיבה למעלה ולחצו שוב על "אבחן ותקן".</span>
                      </div>
                    </div>
                  )}

                  {lastFixSummary !== null && lastFixTouchedParts.length > 0 && (
                    <div className="bg-emerald-950/25 border border-emerald-500/30 rounded-xl p-3 flex flex-col gap-2.5">
                      <div className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-black text-emerald-300">בוצעו השינויים הבאים:</span>
                      </div>
                      {lastFixSummary.trim() && (
                        <div className="text-[11px] text-emerald-100/90 font-medium leading-relaxed whitespace-pre-line">
                          {lastFixSummary}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {lastFixTouchedParts.map((key) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setActiveModalTab(key);
                              setMobileWorkspaceTab("editor");
                            }}
                            className="px-2.5 py-1 bg-emerald-900/40 hover:bg-emerald-800/50 border border-emerald-500/30 text-emerald-200 rounded-full text-[10px] font-bold transition cursor-pointer"
                          >
                            {PROMPT_PART_TITLES[key] || key}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-emerald-900/40">
                        <span className="text-[10px] text-emerald-300/70 font-medium">בדקו את השינויים בכל בלוק ולחצו "שמור 💾" כדי לשמור אותם.</span>
                        <button
                          type="button"
                          onClick={undoLastFix}
                          className="px-2.5 py-1 bg-[#1e1215] hover:bg-[#2c171c] border border-rose-900/40 text-rose-300 hover:text-rose-200 rounded-lg text-[10px] font-black transition cursor-pointer flex items-center gap-1 shrink-0"
                        >
                          <Undo2 className="w-3 h-3" />
                          <span>בטל תיקון זה</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Refresh from website — re-scan the business's site after it was updated and refresh the knowledge blocks */}
              <div className="px-3 sm:px-4 pt-1 pb-2 border-b border-slate-850 bg-[#090a10]">
                <div className="bg-gradient-to-br from-indigo-950/20 via-blue-950/15 to-slate-950/20 border border-blue-500/20 rounded-xl px-3 py-2" dir="rtl">
                  {/* One low row: title, site address, button (the explanation and last update are in the ⓘ tooltip) */}
                  <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                    <div className="flex items-center gap-1.5 shrink-0 sm:w-[240px] whitespace-nowrap">
                      <Globe className="w-4 h-4 text-sky-400 shrink-0" />
                      <span className="text-xs font-black text-sky-300">עדכנת את האתר? עדכן/י את הבוט</span>
                      {(() => {
                        const at = agents.find(a => a.id === activeId)?.websiteRefreshedAt;
                        return (
                          <span
                            className="text-slate-500 hover:text-sky-300 cursor-help"
                            title={
                              'המערכת תסרוק מחדש את האתר ותעדכן רק את בלוקי הידע (שירותים ומחירים, קהל יעד, שאלות נפוצות וקישורים) ואת התמונות מהאתר בגלריית המדיה — עם תיאור לכל תמונה. זהות הבוט, הודעת הפתיחה, זרימת השיחה וחוקי הברזל לא ישתנו. אחרי העדכון אפשר לבדוק, לבטל או ללחוץ "שמור 💾".' +
                              (at ? `\n\nעודכן לאחרונה: ${new Date(at).toLocaleString("he-IL")}` : "")
                            }
                          >
                            <HelpCircle className="w-3.5 h-3.5" />
                          </span>
                        );
                      })()}
                    </div>
                    <input
                      type="text"
                      value={websiteRefreshUrl}
                      onChange={(e) => setWebsiteRefreshUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isRefreshingFromWebsite && websiteRefreshUrl.trim()) refreshAgentFromWebsite();
                      }}
                      placeholder="https://www.your-business.co.il"
                      dir="ltr"
                      disabled={isRefreshingFromWebsite}
                      className="flex-1 min-w-0 px-3 py-1.5 bg-[#050608] border border-slate-800 rounded-lg text-xs sm:text-sm font-semibold text-slate-100 focus:outline-[#0c0e14]/50 focus:border-sky-500 placeholder-slate-600 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      disabled={isRefreshingFromWebsite || !websiteRefreshUrl.trim()}
                      onClick={refreshAgentFromWebsite}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black font-sans shrink-0 transition duration-150 flex items-center justify-center gap-1.5 border min-w-[120px] ${
                        isRefreshingFromWebsite
                          ? "bg-slate-800/80 text-slate-500 border-slate-800 cursor-not-allowed"
                          : websiteRefreshUrl.trim()
                            ? "bg-[#183a6f]/60 hover:bg-[#1f4a8d] text-sky-200 border-sky-505/20 hover:border-sky-500/45 cursor-pointer shadow"
                            : "bg-slate-900 text-slate-500 border-slate-850 cursor-not-allowed"
                      }`}
                    >
                      {isRefreshingFromWebsite ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>סורק את האתר...</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>עדכן מהאתר</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* TWO COLUMN / THREE COLUMN IDE WORKSPACE */}
              <div className="flex-1 min-h-0 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
                
                {/* 1. Left Vertical Nav Side Rail (lg:col-span-3) */}
                <div className={`${mobileWorkspaceTab === 'blocks' ? 'flex' : 'hidden'} lg:flex lg:col-span-3 h-full min-h-0 lg:border-l border-slate-850 bg-[#08090d]/90 flex-col select-none overflow-hidden text-right`}>
                  
                  <div className="p-3.5 border-b border-slate-850/50 flex items-center justify-between bg-[#0e1017]">
                    <div className="flex items-center gap-1.5">
                      <List className="w-4 h-4 text-slate-400" />
                      <span className="text-[10px] sm:text-[11px] font-black text-slate-200 tracking-wide">📦 רשימת תתי-ההנחיות (12 בלוקים)</span>
                    </div>
                    <button
                      type="button"
                      onClick={copyFullPrompt}
                      title="העתק את כל הפרומפט (כל 12 הבלוקים) ללוח"
                      className={`px-2 py-1 rounded-lg text-[10px] font-black transition cursor-pointer flex items-center gap-1 shrink-0 border ${
                        fullPromptCopied
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                          : "bg-[#141822] hover:bg-[#1E2433] text-slate-200 border-slate-700"
                      }`}
                    >
                      {fullPromptCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{fullPromptCopied ? "הועתק!" : "העתק הכל"}</span>
                    </button>
                  </div>

                  {/* Text search across all blocks */}
                  <div className="px-2.5 pt-2.5 pb-1 bg-[#0e1017] border-b border-slate-850/50">
                    <div className="flex items-center gap-1.5 bg-[#050608] border border-slate-800 focus-within:border-sky-500 rounded-lg px-2">
                      <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <input
                        type="text"
                        value={promptSearch}
                        onChange={(e) => { setPromptSearch(e.target.value); setPromptSearchPos(-1); }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            goToPromptSearchMatch(e.shiftKey ? promptSearchPos - 1 : promptSearchPos + 1);
                          } else if (e.key === "Escape") {
                            setPromptSearch("");
                            setPromptSearchPos(-1);
                          }
                        }}
                        placeholder="חיפוש טקסט בפרומפט..."
                        dir="rtl"
                        className="flex-1 min-w-0 py-1.5 bg-transparent text-xs font-semibold text-slate-100 placeholder-slate-600 focus:outline-none"
                      />
                      {promptSearchQuery && (
                        <>
                          <span className={`text-[9.5px] font-mono font-bold shrink-0 ${promptSearchMatches.length ? "text-sky-300" : "text-rose-300"}`}>
                            {promptSearchMatches.length
                              ? `${promptSearchPos >= 0 ? promptSearchPos + 1 : 0}/${promptSearchMatches.length}`
                              : "אין תוצאות"}
                          </span>
                          <button
                            type="button"
                            onClick={() => goToPromptSearchMatch(promptSearchPos - 1)}
                            disabled={!promptSearchMatches.length}
                            title="התוצאה הקודמת (Shift+Enter)"
                            className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => goToPromptSearchMatch(promptSearchPos + 1)}
                            disabled={!promptSearchMatches.length}
                            title="התוצאה הבאה (Enter)"
                            className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => { setPromptSearch(""); setPromptSearchPos(-1); }}
                            title="נקה חיפוש"
                            className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Scrollable tabs */}
                  <div className="flex-1 overflow-y-auto p-2.5 pb-24 space-y-1.5 scrollbar-thin scrollbar-thumb-slate-800">
                    {[
                      { key: "welcomeMessage", title: "הודעת פתיחה ותפריט ראשי", emoji: "👋", desc: "הודעת פתיחה, ברכה ותפריט אפשרויות/כפתורים", value: welcomeMessage },
                      { key: "botIdentity", title: "זהות הבוט ומאפייניו", emoji: "🤖", desc: "שם וזהות הבוט", value: botIdentity },
                      { key: "coursesInfo", title: "מה אני מוכר — שירותים/מוצרים/קורסים", emoji: "📖", desc: "פירוט השירותים או הקורסים של העסק", value: coursesInfo },
                      { key: "kidsCourses", title: "קהל יעד וסיגמנטים מיוחדים", emoji: "👥", desc: "סיגמנטים ספציפיים (לדוגמה: ילדים/מבוגרים/VIP)", value: kidsCourses },
                      { key: "conversationFlow", title: "זרימת ושלבי השיחה", emoji: "💬", desc: "שלבי ההתקדמות בשיחה", value: conversationFlow },
                      { key: "writingStyle", title: "טון ואופן כתיבה", emoji: "✍️", desc: "סגנון הניסוח וההודעות", value: writingStyle },
                      { key: "faqAnswers", title: "שאלות פופולריות (FAQ)", emoji: "❓", desc: "תשובות מפורטות לשאלות", value: faqAnswers },
                      { key: "whatNotToDo", title: "חוקי ברזל (מה לא לעשות)", emoji: "⚠️", desc: "מגבלות קריטיות ואיסורים", value: whatNotToDo },
                      { key: "syllabusLinks", title: "ברושורים, חומרי מידע וקישורים", emoji: "🔗", desc: "לינקים ישירים לקטלוגים וברושורים", value: syllabusLinks },
                      { key: "humanEscalation", title: "אסקלציה לאנוש (הפניה לנציג)", emoji: "📞", desc: "מתי ואיך להפנות למנהל", value: humanEscalation },
                      { key: "imagesInfo", title: "תמונות וגלריית מדיה", emoji: "🖼️", desc: "קישורים לתמונות וגלריות להמחשה", value: imagesInfo },
                      { key: "videosInfo", title: "סרטוני וידאו והדרכה", emoji: "🎥", desc: "קישורים לסרטונים והסברים ויזואליים", value: videosInfo }
                    ].map((sec) => {
                      const isActive = activeModalTab === sec.key;
                      const charCount = (sec.value || "").trim().length;
                      const matchCount = promptSearchMatches.filter(m => m.key === sec.key).length;
                      const dimmed = !!promptSearchQuery && matchCount === 0 && !isActive;
                      
                      return (
                        <button
                          key={sec.key}
                          type="button"
                          onClick={() => {
                            if (matchCount > 0) {
                              goToPromptSearchMatch(promptSearchMatches.findIndex(m => m.key === sec.key));
                              return;
                            }
                            setActiveModalTab(sec.key);
                            setMobileWorkspaceTab("editor");
                          }}
                          className={`w-full text-right p-3 rounded-xl transition duration-150 flex items-center justify-between cursor-pointer group border ${dimmed ? "opacity-40 " : ""}${
                            isActive 
                              ? "bg-[#181d2d] text-sky-400 border-sky-500/30 font-bold shadow-md ring-1 ring-sky-500/10" 
                              : "bg-[#0c0d13]/70 hover:bg-[#141724]/40 hover:text-slate-200 text-slate-300 border-transparent"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-base group-hover:scale-110 transition duration-150 flex-shrink-0">{sec.emoji}</span>
                            <div className="flex flex-col min-w-0 text-right">
                              <span className="text-xs truncate font-bold text-slate-100 group-hover:text-white transition duration-150">{sec.title}</span>
                              <span className="text-[9px] text-slate-500 truncate leading-relaxed font-semibold">{sec.desc}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 flex-shrink-0 mr-2">
                            {matchCount > 0 && (
                              <span className="text-[9.5px] bg-sky-500/15 text-sky-300 border border-sky-500/40 px-2 py-0.5 rounded-lg font-mono font-bold shadow-sm" title="מספר התוצאות בבלוק">
                                🔍 {matchCount}
                              </span>
                            )}
                            {charCount > 0 ? (
                              <span className="text-[9.5px] bg-[#07130e] text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-lg font-mono font-bold shadow-sm">
                                {charCount} תווים
                              </span>
                            ) : (
                              <span className="text-[9.5px] bg-[#16080a] text-rose-300 border border-rose-500/40 px-2 py-0.5 rounded-lg font-mono font-bold shadow-sm">
                                ריק
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Static dynamic tag info in bottom list */}
                  <div className="p-4 border-t border-slate-850 bg-[#0d0f16]/90 flex flex-col gap-2">
                    <span className="text-[9.5px] font-black text-slate-500 tracking-wider">🏷️ תגיות דינמיות מותאמות:</span>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-0.5 bg-[#050609] border border-slate-800 p-2 rounded-lg text-center">
                        <span className="font-mono text-[9px] text-sky-400 font-bold">{`{BusinessName}`}</span>
                        <span className="text-[8px] text-slate-500 font-bold truncate mt-0.5" title={businessName || "עסק דיגיטלי"}>{businessName || "עסק דיגיטלי"}</span>
                      </div>
                      <div className="flex flex-col gap-0.5 bg-[#050609] border border-slate-800 p-2 rounded-lg text-center">
                        <span className="font-mono text-[9px] text-sky-400 font-bold">{`{OwnerPhone}`}</span>
                        <span className="text-[8px] text-slate-500 font-bold truncate mt-0.5" title={ownerPhone || "טרם הוגדר"}>{ownerPhone || "טרם הוגדר"}</span>
                      </div>
                    </div>
                  </div>

                </div>

                {/* 2. Main Middle Spacious Canvas Column (lg:col-span-6) */}
                <div className={`${mobileWorkspaceTab === 'editor' ? 'flex' : 'hidden'} lg:flex lg:col-span-6 h-full min-h-0 flex-col bg-[#0b0c10] overflow-y-auto border-l border-slate-850`} dir="rtl">
                  {(() => {
                    const secList = [
                      { key: "welcomeMessage", title: "הודעת פתיחה ותפריט ראשי", placeholder: "הגדר את הודעת הפתיחה, הברכה ותפריט הניווט הראשוני בסגנון כפתורים/רשימה...", starter: "👋 שלום וברוכים הבאים!\nשמי העוזר הדיגיטלי.\n\n[1. 📖 קורסים ומסלולי לימוד]\n[2. 🎁 שיחת ייעוץ במתנה]\n[3. 📞 דבר עם נציג אנושי]" },
                      { key: "botIdentity", title: "זהות הבוט ומאפייניו", placeholder: "הגדר את שם הבוט, התפקיד שלו, הערכים שלו והאופן שבו הוא מציג את עצמו...", starter: "אתה עוזר דיגיטלי ייעודי ונציג שירות ומכירות מקצועי..." },
                      { key: "coursesInfo", title: "מה אני מוכר — שירותים/מוצרים/קורסים", placeholder: "פרט פה את המוצרים והקורסים...", starter: "פירוט הקורסים והשירותים שאנו מציעים..." },
                      { key: "kidsCourses", title: "קהל יעד וסיגמנטים מיוחדים", placeholder: "פרט מיהו קהל היעד...", starter: "קהל היעד המרכזי שלנו כולל..." },
                      { key: "conversationFlow", title: "זרימת ושלבי השיחה", placeholder: "הגדר את השלבים שהשיחה צריכה לעבור...", starter: "שלבי השיחה המומלצים..." },
                      { key: "writingStyle", title: "טון ואופן כתיבה", placeholder: "איך הבוט צריך להתבטא...", starter: "טון הדיבור צריך להיות חם, מקצועי, מזמין..." },
                      { key: "faqAnswers", title: "שאלות פופולריות (FAQ)", placeholder: "תשובות מוכנות לשאלות שכיחות...", starter: "שאלות ותשובות נפוצות..." },
                      { key: "whatNotToDo", title: "חוקי ברזל (מה לא לעשות)", placeholder: "רשום מה אסור לבוט לעשות...", starter: "חוקי ברזל ואיסורים..." },
                      { key: "syllabusLinks", title: "ברושורים, חומרי מידע וקישורים", placeholder: "קישורים לקטלוגים וברושורים...", starter: "קישורים וחומרי מידע..." },
                      { key: "humanEscalation", placeholder: "מתי להעביר לנציג אנושי...", title: "אסקלציה לאנוש (הפניה לנציג)", starter: "במידה והלקוח מבקש נציג אנושי..." },
                      { key: "imagesInfo", title: "תמונות וגלריית מדיה", placeholder: "תמונות וגלריות...", starter: "גלריית תמונות ותכנים ויזואליים..." },
                      { key: "videosInfo", title: "סרטוני וידאו והדרכה", placeholder: "סרטוני וידאו...", starter: "סרטוני הדרכה ווידאו..." }
                    ];

                    const sec = secList.find(s => s.key === activeModalTab) || secList[0];
                    const activeVal = sec.key === "welcomeMessage" ? welcomeMessage
                      : sec.key === "botIdentity" ? botIdentity
                      : sec.key === "coursesInfo" ? coursesInfo
                      : sec.key === "kidsCourses" ? kidsCourses
                      : sec.key === "conversationFlow" ? conversationFlow
                      : sec.key === "writingStyle" ? writingStyle
                      : sec.key === "faqAnswers" ? faqAnswers
                      : sec.key === "whatNotToDo" ? whatNotToDo
                      : sec.key === "syllabusLinks" ? syllabusLinks
                      : sec.key === "humanEscalation" ? humanEscalation
                      : sec.key === "imagesInfo" ? imagesInfo
                      : sec.key === "videosInfo" ? videosInfo
                      : "";

                    const resolvedStarter = sec.starter;

                    return (
                      <div className="p-4 sm:p-6 flex flex-col gap-4 flex-1">
                        
                        {/* Title Header Bar */}
                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-[#11131c] p-4 rounded-2xl border border-slate-800 shadow-sm">
                          <div className="flex items-center justify-between w-full sm:w-auto gap-3">
                            <div>
                              <span className="text-[10px] text-sky-400 font-extrabold uppercase tracking-widest block">עריכת חלק פנימי</span>
                              <h3 className="text-sm sm:text-base font-black text-white">{sec.title}</h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => setMobileWorkspaceTab("blocks")}
                              className="lg:hidden px-3 py-1.5 bg-[#171b29] hover:bg-[#20263b] text-sky-300 border border-sky-500/30 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer shadow-sm"
                            >
                              <span>📋 רשימת הבלוקים</span>
                            </button>
                          </div>

                          <div className="flex items-center gap-2 w-full sm:w-auto">
                            <button
                              type="button"
                              onClick={copyFullPrompt}
                              title="העתק את כל הפרומפט של הסוכן (כל 12 הבלוקים) ללוח"
                              className={`shrink-0 px-4 py-2.5 rounded-xl text-[10.5px] font-black transition duration-150 cursor-pointer flex items-center justify-center gap-1.5 border shadow ${
                                fullPromptCopied
                                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                                  : "bg-[#141822] hover:bg-[#1E2433] text-slate-200 border-slate-700"
                              }`}
                            >
                              {fullPromptCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{fullPromptCopied ? "הועתק!" : "📋 העתק את כל הפרומפט"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                handlePromptPartChange(sec.key as any, resolvedStarter);
                              }}
                              className="w-full sm:w-auto px-4 py-2.5 bg-gradient-to-r from-sky-500/25 to-indigo-500/25 hover:from-sky-500/35 hover:to-indigo-500/35 text-sky-300 hover:text-white border border-sky-400/25 hover:border-sky-400/50 rounded-xl transition duration-150 text-[10.5px] font-black cursor-pointer flex items-center justify-center gap-1.5 shadow"
                            >
                              <span>✨ טען ניסוח בסיס מומלץ (Auto AI)</span>
                            </button>
                          </div>
                        </div>

                        {/* Format tools toolbar */}
                        <div className="flex flex-wrap gap-1.5 bg-[#10121D] p-2.5 rounded-xl border border-slate-800/80 select-none items-center">
                          <button
                            onClick={() => {
                              const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                              if (el) insertMarkdownIntoElement(el, "*", "*", sec.key, activeVal);
                            }}
                            className="px-3.5 py-1 text-xs bg-[#171A26] text-slate-350 hover:bg-[#22273b] hover:text-white rounded-lg border border-slate-800/80 italic transition duration-150 cursor-pointer"
                            title="טקסט נטוי"
                          >
                            I
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                              if (el) insertMarkdownIntoElement(el, "- ", "", sec.key, activeVal);
                            }}
                            className="px-3 py-1 text-xs bg-[#171A26] text-slate-350 hover:bg-[#22273b] hover:text-white rounded-lg border border-slate-800/80 transition duration-150 cursor-pointer"
                            title="רשימה עם תבליטים"
                          >
                            • רשימה
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                              if (el) insertMarkdownIntoElement(el, "1. ", "", sec.key, activeVal);
                            }}
                            className="px-3 py-1 text-xs bg-[#171A26] text-slate-350 hover:bg-[#22273b] hover:text-white rounded-lg border border-slate-800/80 transition duration-150 cursor-pointer"
                            title="רשימה ממוספרת"
                          >
                            1. רשימה
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                              if (el) insertMarkdownIntoElement(el, "```\n", "\n```", sec.key, activeVal);
                            }}
                            className="px-3 py-1 text-xs bg-[#171A26] text-slate-350 hover:bg-[#22273b] hover:text-white rounded-lg border border-slate-800/80 font-mono transition duration-150 cursor-pointer"
                            title="בלוק קוד"
                          >
                            &lt;/&gt;
                          </button>

                          <div className="h-4 w-px bg-slate-800 self-center mx-1.5" />
                          
                          <span className="text-[10px] text-slate-500 font-bold ml-1">הוסף אימוג'י כללי:</span>
                          <div className="flex items-center gap-1">
                            {["🤖", "💬", "📞", "📅", "✅", "⚠️", "💡", "🚀", "🎓", "🔗"].map(emoji => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => {
                                  const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                                  if (el) insertMarkdownIntoElement(el, emoji, "", sec.key, activeVal);
                                }}
                                className="p-1 hover:bg-[#22273b] rounded-md transition text-xs cursor-pointer hover:scale-110"
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Part-Specific Recommended Emojis Ribbon */}
                        {(() => {
                          const specificRecommend = RECOMMENDED_EMOJIS_BY_PART[sec.key] || [];
                          if (specificRecommend.length === 0) return null;
                          return (
                            <div className="bg-[#0e1017] p-3 rounded-xl border border-slate-800/60 select-none flex flex-col gap-2">
                              <span className="text-[10px] text-slate-400 font-extrabold flex items-center gap-1">
                                <span>💡</span>
                                <span>אימוג'ים מומלצים ומילות מפתח לחלק זה ({sec.title}):</span>
                              </span>
                              <div className="flex flex-col gap-2">
                                {specificRecommend.map((group, gIdx) => (
                                  <div key={gIdx} className="flex flex-wrap items-center gap-1.5 bg-[#07080c]/50 p-2 rounded-lg border border-slate-900">
                                    <span className="text-[9.5px] text-slate-500 font-bold ml-1.5 shrink-0 block">{group.label}:</span>
                                    <div className="flex flex-wrap gap-1">
                                      {group.emojis.map((emoji) => (
                                        <button
                                          key={emoji}
                                          type="button"
                                          onClick={() => {
                                            const el = document.getElementById(`modal-prompt-area-${sec.key}`) as HTMLTextAreaElement;
                                            if (el) insertMarkdownIntoElement(el, emoji, "", sec.key, activeVal);
                                          }}
                                          className="px-2 py-1 bg-[#141624] hover:bg-slate-800 rounded-lg transition text-xs cursor-pointer hover:scale-110 text-slate-200 hover:text-white border border-slate-800/40 text-center flex items-center justify-center shadow"
                                        >
                                          {emoji}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })()}

                        {/* AI Improvement Input & Action Panel */}
                        <div className="bg-gradient-to-br from-indigo-950/20 via-blue-950/15 to-slate-950/20 border border-blue-500/20 rounded-2xl p-4 flex flex-col gap-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="text-sm">✨</span>
                              <span className="text-xs font-black text-sky-300">שיפור ומשוב אישי בעזרת AI עבור "{sec.title}"</span>
                            </div>
                            <span className="text-[9.5px] bg-[#1a2d4c] text-sky-400 border border-sky-500/20 rounded-full font-black px-2 py-0.5">מנוע AI חכם</span>
                          </div>

                          <div className="flex flex-col sm:flex-row gap-2 items-stretch">
                            <input
                              type="text"
                              value={aiImproveInstruction}
                              onChange={(e) => setAiImproveInstruction(e.target.value)}
                              placeholder="רשום פה מה לשפר (למשל: 'הפוך את מטרות השיחה לממוקדות יותר', 'שפר את שאלת הפתיחה', או 'הוסף עוד אימוג׳ים מתאימים'...)"
                              className="flex-1 px-3 py-2 bg-[#050608] border border-slate-800 rounded-xl text-xs sm:text-sm font-semibold text-slate-100 focus:outline-[#0c0e14]/50 focus:border-sky-500 placeholder-slate-600 block"
                              dir="rtl"
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && aiImproveInstruction.trim() && !isImprovingPart) {
                                  e.preventDefault();
                                  improvePromptPartWithAI(sec.key, sec.title, activeVal);
                                }
                              }}
                            />
                            <button
                              type="button"
                              disabled={isImprovingPart}
                              onClick={() => improvePromptPartWithAI(sec.key, sec.title, activeVal)}
                              className={`px-4 py-2 rounded-xl text-xs font-black font-sans shrink-0 transition duration-150 flex items-center justify-center gap-1.5 border min-w-[120px] ${
                                isImprovingPart
                                  ? "bg-slate-800/80 text-slate-500 border-slate-800 cursor-not-allowed"
                                  : aiImproveInstruction.trim()
                                    ? "bg-[#183a6f]/60 hover:bg-[#1f4a8d] text-sky-200 border-sky-505/20 hover:border-sky-500/45 cursor-pointer shadow"
                                    : "bg-slate-900 text-slate-500 border-slate-850 cursor-not-allowed"
                              }`}
                            >
                              {isImprovingPart ? (
                                <>
                                  <span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-t-transparent border-sky-400 rounded-full shrink-0"></span>
                                  <span>משפר...</span>
                                </>
                              ) : (
                                <>
                                  <span>✨ שפר בעזרת AI</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Textarea or Firebase Media Uploader Component */}
                        {(sec.key === "imagesInfo" || sec.key === "videosInfo") ? (
                          <div className="flex-1 flex flex-col gap-3 min-h-[350px]">
                            {sec.key === "imagesInfo" && <SiteFramesLine status={agents.find(a => a.id === activeId)?.framesStatus} />}
                            <FirebaseMediaUploader
                              mediaType={sec.key === "imagesInfo" ? "image" : "video"}
                              title={sec.title}
                              value={activeVal}
                              onChange={(val) => handlePromptPartChange(sec.key as any, val)}
                              isReadonly={false}
                            />
                            
                            {/* Optional Raw Textarea fallback for power users */}
                            <details className="bg-[#050608] border border-slate-800 rounded-xl p-3 text-xs">
                              <summary className="font-extrabold text-slate-400 cursor-pointer hover:text-white select-none">
                                📝 תצוגת טקסט גולמי (Raw Prompt Data)
                              </summary>
                              <textarea
                                id={`modal-prompt-area-${sec.key}`}
                                placeholder={sec.placeholder}
                                value={activeVal}
                                onChange={(e) => handlePromptPartChange(sec.key as any, e.target.value)}
                                className="w-full mt-2 p-3 bg-[#08090f] border border-slate-800 rounded-lg text-xs font-mono text-slate-300 h-32 resize-y focus:outline-none focus:border-sky-500"
                                dir="rtl"
                              />
                            </details>
                          </div>
                        ) : (
                          <div className="flex-1 flex flex-col min-h-[350px]">
                            <textarea
                              id={`modal-prompt-area-${sec.key}`}
                              placeholder={sec.placeholder}
                              value={activeVal}
                              onChange={(e) => handlePromptPartChange(sec.key as any, e.target.value)}
                              className="w-full flex-1 p-5 border rounded-2xl text-xs sm:text-sm font-semibold focus:outline-none font-mono leading-relaxed resize-none placeholder-slate-700 h-full scrollbar-thin bg-[#050608] border-slate-800 text-slate-100 focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500"
                              dir="rtl"
                            />
                          </div>
                        )}

                        {/* WhatsApp list menus cut each option title at 24 characters */}
                        {sec.key === "welcomeMessage" && (() => {
                          const tooLong = Array.from(activeVal.matchAll(/\[\s*(?:\d+\s*[.)-]\s*)?([^\]\n]+)\]/g))
                            .map(m => m[1].trim())
                            .filter(label => Array.from(label).length > 24);
                          if (tooLong.length === 0) return null;
                          return (
                            <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-3 text-xs text-amber-200 leading-relaxed" dir="rtl">
                              <div className="font-black mb-1">⚠️ בוואטסאפ כל כפתור בתפריט נחתך אחרי 24 תווים. כדאי לקצר:</div>
                              {tooLong.map((label, i) => (
                                <div key={i}>• {label} <span className="text-amber-400/80">({Array.from(label).length} תווים, יוצג: "{Array.from(label).slice(0, 24).join("")}")</span></div>
                              ))}
                            </div>
                          );
                        })()}

                        {/* File Upload Area specifically for Brochures and Information */}
                        {sec.key === "syllabusLinks" && (
                          <div className="border border-dashed border-sky-500/35 rounded-2xl p-5 bg-sky-500/5 flex flex-col sm:flex-row items-center justify-between gap-4 mt-2 transition duration-200 hover:border-sky-500/55 select-none" dir="rtl">
                            <div className="flex items-center gap-3">
                              <span className="text-3xl">📁</span>
                              <div className="flex flex-col text-right">
                                <span className="text-xs font-black text-sky-400">
                                  {partFileLoading ? "⏳ מעבד ומחלץ טקסט מהמחירון/ברושור..." : "העלאת ברושורים וחומרי מידע ישירות אל החלק הנבחר (PDF, Word, TXT, CSV)"}
                                </span>
                                <span className="text-[10px] text-slate-400 font-extrabold mt-0.5 leading-normal">
                                  רוצה להזין מחירון שלם, ברושור או קובץ פירוט מוצרים? גרור לפה או לחץ על הכפתור. נפרסר את הטקסט ונשבץ אותו אוטומטית!
                                </span>
                              </div>
                            </div>

                            <label className="shrink-0 flex items-center gap-2 p-2.5 px-4 bg-gradient-to-tr from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white font-black rounded-xl text-xs transition duration-200 cursor-pointer shadow border border-sky-450/20 hover:scale-102">
                              <Paperclip className="w-3.5 h-3.5 text-sky-200" />
                              <span>בחירת קובץ להעלאה 📎</span>
                              <input
                                type="file"
                                accept=".txt,.json,.csv,.md,.pdf"
                                className="hidden"
                                disabled={partFileLoading}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) {
                                    handlePartFileSelect(file, "syllabusLinks");
                                  }
                                }}
                              />
                            </label>
                          </div>
                        )}

                          {/* Active Area count footer */}
                          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold border-t border-slate-850 pt-3 select-none">
                            <div className="flex items-center gap-3 font-mono">
                              <span>תווים: {activeVal.length}</span>
                              <span className="text-slate-800">|</span>
                              <span>מילים: {activeVal.split(/\s+/).filter(Boolean).length}</span>
                            </div>
                          </div>

                       </div>
                     );
                   })()}
                 </div>

                 {/* 3. Live Preview of Compiled Markdown Prompt (lg:col-span-3) */}
                 <div className={`${mobileWorkspaceTab === 'preview' ? 'flex' : 'hidden'} lg:flex lg:col-span-3 h-full min-h-0 overflow-hidden bg-[#08090d] border-r border-[#161a24] flex-col`} dir="rtl">
                   
                   <div className="p-3.5 border-b border-slate-850/50 flex items-center justify-between bg-[#0e1017] select-none">
                     <div className="flex items-center gap-2">
                       <span className="text-base text-sky-400">📝</span>
                       <span className="text-[11px] font-black text-slate-350 tracking-wide">תצוגה מקדימה של הפרומפט המחובר (Live)</span>
                     </div>
                   </div>

                   {/* Rendering full combined prompt */}
                   <div className="flex-1 overflow-y-auto p-4 pb-32 font-mono text-xs text-slate-300 space-y-4 scrollbar-thin scrollbar-thumb-slate-800 scrollbar-track-slate-950/30 text-right" dir="rtl">
                     {[
                       { key: "welcomeMessage", title: "👋 הודעת פתיחה ותפריט ראשי", text: welcomeMessage },
                       { key: "botIdentity", title: "🤖 זהות הבוט ומאפייניו", text: botIdentity },
                       { key: "coursesInfo", title: "📖 מה אני מוכר — מוצרים/שירותים/קורסים", text: coursesInfo },
                       { key: "kidsCourses", title: "👥 קהל יעד וסיגמנטים מיוחדים", text: kidsCourses },
                       { key: "conversationFlow", title: "💬 זרימת ושלבי השיחה", text: conversationFlow },
                       { key: "writingStyle", title: "✍️ טון ואופן כתיבה", text: writingStyle },
                       { key: "faqAnswers", title: "❓ תשובות לשאלות נפוצות", text: faqAnswers },
                       { key: "whatNotToDo", title: "⚠️ מה לא לעשות (חוקי הברזל)", text: whatNotToDo },
                       { key: "syllabusLinks", title: "🔗 ברושורים, קטלוגים וקישורים", text: syllabusLinks },
                       { key: "humanEscalation", title: "📞 אסקלציה לאנוש (הפניה לנציג)", text: humanEscalation },
                        { key: "imagesInfo", title: "🖼️ תמונות וגלריית מדיה", text: imagesInfo },
                        { key: "videosInfo", title: "🎥 סרטוני וידאו והדרכה", text: videosInfo }
                     ].map(part => (
                       <div key={part.key} className="space-y-1 text-right" dir="rtl">
                         <span className="text-sky-455 font-extrabold block text-[9.5px] tracking-wide">{part.title}:</span>
                         <div className="bg-slate-900/50 p-2.5 rounded-lg border border-slate-850 text-slate-200 whitespace-pre-wrap leading-relaxed select-all">
                            {part.text.trim() ? part.text : <span className="text-slate-600 font-semibold italic">ריק - טרם הוגדר תוכן</span>}
                          </div>
                        </div>
                      ))}
                    </div>

                  </div>
                </div>
              </motion.div>
            </div>
          )}

          {showWizardModal && (
            <div className="fixed inset-0 z-[100] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 shadow-2xl" dir="rtl">
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-[#0b0c16] border border-slate-800 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden font-sans text-right"
              >
                {/* Modal Header */}
                <div className="bg-[#0d0f1c] border-b border-slate-850 px-6 py-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 bg-gradient-to-tr from-amber-500/20 to-rose-500/20 rounded-xl border border-amber-500/20 shadow-inner">
                      <Sparkles className="w-5 h-5 text-amber-400" />
                    </div>
                    <div>
                      <h3 className="text-sm sm:text-base font-black text-white flex items-center gap-2">
                        <span>קוסם ה-AI ליצירת סוכן דיגיטלי חדש 🪄</span>
                        <span className="text-[10px] bg-amber-500/10 text-amber-450 border border-amber-500/20 px-2 py-0.5 rounded-full font-black">AI Co-Worker</span>
                      </h3>
                      <p className="text-[10px] sm:text-[11px] text-slate-400 font-bold mt-0.5">צור, נתח ואפיין סוכן חכם מאפס באמצעות מנוע ג'מיני של Google</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowWizardModal(false)}
                    className="p-1.5 hover:bg-slate-850 text-slate-400 hover:text-white rounded-lg transition cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Progress step bar */}
                <div className="bg-[#080911] px-6 py-4 border-b border-slate-850 flex items-center justify-between text-xs font-black select-none text-slate-400">
                  <div className="flex items-center gap-8 w-full justify-around">
                    {[
                      { nr: 1, label: "שלב 1/2: הגדרות ומקורות ידע", activeSteps: [1, 2] },
                      { nr: 2, label: "שלב 2/2: סנכרון והקמת הסוכן לענן", activeSteps: [3] }
                    ].map((step, idx) => {
                      const isActive = step.activeSteps.includes(wizardStep);
                      const isDone = idx === 0 && wizardStep === 3;
                      return (
                        <div key={idx} className="flex items-center gap-2">
                          <span className={`w-6 h-6 rounded-full flex items-center justify-center font-mono text-[11px] font-black border ${
                            isActive 
                              ? "bg-amber-500 text-slate-950 border-amber-400 shadow-md shadow-amber-500/25" 
                              : isDone 
                                ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" 
                                : "bg-slate-900 text-slate-500 border-slate-800"
                          }`}>
                            {idx + 1}
                          </span>
                          <span className={`${isActive ? "text-white font-extrabold" : "text-slate-500 font-bold"} text-[10.5px]`}>
                            {step.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Step Contents */}
                {wizardStep === 1 && (
                  <div className="flex-1 flex flex-col gap-5 overflow-y-auto p-6 scrollbar-thin scrollbar-thumb-slate-800">
                    <div className="bg-gradient-to-r from-sky-500/10 to-indigo-500/10 border border-sky-500/20 rounded-xl p-4 flex items-start gap-3">
                      <Sparkles className="w-5 h-5 text-sky-400 mt-0.5 flex-shrink-0" />
                      <div className="flex-1">
                        <div className="flex items-center justify-between mb-1">
                          <p className="text-xs font-bold text-sky-305">ברוך הבא לקוסם ה-AI של עסק חכם!</p>
                          <span className="text-[10px] bg-sky-500/25 text-sky-300 px-2 py-0.5 rounded-full font-black">שלב 1/2 (א)</span>
                        </div>
                        <p className="text-[11px] text-slate-400 font-semibold mt-0.5">הזן את פרטי העסק הבסיסיים כדי שנוכל לכייל עבורך את עוזר ה-AI בצורה אישית ומקצועית.</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-right">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-black text-slate-300">שם העסק 🏢</label>
                        <input
                          type="text"
                          value={wizardBusinessName}
                          onChange={(e) => setWizardBusinessName(e.target.value)}
                          placeholder="לדוגמה: אקדמיית הקוד אקספרט..."
                          className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-sky-500 font-bold"
                          dir="rtl"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-xs font-black text-slate-300">שם הנציג / בעל העסק להפניית לקוחות 👤</label>
                        <input
                          type="text"
                          value={wizardOwnerName}
                          onChange={(e) => setWizardOwnerName(e.target.value)}
                          placeholder="שם הנציג שיקבל פניות (למשל: מנהל המשתלם, אריאל מהנגרייה, נציג השירות)"
                          className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-sky-500 font-bold"
                          dir="rtl"
                        />
                      </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-black text-slate-300">מזהה סוכן Bot ID ייחודי לענן 🔑</label>
                      <input
                        type="text"
                        value={wizardBotId}
                        onChange={(e) => setWizardBotId(e.target.value)}
                        placeholder="לדוגמה: bot_expert"
                        className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-sky-400 font-mono focus:outline-none focus:border-sky-500 font-bold"
                        dir="ltr"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-black text-slate-300">
                        טלפון ליצירת קשר ומעבר לנציג <span className="text-red-500 font-bold">*</span> 📞
                      </label>
                      <CountryPhoneInput
                        id="wizardOwnerPhone"
                        value={wizardOwnerPhone}
                        onChange={(val, isValid, error) => {
                          setWizardOwnerPhone(val);
                          setWizardOwnerPhoneError(error);
                        }}
                        placeholder="רשום טלפון ללא קידומת (למשל: 054-7866119)"
                        isLt={false}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-black text-slate-300">
                        אימייל משויך לסוכן <span className="text-red-500 font-bold">*</span> ✉️
                      </label>
                      <input
                        type="email"
                        value={wizardAgentEmail}
                        onChange={(e) => setWizardAgentEmail(e.target.value)}
                        placeholder="לדוגמה: business@gmail.com"
                        className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-sky-500 font-bold"
                        dir="ltr"
                        required
                      />
                    </div>

                    <div className="col-span-1 sm:col-span-2 space-y-1.5">
                      <label className="block text-xs font-black text-slate-300">תבנית בסיס / אופי הפעילות של הסוכן ⚙️</label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {[
                          { id: "sales", title: "סוכן שיווק ומכירות 🚀", desc: "סוכן דינמי החותר להשארת פרטים ותזמון שיעורי התנסות/פגישות" },
                          { id: "support", title: "סוכן תמיכה ושירות 🛠️", desc: "סוכן המסייע במענה לשאלות נפוצות, פתרון בעיות ומתן מידע" },
                          { id: "leads", title: "יועץ לימודים ואופטימיזציה 🎓", desc: "סוכן עם מיקוד אקדמי המלווה בסבלנות קהלי יעד הורים וילדים" }
                        ].map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => setWizardTemplateId(tpl.id)}
                            className={`p-3 rounded-xl text-right border transition cursor-pointer flex flex-col gap-1 ${
                              wizardTemplateId === tpl.id
                                ? isLt
                                  ? "bg-indigo-50 border-indigo-500 text-indigo-900 shadow-md ring-1 ring-indigo-550/20"
                                  : "bg-sky-550/10 border-sky-500 text-white shadow-lg ring-1 ring-sky-500/20"
                                : isLt
                                  ? "bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-350"
                                  : "bg-slate-950/40 border-slate-850 text-slate-400 hover:border-slate-800"
                            }`}
                          >
                            <span className="text-xs font-extrabold">{tpl.title}</span>
                            <span className={`text-[10px] opacity-75 leading-relaxed font-semibold ${
                              wizardTemplateId === tpl.id
                                ? isLt ? "text-indigo-800" : "text-white"
                                : isLt ? "text-slate-500" : "text-slate-400"
                            }`}>{tpl.desc}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {wizardStep === 2 && (
                <div className="flex-1 flex flex-col gap-5 overflow-y-auto p-6 scrollbar-thin scrollbar-thumb-slate-800 text-right">
                  <div className="bg-gradient-to-r from-amber-500/10 to-rose-500/10 border border-amber-500/20 rounded-xl p-4 flex items-start gap-3">
                    <Sparkles className="w-5 h-5 text-amber-500 text-amber-400 mt-0.5 flex-shrink-0" />
                    <div className="flex-1">
                      <div className="flex items-center justify-between mb-1">
                        <p className="text-xs font-bold text-amber-300">הזן חומרי למידה ומקורות ידע 📚</p>
                        <span className="text-[10px] bg-amber-500/25 text-amber-300 px-2 py-0.5 rounded-full font-black">שלב 1/2 (ב)</span>
                      </div>
                      <p className="text-[11px] text-slate-400 font-semibold mt-0.5">סרוק באופן אוטומטי את האתר העסקי שלך או הדבק חומרים ידניים (שיעורים, קטלוגים, מחירים).</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    
                    {/* Website scanning */}
                    <div className="space-y-3 bg-[#08090d]/30 p-4 border border-slate-850 rounded-xl flex flex-col h-full text-right font-sans" dir="rtl">
                      <h4 className="text-xs font-black text-sky-400 pb-1.5 border-b border-slate-800 flex items-center justify-end gap-1.5 font-sans font-black">
                        <ExternalLink className="w-4 h-4 text-sky-450" />
                        <span>מקור ידע א': ניתוח אתר עסקי או דף נחיתה 🌐</span>
                      </h4>

                      <div className="flex gap-2">
                        <input
                          type="text"
                          placeholder="הזן כתובת אתר (לדוגמה: sub.domain.dev, shop.ai, bareket.co.il)..."
                          value={wizardWebsiteUrl}
                          onChange={(e) => setWizardWebsiteUrl(e.target.value)}
                          className="flex-1 px-3 py-2 bg-slate-950 border border-slate-850 rounded-xl text-xs font-mono text-left focus:outline-none focus:border-sky-500 text-slate-205"
                          dir="ltr"
                        />
                        <button
                          type="button"
                          disabled={isExploringUrl}
                          onClick={handleExploreWebsiteURL}
                          className="px-4 py-2 bg-sky-600 hover:bg-sky-550 text-white font-extrabold rounded-xl text-xs cursor-pointer flex items-center gap-1.5 shrink-0 transition"
                        >
                          {isExploringUrl ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" />
                          ) : (
                            <span>🔍 סרוק אתר</span>
                          )}
                        </button>
                      </div>

                      <div className="flex-1 bg-slate-950/40 rounded-xl border border-slate-850 p-3 min-h-[140px] flex flex-col overflow-y-auto max-h-[220px]">
                        {isExploringUrl ? (
                          <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
                            <span className="animate-spin inline-block w-6 h-6 border-2 border-t-transparent border-sky-400 rounded-full shrink-0"></span>
                            <span className="text-[11px] font-black text-sky-455 mt-2 block">סורק ומנתח את האתר, אנא המתן...</span>
                          </div>
                        ) : explorerAnalysis ? (
                          <div className="space-y-2 whitespace-pre-wrap leading-relaxed text-slate-300 font-semibold font-sans text-right" dir="rtl">
                            <div className="border-b border-slate-800 pb-1 font-black text-sky-455 text-xs">סיכום ממצאי ה-AI:</div>
                            {explorerAnalysis}
                            <div className={`border-t border-slate-800 pt-1.5 text-[11px] font-black ${wizardImagesCount ? "text-emerald-400" : "text-slate-500"}`}>
                              {wizardImagesCount
                                ? `🖼️ נמצאו ${wizardImagesCount} תמונות באתר — הן ייכנסו לבוט עם תיאור לכל אחת, והוא יצרף אותן לתשובות רלוונטיות.`
                                : wizardImagesFound
                                  ? `🖼️ נמצאו באתר ${wizardImagesFound} קבצי תמונה, אבל אף אחד מהם לא מתאים להצגה ללקוח (לוגואים/אייקונים).`
                                  : "🖼️ לא נמצאו באתר קבצי תמונה — ייתכן שהתמונות/הקרוסלה מצוירות בקוד ולא כקבצי תמונה."}
                              {wizardSiteFaqs.length > 0 && <span className="block text-sky-400 mt-1">❓ נמצאו {wizardSiteFaqs.length} שאלות נפוצות באתר — כולן ייכנסו לבלוק השאלות הנפוצות של הבוט.</span>}
                            </div>
                          </div>
                        ) : (
                          <div className="flex-1 flex flex-col items-center justify-center text-center text-slate-600 font-bold p-2 text-right">
                            <span>טרם בוצע ניתוח אתר.</span>
                            <span className="text-[9px] mt-1 text-slate-500">תומך בכל סוגי הדומיינים (תת-דומיין, .dev, .ai, .co.il, ועוד). לחץ 'סרוק'.</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Copypasta materials */}
                    <div className="space-y-3 bg-slate-900/40 p-4 border border-slate-850 rounded-xl flex flex-col h-full text-right font-sans" dir="rtl">
                      <h4 className="text-xs font-black text-amber-400 pb-1.5 border-b border-slate-800 flex items-center justify-end gap-1.5 font-sans font-black">
                        <FileText className="w-4 h-4 text-amber-400" />
                        <span>מקור ידע ב': הזנת מידע ידני (תקציר חופשי, חומרים נוספים, PDF) ✍️</span>
                      </h4>

                      <label className="block text-[11px] text-slate-400 font-bold text-right col-span-2">כתוב חומר לימוד לסוכן לפני שהוא מתחיל לעבוד 📚</label>
                      <textarea
                        value={wizardPastedText}
                        onChange={(e) => setWizardPastedText(e.target.value)}
                        placeholder="לדוגמה: &#10;אקדמיית הקוד אקספרט מציעה קורס רובלוקס לילדים בגילאי 9-13 בבית הספר לעיצוב. המחיר הוא 320 שקלים לחודש. &#10;יש שעות פעילות בימי שלישי ורביעי בשעה 16:30. &#10;יש גם סילבוס קריא להורדה בקישור..."
                        className="flex-1 w-full p-3 bg-slate-950 border border-slate-850 rounded-xl text-xs font-semibold focus:outline-[#0c0e14]/50 focus:border-amber-500 font-sans text-slate-205 leading-relaxed resize-none min-h-[160px] placeholder-slate-700 text-right"
                        dir="rtl"
                      />
                    </div>

                  </div>
                </div>
              )}


              {isGeneratingPrompts && (
                <div className="bg-[#050608]/95 absolute inset-0 z-50 flex flex-col items-center justify-center p-6 text-center">
                  <div className="relative w-24 h-24 flex items-center justify-center">
                    <div className="absolute inset-0 border-4 border-sky-500/10 rounded-full"></div>
                    <div className="absolute inset-0 border-4 border-t-sky-500 rounded-full animate-spin"></div>
                    <Sparkles className="w-10 h-10 text-sky-400 animate-pulse" />
                  </div>
                  <h4 className="text-sm font-black text-white mt-5">מעבד ומקמפל את הפרומפטים בכישוף AI ג'מיני... 🧙‍♂️</h4>
                  <p className="text-xs text-slate-400 font-bold max-w-sm mt-2 leading-relaxed text-center">
                    ג'מיני בונה ומעצב כעת את 12 החלקים בהתבסס על ניתוח המידע גולמי, התבנית והחוקים המבוקשים.
                  </p>
                </div>
              )}

              {wizardStep === 3 && (
                <div className="flex-1 flex flex-col lg:flex-row overflow-hidden max-h-[70vh]" dir="rtl">
                  
                  {/* Left panel: Preview of prompt parts compiled */}
                  <div className="flex-1 flex flex-col max-h-[420px] lg:max-h-[65vh] overflow-y-auto border-l border-slate-850 p-5 scrollbar-thin scrollbar-thumb-slate-800 text-right font-sans" dir="rtl">
                    <h4 className="text-xs font-black text-sky-400 pb-2 border-b border-slate-800 mb-3 flex items-center justify-between" dir="rtl">
                      <div className="flex items-center gap-2">
                        <span>👀 ערוך ובחן את 12 קטעי הפרומפט שנוצרו</span>
                        <span className="text-[10px] bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full font-black">שלב 2/2</span>
                      </div>
                      <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/10 px-2 py-0.5 rounded-full font-bold font-mono">נוצר בהצלחה!</span>
                    </h4>

                    {generatedPrompts && (
                      <div className="space-y-4" dir="rtl">
                        {[
                          { key: "welcomeMessage", title: "👋 הודעת פתיחה ותפריט ראשי (כפתורים/רשימה)" },
                          { key: "botIdentity", title: "🤖 זהות הבוט ומאפייניו" },
                          { key: "coursesInfo", title: "📖 מה אני מוכר — מוצרים/שירותים/קורסים" },
                          { key: "kidsCourses", title: "👥 קהל יעד וסיגמנטים מיוחדים" },
                          { key: "conversationFlow", title: "💬 זרימת ושלבי השיחה" },
                          { key: "writingStyle", title: "✍️ טון ואופן כתיבה" },
                          { key: "faqAnswers", title: "❓ תשובות לשאלות נפוצות" },
                          { key: "whatNotToDo", title: "⚠️ מגבלות (מה לא לעשות)" },
                          { key: "syllabusLinks", title: "🔗 ברושורים, קטלוגים וקישורים" },
                          { key: "humanEscalation", title: "📞 מעבר לנציג אנושי" },
                          { key: "imagesInfo", title: "🖼️ תמונות וגלריית מדיה" },
                          { key: "videosInfo", title: "🎥 סרטוני וידאו והדרכה" }
                        ].map((part) => (
                          <div key={part.key} className="space-y-1">
                            <label className="text-[11px] font-black text-slate-300 block text-right">{part.title}:</label>
                            <textarea
                              value={generatedPrompts[part.key] || ""}
                              onChange={(e) => {
                                setGeneratedPrompts({
                                  ...generatedPrompts,
                                  [part.key]: e.target.value
                                });
                              }}
                              className="w-full p-3 bg-slate-950 border border-slate-850 focus:border-sky-505 rounded-xl text-xs font-bold focus:outline-none font-mono text-slate-100 leading-relaxed h-32 resize-none text-right"
                              dir="rtl"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Right refinement sidebar */}
                  <div className="w-full lg:w-80 bg-slate-900/10 p-5 flex flex-col gap-4 max-h-[180px] lg:max-h-[65vh] overflow-y-auto">
                    <div className="bg-[#121625] p-4 border border-slate-800 rounded-xl text-right">
                      <h5 className="text-[11px] font-black text-white mb-2 text-right">🚀 מה יקרה בלחיצה על הקמה?</h5>
                      <p className="text-[10px] text-slate-400 leading-relaxed font-semibold text-right">
                        1. ייווצר סוכן חדש ברשימה של העסק החכם.<br/>
                        2. כל 12 הקטעים יטענו כמובנה לחלוטין בפאנל.<br/>
                        3. יבוצע סנכרון ישיר לענן עם פרמטר ה-<strong>Bot ID</strong>: <code className="text-sky-300 font-bold">{wizardBotId}</code>.
                      </p>
                    </div>

                    <div className="bg-amber-500/5 select-none p-4 rounded-xl border border-amber-500/10 text-center">
                      <span className="text-lg">✨</span>
                      <p className="text-[10px] text-amber-300 font-bold mt-1 leading-normal text-right">צריך תיקון? תמיד תוכל לערוך ידנית את הקטעים לפני השמירה וגם לאחר מכן בסטודיו המורחב!</p>
                    </div>
                  </div>

                </div>
              )}

              {/* Modal Footer Controls */}
              <div className="bg-[#0b0c16] border-t border-slate-850 px-6 py-4 flex items-center justify-between select-none">
                {wizardStep > 1 ? (
                  <button
                    type="button"
                    onClick={() => setWizardStep(wizardStep - 1)}
                    className="px-5 py-2.5 bg-slate-850 hover:bg-slate-800 text-slate-350 hover:text-white font-black rounded-xl text-xs transition cursor-pointer"
                  >
                    חזור 
                  </button>
                ) : (
                  <div />
                )}

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowWizardModal(false)}
                    className="px-5 py-2.5 bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-slate-300 font-black rounded-xl text-xs transition cursor-pointer"
                  >
                    ביטול
                  </button>

                  {wizardStep === 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (!wizardBusinessName.trim()) return alert("אנא הזן את שם העסק להתקדמות");
                        if (!wizardBotId.trim()) return alert("אנא הגדר מזהה Bot ID תקין");
                        if (!wizardOwnerPhone.trim()) return alert("אנא הזן מספר טלפון ליצירת קשר");
                        if (!wizardAgentEmail.trim()) return alert("אנא הזן כתובת אימייל משויכת לסוכן");
                        if (!wizardAgentEmail.includes("@")) return alert("אנא הזן כתובת אימייל תקינה (חייב להכיל @)");
                        setWizardStep(2);
                      }}
                      className="px-6 py-2.5 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow transition"
                    >
                      המשך לשלב הבא 
                    </button>
                  ) : wizardStep === 2 ? (
                    <div className="flex items-center gap-2 select-none">
                      {generatedPrompts && (
                        <button
                          type="button"
                          onClick={() => {
                            // Back to the prompts already made (with any edits); a new scan's images/FAQ are added
                            setGeneratedPrompts((prev: any) => withScannedSiteContent(prev));
                            setWizardStep(3);
                          }}
                          disabled={isGeneratingPrompts}
                          className="px-4 py-2.5 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow transition"
                          title="חזרה לפרומפטים שכבר נוצרו (כולל העריכות שלך) בלי ליצור אותם מחדש"
                        >
                          המשך בלי חילול מחדש ➜
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleGenerateDefaultLocalPrompts}
                        className="px-4 py-2.5 bg-slate-800 hover:bg-slate-750 text-slate-350 font-extrabold rounded-xl text-xs cursor-pointer transition hover:text-white"
                        title="התקדמות מיידית עם הגדרות וערכי ברירת מחדל ללא קריאה ל-Gemini"
                      >
                        המשך כברירת מחדל (ללא AI) ⚙️
                      </button>
                      <button
                        type="button"
                        onClick={handleGenerateAIPrompts}
                        disabled={isGeneratingPrompts}
                        className="px-6 py-2.5 bg-gradient-to-r from-amber-600 to-rose-600 hover:from-amber-500 hover:to-rose-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow transition flex items-center gap-1.5"
                      >
                        {isGeneratingPrompts ? (
                          <RefreshCw className="w-4 h-4 text-white animate-spin" />
                        ) : (
                          <Sparkles className="w-4 h-4 text-[#ffe5a3]" />
                        )}
                        <span>
                          {isGeneratingPrompts ? "מכייל פרומפטים..." : "הפק ושבץ באמצעות AI! ✨"}
                        </span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleDeployWizardAgent}
                      className="px-6 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow transition flex items-center gap-1.5"
                    >
                      <Check className="w-4 h-4 text-white" />
                      <span>הקם סוכן וסנכרן כעת! 🚀</span>
                    </button>
                  )}
                </div>
              </div>

            </motion.div>
          </div>
        )}

        {dupSource && (
          <div className="fixed inset-0 z-[110] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-[#0b0c16] border border-sky-500/30 rounded-2xl w-full max-w-md p-6 flex flex-col gap-4 shadow-2xl font-sans text-right max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center gap-3 border-b border-slate-850 pb-3">
                <div className="p-2.5 bg-sky-500/10 rounded-xl border border-sky-500/20">
                  <Copy className="w-5 h-5 text-sky-400" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-black text-sky-300">שכפול בוט</h3>
                  <p className="text-[10px] sm:text-[11px] text-slate-400 font-bold mt-0.5">מעתיק את: {dupSource.businessName || "ללא שם"}</p>
                </div>
              </div>

              {dupDone ? (
                <div className="space-y-3 text-xs">
                  <p className="font-extrabold text-emerald-400">✅ נוצר הבוט "{dupDone.name}" בעסק: {dupDone.tenantName}</p>
                  <p className="text-slate-300 leading-relaxed">{dupDone.text}</p>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5 text-slate-300 leading-relaxed">
                    <p className="font-black text-slate-200">מה עכשיו:</p>
                    {!dupDone.inList && <p>• הבוט נמצא בעסק אחר — היכנסו אליו מהפורטל (הריבוע של הבוט באותו עסק), או סמנו "הצג את כל העסקים".</p>}
                    <p>• ב"🧠 השכל של הסוכן" משנים את מה ששונה: כתובת, טלפון, שעות פתיחה (אפשר לחפש את הכתובת הישנה ב"חיפוש טקסט בפרומפט").</p>
                    <p>• ב"🤖 הבוט החכם" ← "📅 הבוט קובע, מזיז ומבטל תורים" — השעות של הסניף. אירועים וימים מיוחדים לא הועתקו (הם של כל סניף).</p>
                    <p>• ב"📱 וואטסאפ" — המספר של העסק מגיע מהפורטל ("מזהים וחיבורים"); ואז "חבר Webhook".</p>
                    <p>• הבוט נוצר "לא פעיל", וכל המתגים של הבוט החכם (אתר / וואטסאפ / פייסבוק) כבויים — מדליקים כשהכל מוכן.</p>
                    <p>• הבוט קורא את הלקוחות, היומן והאירועים של העסק שהוא משויך אליו.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setDupSource(null); setDupDone(null); }}
                    className="w-full py-2.5 bg-sky-600 hover:bg-sky-500 text-white font-extrabold rounded-xl text-xs transition cursor-pointer"
                  >
                    סגור
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-bold text-slate-400">שם הבוט החדש</label>
                    <input
                      type="text"
                      className="w-full p-2.5 bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-xl text-xs text-white focus:outline-none font-bold"
                      value={dupName}
                      onChange={(e) => setDupName(e.target.value)}
                      dir="rtl"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-bold text-slate-400">לאיזה עסק (סניף) הבוט החדש שייך?</label>
                    <select
                      className="w-full p-2.5 bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-xl text-xs text-white focus:outline-none font-bold"
                      value={dupTenant}
                      onChange={(e) => setDupTenant(e.target.value)}
                      dir="rtl"
                    >
                      {dupTargets.map(t => (
                        <option key={t.id} value={t.id}>{t.name}{String(dupSource.tenantId ?? "") === t.id ? " (כמו הבוט המקורי)" : ""}</option>
                      ))}
                      <option value="">ללא עסק</option>
                    </select>
                    <p className="text-[10px] text-slate-500 leading-relaxed">הבוט ישתמש ב-CRM, ביומן, באירועים ובמספר הוואטסאפ של העסק שנבחר. העסק לא חסר ברשימה? אפשר לשייך אחר כך בפורטל ← "ניהול מערכת" ← "בוטים".</p>
                  </div>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] text-slate-400 leading-relaxed">
                    יועתקו: כל חלקי השכל, שאלות ותשובות, שעות לקביעת תורים, הפרומפטים לבוט הקולי והלקחים.
                    <br />
                    לא יועתקו: חיבור הוואטסאפ, אירועים וימים מיוחדים, והמתגים (הבוט החדש לא עונה ללקוחות עד שמפעילים אותו).
                  </div>
                  {dupError && <p className="text-[11px] font-bold text-rose-400">{dupError}</p>}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setDupSource(null)}
                      className="flex-1 py-2.5 bg-slate-850 hover:bg-slate-800 text-slate-300 font-bold rounded-xl text-xs transition cursor-pointer"
                    >
                      ביטול
                    </button>
                    <button
                      type="button"
                      onClick={executeDuplicateAgent}
                      disabled={dupBusy || !dupName.trim()}
                      className="flex-1 py-2.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-extrabold rounded-xl text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {dupBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{dupBusy ? "משכפל..." : "שכפל"}</span>
                    </button>
                  </div>
                </>
              )}
            </motion.div>
          </div>
        )}

        {agentIdToDelete && (() => {
          const agentToDel = agents.find(a => a.id === agentIdToDelete);
          if (!agentToDel) return null;
          const expectedTextString = "מחק " + (agentToDel.businessName || "סוכן");
          return (
            <div className="fixed inset-0 z-[110] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-4 shadow-2xl" dir="rtl">
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-[#0b0c16] border border-red-500/30 rounded-2xl w-full max-w-md p-6 flex flex-col gap-4 shadow-2xl overflow-hidden font-sans text-right"
              >
                <div className="flex items-center gap-3 border-b border-slate-850 pb-3">
                  <div className="p-2.5 bg-red-500/10 rounded-xl border border-red-500/20">
                    <Trash2 className="w-5 h-5 text-red-500 animate-pulse" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-black text-rose-500">
                      אזהרה: מחיקת סוכן לצמיתות ⚠️
                    </h3>
                    <p className="text-[10px] sm:text-[11px] text-slate-400 font-bold mt-0.5">פעולה זו מוחקת את כל הנתונים של סוכן ה-AI ואינה הפיכה!</p>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <p className="font-extrabold text-slate-205">
                    אתה עומד למחוק את הסוכן: <span className="text-rose-400 font-black">{agentToDel.businessName || "ללא שם"}</span>
                  </p>
                  <p className="text-slate-400 font-medium leading-relaxed">
                    כדי למנוע טעויות אנוש ומחיקות שגורות, הקלד את הביטוי הבא בדיוק כפי שהוא מופיע כדי לאשר:
                  </p>
                  <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800 text-center font-mono font-black text-rose-500 text-sm select-all cursor-pointer" title="לחץ להעתקה">
                    {expectedTextString}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-bold text-slate-400">הקלד כאן לאישור מחיקה:</label>
                  <input
                    type="text"
                    className="w-full p-2.5 bg-slate-950 border border-slate-800 focus:border-red-500 rounded-xl text-xs text-white focus:outline-none font-bold"
                    value={deleteConfirmInput}
                    onChange={(e) => setDeleteConfirmInput(e.target.value)}
                    placeholder={`הקלד: ${expectedTextString}`}
                    dir="rtl"
                  />
                </div>

                <div className="flex items-center gap-3 mt-2 font-sans">
                  <button
                    type="button"
                    onClick={() => {
                      setAgentIdToDelete(null);
                      setDeleteConfirmInput("");
                    }}
                    className="flex-1 py-2.5 bg-slate-850 hover:bg-slate-800 text-slate-300 font-bold rounded-xl text-xs transition cursor-pointer"
                  >
                    ביטול
                  </button>
                  <button
                    type="button"
                    onClick={executeDeleteAgent}
                    disabled={deleteConfirmInput.trim() !== expectedTextString}
                    className={`flex-1 py-2.5 font-extrabold rounded-xl text-xs transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      deleteConfirmInput.trim() === expectedTextString
                        ? "bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-lg shadow-red-950/20"
                        : "bg-slate-900 border border-slate-800 text-slate-600 cursor-not-allowed"
                    }`}
                  >
                    <span>מחק לצמיתות 💀</span>
                  </button>
                </div>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>

      {/* WhatsApp Business Settings Modal */}
      <WhatsAppSettingsModal
        isOpen={showWhatsAppModal}
        onClose={() => setShowWhatsAppModal(false)}
        sessionToken={sessionToken}
        botId={botId || activeId || "bot_default"}
        businessName={businessName || "הסוכן שלך"}
        initialOwnerPhone={ownerPhone}
        apiFetch={apiFetch}
        onConfigSaved={(updated) => {
          setAgents(prev => prev.map(a => {
            if (a.id === activeId || a.botId === botId) {
              return {
                ...a,
                ownerPhone: updated.phoneNumber || a.ownerPhone,
                // Merge: the stored config also holds fields this modal doesn't manage (e.g. Evolution)
                whatsappConfig: { ...(a.whatsappConfig || {}), ...updated }
              };
            }
            return a;
          }));
        }}
      />

      {/* Webi Embed Code Modal */}
      <AnimatePresence>
        {showEmbedModal && embedTargetAgent && (
          <div className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 shadow-2xl" dir="rtl">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-[#0e0f17] border border-sky-500/30 rounded-2xl w-full max-w-lg p-6 flex flex-col gap-5 shadow-2xl overflow-hidden font-sans text-right relative"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-sky-500/10 rounded-xl border border-sky-500/20 text-sky-400">
                    <Code className="w-5 h-5 text-sky-400" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-white">
                      קוד הטמעה לבוט Webi 🌐
                    </h3>
                    <p className="text-[11px] text-slate-400 font-medium">
                      {embedTargetAgent.businessName || embedTargetAgent.name || "שם הבוט"} ({embedTargetAgent.botId || `bot_${embedTargetAgent.id}`})
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowEmbedModal(false)}
                  className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Instructions */}
              <div className="bg-[#141622] p-3.5 rounded-xl border border-slate-800 text-xs text-slate-300 leading-relaxed flex flex-col gap-1.5">
                <p className="font-bold text-sky-300">💡 הוראות הטמעה קלות בדיוק בדקה:</p>
                <p className="text-slate-400">
                  העתק את קטע הקוד שלמטה והדבק אותו בתוך דפי האתר שלך (לפני תגית הסגירה <code className="text-amber-400 dir-ltr font-mono">&lt;/body&gt;</code> או באזור הסקריפטים של האתר). הבוט יופיע אוטומטית כבועה מרחפת בפינת המסך!
                </p>
              </div>

              {/* Code Snippet Box */}
              {(() => {
                const bId = embedTargetAgent.botId || `bot_${embedTargetAgent.id}`;
                const bTitle = (embedTargetAgent.businessName || embedTargetAgent.name || "שם הבוט").replace(/"/g, '&quot;');
                const welcomeMsg = (embedTargetAgent.welcomeMessage || "").replace(/"/g, '&quot;').replace(/\r?\n/g, '\\n');
                const waNum = embedTargetAgent.ownerPhone || "972552502584";

                const snippet = `<!-- סקריפט בועת הצ'אט - SmartEsek Webi Bot -->
<script 
  src="https://app.smartesek.com/bot-widget.js" 
  data-bot-id="${bId}"
  data-title="${bTitle}"${welcomeMsg ? `\n  data-welcome-message="${welcomeMsg}"` : ''}${waNum ? `\n  data-whatsapp="${waNum}"` : ''}
  data-webhook-url="https://n8n.srv1239769.hstgr.cloud/webhook/65325d34-0c9e-4cc3-8b7c-c03c47105b3a"
  async>
</script>`;

                return (
                  <>
                    <div className="relative bg-[#07080e] border border-slate-800 rounded-xl p-4 font-mono text-xs text-emerald-400 dir-ltr text-left overflow-x-auto select-all">
                      <pre className="whitespace-pre-wrap break-all">{snippet}</pre>
                    </div>

                    {/* Copy & Action Controls */}
                    <div className="flex items-center gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(snippet);
                          setEmbedCopied(true);
                          setTimeout(() => setEmbedCopied(false), 3000);
                        }}
                        className={`flex-1 py-3 px-4 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                          embedCopied
                            ? "bg-emerald-500 text-slate-950 font-black"
                            : "bg-sky-500 hover:bg-sky-400 text-slate-950 font-black"
                        }`}
                      >
                        {embedCopied ? (
                          <>
                            <Check className="w-4 h-4 text-slate-950" />
                            <span>הקוד הועתק בהצלחה! ✓</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4 text-slate-950" />
                            <span>העתק קוד להטמעה 📋</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowEmbedModal(false)}
                        className="px-4 py-3 bg-slate-850 hover:bg-slate-800 text-slate-300 text-xs font-bold rounded-xl transition cursor-pointer"
                      >
                        סגור
                      </button>
                    </div>
                  </>
                );
              })()}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* System Admin Firebase Storage Config Modal */}
      <FirebaseConfigModal
        isOpen={showSystemFirebaseModal}
        onClose={() => setShowSystemFirebaseModal(false)}
      />

    </div>
  );
}