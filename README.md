# Sasyam AI — Smart Irrigation, Telemetry & Multi-Channel Alert Platform

Production-ready agricultural telemetry, weather rain-skip compensation, smart irrigation scheduling, daily farm task planning, and multi-channel alert platform built with **Next.js 14 (App Router)**, **TypeScript**, **Tailwind CSS**, **PostgreSQL / SQLite**, and **Python FastAPI**.

---

## 1. Key Capabilities

- **Authentication, Sessions & RBAC**
  - Username / mobile (`+91`) + password sign-in and account registration (`POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`).
  - Passwords hashed with **bcrypt** (`bcryptjs`), server-side `sessions` table + signed JWTs (`JWT_SECRET`), login rate limiting, and time-limited password reset tokens.
  - Role-based field sharing (`OWNER`, `MANAGER`, `VIEWER`) via `/api/team`.
- **Reliable Telemetry Ingestion & Sensor Health**
  - REST endpoints (`POST /api/ingest/telemetry`, `POST /api/ingest/batch`) authenticated via per-sensor `x-device-token` (SHA-256 `device_token_hash`).
  - Deduplication on `(sensorId, timestamp)`, physical bounds & statistical outlier detection (`STATISTICAL_OUTLIER`), `dead_letter_queue`, and `FRESH` -> `STALE` -> `OFFLINE` sensor health tracking.
- **Weather Failover & Rain-Skip Compensation**
  - OpenWeatherMap primary forecast with automated Tomorrow.io and cached fallback (`STALE_FORECAST`).
  - 48-hour rainfall offset against FAO-56 crop stage deficit (`SKIP_IRRIGATION`, `REDUCE_IRRIGATION`, `PROCEED_IRRIGATION`) and groundwater savings calculation.
- **Today's Farm Schedule & Irrigation Management**
  - Chronological daily farm activity planner (`/api/farm-tasks`) with time-of-day illustrations, overlap detection, and ownership enforcement.
  - Irrigation schedule recommendations, execution tracking, and outcome reviews (`/api/irrigation/*`).
- **ML Irrigation Advisor & Multilingual AI Copilot**
  - Python FastAPI service (`smart_irrigation_api.py`) for irrigation advisory and Sarvam AI speech-to-text / translation / TTS (`/api/predictor/chat`, `/api/voice/*`).
- **Multi-Channel Alerts & Custom SMS Management**
  - Rule-based alert engine (`LOW_SOIL_MOISTURE_CRITICAL`, `LOW_SOIL_MOISTURE_WARNING`, `EXCESSIVE_SOIL_MOISTURE`, `SENSOR_OFFLINE`, `IRRIGATION_SCHEDULE_DELAY`, `IRRIGATION_EXECUTION_FAILURE`) with per-account and per-field thresholds.
  - **TextBee Android SMS Gateway**: `POST /gateway/send-sms` with `Idempotency-Key`, singular batch status `GET /gateway/devices/{deviceId}/sms-batch/{smsBatchId}`, HMAC-SHA256 signed webhooks (`POST /api/notifications/webhooks/textbee`), automatic 10-record polling fallback, and an **Administrator-Only Custom SMS Composer** (`/api/notifications/sms/custom`) locked to `ADMIN_FARMER_IDS` and `ADMIN_TEST_PHONE`.
  - **Browser Web Push (VAPID)**, **SendGrid Email**, and **Twilio SMS** with explicit opt-in consent, quiet hours, HMAC-keyed destination suppressions, and `SUBMISSION_UNKNOWN` safety.
  - **Multilingual Custom Templates** (`en`, `ta`, `hi`, `kn`) with account/field inheritance, validated variables, English fallback, and accurate **GSM-7 / UCS-2** SMS segment calculation.

---

## 2. Local Development Setup

