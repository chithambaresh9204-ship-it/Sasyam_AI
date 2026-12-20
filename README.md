# Sasyam AI — Backend Specification: Authentication, Sensor Ingestion & Weather Integration

Production-ready backend ingestion engine and live dashboard built with **Next.js 14 (App Router)**, **TypeScript**, **Tailwind CSS**, **SQLite / TimescaleDB**, and **MQTT**.

---

## 1. System Scope & Architecture

This system implements the complete backend specification for **Sasyam AI**:
- **Authentication & Session Management (Section 1):**
  - Direct username / mobile + password login and account creation (no OTP flow).
  - Strict input validation:
    - `username`: unique, 3–20 characters, alphanumeric + underscore (`/^[a-zA-Z0-9_]{3,20}$/`).
    - `phone`: exactly 10 numeric digits, sanitized, stored with `+91` prefix.
    - `email`: standard email validation, unique.
    - `password`: minimum 8 characters, hashed with **bcrypt** before storage — never stored or logged in plain text.
    - `confirmPassword`: verified server-side.
  - Sign up returns `201 Created` and pre-fills the login form with the newly registered username.
  - Login accepts **username** or **phone** (with or without `+91`), plus password.
  - Generic "invalid credentials" message on failure to prevent account enumeration.
  - Rate limiting on repeated failed attempts (locks identifier after 5 failed attempts).
  - Out-of-band time-limited reset token generation for forgot-password (`POST /api/auth/forgot-password`). Password reset invalidates all existing sessions for that account.
  - Server-side session store (`sessions` table) with HTTP-only cookies and Bearer tokens; logout invalidates the token in the session store.
  - Pre-seeded fixed QA/demo account: `farmer_sethu` (password: `DemoFarmer@123`).
- **Reliable Telemetry Ingestion Pipeline (Section 2 & 5):**
  - **REST Endpoints:** `POST /api/ingest/telemetry` & `POST /api/ingest/batch`.
  - **MQTT Topics:** `sasyam/{fieldId}/{sensorId}/telemetry`, `status`, and `battery`.
  - **Asynchronous Queue:** Returns `202 Accepted` immediately with a receipt ticket (`tkt_...`), routing packets to an asynchronous background worker.
  - **Deduplication:** Automatically drops and logs duplicate packets matching `(sensorId, timestamp)`.
  - **Outlier Detection:** Rejects physical impossibilities (moisture `< 0%` or `> 100%`, temperature `< -10°C` or `> 65°C`); flags statistical jumps (`> 20.0%` swing in 1 tick with pump `OFF`) as `STATISTICAL_OUTLIER`.
  - **Dead-Letter Queue:** Malformed or repeated failures are captured in `dead_letter_queue` with reason codes.
  - **Sensor Health:** Evaluates age since last tick; flags `STALE` after 15 minutes and `SENSOR_OFFLINE` after 30 minutes.
- **Failover Weather API Integration (Section 3):**
  - Primary provider: **OpenWeatherMap** (5-day forecast).
  - Automated retry and secondary fallback: **Tomorrow.io**.
  - Cache fallback: Serves cached forecast marked `STALE_FORECAST` if external providers are unreachable.
  - Normalized internal schema.
  - **Downstream Rain-Skip Compensation:** Computes 48-hour cumulative rainfall forecast and offsets against FAO-56 crop stage deficit to recommend `SKIP_IRRIGATION`, `REDUCE_IRRIGATION`, or `PROCEED_IRRIGATION`, calculating groundwater saved in Liters.
- **Field & Crop Configuration (Section 4):**
  - Single source of truth scoped to the authenticated farmer's account.
  - Automatic lookup of **Field Capacity (FC)** and **Permanent Wilting Point (PWP)** based on soil profile (`Sandy`, `Sandy Loam`, `Loamy`, `Clay Loam`, `Clay`, `Black Soil`).
  - FAO-56 crop growth stages (`Initial`, `Development`, `Mid-season`, `Late-season`).
  - Uppercased, unique sensor IDs.
