/**
 * Sasyam AI — Word (.doc / HTML-based OpenXML) Report Generator
 * Generates formatted document buffers compatible with Microsoft Word, LibreOffice, and Google Docs.
 */

import { ReportData } from './pdf-generator';

function escHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateWordReport(data: ReportData): Buffer {
  if (!data || !data.fieldName) {
    throw new Error('Word Report Generation failed: Report data object or fieldName is missing');
  }

  const accepted = data.auditBreakdown?.acceptedCount ?? 0;
  const flagged = data.auditBreakdown?.flaggedCount ?? 0;
  const rejected = data.auditBreakdown?.rejectedCount ?? 0;
  const avoidedVal =
    data.estimatedRainSkipAvoidedLiters !== undefined
      ? data.estimatedRainSkipAvoidedLiters
      : data.totalWaterSavedLiters ?? null;
  const varianceVal =
    data.plannedVsActualVarianceLiters !== undefined ? data.plannedVsActualVarianceLiters : null;
  const rainSkipAvoidedDisplay =
    avoidedVal !== null ? `${avoidedVal.toLocaleString()} L` : 'Unavailable';
  const waterDeliveredDisplay =
    data.actualDeliveredLiters !== undefined && data.actualDeliveredLiters !== null
      ? `${data.actualDeliveredLiters.toLocaleString()} L`
      : 'Unavailable';
  const varianceDisplay =
    varianceVal !== null
      ? `${varianceVal > 0 ? '+' : ''}${varianceVal.toLocaleString()} L`
      : 'Unavailable';
  const estimatedRetention = data.telemetrySummary?.estimatedRetentionIndexPct ?? null;
  const retentionDisplay =
    data.retentionIndexPct !== null
      ? `${data.retentionIndexPct}%`
      : estimatedRetention !== null
        ? `${estimatedRetention}%`
        : 'Unavailable';
  const retentionDataType =
    data.retentionIndexPct !== null
      ? data.metricProvenance?.retentionIndexPct?.dataType || 'CALCULATED'
      : estimatedRetention !== null
        ? 'ESTIMATED (SIMULATED / UNVERIFIED)'
        : 'UNAVAILABLE';
  const excludedTelemetry = data.excludedTelemetryDetails || [];
  const fieldProfile = data.fieldProfile;
  const recordDetailSections = data.recordDetails || [];

  const htmlContent = `
<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
<head>
  <meta charset="utf-8">
  <title>Sasyam AI Agronomic Report - ${escHtml(data.fieldName)}</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
      <w:DoNotOptimizeForBrowser/>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>
    body {
      font-family: 'Calibri', 'Arial', sans-serif;
      margin: 40px;
      color: #1F2A22;
      background-color: #FAF8F5;
      font-size: 11pt;
      line-height: 1.4;
    }
    .header-bar {
      background-color: #1F2A22;
      color: #FFFFFF;
      padding: 16px 20px;
      border-radius: 6px;
      margin-bottom: 20px;
    }
    .header-bar h1 {
      margin: 0;
      font-size: 18pt;
      letter-spacing: 0.5px;
    }
    .header-bar p {
      margin: 4px 0 0 0;
      color: #A9BBA0;
      font-size: 9pt;
      text-transform: uppercase;
      letter-spacing: 1px;
    }
    .meta-box {
      background-color: #FFFFFF;
      border: 1px solid #E5E2DC;
      padding: 14px 18px;
      border-radius: 6px;
      margin-bottom: 20px;
    }
    .meta-box table {
      width: 100%;
      border-collapse: collapse;
    }
    .meta-box td {
      padding: 4px 8px;
      font-size: 9.5pt;
    }
    .kpi-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 12px 0;
      margin-bottom: 20px;
    }
    .kpi-cell {
      background-color: #FFFFFF;
      border: 1px solid #E5E2DC;
      border-top: 3px solid #4B6350;
      padding: 12px 14px;
      border-radius: 6px;
      vertical-align: top;
      width: 25%;
    }
    .kpi-label {
      font-size: 8pt;
      text-transform: uppercase;
      color: #6B7280;
      font-weight: bold;
      margin-bottom: 4px;
    }
    .kpi-val {
      font-size: 16pt;
      font-weight: bold;
      color: #1F2A22;
      margin-bottom: 2px;
    }
    .kpi-sub {
      font-size: 7.5pt;
      color: #4B6350;
    }
    .audit-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 12px 0;
      margin-bottom: 20px;
    }
    .audit-cell {
      background-color: #FFFFFF;
      border: 1px solid #E5E2DC;
      padding: 10px 14px;
      border-radius: 6px;
      vertical-align: top;
      width: 33.33%;
    }
    .summary-box {
      background-color: #EEF3EE;
      border: 1px solid #A9BBA0;
      border-left: 4px solid #4B6350;
      padding: 14px 18px;
      border-radius: 6px;
      margin-bottom: 24px;
    }
    .summary-title {
      font-weight: bold;
      color: #1F2A22;
      font-size: 10.5pt;
      margin-bottom: 6px;
    }
    .data-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 10px;
      background-color: #FFFFFF;
    }
    .data-table th {
      background-color: #F3F1EC;
      color: #1F2A22;
      padding: 8px 10px;
      font-size: 8.5pt;
      text-align: left;
      border-bottom: 2px solid #E5E2DC;
    }
    .data-table td {
      padding: 8px 10px;
      font-size: 9pt;
      border-bottom: 1px solid #E5E2DC;
    }
    .status-badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 7.5pt;
      font-weight: bold;
      background-color: #E2EAE0;
      color: #2F4F2F;
    }
    .footer {
      margin-top: 35px;
      padding-top: 10px;
      border-top: 1px solid #E5E2DC;
      font-size: 7.5pt;
      color: #9CA3AF;
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="header-bar">
    <h1>SASYAM AI &mdash; PRECISION AGRONOMIC REPORT</h1>
    <p>Automated Diurnal Irrigation &amp; Root-Zone Hydrology Telemetry Audit</p>
  </div>

  <div class="meta-box">
    <table>
      <tr>
        <td><strong>Field:</strong> ${escHtml(data.fieldName)}</td>
        <td><strong>Crop:</strong> ${escHtml(data.cropType)} (${escHtml(data.cropStage)})</td>
        <td><strong>Area:</strong> ${escHtml(data.areaAcres)} Acres</td>
      </tr>
      <tr>
        <td><strong>Farmer:</strong> ${escHtml(data.farmerName)}</td>
        <td><strong>Soil Profile:</strong> ${escHtml(data.soilType)}</td>
        <td><strong>Audit Period:</strong> ${escHtml(data.dateRangeLabel)}</td>
      </tr>
      ${
        fieldProfile
          ? `<tr>
        <td><strong>Sensor:</strong> ${escHtml(fieldProfile.sensorId || 'Not recorded')}</td>
        <td><strong>Coordinates:</strong> ${escHtml(fieldProfile.latitude ?? 'Not recorded')}, ${escHtml(fieldProfile.longitude ?? 'Not recorded')}</td>
        <td><strong>Field Capacity / Wilting Point:</strong> ${escHtml(fieldProfile.fieldCapacityPct ?? 'Not recorded')}% / ${escHtml(fieldProfile.wiltingPointPct ?? 'Not recorded')}%</td>
      </tr>
      <tr>
        <td><strong>Flow Rate:</strong> ${escHtml(fieldProfile.flowRateLitersPerMin ?? 'Not recorded')} L/min (${escHtml(fieldProfile.flowRateOrigin || 'source not recorded')})</td>
        <td><strong>Irrigation Method:</strong> ${escHtml(fieldProfile.irrigationMethod || 'Not recorded')} (${fieldProfile.irrigationMethodConfirmed ? 'confirmed' : 'unconfirmed'})</td>
        <td><strong>Method Recommendation / Source:</strong> ${escHtml(fieldProfile.irrigationMethodRecommendation || 'Not recorded')} / ${escHtml(fieldProfile.irrigationMethodSource || 'Not recorded')}</td>
      </tr>`
          : ''
      }
      <tr>
        <td colspan="3" style="color: #6B7280; font-size: 8.5pt; padding-top: 6px;">
          Report Generated: ${escHtml(data.generationDate)} &bull; Verified Live Telemetry Readings: ${escHtml(data.telemetrySummary?.liveReadingsCount ?? 0)}
        </td>
      </tr>
    </table>
  </div>

  <table class="kpi-table">
    <tr>
      <td class="kpi-cell">
        <div class="kpi-label">Rain-Skip Avoided (Est.)</div>
        <div class="kpi-val">${escHtml(rainSkipAvoidedDisplay)}</div>
        <div class="kpi-sub">${escHtml(data.metricProvenance?.estimatedRainSkipAvoidedLiters?.dataType || (avoidedVal !== null ? 'ESTIMATED' : 'UNAVAILABLE'))}</div>
      </td>
      <td class="kpi-cell">
        <div class="kpi-label">Water Delivered</div>
        <div class="kpi-val">${escHtml(waterDeliveredDisplay)}</div>
        <div class="kpi-sub">${escHtml(data.metricProvenance?.actualDeliveredLiters?.dataType || 'UNAVAILABLE')}</div>
      </td>
      <td class="kpi-cell">
        <div class="kpi-label">Execution Variance</div>
        <div class="kpi-val">${escHtml(varianceDisplay)}</div>
        <div class="kpi-sub">${escHtml(data.metricProvenance?.plannedVsActualVarianceLiters?.dataType || (varianceVal !== null ? 'CALCULATED' : 'UNAVAILABLE'))}</div>
      </td>
      <td class="kpi-cell">
        <div class="kpi-label">${data.retentionIndexPct === null && estimatedRetention !== null ? 'AWC Retention Index (Estimate)' : 'AWC Retention Index'}</div>
        <div class="kpi-val">${escHtml(retentionDisplay)}</div>
        <div class="kpi-sub">${escHtml(retentionDataType)}</div>
      </td>
    </tr>
  </table>

  <!-- Audit Status Breakdown Section -->
  <h4 style="font-size: 9.5pt; text-transform: uppercase; color: #1F2A22; margin: 16px 0 6px 0; letter-spacing: 0.5px;">
    Telemetry Trustworthiness &amp; Ingestion Quality Audit:
  </h4>
  <table class="audit-table">
    <tr>
      <td class="audit-cell">
        <div style="font-size: 8pt; font-weight: bold; color: #2C3530; text-transform: uppercase;">ACCEPTED (NOMINAL)</div>
        <div style="font-size: 14pt; font-weight: bold; color: #4B6350; margin-top: 2px;">${accepted.toLocaleString()} packets</div>
        <div style="font-size: 7.5pt; color: #6B7280;">Passed physics &amp; rate gates</div>
      </td>
      <td class="audit-cell">
        <div style="font-size: 8pt; font-weight: bold; color: #B45309; text-transform: uppercase;">FLAGGED (ADVISORY)</div>
        <div style="font-size: 14pt; font-weight: bold; color: #B45309; margin-top: 2px;">${flagged.toLocaleString()} packets</div>
        <div style="font-size: 7.5pt; color: #6B7280;">High delta/jump checked</div>
      </td>
      <td class="audit-cell">
        <div style="font-size: 8pt; font-weight: bold; color: #1F2A22; text-transform: uppercase;">REJECTED (ANOMALIES)</div>
        <div style="font-size: 14pt; font-weight: bold; color: #1F2A22; margin-top: 2px;">${rejected.toLocaleString()} packets</div>
        <div style="font-size: 7.5pt; color: #6B7280;">Out of physical bounds</div>
      </td>
    </tr>
  </table>

  <div class="summary-box">
    <div class="summary-title">Agronomic &amp; Period Data Summary:</div>
    <p style="margin: 0; font-size: 9.5pt; color: #2C3530; line-height: 1.5;">
      ${escHtml(data.plainLanguageSummary)}
    </p>
  </div>

  <h3 style="font-size: 11pt; color: #1F2A22; margin: 18px 0 6px 0;">
    Weekly Water Dispatch Audit (Planned vs. Actual)
  </h3>
  <table class="data-table">
    <thead>
      <tr>
        <th>CYCLE PERIOD</th>
        <th>PLANNED VOLUME (L)</th>
        <th>APPLIED VOLUME (L)</th>
        <th>RAIN-SKIP AVOIDED EST. (L)</th>
        <th>AUDIT STATUS &amp; REASON</th>
      </tr>
    </thead>
    <tbody>
      ${
        data.weeklyComparison.length === 0
          ? `<tr><td colspan="5" style="color:#6B7280;text-align:center;">No schedule or execution records in the selected reporting period.</td></tr>`
          : data.weeklyComparison
              .map((row) => {
                const rowAvoided = row.avoidedLiters !== undefined ? row.avoidedLiters : (row.savedLiters ?? null);
                return `
        <tr>
          <td><strong>${escHtml(row.week)}</strong></td>
          <td>${row.plannedLiters !== null ? `${row.plannedLiters.toLocaleString()} L` : 'Unavailable'}</td>
          <td>${row.actualLiters !== null ? `${row.actualLiters.toLocaleString()} L` : 'Unavailable'}</td>
          <td style="color: #4B6350; font-weight: bold;">${
            rowAvoided !== null ? `${rowAvoided.toLocaleString()} L` : 'Unavailable'
          }</td>
          <td>
            <span class="status-badge">
              ${escHtml(row.statusNote || ((rowAvoided ?? 0) > 0 ? 'Rain-Skip Est.' : 'Recorded Period'))}
            </span>
          </td>
        </tr>
      `;
              })
              .join('')
      }
    </tbody>
  </table>

  <h3 style="font-size: 11pt; color: #1F2A22; margin: 18px 0 6px 0;">
    Verified LIVE_INGEST Soil Moisture Trend
  </h3>
  <table class="data-table">
    <thead>
      <tr>
        <th>UTC HOUR BUCKET</th>
        <th>AVG MOISTURE (%)</th>
      </tr>
    </thead>
    <tbody>
      ${
        !data.moistureTrend || data.moistureTrend.length === 0
          ? `<tr><td colspan="2" style="color:#6B7280;text-align:center;">Unavailable (no verified LIVE_INGEST moisture readings in period).</td></tr>`
          : data.moistureTrend
              .map(
                (pt) => `
        <tr>
          <td>${escHtml(pt.hour)}</td>
          <td>${escHtml(pt.moisturePct)}%</td>
        </tr>
      `
              )
              .join('')
      }
    </tbody>
  </table>

  <h3 style="font-size: 11pt; color: #92400E; margin: 18px 0 6px 0;">
    Simulated / Unverified Telemetry Details
  </h3>
  <p style="font-size: 9pt; color: #6B7280;">
    These observations are included for transparency and are excluded from verified metrics and irrigation recommendations.
    Showing ${excludedTelemetry.length} of ${data.telemetrySummary?.excludedSimulatedOrUnverifiedCount ?? 0} excluded readings.
  </p>
  <p style="font-size: 9pt; color: #92400E;">
    Estimated from ${data.telemetrySummary?.estimatedReadingsCount ?? 0} non-flagged simulated/unverified readings:
    average moisture ${data.telemetrySummary?.estimatedAvgMoisturePct ?? 'Unavailable'}%,
    average soil temperature ${data.telemetrySummary?.estimatedAvgTempC ?? 'Unavailable'} C,
    AWC retention ${estimatedRetention !== null ? `${estimatedRetention}%` : 'Unavailable'}.
    These estimates are not verified measurements.
  </p>
  <table class="data-table">
    <thead>
      <tr>
        <th>UTC TIMESTAMP</th>
        <th>SENSOR</th>
        <th>SOURCE / REASON</th>
        <th>MOISTURE (%)</th>
        <th>SOIL TEMP (C)</th>
        <th>BATTERY (%)</th>
        <th>PUMP</th>
      </tr>
    </thead>
    <tbody>
      ${
        excludedTelemetry.length === 0
          ? `<tr><td colspan="7" style="color:#6B7280;text-align:center;">No excluded telemetry readings recorded in this period.</td></tr>`
          : excludedTelemetry
              .map(
                (reading) => `
        <tr>
          <td>${escHtml(reading.timestamp)}</td>
          <td>${escHtml(reading.sensorId)}</td>
          <td>${escHtml(`${reading.dataSource || reading.dataOrigin} / ${reading.exclusionReason}${reading.validationStatus ? ` / ${reading.validationStatus}` : ''}`)}</td>
          <td>${reading.soilMoisturePct !== null ? escHtml(reading.soilMoisturePct) : 'Unavailable'}</td>
          <td>${reading.soilTempC !== null ? escHtml(reading.soilTempC) : 'Unavailable'}</td>
          <td>${reading.batteryPct !== null ? escHtml(reading.batteryPct) : 'Unavailable'}</td>
          <td>${escHtml(reading.pumpState || 'Unavailable')}</td>
        </tr>
      `
              )
              .join('')
      }
    </tbody>
  </table>

  ${recordDetailSections
    .map(
      (section) => `
  <h3 style="font-size: 11pt; color: #1F2A22; margin: 18px 0 6px 0;">
    ${escHtml(section.title)} (${section.records.length} shown / ${section.totalCount} total)
  </h3>
  <p style="font-size: 8.5pt; color: #6B7280;">
    ${section.truncated ? 'Showing the most recent 100 records. ' : ''}
    ${section.records.length === 0 ? 'No records were recorded in this section during the selected period.' : ''}
  </p>
  <table class="data-table">
    <thead>
      <tr><th>UTC TIMESTAMP</th><th>RECORD ID</th><th>STATUS</th><th>SOURCE</th><th>DETAILS</th></tr>
    </thead>
    <tbody>
      ${
        section.records.length === 0
          ? `<tr><td colspan="5" style="color:#6B7280;text-align:center;">No records in this period.</td></tr>`
          : section.records
              .map(
                (record) => `<tr>
          <td>${escHtml(record.timestamp || 'Not recorded')}</td>
          <td>${escHtml(record.recordId || 'Not recorded')}</td>
          <td>${escHtml(record.status || 'Not recorded')}</td>
          <td>${escHtml(record.source || 'Not recorded')}</td>
          <td>${escHtml(record.details || 'No additional details recorded')}</td>
        </tr>`
              )
              .join('')
      }
    </tbody>
  </table>
  `
    )
    .join('')}

  ${
    data.presentationSupplement
      ? `
  <h3 style="font-size: 11pt; color: #92400E; margin: 18px 0 6px 0;">
    Illustrative Presentation Supplement (SIMULATED / ESTIMATED)
  </h3>
  <p style="font-size: 8.5pt; color: #78350F; margin: 0 0 8px 0;">
    Displayed for presentation continuity when verified telemetry or execution rows are unavailable. Not verified measurements and excluded from ML training.
  </p>
  <table class="data-table">
    <thead>
      <tr>
        <th>Metric</th>
        <th>Simulated Estimate</th>
        <th>Provenance</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Rain-Skip Avoided</td>
        <td>${escHtml(data.presentationSupplement.estimatedRainSkipAvoidedLiters.toLocaleString())} L</td>
        <td>SIMULATED / ESTIMATED</td>
      </tr>
      <tr>
        <td>Water Delivered</td>
        <td>${escHtml(data.presentationSupplement.actualDeliveredLiters.toLocaleString())} L</td>
        <td>SIMULATED / ESTIMATED</td>
      </tr>
      <tr>
        <td>Execution Variance</td>
        <td>${escHtml((data.presentationSupplement.plannedVsActualVarianceLiters > 0 ? '+' : '') + data.presentationSupplement.plannedVsActualVarianceLiters.toLocaleString())} L</td>
        <td>SIMULATED / ESTIMATED</td>
      </tr>
      <tr>
        <td>AWC Retention Index</td>
        <td>${escHtml(data.presentationSupplement.retentionIndexPct)}%</td>
        <td>SIMULATED / ESTIMATED</td>
      </tr>
    </tbody>
  </table>
  `
      : ''
  }

  <div class="footer">
    Sasyam AI Agronomic Platform &bull; Server-Side Certified Report &bull; Grounded in recorded field data
  </div>
</body>
</html>
  `.trim();

  return Buffer.from(htmlContent, 'utf-8');
}
