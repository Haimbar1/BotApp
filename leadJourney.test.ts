import test from "node:test";
import assert from "node:assert/strict";
import { cleanArrival, leadSource } from "./leadJourney.js";

test("the source of a lead, from the link that led to the landing page", () => {
  const s = (a: any) => leadSource(cleanArrival(a)).source;
  assert.equal(s({ utm_source: "facebook", utm_medium: "paid" }), "פייסבוק - מודעה ממומנת");
  assert.equal(s({ utm_source: "facebook", utm_medium: "post" }), "פייסבוק - פוסט או שיתוף");
  assert.equal(s({ utm_source: "instagram" }), "אינסטגרם (אתר)");
  assert.equal(s({ fbclid: "abc" }), "פייסבוק (אתר)");
  assert.equal(s({ ref: "l.facebook.com" }), "פייסבוק (אתר)");
  assert.equal(s({ ref: "www.google.com" }), "גוגל (אתר)");
  assert.equal(s({ utm_source: "whatsapp" }), "וואטסאפ (אתר)");
  assert.equal(s({}), "הדגמת בוט");
  const ad = leadSource(cleanArrival({ utm_source: "facebook", utm_medium: "paid", utm_campaign: "בוטים", utm_content: "{{ad.name}}", evil: "x" }));
  assert.equal(ad.campaign, "בוטים");
  assert.equal(ad.ad, undefined);
});
