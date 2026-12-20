# Sasyam AI — UI Design Spec (Restyled)

Handoff spec for the restyled Dashboard and Authentication screens. Translates the design canvas mockup into tokens and component rules for the Next.js / Tailwind build.

---

## 1. Design Principles

- Typography carries the hierarchy — large display numbers and headings do the work that colored boxes and icons used to do.
- One muted palette throughout (sage/olive + warm cream), not a different accent color per card.
- Hairline dividers (`1px solid`) separate content instead of bordered/shadowed card boxes.
- Pill-shaped buttons: one filled (primary action), one outline (secondary action) — no square/rounded-rect buttons.
- No gradients, no emoji, no decorative icons used as filler.

---

## 2. Color Tokens

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#F4F1EA` | Page background (warm cream) |
| `--surface-dark` | `#1F2A22` | Dark panel fills, primary button fill, headline ink |
| `--ink` | `#1F2A22` | Primary text |
| `--muted` | `#6B7268` | Secondary/label text |
| `--sage` | `#4B6350` | Accent text, links, secondary data points |
| `--sage-light` | `#A9BBA0` | Chart bars (inactive), light panel text on dark bg |
| `--line` | `#D9D4C7` | Hairline borders/dividers |
| `--on-dark` | `#F4F1EA` | Text/icons on `--surface-dark` |

Tailwind config suggestion:

```js
colors: {
  bg: '#F4F1EA',
  ink: '#1F2A22',
  muted: '#6B7268',
  sage: '#4B6350',
  'sage-light': '#A9BBA0',
  line: '#D9D4C7',
}
```

---

## 3. Typography

- **Display / headings:** Space Grotesk — weights 500/600/700.
- **Body / labels:** Inter — weights 400/500/600.
- Google Fonts import: `Space+Grotesk:wght@500;600;700` and `Inter:wght@400;500;600`.

| Role | Font | Size | Weight |
|---|---|---|---|
| Page title ("Sasyam AI") | Space Grotesk | 40px | 700 |
| Screen heading ("Plot Alpha") | Space Grotesk | 56px | 600 |
| Section heading (chart/weather titles) | Space Grotesk | 22px | 600 |
| Stat value (28.4%, 25.6°C…) | Space Grotesk | 40px | 600 |
| Eyebrow label (FIELD 01, CROP & STAGE) | Inter | 12–13px, uppercase, `letter-spacing: 0.08em` | 500, color `--muted` |
| Body text | Inter | 14–15px | 400 |

---

## 4. Spacing & Shape

- Page padding: `48px 64px` (desktop), collapses responsively below 768px.
- Section gap: `40–56px` vertical rhythm between major blocks.
- Border radius: `999px` (pills: buttons, chips) and `16px` (panels like the weather recommendation card) — no small `4–8px` rounded rectangles elsewhere.
- Dividers: `1px solid var(--line)`, used instead of card borders/shadows wherever content is simply grouped, not clickable.

---

## 5. Components

### 5.1 Buttons

- **Primary (filled):** `background: var(--ink); color: var(--on-dark); border-radius: 999px; padding: 11–14px 22px;`
- **Secondary (outline):** `border: 1px solid var(--ink); background: transparent; color: var(--ink); border-radius: 999px;`

### 5.2 Segmented tab switcher (Auth)

- Outer pill: `border: 1px solid var(--line); border-radius: 999px; padding: 4px;` containing two equal-width buttons.
- Active tab: filled `--ink` background, `--on-dark` text. Inactive: transparent background, `--ink` text.

### 5.3 Stat strip (Dashboard)

- 4-column grid, no card backgrounds — each stat separated by a `1px solid var(--line)` right border (last column has none).
- Each cell: eyebrow label → large Space Grotesk value → small muted caption.

### 5.4 Chart block

- Bar chart: flex row, bars as `div`s with `background: var(--sage-light)`; bars representing a pump-on reading use `background: var(--sage)` to stand out without a legend-heavy key.
- Axis labels in 12px muted text under the bars; a hairline `border-bottom` sits above them as the baseline.

### 5.5 Weather recommendation card

- One panel, `border: 1px solid var(--line); border-radius: 16px; padding: 24px;` — the only "boxed" card on the dashboard, reserved for the single most decision-relevant element on screen.
- Status pill (e.g. "Skip Irrigation") is filled `--ink`/`--on-dark`, top-right of the card.