- **Split Storage Architecture (Section 6):**
  - **PostgreSQL / Relational Store:** `farmers`, `sessions`, `password_resets`, `auth_rate_limits`, `fields`, `sensors`, `current_reading` (instant sub-millisecond dashboard reads), `ingestion_log`.
  - **TimescaleDB / Time-Series Hypertable:** `telemetry_history` for high-frequency writes, range queries, and CSV exports.

---

## 2. API Reference & cURL Examples

### 2.1 Authentication Endpoints (Section 1)

#### Sign Up
```bash
curl -X POST http://localhost:3000/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{
    "username": "ramu_patel",
    "phone": "9876543210",
    "email": "ramu.patel@agrifarm.in",
    "name": "Ramu Patel",
    "password": "FarmPassword@123",
    "confirmPassword": "FarmPassword@123"
  }'
```
**Response (`201 Created`):**
```json
{
  "success": true,
  "message": "Account created successfully",
  "data": {
    "id": "farmer_1731454800000_abcde",
    "username": "ramu_patel",
    "phone": "+919876543210",
    "email": "ramu.patel@agrifarm.in",
    "name": "Ramu Patel",
    "registeredFieldsCount": 0
  },
  "prefillUsername": "ramu_patel"
}
```

#### Login (Username or Phone)
```bash
# Login by username
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "identifier": "farmer_sethu",
    "password": "DemoFarmer@123"
  }'

# Or login by 10-digit mobile number
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "identifier": "9876543210",
    "password": "DemoFarmer@123"
  }'
```
**Response (`200 OK`):**
```json
{
  "success": true,
  "message": "Logged in successfully",
  "token": "4a7f9c2d1b8e6f3a...",
  "farmer": {
    "id": "farmer_sethu",
    "username": "farmer_sethu",
    "phone": "+919876543210",
    "email": "sethu@sasyam.ai",
    "name": "Sethu Raman",
    "registeredFieldsCount": 3
  },
  "expiresAt": "2026-11-20T00:00:00.000Z"
}
```

#### Logout (Server-side Session Invalidation)
```bash
curl -X POST http://localhost:3000/api/auth/logout \
  -H "Authorization: Bearer 4a7f9c2d1b8e6f3a..."
```

#### Forgot Password
```bash
curl -X POST http://localhost:3000/api/auth/forgot-password \
  -H "Content-Type: application/json" \
  -d '{
    "identifier": "9876543210"
  }'
```

#### Reset Password
```bash
curl -X POST http://localhost:3000/api/auth/reset-password \
  -H "Content-Type: application/json" \
  -d '{
    "token": "reset_token_here",
    "newPassword": "NewSecretPassword@456",
    "confirmPassword": "NewSecretPassword@456"
  }'
```

---

### 2.2 Telemetry Ingestion Endpoints (Section 2)

#### REST Ingestion (`202 Accepted`)
```bash
curl -X POST http://localhost:3000/api/ingest/telemetry \
  -H "Content-Type: application/json" \
  -d '{
    "sensorId": "SNS-F1-001",
    "fieldId": "field_01",
    "timestamp": "2026-11-13T06:45:00Z",
    "soilMoisturePct": 27.4,
    "soilTempC": 24.1,
    "batteryPct": 82
  }'
```

#### Batch Telemetry Backfill
```bash
curl -X POST http://localhost:3000/api/ingest/batch \
  -H "Content-Type: application/json" \
  -d '[
    {
      "sensorId": "SNS-F1-001",
      "fieldId": "field_01",
      "timestamp": "2026-11-13T05:00:00Z",
      "soilMoisturePct": 28.1,
      "soilTempC": 23.5,
      "batteryPct": 83
    }
  ]'
```

---

### 2.3 Field Configuration & Downstream Endpoints

