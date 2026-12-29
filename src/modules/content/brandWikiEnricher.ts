import { simplifyClaims, simplifySitelinks } from "wikibase-sdk";
import { wdk } from "wikibase-sdk/wikidata.org";

export interface FactEntry {
  key: string;
  val: string;
  citation?: string;
}

export interface BrandEnrichmentInput {
  slug: string;
  name: string;
  type: string;
  parentGroup?: string;
  website?: string;
  headOffice?: string;
  sectorSlug: string;
  registration?: string;
  existingDescription?: string;
  existingAbout?: string[];
  existingTrust?: Record<string, string>;
  existingFacts?: FactEntry[];
  offeringsCount?: number;
}

export interface BrandEnrichmentOutput {
  description: string;
  aboutContent: string[];
  facts: FactEntry[];
  wikidataId: string | null;
  foundedYear: string | null;
  headquarters: string | null;
  officialWebsite: string | null;
  wordCount: number;
}

export interface SectorCopyMeta {
  oneLiner: string;
  description: string;
  watch: string;
  regulator: string;
}

const HEADERS = {
  Accept: "application/json",
  "User-Agent": "TrustValueBot/1.0 (https://trustvalue.ai)",
};

export const SECTOR_COPY_META: Record<string, SectorCopyMeta> = {
  insurance: {
    oneLiner: "Claim settlement audits, solvency buffers, and policyholder protection across life, health, and motor insurers.",
    description: "Independent regulatory & claim-settlement index comparing IRDAI-licensed life, health, and general insurers across solvency, grievance turnaround, and real policyholder outcomes.",
    watch: "Premiums and underwriting loadings vary by age, city tier, and disclosed health history—compare claim settlement ratios, incurred claim ratios, and policy wordings before buying.",
    regulator: "IRDAI (Insurance Regulatory and Development Authority of India)",
  },
  banking: {
    oneLiner: "Fee transparency, loan spread clarity, and RBI Ombudsman compliance across banks and NBFCs.",
    description: "Audited banking and credit comparison covering savings, loans, and cards with transparent fee schedules, RBI Ombudsman complaint trends, and borrower service benchmarks.",
    watch: "Inspect effective annualised interest (APR), reset frequency, and foreclosure/prepayment clauses alongside headline ROI before signing loan sanction letters.",
    regulator: "RBI (Reserve Bank of India)",
  },
  investments: {
    oneLiner: "Expense ratio audits, lock-in disclosures, and SEBI-regulated product comparisons.",
    description: "Objective evaluation of fixed-income, mutual funds, bonds, and wealth products grounded in SEBI disclosure rules, expense drag, and lock-in liquidity.",
    watch: "Verify total expense ratios (TER), exit loads, credit ratings, and tax treatment relative to post-inflation return goals rather than trailing past performance alone.",
    regulator: "SEBI (Securities and Exchange Board of India) / RBI",
  },
  healthcare: {
    oneLiner: "Billing transparency, cashless insurer tie-ups, and clinical accreditation across hospitals.",
    description: "Verified hospital and healthcare network index evaluating NABH accreditation, cashless insurer desks, estimate-to-final-bill variance, and patient feedback.",
    watch: "Confirm room-rent caps, consumable exclusions, and cashless pre-authorization turnarounds with both the hospital TPA desk and your insurer prior to planned admissions.",
    regulator: "NMC / NABH / Clinical Establishments Act Authorities",
  },
  pharma: {
    oneLiner: "Manufacturing quality recalls, CDSCO compliance, and retail pharmacy fulfillment standards.",
    description: "Pharmaceutical and pharmacy trust telemetry tracking CDSCO/Schedule compliance, cold-chain integrity, batch safety alerts, and prescription fulfillment accuracy.",
    watch: "Verify batch expiry, Schedule H/H1 prescription safeguards, and generic molecule composition parity before substituting long-term medications.",
    regulator: "CDSCO (Central Drugs Standard Control Organisation) & NPPA",
  },
  telecom: {
    oneLiner: "Call-drop metrics, hidden VAS billing checks, and TRAI tariff compliance.",
    description: "Consumer telecom benchmark auditing prepaid/postpaid mobile, fiber broadband, and DTH services against TRAI Quality of Service norms and cancellation fairness.",
    watch: "Check post-fair-usage-policy (FUP) throttled speeds, router deposit refund terms, and auto-renewal mandates before committing to annual lock-in plans.",
    regulator: "TRAI (Telecom Regulatory Authority of India)",
  },
  "internet-ott": {
    oneLiner: "Subscription cancellation clarity, refund fairness, and digital dark-pattern audits.",
    description: "Streaming, cloud, and digital subscription index grading ease of cancellation, free-trial charge notices, and compliance with CCPA dark-pattern guidelines.",
    watch: "Watch for default auto-debit mandates after promotional trials and verify multi-device concurrency limits prior to annual billing.",
    regulator: "CCPA / MeitY (Ministry of Electronics and Information Technology)",
  },
  food: {
    oneLiner: "Label accuracy, FSSAI hygiene records, and quick-commerce refund fairness.",
    description: "Packaged food, grocery, and delivery reliability index combining FSSAI licensing checks, expiry/cold-chain handling, and consumer dispute responsiveness.",
    watch: "Inspect net weight, ingredient allergen panels, and FSSAI license numbers printed on every package and dark-store fulfillment receipt.",
    regulator: "FSSAI (Food Safety and Standards Authority of India)",
  },
  agriculture: {
    oneLiner: "Seed/input authenticity, MSP procurement access, and crop-insurance claim tracking.",
    description: "Agri-input, machinery, and cooperative trust index focused on germination guarantees, warranty fulfillment, and statutory crop-insurance transparency.",
    watch: "Preserve batch tags and tax invoices for seeds and fertilizers so statutory compensation claims remain enforceable in case of crop input failure.",
    regulator: "Ministry of Agriculture & Farmers' Welfare / State Seed Certification Agencies",
  },
  "real-estate": {
    oneLiner: "RERA completion timelines, carpet-area honesty, and escrow compliance across builders.",
    description: "Residential and commercial developer audit tracking RERA registration status, possession delay history, carpet-to-super-area ratios, and buyer grievance outcomes.",
    watch: "Verify RERA registration ID, sanctioned building plans, and 70% escrow compliance directly on the state RERA portal before paying booking advances.",
    regulator: "State RERA Authorities (Real Estate Regulatory Authority)",
  },
  utilities: {
    oneLiner: "Meter accuracy, outage restoration SLAs, and billing grievance redressal.",
    description: "Electricity, piped gas, water, and home utility service index monitoring tariff transparency, security deposit interest, and CGRF escalation SLAs.",
    watch: "Compare sanctioned-load fixed charges and meter-testing procedures under state electricity/PNGRB regulations before raising billing disputes.",
    regulator: "SERCs / PNGRB (Petroleum and Natural Gas Regulatory Board)",
  },
  automobiles: {
    oneLiner: "Recall history, spare-part pricing, and service-center warranty audits across OEMs.",
    description: "Passenger car, two-wheeler, and EV brand index measuring spare-part availability, periodic maintenance cost honesty, safety ratings, and authorized workshop quality.",
    watch: "Request itemized written job cards before workshop service and verify battery/powertrain warranty exclusions on EVs and performance models.",
    regulator: "MoRTH / ARAI / Central Consumer Protection Authority (CCPA)",
  },
  travel: {
    oneLiner: "Refund timeliness, surge-pricing disclosure, and DGCA passenger-rights compliance.",
    description: "Airlines, rail, bus, and travel-booking platform benchmark covering cancellation refund turnarounds, convenience-fee transparency, and delay compensation.",
    watch: "Check fare-bucket cancellation penalties and DGCA statutory refund windows before booking non-refundable itinerary bundles.",
    regulator: "DGCA / Ministry of Civil Aviation / CCPA",
  },
  education: {
    oneLiner: "Placement-claim verification, fee refund rules, and UGC/AICTE accreditation status.",
    description: "Universities, coaching institutes, and edtech audit evaluating statutory accreditation, loan-EMI cancellation rights, and verified graduate outcome claims.",
    watch: "Confirm UGC/AICTE recognition and written fee-refund schedules under regulatory guidelines before signing third-party education loan agreements.",
    regulator: "UGC / AICTE / Ministry of Education",
  },
  electronics: {
    oneLiner: "Warranty turnaround, repairability, BIS safety marks, and spare-part longevity.",
    description: "Consumer electronics and appliance brand index tracking authorized service center turnarounds, out-of-warranty spare costs, and BIS safety certification.",
    watch: "Check accidental/liquid damage exclusions, panel warranty terms, and official service-center coverage in your city before purchase.",
    regulator: "BIS (Bureau of Indian Standards) / MeitY / CCPA",
  },
  retail: {
    oneLiner: "Return/refund fairness, counterfeit controls, and marketplace seller accountability.",
    description: "Retail and e-commerce platform index auditing counterfeit screening, open-box return policies, and grievance officer turnaround times under E-Commerce Rules.",
    watch: "Verify authorized seller credentials and unboxing-video requirements for high-value electronics before completing checkout.",
    regulator: "Department of Consumer Affairs / CCPA (E-Commerce Rules)",
  },
  "jobs-skilling": {
    oneLiner: "Job-guarantee claim audits, fee-refund fairness, and verified employer authenticity.",
    description: "Recruitment platforms and vocational skilling providers evaluated for transparent fee structures, real placement verification, and candidate privacy safeguards.",
    watch: "Avoid upfront 'registration' fees promised against guaranteed interviews—verify written refund triggers in writing before enrolling.",
    regulator: "NSDC / Ministry of Skill Development & Entrepreneurship",
  },
  government: {
    oneLiner: "Citizen charter SLAs, CPGRAMS resolution speed, and public scheme eligibility clarity.",
    description: "Public services, ministries, and welfare schemes indexed for documented eligibility rules, DBT disbursement timelines, and citizen grievance redressal.",
    watch: "Apply exclusively through verified `.gov.in` portals and keep application acknowledgement numbers for statutory RTI or CPGRAMS tracking.",
    regulator: "DARPG / CPGRAMS & Statutory Citizen Charters",
  },
};