### 5.6 Form fields (Auth)

- Label: 13px, `--muted`, above the field.
- Input: `border: 1px solid var(--line); border-radius: 10px; padding: 13px 16px; font-size: 15px;`
- Phone field: a non-editable `+91` prefix cell to the left, sharing the same bordered container as the input.

---

## 6. Screens

### 6.1 Dashboard

Top bar (wordmark + field selector pill + primary button) → field identity block (name, farmer, crop/stage/soil) → 4-column stat strip → two-column row: 7-day chart (left, flexible width) + weather & rain-skip panel (right, fixed ~320–400px).

### 6.2 Authentication

Two-pane layout:
- **Left pane** (`--surface-dark` background, `--on-dark` text): wordmark top, large display tagline mid, version tag bottom.
- **Right pane** (`--bg` background): centered form card, max-width 400px — segmented Sign In / Create Account tabs, then the active form.
  - Sign In: username/mobile, password, forgot-password link, primary button.
  - Create Account: username, phone (+91 prefix), email, password, confirm password, primary button.

Both panes stack vertically below ~768px (left pane becomes a shorter top band).

---

## 7. Multilingual Requirement (Must)

The app must support **English, Hindi (हिंदी), and Kannada (ಕನ್ನಡ)** as a hard requirement, not an optional extra.

- **Switcher placement:** bottom of the sidebar, on every authenticated page (`EN / हिंदी / ಕನ್ನಡ`), always visible regardless of which page is active.
- **What gets translated:** sidebar nav labels, page titles and subtitles, stat labels (e.g. "Soil Moisture," "Root Zone Temp"), table/column headers, alert and schedule text, and the Settings language row itself.
- **What stays as-is:** proper nouns (field names, sensor IDs, farmer names), numeric values and units (%, °C, mm, L), and date/time formats follow locale convention but the underlying data is never translated or altered.
- **Settings page:** language is a first-class setting, not buried — show all three options explicitly with the active one highlighted, so farmers can see and change it without hunting for it.
- **Fallback:** if a string has no translation yet, show the English source rather than a blank or broken label — never ship an empty string for a missing translation.

---

## 8. Data Normalization Across Pages

Each page consumes the pipeline described in the backend spec (ingestion → validation → normalization → storage) differently. This maps which normalization behavior is visible where:

| Page | What it shows | Normalization behavior that applies |
|---|---|---|
| Dashboard | Current field snapshot (moisture, temp, battery, sync) | Shows the last *confirmed* reading with its age; never fabricates a fresher value than the pipeline has actually delivered |
| My Fields | Per-field current state across all plots | Same current-reading rule as Dashboard; a field past the stale threshold shows `SENSOR_OFFLINE` rather than a frozen last value |
| Soil Monitoring | Single-field deep view of moisture/temp | Outlier rejection happens before data reaches this view; short gaps may be interpolated for chart continuity only — the displayed "current" number is always the last real reading |
| Weather Forecast | Current + 5-day forecast | Shows the common normalized schema regardless of provider; flags `STALE_FORECAST` when both OpenWeatherMap and Tomorrow.io are down and a cached forecast is being served |
| Irrigation Schedule | Computed dose/duration per field | Always calculated from the last confirmed sensor reading, never an interpolated or stale one, even if other pages are showing aging data |
| Alerts & Notifications | Event feed | Largely *generated by* normalization outcomes: `SENSOR_OFFLINE`, `STALE_FORECAST`, and outlier flags become alert rows here |
| Irrigation History | Audit ledger of past runs | Pulled from raw time-series rows within the retention window; rows beyond that come from the downsampled rollup |
| Reports & Analytics | Aggregate stats and trends | Works on downsampled/rolled-up data (e.g. hourly aggregates beyond 30 days) — these are summaries, not raw ticks |
| Settings | Account/preferences | No sensor or weather data flows through this page; normalization doesn't apply |

---

## 9. What this spec intentionally leaves out

- No dark-mode variant specified — build light-only first, revisit if needed.
- No motion/transition spec — keep interactions instant for this pass.
- Icon system not defined — current screens use none; add one deliberately if a future screen needs it, rather than defaulting to icon-per-stat.
