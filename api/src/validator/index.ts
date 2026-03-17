import axios, { AxiosResponse } from "axios";
import { XMLParser } from "fast-xml-parser";
import * as cheerio from "cheerio";
import robotsParser from "robots-parser";
import path from "path";
import { fileURLToPath } from "url";

import {
  Report,
  SiteReport,
  UrlResult,
  ValidationInput,
  SitemapResult,
  SchemaObject,
  Summary
} from "./types.js";
import { issueToFix, scoreGrade } from "./utils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_USER_AGENT = "SchemaSitemapValidator/1.0";
const SITEMAP_STALE_DAYS = 365;

const SEO_FIELDS = [
  ["Title", "title"],
  ["Meta Description", "meta_description"],
  ["Canonical URL", "canonical"],
  ["Canonical Match", "canonical_match"],
  ["OG Title", "og:title"],
  ["OG Description", "og:description"],
  ["OG Image", "og:image"],
  ["OG URL", "og:url"],
  ["OG Type", "og:type"],
  ["OG Site Name", "og:site_name"],
  ["Twitter Card", "twitter:card"],
  ["Twitter Title", "twitter:title"],
  ["Twitter Description", "twitter:description"],
  ["Twitter Image", "twitter:image"],
  ["Twitter Site", "twitter:site"],
  ["Facebook App ID", "fb:app_id"],
  ["Facebook Pages", "fb:pages"]
] as const;

const TITLE_LENGTH_MIN = 30;
const TITLE_LENGTH_MAX = 60;
const DESCRIPTION_LENGTH_MIN = 120;
const DESCRIPTION_LENGTH_MAX = 160;

const SEO_COVERAGE_KEYS = SEO_FIELDS.map(([, key]) => key);

const schemaRulesPath = path.join(__dirname, "..", "..", "data", "schema_rules.json");
const schemaOrgPropsPath = path.join(__dirname, "..", "..", "data", "schemaorg_properties.json");

const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });

export async function runValidation(input: ValidationInput): Promise<Report> {
  const userAgent = input.userAgent || DEFAULT_USER_AGENT;
  const { domains, sitemapUrls, pageUrls } = classifyTargets(input.targets);
  const rules = await loadSchemaRules();
  const schemaOrgRef = input.showAllowedProperties ? await loadSchemaOrgRef() : {};

  const groupedSitemaps = groupByDomain(sitemapUrls);
  const groupedPages = groupByDomain(pageUrls);

  const sites: SiteReport[] = [];
  for (const domain of domains) {
    const sitemapMode = sitemapUrls.length > 0 ? "explicit" : domains.length > 0 ? "robots" : "disabled";
    const site = await gatherSite({
      domain,
      maxUrls: input.maxUrlsPerSite,
      userAgent,
      sitemapMode,
      rules,
      schemaOrgRef,
      sitemapUrls: groupedSitemaps[domain] ?? [],
      pageUrls: groupedPages[domain] ?? []
    });
    sites.push(site);
  }

  const report: Report = {
    generatedAt: new Date().toISOString(),
    maxUrlsPerSite: input.maxUrlsPerSite,
    userAgent,
    rulesPath: schemaRulesPath,
    schemaorgRefPath: schemaOrgPropsPath,
    schemaorgRefLoaded: Object.keys(schemaOrgRef).length > 0,
    schemaorgTypes: Object.keys(schemaOrgRef).length,
    sites,
    summary: computeSummary(sites)
  };

  applyDuplicateCanonicals(report);
  report.summary = computeSummary(report.sites);
  return report;
}

async function loadSchemaRules(): Promise<Record<string, any>> {
  const fs = await import("fs/promises");
  try {
    const raw = await fs.readFile(schemaRulesPath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return { types: {} };
  }
}

async function loadSchemaOrgRef(): Promise<Record<string, string[]>> {
  const fs = await import("fs/promises");
  try {
    const raw = await fs.readFile(schemaOrgPropsPath, "utf-8");
    const data = JSON.parse(raw);
    if (data && typeof data === "object") return data;
    return {};
  } catch {
    return {};
  }
}

function classifyTargets(targets: string[]) {
  const domains: string[] = [];
  const sitemapUrls: string[] = [];
  const pageUrls: string[] = [];

  for (const raw of targets) {
    const value = raw.trim();
    if (!value) continue;
    const urlValue = value.includes("://") ? value : `https://${value}`;
    let parsed: URL;
    try {
      parsed = new URL(urlValue);
    } catch {
      continue;
    }
    const pathName = parsed.pathname || "";
    if (pathName.endsWith(".xml") || pathName.endsWith(".xml.gz") || pathName.toLowerCase().includes("sitemap")) {
      sitemapUrls.push(parsed.toString());
      continue;
    }
    if (pathName === "" || pathName === "/") {
      domains.push(parsed.hostname);
      continue;
    }
    pageUrls.push(parsed.toString());
  }

  return {
    domains: dedupe(domains.concat(extractDomains(sitemapUrls, pageUrls))),
    sitemapUrls: dedupe(sitemapUrls),
    pageUrls: dedupe(pageUrls)
  };
}

function extractDomains(sitemapUrls: string[], pageUrls: string[]) {
  const domains: string[] = [];
  for (const url of [...sitemapUrls, ...pageUrls]) {
    try {
      const parsed = new URL(url);
      domains.push(parsed.hostname);
    } catch {
      continue;
    }
  }
  return domains;
}

function groupByDomain(urls: string[]) {
  const map: Record<string, string[]> = {};
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      map[parsed.hostname] = map[parsed.hostname] || [];
      map[parsed.hostname].push(url);
    } catch {
      continue;
    }
  }
  return map;
}

