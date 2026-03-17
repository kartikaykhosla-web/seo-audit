import { Report, UrlResult, SchemaObject } from "./types.js";

export function renderHtmlReport(report: Report) {
  const esc = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;");

  const lines: string[] = [];
  lines.push("<!doctype html>");
  lines.push("<html lang='en'>");
  lines.push("<head>");
  lines.push("<meta charset='utf-8'>");
  lines.push("<meta name='viewport' content='width=device-width, initial-scale=1'>");
  lines.push("<title>Schema & Sitemap Validation Report</title>");
  lines.push(
    "<style>"
    + "body{font-family:Arial,Helvetica,sans-serif;margin:24px;background:#f7f7f8;color:#222;}"
    + "h1{margin-bottom:4px;}"
    + ".meta{color:#555;margin-bottom:16px;}"
    + "table{border-collapse:collapse;width:100%;margin:12px 0;background:#fff;}"
    + "th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top;}"
    + "th{background:#f0f0f0;}"
    + ".badge{display:inline-block;padding:2px 6px;border-radius:10px;background:#e5e7eb;font-size:12px;}"
    + ".ok{background:#d1fae5;}"
    + ".warn{background:#fde68a;}"
    + ".err{background:#fecaca;}"
    + ".section{margin-top:24px;}"
    + ".issues{color:#b91c1c;}"
    + ".cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:16px 0;}"
    + ".card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:12px;box-shadow:0 1px 2px rgba(15,23,42,0.06);}"
    + ".card .label{font-size:12px;text-transform:uppercase;color:#6b7280;letter-spacing:0.04em;}"
    + ".card .value{font-size:22px;font-weight:700;color:#111827;margin-top:4px;}"
    + ".card .sub{font-size:12px;color:#6b7280;margin-top:4px;}"
    + ".schema-card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:10px;margin:8px 0;}"
    + ".schema-title{font-weight:600;color:#111827;margin-bottom:6px;}"
    + ".kv-table{width:100%;border-collapse:collapse;}"
    + ".kv-table th{width:220px;text-align:left;color:#6b7280;font-weight:600;padding:6px;border-bottom:1px solid #eee;vertical-align:top;}"
    + ".kv-table td{padding:6px;border-bottom:1px solid #eee;word-break:break-word;}"
    + ".kv-subtable{width:100%;border-collapse:collapse;}"
    + ".kv-subtable th{width:160px;text-align:left;color:#6b7280;font-weight:600;padding:4px 6px;border-bottom:1px dashed #eee;vertical-align:top;}"
    + ".kv-subtable td{padding:4px 6px;border-bottom:1px dashed #eee;word-break:break-word;}"
    + ".kv-details summary{font-weight:600;color:#2563eb;cursor:pointer;}"
    + "details{background:#fff;border:1px solid #ddd;padding:8px;border-radius:6px;margin:6px 0;}"
    + "summary{font-weight:bold;cursor:pointer;}"
    + "</style>"
  );
  lines.push("</head>");
  lines.push("<body>");

  lines.push("<h1>Schema & Sitemap Validation Report</h1>");
  lines.push(
    `<div class='meta'>Generated: ${esc(report.generatedAt)} | Max URLs/site: ${report.maxUrlsPerSite} | User-Agent: ${esc(report.userAgent)}</div>`
  );

  const summary = report.summary;
  lines.push("<div class='cards'>");
  lines.push(card("Overall Score", `${summary.score}/100`, `Grade: ${summary.grade}`));
  lines.push(card("SEO Score", `${summary.seoScore}/100`, `Grade: ${summary.seoGrade}`));
  lines.push(card("Schema Score", `${summary.schemaScore}/100`, `Grade: ${summary.schemaGrade}`));
  lines.push(card("Meta Coverage", `${summary.metaCoveragePct}%`, `Missing: ${summary.metaMissing}`));
  lines.push(card("Indexable", `${summary.indexableUrls}`, "URLs"));
  lines.push(card("Blocked", `${summary.blockedUrls}`, "URLs"));
  lines.push(card("Uncertain", `${summary.uncertainUrls}`, "URLs"));
  lines.push(card("Redirected", `${summary.redirectedUrls}`, "URLs"));
  lines.push("</div>");

  lines.push("<div class='section'>");
  lines.push("<h2>Highlights</h2>");
  lines.push("<ul>");
  summary.highlights.forEach((item) => lines.push(`<li>${esc(item)}</li>`));
  lines.push("</ul>");
  lines.push("</div>");

  for (const site of report.sites) {
    lines.push("<div class='section'>");
    lines.push(`<h2>Site: ${esc(site.domain)}</h2>`);
    if (site.notes.length) {
      site.notes.forEach((note) => lines.push(`<div class='issues'>${esc(note)}</div>`));
    }

    lines.push("<h3>Sitemaps</h3>");
    if (!site.sitemaps.length) {
      lines.push("<div>No sitemaps found.</div>");
    } else {
      lines.push("<table>");
      lines.push("<tr><th>Sitemap</th><th>Status</th><th>Type</th><th>Entries</th><th>SEO Checks</th><th>Error</th></tr>");
      for (const sm of site.sitemaps) {
        const status = sm.statusCode ?? "-";
        const entries = sm.urlsFound || sm.sitemapsFound || "-";
        const badge = sm.error || (sm.statusCode && sm.statusCode >= 400) ? "err" : "ok";
        const seoSummary = sitemapSeoSummary(sm);
        lines.push(
          `<tr><td>${esc(sm.url)}</td><td><span class='badge ${badge}'>${status}</span></td><td>${esc(sm.kind || "-")}</td><td>${entries}</td><td>${esc(seoSummary)}</td><td class='issues'>${esc(sm.error || "")}</td></tr>`
        );
      }
      lines.push("</table>");
    }

    lines.push("<h3>URLs</h3>");
    if (!site.urls.length) {
      lines.push("<div>No URLs tested.</div>");
    } else {
      lines.push("<table>");
      lines.push("<tr><th>URL</th><th>HTTP</th><th>Indexability</th><th>JSON-LD</th><th>Issues</th><th>Warnings</th></tr>");
      for (const result of site.urls) {
        const badge = result.httpStatus && result.httpStatus >= 400 ? "err" : result.issues.length ? "warn" : "ok";
        lines.push(
          `<tr><td>${esc(result.url)}</td><td><span class='badge ${badge}'>${result.httpStatus ?? "-"}</span></td><td>${esc(result.indexabilityStatus || "-")}</td><td>${result.jsonLdBlocks} blocks</td><td>${result.issues.length}</td><td>${result.warnings.length}</td></tr>`
        );
      }
      lines.push("</table>");

      for (const result of site.urls) {
        lines.push("<details>");
        lines.push(`<summary>${esc(result.url)}</summary>`);

        lines.push("<div><strong>Crawl Checks</strong></div>");
        lines.push("<table>");
        lines.push("<tr><th>Check</th><th>Status</th><th>Details</th></tr>");
        lines.push(crawlRow("robots.txt", result.indexabilityStatus?.includes("robots") ? "Blocked" : "Allowed", result.indexabilityStatus?.includes("robots") ? "Disallowed by robots.txt" : "Allowed by robots.txt"));
        lines.push(crawlRow("HTTP status", String(result.httpStatus ?? "Not checked"), result.httpStatus && result.httpStatus >= 200 && result.httpStatus < 300 ? "OK" : ""));
        lines.push(crawlRow("Meta robots", result.robotsMeta ? "Present" : "Pass", result.robotsMeta || "No meta robots tag"));
        lines.push(crawlRow("X-Robots-Tag", result.xRobotsTag ? "Present" : "Pass", result.xRobotsTag || "No X-Robots-Tag header"));
        lines.push(crawlRow("Canonical", result.canonicalMatch === "No" ? "Fail" : result.canonical ? "Pass" : "Info", result.canonical ? (result.canonicalMatch === "No" ? "Points to a different URL" : "Matches") : "No canonical tag"));
        lines.push(crawlRow("Redirects", result.redirectChain.length ? "Info" : "Pass", result.redirectChain.length ? result.redirectChain.join(" → ") : "No redirects"));
        lines.push(crawlRow("Soft 404", result.soft404 ? "Fail" : "Pass", result.soft404 ? "Soft 404 suspected" : "Not detected"));
        lines.push(crawlRow("Hreflang", result.hreflangStatus || "Not present", result.hreflangIssues.length ? result.hreflangIssues.join("; ") : "OK"));
        lines.push(crawlRow("Pagination (prev/next)", "Info", result.pagination || "Not present"));
        lines.push(crawlRow("Auth/geo/login block", result.authBlocked ? "Fail" : "Pass", result.authBlocked || "No access block detected"));
        lines.push(crawlRow("Duplicate canonicals", result.duplicateCanonical ? "Fail" : "Pass", result.duplicateCanonical ? `${result.canonicalTargetCount} URLs share the same canonical` : "No duplicate canonical targets"));
        lines.push("</table>");

        if (result.jsonLdObjects.length) {
          lines.push("<div><strong>Schema Objects (JSON-LD)</strong></div>");
          result.jsonLdObjects.forEach((obj) => {
            lines.push(renderSchemaCard(obj));
          });
        }

        if (result.issues.length || result.warnings.length) {
          lines.push("<div><strong>Issues & Warnings</strong></div>");
          lines.push("<table>");
          lines.push("<tr><th>Type</th><th>Detail</th></tr>");
          result.issues.forEach((issue) => lines.push(`<tr><td>Issue</td><td>${esc(issue)}</td></tr>`));
          result.warnings.forEach((warn) => lines.push(`<tr><td>Warning</td><td>${esc(warn)}</td></tr>`));
          lines.push("</table>");
        }

        lines.push("</details>");
      }
    }

    lines.push("</div>");
  }

  lines.push("</body></html>");
  return lines.join("\n");

  function card(label: string, value: string, sub: string) {
    return `<div class='card'><div class='label'>${esc(label)}</div><div class='value'>${esc(value)}</div><div class='sub'>${esc(sub)}</div></div>`;
  }

  function crawlRow(check: string, status: string, detail: string) {
    return `<tr><th>${esc(check)}</th><td>${esc(status)}</td><td>${esc(detail)}</td></tr>`;
  }
}

