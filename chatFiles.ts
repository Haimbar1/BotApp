// Files customers send in the chat (a plan for a quote, a picture) - a table of their own, sent in parts because a
// request on Vercel is at most 4.5 MB. Only PDF and pictures, checked by their content and not by their name.
import crypto from "crypto";
import { storagePool } from "./storage.js";

export const FILE_LIMITS = { bytes: 12 * 1024 * 1024, perSession: 6, perOwnerPerDay: 150 };

export interface StoredFile { id: string; owner: string; session: string; name: string; mime: string; size: number; at: string }
type Row = StoredFile & { parts: Map<number, Buffer>; done: boolean };
const memory = new Map<string, Row>();

let ready: Promise<unknown> | null = null;
async function db() {
  const pool = storagePool();
  if (!pool) return null;
  ready ||= pool
    .query(
      `CREATE TABLE IF NOT EXISTS botapp_files (
         id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
         size INT NOT NULL, done BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL);
       CREATE INDEX IF NOT EXISTS botapp_files_owner_idx ON botapp_files (owner, created_at);
       CREATE TABLE IF NOT EXISTS botapp_file_parts (
         file_id TEXT NOT NULL REFERENCES botapp_files(id) ON DELETE CASCADE, n INT NOT NULL, data BYTEA NOT NULL, PRIMARY KEY (file_id, n));`
    )
    .catch((e) => {
      ready = null;
      throw e;
    });
  await ready;
  return pool;
}

export function fileKind(head: Buffer): string {
  if (head.subarray(0, 1024).includes("%PDF-")) return "application/pdf";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return "";
}

export class FileError extends Error {}

/** One part of a file. The first one opens it; `done` once all of its bytes are here. */
export async function savePart(p: { owner: string; session: string; days: number; name: string; size: number; n: number; data: Buffer; id?: string }): Promise<{ id: string; done: boolean }> {
  if (!p.data.length) throw new FileError("הקובץ ריק.");
  const pool = await db();
  let id = String(p.id || "");
  if (p.n === 0) {
    const mime = fileKind(p.data);
    if (!mime) throw new FileError("אפשר לשלוח קובץ PDF או תמונה.");
    if (!(p.size > 0) || p.size > FILE_LIMITS.bytes) throw new FileError("הקובץ גדול מדי. אפשר עד 12 מגה.");
    const counts = pool
      ? (await pool.query("SELECT count(*) FILTER (WHERE session = $2)::int AS mine, count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS today FROM botapp_files WHERE owner = $1", [p.owner, p.session])).rows[0]
      : { mine: [...memory.values()].filter((f) => f.owner === p.owner && f.session === p.session).length, today: [...memory.values()].filter((f) => f.owner === p.owner).length };
    if (counts.mine >= FILE_LIMITS.perSession || counts.today >= FILE_LIMITS.perOwnerPerDay) throw new FileError("נשלחו כבר הרבה קבצים בשיחה הזאת.");
    id = crypto.randomBytes(12).toString("base64url");
    const name = p.name.replace(/[\u0000-\u001f"\\/]/g, " ").trim().slice(0, 120) || "קובץ";
    if (pool) {
      await pool.query("INSERT INTO botapp_files (id, owner, session, name, mime, size, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + $7 * interval '1 day')", [id, p.owner, p.session, name, mime, p.size, p.days]);
      if (Math.random() < 0.1) await pool.query("DELETE FROM botapp_files WHERE expires_at < now()");
    } else memory.set(id, { id, owner: p.owner, session: p.session, name, mime, size: p.size, at: new Date().toISOString(), parts: new Map(), done: false });
  }
  if (pool) {
    const { rows } = await pool.query(
      `WITH f AS (SELECT id, size FROM botapp_files WHERE id = $1 AND owner = $2 AND session = $3 AND NOT done),
            old AS (SELECT COALESCE(sum(length(data)), 0)::int AS got FROM botapp_file_parts WHERE file_id = $1 AND n <> $4),
            put AS (INSERT INTO botapp_file_parts (file_id, n, data) SELECT f.id, $4, $5 FROM f, old WHERE old.got + length($5::bytea) <= f.size
                    ON CONFLICT (file_id, n) DO UPDATE SET data = EXCLUDED.data RETURNING 1)
       SELECT old.got + length($5::bytea) AS got, f.size, (SELECT count(*)::int FROM put) AS put FROM f, old`,
      [id, p.owner, p.session, p.n, p.data]
    );
    if (!rows[0]?.put) throw new FileError("העלאת הקובץ נכשלה. נסו שוב.");
    const done = rows[0].got === rows[0].size;
    if (done) await pool.query("UPDATE botapp_files SET done = TRUE WHERE id = $1", [id]);
    return { id, done };
  }
  const f = memory.get(id);
  if (!f || f.done || f.owner !== p.owner || f.session !== p.session) throw new FileError("העלאת הקובץ נכשלה. נסו שוב.");
  f.parts.set(p.n, p.data);
  const got = [...f.parts.values()].reduce((n, b) => n + b.length, 0);
  if (got > f.size) throw new FileError("העלאת הקובץ נכשלה. נסו שוב.");
  f.done = got === f.size;
  return { id, done: f.done };
}

/** A whole file that is already here (a picture or a PDF from WhatsApp). null = not a kind we keep. */
export async function saveWhole(owner: string, session: string, name: string, data: Buffer, days: number): Promise<string | null> {
  try {
    return (await savePart({ owner, session, name, size: data.length, n: 0, data, days })).id;
  } catch (e) {
    if (e instanceof FileError) return null;
    throw e;
  }
}

const view = (r: any): StoredFile => ({ id: r.id, owner: r.owner, session: r.session, name: r.name, mime: r.mime, size: r.size, at: new Date(r.created_at || r.at).toISOString() });

/** A finished file with its content: by id, or the latest of the session. */
export async function readFile(owner: string, by: { id?: string; session?: string }): Promise<(StoredFile & { data: Buffer }) | null> {
  const pool = await db();
  if (pool) {
    const { rows } = await pool.query(
      `SELECT * FROM botapp_files WHERE owner = $1 AND done AND expires_at > now() AND ($2::text IS NULL OR id = $2) AND ($3::text IS NULL OR session = $3) ORDER BY created_at DESC LIMIT 1`,
      [owner, by.id || null, by.session || null]
    );
    if (!rows[0]) return null;
    const parts = await pool.query("SELECT data FROM botapp_file_parts WHERE file_id = $1 ORDER BY n", [rows[0].id]);
    return { ...view(rows[0]), data: Buffer.concat(parts.rows.map((r: any) => r.data)) };
  }
  const f = [...memory.values()].filter((x) => x.owner === owner && x.done && (!by.id || x.id === by.id) && (!by.session || x.session === by.session)).at(-1);
  return f ? { ...view(f), data: Buffer.concat([...f.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, d]) => d)) } : null;
}

export async function listFiles(owner: string, limit = 200): Promise<StoredFile[]> {
  const pool = await db();
  if (!pool) return [...memory.values()].filter((f) => f.owner === owner && f.done).map(view).reverse();
  return (await pool.query("SELECT * FROM botapp_files WHERE owner = $1 AND done AND expires_at > now() ORDER BY created_at DESC LIMIT $2", [owner, limit])).rows.map(view);
}

export async function dropFiles(owner: string, session: string): Promise<void> {
  const pool = await db();
  if (pool) await pool.query("DELETE FROM botapp_files WHERE owner = $1 AND session = $2", [owner, session]);
  else for (const [id, f] of memory) if (f.owner === owner && f.session === session) memory.delete(id);
}