function dedupe(values: string[]) {
  return Array.from(new Set(values));
}

async function gatherSite({
  domain,
  maxUrls,
  userAgent,
  sitemapMode,
  rules,
  schemaOrgRef,
  sitemapUrls,
  pageUrls
}: {
  domain: string;
  maxUrls: number;
  userAgent: string;
  sitemapMode: "explicit" | "robots" | "disabled";
  rules: Record<string, any>;
  schemaOrgRef: Record<string, string[]>;
  sitemapUrls: string[];
  pageUrls: string[];
}): Promise<SiteReport> {
  const { robots, robotsUrl, robotsStatus, robotsError, robotsSitemaps } = await fetchRobots(domain, userAgent);

  let sitemapQueue: string[] = [];
  if (sitemapMode === "explicit") {
    sitemapQueue = sitemapUrls;
  } else if (sitemapMode === "robots") {
    sitemapQueue = robotsSitemaps.length ? robotsSitemaps : [`https://${domain}/sitemap.xml`];
  }

  const sitemaps: SitemapResult[] = [];
  const urls: string[] = [];
  const seenSitemaps = new Set<string>();

  while (sitemapQueue.length && urls.length < maxUrls) {
    const sitemapUrl = sitemapQueue.shift();
    if (!sitemapUrl || seenSitemaps.has(sitemapUrl)) continue;
    seenSitemaps.add(sitemapUrl);

    const { response, error } = await fetchUrl(sitemapUrl, userAgent);
    if (!response) {
      sitemaps.push(emptySitemapResult(sitemapUrl, undefined, error || "Fetch error"));
      continue;
    }

    if (response.status >= 400) {
      sitemaps.push(emptySitemapResult(sitemapUrl, response.status, undefined));
      continue;
    }

    const xml = response.data as string;
    let parsed: any;
    try {
      parsed = xmlParser.parse(xml);
    } catch (err: any) {
      sitemaps.push(emptySitemapResult(sitemapUrl, response.status, `Invalid XML: ${err?.message || err}`));
      continue;
    }

    if (parsed.sitemapindex) {
      const entries = ensureArray(parsed.sitemapindex.sitemap);
      const locs = entries.map((entry: any) => entry.loc).filter(Boolean);
      sitemapQueue.push(...locs);
      const lastmodMissing = entries.filter((entry: any) => !entry.lastmod).length;
      const lastmodInvalid = entries.filter((entry: any) => entry.lastmod && !parseIsoDate(entry.lastmod)).length;
      const lastmodStale = entries.filter((entry: any) => isStale(entry.lastmod)).length;
      sitemaps.push({
        url: sitemapUrl,
        statusCode: response.status,
        kind: "sitemapindex",
        sitemapsFound: locs.length,
        lastmodMissing,
        lastmodInvalid,
        lastmodStale,
        changefreqMissing: 0,
        changefreqInvalid: 0,
        priorityInvalid: 0,
        newsEntries: 0,
        newsMissingPublication: 0,
        newsPublicationNames: []
      });
      continue;
    }

    if (parsed.urlset) {
      const entries = ensureArray(parsed.urlset.url);
      const newUrls = entries
        .map((entry: any) => entry.loc)
        .filter((loc: string) => loc && sameDomain(loc, domain));
      for (const url of newUrls) {
        if (urls.length >= maxUrls) break;
        if (!urls.includes(url)) urls.push(url);
      }

      const lastmodMissing = entries.filter((entry: any) => !entry.lastmod).length;
      const lastmodInvalid = entries.filter((entry: any) => entry.lastmod && !parseIsoDate(entry.lastmod)).length;
      const lastmodStale = entries.filter((entry: any) => isStale(entry.lastmod)).length;
      const changefreqMissing = entries.filter((entry: any) => !entry.changefreq).length;
      const changefreqInvalid = entries.filter((entry: any) => entry.changefreq && !isValidChangefreq(entry.changefreq)).length;
      const priorityInvalid = entries.filter((entry: any) => entry.priority && !isValidPriority(entry.priority)).length;

      const newsEntries = entries.filter((entry: any) => entry["news:news"] || entry["news:publication"]).length;
      let newsMissingPublication = 0;
      const newsPublicationNames: string[] = [];
      for (const entry of entries) {
        const news = entry["news:news"] || {};
        const pub = news["news:publication"] || {};
        const name = pub["news:name"] || entry["news:publication_name"] || "";
        if (newsEntries) {
          if (!name) newsMissingPublication += 1;
          else newsPublicationNames.push(name);
        }
      }

      sitemaps.push({
        url: sitemapUrl,
        statusCode: response.status,
        kind: "urlset",
        urlsFound: entries.length,
        lastmodMissing,
        lastmodInvalid,
        lastmodStale,
        changefreqMissing,
        changefreqInvalid,
        priorityInvalid,
        newsEntries,
        newsMissingPublication,
        newsPublicationNames: Array.from(new Set(newsPublicationNames))
      });
      continue;
    }

    sitemaps.push(emptySitemapResult(sitemapUrl, response.status, "Unknown sitemap type"));
  }

  const notes: string[] = [];
  if (sitemapMode === "explicit" && sitemapUrls.length) {
    notes.push("Using provided sitemap URLs.");
  }
  if (sitemapMode === "disabled") {
    notes.push("Sitemap crawling disabled; using only explicit URLs.");
  }
  if (sitemapMode !== "disabled" && urls.length === 0 && sitemapQueue.length === 0) {
    notes.push("No URLs found in sitemaps.");
  }

  for (const url of pageUrls) {
    if (!urls.includes(url)) urls.push(url);
  }

  const urlResults: UrlResult[] = [];
  for (const url of urls) {
    const result = await checkUrl(url, robots, userAgent, rules, schemaOrgRef);
    urlResults.push(result);
  }

  return {
    domain,
    robotsUrl,
    robotsStatus,
    robotsError,
    sitemaps,
    urls: urlResults,
    notes
  };
}