function renderSchemaCard(obj: SchemaObject) {
  const esc = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;");

  const fields: Array<[string, string | undefined]> = [
    ["Type", obj.type],
    ["Name", obj.name],
    ["Headline", obj.headline],
    ["Description", obj.description],
    ["URL", obj.url],
    ["MainEntityOfPage", obj.mainEntityOfPage],
    ["DatePublished", obj.datePublished],
    ["DateModified", obj.dateModified],
    ["Author", obj.author],
    ["Publisher", obj.publisher],
    ["Image", obj.image],
    ["InLanguage", obj.inLanguage],
    ["Breadcrumb", obj.breadcrumb],
    ["IsPartOf", obj.isPartOf]
  ];

  let html = `<div class='schema-card'><div class='schema-title'>${esc(obj.type)}</div><table class='kv-table'>`;
  for (const [label, value] of fields) {
    if (value) html += `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`;
  }

  if (obj.propertiesUsedValues) {
    const rows = obj.propertiesUsedValues.split("||").map((part) => {
      const [key, val] = part.split(":", 2);
      return `<tr><th>${esc(key.trim())}</th><td>${esc((val || "").trim())}</td></tr>`;
    });
    html += `<tr><th>Properties Used</th><td><table class='kv-subtable'><tr><th>Property</th><th>Value</th></tr>${rows.join("")}</table></td></tr>`;
  }

  if (obj.missingRequired) html += `<tr><th>Missing Required</th><td>${esc(obj.missingRequired)}</td></tr>`;
  if (obj.missingRecommended) html += `<tr><th>Missing Recommended</th><td>${esc(obj.missingRecommended)}</td></tr>`;

  if (obj.allowedPropertiesCount) {
    const count = obj.allowedPropertiesCount;
    const fullList = obj.allowedPropertiesFull || "";
    html += `<tr><th>Allowed Properties</th><td>${count} properties<details class='kv-details'><summary>Show full list</summary><div class='kv-long'>${esc(fullList)}</div></details></td></tr>`;
  }

  html += "</table></div>";
  return html;
}

