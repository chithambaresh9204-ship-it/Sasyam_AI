# Sasyam AI — Backend Specification: Authentication, Sensor Ingestion & Weather Integration

Backend module specification covering: user authentication, the sensor/IoT data pipeline, weather API integration, field configuration, data cleaning, and storage layer.

---

## 1. Authentication

### 1.1 Scope

Direct username/mobile + password login and account creation. No OTP flow — session is issued immediately on valid credentials.

### 1.2 Endpoints

```
POST /api/auth/signup
POST /api/auth/login
POST /api/auth/logout
POST /api/auth/forgot-password
```

### 1.3 Sign up

Request fields:

| Field | Rule |
|---|---|
| `username` | unique, 3–20 chars, alphanumeric + underscore |
| `phone` | exactly 10 digits, stored with `+91` prefix, numeric sanitization on input |
| `email` | standard email format, unique |
| `password` | minimum 8 chars, hashed with bcrypt/argon2 before storage — never stored or logged in plain text |
| `confirmPassword` | must match `password`; checked server-side, not just client-side |

On success: create the account, return `201`, and the client pre-fills the login form with the new username so the person doesn't retype it.

### 1.4 Login

- Accepts `username` **or** `phone` as the identifier, plus `password`.
- On success: issue a session token (JWT or server session) and return the farmer/account profile needed by the dashboard (name, registered fields summary).
- On failure: generic "invalid credentials" message — never reveal whether the username/phone or the password was wrong.
- Rate-limit repeated failed attempts per identifier/IP to slow credential-stuffing.
- A fixed demo account (`farmer_sethu`) may exist in seed/staging data for QA and demos — gated behind an environment flag so it's never seeded into production.

### 1.5 Forgot password

- Triggered by `phone` or `email` lookup.
- Issues a time-limited reset token sent out-of-band (SMS or email) — the endpoint never returns the token directly in the API response.
- Reset endpoint invalidates all existing sessions for that account once the password changes.

### 1.6 Session handling

- Token carries `farmerId` and an expiry; validated on every authenticated request via middleware.
- Logout invalidates the token server-side (session store) rather than relying on client-side deletion alone, so a stolen token can't be reused after logout.

---

## 2. Sensor & IoT Data Ingestion Pipeline

### 2.1 Ingestion paths

Two supported ingestion paths, both landing in the same normalization layer:

| Path | Use case | Protocol |
|---|---|---|
| MQTT | Field-deployed IoT nodes publishing continuously | MQTT broker (e.g. Mosquitto / AWS IoT Core / HiveMQ), QoS 1 |
| REST | Manual entry, gateway devices without MQTT support, batch uploads | `POST /api/ingest/telemetry` |

### 2.2 MQTT topic structure

```
sasyam/{fieldId}/{sensorId}/telemetry
sasyam/{fieldId}/{sensorId}/status
sasyam/{fieldId}/{sensorId}/battery
```

Payload (JSON):

```json
{
  "sensorId": "SNS-F1-001",
  "fieldId": "field_01",
  "timestamp": "2026-11-12T06:45:00Z",
  "soilMoisturePct": 27.4,
  "soilTempC": 24.1,
  "batteryPct": 82
}
```

### 2.3 REST ingestion endpoint

```
POST /api/ingest/telemetry
POST /api/ingest/batch        (array of the same payload, for backfill)
```

- Validates payload shape and physical bounds (0–100% moisture, battery 0–100%, plausible temperature range).
- Rejects and logs malformed packets instead of silently dropping them.
- Returns `202 Accepted` and writes to an ingestion queue rather than blocking on database writes.

### 2.4 Pipeline stages

1. **Broker / endpoint** receives raw packet.
2. **Ingestion worker** subscribes to MQTT topics / consumes the REST queue.
3. **Validation** — schema check, range check, sensor/field existence check.
4. **Normalization** (see Section 5) — unit consistency, timestamp normalization to UTC, gap-filling flags.
5. **Write-through**:
   - Latest reading → PostgreSQL (`current_reading` table, used for instant dashboard state).
   - Full history → TimescaleDB/InfluxDB (time-series store).
6. **Event log** — every accepted or rejected packet appended to an ingestion audit log, for traceability and for the dashboard's live event stream.

### 2.5 Reliability

- At-least-once delivery assumed from MQTT; ingestion worker de-duplicates by `(sensorId, timestamp)`.
- Dead-letter queue for packets that fail validation repeatedly, with reason codes.
- Health check per sensor: if no packet received within an expected interval, mark the sensor `STALE` rather than letting the dashboard show outdated data as current.

---

## 3. Weather Forecast API Integration

### 3.1 Providers

- Primary: **OpenWeatherMap** (One Call API) — temperature, humidity, rainfall probability, 5-day forecast.
- Secondary / fallback: **Tomorrow.io** — used when the primary provider is down or rate-limited.

### 3.2 Integration pattern

- Server-side scheduled job (e.g. every 30–60 minutes per field, based on registered lat/lon) pulls forecast data — never called directly from the browser, to protect API keys and quotas.
- Response normalized into a common internal shape regardless of provider:

```json
{
  "fieldId": "field_01",
  "fetchedAt": "2026-11-12T06:00:00Z",
  "current": { "tempC": 29.3, "humidityPct": 61 },
  "forecast": [
    { "date": "2026-11-12", "tempC": 30.1, "rainMm": 2.0, "rainProbabilityPct": 20 },
    { "date": "2026-11-13", "tempC": 28.7, "rainMm": 14.5, "rainProbabilityPct": 72 }
  ],
  "source": "openweathermap"
}
```