async function fetchRobots(domain: string, userAgent: string) {
  const robotsUrl = `https://${domain}/robots.txt`;
  const { response, error } = await fetchUrl(robotsUrl, userAgent);
  if (!response) {
    return {
      robots: robotsParser(robotsUrl, ""),
      robotsUrl,
      robotsStatus: undefined,
      robotsError: error || "Fetch error",
      robotsSitemaps: []
    };
  }
  if (response.status >= 400) {
    return {
      robots: robotsParser(robotsUrl, ""),
      robotsUrl,
      robotsStatus: response.status,
      robotsError: undefined,
      robotsSitemaps: []
    };
  }
  const robotsText = response.data as string;
  const rp = robotsParser(robotsUrl, robotsText);
  const robotsSitemaps = robotsText
    .split("\n")
    .filter((line) => line.toLowerCase().startsWith("sitemap:"))
    .map((line) => line.split(":").slice(1).join(":").trim())
    .filter(Boolean);
  return {
    robots: rp,
    robotsUrl,
    robotsStatus: response.status,
    robotsError: undefined,
    robotsSitemaps
  };
}

async function fetchUrl(url: string, userAgent: string): Promise<{ response?: AxiosResponse; error?: string }> {
  try {
    const response = await axios.get(url, {
      headers: { "User-Agent": userAgent },
      timeout: 20000,
      maxRedirects: 5,
      responseType: "text",
      validateStatus: () => true
    });
    return { response };
  } catch (err: any) {
    return { error: err?.message || "Fetch error" };
  }
}

