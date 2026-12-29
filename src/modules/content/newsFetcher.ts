export const NEWS_SYNC_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export function isNewsSyncStale(newsSyncedAt: unknown, hasNewsList: boolean): boolean {
  if (!hasNewsList) return true;
  if (typeof newsSyncedAt !== "string" || !newsSyncedAt.trim()) return true;
  const parsed = Date.parse(newsSyncedAt);
  if (!Number.isFinite(parsed)) return true;
  return Date.now() - parsed >= NEWS_SYNC_TTL_MS;
}

export interface BrandNewsEntry {
  date: string;
  title: string;
  desc: string;
  url?: string;
  source?: string;
  citation?: string;
}

const SECTOR_QUERY_HINT: Record<string, string> = {
  insurance: "(insurance OR IRDAI OR claim OR policy)",
  banking: "(bank OR RBI OR loan OR credit)",
  healthcare: "(hospital OR healthcare OR NABH)",
  telecom: "(telecom OR TRAI OR 5G OR broadband)",
};

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function formatShortDate(raw?: string): string {
  if (!raw) {
    const now = new Date();
    return `${String(now.getUTCDate()).padStart(2, "0")} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`;
  }
  // GDELT seendate looks like 20261229T101500Z
  const gdeltMatch = raw.match(/^(\d{4})(\d{2})(\d{2})T/);
  if (gdeltMatch) {
    const y = Number(gdeltMatch[1]);
    const m = Number(gdeltMatch[2]) - 1;
    const d = Number(gdeltMatch[3]);
    if (m >= 0 && m < 12) {
      return `${String(d).padStart(2, "0")} ${MONTHS[m]} ${y}`;
    }
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getUTCDate()).padStart(2, "0")} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
  }
  return raw.slice(0, 16);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchFromGdelt(query: string, maxRecords: number): Promise<BrandNewsEntry[]> {
  const url =
    `https://api.gdeltproject.org/api/v2/doc/doc` +
    `?query=${encodeURIComponent(query)}` +
    `&mode=ArtList&maxrecords=${maxRecords}&sort=DateDesc&format=json`;

  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "TrustValueBot/1.0" },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      articles?: Array<{
        url?: string;
        title?: string;
        seendate?: string;
        domain?: string;
      }>;
    };
    const seen = new Set<string>();
    const out: BrandNewsEntry[] = [];
    for (const art of json.articles ?? []) {
      const title = (art.title ?? "").trim();
      if (!title || title.length < 8) continue;
      const key = title.toLowerCase().slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);
      const domain = (art.domain ?? "").trim();
      out.push({
        date: formatShortDate(art.seendate),
        title,
        desc: domain ? `Reported via ${domain}.` : "Recent news coverage indexed via GDELT.",
        url: art.url,
        source: domain || "GDELT",
      });
      if (out.length >= maxRecords) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchFromGoogleNewsRss(query: string, maxRecords: number): Promise<BrandNewsEntry[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/rss+xml, application/xml, text/xml", "User-Agent": "TrustValueBot/1.0" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const out: BrandNewsEntry[] = [];
    const seen = new Set<string>();

    for (const itemXml of items) {
      const rawTitle = itemXml.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "";
      const rawLink = itemXml.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "";
      const rawDate = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "";
      const rawSource = itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? "";

      const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, "").trim();
      const source = decodeXmlEntities(rawSource) || "Google News";
      if (!title || title.length < 8) continue;
      const key = title.toLowerCase().slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);

      out.push({
        date: formatShortDate(rawDate),
        title,
        desc: `Published by ${source}.`,
        url: rawLink.trim() || undefined,
        source,
      });
      if (out.length >= maxRecords) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Fetches news bulletins for a brand or product using GDELT DOC 2.0 API first,
 * falling back to Google News RSS if GDELT times out or returns no articles.
 */
export async function fetchEntityNews(args: {
  name: string;
  sectorSlug: string;
  maxRecords?: number;
}): Promise<{ items: BrandNewsEntry[]; sourceUsed: "gdelt" | "google_news_rss" | "none" }> {
  const maxRecords = Math.min(Math.max(args.maxRecords ?? 5, 1), 10);
  const sectorHint = SECTOR_QUERY_HINT[args.sectorSlug] ?? "";
  const gdeltQuery = `"${args.name}" ${sectorHint} sourcelang:eng`.trim();
  const rssQuery = `"${args.name}" ${args.sectorSlug === "insurance" ? "insurance" : ""}`.trim();

  const gdeltItems = await fetchFromGdelt(gdeltQuery, maxRecords);
  if (gdeltItems.length > 0) {
    return { items: gdeltItems, sourceUsed: "gdelt" };
  }

  const rssItems = await fetchFromGoogleNewsRss(rssQuery, maxRecords);
  if (rssItems.length > 0) {
    return { items: rssItems, sourceUsed: "google_news_rss" };
  }

  return { items: [], sourceUsed: "none" };
}
