import jwt from "jsonwebtoken";

// "כרטיס סניף" in the portal (Haim, 2026-12-15 — "one place for opening hours; remove them everywhere
// else, all of them read from the portal"): a business's opening hours, the hours exams can be booked,
// and its self-booking link live only there (portal → the business → "כרטיס סניף"). A bot of a portal
// business takes its booking hours (`examHours`) and link from it on every read of its brain
// (botStore's overlay, set in server.ts) — the screen shows them read-only with a link to the portal.
// The CRM (booking window, the grey hours, נועה, the police) reads the bot's hours, so it follows too.
// What the bot held before moves into the card once (`seedBranchCard` — fills only blanks there).

const PORTAL_URL = process.env.PORTAL_URL || "https://portal.smartesek.com";
const CACHE_MS = 60 * 1000;

export interface BranchCard {
  tenantId: number;
  name: string;
  branchName: string;
  hours: Record<string, string>;
  examHours: Record<string, string>;
  examHoursSeparate: boolean;
  hasHours: boolean;
  address: string;
  phone: string;
  whatsapp: string;
  wazeUrl: string;
  bookingLink: string;
}

// How long an exam is in the optics' branches (portal: 1 אמירים, 5 פרדס חנה, 6 שלומי) — always 20 minutes (Haim,
// 2026-12-24: נועה booked 11:30 in שלומי, which opens at 10:00; the bots' own setting said otherwise). It wins over
// the number stored on the bot; any other business keeps its own.
const FIXED_SLOT_MINUTES: Record<string, number> = { "1": 20, "5": 20, "6": 20 };
export const fixedSlotMinutes = (tenantId: string | number | null | undefined): number | undefined => FIXED_SLOT_MINUTES[String(tenantId ?? "").trim()];

const cache = new Map<string, { at: number; card: BranchCard | null }>();
const lastGood = new Map<string, BranchCard>();

export const branchCardUrl = (tenantId: string | number) => `${PORTAL_URL}/tenants/${tenantId}/branch`;

// null = no portal business / the portal couldn't be asked and never answered before
export async function branchCard(tenantId: string | number | null | undefined): Promise<BranchCard | null> {
  const id = String(tenantId ?? "").trim();
  if (!/^\d+$/.test(id)) return null;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.card;
  try {
    const r = await fetch(`${PORTAL_URL}/api/public/branch/${id}`, { signal: AbortSignal.timeout(4000) });
    if (r.status === 404) {
      cache.set(id, { at: Date.now(), card: null });
      return null;
    }
    if (!r.ok) throw new Error(`portal ${r.status}`);
    const card = (await r.json()) as BranchCard;
    cache.set(id, { at: Date.now(), card });
    lastGood.set(id, card);
    return card;
  } catch (e: any) {
    console.warn("[branch-card] reading the portal failed:", e?.message || e);
    const card = lastGood.get(id) || null;
    cache.set(id, { at: Date.now() - CACHE_MS + 15_000, card }); // try again in 15s
    return card;
  }
}

export function forgetBranchCard(tenantId: string | number) {
  cache.delete(String(tenantId));
}

const seeded = new Set<string>();
// the portal's answer to a move of the exam hours: false = refused (already moved once, a person decided since)
const examSeedTaken = new Map<string, boolean>();
export const examSeedRefused = (tenantId: string | number) => examSeedTaken.get(String(tenantId)) === false;
// Moves the bot's own hours / link into an empty card, once per business per server instance.
export async function seedBranchCard(tenantId: string | number, values: { examHours?: Record<string, string>; bookingLink?: string }, by: string) {
  const id = String(tenantId);
  const secret = process.env.SSO_SHARED_SECRET;
  if (!secret || seeded.has(id)) return;
  seeded.add(id);
  try {
    const token = jwt.sign({ typ: "branch-seed", tenantId: Number(id), by, values }, secret, { expiresIn: "60s" });
    const r = await fetch(`${PORTAL_URL}/api/branch-seed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(6000),
    });
    const data: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(data?.error || `portal ${r.status}`);
    if (values.examHours) examSeedTaken.set(id, (data?.filled || []).some((f: string) => String(f).startsWith("examHours")));
    if (data?.filled?.length) console.log(`[branch-card] moved the bot's ${data.filled.join(", ")} into portal business ${id}'s branch card`);
    forgetBranchCard(id);
  } catch (e: any) {
    seeded.delete(id);
    console.warn("[branch-card] moving the bot's hours to the portal failed:", e?.message || e);
  }
}