function ensureArray<T>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function parseIsoDate(value?: string) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isStale(value?: string) {
  const parsed = parseIsoDate(value);
  if (!parsed) return false;
  const diffDays = (Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays > SITEMAP_STALE_DAYS;
}

function isValidChangefreq(value: string) {
  const allowed = new Set(["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"]);
  return allowed.has(value.trim().toLowerCase());
}

function isValidPriority(value: string) {
  const num = Number(value);
  return !Number.isNaN(num) && num >= 0 && num <= 1;
}

function sameDomain(url: string, domain: string) {
  try {
    return new URL(url).hostname === domain;
  } catch {
    return false;
  }
}

function emptySitemapResult(url: string, statusCode?: number, error?: string): SitemapResult {
  return {
    url,
    statusCode,
    error,
    lastmodMissing: 0,
    lastmodInvalid: 0,
    lastmodStale: 0,
    changefreqMissing: 0,
    changefreqInvalid: 0,
    priorityInvalid: 0,
    newsEntries: 0,
    newsMissingPublication: 0,
    newsPublicationNames: []
  };
}

async function checkUrl(
  url: string,
  robots: ReturnType<typeof robotsParser>,
  userAgent: string,
  rules: Record<string, any>,
  schemaOrgRef: Record<string, string[]>
): Promise<UrlResult> {
  if (!robots.isAllowed(url, userAgent)) {
    return emptyUrlResult(url, {
      indexabilityStatus: "Blocked (robots.txt)",
      indexabilityReasons: ["Blocked by robots.txt"],
      issues: ["Blocked by robots.txt"],
      skippedByRobots: true
    });
  }

  const { response, error } = await fetchUrl(url, userAgent);
  if (!response) {
    return emptyUrlResult(url, {
      indexabilityStatus: "Error",
      indexabilityReasons: [error || "Fetch error"],
      issues: [error || "Fetch error"]
    });
  }

  const contentType = response.headers["content-type"] || "";
  if (response.status >= 400) {
    return emptyUrlResult(url, {
      httpStatus: response.status,
      contentType,
      indexabilityStatus: "Error",
      indexabilityReasons: [`HTTP ${response.status}`],
      issues: [`HTTP ${response.status}`]
    });
  }

  if (contentType && !contentType.toLowerCase().includes("text/html")) {
    return emptyUrlResult(url, {
      httpStatus: response.status,
      contentType,
      indexabilityStatus: "Non-HTML",
      indexabilityReasons: ["Non-HTML content"],
      issues: [`Skipped non-HTML content-type: ${contentType}`]
    });
  }

  const html = response.data as string;
  const $ = cheerio.load(html);
  const seoMeta = extractSeoMeta($, url);
  const { robotsMeta, metaDirectives } = extractRobotsMeta($);
  const xRobotsTag = String(response.headers["x-robots-tag"] || "");
  const xDirectives = parseDirectives(xRobotsTag);
  const redirectChain = getRedirectChain(response);
  const finalUrl = redirectChain.length ? redirectChain[redirectChain.length - 1] : response.request?.res?.responseUrl || url;

  const soft404 = detectSoft404($);
  const hreflang = extractHreflang($);
  const pagination = extractPagination($);
  const authBlocked = detectAccessBlock($, response.status);

  const indexability = classifyIndexability({
    skippedByRobots: false,
    httpStatus: response.status,
    contentType,
    metaDirectives,
    xDirectives,
    canonicalMatch: seoMeta["canonical_match"],
    redirectChain,
    finalUrl,
    soft404
  });

  const { jsonLdBlocks, jsonLdTypes, jsonLdObjects, issues, warnings } = extractJsonLd(
    html,
    rules,
    schemaOrgRef
  );

  const seoIssues: string[] = [];
  const seoWarnings: string[] = [];
  applySeoIssues(seoMeta, seoIssues, seoWarnings);

  if (soft404) warnings.push("Soft 404 suspected (200 status with not-found content)");
  if (hreflang.issues.length) warnings.push(`Hreflang issues: ${hreflang.issues.slice(0, 3).join("; ")}`);
  if (authBlocked) warnings.push(`Access block suspected: ${authBlocked}`);

  return {
    url,
    httpStatus: response.status,
    contentType,
    indexabilityStatus: indexability.status,
    indexabilityReasons: indexability.reasons,
    robotsMeta,
    xRobotsTag,
    finalUrl,
    redirectChain,
    canonical: seoMeta["canonical"] || "",
    canonicalMatch: (seoMeta["canonical_match"] as "Yes" | "No" | "N/A") || "N/A",
    soft404,
    hreflangStatus: hreflang.status,
    hreflangIssues: hreflang.issues,
    pagination,
    authBlocked,
    duplicateCanonical: false,
    canonicalTargetCount: 0,
    seoMeta,
    seoIssues,
    seoWarnings,
    jsonLdBlocks,
    jsonLdTypes,
    jsonLdObjects,
    issues: issues.concat(seoIssues),
    warnings: warnings.concat(seoWarnings)
  };
}

function emptyUrlResult(url: string, overrides?: Partial<UrlResult> & { skippedByRobots?: boolean }): UrlResult {
  return {
    url,
    httpStatus: overrides?.httpStatus,
    contentType: overrides?.contentType,
    indexabilityStatus: overrides?.indexabilityStatus,
    indexabilityReasons: overrides?.indexabilityReasons ?? [],
    robotsMeta: "",
    xRobotsTag: "",
    finalUrl: url,
    redirectChain: [],
    canonical: "",
    canonicalMatch: "N/A",
    soft404: false,
    hreflangStatus: "Not checked",
    hreflangIssues: [],
    pagination: "Not checked",
    authBlocked: "",
    duplicateCanonical: false,
    canonicalTargetCount: 0,
    seoMeta: {},
    seoIssues: [],
    seoWarnings: [],
    jsonLdBlocks: 0,
    jsonLdTypes: [],
    jsonLdObjects: [],
    issues: overrides?.issues ?? [],
    warnings: overrides?.warnings ?? []
  };
}

function extractSeoMeta($: cheerio.CheerioAPI, url: string) {
  const meta: Record<string, string> = {};
  const title = $("title").first().text().trim();
  if (title) meta.title = title;
  const desc = $("meta[name='description']").attr("content") || "";
  if (desc) meta.meta_description = desc.trim();

  const canonical = $("link[rel='canonical']").attr("href") || "";
  if (canonical) meta.canonical = canonical.trim();

  const ogKeys = ["og:title", "og:description", "og:image", "og:url", "og:type", "og:site_name"]; 
  for (const key of ogKeys) {
    const value = $("meta[property='" + key + "']").attr("content");
    if (value) meta[key] = value.trim();
  }

  const twKeys = ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "twitter:site"];
  for (const key of twKeys) {
    const value = $("meta[name='" + key + "']").attr("content");
    if (value) meta[key] = value.trim();
  }

  const fbApp = $("meta[property='fb:app_id']").attr("content");
  if (fbApp) meta["fb:app_id"] = fbApp.trim();
  const fbPages = $("meta[property='fb:pages']").attr("content");
  if (fbPages) meta["fb:pages"] = fbPages.trim();

  meta.canonical_match = compareCanonical(url, meta.canonical || "") ? "Yes" : "No";
  if (!meta.canonical) meta.canonical_match = "N/A";

  return meta;
}