### Prerequisites
- **Node.js 20+** and `npm`
- **Python 3.13** (for `smart_irrigation_api.py`)
- **PostgreSQL** (recommended) or automatic local **SQLite** fallback (`sasyam_ai.db`)

### 1. Install Dependencies
```powershell
npm install
py -3.13 -m venv --system-site-packages .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

### 2. Configure Environment Variables
```powershell
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
```
Populate `.env.local` with your database, `JWT_SECRET`, `CRON_SECRET`, `NOTIFICATION_HMAC_SECRET`, and any enabled provider keys (`TEXTBEE_*`, `SENDGRID_*`, `VAPID_*`, `SARVAM_API_KEY`, `OPENWEATHER_API_KEY`). **Never commit `.env` or `.env.local`.**

### 3. Run Development Servers
```powershell
npm run dev
```
This starts Next.js (`http://localhost:3000`) and the Python FastAPI service (`http://127.0.0.1:8000`).

---

## 3. Deploying to Vercel & Production

1. **PostgreSQL Required on Serverless Platforms (Vercel)**
   - Set `DATABASE_URL` to a hosted PostgreSQL instance (Neon, Supabase, RDS, Railway, etc.).
   - `lib/db/index.ts` lazy-loads `sqlite3` only when PostgreSQL is absent, so Vercel builds and serverless functions will not load the native `sqlite3` binary when `DATABASE_URL` is configured.
2. **Python FastAPI Service**
   - Vercel hosts the Next.js application (`npm run build`). Deploy `smart_irrigation_api.py` separately (e.g., Railway, Render, Fly.io, or Docker) and set `SMART_IRRIGATION_API_URL` in Vercel to that service's HTTPS URL.
3. **Required Production Environment Variables**
   ```env
   NODE_ENV=production
   REQUIRE_AUTH=true
   ENABLE_DEMO_ACCOUNT=false
   DATABASE_URL=postgresql://...
   PUBLIC_APP_URL=https://your-domain.example
   JWT_SECRET=<strong-random-32-byte-secret>
   CRON_SECRET=<strong-random-32-byte-secret>
   NOTIFICATION_HMAC_SECRET=<strong-random-32-byte-secret>
   ```
   Add provider variables as needed:
   - **TextBee SMS**: `TEXTBEE_API_KEY`, `TEXTBEE_DEVICE_ID`, `TEXTBEE_API_URL`, `TEXTBEE_WEBHOOK_SECRET`, `ADMIN_FARMER_IDS` (or `ADMIN_USERNAMES`), `ADMIN_TEST_PHONE`
   - **SendGrid Email**: `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL`, `SENDGRID_FROM_NAME`, `SENDGRID_WEBHOOK_PUBLIC_KEY`
   - **Web Push**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
4. **Webhooks & External Cron**
   - Register `https://<PUBLIC_APP_URL>/api/notifications/webhooks/textbee` in TextBee for `MESSAGE_SENT`, `MESSAGE_DELIVERED`, `MESSAGE_FAILED`, and `UNKNOWN_STATE`.
   - Schedule your external cron runner to call `POST /api/alerts/evaluate` and `POST /api/notifications/deliveries/process` over HTTPS with header `x-cron-secret: <CRON_SECRET>`.

---

## 4. Automated Verification

```powershell
# TypeScript & Production Build
npx tsc --noEmit
npm run build

# Core & Notification Test Suites (uses mocked provider transports)
npm test
npx tsx tests/textbee-sms-test.ts
npx tsx tests/textbee-delivery-and-custom-sms-test.ts
npx tsx tests/phase2e2-alert-engine-test.ts
npx tsx tests/phase2e4-sms-email-test.ts
npx tsx tests/phase-a4-2-notification-template-test.ts
npx tsx tests/phase-a4-3-notification-template-management-test.ts
npx tsx tests/phase-a4-4a-localization-test.ts

# Voice & Python Tests
npm run test:voice
python -m unittest discover -s tests -p test_voice_transcription.py
```
