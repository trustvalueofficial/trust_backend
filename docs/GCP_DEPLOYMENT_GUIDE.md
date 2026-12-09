# Google Cloud Deployment Guide — `trustvalue-api`

This guide uses your verified Cloud SQL instance:
- **Instance**: `trustscore123` (`PostgreSQL 18.7`, Enterprise, `4 vCPU`, `16 GB`)
- **Connection Name**: `cs-project-4qyh9r0o:us-east1:trustscore123`
- **Networking**: Private IP (`10.8.48.3` in `projects/cs-project-4qyh9r0o/global/networks/default`), Public IP **Disabled**

> **Important Networking Note**: Because `trustscore123` is in `us-east1` with **Private IP only**, deploy `trustvalue-api` in `us-east1` inside project `cs-project-4qyh9r0o` (with Direct VPC Egress or Cloud SQL Auth Proxy) to avoid cross-continent latency to `europe-west1`.

---

## Step 1–4: Local Setup & Verification (Local Machine)

```bash
git clone https://github.com/trustvalueofficial/trust_backend.git
cd trust_backend
npm ci
cp .env.example .env
npm run typecheck
npm test
npm run build
```

## Step 5–6: GCP Project & Required APIs (Cloud CLI)

```bash
export PROJECT_ID="cs-project-4qyh9r0o"
export REGION="us-east1"
export CLOUD_SQL_CONN="cs-project-4qyh9r0o:us-east1:trustscore123"

gcloud config set project "$PROJECT_ID"
gcloud services enable \
  run.googleapis.com \
  sqladmin.googleapis.com \
  secretmanager.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  logging.googleapis.com \
  monitoring.googleapis.com
```

## Step 7–8: Create Dedicated Least-Privilege Database User & Database

Connect to `trustscore123` via Cloud SQL Auth Proxy from a VPC-reachable host or Cloud Shell:

```sql
CREATE DATABASE trustvalue;
CREATE USER trustvalue_app WITH PASSWORD 'REPLACE_WITH_STRONG_GENERATED_PASSWORD';
GRANT CONNECT ON DATABASE trustvalue TO trustvalue_app;
\c trustvalue
GRANT USAGE, CREATE ON SCHEMA public TO trustvalue_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO trustvalue_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO trustvalue_app;
```

## Step 9: Store Secrets in Google Secret Manager (Cloud CLI)

Never pass passwords or JWT secrets as plain Cloud Run env vars:

```bash
printf '%s' 'REPLACE_WITH_STRONG_GENERATED_PASSWORD' | \
  gcloud secrets create tv-db-password --data-file=- --replication-policy=automatic

openssl rand -base64 48 | tr -d '\n' | \
  gcloud secrets create tv-jwt-access-secret --data-file=- --replication-policy=automatic
```

## Step 10: Create Dedicated Cloud Run Service Account & Least-Privilege IAM

```bash
gcloud iam service-accounts create trustvalue-api-sa \
  --display-name="TrustValue API Runtime Service Account"

export SA_EMAIL="trustvalue-api-sa@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/cloudsql.client"

gcloud secrets add-iam-policy-binding tv-db-password \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/secretmanager.secretAccessor"

gcloud secrets add-iam-policy-binding tv-jwt-access-secret \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/secretmanager.secretAccessor"
```

## Step 11–14: Build Image & Deploy to Cloud Run with Autoscaling & Probes

```bash
gcloud artifacts repositories create trustvalue \
  --repository-format=docker \
  --location="$REGION" \
  --description="TrustValue container images"

export IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/trustvalue/trustvalue-api:v1"
gcloud builds submit --tag "$IMAGE" .

gcloud run deploy trustvalue-api \
  --image="$IMAGE" \
  --region="$REGION" \
  --platform=managed \
  --service-account="$SA_EMAIL" \
  --add-cloudsql-instances="$CLOUD_SQL_CONN" \
  --network=default \
  --subnet=default \
  --vpc-egress=private-ranges-only \
  --set-env-vars="NODE_ENV=production,LOG_LEVEL=info,CLOUD_SQL_CONNECTION_NAME=${CLOUD_SQL_CONN},DB_NAME=trustvalue,DB_USER=trustvalue_app,DB_POOL_MAX=10,CORS_ALLOWED_ORIGINS=https://cms.trustvalue.ai,https://trustvalue.ai,COOKIE_SECURE=true,COOKIE_SAME_SITE=lax" \
  --set-secrets="DB_PASSWORD=tv-db-password:latest,JWT_ACCESS_SECRET=tv-jwt-access-secret:latest" \
  --min-instances=1 \
  --max-instances=20 \
  --concurrency=80 \
  --cpu=1 \
  --memory=512Mi \
  --timeout=30s \
  --cpu-boost \
  --allow-unauthenticated
```

Configure Cloud Run startup & liveness HTTP probes in Cloud Console (or YAML):
- **Startup probe**: `GET /health/ready`, port `8080`, period `10s`, failure threshold `3`
- **Liveness probe**: `GET /health/live`, port `8080`, period `15s`

## Step 15–17: Run Initial Migrations & Seed Super Admin

Run migrations as a one-off **Cloud Run Job** using the same image, VPC network, service account, and secrets:

```bash
gcloud run jobs create trustvalue-api-migrate \
  --image="$IMAGE" \
  --region="$REGION" \
  --service-account="$SA_EMAIL" \
  --set-cloudsql-instances="$CLOUD_SQL_CONN" \
  --network=default \
  --subnet=default \
  --vpc-egress=private-ranges-only \
  --set-env-vars="NODE_ENV=production,CLOUD_SQL_CONNECTION_NAME=${CLOUD_SQL_CONN},DB_NAME=trustvalue,DB_USER=trustvalue_app" \
  --set-secrets="DB_PASSWORD=tv-db-password:latest,JWT_ACCESS_SECRET=tv-jwt-access-secret:latest" \
  --command="node" \
  --args="dist/database/migrate.js"

gcloud run jobs execute trustvalue-api-migrate --region="$REGION" --wait
```

Verify deployed service:

```bash
export API_URL=$(gcloud run services describe trustvalue-api --region="$REGION" --format='value(status.url)')
curl -sS "${API_URL}/health/ready"
```

## Step 18–20: Monitoring, Alerts & Production Checklist

- **Cloud Monitoring Alerting Policies**:
  - 5xx error rate `> 1%` for 5 minutes
  - `p95` request latency `> 500ms` for 5 minutes
  - Cloud SQL CPU utilization `> 80%` or active connections `> 80%` of `max_connections`
  - `429` / `503` spike alerts
- **Production Checklist**:
  - [ ] Billing enabled on target GCP project
  - [ ] `JWT_ACCESS_SECRET` and `DB_PASSWORD` stored in Secret Manager (not env literals)
  - [ ] Migrations applied cleanly (`schema_migrations` verified)
  - [ ] Initial Super Admin password rotated immediately after first login
  - [ ] `CORS_ALLOWED_ORIGINS` restricted strictly to `https://cms.trustvalue.ai` and `https://trustvalue.ai`
  - [ ] Automated Cloud SQL daily backups + Point-in-Time Recovery (PITR) enabled