### 3.3 Failover and caching

- If the primary provider call fails or times out, retry once, then fall back to the secondary provider.
- If both fail, serve the last successfully cached forecast for that field and flag it as `STALE_FORECAST` rather than blocking the irrigation calculation.
- Cache forecasts per field (not per request) to stay within free/metered API tier limits.

### 3.4 Use downstream

- Feeds the Rain-Skip Compensation logic (irrigation dose reduced when forecast rainfall exceeds threshold).
- Feeds the 5-day microclimate forecast panel and the 7-day rainfall bars on the dashboard chart.

---

## 4. Crop Type & Field Configuration Module

### 4.1 Purpose

Single source of truth for what a field is, what's planted on it, and which sensor reports for it — everything else (ingestion, weather lookups, irrigation math) reads from this configuration.

### 4.2 Data captured at registration

- Farmer name and contact number (tied to the authenticated account).
- Field/plot name and geolocation (latitude, longitude).
- Assigned sensor device ID.
- Crop type (e.g. Sugarcane, Cotton, Paddy, Wheat, Maize, Groundnut).
- Crop growth stage (FAO-56 stage: Initial, Development, Mid-season, Late-season).
- Soil profile type (used to look up Field Capacity / Permanent Wilting Point).
- Total area (acres).

### 4.3 API surface

```
POST   /api/fields              create a field
GET    /api/fields              list fields (sorted, paginated)
GET    /api/fields/:id          field detail
PATCH  /api/fields/:id          update crop stage, sensor reassignment, etc.
DELETE /api/fields/:id          decommission a field
```

All `/api/fields/*` routes require a valid session and are scoped to the authenticated farmer's own fields.

### 4.4 Validation rules

- Phone number: 10 digits, numeric only.
- Sensor device ID: must be unique and uppercased before storage.
- Latitude/longitude: range-checked.
- Area: positive number, reasonable upper bound to catch typos.

---

## 5. Data Cleaning & Normalization

### 5.1 Missing or delayed sensor readings

- If a scheduled reading doesn't arrive, the last known value is retained for display but marked with its `age` (minutes since last sync) so the UI can flag it as aging data instead of presenting it as fresh.
- Gaps beyond a configurable threshold (e.g. 30 minutes) trigger a `SENSOR_OFFLINE` status instead of extrapolating fake readings.
- Short gaps (a handful of missed ticks) may be linearly interpolated for chart continuity only — never for irrigation decisions, which always use the last confirmed real reading.

### 5.2 Outlier handling

- Reject physically impossible values at the ingestion validation stage (e.g. moisture outside 0–100%, temperature outside a plausible agronomic range).
- Flag statistically unlikely jumps (e.g. a 20-point moisture swing in one tick with the pump off) for review rather than silently accepting them.

### 5.3 Weather API downtime

- Normalize provider-specific field names/units into the common internal schema (Section 3.2) so downstream code never branches on which provider answered.
- On downtime: serve cached data, mark it stale, and avoid letting a missing forecast block the water-balance calculation — treat missing rain forecast as 0 mm with a visible warning, never as "no rain guaranteed."

### 5.4 Timestamp and unit consistency

- All stored timestamps in UTC; converted to local field time only at the display layer.
- All moisture values stored as volumetric percentage; all temperatures in Celsius, normalized at ingestion regardless of source unit.

---

## 6. Storage Layer

### 6.1 PostgreSQL (relational / configuration data)

Core tables:

- `farmers` — account credentials (hashed password), contact details.
- `sessions` — active auth sessions/tokens, expiry.
- `fields` — field configuration (crop, stage, soil type, area, geolocation, sensor assignment).
- `sensors` — device registry (sensor ID, field assignment, last-seen timestamp, battery).
- `current_reading` — latest known value per sensor, for instant dashboard reads without querying the time-series store.
- `ingestion_log` — audit trail of accepted/rejected packets (also the backing data for the live event stream panel).

### 6.2 TimescaleDB / InfluxDB (time-series data)

- Hypertable/measurement keyed by `sensorId` + `fieldId`, with columns/fields: `soilMoisturePct`, `soilTempC`, `batteryPct`, `pumpState`, timestamp.
- Retention policy and downsampling (e.g. raw data for 30 days, hourly rollups beyond that) to keep long-term storage manageable.
- This is the source for the 7-day soil moisture and rainfall chart, and for CSV export.

### 6.3 Why split storage

- PostgreSQL handles configuration, credentials, and relationships well (farmers → fields → sensors) and gives fast "current state" lookups.
- A time-series database handles high-write-frequency telemetry and range queries (e.g. "last 7 days") far more efficiently than a relational table would at scale.

---

## 7. Summary of Responsibilities

| Component | Responsibility |
|---|---|
| Auth service | Sign up, login, logout, password reset, session validation |
| MQTT broker / REST endpoint | Receive raw telemetry |
| Ingestion worker | Validate, deduplicate, normalize, route to storage |
| Weather sync job | Pull and normalize forecast data per field on a schedule, with provider failover |
| Field configuration module | Register and manage farmers, fields, crops, sensors |
| Normalization layer | Handle missing data, outliers, unit/timezone consistency |
| PostgreSQL | Auth, configuration data, latest-state snapshot |
| TimescaleDB / InfluxDB | Historical time-series telemetry |
