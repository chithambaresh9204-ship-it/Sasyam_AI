import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import {
  buildIllustrativeAlerts,
  buildIllustrativeIrrigationHistory,
  buildIllustrativeReportSupplement,
} from '../lib/presentation/illustrative-data';
import { generateCsvReport } from '../lib/reports/csv-generator';
import { generatePdfReport } from '../lib/reports/pdf-generator';
import { generateWordReport } from '../lib/reports/word-generator';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail?: string) {
  if (condition) {
    console.log(`  PASS: ${label}`);
    passed++;
  } else {
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function main() {
  console.log('=== Sasyam AI: Reports, Irrigation History & Alerts Presentation Test ===');

  // 1. Presentation Demo Mode Removal
  const removedFiles = [
    'components/notifications/NotificationDemoModePanel.tsx',
    'components/notifications/DemoBrowserPopupStack.tsx',
    'lib/notifications/demo-mode.ts',
    'lib/notifications/demo-popup.ts',
    'app/api/notifications/demo/route.ts',
  ];
  for (const rel of removedFiles) {
    check(!fs.existsSync(path.resolve(process.cwd(), rel)), `Removed demo file: ${rel}`);
  }

  const pageSource = fs.readFileSync(path.resolve(process.cwd(), 'app/page.tsx'), 'utf8');
  check(!pageSource.includes('NotificationDemoModePanel'), 'app/page.tsx has no NotificationDemoModePanel');
  check(!pageSource.includes('isDemoMode'), 'app/page.tsx has no isDemoMode state');
  check(!pageSource.includes('alertsViewMode'), 'app/page.tsx has no alertsViewMode toggle');
  check(!pageSource.includes('sampleDemoFields'), 'app/page.tsx has no sampleDemoFields');
  check(!pageSource.includes('sasyam_demo_mode'), 'app/page.tsx has no sasyam_demo_mode storage key');

  // 2. Deterministic Report Supplement
  const repA1 = buildIllustrativeReportSupplement({
    fieldId: 'fld_test_01',
    fieldName: 'North Sugarcane Block',
    cropType: 'Sugarcane',
    cropStage: 'Grand Growth',
    soilType: 'Clay Loam',
    areaAcres: 4.5,
    dateRange: 'month',
    dateRangeLabel: 'Last 30 Days',
    fieldCapacityPct: 38,
    wiltingPointPct: 20,
  });
  const repA2 = buildIllustrativeReportSupplement({
    fieldId: 'fld_test_01',
    fieldName: 'North Sugarcane Block',
    cropType: 'Sugarcane',
    cropStage: 'Grand Growth',
    soilType: 'Clay Loam',
    areaAcres: 4.5,
    dateRange: 'month',
    dateRangeLabel: 'Last 30 Days',
    fieldCapacityPct: 38,
    wiltingPointPct: 20,
  });
  const repB = buildIllustrativeReportSupplement({
    fieldId: 'fld_test_02',
    fieldName: 'South Cotton Plot',
    cropType: 'Cotton',
    areaAcres: 2.0,
    dateRange: 'week',
  });

  check(
    JSON.stringify(repA1) === JSON.stringify(repA2),
    'Report supplement is 100% deterministic for identical inputs'
  );
  check(
    repA1.actualDeliveredLiters !== repB.actualDeliveredLiters &&
      repA1.weeklyComparison.length === 4 &&
      repB.weeklyComparison.length === 3,
    'Report supplement varies cleanly by field and dateRange'
  );
  check(
    repA1.plannedVsActualVarianceLiters === repA1.actualDeliveredLiters - repA1.plannedLiters &&
      repA1.retentionIndexPct >= 0 &&
      repA1.retentionIndexPct <= 100 &&
      repA1.provenanceLabel === 'SIMULATED / ESTIMATED',
    'Report supplement math and SIMULATED provenance labels are consistent'
  );

  // 3. Deterministic Irrigation History
  const hist1 = buildIllustrativeIrrigationHistory(
    { id: 'fld_hist_1', name: 'East Plot', crop_type: 'Wheat', area_acres: 3.0 },
    'season'
  );
  const hist2 = buildIllustrativeIrrigationHistory(
    { id: 'fld_hist_1', name: 'East Plot', crop_type: 'Wheat', area_acres: 3.0 },
    'season'
  );
  check(JSON.stringify(hist1) === JSON.stringify(hist2), 'Irrigation history is deterministic');
  check(
    hist1.schedules.length === 12 &&
      hist1.summary.recordedEventsCount === 12 &&
      hist1.summary.completedCount > 0 &&
      hist1.summary.partialCount > 0 &&
      hist1.summary.skippedCount > 0 &&
      hist1.summary.cancelledCount > 0 &&
      hist1.summary.rainSkipCount > 0,
    'Irrigation history generates 12 entries across all lifecycle statuses'
  );
  check(
    hist1.outcomes.every(
      (o) =>
        o.dataOrigin === 'SIMULATED' &&
        o.reviewStatus === 'SIMULATED_NON_ML' &&
        o.mlEligible === false
    ),
    'Illustrative outcomes are never marked owner-verified or ML-eligible'
  );

  // 4. Deterministic Alerts
  const alertsOpen = buildIllustrativeAlerts(
    [{ id: 'fld_al_1', name: 'Alpha Field', crop_type: 'Sugarcane' }],
    'fld_al_1',
    'ALL',
    'OPEN'
  );
  const alertsAll = buildIllustrativeAlerts(
    [{ id: 'fld_al_1', name: 'Alpha Field', crop_type: 'Sugarcane' }],
    'fld_al_1',
    'ALL',
    'ALL'
  );
  const trendSum = alertsAll.weeklyTrend.reduce((s, d) => s + d.total, 0);
  check(
    alertsAll.alerts.length === 7 &&
      alertsAll.summary.total === 7 &&
      trendSum === 7 &&
      alertsOpen.alerts.length ===
        alertsAll.summary.active + alertsAll.summary.acknowledged + alertsAll.summary.muted,
    'Alerts summary, 7-day trend, and OPEN tab filter match exact record counts'
  );
  check(
    alertsAll.alerts.every((a) => a.isSimulated && a.dataOrigin === 'SIMULATED'),
    'All illustrative alerts carry explicit SIMULATED provenance'
  );

  // 5. Export Formats (CSV / PDF / Word) with Presentation Supplement & Auth Check
  const sampleReportData: any = {
    fieldId: 'fld_exp_1',
    fieldName: 'Export Check Field',
    farmerName: 'Test Farmer',
    cropType: 'Sugarcane',
    cropStage: 'Vegetative',
    soilType: 'Clay Loam',
    areaAcres: 4.0,
    dateRangeLabel: 'Last 30 Days',
    periodStartIso: new Date(Date.now() - 30 * 86400_000).toISOString(),
    periodEndIso: new Date().toISOString(),
    generationDate: new Date().toISOString(),
    estimatedRainSkipAvoidedLiters: null,
    plannedVsActualVarianceLiters: null,
    electricitySavedKwh: null,
    fleetUptimePct: null,
    retentionIndexPct: null,
    cropHealthScore: null,
    actualDeliveredLiters: null,
    plainLanguageSummary: 'No verified readings in period.',
    auditBreakdown: { acceptedCount: 0, flaggedCount: 0, rejectedCount: 0 },
    moistureTrend: [],
    weeklyComparison: [],
    presentationSupplement: repA1,
  };

  const csvStr = generateCsvReport(sampleReportData).toString('utf8');
  const wordStr = generateWordReport(sampleReportData).toString('utf8');
  const pdfBuf = generatePdfReport(sampleReportData);
  check(
    csvStr.includes('ILLUSTRATIVE_SUPPLEMENT') && csvStr.includes('SIMULATED'),
    'CSV export includes SIMULATED illustrative supplement section'
  );
  check(
    wordStr.includes('Illustrative Presentation Supplement (SIMULATED / ESTIMATED)'),
    'Word export includes SIMULATED illustrative supplement section'
  );
  check(
    pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-',
    'PDF export produces valid PDF header with presentation supplement'
  );

  const exportRoute = await import('../app/api/reports/export/route');
  const unauthRes = await exportRoute.GET(
    new NextRequest('http://localhost/api/reports/export?fieldId=fld_1&format=json')
  );
  check(unauthRes.status === 401, 'Unauthenticated /api/reports/export remains 401');

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