function applySeoIssues(meta: Record<string, string>, issues: string[], warnings: string[]) {
  const title = meta.title || "";
  if (title) {
    if (title.length < TITLE_LENGTH_MIN) warnings.push("Title too short");
    if (title.length > TITLE_LENGTH_MAX) warnings.push("Title too long");
  } else {
    issues.push("Missing title tag");
  }

  const desc = meta.meta_description || "";
  if (desc) {
    if (desc.length < DESCRIPTION_LENGTH_MIN) warnings.push("Meta description too short");
    if (desc.length > DESCRIPTION_LENGTH_MAX) warnings.push("Meta description too long");
  } else {
    warnings.push("Missing meta description");
  }

  if (meta.canonical_match === "No") {
    issues.push("Canonical URL does not match page URL");
  }
}

function compareCanonical(url: string, canonical: string) {
  if (!canonical) return false;
  try {
    const a = new URL(url);
    const b = new URL(canonical, a);
    return normalizeUrl(a.toString()) === normalizeUrl(b.toString());
  } catch {
    return false;
  }
}

function normalizeUrl(url: string) {
  try {
    const parsed = new URL(url);
    const params = parsed.searchParams;
    ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"].forEach((p) =>
      params.delete(p)
    );
    parsed.search = params.toString();
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url;
  }
}

function extractRobotsMeta($: cheerio.CheerioAPI) {
  const directives: string[] = [];
  const rawParts: string[] = [];
  $("meta").each((_, el) => {
    const name = ($(el).attr("name") || $(el).attr("http-equiv") || "").toLowerCase();
    if (!["robots", "googlebot", "bingbot"].includes(name)) return;
    const content = ($(el).attr("content") || "").trim();
    if (content) {
      rawParts.push(`${name}: ${content}`);
      directives.push(...parseDirectives(content));
    }
  });
  return { robotsMeta: rawParts.join("; "), metaDirectives: Array.from(new Set(directives)) };
}

