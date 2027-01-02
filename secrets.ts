import jwt from "jsonwebtoken";

// Each business's keys / identifiers / secrets live encrypted in the portal's vault
// (portal.smartesek.com → "מזהים וחיבורים"), entered by the business in onboarding. This reads
// BotApp's share of them for one business (portal tenant id), server-to-server, signed with
// SSO_SHARED_SECRET. The Gemini key in the environment is SmartEsek's and only SmartEsek's own business
// falls back to it; every other business, the optics included, uses its own key from the portal or has
// no AI (Haim, 2026-12-27 — same rule in the CRM and WhastAppSystem). The WhatsApp (Meta)
// connection fields are shared with the WhatsApp system (same vault keys).

const PORTAL_URL = process.env.PORTAL_URL || "https://portal.smartesek.com";
const PLATFORM_AI_KEY = "GEMINI_API_KEY";
const SMARTESEK_TENANT = "3"; // עסק חכם in the portal
// Short, so a change in the portal takes effect within a minute (Haim, 2026-12-24)
const CACHE_MS = 60 * 1000;

const cache = new Map<string, { at: number; secrets: Record<string, string> }>();

export async function vaultSecrets(tenant: string | number | undefined | null): Promise<Record<string, string>> {
  const portalId = Number(tenant);
  if (!portalId) return {};
  const key = String(portalId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.secrets;
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  if (!sharedSecret) return {};
  try {
    const token = jwt.sign({ typ: "secrets", tenantId: portalId, module: "botapp" }, sharedSecret, { expiresIn: "30s" });
    const res = await fetch(`${PORTAL_URL}/api/sso/secrets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`portal ${res.status}`);
    const data: any = await res.json();
    const secrets: Record<string, string> = data?.secrets && typeof data.secrets === "object" ? data.secrets : {};
    cache.set(key, { at: Date.now(), secrets });
    return secrets;
  } catch (err: any) {
    console.warn("[secrets] reading the portal vault failed:", err?.message);
    return hit?.secrets || {}; // keep the last good copy
  }
}

/** The next read asks the portal again (a number was just connected there). */
export const forgetVault = (tenant: string | number) => void cache.delete(String(Number(tenant)));

// The portal businesses this e-mail can open BotApp in (portal's /api/sso/tenants, signed with
// SSO_SHARED_SECRET), lowest id first. Lets a direct Google sign-in land in the person's business
// like a sign-in through the portal does. null = the portal couldn't be asked; [] = not a portal user.
export async function portalBusinessesFor(email: string): Promise<{ id: string; name: string }[] | null> {
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  if (!sharedSecret || !email) return null;
  try {
    const token = jwt.sign({ email }, sharedSecret, { expiresIn: "30s" });
    const res = await fetch(`${PORTAL_URL}/api/sso/tenants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, moduleKey: "BOTApp" }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`portal ${res.status}`);
    const data: any = await res.json();
    return (Array.isArray(data?.tenants) ? data.tenants : [])
      .map((t: any) => ({ id: String(t.id), name: String(t.name || "") }))
      .sort((a: any, b: any) => Number(a.id) - Number(b.id));
  } catch (err: any) {
    console.warn("[portal] reading the user's businesses failed:", err?.message);
    return null;
  }
}

// A portal user who has no access to BotApp in any business (the portal answers "no-access",
// not "unknown-user"): the portal's "no" stands — no trial registration, no fallback list.
export async function portalDeniesBotApp(email: string): Promise<boolean> {
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  if (!sharedSecret || !email) return false;
  try {
    const token = jwt.sign({ email }, sharedSecret, { expiresIn: "30s" });
    const res = await fetch(`${PORTAL_URL}/api/sso/token-for`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, moduleKey: "BOTApp" }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return false;
    const data: any = await res.json().catch(() => ({}));
    return res.status === 403 && data?.error === "no-access";
  } catch {
    return false;
  }
}

// The original business (portal tenant 1, the optics) keeps running on Vercel first.
export const ORIGINAL_TENANT = "1";

// One key for a business: the vault first, for every business (Haim, 2026-10-25: "שיהיה רק
// בפורטל"); the optics only then falls back to Vercel (env) for a key the portal doesn't have;
// the Gemini env key only for SmartEsek itself. '' = not set.
export async function tenantSecret(key: string, tenant: string | number | undefined | null): Promise<string> {
  const fromVault = (await vaultSecrets(tenant))[key];
  if (fromVault) return fromVault;
  const envOwner = key === PLATFORM_AI_KEY ? SMARTESEK_TENANT : ORIGINAL_TENANT;
  return String(tenant ?? "") === envOwner ? process.env[key] || "" : "";
}

// What BotApp's own WhatsApp settings save is written to the vault too, so the portal and the
// other apps show the same value. Best effort; empty values are skipped (never deletes).
export async function saveToVault(tenant: string | number | undefined | null, values: Record<string, string | undefined | null>, by?: string): Promise<void> {
  const portalId = Number(tenant);
  const sharedSecret = process.env.SSO_SHARED_SECRET;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (typeof v === "string" && v.trim()) clean[k] = v.trim();
  if (!portalId || !sharedSecret || Object.keys(clean).length === 0) return;
  try {
    const token = jwt.sign({ typ: "secrets-write", tenantId: portalId, module: "botapp", values: clean, by }, sharedSecret, { expiresIn: "30s" });
    const res = await fetch(`${PORTAL_URL}/api/sso/secrets/write`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`portal ${res.status}`);
    cache.delete(String(portalId));
  } catch (err: any) {
    console.warn("[secrets] writing to the portal vault failed:", err?.message);
  }
}

