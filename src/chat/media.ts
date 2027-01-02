// Recording a question and sending a file from the chat window.

const toBase64 = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("הקובץ לא נקרא. נסו שוב."));
    r.readAsDataURL(b);
  });

/** Any recording → 16 kHz mono WAV, the one format every browser can make and the AI reads. */
async function toWav(recording: Blob): Promise<Blob> {
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(await recording.arrayBuffer());
    const rate = 16000;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * rate)), rate);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const ascii = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, "RIFF"); out.setUint32(4, 36 + pcm.length * 2, true); ascii(8, "WAVEfmt ");
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
    out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
    ascii(36, "data"); out.setUint32(40, pcm.length * 2, true);
    pcm.forEach((v, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
    return new Blob([out], { type: "audio/wav" });
  } finally {
    ctx.close();
  }
}

export interface Recording { stop: () => Promise<string>; cancel: () => void }
export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

/** Starts recording; stop() gives the WAV as base64. */
export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => {
    throw new Error(e?.name === "NotFoundError" ? "לא נמצא מיקרופון במכשיר." : "צריך לאשר לדפדפן להשתמש במיקרופון.");
  });
  const rec = new MediaRecorder(stream);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const ended = new Promise<void>((r) => (rec.onstop = () => r()));
  const end = async () => {
    if (rec.state !== "inactive") rec.stop();
    await ended;
    stream.getTracks().forEach((t) => t.stop());
  };
  rec.start();
  return {
    cancel: () => void end(),
    stop: async () => {
      await end();
      return toBase64(await toWav(new Blob(parts, { type: rec.mimeType })));
    },
  };
}

export const FILE_TYPES = "application/pdf,image/jpeg,image/png,image/webp";
const MAX = 12 * 1024 * 1024;
const PART = 2_400_000; // a request is at most 4.5 MB, and base64 adds a third

/** A phone's picture is 5-10 MB; 1,800 pixels are enough to read a plan. */
async function smaller(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error())), "image/jpeg", 0.88));
  } catch {
    throw new Error("לא הצלחנו לפתוח את התמונה. נסו JPG או PNG.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Sends a file part by part; `post` gets each part and answers with the file's id. */
export async function sendFile<T extends { id?: string }>(file: File, post: (part: { name: string; size: number; n: number; data: string; fileId?: string }) => Promise<T>): Promise<T> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf && !file.type.startsWith("image/")) throw new Error("אפשר לשלוח קובץ PDF או תמונה.");
  const body: Blob = isPdf ? file : await smaller(file);
  if (!body.size) throw new Error("הקובץ ריק.");
  if (body.size > MAX) throw new Error("הקובץ גדול מדי. אפשר עד 12 מגה.");
  let last = {} as T;
  for (let n = 0; n * PART < body.size; n++) {
    last = await post({ name: file.name || "תמונה", size: body.size, n, data: await toBase64(body.slice(n * PART, (n + 1) * PART)), fileId: last.id });
  }
  return last;
}