function sitemapSeoSummary(sm: any) {
  const parts: string[] = [];
  if (sm.kind === "urlset" || sm.kind === "sitemapindex") {
    if (sm.lastmodMissing) parts.push(`lastmod missing: ${sm.lastmodMissing}`);
    if (sm.lastmodInvalid) parts.push(`lastmod invalid: ${sm.lastmodInvalid}`);
    if (sm.lastmodStale) parts.push(`lastmod stale(>${SITEMAP_STALE_DAYS}d): ${sm.lastmodStale}`);
    if (!sm.lastmodMissing && !sm.lastmodInvalid && !sm.lastmodStale) parts.push("lastmod OK");
  }
  if (sm.kind === "urlset") {
    if (sm.changefreqMissing) parts.push(`changefreq missing: ${sm.changefreqMissing}`);
    if (sm.changefreqInvalid) parts.push(`changefreq invalid: ${sm.changefreqInvalid}`);
    if (sm.priorityInvalid) parts.push(`priority invalid: ${sm.priorityInvalid}`);
    if (sm.newsEntries) parts.push(`news entries: ${sm.newsEntries}`);
    if (sm.newsMissingPublication) parts.push(`news pub missing: ${sm.newsMissingPublication}`);
  }
  return parts.length ? parts.join("; ") : "No SEO issues detected";
}
