export type IndexabilityStatus =
  | "Indexable"
  | "Blocked (robots.txt)"
  | "Blocked (noindex)"
  | "Canonicalized"
  | "Redirected"
  | "Non-HTML"
  | "Error"
  | "Uncertain (soft 404)";

export interface UrlResult {
  url: string;
  httpStatus?: number;
  contentType?: string;
  indexabilityStatus?: IndexabilityStatus;
  indexabilityReasons: string[];
  robotsMeta: string;
  xRobotsTag: string;
  finalUrl: string;
  redirectChain: string[];
  canonical: string;
  canonicalMatch: "Yes" | "No" | "N/A";
  soft404: boolean;
  hreflangStatus: string;
  hreflangIssues: string[];
  pagination: string;
  authBlocked: string;
  duplicateCanonical: boolean;
  canonicalTargetCount: number;
  seoMeta: Record<string, string>;
  seoIssues: string[];
  seoWarnings: string[];
  jsonLdBlocks: number;
  jsonLdTypes: string[];
  jsonLdObjects: SchemaObject[];
  issues: string[];
  warnings: string[];
}

export interface SchemaObject {
  type: string;
  name?: string;
  headline?: string;
  description?: string;
  url?: string;
  mainEntityOfPage?: string;
  datePublished?: string;
  dateModified?: string;
  author?: string;
  publisher?: string;
  image?: string;
  inLanguage?: string;
  breadcrumb?: string;
  isPartOf?: string;
  propertiesUsed?: string;
  propertiesUsedValues?: string;
  allowedProperties?: string;
  allowedPropertiesFull?: string;
  allowedPropertiesCount?: number;
  missingRequired?: string;
  missingRecommended?: string;
  source?: string;
}

export interface SitemapEntry {
  url: string;
  lastmod?: string;
  changefreq?: string;
  priority?: string;
  newsPublicationName?: string;
}

export interface SitemapResult {
  url: string;
  statusCode?: number;
  error?: string;
  kind?: "urlset" | "sitemapindex";
  urlsFound?: number;
  sitemapsFound?: number;
  lastmodMissing: number;
  lastmodInvalid: number;
  lastmodStale: number;
  changefreqMissing: number;
  changefreqInvalid: number;
  priorityInvalid: number;
  newsEntries: number;
  newsMissingPublication: number;
  newsPublicationNames: string[];
}

export interface SiteReport {
  domain: string;
  robotsUrl: string;
  robotsStatus?: number;
  robotsError?: string;
  sitemaps: SitemapResult[];
  urls: UrlResult[];
  notes: string[];
}

export interface Summary {
  score: number;
  grade: string;
  seoScore: number;
  seoGrade: string;
  schemaScore: number;
  schemaGrade: string;
  metaCoveragePct: number;
  metaMissing: number;
  canonicalMismatch: number;
  titleDescIssueUrls: number;
  schemaIssues: number;
  indexableUrls: number;
  blockedUrls: number;
  uncertainUrls: number;
  redirectedUrls: number;
  canonicalizedUrls: number;
  errorUrls: number;
  nonHtmlUrls: number;
  highlights: string[];
  topFixes: Array<{ fix: string; count: number }>;
}

export interface Report {
  generatedAt: string;
  maxUrlsPerSite: number;
  userAgent: string;
  rulesPath: string;
  schemaorgRefPath: string;
  schemaorgRefLoaded: boolean;
  schemaorgTypes: number;
  sites: SiteReport[];
  summary: Summary;
}

export interface ValidationInput {
  targets: string[];
  maxUrlsPerSite: number;
  userAgent?: string;
  showAllowedProperties?: boolean;
}
