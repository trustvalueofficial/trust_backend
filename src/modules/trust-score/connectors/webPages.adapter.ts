import { createHash } from "node:crypto";
import net from "node:net";
import type { AppEnv } from "../../../config/env.js";
import type { ExternalReview, SourcePolicy } from "../engine/ingest.js";
import type { ConnectorResult, ConnectorTarget, SourceAdapter } from "./types.js";

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split(".").map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  } else if (ipVersion === 6) {
    if (
      lower === "::1" ||
      lower.startsWith("fe80:") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd")
    ) {
      return true;
    }
  }
  return false;
}

async function isAllowedByRobots(targetUrl: URL): Promise<boolean> {
  try {
    const robotsRes = await fetch(`${targetUrl.origin}/robots.txt`, {
      headers: { "User-Agent": "TrustValueBot/1.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (!robotsRes.ok) return true;
    const txt = await robotsRes.text();

    let inWildcard = false;
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.split("#")[0]?.trim() ?? "";
      if (!line) continue;
      const lower = line.toLowerCase();
      if (lower.startsWith("user-agent:")) {
        const agent = lower.slice("user-agent:".length).trim();
        inWildcard = agent === "*" || agent.includes("trustvaluebot");
      } else if (inWildcard && lower.startsWith("disallow:")) {
        const rule = line.slice("disallow:".length).trim();
        if (rule === "/") return false;
        if (rule.length > 1 && targetUrl.pathname.startsWith(rule)) return false;
      }
    }
    return true;
  } catch {
    return true;
  }
}

function extractJsonLdReviews(html: string, pageUrl: string): ExternalReview[] {
  const scripts = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  const extracted: ExternalReview[] = [];

  const inspectNode = (node: unknown, idxPrefix: string) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((child, idx) => inspectNode(child, `${idxPrefix}-${idx}`));
      return;
    }

    const obj = node as Record<string, unknown>;
    const rawType = String(obj["@type"] ?? "");
    if (rawType.includes("Review")) {
      const ratingObj = obj.reviewRating as Record<string, unknown> | undefined;
      const ratingNum = ratingObj?.ratingValue !== undefined ? Number(ratingObj.ratingValue) : undefined;
      const authorObj = obj.author as Record<string, unknown> | string | undefined;
      const authorName =
        typeof authorObj === "string"
          ? authorObj
          : String(authorObj?.name ?? "web-reviewer");
      const text = String(obj.reviewBody ?? obj.description ?? obj.name ?? "").trim();
      const dateStr = String(obj.datePublished ?? "");
      if (text.length >= 20 || (ratingNum !== undefined && Number.isFinite(ratingNum))) {
        extracted.push({
          sourceId: "web_pages",
          externalId: createHash("sha256")
            .update(`${pageUrl}:${idxPrefix}:${authorName}:${text.slice(0, 80)}`)
            .digest("hex")
            .slice(0, 20),
          authorRef: createHash("sha256").update(authorName).digest("hex").slice(0, 16),
          rating: ratingNum !== undefined && ratingNum >= 1 && ratingNum <= 5 ? ratingNum : undefined,
          text: text.slice(0, 4000),
          postedAt: dateStr ? new Date(dateStr) : new Date(),
          url: pageUrl,
        });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") {
        inspectNode(val, `${idxPrefix}-n`);
      }
    }
  };

  scripts.forEach((block, sIdx) => {
    const inner = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try {
      const parsed = JSON.parse(inner) as unknown;
      inspectNode(parsed, `ld-${sIdx}`);
    } catch {
      // skip malformed JSON-LD
    }
  });

  return extracted;
}

function extractReadablePageSummary(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const title = withoutScripts.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  const bodyOnly = withoutScripts.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return `${title.replace(/\s+/g, " ").trim()}\n${bodyOnly}`.trim().slice(0, 4000);
}

export class WebPagesAdapter implements SourceAdapter {
  readonly sourceId = "web_pages";

  constructor(private readonly policy: SourcePolicy) {}

  isConfigured(_env: AppEnv): boolean {
    return true;
  }

  async collect(target: ConnectorTarget): Promise<ConnectorResult> {
    const candidateUrls = [
      ...(target.webUrls ?? []),
      ...(target.websiteUrl ? [target.websiteUrl] : []),
    ]
      .map((u) => u.trim())
      .filter(Boolean)
      .slice(0, 5);

    if (candidateUrls.length === 0) {
      return {
        sourceId: this.sourceId,
        configured: true,
        legalStatus: this.policy.legalStatus,
        fetchedCount: 0,
        reviews: [],
        displayItems: [],
        note: "No websiteUrl or webUrls provided for entity.",
      };
    }

    const reviews: ExternalReview[] = [];
    const notes: string[] = [];

    for (const rawUrl of candidateUrls) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        notes.push(`Skipped invalid URL: ${rawUrl}`);
        continue;
      }

      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        notes.push(`Skipped unsupported protocol: ${rawUrl}`);
        continue;
      }
      if (isPrivateOrBlockedHost(parsedUrl.hostname)) {
        notes.push(`Blocked private/internal host: ${parsedUrl.hostname}`);
        continue;
      }

      const allowed = await isAllowedByRobots(parsedUrl);
      if (!allowed) {
        notes.push(`Disallowed by robots.txt: ${parsedUrl.origin}`);
        continue;
      }

      try {
        const res = await fetch(parsedUrl.toString(), {
          headers: {
            "User-Agent": "TrustValueBot/1.0",
            Accept: "text/html,application/xhtml+xml,application/json",
          },
          signal: AbortSignal.timeout(8000),
        });

        if (!res.ok) {
          notes.push(`${parsedUrl.hostname} returned HTTP ${res.status}`);
          continue;
        }

        const contentType = res.headers.get("content-type") || "";
        const rawBody = (await res.text()).slice(0, 500_000);

        if (contentType.includes("application/json")) {
          reviews.push({
            sourceId: this.sourceId,
            externalId: createHash("sha256").update(parsedUrl.toString()).digest("hex").slice(0, 20),
            authorRef: parsedUrl.hostname,
            text: rawBody.slice(0, 4000),
            postedAt: new Date(),
            url: parsedUrl.toString(),
          });
          continue;
        }

        const ldReviews = extractJsonLdReviews(rawBody, parsedUrl.toString());
        if (ldReviews.length > 0) {
          reviews.push(...ldReviews);
        } else {
          const readable = extractReadablePageSummary(rawBody);
          if (readable.length >= 40) {
            reviews.push({
              sourceId: this.sourceId,
              externalId: createHash("sha256").update(parsedUrl.toString()).digest("hex").slice(0, 20),
              authorRef: parsedUrl.hostname,
              text: readable,
              postedAt: new Date(),
              url: parsedUrl.toString(),
            });
          }
        }
      } catch (err) {
        notes.push(
          `${parsedUrl.hostname} fetch error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      sourceId: this.sourceId,
      configured: true,
      legalStatus: this.policy.legalStatus,
      fetchedCount: reviews.length,
      reviews,
      displayItems: [],
      note: notes.length > 0 ? notes.join("; ") : `Extracted ${reviews.length} item(s) from web pages.`,
    };
  }
}
