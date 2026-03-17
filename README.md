# SEO Audit Platform (Angular 15 + Node)

This repo contains:
- `api/` Node + TypeScript backend (Cloud Run)
- `web/` Angular 15 frontend (GCS + Cloud CDN)

## Local dev

### API
```bash
cd api
npm install
npm run dev
```
API runs on `http://localhost:8080`.

### Web
```bash
cd web
npm install
npm start
```
Angular runs on `http://localhost:4200`.

> For local dev, configure a proxy or run the API on the same origin. If you need a proxy, we can add `proxy.conf.json`.

## Deploy (GCP)

### 1) Build and deploy API to Cloud Run
```bash
cd api
npm install
npm run build

gcloud builds submit --tag gcr.io/<PROJECT_ID>/seo-audit-api

gcloud run deploy seo-audit-api \
  --image gcr.io/<PROJECT_ID>/seo-audit-api \
  --platform managed \
  --region <REGION> \
  --allow-unauthenticated
```

### 2) Build and deploy Angular to Cloud Storage + CDN
```bash
cd web
npm install
npm run build

gsutil mb -p <PROJECT_ID> -l <REGION> gs://<BUCKET_NAME>

gsutil rsync -R dist/seo-audit-web gs://<BUCKET_NAME>

# Make files public

gsutil iam ch allUsers:objectViewer gs://<BUCKET_NAME>
```

(Optional) Enable Cloud CDN in front of the bucket for faster delivery.

## Notes
- `api/` ships the HTML report. The Angular app embeds it in an iframe.
- The Node validator includes sitemap checks, indexability checks, JSON‑LD validation, and SEO meta checks.


## Configure API base URL

Set `web/src/environments/environment.prod.ts` to your Cloud Run URL before building.