function parseDirectives(value: string) {
  return value
    .toLowerCase()
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function getRedirectChain(response: AxiosResponse) {
  const chain: string[] = [];
  const redirects = (response.request as any)?._redirectable?._redirects || [];
  if (Array.isArray(redirects)) {
    for (const redirect of redirects) {
      if (redirect.url) chain.push(redirect.url);
    }
  }
  const finalUrl = response.request?.res?.responseUrl;
  if (finalUrl && !chain.includes(finalUrl)) chain.push(finalUrl);
  return chain;
}

function detectSoft404($: cheerio.CheerioAPI) {
  const title = $("title").text().toLowerCase();
  const text = $("body").text().toLowerCase();
  const snippet = text.slice(0, 5000);
  const titleHits = ["404", "page not found", "not found", "error 404", "does not exist", "gone"].some((p) =>
    title.includes(p)
  );
  const bodyHits = [
    "page not found",
    "404",
    "error 404",
    "not found",
    "does not exist",
    "no longer available",
    "sorry, we can't",
    "sorry, we couldnt",
    "oops"
  ].some((p) => snippet.includes(p));
  return titleHits || (bodyHits && text.length < 3500);
}

function extractHreflang($: cheerio.CheerioAPI) {
  const links = $("link[rel][hreflang]");
  const codes: string[] = [];
  const issues: string[] = [];
  const pattern = /^[a-zA-Z]{2,3}(-[a-zA-Z]{2})?$/;
  links.each((_, el) => {
    const rel = $(el).attr("rel") || "";
    if (!String(rel).toLowerCase().includes("alternate")) return;
    const code = ($(el).attr("hreflang") || "").trim();
    const href = ($(el).attr("href") || "").trim();
    if (!href) issues.push(`hreflang ${code || "(missing)"} missing href`);
    if (code) {
      codes.push(code.toLowerCase());
      if (code.toLowerCase() !== "x-default" && !pattern.test(code)) {
        issues.push(`invalid hreflang: ${code}`);
      }
    } else {
      issues.push("hreflang missing code");
    }
  });
  if (codes.length === 0) {
    return { status: "Not present", issues: [] as string[] };
  }
  const dupes = codes.filter((code, idx) => codes.indexOf(code) !== idx);
  for (const dup of Array.from(new Set(dupes))) {
    issues.push(`duplicate hreflang: ${dup}`);
  }
  if (issues.length) {
    return { status: `Invalid (${issues.length} issues)`, issues };
  }
  return { status: "Valid", issues: [] as string[] };
}

function extractPagination($: cheerio.CheerioAPI) {
  let hasPrev = false;
  let hasNext = false;
  $("link[rel]").each((_, el) => {
    const rel = ($(el).attr("rel") || "").toLowerCase();
    if (rel.includes("prev")) hasPrev = true;
    if (rel.includes("next")) hasNext = true;
  });
  if (!hasPrev && !hasNext) return "Not present";
  return [hasPrev ? "rel=prev" : "", hasNext ? "rel=next" : ""].filter(Boolean).join(", ");
}

function detectAccessBlock($: cheerio.CheerioAPI, status: number) {
  if ([401, 403, 451].includes(status)) return `Blocked (HTTP ${status})`;
  const text = $("body").text().toLowerCase();
  const snippet = text.slice(0, 5000);
  const phrases = [
    "access denied",
    "not authorized",
    "unauthorized",
    "forbidden",
    "sign in",
    "login",
    "subscribe to continue",
    "verify you are human",
    "captcha",
    "blocked in your region",
    "geo-blocked"
  ];
  for (const phrase of phrases) {
    if (snippet.includes(phrase)) return `Suspected: ${phrase}`;
  }
  return "";
}

function classifyIndexability({
  skippedByRobots,
  httpStatus,
  contentType,
  metaDirectives,
  xDirectives,
  canonicalMatch,
  redirectChain,
  finalUrl,
  soft404
}: {
  skippedByRobots: boolean;
  httpStatus: number;
  contentType: string;
  metaDirectives: string[];
  xDirectives: string[];
  canonicalMatch: string;
  redirectChain: string[];
  finalUrl: string;
  soft404: boolean;
}) {
  const reasons: string[] = [];
  if (skippedByRobots) return { status: "Blocked (robots.txt)", reasons: ["Blocked by robots.txt"] };
  if (!httpStatus) return { status: "Error", reasons: ["Fetch failed"] };
  if (httpStatus >= 400) return { status: "Error", reasons: [`HTTP ${httpStatus}`] };
  if (contentType && !contentType.toLowerCase().includes("text/html")) return { status: "Non-HTML", reasons: [`Content-Type: ${contentType}`] };

  const directives = new Set([...metaDirectives, ...xDirectives]);
  if (directives.has("noindex") || directives.has("none")) {
    return { status: "Blocked (noindex)", reasons: ["noindex directive present"] };
  }

  let status: UrlResult["indexabilityStatus"] = "Indexable";
  if (directives.has("nofollow")) reasons.push("nofollow directive present");
  if (directives.has("noarchive")) reasons.push("noarchive directive present");
  if (directives.has("nosnippet")) reasons.push("nosnippet directive present");
  if (directives.has("noimageindex")) reasons.push("noimageindex directive present");

  if (redirectChain.length) {
    status = "Redirected";
    reasons.push(`Redirected to ${finalUrl}`);
  }
  if (canonicalMatch === "No") {
    if (status === "Indexable") status = "Canonicalized";
    reasons.push("Canonical points to a different URL");
  }
  if (soft404) {
    if (status === "Indexable") status = "Uncertain (soft 404)";
    reasons.push("Soft 404 suspected (200 with not-found content)");
  }

  if (!reasons.length) reasons.push("No blocking signals detected");
  return { status, reasons };
}

function extractJsonLd(html: string, rules: Record<string, any>, schemaOrgRef: Record<string, string[]>) {
  const $ = cheerio.load(html);
  const scripts = $("script[type='application/ld+json']");
  const jsonLdObjects: SchemaObject[] = [];
  const jsonLdTypes: string[] = [];
  const issues: string[] = [];
  const warnings: string[] = [];

  scripts.each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        extractSchemaNode(node, rules, schemaOrgRef, jsonLdObjects, jsonLdTypes, issues, warnings, "root");
      }
    } catch (err: any) {
      issues.push(`Invalid JSON-LD block: ${err?.message || err}`);
    }
  });

  return {
    jsonLdBlocks: scripts.length,
    jsonLdTypes: Array.from(new Set(jsonLdTypes)),
    jsonLdObjects,
    issues,
    warnings
  };
}

function extractSchemaNode(
  node: any,
  rules: Record<string, any>,
  schemaOrgRef: Record<string, string[]>,
  jsonLdObjects: SchemaObject[],
  jsonLdTypes: string[],
  issues: string[],
  warnings: string[],
  source: string
) {
  if (!node || typeof node !== "object") return;
  if (node["@graph"] && Array.isArray(node["@graph"])) {
    for (const child of node["@graph"]) {
      extractSchemaNode(child, rules, schemaOrgRef, jsonLdObjects, jsonLdTypes, issues, warnings, source);
    }
    return;
  }

  const types = getTypes(node);
  if (!types.length) return;
  jsonLdTypes.push(...types);

  const summary = summarizeSchemaObject(node, types, rules, schemaOrgRef, source);
  jsonLdObjects.push(summary);

  for (const key of Object.keys(node)) {
    if (key.startsWith("@")) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item && typeof item === "object") {
          extractSchemaNode(item, rules, schemaOrgRef, jsonLdObjects, jsonLdTypes, issues, warnings, `${types[0]}.${key}`);
        }
      });
    } else if (value && typeof value === "object") {
      extractSchemaNode(value, rules, schemaOrgRef, jsonLdObjects, jsonLdTypes, issues, warnings, `${types[0]}.${key}`);
    }
  }
}

function getTypes(node: any): string[] {
  const raw = node["@type"] || node.type;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  return [String(raw)];
}

