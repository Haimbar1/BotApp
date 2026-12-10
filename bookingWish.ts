// A day + an hour the customer wrote in so many words ("יום א' ב15:00", "ביום רביעי בשעה 16:30", "מחר ב-11",
// "13/12 ב־10:00") — used only to finish a booking after the AI failed (Haim, 2026-12-10, שי ניקסון: asked to
// move her exam to Sunday 15:00, the AI ran out of time and she got "a technical fault"). Pure — no calendar.

const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const LETTERS = "אבגדהוז"; // א׳ = Sunday … ו׳ = Friday

const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
};
const p2 = (n: number) => String(n).padStart(2, "0");

export function wishedDay(text: string, today: string): string {
  const s = String(text || "");
  const dm = s.match(/(?:^|[^\d])(\d{1,2})[./](\d{1,2})(?![\d:])/);
  if (dm) {
    const d = Number(dm[1]);
    const m = Number(dm[2]);
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      let y = Number(today.slice(0, 4));
      let date = `${y}-${p2(m)}-${p2(d)}`;
      if (date < today) date = `${++y}-${p2(m)}-${p2(d)}`;
      return date;
    }
  }
  if (/מחרתיים/.test(s)) return addDays(today, 2);
  if (/(?:^|[\s,.])מחר(?![א-ת])/.test(s)) return addDays(today, 1);
  let idx = -1;
  const named = s.match(new RegExp(`(?:^|[\\s,.])(?:ביום|יום|ב)\\s*(${DAY_NAMES.slice(0, 6).join("|")})(?![א-ת])`));
  if (named) idx = DAY_NAMES.indexOf(named[1]);
  else {
    const letter = s.match(new RegExp(`(?:^|[\\s,.])(?:ביום|יום)\\s*([${LETTERS.slice(0, 6)}])['׳’\`]`));
    if (letter) idx = LETTERS.indexOf(letter[1]);
  }
  if (idx < 0) return "";
  const ahead = (idx - weekdayOf(today) + 7) % 7;
  return addDays(today, ahead === 0 ? 7 : ahead);
}

// "15:00" / "ב15" / "בשעה 3" (1–7 = afternoon) → "HH:MM", only inside 07:00–21:59
export function wishedTime(text: string): string {
  const s = String(text || "");
  let h = -1;
  let m = 0;
  const colon = s.match(/(?:^|[^\d])(\d{1,2}):(\d{2})(?!\d)/);
  if (colon) {
    h = Number(colon[1]);
    m = Number(colon[2]);
  } else {
    const bare = s.match(/(?:^|[\s,.])(?:בשעה\s*|ב[-־]?\s*)(\d{1,2})(?![\d./:])/);
    if (bare) h = Number(bare[1]);
  }
  if (h < 0 || m > 59) return "";
  if (h >= 1 && h <= 7) h += 12;
  if (h < 7 || h > 21) return "";
  return `${p2(h)}:${p2(m)}`;
}

// The slot the customer asked for in this message (a day or an hour missing from it may come from their
// earlier messages, newest first). "" = not both stated.
export function wishedSlot(userText: string, earlierText: string, today: string): string {
  const earlier = String(earlierText || "").split("\n").reverse();
  const first = <T,>(f: (t: string) => T, empty: T): T => {
    const now = f(userText);
    if (now !== empty) return now;
    for (const t of earlier) {
      const v = f(t);
      if (v !== empty) return v;
    }
    return empty;
  };
  const ownDay = wishedDay(userText, today);
  const ownTime = wishedTime(userText);
  if (!ownDay && !ownTime) return "";
  const day = ownDay || first((t) => wishedDay(t, today), "");
  const time = ownTime || first(wishedTime, "");
  return day && time ? `${day}T${time}` : "";
}
