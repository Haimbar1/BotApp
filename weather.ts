// Weather forecast for the bot (Haim, 2026-12-02): a customer who can't come because of the weather
// (rain, a storm, a heat wave) is offered a better day instead of a cancellation.
// Open-Meteo: free, no key. The city is the branch's (brain.weather.city), looked up once and cached.
// Any failure → null: the bot just carries on without a forecast.

export interface WeatherDay {
  date: string; // YYYY-MM-DD
  tMax: number;
  tMin: number;
  rainMm: number;
  rainChance: number; // %
  gustKmh: number;
  code: number; // WMO weather code
  bad: boolean;
  why: string; // Hebrew, "" when the day is fine
  summary: string; // "☀️ 24°/14°" / "🌧️ גשם חזק (12 מ״מ) 15°/9°"
}

const GEO_TTL = 7 * 24 * 3600 * 1000;
const FORECAST_TTL = 30 * 60 * 1000;
const TIMEOUT = 3500;
const geoCache = new Map<string, { at: number; lat: number; lon: number } | null>();
const forecastCache = new Map<string, { at: number; days: WeatherDay[] }>();

async function getJson(url: string): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function locate(city: string): Promise<{ lat: number; lon: number } | null> {
  const key = city.trim().toLowerCase();
  const hit = geoCache.get(key);
  if (hit && Date.now() - hit.at < GEO_TTL) return hit;
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=he&country_code=IL`);
  const r = j?.results?.[0];
  if (!r || typeof r.latitude !== "number") return null;
  const v = { at: Date.now(), lat: r.latitude, lon: r.longitude };
  geoCache.set(key, v);
  return v;
}

// WMO code → [emoji, words]
function describe(code: number): [string, string] {
  if (code === 0) return ["☀️", "שמשי"];
  if (code <= 2) return ["🌤️", "מעונן חלקית"];
  if (code === 3) return ["☁️", "מעונן"];
  if (code === 45 || code === 48) return ["🌫️", "ערפל"];
  if (code >= 51 && code <= 57) return ["🌦️", "טפטוף"];
  if (code >= 61 && code <= 67) return ["🌧️", "גשם"];
  if (code >= 71 && code <= 77) return ["❄️", "שלג"];
  if (code >= 80 && code <= 82) return ["🌦️", "ממטרים"];
  if (code >= 95) return ["⛈️", "סופת רעמים"];
  return ["🌡️", ""];
}

function judge(d: { tMax: number; rainMm: number; rainChance: number; gustKmh: number; code: number }): string {
  const why: string[] = [];
  if (d.code >= 95) why.push("סופת רעמים");
  else if (d.rainMm >= 10) why.push(`גשם חזק (${Math.round(d.rainMm)} מ״מ)`);
  else if (d.rainMm >= 4 && d.rainChance >= 60) why.push(`גשם (${Math.round(d.rainMm)} מ״מ)`);
  if (d.gustKmh >= 60) why.push(`רוחות חזקות (${Math.round(d.gustKmh)} קמ״ש)`);
  if (d.tMax >= 37) why.push(`חום כבד (${Math.round(d.tMax)}°)`);
  if (d.tMax <= 4) why.push(`קור קיצוני (${Math.round(d.tMax)}°)`);
  return why.join(", ");
}

export async function forecastFor(city: string, days = 10): Promise<WeatherDay[] | null> {
  const name = String(city || "").trim();
  if (!name) return null;
  const key = `${name.toLowerCase()}|${days}`;
  const hit = forecastCache.get(key);
  if (hit && Date.now() - hit.at < FORECAST_TTL) return hit.days;
  const at = await locate(name);
  if (!at) return null;
  const j = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${at.lat}&longitude=${at.lon}` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max` +
      `&timezone=Asia%2FJerusalem&forecast_days=${Math.min(Math.max(days, 1), 16)}`
  );
  const d = j?.daily;
  if (!d?.time?.length) return null;
  const out: WeatherDay[] = d.time.map((date: string, i: number) => {
    const day = {
      tMax: Number(d.temperature_2m_max?.[i] ?? 0),
      tMin: Number(d.temperature_2m_min?.[i] ?? 0),
      rainMm: Number(d.precipitation_sum?.[i] ?? 0),
      rainChance: Number(d.precipitation_probability_max?.[i] ?? 0),
      gustKmh: Number(d.wind_gusts_10m_max?.[i] ?? 0),
      code: Number(d.weather_code?.[i] ?? 0),
    };
    const why = judge(day);
    const [emoji, words] = describe(day.code);
    return {
      date,
      ...day,
      bad: !!why,
      why,
      summary: `${emoji} ${why || words} ${Math.round(day.tMax)}°/${Math.round(day.tMin)}°${
        !why && (day.rainChance >= 30 || day.rainMm >= 0.5) ? ` (סיכוי לגשם ${Math.round(day.rainChance)}%${day.rainMm >= 0.5 ? `, ~${Math.round(day.rainMm * 10) / 10} מ״מ` : ""})` : ""
      }`.replace(/\s+/g, " ").trim(),
    };
  });
  forecastCache.set(key, { at: Date.now(), days: out });
  return out;
}