function summarizeSchemaObject(
  obj: any,
  types: string[],
  rules: Record<string, any>,
  schemaOrgRef: Record<string, string[]>,
  source: string
): SchemaObject {
  const summary: SchemaObject = { type: types.join(", "), source };
  const propertiesUsed = Object.keys(obj).filter((key) => !key.startsWith("@"));
  if (propertiesUsed.length) summary.propertiesUsed = propertiesUsed.join(", ");

  const propPairs: string[] = [];
  for (const prop of propertiesUsed) {
    const value = stringifyNode(obj[prop]);
    if (value) propPairs.push(`${prop}: ${truncate(value, 160)}`);
  }
  if (propPairs.length) summary.propertiesUsedValues = propPairs.join(" || ");

  const missingRequired: string[] = [];
  const missingRecommended: string[] = [];
  for (const t of types) {
    const rulesForType = rules?.types?.[t] || { required: [], recommended: [] };
    for (const prop of rulesForType.required || []) {
      if (!hasValue(obj, prop)) missingRequired.push(`${t}:${prop}`);
    }
    for (const prop of rulesForType.recommended || []) {
      if (!hasValue(obj, prop)) missingRecommended.push(`${t}:${prop}`);
    }
  }
  if (missingRequired.length) summary.missingRequired = missingRequired.join(", ");
  if (missingRecommended.length) summary.missingRecommended = missingRecommended.join(", ");

  if (Object.keys(schemaOrgRef).length) {
    const allowed = new Set<string>();
    for (const t of types) {
      const props = schemaOrgRef[t] || [];
      props.forEach((prop) => allowed.add(prop));
    }
    summary.allowedProperties = Array.from(allowed).slice(0, 30).join(", ");
    summary.allowedPropertiesFull = Array.from(allowed).join(", ");
    summary.allowedPropertiesCount = allowed.size;
  }

  summary.name = stringifyNode(obj.name);
  summary.headline = stringifyNode(obj.headline);
  summary.description = stringifyNode(obj.description);
  summary.url = stringifyNode(obj.url);
  summary.mainEntityOfPage = stringifyNode(obj.mainEntityOfPage);
  summary.datePublished = stringifyNode(obj.datePublished);
  summary.dateModified = stringifyNode(obj.dateModified);
  summary.author = extractName(obj.author || obj.creator || obj.byline);
  summary.publisher = extractName(obj.publisher);
  summary.image = extractImage(obj.image);
  summary.inLanguage = stringifyNode(obj.inLanguage);
  summary.breadcrumb = stringifyNode(obj.breadcrumb);
  summary.isPartOf = stringifyNode(obj.isPartOf);

  return summary;
}

function stringifyNode(value: any) {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(stringifyNode).filter(Boolean).join(", ");
  if (typeof value === "object") {
    if (value.url) return stringifyNode(value.url);
    if (value.name) return stringifyNode(value.name);
  }
  return "";
}

function extractName(value: any) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractName).filter(Boolean).join(", ");
  if (typeof value === "object") return value.name || value.url || "";
  return "";
}

function extractImage(value: any) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractImage).filter(Boolean).join(", ");
  if (typeof value === "object") return value.url || "";
  return "";
}

