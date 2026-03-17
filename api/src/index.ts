import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";

import { runValidation, type ValidationInput } from "./validator/index.js";
import { renderHtmlReport } from "./validator/report.js";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const reportsDir = path.join(__dirname, "..", "reports");

const requestSchema = z.object({
  targets: z.array(z.string().min(1)),
  maxUrlsPerSite: z.number().int().min(1).max(500).default(20),
  userAgent: z.string().optional(),
  showAllowedProperties: z.boolean().optional()
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/validate", async (req, res) => {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.format() });
  }

  const input: ValidationInput = {
    targets: parsed.data.targets,
    maxUrlsPerSite: parsed.data.maxUrlsPerSite,
    userAgent: parsed.data.userAgent,
    showAllowedProperties: parsed.data.showAllowedProperties ?? true
  };

  try {
    const report = await runValidation(input);
    const reportId = uuidv4();
    const html = renderHtmlReport(report);

    const fs = await import("fs/promises");
    await fs.mkdir(reportsDir, { recursive: true });
    await fs.writeFile(path.join(reportsDir, `${reportId}.html`), html, "utf-8");

    res.json({
      reportId,
      summary: report.summary,
      reportUrl: `/reports/${reportId}`,
      reportHtmlUrl: `/reports/${reportId}/html`
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Validation failed" });
  }
});

function serveReport(res: express.Response, reportId: string) {
  import("fs/promises")
    .then((fs) => fs.readFile(path.join(reportsDir, `${reportId}.html`), "utf-8"))
    .then((html) => res.type("text/html").send(html))
    .catch(() => res.status(404).json({ error: "Report not found" }));
}

app.get("/api/reports/:id", (req, res) => serveReport(res, req.params.id));
app.get("/api/reports/:id/html", (req, res) => serveReport(res, req.params.id));
app.get("/reports/:id", (req, res) => serveReport(res, req.params.id));
app.get("/reports/:id/html", (req, res) => serveReport(res, req.params.id));

const port = process.env.PORT ? Number(process.env.PORT) : 8080;
app.listen(port, () => {
  console.log(`SEO audit API running on :${port}`);
});
