import { createHash } from "node:crypto";
import type { AppEnv } from "../../../config/env.js";
import type { ExternalReview, SourcePolicy } from "../engine/ingest.js";
import type { ConnectorResult, ConnectorTarget, SourceAdapter } from "./types.js";

interface RedditTokenResponse {
  access_token?: string;
}

interface RedditListingResponse {
  data?: {
    children?: Array<{
      data?: {
        id?: string;
        title?: string;
        selftext?: string;
        author?: string;
        created_utc?: number;
        permalink?: string;
        score?: number;
        over_18?: boolean;
      };
    }>;
  };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function parseAtomEntries(xml: string, since?: Date): ExternalReview[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
  const results: ExternalReview[] = [];

  for (const entry of entries) {
    const id = entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1]?.trim() ?? "";
    const title = decodeXmlEntities(entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim();
    const contentRaw = decodeXmlEntities(
      entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] ?? "",
    );
    const author = decodeXmlEntities(
      entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1] ?? "redditor",
    ).trim();
    const link = entry.match(/<link[^>]+href="([^"]+)"/i)?.[1] ?? "";
    const updatedStr =
      entry.match(/<updated>([\s\S]*?)<\/updated>/i)?.[1]?.trim() ??
      entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim() ??
      "";
    const postedAt = updatedStr ? new Date(updatedStr) : new Date();

    if (since && postedAt < since) continue;
    const bodyText = `${title}\n${stripTags(contentRaw)}`.trim();
    if (bodyText.length < 25) continue;

    const extId = id || createHash("sha256").update(link || bodyText).digest("hex").slice(0, 16);
    results.push({
      sourceId: "reddit",
      externalId: extId,
      authorRef: createHash("sha256").update(author).digest("hex").slice(0, 16),
      text: bodyText.slice(0, 4000),
      postedAt,
      url: link || undefined,
    });
  }
  return results;
}

export class RedditAdapter implements SourceAdapter {
  readonly sourceId = "reddit";

  constructor(private readonly policy: SourcePolicy) {}

  isConfigured(_env: AppEnv): boolean {
    // Works with OAuth2 when keys exist, and public RSS search fallback without keys
    return true;
  }

  private async getOAuthToken(env: AppEnv): Promise<string | null> {
    const clientId = env.REDDIT_CLIENT_ID?.trim();
    const clientSecret = env.REDDIT_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return null;

    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const res = await fetch("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": env.REDDIT_USER_AGENT || "TrustValueBot/1.0",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as RedditTokenResponse;
    return json.access_token ?? null;
  }

  async collect(target: ConnectorTarget, env: AppEnv, since?: Date): Promise<ConnectorResult> {
    const query = (target.redditQuery || `"${target.name}" review OR experience`).trim();
    const userAgent = env.REDDIT_USER_AGENT || "TrustValueBot/1.0 (by /u/trustvalue)";

    try {
      const token = await this.getOAuthToken(env);
      if (token) {
        const url = `https://oauth.reddit.com/search?q=${encodeURIComponent(query)}&sort=relevance&t=year&limit=15&type=link`;
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            "User-Agent": userAgent,
          },
          signal: AbortSignal.timeout(8000),
        });

        if (res.ok) {
          const listing = (await res.json()) as RedditListingResponse;
          const children = listing.data?.children ?? [];
          const reviews: ExternalReview[] = [];

          for (const child of children) {
            const p = child.data;
            if (!p || p.over_18 || !p.id) continue;
            const postedAt = p.created_utc ? new Date(p.created_utc * 1000) : new Date();
            if (since && postedAt < since) continue;

            const combined = `${p.title ?? ""}\n${p.selftext ?? ""}`.trim();
            if (combined.length < 25) continue;

            reviews.push({
              sourceId: this.sourceId,
              externalId: p.id,
              authorRef: createHash("sha256")
                .update(p.author || "redditor")
                .digest("hex")
                .slice(0, 16),
              text: combined.slice(0, 4000),
              postedAt,
              url: p.permalink ? `https://www.reddit.com${p.permalink}` : undefined,
            });
          }

          return {
            sourceId: this.sourceId,
            configured: true,
            legalStatus: this.policy.legalStatus,
            fetchedCount: reviews.length,
            reviews,
            displayItems: [],
            note: `Fetched ${reviews.length} Reddit posts via official OAuth2 API.`,
          };
        }
      }

      // Zero-key public RSS fallback
      const rssUrl = `https://www.reddit.com/search.rss?q=${encodeURIComponent(query)}&sort=relevance&t=year&limit=15`;
      const rssRes = await fetch(rssUrl, {
        headers: {
          "User-Agent": userAgent,
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
        },
        signal: AbortSignal.timeout(8000),
      });

      if (!rssRes.ok) {
        return {
          sourceId: this.sourceId,
          configured: false,
          legalStatus: this.policy.legalStatus,
          fetchedCount: 0,
          reviews: [],
          displayItems: [],
          note: `Reddit public RSS returned HTTP ${rssRes.status}; configure REDDIT_CLIENT_ID & REDDIT_CLIENT_SECRET for reliable OAuth2 access.`,
        };
      }

      const xml = await rssRes.text();
      const reviews = parseAtomEntries(xml, since);
      return {
        sourceId: this.sourceId,
        configured: true,
        legalStatus: this.policy.legalStatus,
        fetchedCount: reviews.length,
        reviews,
        displayItems: [],
        note: `Fetched ${reviews.length} Reddit discussions via zero-key RSS fallback.`,
      };
    } catch (err) {
      return {
        sourceId: this.sourceId,
        configured: false,
        legalStatus: this.policy.legalStatus,
        fetchedCount: 0,
        reviews: [],
        displayItems: [],
        note: `Reddit fetch failed cleanly: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
