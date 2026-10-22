/**
 * Traffic source and device classification, shared by visit tracking (browser) and orders (server)
 * so both are grouped the same way in reports.
 */

const ALIASES: Array<[RegExp, string]> = [
  [/^(fb|facebook|meta|facebook_ads|fb_ads)$/, "facebook"],
  [/^(ig|insta|instagram)$/, "instagram"],
  [/^(tt|tiktok|tiktok_ads)$/, "tiktok"],
  [/^(google|adwords|gads|google_ads|googleads)$/, "google"],
  [/^(snap|snapchat)$/, "snapchat"],
  [/^(yt|youtube)$/, "youtube"],
  [/^(wa|whatsapp)$/, "whatsapp"],
  [/^(email|newsletter|mail)$/, "email"],
];

const HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, "facebook"],
  [/(^|\.)instagram\.com$/, "instagram"],
  [/(^|\.)tiktok\.com$/, "tiktok"],
  [/(^|\.)google\.[a-z.]+$/, "google"],
  [/(^|\.)(youtube\.com|youtu\.be)$/, "youtube"],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, "whatsapp"],
  [/(^|\.)snapchat\.com$/, "snapchat"],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, "x"],
  [/(^|\.)(bing\.com|duckduckgo\.com|yahoo\.com)$/, "search"],
];

const clean = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);

/** facebook | instagram | tiktok | google | … | direct | <referring site> */
export function classifySource(utmSource?: string | null, referrer?: string | null): string {
  const utm = utmSource ? clean(utmSource) : "";
  if (utm) return ALIASES.find(([re]) => re.test(utm))?.[1] ?? utm;
  if (referrer) {
    try {
      const host = new URL(referrer).hostname.replace(/^www\./, "").toLowerCase();
      return HOSTS.find(([re]) => re.test(host))?.[1] ?? clean(host);
    } catch {
      /* not a URL */
    }
  }
  return "direct";
}

export function isSource(v: unknown): v is string {
  return typeof v === "string" && /^[a-z0-9._-]{1,24}$/.test(v);
}

export type Device = "mobile" | "tablet" | "desktop";

export function deviceOf(userAgent: string | null | undefined): Device {
  const ua = userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Opera Mini|IEMobile/i.test(ua)) return "mobile";
  return "desktop";
}
