import express from "express";
import pg from "pg";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import cors from "cors";
import jwt from "jsonwebtoken";
import { GoogleGenAI, Type } from "@google/genai";
import { synthesizePromptFixes } from "./src/lib/promptDiagnosis.js";
import { extractJsonLdFaq, withSiteFaq, type SiteFaq } from "./src/lib/siteFaq.js";
import {
  initStorage,
  storageMode,
  getSettingsDoc,
  setSettingsDoc,
  getAgentsDoc,
  setAgentsDoc,
  getChatsDoc,
  setChatsDoc,
  getSessionsDoc,
  setSessionsDoc,
  syncStorage,
  flushStorage,
  storageWritten,
  lookupBotIdByPhone,
  toIntlDigits,
} from "./storage.js";
import { tenantSecret, vaultSecrets, forgetVault, saveToVault, isSharedDemoNumber, effectiveWhatsappConfig, whatsappVaultValues, agentsForPortalNumber, pickNumberAgent, portalBusinessesFor, portalDeniesBotApp, ORIGINAL_TENANT } from "./secrets.js";
import { withSiteFrames, forgetSiteFrames, siteFramesCount, siteFramesTopic, agentImagesWithFrames, withFramesTopic } from "./siteFrames.js";
import { branchCard, branchCardUrl, seedBranchCard, examSeedRefused } from "./branchCard.js";
import { runBotTurn, bookedSince, bookingReply, dayHours, workingMinutesBetween, voicePrompt, voicePromptTemplate, voiceFirstMessage, voiceHoursSection, voiceTool, networkSection, matchBranch, VOICE_SPEECH_SECTION, VOICE_PURPOSES, normalizeIsraeliPhone, type Channel, type CrmCaller, type VoicePurpose, type Network } from "./botEngine.js";
import { metaPayload, payloadNumber, incomingMessages, needsNoAnswer, transcribeVoice, readPicture, answerToWhatsApp, sendWhatsApp, keepTyping, type IncomingWa } from "./whatsapp.js";
import { pagePayload, incomingFacebook, postInfo, messengerName, pageName, pageAccessToken, replyToComment, messengerTyping, answerToMessenger, sendMessenger, tokenApp, connectPage, pageWebhookOf, incomingInstagram, instagramOfPage, tokenScopes, instagramPost, instagramName, replyToInstagramComment, answerToInstagram, instagramWebhookOf, instagramEventKinds, instagramInbox, type IncomingFb } from "./facebook.js";
import { setBrainOverlay, switchedOnAgentIds, facebookAgentIds, instagramAgentIds, whatsappAgentIds, noteFbArrival, noteIgArrival, claimWaMessage, noteWaArrival, noteBrainFields, getBrain, saveBrain, listLessons, addLesson, updateLesson, listNotes, markNoteDone, listConversations, type BotNote } from "./botStore.js";
import { registerDemoRoutes } from "./demo.js";
import { demoProgress, myBotWhatsApp, registerMyBotRoutes, type MyBotDeps } from "./myBot.js";
import { leadSource } from "./leadJourney.js";
import { fetchPublic } from "./publicFetch.js";
import { extractImageCandidates, extractImagesFromScripts, mergeSiteImages, describeSiteImages, websiteImagesTopic, withWebsiteImagesTopic, type SiteImage } from "./siteImages.js";

// Builds the Express app (all /api routes). Used two ways: locally / on a normal server it is
// started by startServer() at the bottom; on Vercel api/index.ts wraps it as a serverless function.
export async function createApp() {
  const app = express();

  // Cross-Origin Resource Sharing (CORS) support for production multi-origin deployment
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    } else {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, Accept");
    
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Initialize server-side Gemini Client
  let ai: GoogleGenAI | null = null;
  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (geminiApiKey) {
    try {
      ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build"
          }
        }
      });
      console.log("[SERVER] GoogleGenAI client initialized successfully.");
    } catch (e) {
      console.error("[SERVER] Failed to initialize GoogleGenAI client:", e);
    }
  } else {
    console.warn("[SERVER] Warning: GEMINI_API_KEY environment variable is not defined.");
  }

  // A business that entered its own Gemini key in the portal vault ("מזהים וחיבורים") uses it;
  // everyone else uses the client above (SmartEsek's key). One client per key.
  const aiByKey = new Map<string, GoogleGenAI>();
  async function geminiFor(tenantId: string | undefined): Promise<GoogleGenAI | null> {
    const key = await tenantSecret("GEMINI_API_KEY", tenantId);
    if (!key || key === geminiApiKey) return ai;
    let client = aiByKey.get(key);
    if (!client) {
      client = new GoogleGenAI({ apiKey: key, httpOptions: { headers: { "User-Agent": "aistudio-build" } } });
      aiByKey.set(key, client);
    }
    return client;
  }

  // Middleware
  app.use(express.json({ limit: "15mb" }));
  app.use(express.urlencoded({ extended: true, limit: "15mb" }));

  // Dynamic CORS configuration to support custom domains with credentials
  app.use(cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, or local testing)
      if (!origin) return callback(null, true);
      
      const allowedOrigins = [
        "http://localhost:3000",
        "http://localhost:5173",
        "https://app.smartesek.com",
        "https://smartesek.co.il"
      ];
      
      if (
        allowedOrigins.includes(origin) ||
        origin.includes("localhost") ||
        origin.includes("127.0.0.1") ||
        origin.includes("run.app") ||
        origin.includes("vercel.app")
      ) {
        callback(null, true);
      } else {
        // Fallback: allow to ensure no legitimate custom domain gets blocked
        callback(null, true);
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
  }));

  // Startup Environment Variables check (safe logging of keys only, no secrets)
  console.log("[SERVER STARTUP] Environment variables keys starting with GOOGLE, VITE, or ALLOWED:");
  Object.keys(process.env).forEach(key => {
    if (key.includes("GOOGLE") || key.includes("VITE") || key.includes("ALLOWED")) {
      const val = process.env[key];
      const length = val ? val.length : 0;
      const masked = val && val.length > 4 ? `${val.substring(0, 4)}...${val.substring(val.length - 4)}` : "empty/short";
      console.log(`  - ${key}: length=${length}, format=${masked}`);
    }
  });

  // Directories & Files Paths
  // On Vercel the project folder is read-only; only /tmp is writable (and it is not permanent —
  // real data lives in Postgres, see storage.ts).
  const DATA_DIR = process.env.VERCEL ? "/tmp/botapp-data" : path.join(process.cwd(), "data");
  const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
  const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
  const AGENTS_FILE = path.join(DATA_DIR, "agents.json");

  // Ensure data and uploads folders exist
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }
  } catch (e) {
    console.error("[SERVER] Could not create data folders:", e);
  }

  // Serve public assets statically (such as /bot-widget.js). On Vercel the frontend's static
  // files (public/ included) are served by Vercel itself.
  const PUBLIC_DIR = path.join(process.cwd(), "public");
  if (fs.existsSync(PUBLIC_DIR)) {
    app.use(express.static(PUBLIC_DIR));
  }

  // Serve uploaded files statically at /uploads
  app.use("/uploads", express.static(UPLOADS_DIR));

  // Seed Agent 252 (האופטיקה הטובה) - Embedded to ensure 100% availability on any server deployment
  const SEED_AGENT_252 = {
    id: "agent_bot_generic_252",
    ownerName: "צביקה",
    businessName: "האופטיקה הטובה אמירים",
    ownerPhone: "052-470-1380",
    botId: "bot_generic_252",
    whatsappInstance: "Smarti",
    businessPrompt: `# הנחיות לסוכן מכירות ושירות לקוחות - האופטיקה הטובה אמירים

אתה סוכן מכירות ושירות לקוחות מקצועי, אמין, סבלני ומסביר פנים של "האופטיקה הטובה אמירים".
מטרתך העיקרית היא לתת מענה מקיף, נעים וחם על שירותי האופטיקה, לתאם תורים לבדיקות ראייה חינם, להציג את מחירי המסגרות והעדשות, ולהשאיר תמיד את השיחה פתוחה ושירותית.`,
    key: "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
    sendPulseBotId: "",
    leadFollowUpDays: "3",
    agentEmail: "hatovaopt@gmail.com",
    status: "Active",
    name: "האופטיקה הטובה אמירים _ מכירות",
    agentType: "sales",
    welcomeMessage: `הגעת לאופטיקה החברתית במושב אמירים.
אנחנו מאמינים שראייה טובה מתחילה מיחס טוב.

לא צריך להתרוצץ - אצלנו תמצא את כל מה שצריך במקום אחד:
✅ בדיקת ראייה מתקדמת ומדויקת בחינם.
✅ מבחר עצום של מסגרות בכל סגנון ותקציב.
✅ שירות אישי וחם, עם התאמה מושלמת לצרכים שלך.
אפשרויות:
תיאום תור 
עדשות מולטיפוקל
איך מגיעים אליכם
מהי אופטיקה חברתית
סוגי מסגרות ומחירים
מהם מרשמים רגילים

מתי המשקפיים מוכנים`,
    botIdentity: "שלום! אני סוכן המכירות הדיגיטלי והרשמי של 'האופטיקה הטובה אמירים'. אני כאן כדי לספק לכם שירות אישי, חם ומקצועי ביותר, לענות על כל שאלה לגבי פתרונות הראייה שלנו, לעזור לכם לבחור את המוצרים המתאימים ביותר ולכוון אתכם לתיאום תור אצלנו באווירה שיווקית ומזמינה.",
    coursesInfo: "האופטיקה הטובה באמירים - מגוון פתרונות אופטיקה מתקדמים ומחירים חברתיים לכל המשפחה.",
    kidsCourses: "",
    conversationFlow: "אדיב, מקצועי, שירותי, מסייע בתיאום תורים ומענה על מחירים ופרטי הגעה.",
    writingStyle: "חם, מזמין, שיווקי ונעים.",
    faqAnswers: `ש: כמה עולה בדיקת ראייה?
ת: בדיקת הראייה אצלנו היא בחינם לחלוטין וללא שום התחייבות!

ש: איפה אתם נמצאים ואיך מגיעים?
ת: כתובתנו: מצפה מנחם 86, אמירים. 15 ק"מ מכרמיאל לכיוון צפת.

ש: אילו סוגי מסגרות יש ומה המחירים?
ת: טווחי המחירים של המסגרות המובילות אצלנו הם 150 ש"ח, 200 ש"ח או 300 ש"ח בלבד כולל עדשות בסיסיות!

ש: עדשות מגע?
ת: עדשות חודשיות — במקום 160 ₪ רק 70 ₪. עדשות יומיות — במקום 140 ₪ רק 70 ₪.`,
    whatNotToDo: "חוקי ברזל: 1) לעולם אין לסיים שיחה מיוזמתך. 2) אין להמציא מחירים שלא מופיעים בהנחיות.",
    syllabusLinks: "https://drive.google.com/file/d/1YqG2_xDAajwzu32v4_aaDrHawNhNwaGx/view?usp=drive_link",
    humanEscalation: "לכל פנייה ישירה לאנוש, ניתן לפנות לצביקה בטלפון: 052-470-1380.",
    imagesInfo: "תמונות המקום ועדשות זמינות במערכת.",
    videosInfo: "",
    lastSyncedAt: "עודכן ונשמר במערכת"
  };

  // Default Settings (Includes Haim Bar and Hatova Optometry)
  const defaultSettings = {
    googleClientId: "1078804201809-454g6irigskltnvd6pejt2tu2mc7fbbo.apps.googleusercontent.com",
    allowedEmails: ["haim.bar@gmail.com", "hatovaopt@gmail.com"],
    bypassUsers: [] as any[],
  };

  // Storage: Postgres when DATABASE_URL is set (see storage.ts), otherwise the local JSON files.
  const CHATS_FILE = path.join(DATA_DIR, "chats.json");
  const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
  await initStorage(
    { settings: SETTINGS_FILE, agents: AGENTS_FILE, chats: CHATS_FILE, sessions: SESSIONS_FILE },
    { settings: defaultSettings, agents: [SEED_AGENT_252] }
  );

  // Every request starts from the latest database state, and (on Vercel, where a function can be
  // frozen the moment it responds) the response is held back until this request's writes have
  // reached the database.
  app.use((req, res, next) => {
    syncStorage()
      .then(() => {
        // Logins/logouts done by another server instance show up here.
        activeSessions.clear();
        for (const [t, s] of Object.entries(getSessionsDoc())) activeSessions.set(t, s as SessionInfo);
        if (process.env.VERCEL) {
          const originalEnd = res.end.bind(res) as (...a: any[]) => any;
          (res as any).end = (...args: any[]) => {
            flushStorage().then(() => originalEnd(...args), () => originalEnd(...args));
            return res;
          };
        }
        next();
      })
      .catch(next);
  });

  // Helper Functions to read/write settings, agents, chats and sessions
  function readSettings() {
    let settings = { ...defaultSettings };
    try {
      const parsed = getSettingsDoc();
      if (parsed) settings = { ...settings, ...parsed };
    } catch (e) {
      console.error("[SERVER] Error reading settings:", e);
    }

    // Support environment variables override for serverless environments (like Vercel)
    let envGoogleClientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || "";
    console.log("[SERVER] GOOGLE_CLIENT_ID in process.env:", process.env.GOOGLE_CLIENT_ID ? `${process.env.GOOGLE_CLIENT_ID.substring(0, 15)}...` : "UNDEFINED");
    console.log("[SERVER] VITE_GOOGLE_CLIENT_ID in process.env:", process.env.VITE_GOOGLE_CLIENT_ID ? `${process.env.VITE_GOOGLE_CLIENT_ID.substring(0, 15)}...` : "UNDEFINED");
    
    // Defensive check: strip wrapping quotes or handle empty/placeholder cases
    if (envGoogleClientId) {
      envGoogleClientId = envGoogleClientId.replace(/^["']|["']$/g, "").trim();
    }
    
    if (envGoogleClientId && envGoogleClientId !== "undefined" && envGoogleClientId !== "null") {
      settings.googleClientId = envGoogleClientId;
    }
    console.log("[SERVER] Final googleClientId returning to client:", settings.googleClientId ? `${settings.googleClientId.substring(0, 15)}...` : "NONE");

    const envAllowedEmails = process.env.ALLOWED_EMAILS;
    if (envAllowedEmails) {
      settings.allowedEmails = envAllowedEmails
        .split(",")
        .map((email) => email.toLowerCase().trim())
        .filter(Boolean);
    }

    // Passcode logins no longer exist; drop anything stored from before.
    settings.bypassUsers = [];
    return settings;
  }

  function saveSettings(settings: any) {
    try {
      setSettingsDoc(settings);
      return true;
    } catch (e) {
      console.error("[SERVER] Error saving settings:", e);
      return false;
    }
  }

  function readAgents() {
    let list: any[] = [];
    try {
      list = getAgentsDoc();
    } catch (e) {
      console.error("[SERVER] Error reading agents:", e);
    }
    if (!Array.isArray(list)) {
      list = [];
    }
    // Check if SEED_AGENT_252 is present in the list, if not ensure it is included
    if (!list.some((a: any) => a.id === "agent_bot_generic_252" || a.botId === "bot_generic_252")) {
      list.push(SEED_AGENT_252);
      try {
        setAgentsDoc(list);
      } catch (err) {
        // ignore write error
      }
    }
    return list;
  }

  // The portal's "כרטיס סניף" is the only place for a branch's hours and booking link (Haim, 2026-12-15):
  // every brain read of a bot that belongs to a portal business takes them from there (branchCard.ts).
  // A card with no hours yet gets the bot's own moved in once; until then the bot keeps its stored ones.
  setBrainOverlay(async (brain) => {
    const agent = readAgents().find((a: any) => String(a.id) === String(brain.agentId));
    const tenantId = agent?.tenantId;
    if (tenantId == null || !/^\d+$/.test(String(tenantId))) return brain;
    const card = await branchCard(tenantId);
    if (!card) return brain;
    const own = brain.booking.hours || {};
    const ownHours = Object.values(own).some((h) => String(h || "").trim());
    const ownLink = String(brain.booking.link || "").trim();
    // what the card is missing and the bot has moves in (once — the card's values win after that)
    // (the bot's hours = the hours exams were booked by so far → the card's exam hours, once ever — the
    // portal refuses a second time, so a person's choice there is never undone)
    const norm = (w: Record<string, string>) => JSON.stringify(Object.fromEntries(Object.entries(w || {}).filter(([, v]) => String(v || "").trim()).map(([k, v]) => [k, String(v).replace(/\s+/g, "")])));
    const examToSeed = ownHours && !card.examHoursSeparate && norm(own) !== norm(card.hours);
    if (examToSeed || (!card.bookingLink && ownLink)) {
      seedBranchCard(
        tenantId,
        { ...(examToSeed ? { examHours: own } : {}), ...(!card.bookingLink && ownLink ? { bookingLink: ownLink } : {}) },
        `BotApp (${agent.businessName || agent.name || agent.id})`
      ).catch(() => {});
    }
    return {
      ...brain,
      booking: {
        ...brain.booking,
        // until the move above is in (or if the portal refused it) the card's; while moving, the bot's own
        hours: card.hasHours && !(examToSeed && !examSeedRefused(tenantId)) ? { ...card.examHours } : own,
        link: card.bookingLink || ownLink,
        fromPortal: { url: branchCardUrl(tenantId), hasHours: card.hasHours },
      },
    };
  });

  // Every place that saves an agent's WhatsApp (Meta) connection goes through here: when it changed
  // for an agent of a business, the new values are written to the portal vault too (one value per
  // thing across the apps). Routes that want it done before answering await flushVaultWrites().
  const pendingVaultWrites = new Set<Promise<void>>();
  const flushVaultWrites = () => Promise.all(Array.from(pendingVaultWrites));
  function copyWhatsappChangesToVault(before: any[], after: any[]) {
    const sig = (c: any) => [c?.phoneNumberId, c?.systemUserAccessToken, c?.wabaId].map((v) => String(v || "").trim()).join("|");
    for (const agent of after) {
      if (agent?.tenantId == null || !agent.whatsappConfig) continue;
      const prev = before.find((a: any) => (a.botId && a.botId === agent.botId) || (a.id && a.id === agent.id));
      if (prev && sig(prev.whatsappConfig) === sig(agent.whatsappConfig)) continue;
      const p: Promise<void> = (async () => {
        if (await isSharedDemoNumber(agent.whatsappConfig)) return; // the demo number stays out of the vault
        await saveToVault(agent.tenantId, whatsappVaultValues(agent.whatsappConfig), agent.agentEmail);
      })().finally(() => pendingVaultWrites.delete(p));
      pendingVaultWrites.add(p);
    }
  }

  function saveAgents(agentsList: any[]) {
    try {
      let before: any[] = [];
      try {
        before = readAgents();
      } catch {
        /* nothing to compare with */
      }
      setAgentsDoc(agentsList);
      copyWhatsappChangesToVault(before, agentsList);
      return true;
    } catch (e) {
      console.error("[SERVER] Error saving agents:", e);
      return false;
    }
  }

  function readChats(): any[] {
    try {
      return getChatsDoc();
    } catch (e) {
      console.error("[SERVER] Error reading chats:", e);
    }
    return [];
  }

  function saveChats(chatsList: any[]): boolean {
    try {
      setChatsDoc(chatsList);
      return true;
    } catch (e) {
      console.error("[SERVER] Error saving chats:", e);
      return false;
    }
  }

  // Active Sessions persistent store
  interface SessionInfo {
    email: string;
    name: string;
    picture: string;
    // Set when the person came in through the portal: their business there and role in it.
    tenantId?: string;
    tenantName?: string;
    role?: string;
    isSuperAdmin?: boolean;
  }

  // Platform administrators see every business's agents and chats.
  const isSuper = (u: any) => !!u && (String(u.email || "").toLowerCase().trim() === "haim.bar@gmail.com" || u.isSuperAdmin === true);
  
  function readSessions(): Map<string, SessionInfo> {
    try {
      return new Map<string, SessionInfo>(Object.entries(getSessionsDoc()) as [string, SessionInfo][]);
    } catch (e) {
      console.error("[SERVER] Error reading sessions:", e);
    }
    return new Map<string, SessionInfo>();
  }

  function saveSessions(map: Map<string, SessionInfo>) {
    try {
      setSessionsDoc(Object.fromEntries(map));
    } catch (e) {
      console.error("[SERVER] Error saving sessions:", e);
    }
  }

  // One-time reset: sessions saved before authentication became strict include tokens that were
  // simply invented for anyone who asked, so none of them can be trusted. Everyone signs in again.
  {
    const st = getSettingsDoc() || defaultSettings;
    if (!(st as any).strictSessionsV1) {
      setSessionsDoc({});
      setSettingsDoc({ ...st, strictSessionsV1: true });
      console.log("[SERVER] Strict authentication enabled: all earlier sessions were cleared.");
    }
  }

  const activeSessions = readSessions();

  function getSession(token: string): SessionInfo | null {
    if (!token) return null;
    // Only a token this server issued at login counts. (It used to invent a session — for
    // haim.bar@gmail.com, the main admin — for almost any token, which meant no real
    // authentication. Sessions now survive restarts because they live in the database.)
    return activeSessions.get(token) || null;
  }

  // Auth Middleware using Bearer Tokens
  function requireAuth(req: any, res: any, next: any) {
    const authHeader = req.headers.authorization;
    let token = "";
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.substring(7);
    }
    
    // Attempt to retrieve active session
    const session = getSession(token);
    if (session) {
      req.user = session;
      return next();
    }
    
    console.warn(`[SERVER] Unauthorized API request (${token ? "unknown or expired token" : "no token"})`);
    return res.status(401).json({ 
      success: false, 
      error: "unauthorized", 
      message: "שגיאת אימות: פג תוקף החיבור או שאינך מחובר למערכת. אנא רענן את העמוד." 
    });
  }

  // ---------------- AUTH API ROUTES ----------------

  // In-app "switch to another module" widget: proxies to the portal's server-to-server
  // SSO endpoints (the portal is the source of truth for who can open what). The email
  // comes from the caller's own session token, never from the request body.
  const PORTAL_URL = process.env.PORTAL_URL || "https://portal.smartesek.com";
  const sessionEmailFromRequest = (req: express.Request): string | null => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
    const session = getSession(authHeader.substring(7));
    return session?.email ? String(session.email).toLowerCase().trim() : null;
  };
  const callPortalSso = async (path: string, email: string, extra: Record<string, unknown> = {}) => {
    const callerToken = jwt.sign({ email }, process.env.SSO_SHARED_SECRET as string, { expiresIn: "30s" });
    const portalRes = await fetch(`${PORTAL_URL}/api/sso/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: callerToken, ...extra }),
    });
    return { ok: portalRes.ok, status: portalRes.status, data: await portalRes.json() };
  };

  app.get("/api/switcher/modules", async (req, res) => {
    try {
      const email = sessionEmailFromRequest(req);
      if (!email) return res.status(401).json({ error: "unauthorized" });
      if (!process.env.SSO_SHARED_SECRET) return res.status(500).json({ error: "sso-not-configured" });
      const { ok, status, data } = await callPortalSso("modules", email);
      if (!ok) return res.status(status).json(data);
      res.json({
        modules: (data.modules || []).filter((m: any) => String(m.key).toUpperCase() !== "BOTAPP"),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/switcher/token", async (req, res) => {
    try {
      const email = sessionEmailFromRequest(req);
      const { moduleKey } = req.body || {};
      if (!email) return res.status(401).json({ error: "unauthorized" });
      if (!moduleKey) return res.status(400).json({ error: "missing-module-key" });
      if (!process.env.SSO_SHARED_SECRET) return res.status(500).json({ error: "sso-not-configured" });
      // open the other system in the business this session works in (not the portal's default one)
      const authHeader = String(req.headers.authorization || "");
      const sessionTenant = Number(getSession(authHeader.substring(7))?.tenantId) || undefined;
      const { ok, status, data } = await callPortalSso("token-for", email, { moduleKey, tenantId: sessionTenant });
      if (!ok) return res.status(status).json(data);
      const sep = data.baseUrl.includes("?") ? "&" : "?";
      res.json({ redirectUrl: `${data.baseUrl}${sep}sso_token=${encodeURIComponent(data.ssoToken)}` });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // In-app "switch business": the businesses (from the portal) where this person has access to BotApp,
  // and a portal SSO token for the chosen one. The client then signs in with it through /api/auth/sso
  // like a normal portal sign-in, so the portal's access check is the only authority.
  app.get("/api/switcher/tenants", async (req, res) => {
    try {
      const email = sessionEmailFromRequest(req);
      if (!email) return res.status(401).json({ error: "unauthorized" });
      if (!process.env.SSO_SHARED_SECRET) return res.status(500).json({ error: "sso-not-configured" });
      const list = await portalBusinessesFor(email);
      if (!list) return res.status(502).json({ error: "portal-unavailable" });
      const session = getSession(String(req.headers.authorization || "").substring(7));
      res.json({ tenants: list, current: session?.tenantId ? String(session.tenantId) : null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/switcher/tenant", async (req, res) => {
    try {
      const email = sessionEmailFromRequest(req);
      if (!email) return res.status(401).json({ error: "unauthorized" });
      const tenantId = Number(req.body?.portalTenantId);
      if (!tenantId) return res.status(400).json({ error: "missing-tenant" });
      if (!process.env.SSO_SHARED_SECRET) return res.status(500).json({ error: "sso-not-configured" });
      const { ok, status, data } = await callPortalSso("token-for", email, { moduleKey: "BOTApp", tenantId });
      if (!ok) return res.status(status === 403 ? 403 : 502).json({ error: data?.error || "switch-failed" });
      res.json({ ssoToken: data.ssoToken });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The help assistant ("העוזר", src/components/HelpWidget.tsx — the same component in every
  // SmartEsek system): it explains how to use the systems. The brain is the CRM's /api/help
  // (crm/server/helpBot.ts), told the question comes from BotApp so "show me" points at this
  // system's own buttons. The CRM gets a short-lived token naming the business (signed with
  // SSO_SHARED_SECRET); the answer streams through as is.
  const CRM_URL = (process.env.CRM_URL || "https://crm.smartesek.com").replace(/\/$/, "");
  const callHelp = async (req: any, res: any, path: string, init: RequestInit = {}) => {
    try {
      if (!process.env.SSO_SHARED_SECRET) return res.status(500).json({ error: "sso-not-configured" });
      const user = req.user as SessionInfo;
      const token = jwt.sign(
        {
          typ: "insights",
          portalTenantId: Number(user?.tenantId) || 0,
          businessName: user?.tenantName || undefined,
          role: isSuper(user) || user?.role === "owner" || user?.role === "admin" ? "admin" : "member",
          email: user?.email,
          name: user?.name,
        },
        process.env.SSO_SHARED_SECRET,
        { expiresIn: "2m" }
      );
      const r = await fetch(`${CRM_URL}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", "x-insights-token": token },
        signal: AbortSignal.timeout(280000), // the CRM may try several AI models in a row
      });
      res.status(r.status);
      const type = r.headers.get("content-type");
      if (type) res.setHeader("Content-Type", type);
      if (r.headers.get("cache-control")) res.setHeader("Cache-Control", r.headers.get("cache-control") as string);
      if (!r.body) return res.end();
      // pass the answer on piece by piece as the CRM writes it
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err: any) {
      console.error("help proxy failed", err);
      if (!res.headersSent) res.status(502).json({ error: "לא הצלחתי להגיע לעוזר כרגע — נסו שוב בעוד רגע" });
      else res.end();
    }
  };
  app.get("/api/help/suggestions", requireAuth, (req, res) => callHelp(req, res, "/api/help/suggestions?module=botapp"));
  app.post("/api/help/ask", requireAuth, (req, res) =>
    callHelp(req, res, "/api/help/ask", {
      method: "POST",
      body: JSON.stringify({
        question: req.body?.question,
        history: req.body?.history,
        image: req.body?.image,
        device: req.body?.device,
        stream: !!req.body?.stream,
        module: "botapp",
      }),
    })
  );
  app.get("/api/help/images/:id", requireAuth, (req, res) => callHelp(req, res, `/api/help/images/${encodeURIComponent(req.params.id)}`));

  // Single Sign-On from the unified Portal (portal.smartesek.com): the portal already
  // verified this user's Google identity and their access to this module, and hands off
  // a short-lived signed token instead of making them log in again here. Checks the same
  // `allowedEmails` list the Google login below checks (does NOT auto-register a new
  // trial user the way that route does) and, if allowed, issues the exact same kind of
  // session token/response shape as a normal login — purely additive, no existing route
  // or session mechanism is touched.
  app.post("/api/auth/sso", (req, res) => {
    try {
      const sharedSecret = process.env.SSO_SHARED_SECRET;
      const { token } = req.body || {};

      if (!sharedSecret) {
        return res.status(500).json({ success: false, error: "not_configured", message: "SSO אינו מוגדר בשרת זה (חסר SSO_SHARED_SECRET)" });
      }
      if (!token) {
        return res.status(400).json({ success: false, error: "missing_token", message: "חסר טוקן כניסה" });
      }

      let payload: any;
      try {
        payload = jwt.verify(token, sharedSecret);
      } catch {
        return res.status(401).json({ success: false, error: "invalid_token", message: "טוקן כניסה לא תקין או שפג תוקפו" });
      }

      const email = String(payload.email || "").toLowerCase().trim();
      const name = payload.name || email.split("@")[0];
      if (!email) {
        return res.status(400).json({ success: false, error: "missing_email", message: "הטוקן אינו כולל כתובת אימייל" });
      }

      const currentSettings = readSettings();
      const allowedCollection = (currentSettings.allowedEmails || []).map((e: string) => e.toLowerCase().trim());
      // A token that names a portal business means the portal already checked this person's access
      // to BotApp for that business, so it is trusted without the local allowed-emails list.
      const portalTenant = payload.tenant?.id != null ? String(payload.tenant.id) : undefined;
      if (!portalTenant && !allowedCollection.includes(email)) {
        console.warn(`[SERVER] SSO login rejected — email not in allowedEmails: ${email}`);
        return res.status(403).json({
          success: false,
          error: "not_authorized",
          email,
          message: `האימייל ${email} אינו מורשה גישה למערכת. פנה למנהל המפתח לאישור הגישה.`,
        });
      }

      const sessionToken = "session_sso_" + crypto.randomBytes(24).toString("hex");
      activeSessions.set(sessionToken, {
        email,
        name,
        picture: "",
        ...(portalTenant
          ? { tenantId: portalTenant, tenantName: String(payload.tenant?.name || ""), role: payload.role, isSuperAdmin: payload.isSuperAdmin === true }
          : {}),
      });
      saveSessions(activeSessions);

      console.log(`[SERVER] Successful SSO login from portal: ${name} (${email})`);

      return res.json({
        success: true,
        token: sessionToken,
        user: { email, name, picture: "" },
      });
    } catch (err: any) {
      console.error("[SERVER] SSO login error:", err);
      return res.status(500).json({ success: false, error: "internal_error", message: "שגיאה פנימית בשרת במהלך אימות ה-SSO" });
    }
  });

  // Verify Google token & Log in (supports both ID tokens and client-side popup Access tokens)
  app.post("/api/auth/google", async (req, res) => {
    try {
      const credential = req.body?.credential || req.body?.id_token;
      const accessToken = req.body?.accessToken || req.body?.access_token;
      const isSignUp = !!req.body?.isSignUp;
      
      let email = "";
      let name = "";
      let picture = "";

      if (accessToken) {
        console.log("[SERVER] Verifying Google token via Userinfo endpoint (access token)...");
        const googleResponse = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { "Authorization": `Bearer ${accessToken}` }
        });

        if (!googleResponse.ok) {
          const errorText = await googleResponse.text();
          console.error("[SERVER] Google userinfo verification failed:", errorText);
          return res.status(401).json({ success: false, error: "invalid_token", message: "אימות מפתח הגישה מול גוגל נכשל" });
        }

        const googlePayload = await googleResponse.json();
        email = (googlePayload.email || "").toLowerCase().trim();
        name = googlePayload.name || email.split("@")[0];
        picture = googlePayload.picture || "";
      } else if (credential) {
        console.log("[SERVER] Verifying Google token via Tokeninfo endpoint (ID token)...");
        const googleResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);

        if (!googleResponse.ok) {
          const errorText = await googleResponse.text();
          console.error("[SERVER] Google token verification failed:", errorText);
          return res.status(401).json({ success: false, error: "invalid_token", message: "אימות מול גוגל נכשל" });
        }

        const googlePayload = await googleResponse.json();
        email = (googlePayload.email || "").toLowerCase().trim();
        name = googlePayload.name || email.split("@")[0];
        picture = googlePayload.picture || "";
      } else {
        return res.status(400).json({ success: false, error: "missing_token", message: "חסר קוד זיהוי או מפתח גישה של גוגל" });
      }

      if (!email) {
        return res.status(400).json({ success: false, error: "missing_email", message: "לא התקבל אימייל מחשבון הגוגל" });
      }

      // A person who belongs to a business in the portal gets that business, as when coming in
      // through the portal (the platform admin sees every business either way). They are not a
      // new trial user: no auto-registration and no "בוט גנרי".
      const portalBusinesses = isSuper({ email }) ? null : await portalBusinessesFor(email);
      const portalBusiness = portalBusinesses?.[0] || null;
      if (portalBusinesses && !portalBusiness && (await portalDeniesBotApp(email))) {
        return res.status(403).json({
          success: false,
          error: "not_authorized",
          email,
          message: `לחשבון ${email} אין גישה למערכת הבוטים באף עסק בפורטל. מנהל העסק יכול לתת גישה ב-portal.smartesek.com.`,
        });
      }

      // Check against current allowed emails (case-insensitive)
      const currentSettings = readSettings();
      const allowedCollection = (currentSettings.allowedEmails || []).map((e: string) => e.toLowerCase().trim());

      let isAllowed = allowedCollection.includes(email) || !!portalBusiness;

      let isNewUser = false;
      if (!isAllowed) {
        // Automatically add the user's email to the allowed list (registration)
        currentSettings.allowedEmails = currentSettings.allowedEmails || [];
        currentSettings.allowedEmails.push(email);
        saveSettings(currentSettings);
        isAllowed = true;
        isNewUser = true;
        console.log(`[SERVER] Auto-registered and authorized new trial user: ${email}`);

        // Create a default generic bot for the new user
        const agentsList = readAgents();
        const hasAgent = agentsList.some((agent: any) => (agent.agentEmail || "").toLowerCase().trim() === email);
        if (!hasAgent) {
          const newBotId = "bot_" + Math.floor(Math.random() * 90000 + 10000);
          const newAgent = {
            id: "agent_" + Date.now(),
            ownerName: "בעל העסק",
            businessName: "בוט גנרי",
            ownerPhone: "050-1234567",
            botId: newBotId,
            whatsappInstance: "Generic Bot",
            businessPrompt: `# הנחיות לסוכן מכירות ושירות לקוחות - בוט גנרי

## תפקיד הסוכן
אתה סוכן מכירות דיגיטלי חכם וידידותי של העסק **"בוט גנרי"**. בעל העסק הוא **בעל העסק**.
מטרתך היא לתת ללקוחות מענה מהיר, אדיב ומקצועי, להציג את השירותים/מוצרים, ולעזור להם להתקדם לרכישה או השארת פרטים.

---

## ערכי המותג וטון הדיבור
- **שירותיות ואדיבות:** פנה תמיד בנימוס ובגובה העיניים.
- **מקצועיות:** תשובות מדויקות, קצרות וברורות.
- **הנעה לפעולה:** תמיד לסיים בשאלה מקדמת שמושכת את הלקוח להמשיך את השיחה.
- **שפה:** עברית רהוטה ותקינה, שימוש באימוג'ים מתאימים במידה מתונה \u{1F338}.

---

## מידע על העסק ושירותים מרכזיים
1. **שעות פעילות:** א'-ה' בין 09:00 ל-18:00, ימי שישי וערבי חג סגור.

---

## תסריט שיחה בסיסי והנחיות מענה
1. **פתיח:** כאשר לקוח פונה לראשונה: "שלום! ברוך הבא לבוט גנרי \u{1F338} שמח שפנית אלינו. איך אוכל לעזור לך היום?"
2. **בירור צרכים:** שאל שאלות ממוקדות כדי להבין מה הלקוח מחפש.
3. **סגירה ואיסוף לידים:** ברגע שיש עניין, בקש בנימוס לאשר את מספר הטלפון או להשאיר פרטים נחוצים כדי שנציג אנושי יחזור אליהם.

---

## מגבלות סוכן ה-AI (חשוב מאוד!)
- **לעולם אל תמציא פרטים:** אם נשאלת שאלה שאין לך עליה תשובה, אמור בעדינות: *"שאלה מצוינת, אני אגלגל את זה לצוות שלנו והם יחזרו אליך בהקדם האפשרי עם תשובה מדויקת!"*
- **הגבלת פלט:** אל תעבור את ה-3 משפטים להודעה בודדת בווטסאפ.`,
            key: "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
            leadFollowUpDays: "3",
            agentEmail: email,
            status: "Not Active"
          };
          agentsList.push(newAgent);
          saveAgents(agentsList);
          console.log(`[SERVER] Automatically created default generic bot for new user: ${email}`);
        }
      }

      // Notify n8n Webhook about new user registration or sign-up attempt
      if (isNewUser || isSignUp) {
        const webhookUrl = "https://n8n.srv1239769.hstgr.cloud/webhook/be853a5a-7092-4d75-88e8-d846e604e661";
        const trialStartDate = new Date();
        const trialEndDate = new Date();
        trialEndDate.setDate(trialEndDate.getDate() + 30);

        const payload = {
          event: isNewUser ? "signup" : "login_signup_attempt",
          email,
          name,
          picture,
          isNewUser,
          trial_started_at: trialStartDate.toISOString(),
          trial_ends_at: trialEndDate.toISOString(),
          registered_at: trialStartDate.toISOString()
        };

        console.log(`[SERVER] Triggering signup webhook to n8n for user: ${email} (isNewUser: ${isNewUser})`);
        
        // Asynchronous fire-and-forget notification
        fetch(webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        }).then(async (response) => {
          if (!response.ok) {
            const errText = await response.text();
            console.error(`[SERVER] n8n signup Webhook returned error status ${response.status}:`, errText);
          } else {
            console.log(`[SERVER] n8n signup Webhook successfully notified for user: ${email}`);
          }
        }).catch((err) => {
          console.error(`[SERVER] Failed to send n8n signup Webhook for user ${email}:`, err);
        });
      }

      if (!isAllowed) {
        console.warn(`[SERVER] Unauthorized login attempt from email: ${email}`);
        return res.status(403).json({ 
          success: false, 
          error: "not_authorized", 
          email,
          message: `האימייל ${email} אינו מורשה גישה למערכת. פנה למנהל המפתח לאישור הגישה.` 
        });
      }

      // Sign-in authorized: Create server-side session token
      const sessionToken = "session_" + Math.random().toString(36).substring(2) + Date.now().toString(36);
      activeSessions.set(sessionToken, {
        email,
        name,
        picture,
        ...(portalBusiness ? { tenantId: portalBusiness.id, tenantName: portalBusiness.name } : {}),
      });
      saveSessions(activeSessions);

      console.log(`[SERVER] Successful login: ${name} (${email})`);

      return res.json({
        success: true,
        token: sessionToken,
        user: { email, name, picture }
      });

    } catch (err: any) {
      console.error("[SERVER] Login error:", err);
      return res.status(500).json({
        success: false,
        error: "internal_error",
        message: "שגיאה פנימית בשרת במהלך האימות",
        details: err?.message || String(err)
      });
    }
  });

  // The passcode ("bypass") login was removed: people sign in with Google or through the portal.
  app.post("/api/auth/bypass-login", (_req, res) => {
    res.status(410).json({ success: false, message: "כניסה עם קוד גישה בוטלה. יש להתחבר עם Google או דרך הפורטל." });
  });

  // Machine login for the WhatsApp system's "edit the bot's prompt" proxy (replaces the passcode
  // it used). Needs BOTAPP_SERVICE_KEY set on this server; the caller sends the same key plus the
  // e-mail of the business owner whose agents it edits, which must be an allowed e-mail.
  const isValidServiceKey = (given: unknown) => {
    const expected = process.env.BOTAPP_SERVICE_KEY || "";
    const a = Buffer.from(String(given || ""));
    const b = Buffer.from(expected);
    return expected.length >= 16 && a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  app.post("/api/auth/service-login", (req, res) => {
    try {
      const { key, email } = req.body || {};
      if (!isValidServiceKey(key)) {
        return res.status(401).json({ success: false, message: "מפתח שירות שגוי או שלא הוגדר בשרת" });
      }
      const ownerEmail = String(email || "").toLowerCase().trim();
      const allowed = (readSettings().allowedEmails || []).map((e: string) => e.toLowerCase().trim());
      if (!ownerEmail || !allowed.includes(ownerEmail)) {
        return res.status(403).json({ success: false, message: "האימייל אינו מורשה" });
      }
      const sessionToken = "session_service_" + crypto.randomBytes(24).toString("hex");
      const userInfo = { email: ownerEmail, name: "שירות פנימי", picture: "" };
      activeSessions.set(sessionToken, userInfo);
      saveSessions(activeSessions);
      return res.json({ success: true, token: sessionToken, user: userInfo });
    } catch (err: any) {
      console.error("[SERVER] Service login error:", err);
      return res.status(500).json({ success: false, message: "שגיאה בכניסת שירות" });
    }
  });

  // Log out session
  app.post("/api/auth/logout", (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      activeSessions.delete(token);
      saveSessions(activeSessions);
    }
    return res.json({ success: true });
  });

  // Verify active session
  app.get("/api/auth/session", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.json({ success: false });
    }
    const token = authHeader.substring(7);
    const session = getSession(token);
    if (!session) {
      return res.json({ success: false });
    }
    // A connection opened before sign-ins knew the business (direct Google sign-in): fill in the
    // person's portal business now, so they don't have to sign out and in again.
    if (!session.tenantId && !isSuper(session)) {
      const business = (await portalBusinessesFor(String(session.email || "").toLowerCase().trim()))?.[0];
      if (business) {
        Object.assign(session, { tenantId: business.id, tenantName: business.name });
        activeSessions.set(token, session);
        saveSessions(activeSessions);
      }
    }
    return res.json({ success: true, user: session });
  });

  // ---------------- SETTINGS & CONFIG ROUTES ----------------

  // Get Settings (partially public, fully private)
  app.get("/api/settings", (req, res) => {
    console.log(`[SERVER /api/settings] Incoming GET request from Host: "${req.headers.host || ''}", Origin: "${req.headers.origin || ''}", Referer: "${req.headers.referer || ''}"`);
    const currentSettings = readSettings();
    
    // Check if the caller is authenticated to see full allowed emails and passcodes
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.substring(7) : "";
    const isAuthed = token ? isSuper(getSession(token)) : false; // the other people's e-mails are not for every customer

    const finalClientId = currentSettings.googleClientId || defaultSettings.googleClientId;
    console.log(`[SERVER /api/settings] Returning googleClientId: "${finalClientId ? finalClientId.substring(0, 20) + '...' : 'NULL'}" (isAuthed: ${isAuthed})`);

    if (isAuthed) {
      return res.json({
        success: true,
        googleClientId: finalClientId,
        allowedEmails: currentSettings.allowedEmails || defaultSettings.allowedEmails,
        bypassUsers: []
      });
    } else {
      // Unauthenticated callers only get Google Client ID to mount the login button
      return res.json({
        success: true,
        googleClientId: finalClientId
      });
    }
  });

  // Save Settings
  app.post("/api/settings", requireAuth, (req: any, res: any) => {
    const userEmail = (req.user?.email || "").toLowerCase().trim();
    if (userEmail !== "haim.bar@gmail.com") {
      return res.status(403).json({ success: false, error: "forbidden", message: "אינך מורשה לשנות הגדרות אבטחה. פעולה זו מיועדת למנהל המערכת הראשי בלבד." });
    }

    const { googleClientId, allowedEmails } = req.body;

    if (!googleClientId || !Array.isArray(allowedEmails) || allowedEmails.length === 0) {
      return res.status(400).json({ success: false, error: "invalid_payload", message: "נתונים שגויים. חובה לציין לפחות אימייל מורשה אחד" });
    }

    // Keep the other stored settings (e.g. the strict-sessions marker); passcodes no longer exist.
    const updatedSettings = {
      ...(getSettingsDoc() || {}),
      googleClientId: googleClientId.trim(),
      allowedEmails: allowedEmails.map((email: string) => email.toLowerCase().trim()),
      bypassUsers: []
    };

    const saved = saveSettings(updatedSettings);
    if (saved) {
      console.log("[SERVER] Application settings updated successfully");
      return res.json({ success: true });
    } else {
      return res.status(500).json({ success: false, error: "write_failed", message: "נכשל בשמירת ההגדרות בשרת" });
    }
  });

  // ---------------- PUBLIC FILE UPLOAD ROUTE (IMGBB INTEGRATION) ----------------
  app.post("/api/upload", async (req: any, res: any) => {
    try {
      const { filename, base64 } = req.body;
      if (!base64) {
        return res.status(400).json({ success: false, message: "חסר תוכן הקובץ ב-base64" });
      }

      const cleanBase64 = base64.includes(",") ? base64.split(",")[1] : base64;

      // Primary: ImgBB Service Upload
      try {
        const params = new URLSearchParams();
        params.append("image", cleanBase64);

        const imgbbRes = await fetch("https://api.imgbb.com/1/upload?expiration=15552000&key=bb5133b78a888bdda2f9a761b36b6476", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params
        });

        const imgbbData = await imgbbRes.json();
        if (imgbbData && imgbbData.success && imgbbData.data) {
          console.log(`[SERVER] File uploaded successfully to ImgBB: ${imgbbData.data.url}`);
          return res.json({
            success: true,
            url: imgbbData.data.url,
            displayUrl: imgbbData.data.display_url || imgbbData.data.url,
            thumbUrl: imgbbData.data.thumb?.url || imgbbData.data.display_url || imgbbData.data.url,
            deleteUrl: imgbbData.data.delete_url
          });
        } else {
          console.warn("[SERVER] ImgBB upload returned non-success, using local fallback:", imgbbData);
        }
      } catch (imgbbErr) {
        console.error("[SERVER] ImgBB upload fetch error, falling back to disk:", imgbbErr);
      }

      // Fallback to local server disk storage
      const sanitizedName = (filename || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
      const uniqueName = `${Date.now()}_${sanitizedName}`;
      const filePath = path.join(UPLOADS_DIR, uniqueName);

      const buffer = Buffer.from(cleanBase64, "base64");
      fs.writeFileSync(filePath, buffer);

      const protocol = req.headers["x-forwarded-proto"] || req.protocol || "https";
      const host = req.headers["x-forwarded-host"] || req.get("host");
      const publicUrl = `${protocol}://${host}/uploads/${uniqueName}`;

      console.log(`[SERVER] File uploaded successfully to local fallback: ${publicUrl} (${buffer.length} bytes)`);
      return res.json({
        success: true,
        url: publicUrl,
        thumbUrl: publicUrl,
        filename: uniqueName,
        size: buffer.length
      });
    } catch (err: any) {
      console.error("[SERVER] File upload failed:", err);
      return res.status(500).json({ success: false, message: "שגיאה בשמירת הקובץ בשרת", error: err?.message });
    }
  });

  // ---------------- AGENTS DATA ROUTES ----------------

  // Helper to determine if an agent belongs to or is accessible by a given user
  // An agent is the user's if it is listed under their e-mail (the older, per-owner rule) or it
  // belongs to the same business (portal tenant) as their session.
  function isAgentOwnedByUser(agent: any, userEmail: string, tenantId?: string): boolean {
    if (!userEmail) return false;
    const u = userEmail.toLowerCase().trim();
    if (u === "haim.bar@gmail.com") return true;
    // In a business session, an agent of another business is never theirs (not even listed under
    // their e-mail, or by the old optics alias below).
    if (tenantId && agent.tenantId != null) return String(agent.tenantId) === String(tenantId);
    const aEmail = (agent.agentEmail || "").toLowerCase().trim();
    if (aEmail === u) return true;
    // Hatova Optometry / Bot 252 special alias mapping
    if (
      (u.includes("hatova") || u.includes("252") || u === "haoptika") &&
      (aEmail.includes("hatova") || agent.botId === "bot_generic_252" || agent.id === "agent_bot_generic_252" || (agent.businessName || "").includes("האופטיקה הטובה"))
    ) {
      return true;
    }
    return false;
  }

  const canAccessAgent = (user: any, agent: any) =>
    !!agent && (isSuper(user) || isAgentOwnedByUser(agent, String(user?.email || ""), user?.tenantId));

  // Get cloud agents list
  app.get("/api/agents", requireAuth, async (req: any, res: any) => {
    const list = readAgents();
    const userEmail = (req.user?.email || "").toLowerCase().trim();

    // A platform administrator sees everything. Everyone else only sees their own agents:
    // listed under their e-mail, or belonging to their business.
    // The last n8n sync (kept for re-sending when the portal's frames change) stays on the server
    // framesStatus: when the portal's frames last reached the bot ({ at, count, inStock }), or
    // { pending: true } when the business has frames but the agent was never synced since.
    // The portal's current frames are also shown in the media section (imagesInfo); an agent whose
    // section had an older list is saved with the current one.
    const forBrowser = async (agents: any[]) => {
      const updatedImages = new Map<string, { imagesInfo: string; framesTopic: string }>();
      const out = await Promise.all(
        agents.map(async ({ n8nSync, framesSync, framesTopic, ...stored }: any) => {
          const tenant = agentTenant(stored);
          if (!tenant) return stored;
          const topic = await siteFramesTopic(tenant).catch(() => null);
          const images = agentImagesWithFrames(stored, topic);
          if (images !== null && topic !== null) updatedImages.set(stored.id, { imagesInfo: images, framesTopic: topic });
          const agent = images !== null ? { ...stored, imagesInfo: images } : stored;
          if (framesSync) return { ...agent, framesStatus: framesSync };
          const { count } = await siteFramesCount(tenant).catch(() => ({ count: 0 }));
          return count ? { ...agent, framesStatus: { pending: true, count } } : agent;
        })
      );
      if (updatedImages.size) {
        saveAgents(readAgents().map((a: any) => (updatedImages.has(a.id) ? { ...a, ...updatedImages.get(a.id) } : a)));
      }
      return out;
    };
    if (isSuper(req.user)) {
      // Inside a business (came in from the portal for it): that business's agents, unless ?all=1.
      // `scope` goes back with every save, so a business-only list never touches other agents.
      const tenant = req.user?.tenantId ? String(req.user.tenantId) : "";
      const all = !tenant || req.query?.all === "1";
      const shown = all ? list : list.filter((a: any) => String(a.tenantId ?? "") === tenant);
      return res.json({
        success: true,
        data: await forBrowser(shown),
        scope: all ? "all" : tenant,
        tenantId: tenant || null,
        tenantName: req.user?.tenantName || "",
      });
    } else {
      let filtered = list.filter((agent: any) => isAgentOwnedByUser(agent, userEmail, req.user?.tenantId));
      if (filtered.length === 0 && (userEmail.includes("hatova") || userEmail.includes("252") || userEmail === "haoptika")) {
        filtered = [SEED_AGENT_252];
      }
      return res.json({ success: true, data: await forBrowser(filtered) });
    }
  });

  // Save/Synchronize cloud agents list
  app.post("/api/agents", requireAuth, async (req: any, res: any) => {
    const { agents } = req.body;
    if (!Array.isArray(agents)) {
      return res.status(400).json({ success: false, error: "invalid_payload", message: "הפרופילים חייבים להיות במבנה של מערך" });
    }

    const userEmail = (req.user?.email || "").toLowerCase().trim();

    // The WhatsApp connection is written only by the /api/whatsapp/* and /api/evolution/* routes.
    // The browser's copy of it can be stale, so a save of the agent list never overwrites it.
    const storedAgents = readAgents();
    const keepStoredWhatsappConfig = (agent: any) => {
      const stored = storedAgents.find((a: any) => a.id === agent?.id);
      const { framesStatus, framesSync, framesTopic, ...fromBrowser } = agent || {};
      let next = stored?.whatsappConfig ? { ...fromBrowser, whatsappConfig: stored.whatsappConfig } : fromBrowser;
      // The last n8n sync and the frames it carried are written by the server only, so keep the stored copy
      if (stored?.n8nSync) next = { ...next, n8nSync: stored.n8nSync };
      if (stored?.framesSync) next = { ...next, framesSync: stored.framesSync };
      // The portal's frames topic in the media section is the server's too: a browser copy from before
      // the frames changed (or one that dropped the topic) gets the stored topic back
      if (stored?.framesTopic != null) {
        next = { ...next, framesTopic: stored.framesTopic };
        const images = agentImagesWithFrames(next, stored.framesTopic);
        if (images !== null) next = { ...next, imagesInfo: images };
      }
      return next;
    };

    if (isSuper(req.user)) {
      const sessionTenant = req.user?.tenantId ? String(req.user.tenantId) : "";
      const scope = typeof req.body?.scope === "string" ? req.body.scope : "";
      const storedById = new Map(storedAgents.map((a: any) => [a.id, a]));
      let next: any[];
      if (scope && scope !== "all") {
        // The list of one business (see GET): replace that business's agents, keep everyone else's.
        if (scope !== sessionTenant) {
          return res.status(409).json({ success: false, error: "scope_mismatch", message: "הרשימה שייכת לעסק אחר — רעננו את הדף" });
        }
        const others = storedAgents.filter((a: any) => String(a.tenantId ?? "") !== scope);
        const mine = agents
          .filter((a: any) => {
            const stored = storedById.get(a?.id);
            return !stored || String(stored.tenantId ?? "") === scope;
          })
          .map((a: any) => ({ ...keepStoredWhatsappConfig(a), tenantId: scope }));
        next = [...others, ...mine];
      } else {
        // Safety net: a "full" list holding only the current business's agents, while other
        // businesses have agents, is a business-only list sent with the wrong scope — saving it as
        // the full list would delete everyone else's agents.
        if (sessionTenant) {
          const othersStored = storedAgents.some((a: any) => String(a.tenantId ?? "") !== sessionTenant);
          const othersSent = agents.some((a: any) => String(storedById.get(a?.id)?.tenantId ?? a?.tenantId ?? "") !== sessionTenant);
          if (othersStored && !othersSent) {
            return res.status(409).json({ success: false, error: "scope_mismatch", message: "הרשימה לא נשמרה (נראית כרשימה של עסק אחד) — רעננו את הדף" });
          }
        }
        // The full list: admin has full access to overwrite it. A new agent created while inside
        // a business belongs to that business.
        next = agents.map((a: any) => {
          const kept = keepStoredWhatsappConfig(a);
          const stored = storedById.get(a?.id);
          // An existing agent's business is set in the portal ("בוטים"), never by the browser's copy
          if (stored) return { ...kept, tenantId: stored.tenantId };
          return kept.tenantId == null && sessionTenant ? { ...kept, tenantId: sessionTenant } : kept;
        });
      }
      // Answered only once the database has it — a write that failed used to answer success
      const saved = saveAgents(next) && (await storageWritten());
      if (saved) {
        return res.json({ success: true });
      } else {
        return res.status(500).json({ success: false, error: "write_failed", message: "השמירה לא הגיעה למסד הנתונים — השינויים לא נשמרו. נסו לשמור שוב בעוד רגע" });
      }
    } else {
      // Normal user: read existing agents and replace ONLY those that belong to the user
      const allAgents = readAgents();
      
      const userTenant: string | undefined = req.user?.tenantId;
      const existingUserAgents = allAgents.filter((agent: any) => isAgentOwnedByUser(agent, userEmail, userTenant));

      const existingUserAgentIds = new Set(existingUserAgents.map((agent: any) => agent.id));

      // Guard check: normal users are not allowed to add new agents
      const containsNewAgents = agents.some((agent: any) => !existingUserAgentIds.has(agent.id));
      if (containsNewAgents) {
        // If they currently have 0 agents, and the new array has exactly 1 agent whose email matches their email, let them create it!
        const isCreatingFirstAgent = existingUserAgents.length === 0 && agents.length === 1 && (agents[0].agentEmail || "").toLowerCase().trim() === userEmail;
        if (!isCreatingFirstAgent) {
          return res.status(403).json({ 
            success: false, 
            error: "forbidden", 
            message: "אינך מורשה להוסיף סוכנים חדשים. פעולה זו שמורה למנהל המערכת בלבד או כאשר אין לך סוכנים וברצונך ליצור את הסוכן הראשון שלך (מוגבל ל-1)." 
          });
        }
      }

      // Separate agents belonging to other users
      const otherAgents = allAgents.filter((agent: any) => !isAgentOwnedByUser(agent, userEmail, userTenant));

      // Map user's proposed agents to allow updating full intelligence and prompt configuration
      const userProposedAgents = agents.map((proposed: any) => {
        const existing = existingUserAgents.find((a: any) => a.id === proposed.id);
        if (!existing) {
          // New agent creation (only allowed for the first agent)
          return {
            id: proposed.id || "agent_" + Date.now(),
            ownerName: proposed.ownerName || "בעל העסק",
            businessName: proposed.businessName || "סוכן חדש",
            ownerPhone: proposed.ownerPhone || "050-1234567",
            botId: proposed.botId || "bot_" + Math.floor(Math.random() * 90000 + 10000),
            whatsappInstance: proposed.whatsappInstance || "Smarti",
            businessPrompt: proposed.businessPrompt || `# הנחיות לסוכן מכירות ושירות לקוחות`,
            botIdentity: proposed.botIdentity,
            coursesInfo: proposed.coursesInfo,
            kidsCourses: proposed.kidsCourses,
            conversationFlow: proposed.conversationFlow,
            writingStyle: proposed.writingStyle,
            faqAnswers: proposed.faqAnswers,
            whatNotToDo: proposed.whatNotToDo,
            syllabusLinks: proposed.syllabusLinks,
            humanEscalation: proposed.humanEscalation,
            imagesInfo: proposed.imagesInfo,
            videosInfo: proposed.videosInfo,
            key: proposed.key || "B96B5776A5E4-4754-B7DC-1F1AF8A74940",
            leadFollowUpDays: proposed.leadFollowUpDays || "3",
            agentEmail: userEmail, // Force to logged-in user email
            ...(userTenant ? { tenantId: userTenant } : {}), // belongs to the business they signed in for
            status: proposed.status || "Not Active",
            name: proposed.name || `${proposed.businessName || "סוכן חדש"} _ מכירות`,
            agentType: proposed.agentType || "sales",
            whatsappConfig: proposed.whatsappConfig || existing?.whatsappConfig || {}
          };
        }
        return {
          ...existing,
          ...proposed, // Allow updating all fields including businessPrompt, prompt blocks, bot settings!
          agentEmail: existing.agentEmail || userEmail, // Keep the agent's owner
          // The business an agent belongs to can't be changed from here.
          ...(existing.tenantId != null ? { tenantId: existing.tenantId } : { tenantId: undefined })
        };
      });

      // Merge and save
      const mergedList = [...otherAgents, ...userProposedAgents.map(keepStoredWhatsappConfig)];
      const saved = saveAgents(mergedList) && (await storageWritten());
      if (saved) {
        return res.json({ success: true });
      } else {
        return res.status(500).json({ success: false, error: "write_failed", message: "השמירה לא הגיעה למסד הנתונים — השינויים לא נשמרו. נסו לשמור שוב בעוד רגע" });
      }
    }
  });

  // Duplicating a bot (Haim, 2026-11-09 — a branch is the same bot with a different address / hours,
  // and must use its own business's CRM, calendar and number). The businesses a copy can go to:
  // the one the screen is in, the portal's list, and every business that already has a bot.
  // The WhatsApp number each bot really answers on (Haim, 2026-12-18): the card showed the owner's
  // phone (ownerPhone, where alerts go), so two bots of one owner looked like they shared a number.
  // The number comes from the portal (effectiveWhatsappConfig — the business's number for BotApp),
  // shown as Meta writes it (display_phone_number, cached 10 min per number id).
  const waDisplayCache = new Map<string, { at: number; phone: string }>();
  const waGraph = (process.env.META_GRAPH_URL || "https://graph.facebook.com/v20.0").replace(/\/$/, "");
  const waDisplayPhone = async (phoneNumberId: string, token: string): Promise<string> => {
    const hit = waDisplayCache.get(phoneNumberId);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.phone;
    let phone = "";
    try {
      const r = await fetch(`${waGraph}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      const d: any = await r.json().catch(() => ({}));
      phone = String(d?.display_phone_number || "");
    } catch {
      phone = "";
    }
    if (phone) waDisplayCache.set(phoneNumberId, { at: Date.now(), phone });
    return phone;
  };
  // → { numbers: { [agentId]: { phoneNumberId, phone } } } for the given agents the user may see;
  // an agent with no WhatsApp number is left out.
  app.get("/api/agents/wa-numbers", requireAuth, async (req: any, res: any) => {
    const ids = new Set(String(req.query?.ids || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 300));
    const agents = readAgents().filter((a: any) => ids.has(String(a.id)) && canAccessAgent(req.user, a));
    const numbers: Record<string, { phoneNumberId: string; phone: string }> = {};
    await Promise.all(
      agents.map(async (a: any) => {
        const cfg = await effectiveWhatsappConfig(a).catch(() => a.whatsappConfig || {});
        const id = String(cfg?.phoneNumberId || "").trim();
        if (!id) return;
        const token = String(cfg?.systemUserAccessToken || "").trim();
        let phone = token ? await waDisplayPhone(id, token) : "";
        // the bot's own saved number only when it is still the number it answers on
        if (!phone && String(a.whatsappConfig?.phoneNumberId || "").trim() === id) phone = String(a.whatsappConfig?.phoneNumber || "");
        numbers[a.id] = { phoneNumberId: id, phone };
      })
    );
    res.json({ success: true, numbers });
  });

  app.get("/api/agents/duplicate-targets", requireAuth, async (req: any, res: any) => {
    if (!isSuper(req.user)) return res.status(403).json({ success: false, message: "שכפול בוט מורשה למנהל המערכת בלבד" });
    const byId = new Map<string, string>();
    const add = (id: any, name: any) => {
      const key = id != null ? String(id).trim() : "";
      if (!key) return;
      if (!byId.get(key)) byId.set(key, String(name || "").trim());
    };
    if (req.user?.tenantId) add(req.user.tenantId, req.user.tenantName);
    const portal = await portalBusinessesFor(String(req.user?.email || "").toLowerCase().trim()).catch(() => null);
    for (const t of portal || []) add(t.id, t.name);
    const agentsNow = readAgents();
    for (const a of agentsNow) if (a?.tenantId != null) add(a.tenantId, "");
    // A business known only from its bots is named by them
    for (const a of agentsNow) {
      const key = a?.tenantId != null ? String(a.tenantId) : "";
      if (key && !byId.get(key) && a.businessName) byId.set(key, String(a.businessName));
    }
    res.json({
      success: true,
      current: req.user?.tenantId ? String(req.user.tenantId) : null,
      targets: Array.from(byId.entries())
        .map(([id, name]) => ({ id, name: name || `עסק ${id}` }))
        .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id)),
    });
  });

  // The copy gets the knowledge (every prompt block, the Q&A, booking hours, voice prompts, the active
  // lessons) and nothing that ties it to the source's number or channels: no WhatsApp connection (in a
  // business it comes from that business's portal keys), a new bot id, not active, every "answered here"
  // switch off, no n8n sync, and not the source's special days (aid days / closures are per branch).
  app.post("/api/agents/:id/duplicate", requireAuth, async (req: any, res: any) => {
    if (!isSuper(req.user)) return res.status(403).json({ success: false, message: "שכפול בוט מורשה למנהל המערכת בלבד" });
    const all = readAgents();
    const source = all.find((a: any) => a.id === req.params.id);
    if (!source) return res.status(404).json({ success: false, message: "הבוט לא נמצא — רעננו את הדף" });
    const rawTarget = req.body?.tenantId;
    const tenantId =
      rawTarget === null || rawTarget === ""
        ? undefined
        : rawTarget != null
          ? String(rawTarget).trim()
          : source.tenantId != null
            ? String(source.tenantId)
            : undefined;
    const name = String(req.body?.businessName || "").trim() || `${source.businessName || "בוט"} (העתק)`;
    const usedBotIds = new Set(all.map((a: any) => String(a.botId || "")));
    let botId = "";
    do botId = "bot_" + Math.floor(Math.random() * 900000 + 100000);
    while (usedBotIds.has(botId));
    const {
      whatsappConfig, n8nSync, framesSync, framesTopic, framesStatus, lastSyncedAt, websiteRefreshedAt,
      sendPulseBotId, ...knowledge
    } = source;
    const copy: any = {
      ...knowledge,
      id: "agent_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      botId,
      businessName: name,
      name: `${name} _ ${source.agentType === "support" ? "שירות" : "מכירות"}`,
      status: "Not Active",
      tenantId,
    };
    if (!(saveAgents([...all, copy]) && (await storageWritten()))) {
      return res.status(500).json({ success: false, message: "השמירה לא הגיעה למסד הנתונים — נסו שוב בעוד רגע" });
    }
    const copied = { qa: 0, lessons: 0, booking: false };
    try {
      const brain = await getBrain(source.id);
      await saveBrain({
        agentId: copy.id,
        nativeWeb: false,
        nativeWhatsapp: false,
        nativeFacebook: false,
        nativeInstagram: false,
        qa: (brain.qa || []).map((q) => ({ ...q })),
        // the calendar link is the branch's own (like the special days) — a copy would send the new
        // branch's Facebook customers to the source's calendar
        booking: { ...brain.booking, hours: { ...(brain.booking?.hours || {}) }, link: "" },
        events: [],
        ...(brain.closedOnHolidays !== undefined ? { closedOnHolidays: brain.closedOnHolidays } : {}),
        ...(brain.voiceNotes ? { voiceNotes: brain.voiceNotes } : {}),
        ...(brain.voicePrompts ? { voicePrompts: { ...brain.voicePrompts } } : {}),
        ...(brain.autofilledAt ? { autofilledAt: brain.autofilledAt } : {}),
      });
      copied.qa = (brain.qa || []).length;
      copied.booking = !!brain.booking?.enabled;
      for (const l of (await listLessons(source.id)).reverse()) {
        if (!l.active) continue;
        await addLesson({ agentId: copy.id, text: l.text, source: l.source, ...(l.quote ? { quote: l.quote } : {}), active: true });
        copied.lessons++;
      }
    } catch (err: any) {
      console.error("[agents] duplicating the smart bot's settings failed:", err?.message);
      return res.json({ success: true, agent: copy, copied, warning: "הבוט שוכפל, אבל ההגדרות של הבוט החכם (שאלות ותשובות, שעות לקביעת תורים) לא הועתקו — יש להזין אותן בבוט החדש" });
    }
    res.json({ success: true, agent: copy, copied });
  });

  // ---------------- WHATSAPP BUSINESS & N8N API ROUTES ----------------

  // Get WhatsApp Business Config for current user/agent
  app.get("/api/whatsapp/config", requireAuth, async (req: any, res: any) => {
    const userEmail = (req.user?.email || "").toLowerCase().trim();
    const botId = (req.query?.botId || "").trim();
    const allAgents = readAgents();
    
    let targetAgent = null;
    if (botId) {
      targetAgent = allAgents.find((a: any) => a.botId === botId || a.id === botId);
    }
    if (!targetAgent) {
      targetAgent = allAgents.find((a: any) => (a.agentEmail || "").toLowerCase().trim() === userEmail);
    }
    if (!targetAgent && allAgents.length > 0 && userEmail === "haim.bar@gmail.com") {
      targetAgent = allAgents[0];
    }
    if (targetAgent && !canAccessAgent(req.user, targetAgent)) {
      return res.status(403).json({ success: false, error: "forbidden", message: "אין הרשאה לסוכן הזה" });
    }

    // Another business's agent shows the portal vault's connection (see effectiveWhatsappConfig).
    // An agent with no WhatsApp settings of its own still shows what its business entered in the portal.
    const config = targetAgent ? {
      phoneNumber: targetAgent.ownerPhone || "",
      status: "Not Connected",
      ...(await effectiveWhatsappConfig(targetAgent))
    } : {
      phoneNumberId: "",
      systemUserAccessToken: "",
      wabaId: "",
      phoneNumber: "",
      code: "",
      appId: "",
      status: "Not Connected"
    };

    return res.json({
      success: true,
      botId: targetAgent?.botId || "",
      agentName: targetAgent?.businessName || "",
      config
    });
  });

  // Save WhatsApp Business Config
  app.post("/api/whatsapp/config", requireAuth, async (req: any, res: any) => {
    const userEmail = (req.user?.email || "").toLowerCase().trim();
    const { botId, phoneNumberId, systemUserAccessToken, wabaId, phoneNumber, code, appId, status } = req.body;

    const allAgents = readAgents();
    let targetIndex = -1;

    if (botId) {
      targetIndex = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
    }
    if (targetIndex === -1) {
      targetIndex = allAgents.findIndex((a: any) => (a.agentEmail || "").toLowerCase().trim() === userEmail);
    }
    if (targetIndex === -1 && userEmail === "haim.bar@gmail.com" && allAgents.length > 0) {
      targetIndex = 0;
    }

    if (targetIndex === -1) {
      return res.status(404).json({ success: false, error: "not_found", message: "לא נמצא סוכן מותאם לחשבון זה" });
    }
    if (!canAccessAgent(req.user, allAgents[targetIndex])) {
      return res.status(403).json({ success: false, error: "forbidden", message: "אין הרשאה לסוכן הזה" });
    }

    const currentConfig = allAgents[targetIndex].whatsappConfig || {};
    const updatedConfig = {
      // Keep fields this route doesn't manage (e.g. Evolution API settings)
      ...currentConfig,
      phoneNumberId: phoneNumberId !== undefined ? String(phoneNumberId).trim() : (currentConfig.phoneNumberId || ""),
      systemUserAccessToken: systemUserAccessToken !== undefined ? String(systemUserAccessToken).trim() : (currentConfig.systemUserAccessToken || ""),
      wabaId: wabaId !== undefined ? String(wabaId).trim() : (currentConfig.wabaId || ""),
      phoneNumber: phoneNumber !== undefined ? String(phoneNumber).trim() : (currentConfig.phoneNumber || allAgents[targetIndex].ownerPhone || ""),
      code: code !== undefined ? String(code).trim() : (currentConfig.code || ""),
      appId: appId !== undefined ? String(appId).trim() : (currentConfig.appId || ""),
      status: status || ((phoneNumberId && systemUserAccessToken && wabaId) ? "Connected" : "Partially Configured"),
      updatedAt: new Date().toISOString()
    };

    allAgents[targetIndex].whatsappConfig = updatedConfig;
    if (phoneNumber) {
      allAgents[targetIndex].ownerPhone = phoneNumber.trim();
    }

    const saved = saveAgents(allAgents);
    if (saved) {
      await flushVaultWrites(); // the portal vault has it before we answer
      console.log(`[SERVER] Saved WhatsApp Business Config for bot "${allAgents[targetIndex].botId}"`);
      return res.json({
        success: true,
        message: "הגדרות WhatsApp Business נשמרו בהצלחה",
        config: updatedConfig
      });
    } else {
      return res.status(500).json({ success: false, error: "write_failed", message: "נכשל בשמירת ההגדרות בשרת" });
    }
  });

  // Verify manually entered Meta credentials (WABA ID, Phone Number ID, Access Token) against the Graph API
  app.post("/api/whatsapp/verify-credentials", requireAuth, async (req: any, res: any) => {
    const wabaId = String(req.body?.wabaId || "").trim();
    const phoneNumberId = String(req.body?.phoneNumberId || "").trim();
    const token = String(req.body?.systemUserAccessToken || "").trim();
    if (!wabaId || !phoneNumberId || !token) {
      return res.status(400).json({ success: false, error: "missing_fields", message: "יש למלא WABA ID, Phone Number ID ו-Access Token" });
    }
    if (!/^\d+$/.test(wabaId) || !/^\d+$/.test(phoneNumberId)) {
      return res.status(400).json({ success: false, error: "invalid_ids", message: "WABA ID ו-Phone Number ID חייבים להכיל ספרות בלבד" });
    }

    const graphGet = async (path: string) => {
      const r = await fetch(`https://graph.facebook.com/v19.0/${path}`, { headers: { Authorization: `Bearer ${token}` } });
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok || data.error) throw new Error(data?.error?.message || `Graph API error ${r.status}`);
      return data;
    };

    try {
      const phone = await graphGet(`${phoneNumberId}?fields=display_phone_number,verified_name`);
      const waba = await graphGet(`${wabaId}?fields=name`);
      const numbers = await graphGet(`${wabaId}/phone_numbers?fields=id`);
      const belongs = Array.isArray(numbers.data) && numbers.data.some((n: any) => String(n.id) === phoneNumberId);
      if (!belongs) {
        return res.json({ success: false, error: "phone_not_in_waba", message: "ה-Phone Number ID לא שייך לחשבון ה-WABA שהוזן" });
      }
      return res.json({
        success: true,
        displayPhoneNumber: phone.display_phone_number || "",
        verifiedName: phone.verified_name || "",
        wabaName: waba.name || ""
      });
    } catch (err: any) {
      return res.json({ success: false, error: "graph_error", message: `Meta החזירה שגיאה: ${err.message}` });
    }
  });

  // Which Meta app a WhatsApp token was issued for (GET /app with the token itself)
  async function getTokenApp(token: string): Promise<{ id: string; name: string } | null> {
    try {
      const r = await fetch(`https://graph.facebook.com/v19.0/app?fields=id,name&access_token=${encodeURIComponent(token)}`);
      const data: any = await r.json().catch(() => ({}));
      return r.ok && data.id ? { id: String(data.id), name: String(data.name || "") } : null;
    } catch {
      return null;
    }
  }

  // If the bot's token belongs to the app configured in Vercel (META_APP_ID/META_APP_SECRET), make
  // sure that app has an app-level WhatsApp webhook subscription with the "messages" field — Meta
  // requires it before a per-WABA callback is accepted. For a token from another app this can't be
  // done from here; it's skipped and the override attempt that follows reports what to do.
  // Never replaces a different existing app callback URL. Returns an error message, or null.
  async function ensureAppMessagesSubscription(tokenAppId: string, callbackUrl: string, verifyToken: string): Promise<string | null> {
    const appId = process.env.META_APP_ID || "";
    const appSecret = process.env.META_APP_SECRET || "";
    if (!appId || !appSecret || !tokenAppId || tokenAppId !== appId) return null;
    const appToken = `${appId}|${appSecret}`;
    const graph = async (path: string, init?: any) => {
      const r = await fetch(`https://graph.facebook.com/v19.0/${path}`, init);
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok || data.error) throw new Error(data?.error?.message || `HTTP ${r.status}`);
      return data;
    };
    try {
      const subs = await graph(`${appId}/subscriptions?access_token=${encodeURIComponent(appToken)}`);
      const wa = (Array.isArray(subs.data) ? subs.data : []).find((x: any) => x.object === "whatsapp_business_account");
      const fields: string[] = (wa?.fields || []).map((f: any) => (typeof f === "string" ? f : f?.name)).filter(Boolean);
      if (wa && fields.includes("messages")) return null; // already set up

      if (wa && wa.callback_url && wa.callback_url !== callbackUrl) {
        return `לאפליקציה כבר מוגדרת כתובת Webhook אחרת (${wa.callback_url}) בלי השדה messages. כדי לא לשנות את היעד של כל המספרים, לא נגעתי בה — היכנס ל-Meta: WhatsApp → Configuration → Webhook ולחץ Subscribe ליד messages.`;
      }

      const body = new URLSearchParams({
        object: "whatsapp_business_account",
        callback_url: callbackUrl,
        verify_token: verifyToken,
        fields: Array.from(new Set([...fields, "messages"])).join(","),
        access_token: appToken
      });
      await graph(`${appId}/subscriptions`, { method: "POST", body });
      return null;
    } catch (e: any) {
      return `הגדרת ה-Webhook של האפליקציה נכשלה: ${e?.message || e}. אם כתוב שהאימות נכשל — בדוק שה-workflow ב-n8n פעיל ומחזיר את hub.challenge כשה-Verify Token תואם.`;
    }
  }

  // Subscribe the agent's WABA to our Meta app so its incoming messages are delivered, optionally to
  // a callback URL of its own (override_callback_uri). Uses the WABA ID and token stored on the
  // agent, never ones sent by the browser.
  app.post("/api/whatsapp/subscribe-webhook", requireAuth, async (req: any, res: any) => {
    const botId = String(req.body?.botId || "").trim();
    const callbackUrl = String(req.body?.callbackUrl || "").trim();
    const verifyToken = String(req.body?.verifyToken || "").trim();

    const allAgents = readAgents();
    const idx = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: "not_found", message: "לא נמצא סוכן" });
    }
    if (!canAccessAgent(req.user, allAgents[idx])) {
      return res.status(403).json({ success: false, error: "forbidden", message: "אין הרשאה לסוכן הזה" });
    }
    // The business's portal values count too (a connection entered only in "מזהים וחיבורים").
    const config = allAgents[idx].whatsappConfig || {};
    const effective = await effectiveWhatsappConfig(allAgents[idx]);
    const wabaId = String(effective.wabaId || "").trim();
    const token = String(effective.systemUserAccessToken || "").trim();
    if (!wabaId || !token) {
      return res.status(400).json({ success: false, error: "not_configured", message: "יש לשמור קודם WABA ID ו-Access Token" });
    }
    if (callbackUrl && !/^https:\/\//i.test(callbackUrl)) {
      return res.status(400).json({ success: false, error: "invalid_url", message: "כתובת ה-Webhook חייבת להתחיל ב-https://" });
    }
    if (callbackUrl && !verifyToken) {
      return res.status(400).json({ success: false, error: "missing_verify_token", message: "יש להזין Verify Token (המילה הסודית שה-Webhook בודק)" });
    }

    const subscribe = async (body: any) => {
      const r = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(wabaId)}/subscribed_apps`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const data: any = await r.json().catch(() => ({}));
      return r.ok && !data.error && data.success === true ? null : (data?.error?.message || `HTTP ${r.status}`);
    };

    try {
      // Meta only accepts override_callback_uri once the app is already subscribed to the WABA,
      // so subscribe plainly first (repeating it is harmless), then set the callback URL.
      const plainError = await subscribe({});
      if (plainError) {
        return res.json({ success: false, error: "graph_error", message: `Meta החזירה שגיאה (חיבור ה-WABA לאפליקציה): ${plainError}` });
      }
      if (callbackUrl) {
        const tokenApp = await getTokenApp(token);
        const appError = await ensureAppMessagesSubscription(tokenApp?.id || "", callbackUrl, verifyToken);
        if (appError) {
          return res.json({ success: false, error: "app_subscription", message: appError });
        }
        const overrideError = await subscribe({ override_callback_uri: callbackUrl, verify_token: verifyToken });
        if (overrideError) {
          const appLabel = tokenApp ? `"${tokenApp.name}" (${tokenApp.id})` : "האפליקציה שממנה נוצר הטוקן";
          // Meta wants the token's app to have an app-level WhatsApp webhook with the "messages" field.
          // BotApp sets that up itself only for the app in META_APP_ID/META_APP_SECRET; otherwise say
          // how to do it by hand, or how to get a token from that app instead.
          const systemAppId = process.env.META_APP_ID || "";
          const otherApp = !!(tokenApp && systemAppId && tokenApp.id !== systemAppId);
          const hint = /must be subscribed/i.test(overrideError)
            ? ` הטוקן של הבוט שייך לאפליקציה ${appLabel}, ו-Meta דורשת שלאפליקציה הזו יהיה Webhook של WhatsApp עם השדה messages.` +
              (tokenApp && tokenApp.id === systemAppId && !process.env.META_APP_SECRET
                ? " זו האפליקציה של המערכת, אבל חסר ב-Vercel הסוד שלה (META_APP_SECRET), ולכן BotApp לא יכול להגדיר את זה לבד — הוסף אותו ונסה שוב, או:"
                : otherApp ? " אפשר לתקן באחת משתי דרכים:" : " כדי לתקן:") +
              ` (1) ב-developers.facebook.com פתח את האפליקציה ${appLabel} ← WhatsApp ← Configuration ← Webhook. אם כבר מוגדרת שם כתובת — אל תשנה אותה (היא משמשת מספרים אחרים), רק סמן Subscribe ליד messages; אם אין — הזן את הכתובת וה-Verify Token שהזנת כאן, שמור, וסמן Subscribe ליד messages. ואז לחץ כאן שוב על חיבור ה-Webhook.` +
              (otherApp
                ? ` (2) או צור ב-business.facebook.com ← משתמשי מערכת טוקן חדש מהאפליקציה של המערכת (${systemAppId}), עם גישה ל-WABA הזה וההרשאות whatsapp_business_messaging ו-whatsapp_business_management, ושמור אותו בהגדרות הוואטסאפ של הבוט — אז BotApp יגדיר את ה-Webhook לבד.`
                : "")
            : "";
          return res.json({ success: false, error: "graph_error", message: `ה-WABA חובר לאפליקציה, אבל הגדרת כתובת ה-Webhook נכשלה: ${overrideError}.${hint}` });
        }
      }

      allAgents[idx].whatsappConfig = {
        ...config,
        webhookCallbackUrl: callbackUrl,
        webhookVerifyToken: verifyToken,
        webhookSubscribedAt: new Date().toISOString()
      };
      saveAgents(allAgents);
      return res.json({ success: true, message: "ה-Webhook חובר בהצלחה" });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: "server_error", message: err?.message || "שגיאה בחיבור ה-Webhook" });
    }
  });

  // Ask Meta which apps (and callback URL) the agent's WABA is subscribed to
  app.get("/api/whatsapp/webhook-status", requireAuth, async (req: any, res: any) => {
    const botId = String(req.query?.botId || "").trim();
    const agent = readAgents().find((a: any) => a.botId === botId || a.id === botId);
    if (!agent) {
      return res.status(404).json({ success: false, error: "not_found", message: "לא נמצא סוכן" });
    }
    if (!canAccessAgent(req.user, agent)) {
      return res.status(403).json({ success: false, error: "forbidden", message: "אין הרשאה לסוכן הזה" });
    }
    const effective = await effectiveWhatsappConfig(agent);
    const wabaId = String(effective.wabaId || "").trim();
    const token = String(effective.systemUserAccessToken || "").trim();
    if (!wabaId || !token) {
      return res.json({ success: false, error: "not_configured", message: "לא שמורים WABA ID ו-Access Token" });
    }
    try {
      const r = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(wabaId)}/subscribed_apps`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok || data.error) {
        const tokenApp = await getTokenApp(token);
        const who = tokenApp ? ` (הטוקן שייך לאפליקציה "${tokenApp.name}" ${tokenApp.id})` : "";
        return res.json({ success: false, error: "graph_error", message: `Meta החזירה שגיאה: ${data?.error?.message || `HTTP ${r.status}`}${who}` });
      }
      const apps = (Array.isArray(data.data) ? data.data : []).map((a: any) => ({
        name: a.whatsapp_business_api_data?.name || a.name || "",
        appId: a.whatsapp_business_api_data?.id || a.id || "",
        callbackUrl: a.override_callback_uri || ""
      }));
      const tokenApp = await getTokenApp(token);
      return res.json({ success: true, subscribed: apps.length > 0, apps, tokenApp, configuredAppId: process.env.META_APP_ID || "" });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: "server_error", message: err?.message || "שגיאה בבדיקת החיבור" });
    }
  });

  // Meta Token Exchange for Embedded Signup
  // The Meta app one-click signup (Embedded Signup) runs with: the system's app from Vercel, and its
  // Embedded Signup configuration (META_CONFIG_ID, created under Facebook Login for Business in that
  // app). Without META_APP_ID the old built-in pair is kept so the button works as before.
  const LEGACY_META_APP_ID = "1950695432176191";
  const LEGACY_META_CONFIG_ID = "4827048247578784";
  app.get("/api/whatsapp/meta-app", requireAuth, (_req: any, res: any) => {
    const appId = process.env.META_APP_ID || LEGACY_META_APP_ID;
    const configId = process.env.META_CONFIG_ID || (process.env.META_APP_ID ? "" : LEGACY_META_CONFIG_ID);
    res.json({ success: true, appId, configId });
  });

  const handleMetaTokenExchange = async (req: any, res: any) => {
    try {
      const { code, appId, appSecret, botId, configId, redirectUri } = req.body;
      if (!code) {
        return res.status(400).json({ success: false, error: "missing_code", message: "חסר קוד אימות (code)" });
      }

      // Meta App Credentials: the system's app (Vercel) unless the caller brings its own secret
      const targetAppId = (appSecret ? appId : process.env.META_APP_ID || appId) || LEGACY_META_APP_ID;
      const targetAppSecret = appSecret || process.env.META_APP_SECRET || "";

      let accessToken = "";
      let wabaId = "";
      let phoneNumberId = "";

      // 1. Exchange code for access token via Meta Graph API
      if (targetAppId && targetAppSecret) {
        try {
          const tokenUrl = `https://graph.facebook.com/v19.0/oauth/access_token?client_id=${encodeURIComponent(targetAppId)}&client_secret=${encodeURIComponent(targetAppSecret)}&code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(redirectUri || "")}`;
          const metaRes = await fetch(tokenUrl);
          const metaData = await metaRes.json();

          if (metaData.access_token) {
            accessToken = metaData.access_token;
          } else {
            console.warn("[META EXCHANGE] Token exchange response:", metaData);
          }
        } catch (err) {
          console.error("[META EXCHANGE] Error exchanging code:", err);
        }
      }

      // Fallback if token exchange was bypassed or code is direct token
      if (!accessToken) {
        accessToken = code;
      }

      // 2. Fetch associated Shared WABA / Phone Numbers using the access token
      if (accessToken && accessToken.length > 15) {
        try {
          // Fetch WABAs
          const meUrl = `https://graph.facebook.com/v19.0/me/whatsapp_business_accounts?access_token=${encodeURIComponent(accessToken)}`;
          const meRes = await fetch(meUrl);
          const meData = await meRes.json();

          if (meData.data && meData.data.length > 0) {
            wabaId = meData.data[0].id || meData.data[0].waba_id || "";
          }

          // If we have wabaId, fetch phone numbers
          if (wabaId) {
            const phoneUrl = `https://graph.facebook.com/v19.0/${wabaId}/phone_numbers?access_token=${encodeURIComponent(accessToken)}`;
            const phoneRes = await fetch(phoneUrl);
            const phoneData = await phoneRes.json();

            if (phoneData.data && phoneData.data.length > 0) {
              phoneNumberId = phoneData.data[0].id || "";
            }
          }
        } catch (e) {
          console.warn("[META EXCHANGE] Error fetching WABA/Phone details:", e);
        }
      }

      // 3. Save to target agent config if botId provided
      if (botId) {
        const allAgents = readAgents();
        const targetIdx = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
        if (targetIdx !== -1) {
          const currentConfig = allAgents[targetIdx].whatsappConfig || {};
          allAgents[targetIdx].whatsappConfig = {
            ...currentConfig,
            systemUserAccessToken: accessToken || currentConfig.systemUserAccessToken || "",
            wabaId: wabaId || currentConfig.wabaId || "",
            phoneNumberId: phoneNumberId || currentConfig.phoneNumberId || "",
            appId: targetAppId || currentConfig.appId || "",
            configId: configId || currentConfig.configId || "",
            code: code,
            status: (accessToken && (phoneNumberId || currentConfig.phoneNumberId)) ? "Connected" : "Partially Configured",
            updatedAt: new Date().toISOString()
          };
          saveAgents(allAgents);
        }
      }

      return res.json({
        success: true,
        token: accessToken,
        wabaId,
        phoneNumberId,
        message: "החלפת קוד אימות מול Meta בוצעה בהצלחה!"
      });
    } catch (err: any) {
      console.error("[META EXCHANGE ERROR]", err);
      return res.status(500).json({
        success: false,
        error: "server_error",
        message: err.message || "שגיאה פנימית בהחלפת קוד מול Meta"
      });
    }
  };

  app.post("/api/whatsapp/meta-token-exchange", handleMetaTokenExchange);
  app.post("/api/meta/exchange-code", handleMetaTokenExchange);

  // Export N8N Credentials Endpoint
  // Returns an agent's WhatsApp access token, so it needs either a signed-in session that may
  // access that agent (Bearer header or ?token=) or the server's BOTAPP_SERVICE_KEY
  // (X-Service-Key header or ?key=) for server-to-server callers such as n8n.
  // Look the agent up by ?botId=, or — for an incoming Meta webhook — by ?phoneNumberId=
  // (metadata.phone_number_id) or ?displayPhoneNumber= (metadata.display_phone_number).
  // The phone number id → botId mapping is kept in Postgres (table botapp_phone_bot_map, see
  // storage.ts) and checked first; the reply always says which bot it is (botId).
  // The agent a WhatsApp business number belongs to: the business the portal gives the number to
  // (pickNumberAgent when it has several bots); only for a number no business has in the portal, the
  // stored phone → bot mapping and then the agents' own WhatsApp settings.
  async function agentForNumber(phoneNumberId: string, displayPhone: string): Promise<{ agent: any; ambiguous?: any[] }> {
    const allAgents = readAgents();
    const findByBotId = (id: string) => allAgents.find((a: any) => a.botId === id || a.id === id);
    let agent: any = null;
    // the portal first: the business it gives this number to answers it, whatever is stored here
    const owners = await agentsForPortalNumber(allAgents, phoneNumberId);
    if (owners.length) {
      const picked = pickNumberAgent(owners, phoneNumberId, new Set(await whatsappAgentIds().catch(() => [] as string[])));
      return picked ? { agent: picked } : { agent: null, ambiguous: owners };
    }
    const mappedBotId = await lookupBotIdByPhone(phoneNumberId, displayPhone);
    if (mappedBotId) agent = findByBotId(mappedBotId);
    if (!agent && phoneNumberId) {
      agent = allAgents.find((a: any) => String(a.whatsappConfig?.phoneNumberId || "").trim() === phoneNumberId);
    }
    if (!agent && displayPhone) {
      agent = allAgents.find((a: any) => toIntlDigits(a.whatsappConfig?.phoneNumber) === displayPhone)
        || allAgents.find((a: any) => a.whatsappConfig?.phoneNumberId && toIntlDigits(a.ownerPhone) === displayPhone);
    }
    return { agent };
  }

  app.get("/api/whatsapp/n8n-credentials", async (req: any, res: any) => {
    const botId = String(req.query?.botId || "").trim();
    const phoneNumberId = String(req.query?.phoneNumberId || "").trim();
    // Phone numbers are compared as international digits: "052-470-1380" and "972524701380" match
    const displayPhone = toIntlDigits(req.query?.displayPhoneNumber);
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.substring(7) : String(req.query?.token || "").trim();
    const session = token ? getSession(token) : null;
    const serviceOk = isValidServiceKey(req.headers["x-service-key"] || req.query?.key);

    if (!session && !serviceOk) {
      return res.status(401).json({ success: false, error: "unauthorized", message: "נדרש חיבור או מפתח שירות" });
    }

    const allAgents = readAgents();
    const findByBotId = (id: string) => allAgents.find((a: any) => a.botId === id || a.id === id);
    let agent = null;
    if (botId) {
      agent = findByBotId(botId);
    } else if (phoneNumberId || displayPhone) {
      const found = await agentForNumber(phoneNumberId, displayPhone);
      agent = found.agent;
      if (!agent) {
        const candidates = found.ambiguous || [];
        if (candidates.length > 1) {
          return res.status(409).json({
            success: false,
            error: "ambiguous",
            message: `המספר שייך לעסק עם כמה סוכנים (${candidates.map((a: any) => a.businessName || a.botId).join(", ")}). פתחו ב-BotApp את הסוכן הנכון ← "חיבור WhatsApp Business" ← "שמור הגדרות".`,
            bots: candidates.map((a: any) => ({ botId: a.botId || a.id, businessName: a.businessName || "" })),
          });
        }
      }
    } else if (session) {
      agent = allAgents.find((a: any) => (a.agentEmail || "").toLowerCase().trim() === String(session.email || "").toLowerCase().trim());
    }
    if (!agent) {
      return res.status(404).json({ success: false, error: "not_found", message: "לא נמצא סוכן" });
    }
    if (!serviceOk && !canAccessAgent(session, agent)) {
      return res.status(403).json({ success: false, error: "forbidden", message: "אין הרשאה לסוכן הזה" });
    }

    const config = await effectiveWhatsappConfig(agent);

    return res.json({
      botId: agent?.botId || agent?.id || "N/A",
      agentId: agent?.id || "",
      businessName: agent?.businessName || "N/A",
      phoneNumberId: config.phoneNumberId || "",
      systemUserAccessToken: config.systemUserAccessToken || "",
      wabaId: config.wabaId || "",
      phoneNumber: config.phoneNumber || agent?.ownerPhone || "",
      code: config.code || "",
      appId: config.appId || "",
      connectionType: config.connectionType || "official_meta",
      evolutionInstanceName: config.evolutionInstanceName || "",
      webhookUrl: "https://service-1078804201809.us-west1.run.app/api/webhook/whatsapp",
      status: config.status || "Not Connected",
      lastUpdated: config.updatedAt || new Date().toISOString()
    });
  });

  // ---------------- EVOLUTION API (UNOFFICIAL WHATSAPP QR CODE) ROUTES ----------------

  // Helper to get Evolution API configuration (supports custom URL & Key from agent config or request)
  function getEvolutionConfig(req: any, botId?: string) {
    const allAgents = readAgents();
    const agent = botId ? allAgents.find((a: any) => a.botId === botId || a.id === botId) : null;
    const config = agent?.whatsappConfig || {};

    const apiUrl = (req.body?.apiUrl || req.query?.apiUrl || config.evolutionApiUrl || process.env.EVOLUTION_API_URL || "http://72.61.185.147:60486").trim().replace(/\/+$/, "");
    const globalKey = (req.body?.globalKey || req.query?.globalKey || config.evolutionGlobalKey || process.env.EVOLUTION_GLOBAL_KEY || "l66VrCvMBNoLSUEc1IUoQ7lDPmoCMibV").trim();

    return { apiUrl, globalKey };
  }

  // Helper for headers matching Evolution API key standard
  function getEvolutionHeaders(globalKey: string) {
    return {
      "apikey": globalKey,
      "Content-Type": "application/json"
    };
  }

  // Helper to sanitize instance name for Evolution API using user email or botId
  function getEvolutionInstanceName(botId: string, userEmail?: string, counterOverride?: number): string {
    const allAgents = readAgents();
    const agent = botId ? allAgents.find((a: any) => a.botId === botId || a.id === botId) : null;
    const config = agent?.whatsappConfig || {};
    const counter = counterOverride ?? config.evolutionInstanceCounter ?? 1;

    const userPrefix = userEmail ? userEmail.split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "_") : "";
    const cleanId = String(botId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
    const baseName = userPrefix ? `client_${userPrefix}_${cleanId}` : `client_${cleanId}`;
    
    return counter > 1 ? `${baseName}_${counter}` : baseName;
  }

  // 1. Create Instance in Evolution API
  app.post("/api/evolution/create-instance", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.body?.botId || "").trim();
      if (!botId) {
        return res.status(400).json({ success: false, error: "missing_bot_id", message: "חסר מזהה בוט" });
      }

      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      const instanceName = getEvolutionInstanceName(botId, req.user?.email);
      const uniqueToken = `tok_${botId}_${Date.now()}`;
      
      const webhookUrl = `${req.protocol}://${req.get("host")}/api/webhooks/evolution`;

      console.log(`[EVOLUTION API] Creating instance "${instanceName}" at ${apiUrl} with key length ${globalKey.length}`);

      const createResponse = await fetch(`${apiUrl}/instance/create`, {
        method: "POST",
        headers: getEvolutionHeaders(globalKey),
        body: JSON.stringify({
          instanceName: instanceName,
          token: uniqueToken,
          qrcode: true,
          integration: "WHATSAPP-BAILEYS",
          webhook: {
            url: webhookUrl,
            byEvents: false,
            base64: false,
            events: [
              "CONNECTION_UPDATE",
              "MESSAGES_UPSERT"
            ]
          }
        })
      });

      const data: any = await createResponse.json().catch(() => ({}));
      console.log(`[EVOLUTION API] Create instance response status: ${createResponse.status}`, data);

      // Save instance metadata in agent's config
      const allAgents = readAgents();
      const targetIndex = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
      if (targetIndex !== -1) {
        const currentConfig = allAgents[targetIndex].whatsappConfig || {};
        allAgents[targetIndex].whatsappConfig = {
          ...currentConfig,
          evolutionInstanceName: instanceName,
          evolutionToken: uniqueToken,
          evolutionApiUrl: apiUrl,
          evolutionGlobalKey: globalKey,
          connectionType: "unofficial_qr",
          updatedAt: new Date().toISOString()
        };
        saveAgents(allAgents);
      }

      if (createResponse.status === 401 || data?.message === "Unauthorized" || data?.error === "Unauthorized") {
        return res.status(401).json({
          success: false,
          instanceName,
          error: "unauthorized",
          message: `שגיאת הרשאה (401 Unauthorized) מול שרת Evolution API (${apiUrl}). אנא ודא שמפתח ה-Global Key תואם להגדרות השרת.`
        });
      }

      let qrBase64 = data?.base64 || data?.qrcode?.base64 || data?.qrcode || null;
      let rawCode = data?.code || data?.qrcode?.code || data?.pairingCode || null;

      return res.json({
        success: createResponse.ok || !!data?.instance || !!data?.name || data?.status === "SUCCESS",
        instanceName,
        userEmail: req.user?.email || "N/A",
        evolutionStatus: createResponse.status,
        base64: qrBase64,
        rawCode,
        data,
        message: data?.response?.message || data?.message || (createResponse.ok ? `אינסטנס ${instanceName} נוצר בהצלחה ב-Evolution API!` : `תגובת Evolution: ${JSON.stringify(data)}`)
      });
    } catch (error: any) {
      console.error("[EVOLUTION API] Create instance failed:", error);
      return res.status(500).json({
        success: false,
        error: "evolution_create_failed",
        message: error?.message || "נכשל בחיבור ל-Evolution API"
      });
    }
  });

  // Recreate / Rotate Instance Endpoint (Anti-Ban Measure)
  app.post("/api/evolution/recreate-instance", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.body?.botId || req.query?.botId || "").trim();
      if (!botId) {
        return res.status(400).json({ success: false, error: "missing_bot_id", message: "חסר מזהה בוט" });
      }

      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      
      const allAgents = readAgents();
      const targetIndex = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
      let currentCounter = 1;
      let oldInstanceName = "";

      if (targetIndex !== -1) {
        const config = allAgents[targetIndex].whatsappConfig || {};
        currentCounter = config.evolutionInstanceCounter || 1;
        oldInstanceName = config.evolutionInstanceName || getEvolutionInstanceName(botId, req.user?.email, currentCounter);
      } else {
        oldInstanceName = getEvolutionInstanceName(botId, req.user?.email, 1);
      }

      console.log(`[EVOLUTION API] Anti-Ban Rotation: Deleting old instance "${oldInstanceName}"...`);

      // 1. Delete old instance completely from Evolution API
      if (oldInstanceName) {
        await fetch(`${apiUrl}/instance/logout/${oldInstanceName}`, {
          method: "DELETE",
          headers: getEvolutionHeaders(globalKey)
        }).catch(() => null);

        await fetch(`${apiUrl}/instance/delete/${oldInstanceName}`, {
          method: "DELETE",
          headers: getEvolutionHeaders(globalKey)
        }).catch(() => null);
      }

      // 2. Increment instance counter for clean rotation
      const newCounter = currentCounter + 1;
      const newInstanceName = getEvolutionInstanceName(botId, req.user?.email, newCounter);
      const uniqueToken = `tok_${botId}_${Date.now()}`;
      const webhookUrl = `${req.protocol}://${req.get("host")}/api/webhooks/evolution`;

      console.log(`[EVOLUTION API] Anti-Ban Rotation: Creating clean instance "${newInstanceName}" (Counter: ${newCounter})`);

      // 3. Create fresh new instance
      const createResponse = await fetch(`${apiUrl}/instance/create`, {
        method: "POST",
        headers: getEvolutionHeaders(globalKey),
        body: JSON.stringify({
          instanceName: newInstanceName,
          token: uniqueToken,
          qrcode: true,
          integration: "WHATSAPP-BAILEYS",
          webhook: {
            url: webhookUrl,
            byEvents: false,
            base64: false,
            events: ["CONNECTION_UPDATE", "MESSAGES_UPSERT"]
          }
        })
      });

      const data: any = await createResponse.json().catch(() => ({}));

      // 4. Update agent configuration
      if (targetIndex !== -1) {
        const currentConfig = allAgents[targetIndex].whatsappConfig || {};
        allAgents[targetIndex].whatsappConfig = {
          ...currentConfig,
          evolutionInstanceName: newInstanceName,
          evolutionInstanceCounter: newCounter,
          evolutionToken: uniqueToken,
          evolutionApiUrl: apiUrl,
          evolutionGlobalKey: globalKey,
          connectionType: "unofficial_qr",
          updatedAt: new Date().toISOString()
        };
        saveAgents(allAgents);
      }

      let qrBase64 = data?.base64 || data?.qrcode?.base64 || data?.qrcode || null;
      let rawCode = data?.code || data?.qrcode?.code || data?.pairingCode || null;

      // If missing QR directly from create, request connect
      if (!qrBase64 && !rawCode) {
        const connRes = await fetch(`${apiUrl}/instance/connect/${newInstanceName}`, {
          method: "GET",
          headers: getEvolutionHeaders(globalKey)
        }).catch(() => null);
        const connData: any = connRes ? await connRes.json().catch(() => ({})) : {};
        qrBase64 = connData?.base64 || connData?.qrcode?.base64 || connData?.qrcode || null;
        rawCode = connData?.code || connData?.qrcode?.code || connData?.pairingCode || null;
      }

      let qrUrl = null;
      if (qrBase64) {
        qrUrl = qrBase64.startsWith("data:") ? qrBase64 : `data:image/png;base64,${qrBase64}`;
      } else if (rawCode) {
        qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(rawCode)}`;
      }

      return res.json({
        success: createResponse.ok || !!qrBase64 || !!rawCode,
        instanceName: newInstanceName,
        counter: newCounter,
        base64: qrBase64,
        rawCode,
        qrUrl,
        message: `אינסטנס נקי נוצר בהצלחה למניעת חסימה: ${newInstanceName}`
      });
    } catch (error: any) {
      console.error("[EVOLUTION API] Recreate instance failed:", error);
      return res.status(500).json({
        success: false,
        error: "recreate_failed",
        message: error?.message || "נכשל ביצירת אינסטנס נקי מחדש"
      });
    }
  });

  // 2. Fetch QR Code from Evolution API
  app.get("/api/evolution/connect-qr", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.query?.botId || "").trim();
      if (!botId) {
        return res.status(400).json({ success: false, error: "missing_bot_id", message: "חסר מזהה בוט" });
      }

      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      const instanceName = getEvolutionInstanceName(botId, req.user?.email);
      console.log(`[EVOLUTION API] Fetching QR for "${instanceName}" at ${apiUrl}`);

      // First attempt: Connect
      let response = await fetch(`${apiUrl}/instance/connect/${instanceName}`, {
        method: "GET",
        headers: getEvolutionHeaders(globalKey)
      }).catch(() => null);

      let data: any = response ? await response.json().catch(() => ({})) : {};

      if (response?.status === 401 || data?.message === "Unauthorized") {
        return res.status(401).json({
          success: false,
          instanceName,
          error: "unauthorized",
          message: "שגיאת הרשאה (401 Unauthorized) מול שרת Evolution API. בדוק את מפתח ה-Global Key."
        });
      }

      let qrBase64 = data?.base64 || data?.qrcode?.base64 || data?.qrcode || null;
      let rawCode = data?.code || data?.qrcode?.code || data?.pairingCode || data?.qrcode?.pairingCode || null;

      // If instance does not exist or missing QR, try creating instance
      if (!qrBase64 && !rawCode) {
        console.log(`[EVOLUTION API] QR not found directly on connect, attempting instance create for "${instanceName}"`);
        const webhookUrl = `${req.protocol}://${req.get("host")}/api/webhooks/evolution`;
        const createRes = await fetch(`${apiUrl}/instance/create`, {
          method: "POST",
          headers: getEvolutionHeaders(globalKey),
          body: JSON.stringify({
            instanceName: instanceName,
            token: `tok_${botId}_${Date.now()}`,
            qrcode: true,
            integration: "WHATSAPP-BAILEYS",
            webhook: {
              url: webhookUrl,
              byEvents: false,
              base64: false,
              events: ["CONNECTION_UPDATE", "MESSAGES_UPSERT"]
            }
          })
        }).catch(() => null);

        const createData: any = createRes ? await createRes.json().catch(() => ({})) : {};
        console.log(`[EVOLUTION API] Create response:`, createData);

        qrBase64 = createData?.base64 || createData?.qrcode?.base64 || createData?.qrcode || null;
        rawCode = createData?.code || createData?.qrcode?.code || createData?.pairingCode || null;

        // Try connect once more
        if (!qrBase64 && !rawCode) {
          response = await fetch(`${apiUrl}/instance/connect/${instanceName}`, {
            method: "GET",
            headers: getEvolutionHeaders(globalKey)
          }).catch(() => null);
          data = response ? await response.json().catch(() => ({})) : {};
          qrBase64 = data?.base64 || data?.qrcode?.base64 || data?.qrcode || null;
          rawCode = data?.code || data?.qrcode?.code || data?.pairingCode || null;
        }
      }

      let qrUrl = null;
      if (qrBase64) {
        qrUrl = qrBase64.startsWith("data:") ? qrBase64 : `data:image/png;base64,${qrBase64}`;
      } else if (rawCode) {
        qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(rawCode)}`;
      }

      return res.json({
        success: true,
        instanceName,
        userEmail: req.user?.email || "N/A",
        base64: qrBase64,
        rawCode,
        qrUrl,
        pairingCode: data?.pairingCode || null,
        raw: data
      });
    } catch (error: any) {
      console.error("[EVOLUTION API] Fetch QR failed:", error);
      return res.status(500).json({
        success: false,
        error: "evolution_qr_failed",
        message: error?.message || "נכשל בשליפת קוד QR מ-Evolution API"
      });
    }
  });

  // 3. Get Connection State
  app.get("/api/evolution/connection-state", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.query?.botId || "").trim();
      if (!botId) {
        return res.status(400).json({ success: false, error: "missing_bot_id", message: "חסר מזהה בוט" });
      }

      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      const instanceName = getEvolutionInstanceName(botId, req.user?.email);
      const response = await fetch(`${apiUrl}/instance/connectionState/${instanceName}`, {
        method: "GET",
        headers: getEvolutionHeaders(globalKey)
      }).catch(() => null);

      const data: any = response ? await response.json().catch(() => ({})) : {};
      const state = data?.instance?.state || data?.state || "connecting";

      // If state is "open", mark agent as Connected
      if (state === "open") {
        const allAgents = readAgents();
        const targetIndex = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
        if (targetIndex !== -1) {
          const currentConfig = allAgents[targetIndex].whatsappConfig || {};
          allAgents[targetIndex].whatsappConfig = {
            ...currentConfig,
            status: "Connected",
            connectionType: "unofficial_qr",
            evolutionInstanceName: instanceName,
            updatedAt: new Date().toISOString()
          };
          saveAgents(allAgents);
        }
      }

      return res.json({
        success: true,
        instanceName,
        userEmail: req.user?.email || "N/A",
        state,
        isConnected: state === "open",
        raw: data
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        error: "evolution_state_failed",
        message: error?.message || "נכשל בבדיקת סטטוס חיבור"
      });
    }
  });

  // 4. Debug Evolution API Connection & Key Auth
  app.get("/api/evolution/debug", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.query?.botId || "").trim();
      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      const instanceName = getEvolutionInstanceName(botId || "test", req.user?.email);

      const tests: any[] = [];

      // Test 1: Root GET
      try {
        const r1 = await fetch(`${apiUrl}/`, {
          headers: getEvolutionHeaders(globalKey)
        });
        const t1Data = await r1.json().catch(() => r1.statusText);
        tests.push({ name: "1. GET / (Root)", status: r1.status, ok: r1.ok, data: t1Data });
      } catch (e: any) {
        tests.push({ name: "1. GET / (Root)", error: e.message });
      }

      // Test 2: fetchInstances with apikey header
      try {
        const r2 = await fetch(`${apiUrl}/instance/fetchInstances`, {
          headers: { "apikey": globalKey, "Content-Type": "application/json" }
        });
        const t2Data = await r2.json().catch(() => r2.statusText);
        tests.push({ name: "2. GET /instance/fetchInstances (Header apikey)", status: r2.status, ok: r2.ok, data: t2Data });
      } catch (e: any) {
        tests.push({ name: "2. GET /instance/fetchInstances (Header apikey)", error: e.message });
      }

      // Test 3: fetchInstances with apiKey header
      try {
        const r3 = await fetch(`${apiUrl}/instance/fetchInstances`, {
          headers: { "apiKey": globalKey, "Content-Type": "application/json" }
        });
        const t3Data = await r3.json().catch(() => r3.statusText);
        tests.push({ name: "3. GET /instance/fetchInstances (Header apiKey)", status: r3.status, ok: r3.ok, data: t3Data });
      } catch (e: any) {
        tests.push({ name: "3. GET /instance/fetchInstances (Header apiKey)", error: e.message });
      }

      // Test 4: fetchInstances with Bearer token
      try {
        const r4 = await fetch(`${apiUrl}/instance/fetchInstances`, {
          headers: { "Authorization": `Bearer ${globalKey}`, "Content-Type": "application/json" }
        });
        const t4Data = await r4.json().catch(() => r4.statusText);
        tests.push({ name: "4. GET /instance/fetchInstances (Header Authorization Bearer)", status: r4.status, ok: r4.ok, data: t4Data });
      } catch (e: any) {
        tests.push({ name: "4. GET /instance/fetchInstances (Header Authorization Bearer)", error: e.message });
      }

      // Test 5: fetchInstances with query string
      try {
        const r5 = await fetch(`${apiUrl}/instance/fetchInstances?apikey=${encodeURIComponent(globalKey)}`);
        const t5Data = await r5.json().catch(() => r5.statusText);
        tests.push({ name: "5. GET /instance/fetchInstances (Query ?apikey=)", status: r5.status, ok: r5.ok, data: t5Data });
      } catch (e: any) {
        tests.push({ name: "5. GET /instance/fetchInstances (Query ?apikey=)", error: e.message });
      }

      // Test 6: POST /instance/create with test instance
      try {
        const r6 = await fetch(`${apiUrl}/instance/create`, {
          method: "POST",
          headers: getEvolutionHeaders(globalKey),
          body: JSON.stringify({
            instanceName: instanceName,
            qrcode: true,
            integration: "WHATSAPP-BAILEYS"
          })
        });
        const t6Data = await r6.json().catch(() => r6.statusText);
        tests.push({ name: `6. POST /instance/create (${instanceName})`, status: r6.status, ok: r6.ok, data: t6Data });
      } catch (e: any) {
        tests.push({ name: `6. POST /instance/create (${instanceName})`, error: e.message });
      }

      return res.json({
        success: true,
        apiUrl,
        globalKey,
        globalKeyLength: globalKey.length,
        instanceName,
        userEmail: req.user?.email || "N/A",
        tests
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        error: error?.message
      });
    }
  });

  // 4. Logout / Delete Instance in Evolution
  app.post("/api/evolution/logout", requireAuth, async (req: any, res: any) => {
    try {
      const botId = (req.body?.botId || "").trim();
      const { apiUrl, globalKey } = getEvolutionConfig(req, botId);
      const instanceName = getEvolutionInstanceName(botId, req.user?.email);

      await fetch(`${apiUrl}/instance/logout/${instanceName}`, {
        method: "DELETE",
        headers: getEvolutionHeaders(globalKey)
      }).catch(() => {});

      const allAgents = readAgents();
      const targetIndex = allAgents.findIndex((a: any) => a.botId === botId || a.id === botId);
      if (targetIndex !== -1) {
        const currentConfig = allAgents[targetIndex].whatsappConfig || {};
        allAgents[targetIndex].whatsappConfig = {
          ...currentConfig,
          status: "Not Connected",
          updatedAt: new Date().toISOString()
        };
        saveAgents(allAgents);
      }

      return res.json({ success: true, message: "התנתקת בהצלחה מ-Evolution API" });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: "logout_failed", message: err?.message });
    }
  });

  // 5. Webhook Listener for Evolution CONNECTION_UPDATE
  app.post("/api/webhooks/evolution", (req: any, res: any) => {
    try {
      const body = req.body || {};
      console.log("[EVOLUTION WEBHOOK] Event received:", JSON.stringify(body));

      const event = body.event || body.type;
      const instance = body.instance;
      const state = body.data?.state || body.data?.connection;

      if ((event === "connection.update" || event === "CONNECTION_UPDATE") && instance && state === "open") {
        console.log(`[EVOLUTION WEBHOOK] Instance "${instance}" is now OPEN (Connected)! Updating agent status...`);
        const allAgents = readAgents();

        // Match botId from instance name "client_<botId>"
        const matchedIndex = allAgents.findIndex((a: any) => {
          const instName = getEvolutionInstanceName(a.botId || a.id);
          return instName === instance || a.botId === instance;
        });

        if (matchedIndex !== -1) {
          const currentConfig = allAgents[matchedIndex].whatsappConfig || {};
          allAgents[matchedIndex].whatsappConfig = {
            ...currentConfig,
            status: "Connected",
            connectionType: "unofficial_qr",
            evolutionInstanceName: instance,
            updatedAt: new Date().toISOString()
          };
          saveAgents(allAgents);
          console.log(`[EVOLUTION WEBHOOK] Agent "${allAgents[matchedIndex].botId}" status set to Connected!`);
        }
      }

      return res.json({ status: "received" });
    } catch (err: any) {
      console.error("[EVOLUTION WEBHOOK] Error handling event:", err);
      return res.status(200).json({ status: "error", error: err?.message });
    }
  });

  // ---------------- CHATS / CONVERSATIONS API ROUTES ----------------

  function parseSessionIdInfo(sId: string, knownBotIds: string[] = []) {
    if (!sId) return { phone: "", botId: "", customerName: "" };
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
  }

  // Robust function to return raw stringified JSON or plain text for client parsing
  function cleanContent(rawContent: any): string {
    if (!rawContent) return "";
    
    // If it is an object or array, serialize it to JSON string for frontend client parsing
    if (typeof rawContent === "object") {
      try {
        return JSON.stringify(rawContent);
      } catch (e) {
        return String(rawContent);
      }
    }

    if (typeof rawContent === "string") {
      let trimmed = rawContent.trim();
      if (trimmed.includes("```")) {
        const m = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
        if (m) trimmed = m[1].trim();
        else trimmed = trimmed.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
      }

      const firstBrace = trimmed.indexOf("{");
      const firstBracket = trimmed.indexOf("[");
      let start = -1;
      if (firstBrace !== -1 && firstBracket !== -1) start = Math.min(firstBrace, firstBracket);
      else if (firstBrace !== -1) start = firstBrace;
      else if (firstBracket !== -1) start = firstBracket;

      if (start !== -1) {
        const lastBrace = trimmed.lastIndexOf("}");
        const lastBracket = trimmed.lastIndexOf("]");
        const end = Math.max(lastBrace, lastBracket);
        if (end > start) {
          const extracted = trimmed.substring(start, end + 1);
          try {
            const parsed = JSON.parse(extracted);
            return JSON.stringify(parsed);
          } catch (e1) {
            try {
              const sanitized = extracted.replace(/"(?:[^"\\]|\\.)*"/g, (match) => {
                return match.replace(/\r\n/g, "\\n").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
              });
              const parsed = JSON.parse(sanitized);
              return JSON.stringify(parsed);
            } catch (e2) {}
          }
        }
      }
      return rawContent;
    }

    return String(rawContent);
  }

  // n8n's chat memory (table chat_history) read directly, instead of through n8n's chats webhook,
  // which ran only: SELECT * FROM chat_history WHERE session_id LIKE '%<botId>%' ORDER BY id.
  // Connection: DATABASE_URL (same name as in all the other apps). If chat_history isn't in that
  // database (BotApp's is "botapp"), the other databases on the same server are searched for it
  // with the same login, once. A connection that failed is tried again; if that fails too, the last rows
  // this instance read are used. n8n's webhook isn't asked any more (Haim, 2026-12-27: n8n is being
  // switched off — the table stays in Postgres). null = never could read it.
  let chatHistoryPool: pg.Pool | null = null;
  let chatHistoryUnavailableUntil = 0;
  const lastChatHistory = new Map<string, any[]>();
  const hasChatHistory = async (pool: pg.Pool) =>
    (await pool.query("SELECT to_regclass('chat_history') IS NOT NULL AS ok")).rows[0]?.ok === true;
  async function openChatHistoryPool(url: string): Promise<pg.Pool> {
    const open = (u: string) => {
      const pool = new pg.Pool({ connectionString: u, max: 2, connectionTimeoutMillis: 6000 });
      pool.on("error", (e) => console.warn("[CHAT_HISTORY] pool error:", e?.message || e));
      return pool;
    };
    const first = open(url);
    try {
      if (await hasChatHistory(first)) return first;
    } catch (e) {
      first.end().catch(() => {});
      throw e;
    }
    const { rows } = await first.query(
      "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname <> current_database() ORDER BY datname"
    );
    for (const { datname } of rows) {
      const u = new URL(url);
      u.pathname = "/" + encodeURIComponent(datname);
      const other = open(u.toString());
      try {
        if (await hasChatHistory(other)) {
          console.log(`[CHAT_HISTORY] chat_history found in database "${datname}"`);
          await first.end().catch(() => {});
          return other;
        }
      } catch { /* no access to that database */ }
      await other.end().catch(() => {});
    }
    await first.end().catch(() => {});
    throw new Error("no chat_history table in any database on the DATABASE_URL server");
  }
  async function readChatHistoryRows(botId: string): Promise<any[] | null> {
    const url = process.env.DATABASE_URL;
    if (!url || !botId) return null;
    const pattern = "%" + botId.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    for (let attempt = 1; attempt <= 2 && Date.now() >= chatHistoryUnavailableUntil; attempt++) {
      try {
        // An opened pool is kept after a failure (it reconnects by itself): finding the table again
        // means a connection to every database on the server
        if (!chatHistoryPool) chatHistoryPool = await openChatHistoryPool(url);
        const { rows } = await chatHistoryPool.query(
          "SELECT * FROM chat_history WHERE session_id LIKE $1 ORDER BY id ASC",
          [pattern]
        );
        console.log(`[CHAT_HISTORY] ${rows.length} rows from Postgres for botId "${botId}"`);
        lastChatHistory.set(botId, rows);
        return rows;
      } catch (e: any) {
        console.warn(`[CHAT_HISTORY] read failed (attempt ${attempt}):`, e?.message || e);
        if (attempt === 2) chatHistoryUnavailableUntil = Date.now() + 20_000;
      }
    }
    return lastChatHistory.get(botId) || null;
  }

  // The bot's conversations as n8n keeps them (its chat memory), normalized to the chat format
  // (used by /api/chats and by the CRM's campaign conversations, /api/crm/bot-chats). ok = the table was read.
  async function fetchLiveChats(botId: string): Promise<{ ok: boolean; chats: any[] }> {
    let liveChats: any[] = [];
    let fetchSuccess = false;
    // n8n's chat memory straight from its Postgres (the same query its chats webhook ran)
    const rawData: any = await readChatHistoryRows(botId);

    if (rawData) {
      try {
        // Extract the list of records. N8N might return a flat array, or wrap it in { data: [...] }, etc.
        let records = [];
        if (Array.isArray(rawData)) {
          records = rawData;
        } else if (rawData && Array.isArray(rawData.data)) {
          records = rawData.data;
        } else if (rawData && typeof rawData === "object") {
          // Try to find any array inside the object
          const arrayKey = Object.keys(rawData).find(key => Array.isArray(rawData[key]));
          if (arrayKey) {
            records = rawData[arrayKey];
          } else if (rawData.chats && Array.isArray(rawData.chats)) {
            records = rawData.chats;
          } else if (rawData.rows && Array.isArray(rawData.rows)) {
            records = rawData.rows;
          } else {
            // If it's a single object, wrap in an array
            records = [rawData];
          }
        }

        // Map and normalize records to our standard chat message format
        liveChats = records.map((item: any, idx: number) => {
          if (!item) return null;
          const sId = item.session_id || item.sessionId || item.SessionId || "";
          
          // Parse phone, botId and customerName from sessionId if needed
          let itemPhone = item.phone || item.userPhone || item.user_phone || item.sender_phone || item.wa_id || item.from || "";
          let itemBotId = item.botId || item.bot_id || "";
          let itemName = item.userName || item.name || item.sender_name || item.pushName || item.pushname || item.profile_name || item.customer_name || "";

          if (sId) {
            const allAgentsList = readAgents();
            const sInfo = parseSessionIdInfo(sId, [String(botId || ""), ...allAgentsList.map(a => a.botId), "bot_generic_252"]);
            if (!itemPhone && sInfo.phone) itemPhone = sInfo.phone;
            if (!itemBotId && sInfo.botId) itemBotId = sInfo.botId;
            if (!itemName && sInfo.customerName) itemName = sInfo.customerName;
          }

          // Parse message contents (can be JSON string or parsed object)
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
            // Try fallback fields directly on item
            const contentVal = item.content || item.text || item.message_text || "";
            const typeVal = item.type || item.message_type || item.sender || "human";
            finalType = String(typeVal).toLowerCase() === "ai" ? "ai" : "human";
            finalContent = cleanContent(contentVal);
          }

          return {
            id: item.id || `n8n_${idx}_${Date.now().toString(36)}`,
            sessionId: sId,
            botId: itemBotId || botId,
            phone: itemPhone,
            name: itemName,
            userName: itemName,
            userPhone: itemPhone,
            message: {
              type: finalType,
              content: finalContent
            },
            timestamp: item.created_at || item.timestamp || item.time || new Date().toISOString(),
            // false = n8n gave no time and "now" stands in for it (the CRM skips those)
            timestampKnown: !!(item.created_at || item.timestamp || item.time)
          };
        }).filter(Boolean);

        fetchSuccess = true;
        console.log(`[SERVER] Successfully parsed ${liveChats.length} live chat messages`);
      } catch (parseErr: any) {
        console.error("[SERVER] Error parsing N8N payload response:", parseErr);
      }
    } else {
      console.warn(`[SERVER] chat_history could not be read for botId "${botId}"`);
    }
    return { ok: fetchSuccess, chats: liveChats };
  }

  // The text a person reads from a stored chat message: the bot's answer is JSON ({ reply, options,
  // action, summary }); the customer's may be JSON or "Name: …" / "chatInput: …" lines (the same
  // shapes parseChatMessageContent in src/App.tsx shows).
  function readableChatText(content: string, type: "human" | "ai"): string {
    const raw = String(content || "").trim();
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { /* plain text */ }
    if (parsed && typeof parsed === "object" && typeof parsed.output === "string") {
      try { parsed = { ...parsed, ...JSON.parse(cleanContent(parsed.output)) }; } catch { /* keep */ }
    }
    if (type === "ai") {
      if (!parsed || typeof parsed !== "object") return raw;
      const options = (Array.isArray(parsed.options) ? parsed.options : [])
        .map((o: any) => (typeof o === "string" ? o : o?.title || o?.text || o?.label || ""))
        .filter(Boolean);
      const reply = String(parsed.reply || parsed.text || parsed.message || "").trim();
      return [reply, options.length ? options.map((o: string) => `• ${o}`).join("\n") : ""].filter(Boolean).join("\n") || raw;
    }
    const text = parsed && typeof parsed === "object"
      ? String(parsed.chatInput || parsed.chat_input || parsed.message || parsed.content || parsed.text || parsed.body || raw)
      : raw;
    return text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !/^(?:name|username|user_name|pushname|phone|userphone|user_phone|wa_id|from|שם|טלפון)[\s:\-=]/i.test(l))
      .map((l) => l.replace(/^(?:chatInput|chat_input|content|message|text|body)[\s:\-=]+/i, ""))
      .join("\n") || raw;
  }

  // POST /api/crm/bot-chats { phones: [last 9 digits], phoneNumberIds: [the business's Meta number ids] } — the bot's side of these customers'
  // conversations, for the CRM's campaign conversations and summary (Haim, 2026-10-21: the bot's
  // answers are here but n8n doesn't always report them to WhastAppSystem, so the CRM missed them).
  // Server-to-server: "x-crm-token" signed with SSO_SHARED_SECRET (typ 'bot-chats', the portal
  // business id); only that business's bots are read.
  app.post("/api/crm/bot-chats", async (req: any, res: any) => {
    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) return res.status(500).json({ error: "sso-not-configured" });
    let payload: any;
    try {
      payload = jwt.verify(String(req.headers["x-crm-token"] || ""), secret);
    } catch {
      return res.status(401).json({ error: "invalid-token" });
    }
    if (payload?.typ !== "bot-chats" || !payload?.portalTenantId) return res.status(401).json({ error: "invalid-token" });
    const tenant = String(payload.portalTenantId);
    const phones = new Set<string>(
      (Array.isArray(req.body?.phones) ? req.body.phones : []).map((p: any) => String(p).replace(/\D/g, "").slice(-9)).filter((p: string) => p.length === 9)
    );
    if (!phones.size) return res.json({ messages: [], bots: 0, answered: 0, records: 0, ofThesePhones: 0, withoutTime: 0 });
    // The business's bots: those on the business, or answering on its WhatsApp number (older agents
    // have no business on them — never "every agent without one", that's other businesses' too)
    const numberIds = new Set<string>((Array.isArray(req.body?.phoneNumberIds) ? req.body.phoneNumberIds : []).map((x: any) => String(x).trim()).filter(Boolean));
    const ids = new Set<string>(
      readAgents()
        .filter((a: any) => a?.botId && (String(a.tenantId ?? "") === tenant || numberIds.has(String(a.whatsappConfig?.phoneNumberId || "").trim())))
        .map((a: any) => String(a.botId))
    );
    // and the number → bot table n8n itself answers by (/api/whatsapp/n8n-credentials)
    for (const n of numberIds) {
      const mapped = await lookupBotIdByPhone(n).catch(() => null);
      if (mapped) ids.add(String(mapped));
    }
    const botIds = Array.from(ids);
    const messages: any[] = [];
    // why nothing may come back — shown in the CRM's conversation, since nobody can see this server's logs
    const diag = { bots: botIds.length, answered: 0, records: 0, ofThesePhones: 0, withoutTime: 0 };
    for (const botId of botIds) {
      const { ok, chats } = await fetchLiveChats(botId);
      if (ok) diag.answered++;
      diag.records += chats.length;
      for (const c of chats) {
        const phone = String(c.phone || "").replace(/\D/g, "").slice(-9);
        if (!phones.has(phone)) continue;
        diag.ofThesePhones++;
        if (!c.timestampKnown) { diag.withoutTime++; continue; }
        const at = Date.parse(c.timestamp);
        if (Number.isNaN(at)) continue;
        const type = c.message?.type === "ai" ? "ai" : "human";
        const text = readableChatText(String(c.message?.content || ""), type);
        if (!text) continue;
        // n8n's records may have no id (one is invented per read), so the id is the message itself
        const id = "botapp-" + crypto.createHash("sha1").update(`${botId}|${phone}|${at}|${type}|${text}`).digest("hex").slice(0, 20);
        messages.push({ id, phone, at: new Date(at).toISOString(), from: type === "ai" ? "bot" : "customer", text: text.slice(0, 2000) });
      }
    }
    // and the conversations the bot had here itself (botEngine.ts)
    for (const botId of botIds) {
      for (const c of await listConversations(botId, { phones9: Array.from(phones) }).catch(() => [])) {
        const phone = String(c.phone || "").replace(/\D/g, "").slice(-9);
        for (const m of c.messages) {
          const text = [m.text, ...(m.options || []).map((o) => `• ${o}`)].filter(Boolean).join("\n");
          if (!text) continue;
          messages.push({ id: `botapp-${m.id}`, phone, at: m.at, from: m.role === "bot" ? "bot" : "customer", text: text.slice(0, 2000) });
        }
      }
    }
    res.json({ messages, ...diag });
  });

  // Fetch chats matching filter
  app.get("/api/chats", requireAuth, async (req: any, res: any) => {
    // Only the chats of a bot the person may access (platform admins: any).
    if (!isSuper(req.user)) {
      const wantedBot = String(req.query?.botId || "").trim();
      const agent = readAgents().find((a: any) => a.botId === wantedBot || a.id === wantedBot);
      if (!wantedBot || !canAccessAgent(req.user, agent)) {
        return res.status(403).json({ success: false, message: "אין הרשאה לשיחות של בוט זה" });
      }
    }

    try {
      const { sessionId, botId, phone } = req.query;
      console.log(`[SERVER] GET /api/chats - requested botId: "${botId}", sessionId: "${sessionId}", phone: "${phone}"`);
      
      let liveChats: any[] = [];
      let fetchSuccess = false;

      // The records of n8n's chat_history table (see fetchLiveChats)
      if (botId) {
        ({ ok: fetchSuccess, chats: liveChats } = await fetchLiveChats(String(botId)));
      }

      // Fallback: Read from local chats.json if N8N failed or had no messages
      let finalChats = liveChats;
      if (!fetchSuccess || finalChats.length === 0) {
        console.log("[SERVER] Using local chats.json store as fallback/secondary storage");
        const localChats = readChats();
        
        // Merge or replace depending on whether we want to display both
        const localFiltered = localChats.filter((chat: any) => {
          if (sessionId && chat.sessionId !== sessionId) return false;
          if (botId && chat.botId !== botId) return false;
          if (phone && chat.phone !== phone) return false;
          return true;
        });

        // Combine them if there are any live chats, otherwise use local filtered
        if (finalChats.length === 0) {
          finalChats = localFiltered;
        }
      } else {
        // If we succeeded with live chats, we can filter them by sessionId/phone if requested
        if (sessionId) {
          finalChats = finalChats.filter((chat: any) => chat.sessionId === sessionId);
        }
        if (phone) {
          finalChats = finalChats.filter((chat: any) => chat.phone === phone);
        }
      }

      // The conversations the bot had here itself (botEngine.ts)
      if (botId) {
        const native = await nativeChatRecords(String(botId)).catch(() => []);
        finalChats = finalChats.concat(native.filter((c: any) => (!sessionId || c.sessionId === sessionId) && (!phone || c.phone === phone)));
      }

      // Sort chronologically
      finalChats.sort((a: any, b: any) => {
        const timeA = new Date(a.timestamp).getTime();
        const timeB = new Date(b.timestamp).getTime();
        return timeA - timeB;
      });

      return res.json({ success: true, data: finalChats, source: fetchSuccess ? "n8n_live" : "local_cache" });
    } catch (err: any) {
      console.error("[SERVER] Error getting chats:", err);
      return res.status(500).json({ success: false, message: "שגיאה באחזור השיחות מהשרת", error: err?.message });
    }
  });

  // Save new chats (accessible without browser auth, so n8n can easily post logs)
  app.post("/api/chats", (req: any, res: any) => {
    try {
      const payload = req.body;
      if (!payload) {
        return res.status(400).json({ success: false, message: "הבקשה ריקה" });
      }

      const chats = readChats();
      const nowStr = new Date().toISOString();

      const processItem = (item: any) => {
        // Handle variations of sessionId
        const sessionId = item.sessionId || item.session_id || item.SessionId || item.Session_ID || "";
        if (!sessionId) return null;

        // Parse phone and botId
        let phone = item.phone || item.userPhone || item.user_phone || item.sender_phone || item.wa_id || item.from || "";
        let botId = item.botId || item.bot_id || "";
        let name = item.userName || item.name || item.sender_name || item.pushName || item.pushname || item.profile_name || item.customer_name || "";

        if (sessionId) {
          const cleanS = String(sessionId).replace(/@(?:s\.whatsapp\.net|c\.us)/gi, "");
          if (!phone) {
            const parts = cleanS.split(/[_\-]/);
            for (const part of parts) {
              if (part.toLowerCase() === "web" || part.toLowerCase() === "whatsapp" || part.toLowerCase() === "wa") continue;
              if (/^(\+?972|0)?[57]\d{8}$/.test(part) || /^(\+?972|0)[23489]\d{7}$/.test(part) || (/^\d{9,14}$/.test(part) && !part.startsWith("170") && !part.startsWith("180"))) {
                phone = part;
                break;
              }
            }
          }
          if (!botId) {
            const firstUnderscore = sessionId.indexOf("_");
            botId = firstUnderscore !== -1 ? sessionId.substring(firstUnderscore + 1) : sessionId;
          }
        }

        // Handle variations of message content
        let msgType = "human";
        let msgContent = "";

        // Check if there is an explicit message object or fields
        const messageObj = item.message || item.msg || null;
        if (messageObj) {
          msgType = messageObj.type || messageObj.message_type || messageObj.sender || "human";
          msgContent = messageObj.content || messageObj.text || "";
        } else {
          msgType = item.type || item.message_type || item.sender || item.role || "human";
          msgContent = item.content || item.text || item.message || "";
        }

        // Standardize types to 'human' or 'ai'
        const lowerType = String(msgType).toLowerCase();
        let finalType: "human" | "ai" = "human";
        if (lowerType === "ai" || lowerType === "assistant" || lowerType === "bot" || lowerType === "agent") {
          finalType = "ai";
        }

        return {
          id: item.id || "msg_" + Math.random().toString(36).substring(2) + Date.now().toString(36),
          sessionId,
          botId,
          phone,
          name,
          userName: name,
          userPhone: phone,
          message: {
            type: finalType,
            content: typeof msgContent === "object" ? JSON.stringify(msgContent) : msgContent
          },
          timestamp: item.timestamp || item.created_at || nowStr
        };
      };

      let addedCount = 0;
      if (Array.isArray(payload)) {
        for (const item of payload) {
          const processed = processItem(item);
          if (processed) {
            chats.push(processed);
            addedCount++;
          }
        }
      } else {
        const processed = processItem(payload);
        if (processed) {
          chats.push(processed);
          addedCount++;
        }
      }

      if (addedCount > 0) {
        // Enforce max storage limit to avoid large files (keep last 5000 messages)
        if (chats.length > 5000) {
          chats.splice(0, chats.length - 5000);
        }
        saveChats(chats);
        return res.json({ success: true, message: `שמרו ${addedCount} הודעות בהצלחה` });
      } else {
        return res.status(400).json({ 
          success: false, 
          message: "מבנה נתונים לא תקין. חובה לשלוח session_id או sessionId יחד עם פרטי ההודעה" 
        });
      }
    } catch (err: any) {
      console.error("[SERVER] Error saving chats:", err);
      return res.status(500).json({ success: false, message: "שגיאה פנימית בשמירת השיחה", error: err?.message });
    }
  });

  // Delete/Clear chats for testing
  app.delete("/api/chats", requireAuth, (req: any, res: any) => {
    try {
      const { sessionId, botId } = req.query;
      if (!sessionId && !botId) {
        return res.status(400).json({ success: false, message: "חובה לציין sessionId או botId למחיקה" });
      }

      let chats = readChats();
      const initialCount = chats.length;

      // Anyone but a platform admin can only delete chats that belong to their own bots.
      const myBotIds = new Set(
        readAgents().filter((a: any) => canAccessAgent(req.user, a)).map((a: any) => String(a.botId))
      );

      chats = chats.filter((chat: any) => {
        if (!isSuper(req.user) && !myBotIds.has(String(chat.botId))) return true;
        if (sessionId) {
          const reqSid = String(sessionId).trim();
          const chatSid = String(chat.sessionId || chat.session_id || "").trim();
          const reqPhone = reqSid.split("_")[0];
          const chatPhone = chatSid.split("_")[0] || String(chat.phone || "").trim();
          
          if (chatSid === reqSid) return false;
          if (reqPhone && chatPhone && reqPhone === chatPhone) return false;
          if (reqPhone && chatSid.startsWith(reqPhone)) return false;
        }
        if (botId && String(chat.botId) === String(botId)) return false;
        return true;
      });

      saveChats(chats);
      const deletedCount = initialCount - chats.length;

      return res.json({ success: true, message: `נמחקו ${deletedCount} הודעות` });
    } catch (err: any) {
      console.error("[SERVER] Error clearing chats:", err);
      return res.status(500).json({ success: false, message: "שגיאה במחיקת השיחות", error: err?.message });
    }
  });

  // ---- n8n agent sync ----
  const N8N_SYNC_URL = "https://n8n.srv1239769.hstgr.cloud/webhook/be853a5a-7092-4d75-88e8-d846e604e661";

  // Everything still answered by n8n is logged with this one tag, so it's visible when n8n can be
  // switched off: no "[N8N]" lines for a few days = nothing needs it.
  const noteN8n = (what: string, why: string) => console.log(`[N8N] ${what} → n8n: ${why}`);

  // POSTs an agent's sync payload to n8n (payload.webhookUrl or the default), with ?botId= and a
  // fallback between the /webhook/ and /webhook-test/ URLs on 404.
  async function postSyncToN8n(payload: any): Promise<Response> {
    let webhookUrl = payload.webhookUrl || N8N_SYNC_URL;

    // Add botId as parameter as requested
    const botId = payload.botId || "";
    if (botId) {
      const hasQuery = webhookUrl.includes("?");
      webhookUrl += `${hasQuery ? "&" : "?"}botId=${encodeURIComponent(botId)}`;
    }

    console.log("[SERVER] Syncing agent configuration to n8n webhook:", webhookUrl);

    const send = (url: string) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "application/json, text/plain, */*",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });

    let response = await send(webhookUrl);
    if (!response.ok && response.status === 404) {
      let altUrl = "";
      if (webhookUrl.includes("/webhook-test/")) {
        altUrl = webhookUrl.replace("/webhook-test/", "/webhook/");
      } else if (webhookUrl.includes("/webhook/")) {
        altUrl = webhookUrl.replace("/webhook/", "/webhook-test/");
      }
      if (altUrl) {
        console.log(`[SERVER] Primary webhook returned 404. Fallback attempt to alternate URL: ${altUrl}`);
        const altRes = await send(altUrl);
        if (altRes.ok) {
          response = altRes;
        }
      }
    }
    return response;
  }

  // The portal business an agent belongs to. Agents created through the portal carry it; the
  // original optics bot (created before the portal) is the portal's original business.
  const agentTenant = (agent: any): string | null =>
    agent?.tenantId != null
      ? String(agent.tenantId)
      : agent?.id === "agent_bot_generic_252" || agent?.botId === "bot_generic_252"
        ? ORIGINAL_TENANT
        : null;

  const findAgentByBotId = (botId: string) =>
    botId ? readAgents().find((a: any) => a.botId === botId || a.id === botId) : undefined;

  // ---- The bot answering here instead of n8n (botEngine.ts) ----
  // Started with the website widget (Haim, 2026-10-23); its data — Q&A, booking hours, lessons,
  // notes for the staff, conversations — is in its own tables (botStore.ts).

  // The agent's prompt as the bot gets it: what was last sent to n8n (or the screen's prompt), with
  // the portal's current frames
  async function brainTextFor(agent: any): Promise<string> {
    // The prompt as saved on the agent first: the last n8n sync's copy is only a fallback. It used to
    // come first, so a change saved without a successful sync never reached the bot (Haim, 2026-10-26:
    // "כשאני מעדכן את הבוט החכם זה לא נשמר" — the old phone number kept coming back).
    const p = agent?.n8nSync?.payload || {};
    const text = String(agent?.businessPrompt || p.Prompt || p.prompt || p.businessPrompt || "");
    const tenant = agentTenant(agent);
    const topic = tenant ? await siteFramesTopic(tenant).catch(() => null) : null;
    return topic === null ? text : withFramesTopic(text, topic);
  }

  // The CRM, for the business's bot (POST /api/bot/tools, x-bot-token). null = no business / no secret
  function crmFor(agent: any): CrmCaller | null {
    return crmForTenant(agentTenant(agent));
  }
  // The CRM's bot tools as a portal business (also a branch that has no bot of its own — branchFor)
  function crmForTenant(tenant: any): CrmCaller | null {
    const secret = process.env.SSO_SHARED_SECRET;
    if (!tenant || !secret) return null;
    return async (body) => {
      const token = jwt.sign({ typ: "bot-tools", portalTenantId: Number(tenant) || tenant }, secret, { expiresIn: "2m" });
      const r = await fetch(`${CRM_URL}/api/bot/tools`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bot-token": token },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data?.error || `CRM ${r.status}`);
      return data;
    };
  }

  // The web chat in WhastAppSystem's Messages (and its handoff / unhappy alerts), the way n8n reported
  // it: { type: 'web_bot_message' } to its webhook. The optics (portal business 1) needs no header;
  // another business is called with its signed session, like the CRM does.
  const WA_SYSTEM_URL = (process.env.WHATSAPP_SYSTEM_URL || "https://whatsapp.smartesek.com").replace(/\/$/, "");
  // decided: this bot says itself whether a person is needed — WhastAppSystem then alerts the staff only
  // on handoff (a note_for_staff "handoff" in this turn), never because a reply contains "נבדוק" / "נציג"
  async function reportToWsys(agent: any, body: Record<string, unknown>) {
    const tenant = agentTenant(agent);
    const secret = process.env.SSO_SHARED_SECRET;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (tenant && tenant !== ORIGINAL_TENANT) {
      if (!secret) return;
      headers["x-wa-session"] = jwt.sign({ tenantId: String(tenant), email: "botapp@smartesek.com", role: "crm", typ: "wa_session" }, secret, { expiresIn: "2m" });
    }
    try {
      await fetch(`${WA_SYSTEM_URL}/api/webhook`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    } catch (e: any) {
      console.warn(`[BOT] reporting the ${body.type} to WhastAppSystem failed:`, e?.message);
    }
  }
  // Messenger goes the same way, as n8n reported it (session "messenger:<PSID>", platform messenger)
  // `at` = when the message was really written (WhastAppSystem orders the chat by it); `phone` = the
  // visitor's, once known, so the CRM's lead tab finds the website chat (Haim, 2026-11-13)
  async function reportWebChat(agent: any, sessionId: string, name: string, direction: "incoming" | "outgoing", text: string, handoffNote?: string, platform?: string, extra: { at?: string; phone?: string } = {}) {
    await reportToWsys(agent, {
      type: "web_bot_message", session_id: sessionId, direction, text, name, ...(platform ? { platform } : {}),
      at: extra.at || new Date().toISOString(), ...(extra.phone ? { phone: extra.phone } : {}),
      decided: true, ...(direction === "outgoing" && handoffNote ? { handoff: true, handoffNote } : {}),
    });
  }

  // A note for the staff also goes on the customer's lead in the CRM (when the phone is known)
  const NOTE_TITLES: Record<string, string> = { handoff: "🙋 נועם (הבוט): לחזור ללקוח", bug: "🐞 תקלה בבוט נועם — לטיפול", lesson: "🧠 נועם (הבוט) למד" };
  const noteToCrm = (agent: any) => async (note: BotNote) => {
    const crm = crmFor(agent);
    if (!crm || !note.phone || note.kind === "lesson") return;
    await crm({ action: "note", via: note.channel, phone: note.phone, title: NOTE_TITLES[note.kind], text: note.text, important: true });
  };

  const findAgentById = (agentId: string) => readAgents().find((a: any) => a.id === agentId);
  const ownAgentOr403 = (req: any, res: any, agentId: string) => {
    const agent = findAgentById(String(agentId || ""));
    if (!agent || !canAccessAgent(req.user, agent)) {
      res.status(403).json({ success: false, message: "אין הרשאה לבוט זה" });
      return null;
    }
    return agent;
  };

  async function turnFor(agent: any, channel: Channel, body: any, deadline?: number) {
    const [brain, lessons, brainText, ai, network] = await Promise.all([
      getBrain(String(agent.id)),
      listLessons(String(agent.id)),
      brainTextFor(agent),
      geminiFor(agentTenant(agent) || undefined),
      channel === "fb_comment" ? null : networkFor(agent),
    ]);
    return runBotTurn(
      {
        agent,
        brain,
        lessons,
        brainText,
        channel,
        sessionId: String(body.sessionId || "").slice(0, 200),
        text: String(body.message || "").slice(0, 2000),
        buttonId: body.buttonId ? String(body.buttonId).slice(0, 200) : undefined,
        phone: body.userPhone || body.phone || undefined,
        name: body.userName || body.name || undefined,
        waContext: body.waContext,
        fbContext: body.fbContext,
        platform: body.platform,
        // only the staff's own routes set these (a website visitor's body must not)
        late: channel === "whatsapp" || channel === "test" ? body.late : undefined,
        resume: channel === "whatsapp" || channel === "test" ? body.resume : undefined,
      },
      { ai, crm: crmFor(agent), onNote: noteToCrm(agent), deadline, branch: branchFor(agent), branchBooking: branchFor(agent, true), network }
    );
  }

  // Another branch of the business's network, with its own bot's knowledge (Haim, 2026-11-30 — a customer asked the
  // אמירים bot about פרדס חנה and was told it only holds events; it's a full branch with its own bot, hours and
  // calendar link). The CRM lists the network's other branches; each one's bot is found by its portal business.
  // raw = the voice tools' view: { ok, name, brain, crm } of the branch (its booking hours and calendar), to book there
  // a portal card's opening hours ({ "0": "09:00-13:00", … } by weekday, Sunday = 0) as Hebrew lines
  function openingHoursText(hours: Record<string, string> | undefined): string {
    const days = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
    return Object.entries(hours || {})
      .filter(([, v]) => String(v || "").trim())
      .map(([k, v]) => `יום ${days[Number(k)] ?? k}: ${String(v).trim()}`)
      .join("\n");
  }
  // This branch and the network's others, from the CRM's list + the portal's branch cards — for networkSection.
  // 5-minute copy per business; when it can't be read, the last one. null = the business is in no network.
  const networks = new Map<string, { at: number; net: Network | null }>();
  async function networkFor(agent: any): Promise<Network | null> {
    const id = agentTenant(agent);
    const crm = crmFor(agent);
    if (!id || !crm) return null;
    const hit = networks.get(id);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.net;
    const read = async (): Promise<Network | null> => {
      const list: { name: string; portalTenantId: number | null }[] = (await crm({ action: "branches" }))?.branches || [];
      if (!list.length) return null;
      const one = async (portalId: any, fallback: string) => {
        const card = portalId ? await branchCard(portalId).catch(() => null) : null;
        return { name: card?.branchName || fallback, address: card?.address || undefined, hours: card?.examHours || {} };
      };
      const [own, ...others] = await Promise.all([one(id, String(agent.businessName || agent.name || "שלנו")), ...list.map((b) => one(b.portalTenantId, b.name))]);
      return { own, others };
    };
    try {
      const net = await Promise.race([read(), new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), 6000))]);
      networks.set(id, { at: Date.now(), net });
      return net;
    } catch (e: any) {
      console.warn("[network] reading the branches failed:", e?.message);
      networks.set(id, { at: Date.now() - 4 * 60_000, net: hit?.net ?? null }); // again in a minute
      return hit?.net ?? null;
    }
  }
  function branchFor(agent: any, raw = false): ((name: string) => Promise<any>) | undefined {
    const crm = crmFor(agent);
    if (!crm) return undefined;
    return async (name: string) => {
      const list: { name: string; portalTenantId: number | null }[] = (await crm({ action: "branches" }))?.branches || [];
      if (!list.length) return { ok: false, error: "העסק הזה לא חלק מרשת סניפים" };
      const hits = matchBranch(list.map((b) => b.name), name).map((i) => list[i]);
      if (!hits.length) {
        const own = (await networkFor(agent))?.own.name;
        if (own && matchBranch([own], name).length) return { ok: false, own: true, error: `${own} הוא הסניף שלנו — ענה לפי ההנחיות שלך, ולתורים get_available_slots` };
      }
      if (hits.length !== 1) return { ok: false, branches: list.map((b) => b.name), error: hits.length ? "כמה סניפים מתאימים — שאל את הלקוח איזה" : "לא נמצא סניף בשם הזה. אלה הסניפים האחרים שלנו (branches) — הצע את הקרוב ללקוח" };
      const b = hits[0];
      const found = b.portalTenantId ? await businessBot(String(b.portalTenantId)) : null;
      // A branch with no bot of its own (Haim, 2026-12-15 — שלומי is run by אמירים' team and answered by
      // אמירים' bots): this bot's knowledge with THAT branch's portal card (reception hours, booking link,
      // address) and that branch's CRM / calendar — so its customers are booked on its own calendar.
      if (!found && b.portalTenantId) {
        const card = await branchCard(b.portalTenantId).catch(() => null);
        const theirCrm = crmForTenant(String(b.portalTenantId));
        if (card?.hasHours && theirCrm) {
          const mine = await getBrain(String(agent.id));
          // אמירים' own special days (aid days, closures) aren't שלומי's — that branch runs on its card's hours
          const brain = {
            ...mine,
            events: [],
            booking: { ...mine.booking, enabled: true, hours: { ...card.examHours }, link: card.bookingLink || "", fromPortal: { url: branchCardUrl(b.portalTenantId), hasHours: true } },
          };
          if (raw) return { ok: true, name: b.name, brain, crm: theirCrm };
          return {
            ok: true,
            branch: b.name,
            address: card.address || undefined,
            phone: card.phone || undefined,
            waze: card.wazeUrl || undefined,
            booking_link: card.bookingLink || undefined,
            opening_hours: openingHoursText(card.hours) || undefined,
            hours_and_events: voiceHoursSection(brain),
            // 2026-12-16: a campaign announced "an aid day in שלומי" — it is open every Tuesday, as its card says
            note: `זה סניף פעיל ופתוח של הרשת, עם אותו צוות שלנו, בימים ובשעות כאן (מכרטיס הסניף בפורטל) — באופן קבוע, כל שבוע. "יום סיוע" / "יום פתוח" שפורסם בסניף הזה הוא יום הפתיחה הקבוע שלו: ענה שהסניף פתוח בימים ובשעות האלה והצע לקבוע. לעולם אל תגיד שאין שם ימי סיוע, שאין מועד מתוכנן או שהסניף סגור. ענה לפי הכתובת והשעות כאן (לא של הסניף שלנו). לקביעת תור שם — branch_free_slots ואז branch_book עם שם הסניף${card.bookingLink ? ", או הקישור (booking_link)" : ""}.`,
          };
        }
      }
      if (raw) {
        const otherCrm = found ? crmFor(found.agent) : null;
        if (!found || !otherCrm || found.brain?.booking?.enabled === false) return { ok: false, error: `אין לנו קביעת תורים אוטומטית בסניף ${b.name}` };
        return { ok: true, name: b.name, brain: found.brain, crm: otherCrm };
      }
      if (!found) return { ok: true, branch: b.name, note: "אין לסניף הזה בוט עם מידע ב-BotApp — אם הלקוח רוצה פרטים, העבר לסניף עם transfer_to_branch." };
      const { agent: other, brain } = found;
      const text = (await brainTextFor(other)).slice(0, 9000);
      const qa = (brain.qa || []).slice(0, 40).map((x: any) => `ש: ${x.q}\nת: ${x.a}`).join("\n");
      const link = String(brain.booking?.link || "").trim();
      return {
        ok: true,
        branch: b.name,
        booking_link: link || undefined,
        hours_and_events: voiceHoursSection(brain),
        qa: qa || undefined,
        knowledge: text,
        note: `זה סניף מלא. ענה לפי המידע כאן: כתובת, שעות, אירועים${link ? ", ואת הקישור לקביעת תור שם (booking_link)" : ""}. אל תשתמש בכתובת / שעות של הסניף שלנו.`,
      };
    };
  }

  // "לא פעיל" in the bots list stops the bot (2026-11-18): nobody answers, neither this bot nor
  // n8n, on the website, WhatsApp or Facebook. Only an explicit "Not Active" counts (an old agent
  // with no status keeps answering), and an active copy of the agent still answers.
  const isStopped = (a: any) => String(a?.status || "").trim() === "Not Active";
  // every agent carrying this bot id is "Not Active" (an unknown bot id isn't stopped)
  const botStopped = (botId: string) => {
    const all = botId ? readAgents().filter((x: any) => x.botId === botId || x.id === botId) : [];
    return all.length > 0 && all.every(isStopped);
  };

  // The agent the website widget's bot id belongs to, when it's set to answer here. Several agents
  // can carry the same bot id (copies of an agent), so the one that was turned on wins — not
  // simply the first in the list, which may be another copy with the switch off.
  async function nativeAgentFor(botId: string): Promise<any | null> {
    if (!botId) return null;
    for (const a of readAgents().filter((x: any) => (x.botId === botId || x.id === botId) && !isStopped(x))) {
      const brain = await getBrain(String(a.id)).catch(() => null);
      if (brain?.nativeWeb) return a;
    }
    return null;
  }

  // Every agent whose website switch is on, with the bot id the website must use for it
  async function listSwitchedOnAgents(): Promise<{ agentId: string; botId: string }[]> {
    const out: { agentId: string; botId: string }[] = [];
    for (const id of await switchedOnAgentIds()) {
      const a = readAgents().find((x: any) => x.id === id);
      out.push({ agentId: id, botId: a ? String(a.botId || "") : "(agent not found)" });
    }
    return out;
  }

  // GET /api/public/bot-engine?bot_id=… — the widget asks whether this bot is answered here. Never
  // cached, so the switch in the bot's screen takes effect on the next page load.
  app.get("/api/public/bot-engine", async (req: any, res: any) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    const botId = String(req.query.bot_id || req.query.botId || "").trim();
    const agent = await nativeAgentFor(botId);
    // ?debug=1: why — which agents carry this bot id and whether each one's switch is on, and where
    // the switch is stored (only ids, names and on/off — nothing private)
    if (req.query.debug) {
      const matches = await Promise.all(
        readAgents()
          .filter((a: any) => a.botId === botId || a.id === botId)
          .map(async (a: any) => {
            let nativeWeb: boolean | string = false;
            try {
              nativeWeb = (await getBrain(String(a.id))).nativeWeb;
            } catch (e: any) {
              nativeWeb = `error: ${e?.message || e}`;
            }
            const b = await getBrain(String(a.id)).catch(() => null);
            const booking = b ? { enabled: b.booking.enabled, days: Object.entries(b.booking.hours).filter(([, h]) => String(h).trim()).map(([d, h]) => `${d}:${h}`) } : null;
            return { agentId: a.id, name: a.businessName || a.name || "", status: a.status || "", nativeWeb, booking };
          })
      );
      // &number=<phone number id>: which business the portal gives the number to, per bot — written to
      // the server's log only (business ids, number ids, times; no keys), never in the answer
      const number = String(req.query.number || "").replace(/\D/g, "");
      if (number) {
        try {
          const on = new Set(await whatsappAgentIds());
          for (const a of readAgents()) {
            const t = agentTenant(a);
            const v = await vaultSecrets(t);
            console.log(`[WA route] ${a.id} business ${t ?? "none"} (saved ${a.tenantId ?? "none"}) ${a.status || "no status"} switch ${on.has(String(a.id)) ? "on" : "off"} · own number ${a.whatsappConfig?.phoneNumberId || "-"} · portal: ${Object.keys(v).length} values, number ${v.META_PHONE_NUMBER_ID || "-"} (${v.META_WA_DISPLAY_PHONE || "?"}) borrowed from ${v.META_WA_BORROWED_FROM || "-"} chosen ${v.META_WA_NUMBER_AT || "?"}`);
          }
          const r = await whatsappRoute(number, "");
          console.log(`[WA route] ${number} → ${r.agent?.id || "nobody"} (${r.mode})${r.lookupError ? ` ${r.lookupError}` : ""}`);
        } catch (e: any) {
          console.warn("[WA route] check failed:", e?.message || e);
        }
      }
      const switchedOn = await listSwitchedOnAgents().catch((e: any) => [`error: ${e?.message || e}`]);
      return res.json({ native: !!agent, stopped: botStopped(botId), botId, storage: storageMode(), matches, switchedOn });
    }
    // stopped: the widget hides itself (n8n mustn't answer either)
    if (botStopped(botId)) return res.json({ native: false, stopped: true });
    res.json({ native: !!agent, ...(agent ? { agentId: agent.id } : {}) });
  });

  const N8N_WEB_CHAT_URL = process.env.N8N_WEB_CHAT_URL || "https://n8n.srv1239769.hstgr.cloud/webhook/65325d34-0c9e-4cc3-8b7c-c03c47105b3a";

  // POST /api/public/chat { botId, sessionId, message, buttonId?, userName?, userPhone? } — the website
  // widget's messages, when the bot is set to answer here. → { reply, options, images, phone?, name? }
  app.post("/api/public/chat", async (req: any, res: any) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const body = req.body || {};
    if (!String(body.sessionId || "").trim() || !String(body.message || body.buttonId || "").trim()) {
      return res.status(400).json({ error: "sessionId and message are required" });
    }
    const chatBotId = String(body.botId || body.bot_id || "").trim();
    if (botStopped(chatBotId)) return res.status(409).json({ error: "this bot is not active", stopped: true });
    const agent = await nativeAgentFor(chatBotId);
    if (!agent) {
      // The website switch is off (or an unknown bot): n8n answers, through here — no page calls it itself
      noteN8n(`website chat of bot ${chatBotId || "?"}`, "the website switch is off");
      try {
        const r = await postJson(N8N_WEB_CHAT_URL, body, {}, 30000);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return res.json(await r.json());
      } catch (e: any) {
        console.error("[N8N] the website chat got no answer:", e?.message || e);
        return res.status(502).json({ error: "this bot is not answering" });
      }
    }
    const receivedAt = new Date().toISOString();
    try {
      const out = await turnFor(agent, "web", body);
      const sessionId = String(body.sessionId);
      const name = out.name || String(body.userName || "");
      const phone = out.phone || undefined;
      await Promise.all([
        reportWebChat(agent, sessionId, name, "incoming", String(body.message || ""), undefined, undefined, { at: receivedAt, phone }),
        reportWebChat(
          agent, sessionId, name, "outgoing", [out.reply, ...out.options.map((o) => `• ${o}`)].join("\n"),
          out.notes.filter((n) => n.kind === "handoff").map((n) => n.text).join(" · ") || undefined,
          undefined, { at: new Date().toISOString(), phone }
        ),
      ]);
      res.json({ reply: out.reply, options: out.options, images: out.images, phone: out.phone, name: out.name });
    } catch (e: any) {
      console.error("[BOT] web turn failed:", e);
      res.status(500).json({ reply: "מצטערים, חלה תקלה זמנית. נסו שוב בעוד רגע 🙏", options: [] });
    }
  });

  // ---- WhatsApp answered here instead of n8n (Haim, 2026-10-23) ----
  // The business's WABA is pointed here (BotApp's WhatsApp settings → Webhook = this address). Per
  // number: a bot whose "WhatsApp" switch is on is answered here — the payload is copied to
  // WhastAppSystem (inbox, blacklist, alerts — what n8n's "forward a copy" did) with a voice note's
  // transcript written in as its text, the bot answers through Meta, and the answer is reported
  // there as a bot_reply. Every other number goes on to n8n exactly as Meta sent it, so nothing
  // changes for a bot that wasn't switched.
  const N8N_WHATSAPP_URL = process.env.N8N_WHATSAPP_URL || "https://n8n.srv1239769.hstgr.cloud/webhook/whatsappopt";
  const WA_VERIFY_TOKENS = () =>
    new Set([process.env.WHATSAPP_VERIFY_TOKEN || "smartesek-botapp", ...readAgents().map((a: any) => String(a.whatsappConfig?.webhookVerifyToken || "")).filter(Boolean)]);

  app.get("/api/webhooks/whatsapp", (req: any, res: any) => {
    if (req.query["hub.mode"] === "subscribe" && WA_VERIFY_TOKENS().has(String(req.query["hub.verify_token"] || ""))) {
      return res.status(200).send(String(req.query["hub.challenge"] || ""));
    }
    res.status(403).send("Forbidden");
  });

  const postJson = (url: string, body: any, headers: Record<string, string> = {}, ms = 10000) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });

  // Other apps that get the events of their own numbers — Bonsai's purchase inquiries, whose suppliers
  // answer on WhatsApp (Haim, 2026-10-26). Each app says itself which numbers are its (GET
  // <app>/api/whatsapp/numbers, kept a minute: the number chosen for it in the portal plus the ones it
  // sent from lately) and gets the payload at <app>/api/whatsapp/webhook. The app answers which messages
  // were its own (a supplier answering an inquiry: outcome "matched" / "ambiguous") — the bot / n8n leave
  // those alone, everything else on the number they handle as before (the עסק חכם bot shares the number
  // with Bonsai's inquiries). WA_APP_FORWARD_KEY goes as X-Webhook-Key (the app's WHATSAPP_WEBHOOK_KEY).
  const WA_APP_FORWARDS = (process.env.WA_APP_FORWARD_URLS ?? "https://bonsai-stock-request.vercel.app")
    .split(",").map((u) => u.trim().replace(/\/$/, "")).filter(Boolean);
  const appKeyHeaders = (): Record<string, string> =>
    process.env.WA_APP_FORWARD_KEY ? { "X-Webhook-Key": process.env.WA_APP_FORWARD_KEY } : {};
  const appNumbers = new Map<string, { at: number; ids: Set<string> }>();
  async function numbersOfApp(app: string): Promise<Set<string>> {
    const hit = appNumbers.get(app);
    if (hit && Date.now() - hit.at < 60_000) return hit.ids;
    try {
      const r = await fetch(`${app}/api/whatsapp/numbers`, { headers: appKeyHeaders(), signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`answered ${r.status}`);
      const ids = new Set<string>(((await r.json())?.phoneNumberIds || []).map(String));
      appNumbers.set(app, { at: Date.now(), ids });
      return ids;
    } catch (e: any) {
      // keep the last known list; ask again in 15s
      console.warn(`[WA] reading ${app}'s numbers failed:`, e?.message);
      const ids = hit?.ids || new Set<string>();
      appNumbers.set(app, { at: Date.now() - 45_000, ids });
      return ids;
    }
  }
  // The ids of the messages an app took. A message the app never answered for (down, too slow) is the bot's.
  const APP_CLAIMS = ["matched", "ambiguous"];
  async function forwardToApps(payload: any, phoneNumberId: string): Promise<Set<string>> {
    const claimed = new Set<string>();
    if (!phoneNumberId) return claimed;
    await Promise.all(
      WA_APP_FORWARDS.map(async (app) => {
        if (!(await numbersOfApp(app)).has(phoneNumberId)) return;
        try {
          // a supplier's answer is saved and passed on before the app replies — give it time
          const r = await postJson(`${app}/api/whatsapp/webhook`, payload, appKeyHeaders(), 20000);
          if (!r.ok) return console.warn(`[WA] forward to ${app} answered ${r.status}`);
          for (const m of (await r.json().catch(() => ({})))?.messages || []) {
            if (m?.id && APP_CLAIMS.includes(m.outcome)) claimed.add(String(m.id));
          }
        } catch (e: any) {
          console.warn(`[WA] forward to ${app} failed:`, e?.message);
        }
      })
    );
    return claimed;
  }

  // One customer message → the bot's answer on WhatsApp. `copied` = the payload's copy to
  // WhastAppSystem: the replies are reported only after it (its handoff check looks for the
  // customer's message). Where the time went is kept for the bot's screen.
  // The customer always gets something (Haim, 2026-11-15: "typing…" and then nothing): a turn that
  // fails or runs past `deadline` (Vercel cuts the function at 60s) answers with an apology, and a
  // list Meta refuses goes again as plain text with the options as "•" lines.
  // A failure is also a staff alert on WhatsApp (Haim, 2026-11-15): reported to WhastAppSystem as a
  // handoff, with the reason in the note, so someone gets back to the customer.
  const WA_SORRY = "סליחה, נתקלתי בתקלה זמנית 🙏 העברתי את ההודעה שלך לצוות, ונחזור אליך בהקדם.";
  const WA_NOT_SENT = "⚠️ [הבוט לא הצליח לשלוח תשובה ללקוח]";
  // the bot's failure replies — "📨 לענות למי שלא קיבל תשובה" treats a customer who got only these as unanswered
  const WA_FAILURE_TEXTS = ["סליחה, נתקלתי בתקלה", "סליחה, לא הצלחתי לענות", "מצטערים, הבוט לא זמין", "⚠️ [הבוט"];
  const failureReason = (f: string) =>
    /quota|RESOURCE_EXHAUSTED|\b429\b|billing|credit|prepay/i.test(f)
      ? "נגמרו הקרדיטים / המכסה של Gemini (הבינה המלאכותית)"
      : /API key|PERMISSION_DENIED|\b40[13]\b/i.test(f)
        ? "בעיה במפתח של Gemini (הבינה המלאכותית)"
        : /timed out|no time left|too long/i.test(f)
          ? "הבינה המלאכותית לא ענתה בזמן"
          : /^Meta/.test(f)
            ? `וואטסאפ (Meta) סירב לשלוח: ${f.replace(/^Meta \([^)]*\):\s*/, "").slice(0, 120)}`
            : f.slice(0, 160);
  async function answerOnWhatsApp(
    agent: any, msg: IncomingWa, token: string, copied: Promise<unknown>, transcribeMs?: number, deadline?: number, late?: { since: string }, resume?: { note?: string }
  ): Promise<{ sent: number; failure: string }> {
    const phone = normalizeIsraeliPhone(msg.from) || msg.from;
    const turnStarted = Date.now();
    let out: Awaited<ReturnType<typeof turnFor>>;
    let failure = "";
    try {
      const turn = turnFor(agent, "whatsapp", {
        sessionId: `wa_${phone}`,
        message: msg.text,
        buttonId: msg.buttonId,
        userPhone: phone,
        userName: msg.name,
        waContext: { replyTo: msg.replyTo, templateButton: msg.templateButton, ad: msg.ad },
        late,
        resume,
      }, deadline);
      // the AI stops at the deadline by itself; this catches the rest (CRM, database) hanging
      const hardStop = deadline ? deadline + 5000 - Date.now() : 0;
      let timer: any;
      out = hardStop > 0
        ? await Promise.race([turn, new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("the turn took too long")), hardStop)))]).finally(() => clearTimeout(timer))
        : await turn;
      if (out.timing.error) {
        failure = `AI: ${out.timing.error}`;
        out = { ...out, reply: WA_SORRY, options: [], images: [] };
      }
    } catch (e: any) {
      failure = e?.message || String(e);
      console.error("[WA] the bot's turn failed — sending an apology:", failure);
      // the exam WAS booked before it failed: answer with it — no apology, no staff alert (2026-12-09)
      const done = bookedSince(`wa_${phone}`, turnStarted);
      if (done.length) {
        console.warn(`[WA] booked ${done.join(", ")} before the turn failed — answering with the booking:`, failure);
        failure = "";
        out = { ...bookingReply(done), notes: [], timing: { customer: 0, ai: [], tools: [], total: Date.now() - turnStarted } } as any;
      } else {
        out = { reply: WA_SORRY, options: [], images: [], notes: [], timing: { customer: 0, ai: [], tools: [], total: Date.now() - turnStarted } } as any;
      }
    }
    let handoffNote = out.notes.filter((n) => n.kind === "handoff").map((n) => n.text).join(" · ") || undefined;
    const ts = Date.now();
    const sent: { text: string; messageId?: string; imageUrl?: string }[] = [];
    for (const { payload, text } of answerToWhatsApp(msg.from, out)) {
      try {
        // a picture's link goes to WhastAppSystem too, so the chat shows the picture (Haim, 2026-12-20)
        sent.push({ text, messageId: await sendWhatsApp(msg.phoneNumberId, token, payload), ...(payload.type === "image" && payload.image?.link ? { imageUrl: String(payload.image.link) } : {}) });
      } catch (e: any) {
        console.error(`[WA] sending the bot's answer (${payload.type}) failed:`, e?.message);
        failure ||= `Meta (${payload.type}): ${e?.message || e}`;
        if (payload.type === "image") continue;
        // a refused list / long text → once more as plain text
        try {
          const body = text.slice(0, 4096);
          if (payload.type === "interactive" || body !== payload.text?.body) {
            sent.push({ text, messageId: await sendWhatsApp(msg.phoneNumberId, token, { messaging_product: "whatsapp", recipient_type: "individual", to: msg.from, type: "text", text: { body } }) });
          }
        } catch (e2: any) {
          console.error("[WA] sending the answer as plain text failed too:", e2?.message);
          failure = `${failure} · plain text: ${e2?.message || e2}`;
        }
      }
    }
    const sendMs = Date.now() - ts;
    await copied;
    const delivered = sent.length;
    if (failure) {
      handoffNote = `⚠️ הבוט לא הצליח לענות ללקוח — ${failureReason(failure)}. צריך לחזור אליו${delivered ? " (קיבל הודעת התנצלות)" : ""}.${handoffNote ? ` · ${handoffNote}` : ""}`;
      // nothing reached the customer: a line in the inbox anyway, so the staff alert goes out
      if (!delivered) sent.push({ text: WA_NOT_SENT });
    }
    // in WhastAppSystem's inbox, like n8n's bot_reply (the handoff alert only when the bot handed over)
    await Promise.all([
      ...sent.map(({ text, messageId, imageUrl }) =>
        postJson(`${WA_SYSTEM_URL}/api/webhook`, {
          type: "bot_reply", phone: msg.from, name: msg.name || msg.from, text, phoneNumberId: msg.phoneNumberId,
          ...(messageId ? { messageId } : {}), ...(imageUrl ? { imageUrl } : {}), decided: true, ...(handoffNote ? { handoff: true, handoffNote } : {}),
        }).catch((e) => console.warn("[WA] reporting the reply to WhastAppSystem failed:", e?.message))
      ),
      noteBrainFields(String(agent.id), {
        lastWaTiming: { at: new Date().toISOString(), total: out.timing.total + sendMs + (transcribeMs || 0), transcribe: transcribeMs, customer: out.timing.customer, ai: out.timing.ai, tools: out.timing.tools, send: sendMs, ...(out.timing.model ? { model: out.timing.model } : {}), ...(failure ? { error: failure.slice(0, 300) } : {}), ...(delivered ? {} : { nothingSent: true }) },
      }).catch(() => {}),
    ]);
    return { sent: delivered, failure };
  }

  // Which bot a message to this WhatsApp number goes to — the one decision both the webhook and the
  // "💬 וואטסאפ" card's "who answers this number now" line use (2026-11-18: a bot marked "לא פעיל"
  // still answered and nothing showed why).
  async function whatsappRoute(phoneNumberId: string, displayPhone: string) {
    let found: any = null;
    let lookupError = "";
    if (phoneNumberId) {
      for (let attempt = 0; attempt < 2 && !found; attempt++) {
        try {
          found = (await agentForNumber(phoneNumberId, toIntlDigits(displayPhone))).agent;
          lookupError = "";
          break;
        } catch (e: any) {
          lookupError = e?.message || String(e); // one retry: a passing hiccup (database / portal vault)
        }
      }
    }
    // The bot whose WhatsApp switch is on wins: the number's lookup can land on a copy of the agent
    // (same bot id) or another agent on the same number whose switch is off — and then the message
    // went to n8n with no trace (Haim, 2026-11-03).
    let agent: any = found;
    let brain: any = null;
    const brainOf = async (a: any) => {
      try {
        return await getBrain(String(a.id));
      } catch {
        return await getBrain(String(a.id)).catch((e) => ((lookupError ||= `brain: ${e?.message || e}`), null)); // one retry
      }
    };
    if (agent) brain = await brainOf(agent);
    if (phoneNumberId && (!brain?.nativeWhatsapp || isStopped(agent))) {
      const on = new Set(await whatsappAgentIds().catch(() => [] as string[]));
      // the number as the agent's settings or its business's portal vault ("מזהים וחיבורים") have it;
      // another business's agent only when the lookup found none (a lent number stays the borrower's)
      const onNumber = async (a: any) => {
        if (found && agentTenant(a) !== agentTenant(found)) return false;
        if (String(a.whatsappConfig?.phoneNumberId || "").trim() === phoneNumberId) return true;
        const cfg = await effectiveWhatsappConfig(a).catch(() => null);
        return String(cfg?.phoneNumberId || "").trim() === phoneNumberId;
      };
      for (const a of readAgents().filter((x: any) => on.has(String(x.id)) && x.id !== agent?.id && !isStopped(x))) {
        if (!((found?.botId && a.botId === found.botId) || (await onNumber(a)))) continue;
        const altBrain = await brainOf(a);
        if (altBrain?.nativeWhatsapp) {
          [agent, brain] = [a, altBrain];
          break;
        }
      }
    }
    // "לא פעיל": nobody answers, neither this bot nor n8n, unless an active copy of the agent (same
    // bot id) or another active agent on this number is there for n8n.
    const stopped =
      !!agent &&
      isStopped(agent) &&
      !readAgents().some(
        (a: any) =>
          !isStopped(a) &&
          agentTenant(a) === agentTenant(agent) &&
          ((agent.botId && a.botId === agent.botId) || String(a.whatsappConfig?.phoneNumberId || "").trim() === phoneNumberId)
      );
    const mode: "stopped" | "native" | "n8n" = stopped ? "stopped" : agent && brain?.nativeWhatsapp && !isStopped(agent) ? "native" : "n8n";
    return { found, agent, brain, lookupError, stopped, mode };
  }

  // GET /api/whatsapp/route?agentId=… — who answers this bot's WhatsApp number right now, and why
  app.get("/api/whatsapp/route", requireAuth, async (req: any, res: any) => {
    const own = ownAgentOr403(req, res, req.query.agentId);
    if (!own) return;
    const cfg = await effectiveWhatsappConfig(own).catch(() => null);
    const phoneNumberId = String(cfg?.phoneNumberId || "").trim();
    if (!phoneNumberId) return res.json({ success: true, phoneNumberId: "", mode: "none" });
    const r = await whatsappRoute(phoneNumberId, toIntlDigits(cfg?.phoneNumber || ""));
    const who = (a: any) => (a ? { id: a.id, name: a.businessName || a.name || a.id, status: a.status || "", self: a.id === own.id } : null);
    res.json({ success: true, phoneNumberId, mode: r.mode, answeredBy: r.mode === "native" ? who(r.agent) : null, numberBot: who(r.found), lookupError: r.lookupError || undefined });
  });

  // ---- The business's approvers talking to נועם about a paid campaign (Haim, 2026-11-20) ----
  // The marketing system (marketing.smartesek.com, server/campaignChat.ts there) holds per business a
  // list of approvers (name + phone). Their messages to the business's WhatsApp number go there first:
  // it says whether the message was about a campaign (`handled` - a conversation before building, a
  // draft's "✅ מאשר להעלות", "▶️ להפעיל"...) and sends its answers itself through /api/marketing/notify
  // below. Anything else they write is answered by the bot / n8n as usual. Voice notes aren't passed.
  const MARKETING_URL = (process.env.MARKETING_URL || "https://marketing.smartesek.com").replace(/\/$/, "");
  const approverCache = new Map<string, { at: number; phones: Set<string> }>();
  const marketingToken = (tenant: string) => jwt.sign({ typ: "marketing-bot", portalTenantId: tenant }, String(process.env.SSO_SHARED_SECRET), { expiresIn: "2m" });
  async function marketingApprovers(tenant: string): Promise<Set<string>> {
    const cached = approverCache.get(tenant);
    if (cached && Date.now() - cached.at < 120000) return cached.phones;
    let phones = new Set<string>();
    if (process.env.SSO_SHARED_SECRET) {
      try {
        const r = await fetch(`${MARKETING_URL}/api/bot/approvers`, { headers: { "x-bot-token": marketingToken(tenant) }, signal: AbortSignal.timeout(3000) });
        const d: any = await r.json().catch(() => ({}));
        phones = new Set((Array.isArray(d?.phones) ? d.phones : []).map((p: any) => String(p)));
      } catch (e: any) {
        console.warn("[WA] reading the marketing approvers failed:", e?.message);
      }
    }
    approverCache.set(tenant, { at: Date.now(), phones });
    return phones;
  }
  // the ids of the messages the marketing system took (not answered by the bot / n8n)
  async function handleOwnerMessages(agent: any, messages: IncomingWa[], claimed: Set<string>, deadline: number): Promise<string[]> {
    const tenant = agentTenant(agent);
    if (!tenant) return [];
    const candidates = messages.filter((m) => m.text && !needsNoAnswer(m) && !claimed.has(m.id));
    if (!candidates.length) return [];
    const approvers = await marketingApprovers(tenant);
    const taken: string[] = [];
    for (const m of candidates) {
      if (!approvers.has(String(m.from).replace(/\D/g, "").slice(-9))) continue;
      if (!(await claimWaMessage(`mk_${m.id}`))) { taken.push(m.id); continue; } // Meta re-delivered it
      try {
        const r = await fetch(`${MARKETING_URL}/api/bot/owner-message`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-bot-token": marketingToken(tenant) },
          body: JSON.stringify({ phone: m.from, name: m.name, text: m.text, buttonId: m.buttonId }),
          signal: AbortSignal.timeout(Math.max(3000, deadline - Date.now() - 3000)),
        });
        const d: any = await r.json().catch(() => ({}));
        if (d?.handled) taken.push(m.id);
      } catch (e: any) {
        // still working (building a draft / uploading): it sends its answer itself when done
        if (e?.name === "TimeoutError") taken.push(m.id);
        else console.warn("[WA] the marketing system didn't answer:", e?.message);
      }
    }
    return taken;
  }

  // POST /api/marketing/notify { phone, messages: [{ text, buttons?: [{ id, title }] }] } — the marketing
  // system's messages to an approver, from the business's WhatsApp number (x-marketing-token: JWT with
  // SSO_SHARED_SECRET, typ 'marketing-notify', portalTenantId). Free messages only: Meta delivers them
  // inside 24h of the approver's last message (the marketing system sends its template otherwise).
  app.post("/api/marketing/notify", async (req: any, res: any) => {
    let tenant = "";
    try {
      const c: any = jwt.verify(String(req.headers["x-marketing-token"] || ""), String(process.env.SSO_SHARED_SECRET || ""));
      if (c?.typ === "marketing-notify" && c.portalTenantId) tenant = String(c.portalTenantId);
    } catch {
      /* refused below */
    }
    if (!tenant || !process.env.SSO_SHARED_SECRET) return res.status(401).json({ success: false, error: "invalid-token" });
    const to = String(req.body?.phone || "").replace(/\D/g, "");
    const messages: { text: string; buttons?: { id: string; title: string }[]; list?: { button: string; rows: { id: string; title: string; description?: string }[] } }[] = Array.isArray(req.body?.messages) ? req.body.messages.slice(0, 5) : [];
    if (to.length < 11 || !messages.length) return res.json({ success: false, error: "missing phone / messages" });
    // the business's bot with a WhatsApp connection (an active one first)
    let sender: { agent: any; token: string; phoneNumberId: string } | null = null;
    for (const a of readAgents().filter((x: any) => agentTenant(x) === tenant).sort((x: any, y: any) => Number(isStopped(x)) - Number(isStopped(y)))) {
      const cfg = await effectiveWhatsappConfig(a).catch(() => null);
      const token = String(cfg?.systemUserAccessToken || "").trim();
      const phoneNumberId = String(cfg?.phoneNumberId || "").trim();
      if (token && phoneNumberId) { sender = { agent: a, token, phoneNumberId }; break; }
    }
    if (!sender) return res.json({ success: false, error: "לעסק אין חיבור וואטסאפ בבוט" });
    const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
    const sent: { text: string; messageId?: string }[] = [];
    try {
      for (const m of messages) {
        const text = String(m.text || "").trim();
        // a list (up to 10 options - the approvers' question menu, 2026-11-21)
        const rows = (Array.isArray(m.list?.rows) ? m.list!.rows : []).slice(0, 10)
          .map((r) => ({ id: String(r.id).slice(0, 200), title: String(r.title).slice(0, 24), ...(r.description ? { description: String(r.description).slice(0, 72) } : {}) }));
        if (rows.length) {
          let body = text;
          if (text.length > 1024) {
            sent.push({ text, messageId: await sendWhatsApp(sender.phoneNumberId, sender.token, { ...base, type: "text", text: { body: text.slice(0, 4096) } }) });
            body = "מה עוד לבדוק?";
          }
          sent.push({
            text: `${body}\n${rows.map((r) => `• ${r.title}`).join("\n")}`,
            messageId: await sendWhatsApp(sender.phoneNumberId, sender.token, {
              ...base, type: "interactive",
              interactive: { type: "list", body: { text: body || "מה עוד לבדוק?" }, action: { button: String(m.list?.button || "אפשרויות").slice(0, 20), sections: [{ title: "אפשרויות", rows }] } },
            }),
          });
          continue;
        }
        const buttons = (Array.isArray(m.buttons) ? m.buttons : []).slice(0, 3).map((b) => ({ type: "reply", reply: { id: String(b.id).slice(0, 200), title: String(b.title).slice(0, 20) } }));
        if (!buttons.length || text.length > 1024) {
          if (text) sent.push({ text, messageId: await sendWhatsApp(sender.phoneNumberId, sender.token, { ...base, type: "text", text: { body: text.slice(0, 4096) } }) });
        }
        if (buttons.length) {
          const body = text.length > 1024 || !text ? "מה עושים?" : text;
          sent.push({
            text: `${text.length > 1024 ? "מה עושים?" : text}\n${buttons.map((b) => `• ${b.reply.title}`).join("\n")}`,
            messageId: await sendWhatsApp(sender.phoneNumberId, sender.token, { ...base, type: "interactive", interactive: { type: "button", body: { text: body }, action: { buttons } } }),
          });
        }
      }
    } catch (e: any) {
      console.error("[marketing notify] sending failed:", e?.message);
      return res.json({ success: false, error: `Meta: ${e?.message || e}`, sent: sent.length });
    }
    // in WhastAppSystem's inbox like the bot's own answers
    await Promise.all(sent.map(({ text, messageId }) =>
      postJson(`${WA_SYSTEM_URL}/api/webhook`, { type: "bot_reply", phone: to, text, phoneNumberId: sender!.phoneNumberId, ...(messageId ? { messageId } : {}), decided: true })
        .catch((e) => console.warn("[marketing notify] reporting to WhastAppSystem failed:", e?.message))));
    res.json({ success: true, sent: sent.length });
  });

  // A daily reminder to the staff about requests for a person nobody handled (Haim, 2026-12-06): every
  // handoff note not marked done that has waited 6 *working* hours (the business's reception hours), one
  // message per business, a line per customer (name · phone — the reason in short), every day until all
  // are handled. Vercel's cron calls it (vercel.json) with `Authorization: Bearer $CRON_SECRET`. The staff
  // get it through the same alert as a handoff (WhastAppSystem's handoff alert → their WhatsApp).
  app.all("/api/cron/pending-handoffs", async (req: any, res: any) => {
    const secret = String(process.env.CRON_SECRET || "");
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ success: false, error: "unauthorized" });
    try {
      const now = new Date().toISOString();
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
      const byTenant = new Map<string, any[]>();
      for (const a of readAgents()) {
        if (isStopped(a) || !a.botId) continue;
        const t = String(agentTenant(a) ?? "");
        byTenant.set(t, [...(byTenant.get(t) || []), a]);
      }
      const report: Record<string, number> = {};
      for (const [tenant, agents] of byTenant) {
        const rows = new Map<string, { at: string; name: string; phone: string; why: string }>();
        for (const agent of agents) {
          const brain = await getBrain(String(agent.id));
          if (!dayHours(brain, today).hours) continue; // closed today — the next working day
          for (const n of await listNotes(String(agent.botId), 300)) {
            if (n.kind !== "handoff" || n.doneAt) continue;
            if (Date.now() - new Date(n.createdAt).getTime() > 30 * 864e5) continue;
            if (workingMinutesBetween(brain, n.createdAt, now) < 360) continue;
            const key = n.phone || n.sessionId;
            const why = String(n.text || "").replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().slice(0, 90);
            const old = rows.get(key);
            if (!old || n.createdAt < old.at) rows.set(key, { at: n.createdAt, name: String(n.name || "").trim() || "ללא שם", phone: String(n.phone || "").trim() || "ללא טלפון", why });
          }
        }
        if (!rows.size) continue;
        if (!(await claimWaMessage(`pending_handoffs_${tenant}_${today}`))) continue; // once a day
        const list = [...rows.values()].sort((a, b) => a.at.localeCompare(b.at));
        const text = `📋 ${list.length} בקשות לדבר עם נציג שעדיין לא טופלו (מעל 6 שעות עבודה):\n` + list.map((r) => `• ${r.name} · ${r.phone} — ${r.why}`).join("\n") + "\n\nסמנו כמטופל במסך \"לוג שיחות\" כדי להפסיק את התזכורת.";
        await reportToWsys(agents[0], {
          type: "web_bot_message", session_id: "pending-handoffs", direction: "outgoing", text, name: "📋 בקשות פתוחות לנציג",
          at: now, decided: true, handoff: true, handoffNote: text,
        });
        report[tenant || "-"] = list.length;
      }
      res.json({ success: true, sent: report });
    } catch (e: any) {
      console.error("[cron] pending handoffs failed:", e?.message || e);
      res.status(500).json({ success: false, error: e?.message || "failed" });
    }
  });

  // The bots customers open by themselves (myBot.ts; Haim, 2027-01-02). Their AI: the business's own key, else
  // SmartEsek's - the exception Haim decided on, and only for the businesses in that table.
  const myBotDeps: MyBotDeps = {
    ai: async (tenant) => {
      const client = (await tenantSecret("GEMINI_API_KEY", tenant)) ? await geminiFor(tenant) : await geminiFor("3");
      return client && ((params: any) => generateWithFallback(client, params));
    },
    googleClientId: () => readSettings().googleClientId || defaultSettings.googleClientId,
    session: (req) => getSession(String(req.headers.authorization || "").replace(/^Bearer /, "")),
    isSuper,
    vault: vaultSecrets,
    forgetVault,
    // the lead's card: one note there, rewritten as they go on (the CRM's demoLead.ts)
    lead: async ({ from, returning, ...card }) => {
      const crm = crmForTenant("3");
      if (!crm || !card.phone) return;
      const make = async (known: boolean) => {
        // the name isn't known yet: a card that exists keeps its own, a new one is called by the business
        await ownLead({ phone: card.phone, name: known ? "לא ידוע" : card.business, ...leadSource(from) });
      };
      if (returning) await make(((await crm({ action: "customer", phone: card.phone }).catch(() => null)) as any)?.found !== false);
      const r: any = await crm({ action: "demo_progress", ...card }).catch((e) => {
        if (e?.message === "unknown action") return null;
        throw e;
      });
      if (!r) {
        // a CRM from before demo_progress: the same facts as regular notes, when the phone is left and at the sign-in
        if (!from) return;
        if (!returning) await ownLead({ phone: card.phone, name: `${card.name || card.business} (${card.business})`, email: card.email, ...leadSource(from) });
        await crm({ action: "note", via: "web", phone: card.phone, title: `🤖 הבוט של ${card.business}`, text: card.text, important: true });
        return;
      }
      if (r.found || !from || returning) return;
      await make(false);
      await crm({ action: "demo_progress", ...card });
    },
    // an alert to our staff
    onNew: async (b) => {
      const what = `פתח/ה לבד בוט לעסק "${b.data.businessName}" (${b.data.site}) ומחכה לשיחת היכרות.`;
      const name = b.data.ownerName || b.data.businessName;
      await Promise.resolve(reportWebChat({ tenantId: "3" }, `my-bot-${b.botId}`, name, "outgoing", `לקוח חדש של הבוט: ${what}`, `לקוח חדש של הבוט: ${what}`, undefined, { phone: b.phone }));
    },
  };
  // A lead in SmartEsek's own CRM, the way its website's forms arrive: a phone that is already there comes back to the
  // first stage as "פנייה חוזרת" (Haim, 2027-01-02 - a note on his old card looked like no lead at all)
  async function ownLead(lead: { phone: string; name: string; email?: string; source: string; campaign?: string; ad?: string; audience?: string; adId?: string; fbclid?: string }) {
    const token = jwt.sign({ typ: "site", portalTenantId: 3 }, process.env.SSO_SHARED_SECRET as string, { expiresIn: "2m" });
    const r = await fetch(`${CRM_URL}/api/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-site-token": token },
      body: JSON.stringify({ ...lead, labels: ["הדגמת בוט"], authorName: "מערכת (הדגמת הבוט)" }),
      signal: AbortSignal.timeout(20000),
    });
    const d: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`CRM ${r.status} ${d?.error || ""}`);
    console.log(`[MY-BOT] lead ${d?.id} in the CRM${d?.merged ? " (came back)" : ""}`);
  }
  const myBots = myBotWhatsApp(myBotDeps);

  app.post("/api/webhooks/whatsapp", async (req: any, res: any) => {
    // the answer must be out well before Vercel's 60s cut-off (vercel.json maxDuration)
    const deadline = Date.now() + 40000;
    const raw = req.body || {};
    const payload = metaPayload(raw);
    const { phoneNumberId, displayPhone } = payloadNumber(payload);
    const messages = incomingMessages(payload);
    const selfMade = async (everywhere: boolean) => {
      const b = await myBots.byNumber(phoneNumberId, everywhere).catch((e) => (console.error("[MY-BOT] finding the number failed:", e?.message), null));
      if (!b) return false;
      await myBots.handle(b, payload, deadline).catch((e) => console.error("[MY-BOT] webhook failed:", e?.message || e));
      res.status(200).send("ok");
      return true;
    };
    // its own bot, whole and alone: no other system gets these messages
    if (await selfMade(false)) return;
    const { agent, brain, lookupError, stopped } = await whatsappRoute(phoneNumberId, toIntlDigits(displayPhone));
    if (!agent && messages.length && (await selfMade(true))) return;
    if (messages.length && agent) console.log(`[WA] message(s) to ${phoneNumberId}: bot ${agent.id} (${agent.status || "no status"})${stopped ? " — stopped" : ""}`);

    // proof for the bot's screen that this number's messages arrive here (not waited for)
    const arrival = agent && messages.length ? noteWaArrival(String(agent.id)).catch(() => {}) : Promise.resolve();
    // first: what an app took isn't answered by the bot (quick for a number no app has)
    const claimed = await forwardToApps(payload, phoneNumberId).catch(() => new Set<string>());
    // an approver writing about a paid campaign: the marketing system's, not the bot's (even a stopped bot's number)
    if (agent && messages.length) {
      for (const id of await handleOwnerMessages(agent, messages, claimed, deadline).catch(() => [] as string[])) claimed.add(id);
    }
    const allClaimed = messages.length > 0 && messages.every((m) => claimed.has(m.id));
    // WhastAppSystem keeps them in the inbox but doesn't read them as a customer (no "צריכים עזרה" / alerts — Haim,
    // 2026-12-14: his campaign question to the marketing system was marked as a customer needing a rep)
    const takenIds = messages.filter((m) => claimed.has(m.id)).map((m) => m.id);
    if (takenIds.length) (payload as any).smartesekClaimed = takenIds;

    // WhastAppSystem still gets the copy of a stopped bot's messages, so the staff see them in the inbox
    if (stopped) {
      if (messages.length) console.log(`[WA] ${messages.length} message(s) to ${phoneNumberId} not answered — bot ${agent.id} is "Not Active"`);
      await Promise.all([
        arrival,
        postJson(`${WA_SYSTEM_URL}/api/webhook`, payload, {}, 8000).catch((e) => console.warn("[WA] copy to WhastAppSystem failed:", e?.message)),
      ]);
      return res.status(200).send("ok");
    }

    // Not switched (or not ours): on to n8n, untouched — and a copy of every event, from every number
    // (delivery reports included), to WhastAppSystem, which routes it by the number and passes the
    // reports on to the task system; the CRM reads them there (Haim, 2026-10-27: one connection for
    // all the systems). n8n may send it the same payload too — WhastAppSystem skips repeats.
    if (!agent || !brain?.nativeWhatsapp || isStopped(agent)) {
      // why it isn't the new bot's — in the log, so a message that went to n8n can be traced
      if (messages.length) {
        const why = !phoneNumberId ? "no number in the payload" : lookupError ? `lookup failed: ${lookupError}` : !agent ? "no agent for this number" : isStopped(agent) ? "this agent is Not Active (an active copy is n8n's)" : "WhatsApp switch off";
        console.log(`[WA] ${messages.length} message(s) to ${phoneNumberId || "?"} (${displayPhone || "?"}) not answered here — ${why}${agent ? ` (agent ${agent.id})` : ""}`);
      }
      const copied = postJson(`${WA_SYSTEM_URL}/api/webhook`, payload, {}, 8000).catch((e) => console.warn("[WA] copy to WhastAppSystem failed:", e?.message));
      // A number of an app (Bonsai) with no bot of its own isn't n8n's — n8n is the optics' bot
      const appNumber = !agent && phoneNumberId
        ? (await Promise.all(WA_APP_FORWARDS.map((a) => numbersOfApp(a)))).some((ids) => ids.has(phoneNumberId))
        : false;
      if (allClaimed || appNumber) {
        await Promise.all([arrival, copied]);
        return res.status(200).send("ok");
      }
      try {
        if (messages.length) noteN8n(`${messages.length} WhatsApp message(s) to ${phoneNumberId || "?"}`, "not answered here (see the [WA] line)");
        const r = await postJson(N8N_WHATSAPP_URL, raw, {}, 25000);
        await Promise.all([arrival, copied]);
        return res.status(200).send(await r.text().catch(() => "ok"));
      } catch (e: any) {
        console.error("[WA] forwarding to n8n failed:", e?.message);
        await Promise.all([arrival, copied]);
        return res.status(200).send("ok"); // Meta would retry and n8n may still be down — not a reason to re-deliver
      }
    }

    // Everything that can run side by side does (Haim, 2026-10-23: "the answer comes slowly"); the
    // response waits for all of it — on Vercel nothing runs after it.
    const background: Promise<unknown>[] = [arrival];
    const typing = new Map<string, () => void>();
    try {
      const [config, ai] = await Promise.all([effectiveWhatsappConfig(agent), geminiFor(agentTenant(agent) || undefined)]);
      const token = String(config.systemUserAccessToken || "").trim();

      // which messages to answer (Meta re-delivers), and "typing…" for them right away
      const toAnswer: IncomingWa[] = [];

      if (token) {
        for (const m of messages) {
          if (needsNoAnswer(m) || !(m.text || m.mediaId) || claimed.has(m.id)) continue;
          if (await claimWaMessage(m.id)) toAnswer.push(m);
        }
        for (const m of toAnswer) {
          const t = keepTyping(m.phoneNumberId, token, m.id);
          typing.set(m.id, t.stop);
          background.push(t.first);
        }
      } else {
        console.error(`[WA] no WhatsApp token for agent ${agent.id} — can't answer`);
      }

      // voice notes → text, written into the payload itself so every screen shows the words
      const transcribeMs = new Map<string, number>();
      await Promise.all(
        messages
          .filter((m) => m.mediaId && (m.type === "audio" || m.type === "voice"))
          .map(async (m) => {
            const t = Date.now();
            let transcript = "";
            try {
              if (ai && token) transcript = await transcribeVoice(ai, m.mediaId!, token);
            } catch (e: any) {
              console.warn("[WA] voice transcription failed:", e?.message);
            }
            m.text = transcript ? `🎤 ${transcript}` : "🎤 [הודעה קולית — לא הצלחתי לתמלל]";
            m.raw.text = { body: m.text };
            transcribeMs.set(m.id, Date.now() - t);
          })
      );

      // a picture / PDF → what's in it, for the bot only (the payload keeps the picture for the inbox and the staff):
      // a prescription is read value by value (Haim, 2026-12-19 — שחר בר's prescription went unseen)
      await Promise.all(
        messages
          .filter((m) => m.mediaId && (m.type === "image" || m.type === "document"))
          .map(async (m) => {
            try {
              const seen = ai && token ? await readPicture(ai, m.mediaId!, token) : "";
              if (seen) m.text = `${m.text} · 🖼️ מה רואים: ${seen}`;
            } catch (e: any) {
              console.warn("[WA] reading a picture failed:", e?.message);
            }
          })
      );

      // the copy WhastAppSystem used to get from n8n (it routes by the number, skips repeats itself),
      // side by side with the bot's answer
      const copied = postJson(`${WA_SYSTEM_URL}/api/webhook`, payload).catch((e) => console.warn("[WA] copy to WhastAppSystem failed:", e?.message));
      background.push(copied);

      for (const m of toAnswer) {
        if (!m.text) continue;
        try {
          await answerOnWhatsApp(agent, m, token, copied, transcribeMs.get(m.id), deadline);
        } catch (e: any) {
          console.error("[WA] answering failed:", e?.message || e);
        } finally {
          typing.get(m.id)?.();
        }
      }
    } catch (e: any) {
      console.error("[WA] webhook failed:", e?.message || e);
    }
    for (const stop of typing.values()) stop();
    await Promise.all(background);
    res.status(200).send("ok");
  });

  // ---- Facebook comments and Messenger answered here instead of n8n (Haim, 2026-11-02) ----
  // The Meta app's "Page" webhook is pointed here (instead of n8n's …/webhook/FBComment). The Page is
  // the business's by its vault's FB_PAGE_ID (portal "מזהים וחיבורים"; FB_PAGE_ACCESS_TOKEN answers).
  // A business whose bot has the Facebook switch on: every comment is answered in the comment itself
  // (no buttons, nothing private), every Messenger message in Messenger (options as quick replies),
  // and both are reported to WhastAppSystem the way n8n did (fb_comment / web_bot_message
  // "messenger:<PSID>"). Every other Page goes on to n8n exactly as Meta sent it; Instagram → handleInstagram.
  const N8N_FACEBOOK_URL = process.env.N8N_FACEBOOK_URL || "https://n8n.srv1239769.hstgr.cloud/webhook/FBComment";

  // The portal business whose vault holds this Page id (each business's vault is cached 5 minutes)
  async function pageTenant(pageId: string): Promise<string | null> {
    if (!pageId) return null;
    const tenants = Array.from(new Set(readAgents().map((a: any) => agentTenant(a)).filter(Boolean))) as string[];
    for (const t of tenants) if ((await tenantSecret("FB_PAGE_ID", t)).trim() === pageId) return t;
    return null;
  }

  // Every Page of the businesses here (their vaults' FB_PAGE_ID)
  async function ourPageIds(): Promise<Set<string>> {
    const tenants = Array.from(new Set(readAgents().map((a: any) => agentTenant(a)).filter(Boolean))) as string[];
    const ids = await Promise.all(tenants.map(async (t) => (await tenantSecret("FB_PAGE_ID", t)).trim()));
    return new Set(ids.filter(Boolean));
  }

  // The bot that answers this Page (its Facebook switch on) and the Page's token; null = n8n's.
  // Messenger needs a token of an app approved for pages_messaging — the vault's Page token (the system
  // user's app) wasn't ("Cannot message users who are not admins… until pages_messaging permission is
  // reviewed", 2026-11-02), n8n's app is. FB_MESSENGER_TOKEN = that token; without it Messenger stays
  // with n8n and only the comments are answered here.
  async function facebookAgentFor(tenant: string | null): Promise<{ agent: any; token: string; messengerToken: string } | null> {
    if (!tenant) return null;
    const on = new Set(await facebookAgentIds());
    const agent = readAgents().find((a: any) => on.has(String(a.id)) && agentTenant(a) === tenant && !isStopped(a));
    if (!agent) return null;
    const token = (await tenantSecret("FB_PAGE_ACCESS_TOKEN", tenant)).trim();
    if (!token) {
      console.error(`[FB] no FB_PAGE_ACCESS_TOKEN for business ${tenant} — n8n keeps answering`);
      return null;
    }
    const pageId = (await tenantSecret("FB_PAGE_ID", tenant)).trim();
    const messenger = (await tenantSecret("FB_MESSENGER_TOKEN", tenant)).trim();
    return { agent, token: await pageAccessToken(pageId, token), messengerToken: messenger ? await pageAccessToken(pageId, messenger) : "" };
  }

  // "Full name: …\nPhone number: …" — a lead form filled from an ad in Messenger (n8n read it the same way)
  const leadFormPhone = (text: string) => normalizeIsraeliPhone((text.match(/(?:Phone number|phone_number|טלפון|נייד)\s*:?\s*([\d\-+ ]{9,16})/i) || [])[1] || "");

  const noteFbError = (agent: any, what: string, e: any) =>
    noteBrainFields(String(agent.id), { lastFbError: { at: new Date().toISOString(), what, message: String(e?.message || e).slice(0, 500) } }).catch(() => {});

  async function answerFacebookComment(agent: any, m: IncomingFb, token: string) {
    const post = await postInfo(m.postId || "", token);
    const name = m.name || "לקוח";
    const report = (direction: "incoming" | "outgoing", text: string, handoffNote?: string) =>
      reportToWsys(agent, {
        type: "fb_comment", direction, postId: m.postId, commentId: m.id, commenterName: name, text, postCaption: post.link, platform: "facebook",
        decided: true, ...(direction === "outgoing" && handoffNote ? { handoff: true, handoffNote } : {}),
      });
    const incoming = report("incoming", m.text);
    const out = await turnFor(agent, "fb_comment", {
      sessionId: `fb_comment:${m.postId}:${m.senderId}`,
      message: m.text,
      userName: m.name,
      fbContext: { postText: post.text },
    });
    const handoffNote = out.notes.filter((n) => n.kind === "handoff").map((n) => n.text).join(" · ") || undefined;
    let sent = false;
    if (out.reply) {
      try {
        const replyId = await replyToComment(m.id, token, out.reply);
        sent = true;
        if (replyId) await claimWaMessage(`fbin_${replyId}`).catch(() => false);
      } catch (e: any) {
        console.error("[FB] replying to the comment failed:", e?.message);
        await noteFbError(agent, "תשובה בתגובה", e);
      }
    }
    await incoming;
    if (sent) await report("outgoing", out.reply, handoffNote);
  }

  async function answerMessenger(agent: any, m: IncomingFb, token: string) {
    const [, profileName] = await Promise.all([messengerTyping(m.pageId, m.senderId, token), messengerName(m.senderId, token)]);
    const sessionId = `messenger:${m.senderId}`;
    const incoming = reportWebChat(agent, sessionId, profileName || "לקוח ממסנג'ר", "incoming", m.text, undefined, "messenger");
    const out = await turnFor(agent, "messenger", {
      sessionId,
      message: m.text,
      buttonId: m.quickReply,
      userName: profileName,
      userPhone: leadFormPhone(m.text) || undefined,
      waContext: m.ad ? { ad: m.ad } : undefined,
    });
    const handoffNote = out.notes.filter((n) => n.kind === "handoff").map((n) => n.text).join(" · ") || undefined;
    const sent: string[] = [];
    for (const { body, text } of answerToMessenger(m.senderId, out)) {
      try {
        await sendMessenger(m.pageId, token, body);
        sent.push(text);
      } catch (e: any) {
        console.error("[FB] sending the Messenger answer failed:", e?.message);
        await noteFbError(agent, "תשובה במסנג'ר", e);
      }
    }
    await incoming;
    if (sent.length) await reportWebChat(agent, sessionId, out.name || profileName || "לקוח ממסנג'ר", "outgoing", sent.join("\n"), handoffNote, "messenger");
  }

  // At most 5 answers an hour to one person on one post: whatever goes wrong, the bot can't fill a
  // post with comments (2026-12-27: n8n answered its own replies, some 25 in three minutes)
  async function mayAnswerComment(m: IncomingFb): Promise<boolean> {
    const hour = Math.floor(Date.now() / 3600000);
    for (let i = 0; i < 5; i++) if (await claimWaMessage(`cmax_${m.postId}_${m.senderId}_${hour}_${i}`).catch(() => false)) return true;
    console.warn(`[FB] a comment on ${m.postId} not answered — 5 answers to the same person this hour already`);
    return false;
  }

  // ---- Instagram (Haim, 2026-12-27) ----
  // The business's Instagram account = the one linked to its Page. Kept an hour (5 minutes when Meta
  // couldn't be asked / none is linked, so linking it shows soon).
  const igAccounts = new Map<string, { until: number; account: { id: string; username: string } | null }>();
  async function instagramOf(tenant: string, fresh = false): Promise<{ id: string; username: string } | null> {
    const hit = igAccounts.get(tenant);
    if (!fresh && hit && hit.until > Date.now()) return hit.account;
    const { pageId, tokens } = await igTokens(tenant);
    if (!pageId || !tokens.length) return null;
    const agentIds = readAgents().filter((a: any) => agentTenant(a) === tenant).map((a: any) => String(a.id));
    let error: any;
    // each token, and once more: one slow answer from Meta (2026-12-27) must not leave a customer without one
    for (const token of [...tokens, tokens[0]]) {
      try {
        const account = await instagramOfPage(pageId, token);
        if (!account) {
          error = undefined;
          continue;
        }
        igAccounts.set(tenant, { until: Date.now() + 3600000, account });
        await Promise.all(agentIds.map(async (id) => {
          const known = (await getBrain(id)).igAccount;
          if (known?.id !== account.id || known?.username !== account.username) await noteBrainFields(id, { igAccount: account });
        })).catch(() => {});
        return account;
      } catch (e: any) {
        error = e;
        console.warn(`[IG] Meta didn't give the account of business ${tenant}: ${e?.message}`);
      }
    }
    // Meta didn't answer: the account as last known, else the id entered in the portal
    let account: { id: string; username: string } | null = null;
    if (error) {
      const brains = await Promise.all(agentIds.map((id) => getBrain(id).catch(() => null)));
      const entered = (await tenantSecret("INSTAGRAM_BUSINESS_ACCOUNT_ID", tenant)).trim();
      account = hit?.account || brains.find((b) => b?.igAccount)?.igAccount || (entered ? { id: entered, username: "" } : null);
    }
    igAccounts.set(tenant, { until: Date.now() + (error && !account ? 20000 : 300000), account });
    if (error && !account && fresh) throw error;
    return account;
  }
  // Both vault tokens as Page tokens. Which of the two apps has the Instagram permissions differs per
  // business, so a refused call is tried with the other one.
  async function igTokens(tenant: string): Promise<{ pageId: string; tokens: string[] }> {
    const pageId = (await tenantSecret("FB_PAGE_ID", tenant)).trim();
    const raw = [(await tenantSecret("FB_MESSENGER_TOKEN", tenant)).trim(), (await tenantSecret("FB_PAGE_ACCESS_TOKEN", tenant)).trim()].filter(Boolean);
    return { pageId, tokens: Array.from(new Set(await Promise.all(raw.map((t) => pageAccessToken(pageId, t))))) };
  }
  async function withIgToken<T>(tokens: string[], run: (token: string) => Promise<T>): Promise<T> {
    let error: any = new Error("אין טוקן");
    for (const t of tokens) {
      try {
        return await run(t);
      } catch (e: any) {
        error = e;
        // no answer from Meta: it may have been sent, so never sent again
        if (e?.name === "TimeoutError" || e?.name === "AbortError") break;
      }
    }
    throw error;
  }
  const noteIgError = (agent: any, what: string, e: any) =>
    noteBrainFields(String(agent.id), { lastIgError: { at: new Date().toISOString(), what, message: String(e?.message || e).slice(0, 500) } }).catch(() => {});

  async function answerInstagram(agent: any, m: IncomingFb, pageId: string, tokens: string[]) {
    const comment = m.kind === "comment";
    const first = tokens[0];
    const [post, profile] = await Promise.all([
      comment ? instagramPost(m.postId || "", first) : { text: "", link: "" },
      comment ? m.name : instagramName(m.senderId, first),
      comment ? undefined : messengerTyping(pageId, m.senderId, first),
    ]);
    const name = profile || "לקוח מאינסטגרם";
    const sessionId = comment ? `ig_comment:${m.postId}:${m.senderId}` : `instagram:${m.senderId}`;
    const report = (direction: "incoming" | "outgoing", text: string, who = name, handoffNote?: string) =>
      comment
        ? reportToWsys(agent, {
            type: "fb_comment", direction, postId: m.postId || m.id, commentId: m.id, commenterName: who, text, postCaption: post.link, platform: "instagram",
            decided: true, ...(direction === "outgoing" && handoffNote ? { handoff: true, handoffNote } : {}),
          })
        : reportWebChat(agent, sessionId, who, direction, text, handoffNote, "instagram");
    const incoming = report("incoming", m.text);
    const out = await turnFor(agent, comment ? "fb_comment" : "messenger", {
      sessionId,
      message: m.text,
      buttonId: m.quickReply,
      userName: profile || undefined,
      platform: "instagram",
      ...(comment ? { fbContext: { postText: post.text } } : { userPhone: leadFormPhone(m.text) || undefined }),
    });
    const handoffNote = out.notes.filter((n) => n.kind === "handoff").map((n) => n.text).join(" · ") || undefined;
    const sent: string[] = [];
    if (comment) {
      if (out.reply) {
        try {
          const replyId = await withIgToken(tokens, (t) => replyToInstagramComment(m.id, t, out.reply));
          // our own reply comes back as a new comment — taken already
          if (replyId) await claimWaMessage(`ig_${replyId}`).catch(() => false);
          sent.push(out.reply);
        } catch (e: any) {
          console.error("[IG] replying to the comment failed:", e?.message);
          await noteIgError(agent, "תשובה בתגובה", e);
        }
      }
    } else {
      for (const { body, text } of answerToInstagram(m.senderId, out)) {
        try {
          await withIgToken(tokens, (t) => sendMessenger(pageId, t, body));
          sent.push(text);
        } catch (e: any) {
          console.error("[IG] sending the message failed:", e?.message);
          await noteIgError(agent, "תשובה בהודעה פרטית", e);
        }
      }
    }
    if (sent.length) console.log(`[IG] answered a ${comment ? "comment" : "message"} (${agent.businessName || agent.id})`);
    await incoming;
    if (sent.length) await report("outgoing", sent.join("\n"), out.name || name, handoffNote);
  }

  async function handleInstagram(payload: any) {
    const tenants = Array.from(new Set(readAgents().map((a: any) => agentTenant(a)).filter(Boolean))) as string[];
    const accounts = await Promise.all(tenants.map(async (tenant) => ({ tenant, account: await instagramOf(tenant).catch(() => null) })));
    const ourIds = new Set(accounts.map((x) => x.account?.id).filter(Boolean));
    const ourNames = new Set(accounts.map((x) => x.account?.username.toLowerCase()).filter(Boolean));
    const on = new Set(await instagramAgentIds());
    for (const entry of payload?.entry || []) {
      const kinds = instagramEventKinds(entry).join(", ") || "empty";
      const tenant = accounts.find((x) => x.account?.id === String(entry?.id || ""))?.tenant;
      const agents = tenant ? readAgents().filter((a: any) => agentTenant(a) === tenant) : [];
      const outcomes: string[] = [];
      const messages = incomingInstagram({ object: "instagram", entry: [entry] });
      if (!tenant) outcomes.push("no business has this account linked to its Page");
      else if (!messages.length) outcomes.push("nothing to answer in it");
      else await Promise.all(agents.map((a: any) => noteIgArrival(String(a.id)).catch(() => {})));
      const agent = agents.find((a: any) => on.has(String(a.id)) && !isStopped(a));
      for (const m of tenant ? messages : []) {
        if (ourIds.has(m.senderId) || (m.name && ourNames.has(m.name.toLowerCase()))) {
          outcomes.push("written by one of our own accounts");
          continue;
        }
        if (!agent) {
          outcomes.push("the Instagram switch is off");
          continue;
        }
        if (!(await claimWaMessage(`ig_${m.id}`).catch(() => false))) {
          outcomes.push("taken already");
          continue;
        }
        if (m.kind === "comment" && !(await mayAnswerComment(m))) {
          outcomes.push("5 answers this hour already");
          continue;
        }
        try {
          const { pageId, tokens } = await igTokens(tenant!);
          await answerInstagram(agent, m, pageId, tokens);
        } catch (e: any) {
          console.error(`[IG] answering the ${m.kind} failed:`, e?.message || e);
          outcomes.push("answering failed");
        }
      }
      const why = Array.from(new Set(outcomes)).join(" · ");
      console.log(`[IG] ${kinds} to account ${entry?.id} (business ${tenant || "?"})${why ? ` — not answered: ${why}` : ""}`);
      // read receipts and our own echoes would hide the event that matters
      if (messages.length || (entry?.standby || []).length || (entry?.changes || []).length)
        await Promise.all(agents.map((a: any) => noteBrainFields(String(a.id), { lastIgEvent: { at: new Date().toISOString(), what: kinds.slice(0, 200), why } }).catch(() => {})));
    }
  }

  // GET /api/instagram/status?agentId=… — the bot's Instagram card: the linked account, and which
  // permissions neither of the business's tokens has. ?arrived=1: only whether events arrive.
  app.get("/api/instagram/status", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.query.agentId);
    if (!agent) return;
    if (req.query.arrived) {
      const b = await getBrain(String(agent.id)).catch(() => null);
      return res.json({ success: !!b, lastIgMessageAt: b?.lastIgMessageAt || "", lastIgEvent: b?.lastIgEvent || null });
    }
    const tenant = agentTenant(agent);
    let account: { id: string; username: string } | null = null;
    let error = "";
    let missing: string[] = [];
    let slow = false;
    let inbox: { error: string; lastAt: string } | null = null;
    if (!tenant) error = "הבוט לא משויך לעסק בפורטל";
    else {
      try {
        const { pageId, tokens } = await igTokens(tenant);
        if (!pageId || !tokens.length) error = "חסר מזהה דף / טוקן בפורטל";
        else {
          const [found, scopes, boxes] = await Promise.all([instagramOf(tenant, true), Promise.all(tokens.map(tokenScopes)), Promise.all(tokens.map((t) => instagramInbox(pageId, t)))]);
          inbox = boxes.find((b) => !b.error) || boxes[0];
          account = found;
          const known = scopes.filter(Boolean) as string[][];
          // said only when every token could be read
          if (known.length === tokens.length) missing = ["instagram_basic", "instagram_manage_comments", "instagram_manage_messages"].filter((x) => !known.some((k) => k.includes(x)));
        }
      } catch (e: any) {
        slow = e?.name === "TimeoutError";
        error = slow ? "פייסבוק לא ענה בזמן. לחצו \"בדוק שוב\"" : String(e?.message || e).slice(0, 400);
      }
    }
    res.json({ success: true, account, missing, error, slow, inbox });
  });

  // Meta checks the address once when it's set in the app (any of BotApp's verify tokens)
  app.get("/api/webhooks/facebook", (req: any, res: any) => {
    if (req.query["hub.mode"] === "subscribe" && (WA_VERIFY_TOKENS().has(String(req.query["hub.verify_token"] || "")) || String(req.query["hub.verify_token"] || "") === process.env.FACEBOOK_VERIFY_TOKEN)) {
      return res.status(200).send(String(req.query["hub.challenge"] || ""));
    }
    res.status(403).send("Forbidden");
  });

  app.post("/api/webhooks/facebook", async (req: any, res: any) => {
    const raw = req.body || {};
    const payload = pagePayload(raw);
    const toN8n = (body: any) =>
      postJson(N8N_FACEBOOK_URL, body, {}, 25000).catch((e) => console.error("[FB] forwarding to n8n failed:", e?.message));
    if (payload?.object === "instagram") {
      await handleInstagram(payload).catch((e) => console.error("[IG] webhook failed:", e?.message || e));
      return res.status(200).send("ok");
    }
    if (payload?.object !== "page") {
      // anything else stays with n8n
      noteN8n(`${payload?.object || "unknown"} event`, "not a Facebook Page event");
      await toN8n(raw);
      return res.status(200).send("ok");
    }
    // Each Page in the batch: answered here, or its entries go on to n8n untouched
    const ours: { entry: any; agent: any; token: string; messengerToken: string }[] = [];
    const theirs: any[] = [];
    const arrivals: Promise<unknown>[] = [];
    const ourPages = await ourPageIds().catch(() => new Set<string>());
    for (const original of payload.entry || []) {
      // Comments written by one of our own Pages are never a customer's: n8n answers with one Page's
      // token, so on another business's Page its reply came back as a new comment, answered again in a
      // loop (2026-12-27, a comment every 6 seconds). A comment Meta delivers twice is taken once.
      const changes: any[] = [];
      for (const c of original?.changes || []) {
        const v = c?.value || {};
        if (c?.field === "feed" && v.item === "comment") {
          if (ourPages.has(String(v.from?.id || "")) || String(v.from?.id || "") === String(original?.id || "")) {
            console.log(`[FB] Page ${original?.id}: a comment by our own Page ${v.from.id} — skipped`);
            continue;
          }
          if (v.verb === "add" && v.comment_id && !(await claimWaMessage(`fbin_${v.comment_id}`).catch(() => true))) continue;
        }
        changes.push(c);
      }
      if (original?.changes?.length && !changes.length && !original?.messaging?.length) continue;
      const entry = original?.changes?.length ? { ...original, changes } : original;
      const tenant = await pageTenant(String(entry?.id || "")).catch(() => null);
      const found = await facebookAgentFor(tenant).catch(() => null);
      // proof for the bot's Facebook card that the Page's events arrive here (switched or not)
      if (tenant && incomingFacebook({ object: "page", entry: [entry] }).length) {
        arrivals.push(...readAgents().filter((a: any) => agentTenant(a) === tenant).map((a: any) => noteFbArrival(String(a.id)).catch(() => {})));
      }
      // every bot of the Page's business is "לא פעיל": nobody answers, n8n neither
      const tenantAgents = tenant ? readAgents().filter((a: any) => agentTenant(a) === tenant) : [];
      if (!found && tenantAgents.length && tenantAgents.every(isStopped)) {
        console.log(`[FB] Page ${entry?.id} not answered — every bot of business ${tenant} is "Not Active"`);
        continue;
      }
      const what = [entry?.messaging?.length ? "Messenger" : "", ...(entry?.changes || []).map((c: any) => `${c?.field || "?"}${c?.value?.item ? `/${c.value.item}` : ""}`)].filter(Boolean).join(", ");
      if (!found) {
        noteN8n(`Page ${entry?.id} (${what})`, tenant ? `the Facebook switch is off or no token (business ${tenant})` : "no business has this FB_PAGE_ID");
        theirs.push(entry);
      } else if (!found.messengerToken && entry?.messaging?.length) {
        // no Messenger token yet: the comments here, the Messenger messages to n8n
        noteN8n(`Page ${entry.id} (Messenger)`, "no FB_MESSENGER_TOKEN");
        theirs.push({ id: entry.id, time: entry.time, messaging: entry.messaging });
        if (entry.changes?.length) ours.push({ entry: { id: entry.id, time: entry.time, changes: entry.changes }, ...found });
      } else ours.push({ entry, ...found });
    }
    const forwarded = theirs.length ? toN8n({ ...payload, entry: theirs }) : Promise.resolve();

    for (const { entry, agent, token, messengerToken } of ours) {
      for (const m of incomingFacebook({ object: "page", entry: [entry] })) {
        // Meta re-delivers what it thinks failed — each comment / message is answered once
        if (!(await claimWaMessage(`fb_${m.id}`).catch(() => false))) continue;
        try {
          if (m.kind === "comment") {
            if (await mayAnswerComment(m)) await answerFacebookComment(agent, m, token);
          }
          else await answerMessenger(agent, m, messengerToken);
        } catch (e: any) {
          console.error(`[FB] answering the ${m.kind} failed:`, e?.message || e);
        }
      }
    }
    await Promise.all([forwarded, ...arrivals]);
    res.status(200).send("ok");
  });

  // GET /api/facebook/status?agentId=… — the bot's Facebook card: the Page from the business's vault,
  // whether its token works, and when its events last arrived here
  app.get("/api/facebook/status", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.query.agentId);
    if (!agent) return;
    // ?arrived=1: only whether the Page's events arrive (the card asks again until they do)
    if (req.query.arrived) {
      const b = await getBrain(String(agent.id)).catch(() => null);
      return res.json({ success: !!b, lastFbMessageAt: b?.lastFbMessageAt || "" });
    }
    const tenant = agentTenant(agent);
    const pageId = tenant ? (await tenantSecret("FB_PAGE_ID", tenant)).trim() : "";
    const token = tenant ? (await tenantSecret("FB_PAGE_ACCESS_TOKEN", tenant)).trim() : "";
    let name = "";
    let error = "";
    if (pageId && token) {
      try {
        name = await pageName(pageId, token);
      } catch (e: any) {
        error = e?.message || "הטוקן לא עובד";
      }
    }
    const hasMessengerToken = tenant ? !!(await tenantSecret("FB_MESSENGER_TOKEN", tenant)).trim() : false;
    res.json({ success: true, business: !!tenant, pageId, hasToken: !!token, hasMessengerToken, pageName: name, error, webhook: `${process.env.PUBLIC_URL || "https://app.smartesek.com"}/api/webhooks/facebook` });
  });

  // POST /api/facebook/connect { agentId } — "🔌 חבר את הדף": subscribes the business's Page to the
  // Meta app(s) of its vault tokens. Which of the two apps has its Page webhook here can't be read
  // without the app's secret, so both are connected (a comment that comes twice is answered once).
  app.post("/api/facebook/connect", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const tenant = agentTenant(agent);
    const pageId = tenant ? (await tenantSecret("FB_PAGE_ID", tenant)).trim() : "";
    const tokens = tenant ? [(await tenantSecret("FB_MESSENGER_TOKEN", tenant)).trim(), (await tenantSecret("FB_PAGE_ACCESS_TOKEN", tenant)).trim()].filter(Boolean) : [];
    if (!pageId || !tokens.length) return res.status(400).json({ success: false, message: "חסר מזהה דף / טוקן בפורטל" });
    const here = `${process.env.PUBLIC_URL || "https://app.smartesek.com"}/api/webhooks/facebook`;
    // from the Instagram card: the app's Instagram webhook (a separate one) is what matters
    const ig = !!req.body?.instagram;
    const apps: { id: string; name: string; ok: boolean; already?: boolean; error?: string; otherWebhook?: string }[] = [];
    for (const token of Array.from(new Set(tokens))) {
      let a = { id: "", name: "" };
      try {
        a = await tokenApp(token);
        // one connected app is enough; a second one would only send the same events again
        if (ig && apps.some((x) => x.ok)) break;
        if (apps.some((x) => x.id === a.id && x.ok)) continue;
        const { already } = await connectPage(pageId, await pageAccessToken(pageId, token), a.id);
        const hook = a.id === process.env.META_APP_ID && process.env.META_APP_SECRET
          ? ig
            ? await instagramWebhookOf(a.id, process.env.META_APP_SECRET, here, "smartesek-botapp")
            : await pageWebhookOf(a.id, process.env.META_APP_SECRET)
          : null;
        apps.push({ ...a, ok: true, already, ...(hook !== null && hook !== here ? { otherWebhook: hook || "לא מוגדרת" } : {}) });
      } catch (e: any) {
        apps.push({ ...a, ok: false, error: String(e?.message || e).slice(0, 400) });
      }
    }
    console.log(`[FB] connect Page ${pageId} (business ${tenant}): ${apps.map((x) => `${x.name || "?"} (${x.id}) ${x.ok ? (x.already ? "already connected" : "connected") : `failed: ${x.error}`}${x.otherWebhook ? `, its webhook: ${x.otherWebhook}` : ""}`).join("; ")}`);
    res.json({ success: apps.some((x) => x.ok), apps });
  });

  const BRAIN_SAVE_FAILED = "השמירה לא הגיעה למסד הנתונים — השינויים לא נשמרו. נסו לשמור שוב בעוד רגע";

  // GET /api/bot-brain?agentId=… → { brain, lessons, notes }
  app.get("/api/bot-brain", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.query.agentId);
    if (!agent) return;
    const [brain, lessons, notes] = await Promise.all([getBrain(agent.id), listLessons(agent.id), listNotes(String(agent.botId || ""), 200)]);
    // the same bot id on other agents (copies) — the website goes by the bot id
    const sameBotId = readAgents().filter((a: any) => a.id !== agent.id && agent.botId && a.botId === agent.botId).map((a: any) => a.businessName || a.name || a.id);
    res.json({ success: true, brain, lessons, notes, crmLinked: !!crmFor(agent), botId: agent.botId || "", sameBotId, stopped: isStopped(agent) });
  });

  // PUT /api/bot-brain { agentId, brain } — engine on/off, Q&A, booking hours, voice notes
  app.put("/api/bot-brain", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const b = req.body?.brain || {};
    const qa = (Array.isArray(b.qa) ? b.qa : [])
      .map((x: any) => ({ id: String(x?.id || `qa_${Math.random().toString(36).slice(2, 10)}`), q: String(x?.q || "").slice(0, 500), a: String(x?.a || "").slice(0, 3000) }))
      .filter((x: any) => x.q.trim() || x.a.trim())
      .slice(0, 300);
    const hours: Record<string, string> = {};
    for (let d = 0; d < 7; d++) hours[String(d)] = String(b.booking?.hours?.[String(d)] || "").slice(0, 60);
    // The switches change only when the screen says which one was pressed (b.switch). A save of
    // anything else keeps what is stored: a screen opened before the WhatsApp switch was turned on
    // (another tab / device / person) saved its Q&A with nativeWhatsapp false and sent WhatsApp back
    // to n8n without anyone noticing (Haim, 2026-11-03).
    const stored = await getBrain(agent.id).catch(() => null);
    const SWITCHES = ["nativeWeb", "nativeWhatsapp", "nativeFacebook", "nativeInstagram"] as const;
    const switches: Record<string, boolean> = {};
    for (const k of SWITCHES) switches[k] = b.switch === k || !stored ? !!b[k] : !!(stored as any)[k];
    const fields = {
      ...switches,
      qa,
      booking: {
        enabled: !!b.booking?.enabled,
        hours,
        slotMinutes: Math.min(Math.max(Number(b.booking?.slotMinutes) || 30, 10), 240),
        daysAhead: Math.min(Math.max(Number(b.booking?.daysAhead) || 14, 1), 60),
        link: /^https?:\/\/\S+$/i.test(String(b.booking?.link || "").trim()) ? String(b.booking.link).trim().slice(0, 500) : "",
      },
      voiceNotes: String(b.voiceNotes || "").slice(0, 5000),
      events: (Array.isArray(b.events) ? b.events : [])
        .map((e: any) => ({
          id: String(e?.id || `ev_${Math.random().toString(36).slice(2, 10)}`),
          from: String(e?.from || "").slice(0, 10),
          to: String(e?.to || "").slice(0, 10),
          title: String(e?.title || "").slice(0, 200),
          details: String(e?.details || "").slice(0, 2000),
          place: String(e?.place || "").slice(0, 300),
          effect: ["closed", "hours", "info"].includes(e?.effect) ? e.effect : "info",
          hours: String(e?.hours || "").slice(0, 60),
        }))
        .filter((e: any) => /^\d{4}-\d{2}-\d{2}$/.test(e.from) && e.title.trim())
        .map((e: any) => ({ ...e, to: /^\d{4}-\d{2}-\d{2}$/.test(e.to) && e.to > e.from ? e.to : "" }))
        .slice(0, 200),
      closedOnHolidays: b.closedOnHolidays !== false,
      weather: { enabled: !!b.weather?.enabled, city: String(b.weather?.city || "").trim().slice(0, 60) },
      ...(b.autofilledAt ? { autofilledAt: String(b.autofilledAt) } : {}),
    };
    try {
      // hours / link of a portal business's bot are the portal's (the overlay) — what the screen sent is kept
      // only as the stored copy, and the answer is the brain as the bot reads it
      if (stored?.booking?.fromPortal) fields.booking = { ...fields.booking, hours: stored.booking.hours, link: stored.booking.link || "" };
      await saveBrain({ ...(stored || (await getBrain(agent.id))), ...fields });
      const brain = await getBrain(agent.id);
      res.json({ success: true, brain });
    } catch (e: any) {
      // Express 4 doesn't answer a request whose async handler threw — the screen sat on "שומר…"
      console.error("[BOT] saving the brain failed:", e);
      res.status(500).json({ success: false, message: BRAIN_SAVE_FAILED });
    }
  });

  // POST /api/bot-brain/autofill { agentId } — the owner's customers are busy, so the bot writes its
  // own starting Q&A (and exam hours, if the prompt says them) from the prompt. Suggestions only —
  // the screen adds them and saves.
  app.post("/api/bot-brain/autofill", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const ai = await geminiFor(agentTenant(agent) || undefined);
    if (!ai) return res.status(503).json({ success: false, message: "AI לא מוגדר בשרת" });
    const brainText = await brainTextFor(agent);
    if (brainText.trim().length < 40) return res.json({ success: true, qa: [], hours: {} });
    try {
      const response = await generateWithFallback(ai, {
        model: "gemini-3.5-flash",
        contents: [
          {
            role: "user",
            parts: [{
              text:
                "זה השכל (ההנחיות) של בוט של עסק. כתוב ממנו רשימת שאלות ותשובות שלקוחות באמת שואלים (20–40), " +
                "רק ממה שכתוב — לא להמציא מחירים, שעות או פרטים. תשובות קצרות, בגוף ראשון רבים בשם העסק. " +
                "בנוסף, אם כתובות שעות שבהן אפשר לקבוע תור / בדיקה (או שעות פתיחה), החזר אותן לפי יום בשבוע (0=ראשון … 6=שבת) " +
                'בפורמט "HH:mm-HH:mm" (כמה טווחים מופרדים בפסיק); יום סגור או לא ידוע — אל תכלול.\n\n' +
                brainText.slice(0, 60000),
            }],
          },
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              qa: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { q: { type: Type.STRING }, a: { type: Type.STRING } }, required: ["q", "a"] } },
              hours: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { day: { type: Type.NUMBER }, hours: { type: Type.STRING } }, required: ["day", "hours"] } },
            },
            required: ["qa"],
          },
        },
      });
      const parsed = JSON.parse(response.text || "{}");
      const hours: Record<string, string> = {};
      for (const h of parsed.hours || []) {
        const d = Number(h?.day);
        if (d >= 0 && d <= 6 && /^\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/.test(String(h?.hours || ""))) hours[String(d)] = String(h.hours).trim();
      }
      res.json({ success: true, qa: (parsed.qa || []).filter((x: any) => x?.q && x?.a).slice(0, 60), hours });
    } catch (e: any) {
      console.error("[BOT] autofill failed:", e);
      res.status(500).json({ success: false, message: "יצירת השאלות והתשובות נכשלה, נסו שוב" });
    }
  });

  // POST /api/bot-brain/lessons { agentId, id?, text?, active?, remove? } — add (no id) / edit / delete
  app.post("/api/bot-brain/lessons", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const { id, text, active, remove } = req.body || {};
    if (!id) {
      if (!String(text || "").trim()) return res.status(400).json({ success: false });
      await addLesson({ agentId: agent.id, text: String(text).trim().slice(0, 500), source: "owner", active: true });
    } else if (remove) {
      await updateLesson(agent.id, String(id), null);
    } else {
      await updateLesson(agent.id, String(id), {
        ...(typeof active === "boolean" ? { active } : {}),
        ...(typeof text === "string" && text.trim() ? { text: text.trim().slice(0, 500) } : {}),
      });
    }
    res.json({ success: true, lessons: await listLessons(agent.id) });
  });

  // POST /api/bot-notes/done { agentId, id, done } — "טופל" on a note for the staff
  app.post("/api/bot-notes/done", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    await markNoteDone(String(agent.botId || ""), String(req.body?.id || ""), String(req.user?.email || ""), req.body?.done !== false);
    res.json({ success: true });
  });

  // POST /api/bot-brain/test-chat { agentId, sessionId, message, phone? } — the owner tries the bot.
  // Reads from the CRM like a real chat, but books / cancels nothing, writes nothing to the CRM, and a
  // correction here is the owner teaching the bot.
  app.post("/api/bot-brain/test-chat", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    try {
      const out = await turnFor(agent, "test", { ...req.body, sessionId: `test_${String(req.body?.sessionId || "x").slice(0, 80)}` });
      res.json({ success: true, ...out });
    } catch (e: any) {
      console.error("[BOT] test turn failed:", e);
      res.status(500).json({ success: false, message: e?.message || "הבדיקה נכשלה" });
    }
  });

  // POST /api/bot-brain/answer-missed { agentId, send? } — "📨 לענות למי שלא קיבל תשובה" (Haim, 2026-11-15:
  // the AI's credits ran out and customers got no answer). WhastAppSystem's inbox says who wrote to the
  // bot's number since midnight (at most 23h back — Meta lets the business answer only within 24h) and
  // got nothing but the bot's failure replies (accounts-export `wa-unanswered`). Without `send`: the
  // list. With it: the bot answers them — everything they wrote, with an apology for the delay — as
  // many as fit in ~40s (the screen asks again for the rest); each customer's last message is answered
  // once even if the button is pressed twice (claimWaMessage `late_<id>`).
  app.post("/api/bot-brain/answer-missed", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    if (isStopped(agent)) return res.status(400).json({ success: false, message: "הבוט מסומן \"לא פעיל\" — צריך להפעיל אותו ברשימת הבוטים" });
    const started = Date.now();
    try {
      const secret = process.env.SSO_SHARED_SECRET;
      if (!secret) return res.status(500).json({ success: false, message: "SSO_SHARED_SECRET לא מוגדר" });
      const config = await effectiveWhatsappConfig(agent);
      const phoneNumberId = String(config?.phoneNumberId || "").trim();
      const token = String(config?.systemUserAccessToken || "").trim();
      if (!phoneNumberId || !token) return res.status(400).json({ success: false, message: "לבוט הזה אין חיבור וואטסאפ" });
      // midnight in Israel, but never more than 23h back
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
      const offset = (new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", timeZoneName: "longOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || "GMT+02:00").replace("GMT", "") || "+02:00";
      const since = new Date(Math.max(Date.parse(`${today}T00:00:00${offset}`), Date.now() - 23 * 3600_000)).toISOString();
      const r = await postJson(`${WA_SYSTEM_URL}/api/accounts-export`, {
        token: jwt.sign({ typ: "wa-unanswered", phoneNumberId, displayPhone: toIntlDigits(config?.phoneNumber || ""), since, ignoreTexts: WA_FAILURE_TEXTS }, secret, { expiresIn: "2m" }),
      }, {}, 20000);
      if (!r.ok) return res.status(502).json({ success: false, message: `מערכת הוואטסאפ ענתה ${r.status}${r.status === 400 ? " (צריך לעדכן אותה)" : ""}` });
      const all: { phone: string; name: string; messages: { id: string; text: string; type: string; at: string }[] }[] = (await r.json())?.customers || [];
      const within = all.filter((c) => c.messages.length && Date.now() - Date.parse(c.messages[c.messages.length - 1].at) < 24 * 3600_000);
      const list = within.map((c) => ({ phone: c.phone, name: c.name, since: c.messages[0].at, count: c.messages.length, last: c.messages[c.messages.length - 1].text.slice(0, 120) }));
      if (!req.body?.send) return res.json({ success: true, since, customers: list });

      const answered: string[] = [];
      const failed: { phone: string; reason: string }[] = [];
      let i = 0;
      for (; i < within.length && Date.now() - started < 35000; i++) {
        const c = within[i];
        const last = c.messages[c.messages.length - 1];
        if (!(await claimWaMessage(`late_${last.id}`))) continue; // answered already (a second press)
        const msg = {
          id: last.id, from: c.phone, name: c.name, phoneNumberId, type: "text",
          text: c.messages.map((m) => m.text).filter(Boolean).join("\n").slice(0, 2000), raw: {},
        } as unknown as IncomingWa;
        const done = await answerOnWhatsApp(agent, msg, token, Promise.resolve(), undefined, Math.min(started + 45000, Date.now() + 25000), { since: c.messages[0].at })
          .catch((e: any) => ({ sent: 0, failure: e?.message || String(e) }));
        if (done.sent && !done.failure) answered.push(c.phone);
        else {
          failed.push({ phone: c.phone, reason: failureReason(done.failure || "nothing sent") });
          // the AI is still down: stop, rather than send everyone another apology
          if (/^AI:|timed out|no time left/.test(done.failure)) {
            i++;
            return res.json({ success: false, answered, failed, remaining: within.length - i, message: `הבוט עדיין לא מצליח לענות — ${failureReason(done.failure)}. עצרתי.` });
          }
        }
      }
      res.json({ success: true, answered, failed, remaining: within.length - i });
    } catch (e: any) {
      console.error("[WA] answer-missed failed:", e?.message || e);
      res.status(500).json({ success: false, message: e?.message || "נכשל" });
    }
  });

  // POST /api/bot-brain/continue { agentId, phone, note?, send? } — "🤖 המשך את השיחה" (Haim, 2026-12-06: שי wrote
  // "I booked אמירים" to the פרדס חנה number, the bot transferred him and then he said thanks — nobody carried on).
  // The bot picks the customer's WhatsApp chat up from where it stopped, with no new message from them.
  // Without `send`: a dry run — the bot's reply is shown (a test turn: reads the real chat and the CRM, books
  // and writes nothing, stored under its own test session). With `send`: the reply goes out on WhatsApp — only
  // inside Meta's 24h window since the customer's last message, and once per 10 minutes per customer.
  app.post("/api/bot-brain/continue", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    if (isStopped(agent)) return res.status(400).json({ success: false, message: "הבוט מסומן \"לא פעיל\" — צריך להפעיל אותו ברשימת הבוטים" });
    const phone = normalizeIsraeliPhone(String(req.body?.phone || ""));
    if (!phone) return res.status(400).json({ success: false, message: "מספר טלפון לא תקין" });
    const note = String(req.body?.note || "").trim().slice(0, 500) || undefined;
    try {
      const convs = await listConversations(String(agent.botId || ""), { phones9: [phone.slice(-9)] });
      const conv = convs.find((c: any) => c.sessionId === `wa_${phone}`);
      if (!conv || !conv.messages.length) return res.status(404).json({ success: false, message: "אין שיחת וואטסאפ עם הלקוח הזה אצל הבוט הזה" });
      const lastCustomer = [...conv.messages].reverse().find((m: any) => m.role === "user");
      const lastAt = lastCustomer ? Date.parse(lastCustomer.at) : 0;
      const windowOpen = !!lastAt && Date.now() - lastAt < 24 * 3600_000;
      if (!req.body?.send) {
        const out = await turnFor(agent, "test", { sessionId: `test_resume_${phone}`, phone, name: conv.name, resume: { note, historyFrom: `wa_${phone}` } });
        return res.json({ success: true, dryRun: true, windowOpen, reply: out.reply, options: out.options, notes: out.notes, timing: out.timing });
      }
      if (!windowOpen) return res.status(409).json({ success: false, message: "עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח — וואטסאפ מאפשרת רק תבנית מאושרת" });
      const config = await effectiveWhatsappConfig(agent);
      const phoneNumberId = String(config?.phoneNumberId || "").trim();
      const token = String(config?.systemUserAccessToken || "").trim();
      if (!phoneNumberId || !token) return res.status(400).json({ success: false, message: "לבוט הזה אין חיבור וואטסאפ" });
      if (!(await claimWaMessage(`resume_${phone}_${Math.floor(Date.now() / 600_000)}`))) return res.status(409).json({ success: false, message: "הבוט כבר המשיך את השיחה הזו ב-10 הדקות האחרונות" });
      const msg = { id: `resume_${Date.now()}`, from: phone, name: conv.name, phoneNumberId, type: "text", text: "", raw: {} } as unknown as IncomingWa;
      const done = await answerOnWhatsApp(agent, msg, token, Promise.resolve(), undefined, Date.now() + 40000, undefined, { note });
      if (!done.sent || done.failure) return res.status(502).json({ success: false, message: `לא נשלח: ${failureReason(done.failure || "nothing sent")}` });
      res.json({ success: true, sent: done.sent });
    } catch (e: any) {
      console.error("[WA] continue failed:", e?.message || e);
      res.status(500).json({ success: false, message: e?.message || "נכשל" });
    }
  });

  // GET /api/bot-brain/calendar-events?agentId=… — the events the bot reads from the branch calendar
  // right now (what it answers "when are the aid days?" from), so the owner can see what it sees
  app.get("/api/bot-brain/calendar-events", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.query.agentId);
    if (!agent) return;
    const crm = crmFor(agent);
    if (!crm) return res.json({ success: true, linked: false, events: [] });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
    const until = new Date(Date.parse(`${today}T00:00:00Z`) + 120 * 86400000).toISOString().slice(0, 10);
    try {
      const r = await crm({ action: "events", from: today, to: until });
      res.json({ success: true, linked: true, configured: r?.configured !== false, events: r?.events || [] });
    } catch (e: any) {
      res.json({ success: false, linked: true, message: e?.message || "קריאת היומן נכשלה", events: [] });
    }
  });

  // GET /api/bot-brain/voice-prompt?agentId=…&purpose=new_lead|confirm — the same knowledge as a
  // prompt for the voice bot, for that kind of call
  app.get("/api/bot-brain/voice-prompt", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.query.agentId);
    if (!agent) return;
    const purpose = (VOICE_PURPOSES as string[]).includes(String(req.query.purpose)) ? (String(req.query.purpose) as VoicePurpose) : "general";
    const [brain, lessons, brainText] = await Promise.all([getBrain(agent.id), listLessons(agent.id), brainTextFor(agent)]);
    const own = brain.voicePrompts?.[purpose]?.trim() || "";
    res.json({
      success: true,
      prompt: voicePrompt(agent, brain, lessons, brainText, purpose), // as a call gets it (the live parts filled)
      template: own || voicePromptTemplate(agent, brain, lessons, brainText, purpose), // what the edit box shows
      edited: !!own,
      firstMessage: voiceFirstMessage(agent, purpose),
    });
  });

  // POST /api/bot-brain/voice-prompt { agentId, purpose, prompt } — the owner's own version of that
  // call's prompt (Haim, 2026-10-26: "צריך אפשרות לערוך"); prompt "" / null = back to the automatic one.
  // Saved on its own (not with the whole brain), so the screen's other saves never undo it.
  app.post("/api/bot-brain/voice-prompt", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const purpose = String(req.body?.purpose || "");
    if (!(VOICE_PURPOSES as string[]).includes(purpose)) return res.status(400).json({ success: false, message: "סוג שיחה לא ידוע" });
    const text = String(req.body?.prompt || "").replace(/\r\n/g, "\n").trim().slice(0, 60000);
    try {
      const current = await getBrain(agent.id);
      const voicePrompts = { ...(current.voicePrompts || {}) };
      if (text) voicePrompts[purpose] = text;
      else delete voicePrompts[purpose];
      await saveBrain({ ...current, voicePrompts });
      res.json({ success: true, edited: !!text });
    } catch (e: any) {
      console.error("[BOT] saving the voice prompt failed:", e);
      res.status(500).json({ success: false, message: BRAIN_SAVE_FAILED });
    }
  });

  // POST /api/bot-brain/voice-prompt/ai-edit { agentId, purpose, prompt, instruction } — the owner says
  // what to change ("להוריד את התמונות", "בשישי התור האחרון 13:40") and the AI rewrites the prompt.
  // Nothing is saved: the screen shows the result in the edit box, the owner saves it.
  app.post("/api/bot-brain/voice-prompt/ai-edit", requireAuth, async (req: any, res: any) => {
    const agent = ownAgentOr403(req, res, req.body?.agentId);
    if (!agent) return;
    const prompt = String(req.body?.prompt || "").slice(0, 60000);
    const instruction = String(req.body?.instruction || "").trim().slice(0, 2000);
    if (!prompt.trim() || !instruction) return res.status(400).json({ success: false, message: "חסר פרומפט או מה לשנות" });
    const ai = await geminiFor(agentTenant(agent) || undefined);
    if (!ai) return res.status(503).json({ success: false, message: "AI לא מוגדר בשרת" });
    try {
      const response = await generateWithFallback(ai, {
        model: "gemini-3.5-flash",
        contents: [{
          role: "user",
          parts: [{
            text:
              "זה פרומפט של סוכן קולי (שיחת טלפון) של עסק. בעל העסק ביקש לשנות בו משהו. החזר את הפרומפט המלא אחרי השינוי — " +
              "שנה רק את מה שביקש, ושאר הטקסט נשאר מילה במילה. אל תוסיף מידע שלא כתוב ושלא ביקש.\n" +
              "המקומות {{booking_hours}}, {{events}}, {{customer_name}}, {{customer_context}}, {{appointment_when}}, {{today}} מתמלאים לבד בכל שיחה — " +
              "השאר אותם בדיוק במקומם (אלא אם ביקש במפורש להוריד אחד מהם).\n" +
              "{{booking_hours}} הוא שעות הקבלה והתור האחרון בכל יום, מתוך \"כרטיס סניף\" בפורטל (שעות לקביעת תורים), וגובר על שעות שכתובות בטקסט. " +
              "אם הבקשה היא לשנות שעות קבלה / תור אחרון — שנה גם את השעות שכתובות בטקסט, וב-note כתוב לבעל העסק בעברית שכדי שזה יעבוד צריך לשנות גם את השעות ב\"כרטיס סניף\" בפורטל (ואורך התור ב-BotApp קובע את התור האחרון). " +
              "אחרת note ריק.\n\n" +
              `מה לשנות: ${instruction}\n\nהפרומפט:\n${prompt}`,
          }],
        }],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: { prompt: { type: Type.STRING }, note: { type: Type.STRING } },
            required: ["prompt"],
          },
        },
      });
      const parsed = JSON.parse(response.text || "{}");
      const next = String(parsed.prompt || "").trim();
      if (next.length < Math.min(200, prompt.trim().length / 3)) throw new Error("the answer is too short");
      res.json({ success: true, prompt: next, note: String(parsed.note || "").trim() });
    } catch (e: any) {
      console.error("[BOT] voice prompt AI edit failed:", e);
      res.status(500).json({ success: false, message: "התיקון עם AI נכשל, נסו שוב" });
    }
  });

  // POST /api/crm/voice-prompt { purpose } — the CRM, before an AI voice call (Haim, 2026-10-26: the
  // voice bot talks from the smart bot's knowledge, per business). Server-to-server: "x-crm-token"
  // signed with SSO_SHARED_SECRET (typ 'voice-prompt', the portal business id). The business's bot:
  // the one on that business (the one answering WhatsApp here first, then the web, then any).
  app.post("/api/crm/voice-prompt", async (req: any, res: any) => {
    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) return res.status(500).json({ error: "sso-not-configured" });
    let payload: any;
    try {
      payload = jwt.verify(String(req.headers["x-crm-token"] || ""), secret);
    } catch {
      return res.status(401).json({ error: "invalid-token" });
    }
    if (payload?.typ !== "voice-prompt" || !payload?.portalTenantId) return res.status(401).json({ error: "invalid-token" });
    const purpose = (VOICE_PURPOSES as string[]).includes(String(req.body?.purpose)) ? (String(req.body.purpose) as VoicePurpose) : "new_lead";
    const found = await businessBot(String(payload.portalTenantId));
    if (!found) return res.status(404).json({ error: "no-bot", message: "לעסק הזה אין בוט ב-BotApp" });
    const { agent, brain } = found;
    const [lessons, brainText] = await Promise.all([listLessons(agent.id), brainTextFor(agent)]);
    // The network's other branches (Haim, 2026-12-05 — the אמירים voice bot said there is no פרדס חנה branch;
    // any branch, including ones added later — שלומי soon): from the CRM's list, so no business needs a note.
    // The same section the chat bot gets (networkSection): each branch's address and days, and when to offer it.
    const net = await networkFor(agent);
    const branchesSection = net ? networkSection(net, true) : "";
    res.json({
      agentId: agent.id,
      botName: agent.name || "",
      prompt: [voicePrompt(agent, brain, lessons, brainText, purpose, !!req.body?.withTools), branchesSection].filter(Boolean).join("\n\n"),
      firstMessage: voiceFirstMessage(agent, purpose),
      // added at the end of an agent's own prompt (the CRM's new-lead calls keep the ElevenLabs prompt):
      // speaking without gender + the hours and each day's last appointment
      hoursSection: [`${VOICE_SPEECH_SECTION}\n\n${voiceHoursSection(brain)}`, branchesSection].filter(Boolean).join("\n\n"),
    });
  });

  // A portal business's bot: the one on that business answering WhatsApp here first, then the web, then any
  async function businessBot(portalTenantId: string): Promise<{ agent: any; brain: any } | null> {
    const agents = readAgents().filter((a: any) => agentTenant(a) === portalTenantId);
    if (!agents.length) return null;
    const brains = await Promise.all(agents.map((a: any) => getBrain(a.id)));
    const rank = (i: number) => (brains[i].nativeWhatsapp ? 0 : brains[i].nativeWeb ? 1 : 2);
    const i = agents.map((_: any, k: number) => k).sort((a: number, b: number) => rank(a) - rank(b))[0];
    return { agent: agents[i], brain: brains[i] };
  }

  // POST /api/voice-tools/:tool?b=<portal business> — ElevenLabs calls this during a call (the CRM's
  // confirmation agent's webhook tools: free_slots / move_appointment / cancel_appointment, botEngine.ts
  // voiceTool). The key is per business: "x-voice-key" = HMAC-SHA256(SSO_SHARED_SECRET,
  // "voice-tools|<portal business>") — the CRM puts it on the tools when it creates the agent.
  app.post("/api/voice-tools/:tool", async (req: any, res: any) => {
    const secret = process.env.SSO_SHARED_SECRET;
    const business = String(req.query.b || "");
    if (!secret || !business) return res.status(401).json({ ok: false, error: "unauthorized" });
    const expected = crypto.createHmac("sha256", secret).update(`voice-tools|${business}`).digest("hex");
    const given = String(req.headers["x-voice-key"] || "");
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      return res.status(401).json({ ok: false, error: "unauthorized" });
    }
    const found = await businessBot(business);
    const crm = found ? crmFor(found.agent) : null;
    if (!found || !crm) return res.json({ ok: false, say_instead: "הצוות יחזור בהקדם לתאם" });
    try {
      const out = await voiceTool(String(req.params.tool), req.body || {}, found.brain, crm, branchFor(found.agent), branchFor(found.agent, true));
      console.log(`[voice tools] ${business} ${req.params.tool}:`, JSON.stringify(out).slice(0, 300));
      res.json(out);
    } catch (e: any) {
      console.warn(`[voice tools] ${business} ${req.params.tool} failed:`, e?.message);
      // the reason stays in the log; the agent only gets something to say
      res.json({ ok: false, say_instead: "לא הצלחנו לעדכן את התור כרגע — הצוות יחזור בהקדם לתאם" });
    }
  });

  // The bot's own conversations as chat records ({ sessionId, message: { type, content } … }, the shape
  // the chats screen reads), with the notes for the staff in them (ids "staffnote-<kind>-…").
  async function nativeChatRecords(botId: string, opts: { phones9?: string[] } = {}): Promise<any[]> {
    const [convs, notes] = await Promise.all([listConversations(botId, { phones9: opts.phones9 }), listNotes(botId, 500)]);
    const out: any[] = [];
    const sessions = new Set<string>();
    for (const c of convs) {
      sessions.add(c.sessionId);
      for (const m of c.messages) {
        out.push({
          id: `native_${m.id}`,
          sessionId: c.sessionId,
          botId,
          phone: c.phone,
          name: c.name,
          userName: c.name,
          userPhone: c.phone,
          channel: c.channel,
          message: {
            type: m.role === "bot" ? "ai" : "human",
            content: m.role === "bot" ? JSON.stringify({ reply: m.text, options: m.options || [], ...(m.images?.[0] ? { image: m.images[0] } : {}) }) : m.text,
          },
          timestamp: m.at,
          timestampKnown: true,
        });
      }
    }
    for (const n of notes) {
      if (!sessions.has(n.sessionId)) continue;
      const label = n.kind === "bug" ? "🐞 תקלה בבוט" : n.kind === "lesson" ? "🧠 הבוט למד" : "🙋 הערה לנציג";
      out.push({
        id: n.id,
        sessionId: n.sessionId,
        botId,
        phone: n.phone || "",
        name: n.name || "",
        userName: n.name || "",
        userPhone: n.phone || "",
        message: { type: "ai", content: JSON.stringify({ reply: `${label}: ${n.text}${n.doneAt ? " (טופל)" : ""}`, staffNote: n.kind }) },
        timestamp: n.createdAt,
        timestampKnown: true,
      });
    }
    return out;
  }

  // GET /api/bot-conversations?botId=… — merged into the chats screen next to n8n's
  app.get("/api/bot-conversations", requireAuth, async (req: any, res: any) => {
    const botId = String(req.query.botId || "").trim();
    const agent = findAgentByBotId(botId);
    if (!agent || !canAccessAgent(req.user, agent)) return res.status(403).json({ success: false });
    try {
      res.json({ success: true, data: await nativeChatRecords(botId) });
    } catch (e: any) {
      console.error("[BOT] reading conversations failed:", e);
      res.status(500).json({ success: false, data: [] });
    }
  });

  // Proxy payload POST to n8n Webhook. The business's frames from the portal are added to the media
  // section and prompt on the way (see siteFrames.ts), and the payload is kept so it can be re-sent
  // when the frames change.
  app.post("/api/sync", requireAuth, async (req: any, res) => {
    try {
      const rawPayload = req.body;
      const agent = findAgentByBotId(String(rawPayload?.["Bot ID"] || rawPayload?.botId || "").trim());
      const ownAgent = agent && canAccessAgent(req.user, agent) ? agent : null;
      const tenant = agentTenant(ownAgent);
      const payload = tenant ? await withSiteFrames(rawPayload, tenant) : rawPayload;

      // n8n's copy is a courtesy while it still answers something (Haim, 2026-12-27: it's being switched
      // off): the save here counts, a dead webhook doesn't fail it
      const n8nError = await postSyncToN8n(payload)
        .then(async (r) => (r.ok ? "" : `HTTP ${r.status} ${(await r.text().catch(() => "")).slice(0, 200)}`))
        .catch((e: any) => String(e?.message || e));
      if (n8nError) console.warn("[SERVER] n8n didn't take the agent's copy:", n8nError);
      if (n8nError && !ownAgent) {
        return res.status(404).json({ success: false, error: "הבוט לא נמצא ב-BotApp — שמרו אותו ונסו שוב" });
      }

      const syncedAt = new Date().toISOString();
      const framesSync = tenant ? { at: syncedAt, ...(await siteFramesCount(tenant)) } : undefined;
      // The frames that were sent are also kept in the agent's media section, so the screen shows them
      const topic = tenant ? await siteFramesTopic(tenant).catch(() => null) : null;
      let imagesInfo: string | undefined;
      if (ownAgent) {
        const allAgents = readAgents();
        const idx = allAgents.findIndex((a: any) => a.id === ownAgent.id);
        if (idx !== -1) {
          const images = agentImagesWithFrames(allAgents[idx], topic);
          if (images !== null) imagesInfo = images;
          allAgents[idx] = {
            ...allAgents[idx],
            n8nSync: { payload: rawPayload, syncedAt },
            ...(framesSync ? { framesSync } : {}),
            ...(topic !== null ? { framesTopic: topic } : {}),
            ...(imagesInfo !== undefined ? { imagesInfo } : {}),
          };
          saveAgents(allAgents);
        }
      }
      return res.json({
        success: true,
        n8n: !n8nError,
        ...(ownAgent && framesSync ? { framesStatus: framesSync } : {}),
        ...(imagesInfo !== undefined ? { imagesInfo } : {}),
      });

    } catch (err: any) {
      console.error("[SERVER] Failed to proxy sync:", err);
      return res.status(500).json({
        success: false,
        error: "שגיאה פנימית בשרת בעת סנכרון",
        details: err?.message || String(err),
      });
    }
  });

  // The portal's "בוטים" screen (super admin): which business each agent belongs to, and moving an
  // agent to another business (or none). Server-to-server: a short-lived JWT signed with
  // SSO_SHARED_SECRET — { typ: 'botapp-agents' } to list, { typ: 'botapp-agent-tenant', agentId,
  // tenantId (null = none) } to change. The agent's WhatsApp connection is untouched, so nothing is
  // written to any business's vault by a move.
  const portalClaims = (req: any, res: any, typ: string) => {
    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) {
      res.status(500).json({ error: "sso-not-configured" });
      return null;
    }
    try {
      const claims: any = jwt.verify(String(req.body?.token || ""), secret);
      if (claims?.typ !== typ) throw new Error("typ");
      return claims;
    } catch {
      res.status(401).json({ error: "invalid-token" });
      return null;
    }
  };

  app.post("/api/portal/agents", (req: any, res: any) => {
    if (!portalClaims(req, res, "botapp-agents")) return;
    res.json({
      agents: readAgents().map((a: any) => ({
        id: String(a.id || ""),
        botId: String(a.botId || ""),
        businessName: String(a.businessName || ""),
        status: String(a.status || ""),
        agentEmail: String(a.agentEmail || ""),
        tenantId: a.tenantId != null ? String(a.tenantId) : null,
        phoneNumberId: String(a.whatsappConfig?.phoneNumberId || ""),
      })),
    });
  });

  app.post("/api/portal/agents/tenant", (req: any, res: any) => {
    const claims = portalClaims(req, res, "botapp-agent-tenant");
    if (!claims) return;
    const agentId = String(claims.agentId || "");
    const tenantId = claims.tenantId != null && String(claims.tenantId) !== "" ? String(claims.tenantId) : undefined;
    const allAgents = readAgents();
    const idx = allAgents.findIndex((a: any) => a.id === agentId);
    if (idx === -1) return res.status(404).json({ error: "agent-not-found" });
    allAgents[idx] = { ...allAgents[idx], tenantId };
    if (!saveAgents(allAgents)) return res.status(500).json({ error: "write-failed" });
    res.json({ ok: true, agentId, tenantId: tenantId ?? null });
  });

  // The portal calls this after a business's website frames changed (added / hidden / deleted):
  // each of the business's agents is re-sent to n8n — its last sync, with the current frames.
  // Server-to-server: a short-lived JWT { typ: 'site-frames-changed', tenantId } signed with
  // SSO_SHARED_SECRET.
  app.post("/api/portal/site-frames-changed", async (req: any, res: any) => {
    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) return res.status(500).json({ error: "sso-not-configured" });
    let claims: any;
    try {
      claims = jwt.verify(String(req.body?.token || ""), secret);
    } catch {
      return res.status(401).json({ error: "invalid-token" });
    }
    const tenant = claims?.tenantId != null ? String(claims.tenantId) : "";
    if (claims?.typ !== "site-frames-changed" || !tenant) return res.status(400).json({ error: "bad-request" });

    forgetSiteFrames(tenant);
    // Every agent of the business shows the new list in its media section, synced to n8n or not
    const topic = await siteFramesTopic(tenant).catch(() => null);
    if (topic !== null) {
      saveAgents(
        readAgents().map((a: any) => {
          if (agentTenant(a) !== tenant) return a;
          const images = agentImagesWithFrames(a, topic);
          return { ...a, framesTopic: topic, ...(images !== null ? { imagesInfo: images } : {}) };
        })
      );
    }
    const agents = readAgents().filter((a: any) => agentTenant(a) === tenant && a.n8nSync?.payload);
    const results = await Promise.all(
      agents.map(async (a: any) => {
        try {
          const r = await postSyncToN8n(await withSiteFrames(a.n8nSync.payload, tenant));
          return { id: a.id, botId: a.botId, ok: r.ok, status: r.status };
        } catch (err: any) {
          return { id: a.id, botId: a.botId, ok: false, error: err?.message };
        }
      })
    );
    // The bot here reads the portal's frames itself (brainTextFor), so a copy n8n didn't take is no failure
    const sent = results.map((r) => r.id);
    if (sent.length) {
      const framesSync = { at: new Date().toISOString(), ...(await siteFramesCount(tenant)) };
      const allAgents = readAgents();
      saveAgents(allAgents.map((a: any) => (sent.includes(a.id) ? { ...a, framesSync } : a)));
    }
    console.log(`[SERVER] Re-synced ${results.length} agent(s) of business ${tenant} after a frames change:`, results);
    res.json({ ok: true, agents: results });
  });

  // --- HTML SCRAPER / SANITIZATION HELPER ---
  function extractDocumentLinks(html: string, baseUrl: string): string[] {
    const urls: string[] = [];
    try {
      const hrefRegex = /href=["']([^"'\s>]+)["']/gi;
      let match;
      while ((match = hrefRegex.exec(html)) !== null) {
        const link = match[1].trim();
        const isDoc = /\.(pdf|docx?|xlsx?|pptx?|epub|zip)/i.test(link) || 
                      /brochure|catalog|download|price-list|manual|spec-sheet|docs/i.test(link);
        
        if (isDoc && !link.startsWith("javascript:") && !link.startsWith("#") && !link.startsWith("mailto:") && !link.startsWith("tel:")) {
          let absoluteUrl = link;
          if (!/^https?:\/\//i.test(link)) {
            try {
              absoluteUrl = new URL(link, baseUrl).href;
            } catch {
              continue;
            }
          }
          if (!urls.includes(absoluteUrl)) {
            urls.push(absoluteUrl);
          }
        }
      }
    } catch (e) {
      console.error("[SERVER] Error extracting document links:", e);
    }
    return urls.slice(0, 10);
  }

  function extractCleanText(html: string): string {
    let text = html.replace(/<(script|style|svg|noscript|header|footer|nav)[^>]*>([\s\S]*?)<\/\1>/gi, " ");
    text = text.replace(/<!--[\s\S]*?-->/g, " ");
    text = text.replace(/<\/?[a-z0-9]+[^>]*>/gi, " ");
    text = text
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    text = text.replace(/\s+/g, " ").trim();
    return text.substring(0, 12000); // 12,000 characters limit
  }

  function extractInternalPageLinks(html: string, baseUrl: string): string[] {
    const pageUrls: string[] = [];
    try {
      const hrefRegex = /href=["']([^"'\s>]+)["']/gi;
      let match;
      const cleanBaseUrl = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
      let baseHostname = "";
      try {
        baseHostname = new URL(baseUrl).hostname.replace("www.", "");
      } catch {
        return [];
      }
      
      while ((match = hrefRegex.exec(html)) !== null) {
        const link = match[1].trim();
        if (!link || link.startsWith("javascript:") || link.startsWith("#") || link.startsWith("mailto:") || link.startsWith("tel:")) {
          continue;
        }
        
        // Skip obvious document or static assets
        if (/\.(pdf|docx?|xlsx?|pptx?|epub|zip|png|jpe?g|gif|css|js|svg)$/i.test(link)) {
          continue;
        }

        let absoluteUrl = link;
        if (!/^https?:\/\//i.test(link)) {
          try {
            absoluteUrl = new URL(link, cleanBaseUrl).href;
          } catch {
            continue;
          }
        }

        try {
          const linkHostname = new URL(absoluteUrl).hostname.replace("www.", "");
          if (linkHostname === baseHostname && absoluteUrl !== baseUrl && absoluteUrl !== cleanBaseUrl) {
            if (!pageUrls.includes(absoluteUrl)) {
              pageUrls.push(absoluteUrl);
            }
          }
        } catch {}
      }
    } catch (e) {
      console.error("[SERVER] Error extracting internal page links:", e);
    }
    return pageUrls;
  }

  // --- MODEL FALLBACK HELPER FOR GEMINI ---
  async function generateWithFallback(aiClient: any, params: any) {
    // If the primary model fails (e.g. Quota Exceeded/429/503), fall back to multiple highly available flash models
    const models = [params.model, "gemini-flash-latest", "gemini-3.1-flash-lite"];
    let lastError: any = null;
    
    for (const model of models) {
      if (!model) continue;
      try {
        console.log(`[SERVER] Querying Gemini using model: ${model}`);
        const runParams = { ...params, model };
        const response = await aiClient.models.generateContent(runParams);
        if (response) {
          console.log(`[SERVER] Success generating content with model: ${model}`);
          return response;
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[SERVER] Gemini execution failed with model ${model}, trying next if available. Error:`, err?.message || err);
      }
    }
    throw lastError || new Error("Gemini generation failed on all attempted models");
  }

  // ---------------- PUBLIC BOT CONFIG ROUTE FOR EMBEDDED WIDGETS ----------------
  app.get("/api/public/bot-config", async (req: any, res: any) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }

    try {
      const botId = (req.query.bot_id || req.query.botId || "").toString().trim();
      const allAgents = readAgents();

      let agent = allAgents.find((a: any) => (a.botId && String(a.botId) === botId) || (a.id && String(a.id) === botId));

      // A bot id nobody has: the widget keeps what its own script tag says
      if (botId && !agent) return res.status(404).json({ error: "unknown bot" });

      // What the agent itself lacks is taken from its last sync's copy
      const synced: any = agent?.n8nSync?.payload || null;

      const getVal = (keys: string[]): string => {
        if (!synced) return "";
        for (const k of keys) {
          if (synced[k] !== undefined && synced[k] !== null) {
            return String(synced[k]).trim();
          }
        }
        return "";
      };

      const title = agent?.businessName || getVal(["businessName", "שם העסק"]) || agent?.name || agent?.title || "בוט עסק חכם";
      const welcomeMessage = agent?.welcomeMessage || getVal(["FirstMessage", "firstMessage", "welcomeMessage", "הודעת פתיחה", "First Message"]);
      const conversationFlow = agent?.conversationFlow || getVal(["conversationFlow", "זרימת שיחה", "תסריט שיחה", "Conversation Flow"]);
      const whatsappNumber = agent?.ownerPhone || getVal(["ownerPhone", "טלפון בעל העסק", "phone", "whatsappNumber", "Owner Phone"]) || agent?.whatsappNumber || agent?.phone || "972552502584";

      if (!agent && allAgents.length > 0) {
        agent = allAgents[0];
      }

      const finalBotId = botId || getVal(["botId", "Bot ID"]) || agent?.botId || agent?.id || "bot_generic";
      const finalTitle = title || agent?.businessName || agent?.name || "בוט עסק חכם";
      const finalWelcome = welcomeMessage || agent?.welcomeMessage || "";
      const finalFlow = conversationFlow || agent?.conversationFlow || "";
      const finalWa = whatsappNumber || agent?.ownerPhone || "972552502584";

      return res.json({
        botId: finalBotId,
        title: finalTitle,
        welcomeMessage: finalWelcome,
        conversationFlow: finalFlow,
        whatsappNumber: finalWa,
        themeColor: agent?.themeColor || "#0047AB"
      });
    } catch (err: any) {
      console.error("[SERVER] Error fetching public bot config:", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // ---------------- PUBLIC DEMO BOT CREATION ROUTE ----------------
  // Website explorer for the agent wizard: scrapes the site (home page + a few internal pages) and
  // returns the text plus a short AI summary. Called by "סרוק את האתר" in the prompt builder.
  const fetchPageHtml = async (targetUrl: string, timeoutMs: number): Promise<string> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetchPublic(targetUrl, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "he-IL,he;q=0.9,en-US;q=0.8"
        }
      });
      return r.ok ? await r.text() : "";
    } catch (e: any) {
      console.warn(`[EXPLORE] Failed fetching ${targetUrl}:`, e?.message || e);
      return "";
    } finally {
      clearTimeout(timeoutId);
    }
  };

  // Don't let the scraper be pointed at the server's own network
  const isPrivateHost = (hostname: string) =>
    /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd])/i.test(hostname) ||
    hostname.endsWith(".internal") || hostname.endsWith(".local");

  // Scrapes a site: home page + up to 3 internal pages + links to documents. Shared by the wizard's
  // explorer and by "עדכן מהאתר" on an existing agent.
  const scrapeWebsite = async (rawUrl: string): Promise<
    { ok: true; url: string; hostname: string; scrapedText: string; pageCount: number; images: SiteImage[]; faqs: SiteFaq[] } | { ok: false; status: number; error: string }
  > => {
    let url = String(rawUrl || "").trim();
    if (!url) return { ok: false, status: 400, error: "אנא הזן כתובת אתר" };
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, status: 400, error: "כתובת האתר אינה תקינה" };
    }
    if (isPrivateHost(parsed.hostname)) {
      return { ok: false, status: 400, error: "לא ניתן לסרוק כתובת פנימית" };
    }

    const mainHtml = await fetchPageHtml(url, 10000);
    if (!mainHtml) {
      return { ok: false, status: 200, error: "לא הצלחנו לטעון את האתר. ייתכן שהוא חוסם סריקה, איטי מדי או שהכתובת שגויה — אפשר להדביק את הטקסט ידנית." };
    }

    const mainText = extractCleanText(mainHtml);
    const parts: string[] = [mainText];
    const subPages = extractInternalPageLinks(mainHtml, url).slice(0, 3);
    const [subHtmls, llmsTxt] = await Promise.all([
      Promise.all(subPages.map((p) => fetchPageHtml(p, 6000))),
      // A site's own summary for AI readers (llmstxt.org) — the cleanest copy of its content
      fetchPageHtml(new URL("/llms.txt", url).href, 5000),
    ]);
    // A JavaScript app answers every path with the same page: don't count it twice
    const subTexts = subHtmls.map((html) => {
      const t = html ? extractCleanText(html) : "";
      return t === mainText ? "" : t;
    });
    subTexts.forEach((t, i) => { if (t) parts.push(`--- ${subPages[i]} ---\n${t}`); });
    if (llmsTxt && !/^\s*</.test(llmsTxt)) parts.unshift(`--- סיכום האתר (llms.txt) ---\n${llmsTxt.substring(0, 10000)}`);
    const faqs = mergeFaqs(...[mainHtml, ...subHtmls].map((html) => (html ? extractJsonLdFaq(html) : [])));

    // Images: home page first (a carousel at the top stays first), then the internal pages. A site
    // built as a JavaScript app has (almost) none in its HTML, so its script bundle is read too.
    let images = mergeSiteImages(
      extractImageCandidates(mainHtml, url),
      ...subHtmls.map((html, i) => (html ? extractImageCandidates(html, subPages[i]) : []))
    );
    if (images.length < 3) images = await extractImagesFromScripts(mainHtml, url, fetchPageHtml, images);
    const docLinks = extractDocumentLinks(mainHtml, url);
    if (docLinks.length) parts.push(`קישורים למסמכים/ברושורים:\n${docLinks.join("\n")}`);
    return {
      ok: true,
      url,
      hostname: parsed.hostname,
      scrapedText: parts.join("\n\n").substring(0, 20000),
      pageCount: 1 + subTexts.filter(Boolean).length,
      images,
      faqs,
    };
  };

  const mergeFaqs = (...lists: SiteFaq[][]): SiteFaq[] => {
    const seen = new Set<string>();
    return lists.flat().filter((f) => (seen.has(f.q) ? false : (seen.add(f.q), true)));
  };

  // Gemini sometimes writes a line break inside a JSON string as an escaped "\\n" (it then shows as
  // a literal \n in the prompt). Turns those back into line breaks in every string of the answer.
  const withRealNewlines = (value: any): any => {
    if (typeof value === "string") return value.replace(/(?:\\r)?\\n/g, "\n");
    if (Array.isArray(value)) return value.map(withRealNewlines);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withRealNewlines(v)]));
    return value;
  };

  // A Vercel function is cut at 60s (vercel.json), answering with a bare 504. The website routes keep
  // their own budget below that: an AI step that doesn't answer in time is skipped, not waited for.
  const WEBSITE_ROUTE_BUDGET_MS = 50000;
  const withinMs = <T,>(promise: Promise<T>, ms: number, onTimeout: () => T): Promise<T> => {
    let timer: any;
    const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(onTimeout()), Math.max(0, ms)); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };

  // The site's images as the media section's website topic ("" when none is worth showing)
  const websiteImagesTopicFor = async (aiClient: any, scraped: { url: string; scrapedText: string; images: SiteImage[] }, businessName: string, timeoutMs?: number) => {
    const described = await describeSiteImages(aiClient, generateWithFallback, scraped.images, scraped.scrapedText, businessName, timeoutMs);
    return { topic: websiteImagesTopic(described, scraped.url, businessName), count: described.length, found: scraped.images.length };
  };

  // The hosted demo page of a visitor's business (/start, /d/<id>) — demo.ts. Its AI runs on the key of
  // SmartEsek's own business (portal 3; Haim, 2027-01-02), capped there. DEMO_ENABLED=0 turns demos off
  // (the page then says to write to us); nothing has to be set for them to work.
  registerDemoRoutes(app, {
    ai: async () => {
      if (process.env.DEMO_ENABLED === "0") return null;
      const client = await geminiFor("3");
      return client && ((params: any) => generateWithFallback(client, params));
    },
    onProgress: (demo) => demoProgress(myBotDeps, demo),
  });

  registerMyBotRoutes(app, myBotDeps);

  app.post("/api/ai/explore-website", requireAuth, async (req: any, res: any) => {
    const startedAt = Date.now();
    try {
      const scraped = await scrapeWebsite(req.body?.url);
      if ("error" in scraped) return res.status(scraped.status).json({ success: false, error: scraped.error });
      const { scrapedText } = scraped;

      // The site's images (with descriptions) for the new bot's media section, alongside the summary
      const imagesPromise = geminiFor(req.user?.tenantId)
        .then((client) => websiteImagesTopicFor(client, scraped, String(req.body?.businessName || ""), WEBSITE_ROUTE_BUDGET_MS - (Date.now() - startedAt) - 10000))
        .catch((e: any) => {
          console.warn("[EXPLORE] Collecting the site's images failed:", e?.message || e);
          return { topic: "", count: 0, found: scraped.images.length };
        });

      let analysis = `נסרקו ${scraped.pageCount} עמודים מהאתר ${scraped.hostname}. הטקסט ישמש לבניית השכל של הבוט.`;
      if (ai) {
        try {
          const response: any = await withinMs(generateWithFallback(ai, {
            model: "gemini-3.5-flash",
            contents:
              "לפניך טקסט שנסרק מאתר של עסק. כתוב בעברית סיכום קצר (עד 8 שורות) למי שבונה בוט מכירות/שירות לעסק: " +
              "מה העסק עושה, מוצרים ושירותים עיקריים, מחירים אם מופיעים, קהל יעד, ופרטי קשר/כתובת אם מופיעים. " +
              "אל תמציא מידע שלא מופיע בטקסט.\n\n" + scrapedText.substring(0, 12000)
          }), WEBSITE_ROUTE_BUDGET_MS - (Date.now() - startedAt) - 2000, () => null);
          if (response?.text) analysis = response.text.trim();
        } catch (e: any) {
          console.warn("[EXPLORE] AI summary failed, returning scrape only:", e?.message || e);
        }
      }

      const images = await withinMs(imagesPromise, WEBSITE_ROUTE_BUDGET_MS - (Date.now() - startedAt), () => ({ topic: "", count: 0, found: scraped.images.length }));
      return res.json({ success: true, url: scraped.url, scrapedText, analysis, imagesTopic: images.topic, imagesCount: images.count, imagesFound: images.found, siteFaqs: scraped.faqs });
    } catch (err: any) {
      console.error("[EXPLORE] Error:", err);
      return res.status(500).json({ success: false, error: "שגיאה בסריקת האתר" });
    }
  });

  // "עדכן מהאתר" on an existing agent: re-scrapes the business's site and rewrites only the knowledge
  // blocks (services/prices, audience, FAQ, links) so they match the site again, and replaces the
  // website topic in the media section with the site's current images. Identity, welcome message,
  // flow, style, rules, escalation and the rest of the media are never touched. Nothing is saved here: the
  // browser applies the changes to the editor, and the user reviews and saves (with undo).
  const WEBSITE_KNOWLEDGE_PARTS: Record<string, string> = {
    coursesInfo: "מה אני מוכר — שירותים/מוצרים/קורסים",
    kidsCourses: "קהל יעד וסיגמנטים מיוחדים",
    faqAnswers: "שאלות פופולריות (FAQ)",
    syllabusLinks: "ברושורים, חומרי מידע וקישורים",
  };

  app.post("/api/ai/refresh-from-website", requireAuth, async (req: any, res: any) => {
    const startedAt = Date.now();
    const msLeft = () => WEBSITE_ROUTE_BUDGET_MS - (Date.now() - startedAt);
    try {
      const { businessName, parts } = req.body || {};
      const safeParts = parts || {};

      const ai = await geminiFor(req.user?.tenantId);
      if (!ai) {
        return res.status(503).json({ success: false, error: "שירות ה-AI אינו זמין כרגע, לא ניתן לעדכן מהאתר" });
      }

      const scraped = await scrapeWebsite(req.body?.url);
      if ("error" in scraped) return res.status(scraped.status).json({ success: false, error: scraped.error });

      const partKeys = Object.keys(WEBSITE_KNOWLEDGE_PARTS);
      const currentPartsBlock = partKeys
        .map(k => `--- ${WEBSITE_KNOWLEDGE_PARTS[k]} (מפתח: ${k}) ---\n${safeParts[k] || "(ריק, אין תוכן קיים)"}`)
        .join("\n\n");

      const promptToModel =
        "אתה עוזר פיתוח AI ומומחה אפיון סוכני מכירות ושירות לצ'אט ו-WhatsApp.\n" +
        "לבוט קיים של עסק יש בלוקי ידע שנכתבו בעבר. בעל העסק עדכן את האתר שלו, ועליך לעדכן את בלוקי הידע כך שיתאימו לתוכן העדכני של האתר.\n\n" +
        `שם העסק: ${businessName || "לא צוין"}\n` +
        `כתובת האתר: ${scraped.url}\n\n` +
        "--- בלוקי הידע הנוכחיים של הבוט ---\n" +
        `${currentPartsBlock}\n\n` +
        "--- התוכן העדכני שנסרק מהאתר ---\n" +
        `${scraped.scrapedText}\n\n` +
        "כללים:\n" +
        "1. האתר הוא מקור האמת לעובדות: שירותים, מוצרים, מחירים, מבצעים, שעות פעילות, כתובת, פרטי קשר וקישורים. כשהאתר סותר את הבלוק — עדכן לפי האתר. שירות/מוצר שמופיע באתר וחסר בבלוק — הוסף.\n" +
        "2. שמור על מידע קיים שאינו מופיע באתר ואינו סותר אותו (בעל העסק הוסיף אותו ידנית). הסר מידע רק אם האתר מראה בבירור שהוא כבר לא נכון (למשל מחיר אחר, או שירות שהוחלף).\n" +
        "3. שמור על סגנון הכתיבה, המבנה והעימוד של כל בלוק. אל תמציא מידע שלא מופיע באתר או בבלוק הקיים.\n" +
        (scraped.faqs.length
          ? "4. את השאלות הנפוצות של האתר המערכת מוסיפה לבלוק faqAnswers בעצמה — אל תעתיק אותן. החזר faqAnswers רק אם תשובה שכבר כתובה בבלוק סותרת את האתר, ואז תקן רק אותה.\n"
          : "4. בלוק השאלות הנפוצות (faqAnswers): הוסף שאלות ותשובות שמופיעות באתר וחסרות בבלוק, בפורמט ש: / ת:.\n") +
        "5. החזר ב-changes טקסט מלא (לא דיף) רק לבלוקים שבאמת צריכים להשתנות. בלוק שאין בו שינוי — אל תחזיר אותו.\n" +
        "6. כתוב summary: הסבר קצר וברור בעברית לבעל העסק מה עודכן בכל בלוק (מה נוסף, מה שונה, מה הוסר). אם לא נמצא שום שינוי — כתוב זאת.\n\n" +
        "החזר אובייקט JSON תואם לסכימה שסופקה.";

      const changesProperties: Record<string, any> = {};
      partKeys.forEach(k => { changesProperties[k] = { type: Type.STRING }; });

      // The images are described in parallel with the text update (both are Gemini calls)
      // Downloading the images takes up to ~7s; Gemini then gets what's left of the budget
      const imagesPromise = websiteImagesTopicFor(ai, scraped, String(businessName || ""), msLeft() - 10000).catch((e: any) => {
        console.warn("[REFRESH-FROM-WEBSITE] Collecting the site's images failed:", e?.message || e);
        return { topic: "", count: 0, found: scraped.images.length };
      });
      const textPromise = generateWithFallback(ai, {
        model: "gemini-3.5-flash",
        contents: promptToModel,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              changes: { type: Type.OBJECT, properties: changesProperties }
            },
            required: ["summary", "changes"]
          }
        }
      });
      let textTimedOut = false;
      let parsed: any = { summary: "", changes: {} };
      const response: any = await withinMs(textPromise.catch((e: any) => {
        console.warn("[REFRESH-FROM-WEBSITE] Updating the knowledge blocks failed:", e?.message || e);
        return null;
      }), msLeft() - 2000, () => { textTimedOut = true; return null; });
      if (response?.text) {
        try {
          parsed = withRealNewlines(JSON.parse(response.text.trim()));
        } catch (e: any) {
          console.warn("[REFRESH-FROM-WEBSITE] Gemini's answer was not valid JSON:", e?.message || e);
          textTimedOut = true;
        }
      } else {
        textTimedOut = true;
      }
      const images = await withinMs(imagesPromise, msLeft(), () => ({ topic: "", count: 0, found: scraped.images.length }));

      const rawChanges = parsed.changes || {};
      const changes: Record<string, string> = {};
      partKeys.forEach(k => {
        const newVal = rawChanges[k];
        if (typeof newVal === "string" && newVal.trim() && newVal.trim() !== String(safeParts[k] || "").trim()) {
          changes[k] = newVal;
        }
      });

      // Every question of the site's FAQ ends up in the FAQ block, whatever the model returned
      let faqAdded = 0;
      if (scraped.faqs.length) {
        const faqBase = changes.faqAnswers ?? String(safeParts.faqAnswers || "");
        const faqNext = withSiteFaq(faqBase, scraped.faqs);
        if (faqNext !== faqBase) {
          faqAdded = faqNext.split("\nש: ").length - faqBase.split("\nש: ").length;
          changes.faqAnswers = faqNext;
        }
      }

      // The media section's website topic is replaced with the site's current images. When none were
      // found (the site blocked them, a hiccup) the previous topic stays rather than being wiped.
      let summary = textTimedOut
        ? "בלוקי הידע (שירותים, קהל יעד, קישורים) לא עודכנו הפעם — ה-AI לא הספיק לענות בזמן. אפשר ללחוץ שוב על \"עדכן מהאתר\"."
        : String(parsed.summary || "").trim();
      if (faqAdded > 0) summary += `${summary ? "\n" : ""}שאלות פופולריות (FAQ): נוספו ${faqAdded} שאלות ותשובות מהאתר שלא היו בבוט.`;
      if (images.topic) {
        const currentImages = String(safeParts.imagesInfo || "");
        const nextImages = withWebsiteImagesTopic(currentImages, images.topic);
        if (nextImages.trim() !== currentImages.trim()) {
          changes.imagesInfo = nextImages;
          summary += `${summary ? "\n" : ""}תמונות וגלריית מדיה: עודכנו ${images.count} תמונות מהאתר עם תיאור לכל אחת, והבוט יצרף אותן לתשובות רלוונטיות.`;
        }
      } else {
        summary += `${summary ? "\n" : ""}${images.found
          ? `נמצאו באתר ${images.found} קבצי תמונה, אבל אף אחד מהם לא מתאים להצגה ללקוח (לוגואים/אייקונים) או שלא ניתן היה להוריד אותם`
          : "לא נמצאו באתר קבצי תמונה — ייתכן שהתמונות/הקרוסלה מצוירות בקוד ולא כקבצי תמונה"}; התמונות הקיימות בבוט לא שונו.`;
      }

      return res.json({
        success: true,
        url: scraped.url,
        pageCount: scraped.pageCount,
        imagesCount: images.count,
        imagesFound: images.found,
        faqCount: scraped.faqs.length,
        changes,
        touchedParts: Object.keys(changes),
        summary
      });
    } catch (err: any) {
      console.error("[REFRESH-FROM-WEBSITE] Error:", err);
      return res.status(500).json({ success: false, error: "שגיאה בעדכון הבוט מהאתר", details: err?.message || String(err) });
    }
  });

  app.post("/api/public/create-demo-bot", async (req, res) => {
    try {
      let { url, phone, agentType, additionalContext, agentName } = req.body;
      if (!url || typeof url !== "string") {
        return res.status(400).json({ success: false, error: "אנא ספק כתובת אתר URL תקינה" });
      }

      url = url.trim();
      if (!/^https?:\/\//i.test(url)) {
        url = "https://" + url;
      }

      const activeAgentType = agentType === "support" ? "support" : "sales";
      const hasAdditionalContext = additionalContext && typeof additionalContext === "string" && additionalContext.trim().length > 0;
      const finalAgentName = agentName && typeof agentName === "string" && agentName.trim().length > 0 ? agentName.trim() : "נציג העסק";

      // 1. Clean and normalize phone number if provided
      let ownerPhone = "972547866119"; // Default value
      if (phone && phone.trim()) {
        const phoneClean = phone.replace(/\D/g, "");
        // Basic Hebrew verification
        let isValid = false;
        if (phoneClean.startsWith("05") && phoneClean.length === 10) {
          isValid = true;
          ownerPhone = "972" + phoneClean.substring(1);
        } else if (phoneClean.startsWith("5") && phoneClean.length === 9) {
          isValid = true;
          ownerPhone = "972" + phoneClean;
        } else if (phoneClean.startsWith("9725") && phoneClean.length === 12) {
          isValid = true;
          ownerPhone = phoneClean;
        } else if (phoneClean.length >= 9 && phoneClean.length <= 15) {
          isValid = true;
          ownerPhone = phoneClean;
        }

        if (!isValid) {
          return res.status(400).json({ 
            success: false, 
            error: "מספר הטלפון שהוזן אינו תקין. אנא ודא שהזנת מספר נייד ישראלי או בינלאומי תקין." 
          });
        }
      }

      console.log(`[PUBLIC DEMO] Creating demo bot for URL: ${url}, Phone: ${ownerPhone}, Type: ${activeAgentType}, Agent Name: ${finalAgentName}, Additional text length: ${hasAdditionalContext ? additionalContext.trim().length : 0}`);

      // 2. Scrape website content with deep research crawl over subpages
      let scrapedText = "";
      let brochureLinks: string[] = [];
      try {
        console.log(`[SCRAPER] Scrape main URL started for: ${url}`);
        
        // Helper to crawl a single page securely
        const crawlPage = async (targetUrl: string): Promise<{ text: string; links: string[] }> => {
          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000); // 6 seconds timeout per subpage
            const fetchResponse = await fetch(targetUrl, {
              signal: controller.signal,
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "he-IL,he;q=0.9,en-US;q=0.8"
              }
            });
            clearTimeout(timeoutId);
            if (fetchResponse.ok) {
              const html = await fetchResponse.text();
              const links = extractDocumentLinks(html, targetUrl);
              const text = extractCleanText(html);
              return { text, links };
            }
          } catch (e: any) {
            console.warn(`[SCRAPER] Failed crawling page ${targetUrl}:`, e?.message || e);
          }
          return { text: "", links: [] };
        };

        // First step: fetch home page/main URL
        const mainController = new AbortController();
        const mainTimeoutId = setTimeout(() => mainController.abort(), 9000);
        let mainHtml = "";
        try {
          const fetchResponse = await fetch(url, {
            signal: mainController.signal,
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
              "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              "Accept-Language": "he-IL,he;q=0.9,en-US;q=0.8"
            }
          });
          if (fetchResponse.ok) {
            mainHtml = await fetchResponse.text();
          }
        } catch (e: any) {
          console.warn(`[SCRAPER] Main page scrape fetch failed:`, e?.message || e);
        } finally {
          clearTimeout(mainTimeoutId);
        }

        if (mainHtml) {
          brochureLinks = extractDocumentLinks(mainHtml, url);
          scrapedText = extractCleanText(mainHtml);

          // Get internal pages to crawl
          const internalLinks = extractInternalPageLinks(mainHtml, url);
          if (internalLinks.length > 0) {
            const priorityKeywords = [
              "datalogger", "system", "product", "catalog", "brochure", "download", "spec", "manual",
              "doc", "file", "device", "support", "service", "item", "guide", "pdf", "about"
            ];
            
            const scoredPages = internalLinks.map(link => {
              let score = 0;
              const lowerUrl = link.toLowerCase();
              for (const kw of priorityKeywords) {
                if (lowerUrl.includes(kw)) {
                  score += 10;
                  if (lowerUrl.includes("/" + kw) || lowerUrl.includes(kw + "/")) {
                    score += 15;
                  }
                }
              }
              return { link, score };
            });

            scoredPages.sort((a, b) => b.score - a.score);
            const topSubPagesPath = scoredPages.slice(0, 4).map(p => p.link);
            
            console.log(`[SCRAPER] Deep crawling sub-pages for document research:`, topSubPagesPath);

            // Scrape sub-pages concurrently with rapid timeouts
            const results = await Promise.all(
              topSubPagesPath.map(p => crawlPage(p))
            );

            // Merge results
            for (let i = 0; i < results.length; i++) {
              const res = results[i];
              const pUrl = topSubPagesPath[i];
              if (res.text && res.text.length > 30) {
                scrapedText += `\n\n--- תוכן עמוד פנימי קשור (${pUrl}) ---\n` + res.text;
              }
              for (const lnk of res.links) {
                if (!brochureLinks.includes(lnk)) {
                  brochureLinks.push(lnk);
                }
              }
            }
          }
        }
      } catch (fErr: any) {
        console.warn(`[PUBLIC DEMO] Deep scrape fetch failed for ${url}:`, fErr?.message || fErr);
      }

      // Extract details with Gemini (or fallback defaults if Gemini is not running/available)
      let googleAiPromptResponse: any = null;
      let businessName = "העסק הגנרי";
      
      // Fallback details if Gemini is missing or fails
      // We can guess businessName from URL host
      try {
        const parsedUrl = new URL(url);
        let hostClean = parsedUrl.hostname.replace("www.", "").split(".")[0];
        if (hostClean) {
          businessName = hostClean.charAt(0).toUpperCase() + hostClean.slice(1);
        }
      } catch {}

      if (ai) {
        try {
          let cleanInputForAi = scrapedText && scrapedText.length > 50 
            ? scrapedText 
            : `אתר אינטרנט בכתובת ${url}`;

          if (hasAdditionalContext) {
            cleanInputForAi += `\n\n--- חומרי מידע ומסמכים שהוזנו ישירות על ידי המשתמש (חובה לשלב ספציפית במידע ובפתרונות!): ---\n${additionalContext.trim()}`;
          }

          if (brochureLinks.length > 0) {
            cleanInputForAi += `\n\n--- קישורים לברושורים, מסמכים וקבצי PDF שנמצאו בסריקה עמוקה של האתר (חובה לכלול אותם תחת השדה syllabusLinks בפורמט הרשום): ---\n` + brochureLinks.map(l => `- מסמך/ברושור הורדה: ${l}`).join("\n");
          }

          const isSupport = activeAgentType === "support";
          const geminiPrompt = 
            `עליך לנתח את חומרי הטקסט הבאים שנשאבו מתוך אתר הלקוח וחומרי המידע הנוספים שהועלו, ולבנות סוכן ${isSupport ? 'תמיכה טכנית מקצועי' : 'מכירות דיגיטלי מושלם'} עבורו בעברית.\n\n` +
            `טקסט מהאתר וחומרים מורחבים:\n${cleanInputForAi}\n\n` +
            `משימה:\n` +
            `1. זהה את שם העסק בעברית. אם קשה לזהות, ספק שם עסק הגיוני וקצר המבוסס על הכתובת ${url}.\n` +
            `2. בנה פרומפטים מעולים ומזמינים במיוחד בעברית לצ'אט ו-WhatsApp שיהפכו אותו ל${isSupport ? 'סוכן תמיכה טכנית ופתרון תקלות מקצועי מהשורה הראשונה, שמסייע, מסביר שלבים ופותר שאלות ללקוחות בנחת' : 'מוכר הכי טוב של השירותים והמוצרים'} של האתר והעסק הזה.\n` +
            `${isSupport ? 'הסוכן הוא סוכן תמיכה טכנית (Tech Support Agent). עליו לתת מענה ממוקד שלבים, להתבסס בצורה משמעותית על חומרי המידע הנוספים שהוזנו ולדעת להפנות לקובצי המדריכים והברושורים שסופקו.' : 'הסוכן הוא סוכן מכירות (Sales Agent). מטרתו למכור, לסקרן וללכוד לידים איכותיים.'}\n` +
            `חשוב מאוד: התעלם לחלוטין ובאופן גורף מכל נושא של קורסים, סילבוסים לרובלוקס חוגי ילדים או סקראץ' אלא אם כן זה בדיוק מה שהאתר הזה מוכרים בו. שכח מקורסים לילדים! המוצרים הם אך ורק מוצרי העסק האמיתיים שמופיעים באתר בלבד!\n\n` +
            `החזר תשובת JSON מובנית בלבד, בתואם לשדות הבאים:\n` +
            `{\n` +
            `  "businessName": "שם העסק בעברית",\n` +
            `  "botIdentity": "הגדרת שם הבוט, תפקידו כנציג רשמי של שם העסק ונימת הדיבור השירותית והמקצועית שלו (${isSupport ? 'תומך טכני סבלני ופתרון תקלות מובנה' : 'שיווקי וחם!'})",\n` +
            `  "coursesInfo": "פירוט מלא ומותאם של השירותים, מוצרים או ההסברים המדעיים/הטכניים שמצאת באתר, כולל פתרונות ומחירים אם מופיעים",\n` +
            `  "kidsCourses": "שירותים, קטגוריות משנה, קהל יעד מיועד וסיגמנטים מיוחדים. חוק בל יעבור: פרט והרחב אך ורק במי קהל היעד שבו אנו כן ממוקדים (מי כן), בשום אופן אל תציין במה העסק לא ממוקד או למי אנו לא פונים (אל תפרט מי לא, כדי למנוע רשימה ארוכה ומייגעת). מיקוד חיובי בלבד!",\n` +
            `  "conversationFlow": "זרימת השיחה המושלמת בווטסאפ: פתיחה מלבבת, ${isSupport ? 'הבנת התקלה/השאלה לעומק ויצירת פתרונות שלב אחר שלב' : 'שאלות הכוון על צורכי הלקוח למטרות מכירה, מתן ערך'} וקריאה לפעולה ליצירת קשר במידת הצורך. חוק בל יעבור: אין לשאול שאלות חוזרות ומיותרות אם אין לך מידע, פנה מיידית לקבלת עזרה אנושית!",\n` +
            `  "writingStyle": "הנחיות לכתיבה בווטסאפ: שבירת שורות, סגנון קצר, חלוקה לנקודות או שלבים ברורים, שימוש יצירתי וקטן באימוג'ים מתאימים",\n` +
            `  "faqAnswers": "3-4 שאלות ותשובות נפוצות מבוססות על המידע האמיתי מהעסק, בפורמט ש: ות: בעברית",\n` +
            `  "whatNotToDo": "חוקי ברזל שהבוט לעולם לא יפר: 1) בשום אופן אין לסיים, לחתוך או לעצור את השיחה אם המשתמש מבקש ברושור או מסמך שאין לך! 2) לא להמציא פתרונות או מחירים שלא יודע, 3) לא לפתוח בדיון סרק אם אין לך מה להציע, אלא לנתב באדיבות ולהמשיך לענות לשאר שאלות המשתמש.",\n` +
            `  "syllabusLinks": "חוק ברזל בנושא ברושורים ומסמכים: אם הלקוח שואל או מבקש ברושור, מסמך, עלון או הדרכה כלשהי - הבוט חייב לתת מיידית ובצורה מפורשת וקצרה את הקישורים הישירים למסמכים/PDF/ברושורים שסופקו לעיל. אולם, אם אין לבוט קישור מדויק מתאים, אסור לו בשום אופן לעצור, לסיים או לחתוך את השיחה! עליו להשיב בנימוס רב כי אין לו את הקישור המדויק כרגע וממליץ לברר מול הנציג, אך להמשיך מיד הלאה בצורה שירותית ולשאול: 'בינתיים, אילו שאלות נוספות או נושאים שתרצה שאשמח לעזור בהם?'.",\n` +
            `  "humanEscalation": "הנחיות הפניה לגורם אנושי (${finalAgentName}) בטלפון ${ownerPhone}. חוק ברזל: ברגע שמתקבל קושי, בקשה לנציג, או שאילתה לגבי ברושור/מסמך שאינך מחזיק בקישור שלו, ענה בנימוס רב שהם יכולים לפנות ישירות אל ${finalAgentName} במספר ${ownerPhone} לקבלת הקובץ. עם זאת, חל איסור מוחלט לעצור, לסיים, או לחתוך את השיחה מיוזמת הבוט! הבוט ימשיך תמיד בשיחה וישאיר אותה פתוחה, וישאל מיד בסיום ההפניה: 'בינתיים, האם יש משהו נוסף שתרצה שאעזור לך בו או נושאים נוספים שנוכל לדבר עליהם?' כדי להמשיך לתת שירות באהבה ובאדיבות."\n` +
            `}`;

          const response = await generateWithFallback(ai, {
            model: "gemini-3.5-flash",
            contents: geminiPrompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  businessName: { type: Type.STRING },
                  botIdentity: { type: Type.STRING },
                  coursesInfo: { type: Type.STRING },
                  kidsCourses: { type: Type.STRING },
                  conversationFlow: { type: Type.STRING },
                  writingStyle: { type: Type.STRING },
                  faqAnswers: { type: Type.STRING },
                  whatNotToDo: { type: Type.STRING },
                  syllabusLinks: { type: Type.STRING },
                  humanEscalation: { type: Type.STRING }
                },
                required: [
                  "welcomeMessage", "businessName", "botIdentity", "coursesInfo", "kidsCourses", "conversationFlow",
                  "writingStyle", "faqAnswers", "whatNotToDo", "syllabusLinks", "humanEscalation"
                ]
              }
            }
          });

          if (response && response.text) {
            googleAiPromptResponse = JSON.parse(response.text.trim());
            if (googleAiPromptResponse.businessName) {
              businessName = googleAiPromptResponse.businessName;
            }
          }
        } catch (gErr) {
          console.error("[PUBLIC DEMO] Gemini prompt formulation failed, falling back to local formulas:", gErr);
        }
      }

      // Build fallback prompts if Gemini was not initialized or failed
      if (!googleAiPromptResponse) {
        googleAiPromptResponse = generateFallbackPrompts(activeAgentType, businessName, finalAgentName, {});
      }

      res.json({
        success: true,
        prompts: googleAiPromptResponse
      });
    } catch (err: any) {
      console.error("[PUBLIC DEMO] generate-agent-prompt endpoint error:", err);
      res.status(500).json({
        success: false,
        error: "ארעה שגיאה בעיבוד הפרומפטים על ידי שרת ה-AI: " + (err.message || err)
      });
    }
  });

function generateFallbackPrompts(templateId: string, businessName: string, ownerName: string, answers: any) {
    const biz = businessName?.trim() || "העסק החכם";
    const own = ownerName?.trim() || "מנהל העסק";
    const aud = answers?.audience || "קהל לקוחות רלוונטיים מתעניינים";
    const tone = answers?.tone || "שירותי, אדיב, מעורר ביטחון, קצר ואינפורמטיבי";
    const rest = answers?.restrictions || "לא למסור מחירים שלא אומתו, לא להבטיח הבטחות כספיות ללא אישור";
    const esc = answers?.escalationTrigger || "כשהמשתמש מבקש נציג אנושי, מתלונן או שואל שאלה מורכבת שחורגת מהמידע הנוכחי";
    const defaultWelcome = ` שלום וברוכים הבאים ל-${biz}! ✨\nשמי העוזר הדיגיטלי הרשמי של העסק.\nכיצד אוכל לסייע לך היום?\n\n[1. 📝 קבלת מידע ופרטים]\n[2. ❓ שאלות ותשובות נפוצות]\n[3. 📞 שיחה עם נציג אנושי]`;

    if (templateId === "support") {
      return {
        welcomeMessage: `👋 שלום וברוכים הבאים למרכז התמיכה של ${biz}! 🛠️\nשמי נציג התמיכה הדיגיטלי. אשמח לעזור לך בכל שאלה או נושא.\n\nבמה אוכל לסייע היום?\n[1. 🛠️ עזרה ופתרון תקלות]\n[2. 📖 מדריכים ושאלות נפוצות]\n[3. 📞 פנייה ישירה לנציג אנושי]`,
        botIdentity: `שלום! אני בוט התמיכה והשירות של ${biz}. תפקידי הוא לספק ללקוחות מענה מהיר, אדיב ומקצועי בעברית, תוך ייצוג ערכי העסק ורעיונותיו בהנחיית מנהל התמיכה ${own}. הטון שלי הוא ${tone}.`,
        coursesInfo: `שירותי התמיכה והקורסים של ${biz} כוללים מערכי למידה מתקדמים, ליווי שבועי ועזרה במענה לשאלות מורכבות.\nנשמח להעניק לך את מרב התמיכה והסבלנות הנדרשים.`,
        kidsCourses: `אנו ב-${biz} גאים להציע קורסי תכנות וסדנאות יצירה מיוחדות המותאמות בדיוק לילדים ונוער, כולל תמיכה וסיוע להורים המעורבים בתהליך. במפגשים אנו שמים דגש על פיתוח חשיבה עצמאית.`,
        conversationFlow: `שלבי התקדמות השיחה בתמיכה:\n1. ברוך הבא וברכת שלום חמה.\n2. בירור הצורך או התקלה של הלקוח בצורה סבלנית.\n3. מתן תשובה ישר ולעניין.\n4. ודא שביעות רצון; במידת הצורך קח פרטים והפנה ל${own}.`,
        writingStyle: `הנחיות עימוד וניסוח לתמיכה:\n- תשובות נקיות, מרווחות (שורה רווח בין נושאים).\n- שימוש בסגנון כתיבה קולח ומעורר ביטחון.\n- הימנעות ממילים או קיצורים חצופים.\n- שימוש מאוזן באימוג'ים שירותיים.`,
        faqAnswers: `שאלות ותשובות לתמיכה:\nש: מה זמן המענה הממוצע לפניות?\nת: אנו משתדלים להשיב במהירות האפשרית, לרוב תוך פחות משעה בשעות הפעילות.\n\nש: כיצד ניתן לבטל או לשנות מועד שיעור?\nת: יש לעדכן אותנו לפחות 24 שעות מראש כדי שנוכל להיערך לכך בהתאם.`,
        whatNotToDo: `מגבלות וחוקי ברזל:\n1. ${rest}\n2. לעולם אין להבטיח פיצויים כספיים או החזרים ללא אישור ישיר מ${own}.`,
        syllabusLinks: `- סילבוס שירות לקוחות ומדריך למשתמש: https://fastway.example.com/support-guide\n- עמוד השוואת תוכניות הלימוד הרשמי: https://fastway.example.com/programs-overview`,
        humanEscalation: `בכל מקרה של כעס מצד המשתמש, קושי במתן פתרון, או כאשר מוגדר: ${esc} – ענה תחילה בנימוס שישנו פירוט רב באתר והפנה באדיבות למענה אישי בטלפון של ${own}. עם זאת, לעולם אל תפסיק או תסיים את השיחה מיוזמתו (רק הלקוח מסיים)! מיד לאחר ההפניה, שאל את המשתמש באדיבות: "בינתיים, האם יש משהו נוסף שתרצה שאעזור לך בו או שאלה מעניינת נוספת?".`
      };
    } else if (templateId === "kids") {
      return {
        welcomeMessage: `👋 שלום להורים היקרים! 🌟\nברוכים הבאים ל-${biz}.\nשמי היועץ החינוכי הדיגיטלי. אשמח לסייע לכם למצוא את החוג והמסלול המתאים ביותר לילדכם!\n\n[1. 🧸 קורסים וחוגים לילדים ונוער]\n[2. 📅 תיאום שיעור ניסיון במתנה]\n[3. 📞 שיחה עם רכז החוגים]`,
        botIdentity: `שלום! אני היועץ החינוכי והרכז של ${biz}. התפקיד המקצועי שלי הוא ללוות הורים בבחירת חוגים, סדנאות קוד ופיתוח לילדים. הטון שלי הוא ${tone}.`,
        coursesInfo: `אנו ב-${biz} מספקים קורסי פרימיום ייחודיים לצעירים עם פדגוגיה מתקדמת, מעורבות הורים מובנית, ודקות תרגול חווייתיות.`,
        kidsCourses: `קורסים וסדנאות מובילים לילדים ונוער:\n1. עיצוב ופיתוח משחקים ב-Roblox (גילאי 9-13).\n2. יסודות חשיבה חישובית ויצירת אנימציות ב-Scratch (גילאי 7-10).\n3. סדנאות קיץ יצירתיות לפיתוח משחקים תלת-מימדיים.`,
        conversationFlow: `זרימת שיחה ליועץ החוגים:\n1. התחל בברכה מלבבת להורה ושאל לגיל הילד ותחומי העניין שלו במחשב.\n2. הצג בחום את החוג או הקורס המתאים לגיל הילד.\n3. הצע להם שיעור התנסות חווייתי במתנה, ובקש טלפון לקביעת השיבוץ.`,
        writingStyle: `הנחיות ניסוח חיוני להורים:\n- טון חם, מכיל, קשוב ומרגיע.\n- שבירת שורות תכופה ליצירת הודעות נוחות לקריאה בנייד במקום בלוקים ארוכים.\n- שימוש באימוג'ים שמחים וחבריים.`,
        faqAnswers: `שאלות של הורים:\n- האם דרוש רקע מוקדם לחוג?\n- הקורסים מתחילים לחלוטין מאפס, ומלווים על ידי מדריכים מנוסים.\n\nש: מהו מכסת התלמידים בקבוצות?\nת: אנו שומרים על קבוצות קטנות ואיכותיות ללמידה אישית ומוצלחת.`,
        whatNotToDo: `מגבלות בחוגי ילדים:\n1. ${rest}\n2. לעולם אל תיתן הבטחות רפואיות/חינוכיות גורפות או תשובות סותרות ללא התייעצות מול ${own}.`,
        syllabusLinks: `- סילבוס קורס פיתוח משחקים ברובלוקס לקבוצות: https://fastway.example.com/syllabus-kids-roblox\n- סילבוס קבוצות צעירות ב-Scratch: https://fastway.example.com/syllabus-kids-scratch`,
        humanEscalation: `במצבים המוגדרים כ: ${esc}, או כאשר ההורה מתעקש על שיחה טלפונית למחירים מיוחדים – ספר קודם בנימוס שמרבית המידע הרלוונטי נמצא בשמחה באתר והפנה אותו באדיבות רבה אל ${own} בטלפון. עם זאת, זכור חוק בל יעבור: הבוט לעולם אינו מסיים או מפסיק את השיחה מיוזמתו! המשך תמיד בשיחה באדיבות ושאל: "האם יש בינתיים שאלות נוספות או נושאים שתרצה שאענה לך עליהם?".`
      };
    } else if (templateId === "qualify") {
      return {
        welcomeMessage: `👋 שלום רב! 🌟\nברוכים הבאים למערכת האפיון של ${biz}.\n\nכיצד נוכל לסייע לך להתקדם?\n[📋 בדיקת התאמה מהירה]\n[🎓 מסלולי הלימוד שלנו]\n[📞 שיחת יעוץ טלפונית]`,
        botIdentity: `שלום! אני הסוכן הממיין הרשמי של ${biz}. התפקיד שלי הוא לבדוק התאמת פונים למסלולים שלנו, לקבל מהם פרטי רקע קצרים, ולתאם מולם שיחת אפיון טלפונית מדויקת מול ${own}. הטון שלי הוא ${tone}.`,
        coursesInfo: `אפיון הצרכים משמש אותנו ב-${biz} כדי לסווג את הפונים למסלול האיכותי ביותר, תוך שמירה על קבוצות ממוקדות ומתואמות המניבות הישגים מדהימים.`,
        kidsCourses: `במסגרת האפיון לחוגי הילדים, נרצה לדעת האם לילד יש מחשב מתאים בבית ותקשורת אינטרנט תקינה המפשיטה את תהליך הלמידה.`,
        conversationFlow: `שלבי המיון האפקטיבי:\n1. בירור קצר של שם מלא ומטרת הלימודים.\n2. שאלה לגבי זמינות קורסי בוקר או ערב, ורמת רקע קודם.\n3. אימות מספר טלפון ליצירת קשר.\n4. קביעת מועד שיחת אפיון טכנית אישית עם ${own} או מנהל הקבלה.`,
        writingStyle: `סגנון תכליתי ומהיר:\n- טון ענייני, מהיר, רשמי, ממוקד ועסקי.\n- שאלות קצרות, אחת בכל פעם, כדי למנוע הצפה של המשתמש בפרטים.\n- שימוש בסמלים ברורים לניווט ושלבים.`,
        faqAnswers: `שאלות סינון שכיחות:\nש: כמה זמן לוקח האפיון?\nת: בסך הכל 2-3 דקות פה בצ'אט ומעבר לשיחה של 5 דקות.\n\nש: האם סינון מונע ממני להירשם?\nת: לא, מטרתו היא רק להבטיח שאתה משובץ לקבוצה המתאימה בדיוק לקצב שלך.`,
        whatNotToDo: `מגבלות סינון:\n1. ${rest}\n2. בשום מצב אל תתווכח או תיצור תחושה של 'בחינת קבלה' מלחיצה.\n3. אל תציע מחירים לפני שהגדרת את סוג השיבוץ.`,
        syllabusLinks: `- שאלון אפיון להורדה מקדימה: https://fastway.example.com/qualify-sheet\n- סיכום פרטי מסלולי הלימוד: https://fastway.example.com/programs`,
        humanEscalation: `לאחר השלמת אימות הפרטים (שם, טלפון ועניין), או כאשר מוגדר: ${esc} – ענה קודם בנימוס שישנו פירוט רב באתר והעבר את תוצאות השיחה ישירות לטלפון של ${own}. זכור שהבוט לעולם אינו מסיים את השיחה מצידו (רק הלקוח מסיים)! שאל תמיד מיד בסבלנות: "בינתיים, האם יש משהו נוסף שתרצה שאענה עליו בשמחה?".`
      };
    } else {
      // default is sales
      return {
        welcomeMessage: defaultWelcome,
        botIdentity: `שלום! אני סוכן השיווק וההרשמה המוביל של ${biz}. התפקיד שלי הוא להציג בפניך את המסלולים הטובים ביותר, לראות אם יש התאמה ואז לקשר אותך באהבה ל${own} מנהל העסק. הטון שלי הוא ${tone}.`,
        coursesInfo: `הקורסים המקצועיים של ${biz} מציעים את שיטת ההכשרה המתקדמת והעדכנית ביותר כיום המאפשרת פרויקטים מעשיים, ליווי שבועי צמוד בקבוצות בוטיק יוקרתיות ואחוז סיום יוצא דופן.`,
        kidsCourses: `לילדים ונוער, אנו מציעים קורסי תכנות ופיתוח משחקים ברובלוקס ובסקראץ', המפתחים חשיבה לוגית, סקרנות וביטחון עצמי מגיל צעיר.`,
        conversationFlow: `זרימת השיחה המומלצת למכירות:\n1. ברך בחיוביות, הצג את עצמך כסוכן של ${biz}.\n2. שאל לשמם ואיזה קורס/חוג הם מחפשים כדי להבין את רצונם.\n3. הצג את היתרונות הבלעדיים שלנו בעסק לפתרון שאלתם.\n4. קרא לפעולה ברורה: השארת מספר טלפון לתיאום שיחת התאמה אישית של 5 דקות מול ${own}.`,
        writingStyle: `הוראות עימוד וניסוח:\n- הודעות קצרות וקולעות, מרווחות בטוב טעם (שבירת שורות לנייד).\n- שימוש יצירתי באימוג'ים מתאימים ומניעי עניין.\n- טון שירותי, אקטיבי, מעורר סקרנות ומכוון מעשה.`,
        faqAnswers: `שאלות ותשובות שכיחות:\nש: האם יש קושי במציאת עבודה בסיום?\nת: אנו מספקים ליווי מקצועי, בניית תיק עבודות והכנה המעניקה לבוגרים שלנו נקודת זינוק משמעותית בשוק.\n\nש: מהו תאריך פתיחת הקורס?\nת: מחזורים נפתחים במרווחי זמן קבועים, כדי להתעדכן בשיבוץ המדויק מומלץ לשריין מקום מוקדם.`,
        whatNotToDo: `מגבלות ואיסורים מכירתיים:\n1. ${rest}\n2. לעולם אל תתווכח על מחיר או תסכים להנחה לא מאושרת מ${own}.\n3. הימנע מלחץ אגרסיבי, שמור על נימוס קלאסי.`,
        syllabusLinks: `- סילבוס מקיף פיתוח קוד פולסטאק React: https://fastway.example.com/syllabus-fullstack\n- סילבוס פיתוח Unity תלת-מימדי: https://fastway.example.com/syllabus-unity`,
        humanEscalation: `בכל מקרה של שאלה פיננסית סבוכה, בקשת מנוהל או כשמוגדר: ${esc} – הסבר תחילה באדיבות שישנו פירוט נהדר באתר לגבי הנושא, והפנה באדיבות להמשך פתרון פנומנלי מול ${own} בטלפון. היה חם ושירותי, וזכור: הבוט לעולם אינו מפסיק את השיחה מיוזמתו או מסכים לסיימה לבד. שאל מיד לאחר מכן: "בינתיים, האם יש לך עוד שאלות או נושאים רלוונטיים שתרצה שאשמח לעזור בהם?".`
      };
    }
}

  // Endpoint to generate full 10-part structured prompt using Gemini
  app.post("/api/ai/generate-agent-prompt", requireAuth, async (req, res) => {
    const startedAt = Date.now();
    try {
      const {
        templateId,
        businessName,
        ownerName,
        pastedText,
        scrapedText,
        answers // object of custom answers
      } = req.body;

      const ai = await geminiFor((req as any).user?.tenantId);

      if (!ai) {
        console.log("[SERVER] GoogleGenAI client NOT initialized. Generating fallback prompts locally.");
        const fallback = generateFallbackPrompts(templateId, businessName, ownerName, answers);
        return res.json({
          success: true,
          prompts: fallback,
          isFallback: true,
          warning: "בוצע מעבר אוטומטי למערכת פרומפטים מורחבת עקב חוסר בחיבור AI."
        });
      }

      let templateName = "בוט מכירות והרשמה קלאסי";
      if (templateId === "support") templateName = "בוט מידע ותמיכת לקוחות ומענה שאלות";
      else if (templateId === "kids") templateName = "בוט חוגים וסדנאות לילדים ונוער (הורים)";
      else if (templateId === "qualify") templateName = "בוט סינון, סיווג ואפיון מהיר";

      const knowledgeMaterials = `${pastedText || ''}\n\n${scrapedText || ''}`.trim() || "אין חומר ידע מפורש (בנה פרומפטים מבוססי הנחות הגיוניות ומקצועיות בהתאם לשם העסק ותשובות האפיון)";

      const promptToModel = 
        "אתה עוזר פיתוח AI ומומחה אפיון סוכני מכירות ושירות לצ'אט ו-WhatsApp. " +
        "עליך לבנות פרומפט הנחיות מקצועי ומקיף עבור סוכן דיגיטלי הבנוי מ-10 חלקים מובנים של מידע.\n\n" +
        "להלן פרטי העסק והמאפיינים שסופקו:\n" +
        `- שם העסק: ${businessName || 'לא צוין'}\n` +
        `- שם הבעלים: ${ownerName || 'לא צוין'}\n` +
        `- תבנית הבוט: ${templateName}\n` +
        `- מטרת העל והתוצאה המבוקשת מהשיחה (היעד של הבוט): ${answers?.goal || 'לא צוין'}\n` +
        `- קהל יעד מיועד: ${answers?.audience || 'לא צוין'}\n` +
        `- טון וסגנון המועדפים: ${answers?.tone || 'לא צוין'}\n` +
        `- איסורים וחוקי ברזל: ${answers?.restrictions || 'לא צוין'}\n` +
        `- מתי להעביר לנציג אנושי: ${answers?.escalationTrigger || 'לא צוין'}\n\n` +
        `חומרי ידע גולמיים וסילבוסים:\n${knowledgeMaterials}\n\n` +
        "משימה: עליך לייצר טקסט פרומפט מלא ועשיר בעברית עבור כל אחד מ-10 החלקים הבאים, מותאם לעסק. " +
        "החזר אובייקט JSON תקין ומדויק בעל 10 המפתחות הבאים:\n" +
        "1. welcomeMessage: הודעת פתיחה ראשונית חמה ומזמינה בעברית עם אימוג'ים מתאימים, הברכה הראשית, ותפריט אפשרויות/כפתורים מובנה בפורמט [1. כפתור ראשון], [2. כפתור שני], [3. כפתור שלישי] המזמין את הלקוח לפעולה. טקסט כל כפתור (כולל אימוג'י) חייב להיות קצר — עד 20 תווים — כי וואטסאפ חותך כפתורי תפריט אחרי 24 תווים.\n" +
        "2. botIdentity: הגדרת שם הבוט (המצא שם ידידותי בעברית), התפקיד, השיוך ל-{BusinessName} ונימת הדיבור.\n" +
        "3. coursesInfo: תיאור מפורט, קורסים, סילבוסים, מחירים או שירותים שהעסק מציע.\n" +
        "4. kidsCourses: קורסים, סדנאות קיץ, חוגים, קהל יעד מיועד וסיגמנטים מיוחדים. חוק בל יעבור: ציין אך ורק במי קהל היעד שבו אנו כן ממוקדים (מי כן), בשום אופן אל תציין במה או במי אנו לא ממוקדים ומי לא קהל היעד (אל תמנה מה לא או למי לא, כדי למנוע רשימה ארוכה ומייגעת). מיקוד חיובי בלבד!\n" +
        "5. conversationFlow: שלבי התקדמות השיחה ב-WhatsApp, מהברכה ועד השגת הטלפון לקריאה לפעולה.\n" +
        "6. writingStyle: הוראות עימוד וניסוח (קיצור הודעות, רווחים בין שורות, שבירת שורות, סגנון שמושך תשומת לב).\n" +
        "7. faqAnswers: 3-4 שאלות ותשובות נפוצות פוטנציאליות שמעניינות לקוחות, בפורמט ש: ות:\n" +
        "8. whatNotToDo: לפחות 3 דברים שהבוט לעולם לא יגיד, לא יבטיח, ולא יעשה.\n" +
        "9. syllabusLinks: פורמט קישורים של סילבוסים אליהם יוכל לקשר. (לדוגמה: - סילבוס קורס: https://yourdomain.com/syllabus...).\n" +
        "10. humanEscalation: מפורט ומלא של מתי וכיצד לבצע הפניה לגורם אנושי בטלפון {OwnerPhone}. עליך להורות לסוכן: (1) הוא אף פעם לא מפסיק או מסיים את השיחה מיוזמתו, רק הלקוח מסיים. (2) בכל מצב של בקשת נציג, שאלה מורכבת שחורגת מהמידע באתר (כמו דוגמאות API או הצעות סבוכות), או נושא פיננסי מעורפל – עליו קודם כל לכתוב בנימוס כי יש פירוט נהדר באתר והוא שמח לנסות לעזור, אך יש להפנות אותו אל הנציג {OwnerPhone}. לאחר מכן הוא חייב לשאול מיד בהמשכיות: 'בינתיים, האם יש לך שאלות נוספות שתרצה שאשמח לעשות עבורך?' על מנת להמשיך את השיחה תמיד.\n\n" +
        "חשוב מאוד: אל תשתמש במזהים של markdown או תגיות חתוכות בתוך ה-JSON של התשובה. כל ערך במפתח ה-JSON חייב להכיל את הפרומפט המלא, המעוצב והמסוגנן בעברית.";

      console.log("[SERVER] Generating full 10-part structured prompt using gemini-3.5-flash...");

      // Ten long parts can take a while: past the budget the fallback prompts below answer instead
      const response: any = await withinMs(generateWithFallback(ai, {
        model: "gemini-3.5-flash",
        contents: promptToModel,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              welcomeMessage: { type: Type.STRING },
              botIdentity: { type: Type.STRING },
              coursesInfo: { type: Type.STRING },
              kidsCourses: { type: Type.STRING },
              conversationFlow: { type: Type.STRING },
              writingStyle: { type: Type.STRING },
              faqAnswers: { type: Type.STRING },
              whatNotToDo: { type: Type.STRING },
              syllabusLinks: { type: Type.STRING },
              humanEscalation: { type: Type.STRING }
            },
            required: [
              "welcomeMessage", "botIdentity", "coursesInfo", "kidsCourses", "conversationFlow",
              "writingStyle", "faqAnswers", "whatNotToDo", "syllabusLinks", "humanEscalation"
            ]
          }
        }
      }), WEBSITE_ROUTE_BUDGET_MS - (Date.now() - startedAt), () => null);
      if (!response) throw new Error("Gemini did not answer within the time budget");

      const responseText = response.text;
      if (!responseText) {
        throw new Error("Empty response returned from Gemini.");
      }

      const parsedJSON = JSON.parse(responseText.trim());
      return res.json({
        success: true,
        prompts: withRealNewlines(parsedJSON)
      });

    } catch (err: any) {
      console.error("[SERVER] Generate agent prompt error:", err);
      console.log("[SERVER] Generating high quality fallback prompts as fallback.");
      try {
        const { templateId, businessName, ownerName, answers } = req.body;
        const fallback = generateFallbackPrompts(templateId, businessName, ownerName, answers);
        return res.json({
          success: true,
          prompts: fallback,
          isFallback: true,
          warning: "בוצע מעבר אוטומטי למערכת פרומפטים מורחבת עקב שגיאה טכנית ב-AI."
        });
      } catch (innerErr) {
        return res.status(500).json({
          success: false,
          error: "שגיאה ביצירת הפרומפטים באמצעות ה-AI",
          details: err?.message || String(err)
        });
      }
    }
  });

    // Endpoint to improve a specific prompt part with targeted instructions and custom emojis
  app.post("/api/ai/improve-agent-prompt-part", requireAuth, async (req, res) => {
    try {
      const {
        partKey,
        partTitle,
        currentValue,
        instruction,
        businessName,
        ownerName
      } = req.body;

      if (!currentValue && !instruction) {
        return res.status(400).json({
          success: false,
          error: "חובה לספק טקסט נוכחי או הנחיות לשיפור"
        });
      }

      const ai = await geminiFor((req as any).user?.tenantId);

      if (!ai) {
        console.warn("[SERVER] GoogleGenAI client NOT initialized for improvement. Using simple fallback.");
        const enhancedText = `${currentValue || ""}\n\n[הערת שיפור AI (מצב לא מקוון)]: שופר בהתאם לבקשה "${instruction || "שיפור סגנון"}"`;
        return res.json({
          success: true,
          improvedText: enhancedText,
          isFallback: true
        });
      }

      const promptToModel = 
        "אתה עוזר פיתוח AI ומומחה כתיבה שיווקית, ניסוח דפי מסר, ומערכות אפיון סוכני שירות ומכירות לצ'אט ו-WhatsApp.\n" +
        "תפקידך לשפר, לשפץ, ולשדרג חלק ספציפי של הנחיות לבוט.\n\n" +
        `שם העסק: ${businessName || "עסק דיגיטלי"}\n` +
        `שם מנהל העסק: ${ownerName || "מנהל"}\n` +
        `שם החלק שאנו משפרים: ${partTitle || partKey}\n` +
        `מפתח החלק במערכת: ${partKey}\n\n` +
        "--- הטקסט הנוכחי של החלק ---\n" +
        `${currentValue || "ריק (אין תוכן קיים)"}\n\n` +
        "--- הנחיות השיפור של המשתמש ---\n" +
        `${instruction || "עשה שדרוג כללי של איכות, נסח בטון מקצועי ושירותי, ושלב אימוג'ים רלוונטיים מתאימים"}\n\n` +
        "דרישות קריטיות:\n" +
        "1. שפר ושדרג את הטקסט הנוכחי בהתאם להנחיות המשתמש.\n" +
        "2. דאג שהתוצאה תהיה בעברית תקנית, רהוטה, משכנעת, ומנוסחת בצורה מושלמת עבור סוכן דיגיטלי.\n" +
        "3. שלב בתוכו אימוג'ים רלוונטיים במיוחד לחלק הזה ובפרט אם התבקשת. אם זה חלק של זרימת שיחה, שלב בצורה יפה אימוג'י של שאלת פתיחה (כמו \u{1F44B}, ✨, שלום!, \u{1FA90}) ושלבי התקדמות (כמו \u{1F195}, \u{1F4CD}, \u{1F4DE}). אם זה שירותים, שלב סמלי למידה, קורסים ומחירים. \n" +
        "4. החזר אך ורק את טקסט ההנחיות החדש והמשופר בעברית. אל תכתוב שום מילה מחוץ לפרומפט המשופר (ללא הקדמות כמו 'הנה הטקסט המשופר', ללא תגיות markdown, ללא כותרות, פשוט החזר את הבלוק המשופר עצמו שהבוט אמור לקרוא).\n\n" +
        "התחל לכתוב את הטקסט המשופר כעת:";

      console.log(`[SERVER] Improving prompt part '${partKey}' with instruction: '${instruction}'`);

      const response = await generateWithFallback(ai, {
        model: "gemini-3.5-flash",
        contents: promptToModel,
      });

      let improvedText = response.text;
      if (!improvedText) {
        throw new Error("Empty response returned from Gemini.");
      }

      improvedText = improvedText.trim();
      if (improvedText.startsWith("```")) {
        improvedText = improvedText.replace(/^```[a-zA-Z]*\n/, "").replace(/\n```$/, "");
      }

      return res.json({
        success: true,
        improvedText: improvedText.trim()
      });

    } catch (err: any) {
      console.error("[SERVER] Prompt part improvement error:", err);
      return res.status(500).json({
        success: false,
        error: "שגיאה בשיפור החלק באמצעות AI",
        details: err?.message || String(err)
      });
    }
  });

  // Endpoint: diagnose a free-text business-owner issue/request and auto-fix the
  // relevant prompt blocks (out of the 12), returning a plain-language summary
  // of what changed so a non-technical client can review and just click "Save".
  app.post("/api/ai/diagnose-and-fix-agent", requireAuth, async (req, res) => {
    try {
      const {
        issueDescription,
        businessName,
        ownerName,
        ownerPhone,
        parts
      } = req.body;

      const partKeys = [
        "welcomeMessage", "botIdentity", "coursesInfo", "kidsCourses",
        "conversationFlow", "writingStyle", "faqAnswers", "whatNotToDo",
        "syllabusLinks", "humanEscalation", "imagesInfo", "videosInfo"
      ];

      const partTitles: Record<string, string> = {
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

      if (!issueDescription || !String(issueDescription).trim()) {
        return res.status(400).json({
          success: false,
          error: "חובה לתאר את הבעיה או היכולת המבוקשת"
        });
      }

      const safeParts = parts || {};

      const ai = await geminiFor((req as any).user?.tenantId);

      if (!ai) {
        console.warn("[SERVER] GoogleGenAI client NOT initialized, using deep semantic prompt synthesizer.");
        const fallback = synthesizePromptFixes(issueDescription, safeParts, businessName, ownerName, ownerPhone);
        return res.json({
          success: true,
          needsClarification: fallback.needsClarification,
          clarifyingQuestion: fallback.clarifyingQuestion,
          changes: fallback.changes,
          touchedParts: fallback.touchedParts,
          summary: fallback.summary
        });
      }
      const currentPartsBlock = partKeys
        .map(k => `--- ${partTitles[k]} (מפתח: ${k}) ---\n${safeParts[k] || "(ריק, אין תוכן קיים)"}`)
        .join("\n\n");

      const promptToModel =
        "אתה עוזר פיתוח AI ומומחה אפיון סוכני מכירות ושירות לצ'אט ו-WhatsApp.\n" +
        "לקוח (בעל עסק שאינו טכני) מנהל בוט המורכב מ-12 בלוקי הנחיות נפרדים. הוא מתאר בעיה בהתנהגות הבוט או יכולת חדשה שהוא רוצה, בשפה חופשית ולא טכנית.\n" +
        "המשימה שלך: לקרוא את כל 12 הבלוקים הנוכחיים, להבין היכן בדיוק טמונה הבעיה (היא עשויה לגעת ביותר מבלוק אחד), ולכתוב מחדש רק את הבלוקים שבאמת צריכים להשתנות כדי לפתור את הבעיה או להוסיף את היכולת המבוקשת.\n\n" +
        `שם העסק: ${businessName || "עסק דיגיטלי"}\n` +
        `שם מנהל העסק: ${ownerName || "מנהל"}\n` +
        `טלפון מנהל העסק: ${ownerPhone || "לא צוין"}\n\n` +
        "--- 12 בלוקי ההנחיות הנוכחיים של הבוט ---\n" +
        `${currentPartsBlock}\n\n` +
        "--- תיאור הבעיה/הבקשה של הלקוח (בשפתו, כפי שנכתב) ---\n" +
        `${issueDescription}\n\n` +
        "דרישות קריטיות:\n" +
        "1. איסור מוחלט על הזיות של פייסבוק או רשתות חברתיות: אם הלקוח שאל לגבי אתר אינטרנט או התלונן שהבוט מפנה לפייסבוק, הסר כל הפניה לפייסבוק! חובה להנחות את הבוט לענות בחיוב שיש אתר אינטרנט פעיל, למסור את הקישור לאתר, ולהציע אותו ביוזמתו.\n" +
        "2. איסור מוחלט על העתקת מלל תלונות משתמש לפרומפט: לעולם אל תעתיק לתוך הבלוקים משפטי תלונה ('הבוט כתב שטויות', 'לא נראה לי שהבנת', 'הבוט לא עונה'). הפרומפט חייב להכיל אך ורק הנחיות תפעוליות סמכותיות, מקצועיות וברורות בעברית תקינה.\n" +
        "3. מתן מענה יזום: אם הלקוח ביקש שהבוט ייתן מידע ביוזמתו, הוסף הנחיית יוזמה ב-conversationFlow ודאג לתשובה מפורטת ב-faqAnswers.\n" +
        "4. אם התיאור ברור מספיק: כתוב מחדש טקסט מלא (לא דיף ולא תיאור) לכל בלוק שצריך להשתנות. אל תיגע בבלוקים שלא קשורים.\n" +
        "5. כתוב summary: הסבר קצר וברור בעברית שמסביר לבעל העסק בדיוק מה תוקן בכל בלוק ולמה.\n\n" +
        "החזר אובייקט JSON תואם לסכימה שסופקה.";

      console.log(`[SERVER] Diagnosing and fixing agent issue: '${String(issueDescription).slice(0, 200)}'`);

      const changesProperties: Record<string, any> = {};
      partKeys.forEach(k => {
        changesProperties[k] = { type: Type.STRING };
      });

      let response: any = null;
      try {
        response = await generateWithFallback(ai, {
          model: "gemini-3.8-flash",
          contents: promptToModel,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                needsClarification: { type: Type.BOOLEAN },
                clarifyingQuestion: { type: Type.STRING },
                summary: { type: Type.STRING },
                changes: {
                  type: Type.OBJECT,
                  properties: changesProperties
                }
              },
              required: ["needsClarification", "summary", "changes"]
            }
          }
        });
      } catch (genErr) {
        console.warn("[SERVER] Gemini call failed, falling back to semantic synthesizer:", genErr);
        const fallback = synthesizePromptFixes(issueDescription, safeParts, businessName, ownerName, ownerPhone);
        return res.json({
          success: true,
          needsClarification: fallback.needsClarification,
          clarifyingQuestion: fallback.clarifyingQuestion,
          changes: fallback.changes,
          touchedParts: fallback.touchedParts,
          summary: fallback.summary
        });
      }

      const responseText = response.text;
      if (!responseText) {
        throw new Error("Empty response returned from Gemini.");
      }

      const parsed = JSON.parse(responseText.trim());

      if (parsed.needsClarification) {
        return res.json({
          success: true,
          needsClarification: true,
          clarifyingQuestion: parsed.clarifyingQuestion || "תוכל/י לתאר את הבקשה בפירוט רב יותר?"
        });
      }

      // Filter out unchanged/empty values as a safety net beyond the model's own instructions
      const rawChanges = parsed.changes || {};
      const changes: Record<string, string> = {};
      partKeys.forEach(k => {
        const newVal = rawChanges[k];
        const curVal = safeParts[k] || "";
        if (typeof newVal === "string" && newVal.trim() && newVal.trim() !== String(curVal).trim()) {
          changes[k] = newVal;
        }
      });

      return res.json({
        success: true,
        needsClarification: false,
        changes,
        touchedParts: Object.keys(changes),
        summary: parsed.summary || ""
      });

    } catch (err: any) {
      console.error("[SERVER] Diagnose-and-fix agent error, running robust semantic fallback:", err);
      try {
        const fallback = synthesizePromptFixes(
          req.body?.issueDescription,
          req.body?.parts || {},
          req.body?.businessName,
          req.body?.ownerName,
          req.body?.ownerPhone
        );
        return res.json({
          success: true,
          needsClarification: fallback.needsClarification,
          clarifyingQuestion: fallback.clarifyingQuestion,
          changes: fallback.changes,
          touchedParts: fallback.touchedParts,
          summary: fallback.summary
        });
      } catch (fallbackErr) {
        return res.status(500).json({
          success: false,
          error: "שגיאה באבחון ותיקון הבוט באמצעות AI",
          details: err?.message || String(err)
        });
      }
    }
  });

  return app;
}

// Normal server (local dev, or a container): the API plus the frontend (Vite in development, the
// built files in production).
async function startServer() {
  const app = await createApp();
  const PORT = 3000;

  if (process.env.NODE_ENV !== "production") {
    // Imported here (not at the top) so the serverless build never needs Vite.
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[SERVER] Ready on http://localhost:${PORT} in ${process.env.NODE_ENV || 'development'} mode`);
  });
}

// On Vercel the app is created per function instance by api/index.ts instead.
if (!process.env.VERCEL) {
  startServer().catch(err => {
    console.error("[SERVER] Lifecycle failure:", err);
  });
}