// An agent's WhatsApp (Meta) connection: the portal's number for BotApp wins, for every business —
// one value per thing across the apps, and the number is chosen in the portal ("איזה מספר כל מערכת
// משתמשת"; Haim, 2026-10-29: the optics too, and any business's number lent to it there).
export async function effectiveWhatsappConfig(agent: any): Promise<any> {
  const config = { ...(agent?.whatsappConfig || {}) };
  const tenant = agent?.tenantId != null ? String(agent.tenantId) : "";
  if (!tenant) return config;
  const v = await vaultSecrets(tenant);
  if (v.META_PHONE_NUMBER_ID) config.phoneNumberId = v.META_PHONE_NUMBER_ID;
  if (v.META_WA_ACCESS_TOKEN) config.systemUserAccessToken = v.META_WA_ACCESS_TOKEN;
  if (v.META_WABA_ID) config.wabaId = v.META_WABA_ID;
  if (v.META_WA_BORROWED_FROM && v.META_WA_DISPLAY_PHONE) config.phoneNumber = v.META_WA_DISPLAY_PHONE;
  return config;
}

// The agents of the business the portal gives this WhatsApp number to — the portal decides, before
// anything stored here (Haim, 2026-12-24: the number moved to another business in the portal and the
// old business's bot, which still had it in its own settings, kept getting its messages). A business
// that borrows the number there wins over its lender; the same number in two businesses → the one
// that chose it last (META_WA_NUMBER_AT), but the optics' own number is never taken by another
// business's copy of it. [] = no business has it in the portal.
export async function agentsForPortalNumber(allAgents: any[], phoneNumberId: string): Promise<any[]> {
  if (!phoneNumberId) return [];
  // the original optics bot was made before the portal and may carry no business
  const tenantOf = (a: any) =>
    a?.tenantId != null ? String(a.tenantId) : a?.id === "agent_bot_generic_252" || a?.botId === "bot_generic_252" ? ORIGINAL_TENANT : "";
  const tenants = Array.from(new Set(allAgents.map(tenantOf))).filter(Boolean);
  const vaults = await Promise.all(tenants.map(async (t) => ({ t, v: await vaultSecrets(t) })));
  const owner = vaults
    .filter(({ v }) => String(v.META_PHONE_NUMBER_ID || "").trim() === phoneNumberId)
    .sort((a, b) =>
      Number(!!b.v.META_WA_BORROWED_FROM) - Number(!!a.v.META_WA_BORROWED_FROM) ||
      Number(b.t === ORIGINAL_TENANT) - Number(a.t === ORIGINAL_TENANT) ||
      String(b.v.META_WA_NUMBER_AT || "").localeCompare(String(a.v.META_WA_NUMBER_AT || ""))
    )[0];
  return owner ? allAgents.filter((a) => tenantOf(a) === owner.t) : [];
}

// Which of the business's bots answers its number: a working one ("Not Active" last), then the one
// whose own settings name this number, then one whose WhatsApp switch is on, then one with a WhatsApp
// connection. null = two bots are equally fitting.
export function pickNumberAgent(agents: any[], phoneNumberId: string, switchedOn: Set<string>): any | null {
  const score = (a: any) =>
    (String(a?.status || "").trim() === "Not Active" ? 0 : 8) +
    (String(a?.whatsappConfig?.phoneNumberId || "").trim() === phoneNumberId ? 4 : 0) +
    (switchedOn.has(String(a?.id)) ? 2 : 0) +
    (a?.whatsappConfig ? 1 : 0);
  const ranked = agents.map((a) => ({ a, s: score(a) })).sort((x, y) => y.s - x.s);
  if (!ranked.length || (ranked[1] && ranked[1].s === ranked[0].s)) return null;
  return ranked[0].a;
}

// BotApp's shared demo number (050-672-5398, the "test the bot I created" number) is no business's
// own: a bot connected with it must not copy it into its business's vault — אופטיקה רז then showed
// "WhatsApp: OK" with it in the CRM (Haim, 2026-10-14). Same list in WhastAppSystem.
const SHARED_DEMO_PHONES = ["506725398"];
export async function isSharedDemoNumber(config: any): Promise<boolean> {
  const isDemo = (v: unknown) => SHARED_DEMO_PHONES.includes(String(v || "").replace(/\D/g, "").slice(-9));
  if (isDemo(config?.phoneNumber)) return true;
  const id = String(config?.phoneNumberId || "").trim();
  const token = String(config?.systemUserAccessToken || "").trim();
  if (!id || !token) return false;
  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${id}?fields=display_phone_number`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    const d: any = await r.json();
    return isDemo(d?.display_phone_number);
  } catch {
    return false;
  }
}

// The vault fields of an agent's WhatsApp connection.
export const whatsappVaultValues = (config: any) => ({
  META_PHONE_NUMBER_ID: config?.phoneNumberId,
  META_WA_ACCESS_TOKEN: config?.systemUserAccessToken,
  META_WABA_ID: config?.wabaId,
});