```bash
# List fields (scoped to authenticated farmer)
curl http://localhost:3000/api/fields \
  -H "Authorization: Bearer <session_token>"

# Field detail with current reading, weather & rain-skip
curl http://localhost:3000/api/fields/field_01

# Downstream Rain-Skip Compensation
curl http://localhost:3000/api/rain-skip/field_01

# 7-day Time-Series with linear interpolation
curl "http://localhost:3000/api/telemetry/field_01?hours=168&interpolate=true"

# CSV Export
curl "http://localhost:3000/api/telemetry/field_01/export" -o field_01_telemetry.csv

# Live Ingestion Audit Log Event Stream
curl "http://localhost:3000/api/ingest/events?limit=50&status=ACCEPTED"

# Sensor Health & Staleness Check
curl http://localhost:3000/api/sensors/health
```

---

## 3. Running the Test Suite & Dashboard

### Run Automated Tests
```powershell
npm test
```
Executes all **54 unit and integration tests** verifying:
- Authentication (Sign up validation, bcrypt hashing, username/phone login, rate limiting, session invalidation, forgot password).
- Field configuration and scoped farmer access.
- Ingestion pipeline (bounds checks, queueing, deduplication, dual write-through, audit logs).
- Statistical outlier / spike detection (>20% moisture jump with pump OFF).
- Sensor health staleness transitions (`FRESH` -> `STALE` -> `OFFLINE`).
- Linear interpolation for chart continuity.
- Weather failover and Rain-Skip irrigation compensation.

Run the existing Next.js voice route and relay tests with:
```powershell
npm run test:voice
```

Run the FastAPI multilingual transcription endpoint tests with:
```powershell
python -m unittest discover -s tests -p test_voice_transcription.py
```

### Run the Dashboard and Python API

The dashboard's microphone uses the existing FastAPI service and Sarvam Saaras v4 for automatic language detection and original-language transcription. Prepare the Python environment once:
```powershell
# Fresh environment:
py -3.13 -m venv --system-site-packages .venv
# Existing environment created with another Python version:
py -3.13 -m venv --upgrade --system-site-packages .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

Python 3.13 is the supported backend runtime. After activating `.venv`, run Uvicorn directly with:
```powershell
python -m uvicorn smart_irrigation_api:app --host 127.0.0.1 --port 8000
```
The API launcher requires Python 3.13 and checks that the selected interpreter can import FastAPI and Uvicorn. If the project environment is unusable or uses a different Python version, it falls back to an installed Python 3.13 on Windows and reports which interpreter it selected.

Create a local `.env` from the example if needed, then add your valid Sarvam key to `SARVAM_API_KEY` in `.env`. The FastAPI backend loads this file with `python-dotenv`; `.env` is ignored by Git. Never put the key in frontend code or a `NEXT_PUBLIC_` variable.
```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

In the activated environment, launch both services together:
```powershell
npm run dev
```

`npm run dev` uses Next.js Turbopack for development and reuses a healthy FastAPI instance on the configured port rather than starting a duplicate. A first page compile can take longer than subsequent requests. If another service owns the API port, the launcher leaves it untouched and exits with instructions. To use a different local port, set `SMART_IRRIGATION_API_PORT`, `SMART_IRRIGATION_API_URL`, and `NEXT_PUBLIC_IRRIGATION_API_URL` to matching values in `.env`.

The irrigation predictor currently runs in `RULE_BASED` mode; saved model artifacts are not activated until their training data and preprocessing are validated. Schedule optimization can calculate water requirements without a measured flow rate, but it withholds pump runtimes and time slots. A field owner can enter the observed rate on the field card or in the ML Advisor; demo estimates are not treated as measurements. **Schedule Irrigation** uses the saved prediction and the shared, user-entered available-water budget. It persists a `RECOMMENDED` item for farmer review, including a clearly pending configuration state when measured flow is missing. Demo/unverified sensor recommendations cannot be confirmed as operational schedules.