function hasValue(obj: any, prop: string) {
  if (!obj) return false;
  const value = obj[prop];
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

function truncate(value: string, limit: number) {
  if (value.length <= limit) return value;
  return value.slice(0, limit - 3) + "...";
}

function computeSummary(sites: SiteReport[]): Summary {
  let totalUrls = 0;
  let totalSitemaps = 0;
  let totalPageErrors = 0;
  let totalSchemaIssues = 0;
  let totalSchemaWarnings = 0;
  let totalSeoIssues = 0;
  let totalSeoWarnings = 0;
  let canonicalMismatch = 0;
  let titleDescIssueUrls = 0;
  let metaPresent = 0;

  let indexableUrls = 0;
  let blockedUrls = 0;
  let uncertainUrls = 0;
  let redirectedUrls = 0;
  let canonicalizedUrls = 0;
  let errorUrls = 0;
  let nonHtmlUrls = 0;

  const sitemapRecCounter: Record<string, number> = {};
  const schemaFixCounter: Record<string, number> = {};

  for (const site of sites) {
    totalSitemaps += site.sitemaps.length;
    totalUrls += site.urls.length;

    for (const sm of site.sitemaps) {
      for (const rec of sitemapRecommendations(sm)) {
        sitemapRecCounter[rec] = (sitemapRecCounter[rec] || 0) + 1;
      }
    }

    for (const result of site.urls) {
      if (result.httpStatus && result.httpStatus >= 400) totalPageErrors += 1;
      totalSeoIssues += result.seoIssues.length;
      totalSeoWarnings += result.seoWarnings.length;

      const schemaIssueCount = Math.max(result.issues.length - result.seoIssues.length, 0);
      const schemaWarningCount = Math.max(result.warnings.length - result.seoWarnings.length, 0);
      totalSchemaIssues += schemaIssueCount;
      totalSchemaWarnings += schemaWarningCount;
      for (const issue of result.issues) {
        const fix = issueToFix(issue);
        schemaFixCounter[fix] = (schemaFixCounter[fix] || 0) + 1;
      }

      if (result.canonicalMatch === "No") canonicalMismatch += 1;
      const title = result.seoMeta.title || "";
      const desc = result.seoMeta.meta_description || "";
      const titleOk = title.length >= TITLE_LENGTH_MIN && title.length <= TITLE_LENGTH_MAX;
      const descOk = desc.length >= DESCRIPTION_LENGTH_MIN && desc.length <= DESCRIPTION_LENGTH_MAX;
      if (!titleOk || !descOk) titleDescIssueUrls += 1;

      for (const key of SEO_COVERAGE_KEYS) {
        if (result.seoMeta[key]) metaPresent += 1;
      }

      switch (result.indexabilityStatus) {
        case "Indexable":
          indexableUrls += 1;
          break;
        case "Blocked (robots.txt)":
        case "Blocked (noindex)":
          blockedUrls += 1;
          break;
        case "Redirected":
          redirectedUrls += 1;
          break;
        case "Canonicalized":
          canonicalizedUrls += 1;
          break;
        case "Non-HTML":
          nonHtmlUrls += 1;
          break;
        case "Error":
          errorUrls += 1;
          break;
        case "Uncertain (soft 404)":
          uncertainUrls += 1;
          break;
        default:
          break;
      }
    }
  }

  const metaExpected = totalUrls * SEO_COVERAGE_KEYS.length;
  const metaCoveragePct = metaExpected ? Math.round((metaPresent / metaExpected) * 100) : 0;
  const metaMissing = metaExpected - metaPresent;

  const score = Math.max(0, 100 - Math.min(60, totalSchemaIssues + totalSchemaWarnings));
  const seoScore = Math.max(0, 100 - Math.min(60, totalSeoIssues * 5 + canonicalMismatch * 3));
  const schemaScore = Math.max(0, 100 - Math.min(70, totalSchemaIssues * 6));

  const topFixes = Object.entries({ ...sitemapRecCounter, ...schemaFixCounter })
    .map(([fix, count]) => ({ fix, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const highlights = [
    `Sites audited: ${sites.length}`,
    `Sitemaps checked: ${totalSitemaps}`,
    `URLs tested: ${totalUrls}`,
    `Page errors: ${totalPageErrors}`,
    `Schema issues: ${totalSchemaIssues}`,
    `Schema warnings: ${totalSchemaWarnings}`,
    `SEO issues: ${totalSeoIssues}`,
    `SEO warnings: ${totalSeoWarnings}`,
    `Meta coverage: ${metaCoveragePct}% (missing ${metaMissing})`,
    `Indexability: ${indexableUrls} indexable, ${blockedUrls} blocked, ${uncertainUrls} uncertain, ${redirectedUrls} redirected, ${canonicalizedUrls} canonicalized, ${errorUrls} errors, ${nonHtmlUrls} non-HTML`
  ];

  return {
    score,
    grade: scoreGrade(score),
    seoScore,
    seoGrade: scoreGrade(seoScore),
    schemaScore,
    schemaGrade: scoreGrade(schemaScore),
    metaCoveragePct,
    metaMissing,
    canonicalMismatch,
    titleDescIssueUrls,
    schemaIssues: totalSchemaIssues,
    indexableUrls,
    blockedUrls,
    uncertainUrls,
    redirectedUrls,
    canonicalizedUrls,
    errorUrls,
    nonHtmlUrls,
    highlights,
    topFixes
  };
}

function applyDuplicateCanonicals(report: Report) {
  const map = new Map<string, UrlResult[]>();
  for (const site of report.sites) {
    for (const result of site.urls) {
      const canonical = result.canonical || result.finalUrl || result.url;
      const list = map.get(canonical) || [];
      list.push(result);
      map.set(canonical, list);
    }
  }
  for (const list of map.values()) {
    const uniqueUrls = new Set(list.map((item) => item.url));
    if (uniqueUrls.size <= 1) continue;
    for (const item of list) {
      item.duplicateCanonical = true;
      item.canonicalTargetCount = uniqueUrls.size;
    }
  }
}

function sitemapRecommendations(sm: SitemapResult): string[] {
  const recs: string[] = [];
  if (sm.error) {
    recs.push(`Fix sitemap fetch/parsing error: ${sm.error}`);
    return recs;
  }
  if (sm.statusCode && sm.statusCode >= 400) {
    recs.push(`Fix sitemap HTTP status ${sm.statusCode}`);
    return recs;
  }
  if (sm.kind === "urlset") {
    if (sm.lastmodMissing) recs.push(`Add <lastmod> for ${sm.lastmodMissing} URLs`);
    if (sm.lastmodInvalid) recs.push(`Fix ${sm.lastmodInvalid} invalid <lastmod> values`);
    if (sm.lastmodStale) recs.push(`Review ${sm.lastmodStale} stale <lastmod> entries`);
    if (sm.changefreqMissing) recs.push(`Consider adding <changefreq> for ${sm.changefreqMissing} URLs`);
    if (sm.changefreqInvalid) recs.push(`Fix ${sm.changefreqInvalid} invalid <changefreq> values`);
    if (sm.priorityInvalid) recs.push(`Fix ${sm.priorityInvalid} invalid <priority> values`);
    if (sm.newsEntries && sm.newsMissingPublication) {
      recs.push(`Add <news:publication><news:name> for ${sm.newsMissingPublication} news entries`);
    }
  }
  return recs;
}