function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function trimSentencesToWordBudget(text: string, maxWords: number): string {
  if (countWords(text) <= maxWords) return text.trim();
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  const kept: string[] = [];
  let words = 0;
  for (const s of sentences) {
    const sw = countWords(s);
    if (words + sw <= maxWords || kept.length === 0) {
      kept.push(s.trim());
      words += sw;
    } else {
      break;
    }
  }
  return kept.join(" ").trim();
}

function normalize(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function hostFromUrl(raw?: string | null): string | null {
  if (!raw || raw.includes("example.com")) return null;
  try {
    return new URL(raw).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface WikiRichData {
  wikidataId: string;
  label: string | null;
  description: string | null;
  foundedYear: string | null;
  hqLabel: string | null;
  officialWebsite: string | null;
  parentOrgLabel: string | null;
  wikiExtract: string | null;
}

const INDUSTRY_KEYWORDS: Record<string, string[]> = {
  insurance: ["insurance", "insurer", "assurance", "life"],
  banking: ["bank", "banking", "financial", "credit"],
  investments: ["investment", "asset management", "financial", "bank"],
  healthcare: ["hospital", "healthcare", "medical", "clinic"],
  pharma: ["pharmaceutical", "pharma", "medicine", "biotech"],
  automobiles: ["motorcycle", "automotive", "vehicle", "car", "motors"],
  electronics: ["electronics", "semiconductor", "technology", "appliance"],
  "real-estate": ["real estate", "developer", "property", "housing"],
  government: ["ministry", "government", "india", "public"],
};

async function fetchWikiRichData(input: BrandEnrichmentInput): Promise<WikiRichData | null> {
  const queries = Array.from(
    new Set(
      [
        input.parentGroup?.trim(),
        input.name.trim(),
        input.name.replace(/\b(general|life|india)\b/gi, "").trim(),
      ].filter((q): q is string => Boolean(q && q.length >= 2)),
    ),
  );

  const candidateIds: string[] = [];
  const seen = new Set<string>();
  for (const q of queries.slice(0, 2)) {
    const searchUrl = wdk.searchEntities({ search: q, language: "en", limit: 5 });
    const sr = await fetchJson<{ search?: Array<{ id?: string }> }>(searchUrl);
    for (const item of sr?.search ?? []) {
      if (item.id && !seen.has(item.id)) {
        seen.add(item.id);
        candidateIds.push(item.id);
      }
    }
  }

  if (candidateIds.length === 0) return null;

  const entUrl = wdk.getEntities({
    ids: candidateIds.slice(0, 8) as `Q${number}`[],
    languages: ["en"],
    props: ["claims", "labels", "descriptions", "sitelinks"],
  });
  const entRes = await fetchJson<{
    entities?: Record<
      string,
      {
        id?: string;
        labels?: Record<string, { value?: string }>;
        descriptions?: Record<string, { value?: string }>;
        claims?: Record<string, unknown>;
        sitelinks?: Record<string, { title?: string }>;
      }
    >;
  }>(entUrl);

  const entities = entRes?.entities;
  if (!entities) return null;

  const websiteHost = hostFromUrl(input.website);
  const kws = INDUSTRY_KEYWORDS[input.sectorSlug] ?? [];
  const brandNorm = normalize(input.name);
  const parentNorm = normalize(input.parentGroup ?? "");

  const scored = candidateIds
    .map((id) => ({ id, entity: entities[id] }))
    .filter((x) => Boolean(x.entity))
    .map(({ id, entity }) => {
      const label = normalize(entity!.labels?.en?.value ?? "");
      const desc = normalize(entity!.descriptions?.en?.value ?? "");
      if (!label || desc.includes("disambiguation")) return { id, entity: entity!, score: -100 };

      const claims = simplifyClaims(entity!.claims as never) as Record<string, unknown[]>;
      let score = 0;

      const brandWords = brandNorm.split(/\s+/).filter((w) => w.length >= 3);
      const exactRe = new RegExp(`\\b${brandNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (label === brandNorm || (parentNorm && label === parentNorm)) score += 30;
      else if (exactRe.test(label) || (parentNorm && label.includes(parentNorm))) score += 20;
      else if (brandWords.some((w) => label.includes(w))) score += 8;
      else return { id, entity: entity!, score: -50 };

      for (const kw of kws) {
        if (desc.includes(kw) || label.includes(kw)) score += 20;
      }

      if (websiteHost && Array.isArray(claims.P856)) {
        for (const u of claims.P856) {
          if (typeof u === "string" && hostFromUrl(u) === websiteHost) score += 50;
        }
      }

      const countries = (claims.P17 ?? []) as string[];
      if (
        (input.sectorSlug === "insurance" ||
          input.sectorSlug === "banking" ||
          input.sectorSlug === "government" ||
          input.sectorSlug === "healthcare") &&
        countries.includes("Q668")
      ) {
        score += 20;
      }

      if (/\b(railway|song|album|film|band|football|cricket)\b/.test(desc) && !kws.some((k) => desc.includes(k))) {
        score -= 60;
      }

      return { id, entity: entity!, score };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  if (!best || best.score < 20) return null;

  const claims = simplifyClaims(best.entity.claims as never) as Record<string, unknown[]>;
  const sitelinks = simplifySitelinks(best.entity.sitelinks as never) as Record<string, string>;

  const lookupIds = [
    ...(Array.isArray(claims.P159) ? claims.P159.slice(0, 1) : []),
    ...(Array.isArray(claims.P749) ? claims.P749.slice(0, 1) : []),
  ].filter((x): x is string => typeof x === "string" && x.startsWith("Q"));

  let hqLabel: string | null = null;
  let parentOrgLabel: string | null = null;
  if (lookupIds.length > 0) {
    const relUrl = wdk.getEntities({
      ids: lookupIds as `Q${number}`[],
      languages: ["en"],
      props: ["labels"],
    });
    const relRes = await fetchJson<{
      entities?: Record<string, { labels?: Record<string, { value?: string }> }>;
    }>(relUrl);
    const hqId = claims.P159?.[0];
    const parId = claims.P749?.[0];
    if (typeof hqId === "string") hqLabel = relRes?.entities?.[hqId]?.labels?.en?.value ?? null;
    if (typeof parId === "string") parentOrgLabel = relRes?.entities?.[parId]?.labels?.en?.value ?? null;
  }

  let wikiExtract: string | null = null;
  const enTitle = sitelinks.enwiki;
  if (enTitle) {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=true&explaintext=true&exchars=1400&format=json&origin=*&titles=${encodeURIComponent(enTitle)}`;
    const wj = await fetchJson<{
      query?: { pages?: Record<string, { extract?: string }> };
    }>(wikiUrl);
    const pageObj = wj?.query?.pages ? Object.values(wj.query.pages)[0] : undefined;
    if (pageObj?.extract) {
      wikiExtract = trimSentencesToWordBudget(pageObj.extract.replace(/\s+/g, " "), 165);
    }
  }

  const inceptionRaw = typeof claims.P571?.[0] === "string" ? claims.P571[0] : null;
  const foundedMatch = inceptionRaw?.match(/^(\d{4})/);
  const officialWebsite = typeof claims.P856?.[0] === "string" ? claims.P856[0] : null;

  return {
    wikidataId: best.id,
    label: best.entity.labels?.en?.value ?? null,
    description: best.entity.descriptions?.en?.value ?? null,
    foundedYear: foundedMatch?.[1] ?? null,
    hqLabel,
    officialWebsite,
    parentOrgLabel,
    wikiExtract,
  };
}

function extractCityFromDescription(desc?: string, headOffice?: string): string | null {
  if (headOffice?.trim()) return headOffice.trim();
  const m = desc?.match(/headquartered in ([^.,;]+)/i);
  return m?.[1]?.trim() || null;
}

/**
 * Generates a verified, sector-accurate 300-400 word About narrative and non-duplicative
 * corporate Facts array for a brand using `wikibase-sdk` + CMS/regulatory metadata.
 */
export async function enrichProviderWithWiki(
  input: BrandEnrichmentInput,
): Promise<BrandEnrichmentOutput> {
  const sectorMeta = SECTOR_COPY_META[input.sectorSlug] ?? {
    oneLiner: `Audited consumer trust profile in ${input.sectorSlug}.`,
    description: `Verified consumer trust profile and statutory disclosures in ${input.sectorSlug}.`,
    watch: "Review service contracts and grievance escalation pathways before committing.",
    regulator: "Applicable Statutory & Consumer Protection Authority",
  };

  const wiki = await fetchWikiRichData(input);
  const hqDisplay = extractCityFromDescription(input.existingDescription, input.headOffice) || wiki?.hqLabel || null;
  const resolvedParent = input.parentGroup?.trim() || wiki?.parentOrgLabel || input.name;
  const resolvedWebsite =
    input.website && !input.website.includes("example.com")
      ? input.website
      : wiki?.officialWebsite || input.website || null;
  const validReg =
    input.registration && !/^SAMPLE-/i.test(input.registration) ? input.registration : null;

  const p1Parts: string[] = [];
  if (wiki?.wikiExtract && countWords(wiki.wikiExtract) >= 45) {
    p1Parts.push(wiki.wikiExtract);
  } else {
    const hqClause = hqDisplay ? ` headquartered in ${hqDisplay}` : "";
    const foundedClause = wiki?.foundedYear ? ` (established ${wiki.foundedYear})` : "";
    const parentClause =
      resolvedParent && normalize(resolvedParent) !== normalize(input.name)
        ? `, operating under ${resolvedParent}`
        : "";
    p1Parts.push(
      `${input.name} is a ${input.type.toLowerCase()}${hqClause}${foundedClause}${parentClause}, indexed on TrustValue under the ${input.sectorSlug.replace(/-/g, " ")} category.`,
    );
  }
  if (input.existingDescription && !/sample profile/i.test(input.existingDescription)) {
    const cleanDesc = input.existingDescription.trim().replace(/\.$/, "");
    const firstPara = p1Parts[0] ?? "";
    if (!firstPara.toLowerCase().includes(cleanDesc.toLowerCase().slice(0, 30))) {
      p1Parts.push(`${cleanDesc}.`);
    }
  }
  const p1 = p1Parts.join(" ").trim();

  const offeringPhrase =
    typeof input.offeringsCount === "number" && input.offeringsCount > 0
      ? `Its catalog currently covers ${input.offeringsCount} audited consumer ${input.offeringsCount === 1 ? "offering" : "offerings"} tracked for pricing clarity, service terms, and real-world fulfillment.`
      : `Consumers evaluate ${input.name} for contract clarity, day-to-day customer support responsiveness, and transparent pricing across its primary offerings.`;

  const p2 = `Within the ${input.sectorSlug.replace(/-/g, " ")} landscape, ${input.name} serves retail and institutional customers looking for reliable service delivery and clear post-purchase commitments. ${offeringPhrase} Evaluating a provider in this category requires looking beyond marketing brochures to examine turnaround times, fee disclosures, exclusion wording, and how consistently complaints are resolved across local branches and digital support desks.`;

  const regClause = validReg
    ? `${input.name} operates under registration reference ${validReg} overseen by ${sectorMeta.regulator}.`
    : `${input.name} falls under applicable compliance and consumer-protection standards supervised by ${sectorMeta.regulator}.`;

  const trustHighlights = Object.entries(input.existingTrust ?? {})
    .filter(([, v]) => Boolean(v) && !/^n\/a$/i.test(String(v).trim()))
    .slice(0, 3)
    .map(([k, v]) => `${k} (${v})`)
    .join(", ");

  const trustClause = trustHighlights
    ? ` Documented operational disclosures reviewed alongside its profile include ${trustHighlights}.`
    : " Prospective buyers should compare documented warranty, cancellation, or grievance-redressal SLAs side by side against category peers before committing.";

  const p3 = `${regClause}${trustClause} Independent verification emphasizes matching stated policy or product promises with written terms, escalation matrices, and publicly verifiable regulatory records.`;

  const p4 = `On TrustValue, ${input.name} starts from a neutral average baseline of 40 out of 100 and moves dynamically as authenticated user experiences, audited public disclosures, and multi-branch 100 km Google Maps reference ratings arrive—with thin review samples clearly labeled so buyers can judge evidence depth fairly. Zero brand sponsorships or paid placements influence these standings.`;

  const p5 = `Before purchasing or subscribing through ${input.name}, customers should retain written confirmations, fee schedules, and complaint ticket numbers, as documented paper trails remain essential for statutory escalation through ${sectorMeta.regulator} or consumer protection forums. Comparing peer turnaround SLAs and escalation responsiveness helps distinguish consistent operators from marketing-heavy competitors.`;

  const p6 = `TrustValue maintains this ${input.name} profile inside its public registry so consumers, researchers, and compliance analysts can audit verified corporate credentials alongside real customer feedback in one place. Whenever official filings, headquarters locations, or product disclosures change, administrators and editors can update or re-verify the profile directly through the TrustValue CMS so the storefront reflects current, accountable records.`;

  const paragraphs = [p1, p2, p3, p4];
  if (countWords(paragraphs.join(" ")) < 305) {
    paragraphs.push(p5);
  }
  if (countWords(paragraphs.join(" ")) < 305) {
    paragraphs.push(p6);
  }

  // Enforce crisp 300-400 word ceiling cleanly
  let totalWords = countWords(paragraphs.join(" "));
  if (totalWords > 398) {
    const excess = totalWords - 385;
    const headPara = paragraphs[0] ?? "";
    const p1Words = countWords(headPara);
    if (p1Words > excess + 55) {
      paragraphs[0] = trimSentencesToWordBudget(headPara, p1Words - excess);
    } else {
      const lastIdx = paragraphs.length - 1;
      const tailPara = paragraphs[lastIdx] ?? "";
      paragraphs[lastIdx] = trimSentencesToWordBudget(
        tailPara,
        Math.max(45, countWords(tailPara) - excess),
      );
    }
    totalWords = countWords(paragraphs.join(" "));
  }

  const facts: FactEntry[] = [];
  const addFact = (key: string, val?: string | null, citation = "1") => {
    if (!val || !val.trim() || /^n\/a$/i.test(val.trim())) return;
    if (!facts.some((f) => f.key.toLowerCase() === key.toLowerCase())) {
      facts.push({ key, val: val.trim(), citation });
    }
  };

  addFact("Entity Type", input.type, "1");
  addFact("Parent Organization", resolvedParent, "1");
  addFact("Headquarters", hqDisplay || "India", "1");
  if (wiki?.foundedYear) addFact("Founded", wiki.foundedYear, "1");
  addFact("Regulator / Oversight", sectorMeta.regulator, "1");
  if (validReg) addFact("Registration / License", validReg, "1");
  if (resolvedWebsite && !resolvedWebsite.includes("example.com")) {
    addFact("Official Website", resolvedWebsite, "1");
  }
  if (typeof input.offeringsCount === "number" && input.offeringsCount > 0) {
    addFact("Audited Products", `${input.offeringsCount} Tracked Offerings`, "2");
  }
  for (const [k, v] of Object.entries(input.existingTrust ?? {})) {
    addFact(k, String(v), "2");
  }

  const description =
    input.existingDescription && !/sample profile/i.test(input.existingDescription)
      ? input.existingDescription
      : `${input.name} — ${input.type}${hqDisplay ? ` headquartered in ${hqDisplay}` : ""}${wiki?.foundedYear ? ` (est. ${wiki.foundedYear})` : ""}, regulated under ${sectorMeta.regulator}.`;

  return {
    description,
    aboutContent: paragraphs,
    facts,
    wikidataId: wiki?.wikidataId ?? null,
    foundedYear: wiki?.foundedYear ?? null,
    headquarters: hqDisplay,
    officialWebsite: resolvedWebsite,
    wordCount: totalWords,
  };
}