Open **[http://localhost:3000](http://localhost:3000)**. The endpoint is `POST http://127.0.0.1:8000/api/voice/transcribe` with multipart fields `audio` (or `file`) and optional `translate_to_english=true`. It calls Sarvam's documented `POST https://api.sarvam.ai/speech-to-text` endpoint using `api-subscription-key`, `model=saaras:v4`, and `language_code=unknown` for automatic detection. It returns the detected language, original transcription, and optional English translation. English translation is optional and does not replace the original transcript. Selecting **Use original transcript** places the exact transcript into the existing chat composer; sending it submits that text to `/api/predictor/chat`. Pump operation remains behind the existing explicit irrigation action.

---

### Scheduled Alert Evaluation (External Scheduler Required)

Because this repository runs as a self-hosted Next.js + FastAPI application without a hosting-platform cron runtime, **time-based alert rules (`SENSOR_OFFLINE` and `IRRIGATION_SCHEDULE_DELAY`) are not automatically swept on a timer inside the web process**. Instead:

- Arriving live telemetry (`LIVE_INGEST`) evaluates moisture alerts immediately upon ingestion.
- Operational sweep rules (`evaluateSensorOfflineAlerts`, `evaluateScheduleDelayAlerts`, and `evaluateExecutionIssueAlerts`) run idempotently via `POST /api/alerts/evaluate` (without creating duplicate open alerts or dispatching Phase 2E-3+ notifications).
- Deployment operators **must configure an external host scheduler** (Linux `cron`, Windows Task Scheduler, or container scheduler). Browser polling must **not** be relied upon for unattended monitoring.

**1. Secret Storage & Production Environment:**
- Never commit secrets or write `CRON_SECRET` into source-controlled scripts or CLI arguments.
- In production (`NODE_ENV=production`), `getAuthenticatedFarmer()` and `middleware.ts` **always fail closed** (demo fallback is permanently disabled regardless of `REQUIRE_AUTH` or `ENABLE_DEMO_ACCOUNT`). Still set `REQUIRE_AUTH=true` and `ENABLE_DEMO_ACCOUNT=false` explicitly in your production `.env` / secret manager, along with a strong 32+ byte `CRON_SECRET`:
  ```env
  NODE_ENV=production
  REQUIRE_AUTH=true
  ENABLE_DEMO_ACCOUNT=false
  CRON_SECRET=<strong-random-32-byte-secret>
  ```
- Always terminate TLS (**HTTPS**) in front of `POST /api/alerts/evaluate` in production so `x-cron-secret` is never sent in plaintext over untrusted networks.

**2. Linux `crontab` with restricted-permission `curl` config (avoids `ps`/process-list secret exposure):**
Create `/etc/sasyam/alerts-cron.cfg` outside the repository with strict `0600` permissions (never pass `$CRON_SECRET` directly on `curl -H` arguments):
```bash
sudo install -d -m 700 /etc/sasyam
sudo sh -c 'umask 177 && cat > /etc/sasyam/alerts-cron.cfg << "EOF"
header = "x-cron-secret: REPLACE_WITH_YOUR_CRON_SECRET"
header = "Content-Type: application/json"
EOF'
sudo chmod 600 /etc/sasyam/alerts-cron.cfg
```
Then schedule the 5-minute sweep using `--config` over HTTPS:
```cron
*/5 * * * * curl -fsS --config /etc/sasyam/alerts-cron.cfg -X POST https://your-sasyam-host.example/api/alerts/evaluate -d '{}' >/dev/null
```

**3. Windows PowerShell Scheduled Task example:**
Store `CRON_SECRET` in an OS/service-account environment variable or Windows Credential Manager (not inline in Task Scheduler arguments), and call over HTTPS:
```powershell
$secret = [Environment]::GetEnvironmentVariable('CRON_SECRET', 'Machine')
if (-not $secret) { throw 'CRON_SECRET is not configured' }
$headers = @{ 'x-cron-secret' = $secret; 'Content-Type' = 'application/json' }
Invoke-RestMethod -Method Post -Uri 'https://your-sasyam-host.example/api/alerts/evaluate' -Headers $headers -Body '{}'
```

**4. Rotating `CRON_SECRET` safely:**
1. Generate a new 32+ byte random secret (`openssl rand -hex 32`).
2. Update `CRON_SECRET` in the server's secret store / `.env`, restart/reload the Next.js server, and immediately update `/etc/sasyam/alerts-cron.cfg` (retaining `chmod 600`) or the Windows `CRON_SECRET` store.
3. Verify the next sweep returns HTTP `200` and old secrets return HTTP `401`.

**5. Device Credentials & MQTT Simulator Scope:**
- New fields receive a one-time cryptographically random `deviceToken` upon registration (`POST /api/fields` / `POST /api/fields/bulk-import`), while the database stores only the SHA-256 `device_token_hash`.
- Field owners (`OWNER` / `ADMIN` role) can provision or rotate device credentials for existing sensors (including legacy sensors with `NULL` credentials) via `POST /api/fields/<fieldId>/device-token`. Public `LIVE_INGEST` endpoints (`POST /api/ingest/telemetry`, `POST /api/ingest/batch`) fail closed unless a valid `x-device-token` matches that sensor's stored credential hash and assigned `fieldId`.
- `lib/mqtt/mqtt-simulator.ts` has no external MQTT broker listener wired in this repository; `/telemetry` and `/battery`+`/status` are only invoked internally for `DEMO_SIMULATED` simulation, and non-simulated calls require device authentication.

---

### Multi-Channel Alerts: Web Push (2E-3), Twilio SMS & SendGrid Email (2E-4)

Sasyam AI supports **Browser Web Push** (Desktop Chrome/Edge, Android Chrome), **Twilio SMS**, and **SendGrid Email** notifications routed through the unified `notification_deliveries` queue and `POST /api/notifications/deliveries/process` worker. SMS and Email remain disabled and fail closed unless their credentials and verified senders are configured; **neither channel falls back to simulated success**.

**1. Generate Persistent VAPID Keys (Once):**
```powershell
npx web-push generate-vapid-keys
```
Store the generated keys persistently in `.env` / `.env.local` (or your hosting secret manager). **Never auto-generate keys on server startup** (changing keys invalidates all browser subscriptions) and **never expose `VAPID_PRIVATE_KEY` to client code or `NEXT_PUBLIC_` variables**:
```env
VAPID_PUBLIC_KEY=<your-base64url-public-key>
VAPID_PRIVATE_KEY=<your-base64url-private-key>
VAPID_SUBJECT=mailto:alerts@your-domain.example
```

**2. Twilio SMS, SendGrid Email & Callback Verification Secrets:**
```env
PUBLIC_APP_URL=https://your-sasyam-host.example
NOTIFICATION_HMAC_SECRET=<strong-random-32-byte-secret-required-in-production>

# Twilio SMS
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_MESSAGING_SERVICE_SID=MG...   # or E.164 TWILIO_PHONE_NUMBER

# SendGrid Email
SENDGRID_API_KEY=SG...
SENDGRID_FROM_EMAIL=alerts@your-verified-domain.example
SENDGRID_FROM_NAME=Sasyam AI Alerts
SENDGRID_WEBHOOK_PUBLIC_KEY=<base64-ecdsa-public-key-from-sendgrid>
```
- **Dedicated HMAC Key, Legacy Migration & Rotation Policy:** `NOTIFICATION_HMAC_SECRET` (minimum 16 characters; generate 32 random bytes with `openssl rand -hex 32`) is **strictly required in production** and **never falls back to `CRON_SECRET`**. It keys destination suppression HMACs (`notification_suppressions.destination_hmac`), signed email unsubscribe tokens, and outbound Twilio `StatusCallback` correlation tokens. In local development/test (`NODE_ENV !== 'production'`), an internal non-production key is used only when `NOTIFICATION_HMAC_SECRET` is omitted.
  - **Migrating from prior `CRON_SECRET` fallback (or rotating keys):** Set `NOTIFICATION_HMAC_SECRET_LEGACY=<previous-secret>` temporarily alongside the new `NOTIFICATION_HMAC_SECRET`. `NOTIFICATION_HMAC_SECRET_LEGACY` is strictly verification-only (matching historical suppressions and unexpired legacy unsubscribe links without extending expiry) and is never used to create new hashes or sign new tokens.
  - **When to remove `NOTIFICATION_HMAC_SECRET_LEGACY`:** Remove only after (1) **at least 7 days** (`DEFAULT_UNSUBSCRIBE_TOKEN_TTL_SECONDS`) have elapsed so all legacy unsubscribe links have expired, AND (2) you confirm no pre-migration active suppressions remain unmigrated (`SELECT COUNT(*) FROM notification_suppressions WHERE active = TRUE AND updated_at < '<deploy_iso_timestamp>'` is `0`, or affected opted-out farmer preferences / suppressions have been backfilled/re-verified).
- **Twilio Inbound & StatusCallback Configuration:** Sasyam AI supplies a signed per-delivery `StatusCallback` URL automatically on outbound SMS requests when `PUBLIC_APP_URL` is `https://...`, allowing verified callbacks to reconcile timed-out `SUBMISSION_UNKNOWN` deliveries safely. In Twilio Console, you must still configure your Phone Number (or Messaging Service **Integration -> Incoming Messages / "A message comes in"**) webhook to `POST https://<PUBLIC_APP_URL>/api/notifications/webhooks/twilio` so inbound `STOP` and `START` messages reach Sasyam AI. Twilio signatures are verified strictly against `PUBLIC_APP_URL` + canonical query string + `X-Twilio-Signature` (`Host` / forwarded headers are ignored).
- **SendGrid Signed Event Webhook:** Configure SendGrid's Signed Event Webhook to `POST https://<PUBLIC_APP_URL>/api/notifications/webhooks/sendgrid`. Requests require valid ECDSA P-256 signatures over exact raw request bytes and fresh timestamps (`±5m`), deduplicated via `sg_event_id`, with `.filter`-suffixed `sg_message_id` normalization.

**3. External Delivery & Retry Worker (`POST /api/notifications/deliveries/process`):**
Transient provider errors (`429`, `5xx`, network timeouts) schedule retries (`1m`, `5m`, `15m`, max 4 attempts). Quiet-hours deliveries remain `QUEUED` with `next_retry_at` set to the next permitted window end in the user's IANA timezone without consuming retry budget. Post-transmission ambiguous timeouts move to `SUBMISSION_UNKNOWN` without automatic re-sending. Configure your external scheduler alongside `/api/alerts/evaluate`:
```cron
* * * * * curl -fsS --config /etc/sasyam/alerts-cron.cfg -X POST https://your-sasyam-host.example/api/notifications/deliveries/process -d '{}' >/dev/null
```

**4. Operational Semantics, Consent & Limitations:**
- Initial provider acceptance (VAPID HTTP `201`/`202`, Twilio `201`, SendGrid `202`) records status **`SENT`**, **not `DELIVERED`**. Only verified Twilio StatusCallbacks (`delivered`) or SendGrid Event Webhooks (`delivered`) transition SMS/Email records to `DELIVERED`.
- All channels require explicit opt-in consent in **Settings -> SMS & Email Alert Preferences** / **Browser Web Push Notifications** (`notification_channel_preferences`). Account-level opt-outs override all field overrides; Twilio `STOP` and SendGrid `bounce`/`spamreport`/`unsubscribe` add HMAC-keyed destination suppressions (`notification_suppressions`). Twilio `START` lifts destination suppression cleanly without bypassing independent account-level opt-outs.
- Expired Web Push subscriptions (`404`/`410`) are automatically deactivated (`active = false`). Subscription endpoints stay restricted to HTTPS port `443` public destinations with registration-time and dispatch-time DNS pinning.
- On desktop/Android Chrome and Edge, Web Push requires HTTPS (`http://localhost` works for local development) and explicit button click in **Settings**. iOS Safari requires Home Screen PWA installation (iOS 16.4+).
