'use client';

import React, { useState } from 'react';

interface BulkImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportComplete: () => void;
}

interface EvaluatedRow {
  index: number;
  raw: any;
  valid: boolean;
  errors: string[];
  fieldErrors: Record<string, string>;
  normalizedData?: any;
}

export default function BulkImportModal({ isOpen, onClose, onImportComplete }: BulkImportModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<'upload' | 'preview' | 'success'>('upload');
  const [loading, setLoading] = useState<boolean>(false);
  const [parsedRows, setParsedRows] = useState<any[]>([]);
  const [previewSummary, setPreviewSummary] = useState<{
    totalRows: number;
    validCount: number;
    invalidCount: number;
    canCommit: boolean;
  } | null>(null);
  const [evaluatedRows, setEvaluatedRows] = useState<EvaluatedRow[]>([]);
  const [commitSummary, setCommitSummary] = useState<{
    importedCount: number;
    skippedCount: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  // Simple CSV text parser supporting standard commas and quoted strings
  const parseCsvText = (text: string): any[] => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) return [];

    const headers = lines[0].split(',').map((h) => h.trim().replace(/^["']|["']$/g, ''));
    const rows: any[] = [];

    for (let i = 1; i < lines.length; i++) {
      // Basic split with quotation awareness
      const line = lines[i];
      const values: string[] = [];
      let inQuotes = false;
      let currentVal = '';

      for (let c = 0; c < line.length; c++) {
        const char = line[c];
        if (char === '"' || char === "'") {
          inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
          values.push(currentVal.trim());
          currentVal = '';
        } else {
          currentVal += char;
        }
      }
      values.push(currentVal.trim());

      const rowObj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        rowObj[h] = values[idx] || '';
      });
      rows.push(rowObj);
    }
    return rows;
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const selected = e.target.files?.[0];
    if (!selected) return;
    setFile(selected);

    try {
      setLoading(true);
      const text = await selected.text();
      const rows = parseCsvText(text);

      if (rows.length === 0) {
        setErrorMsg('The selected CSV file has no data rows or invalid header format.');
        setLoading(false);
        return;
      }

      setParsedRows(rows);

      // Call API preview endpoint
      const res = await fetch('/api/fields/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows, mode: 'preview' }),
      });
      const data = await res.json();

      if (data.success && data.summary) {
        setPreviewSummary(data.summary);
        setEvaluatedRows(data.rows || []);
        setStep('preview');
      } else {
        setErrorMsg(data.error || 'Failed to preview CSV file.');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Error reading CSV file.');
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = async () => {
    if (!parsedRows || parsedRows.length === 0) return;
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/fields/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: parsedRows, mode: 'commit' }),
      });
      const data = await res.json();

      if (data.success && data.summary) {
        setCommitSummary(data.summary);
        setStep('success');
        onImportComplete();
      } else {
        setErrorMsg(data.error || 'Failed to commit bulk field import.');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Network error committing import.');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = () => {
    setFile(null);
    setStep('upload');
    setParsedRows([]);
    setEvaluatedRows([]);
    setPreviewSummary(null);
    setCommitSummary(null);
    setErrorMsg(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/50 backdrop-blur-xs">
      <div className="bg-bg border border-line rounded-panel max-w-2xl w-full p-6 space-y-5 shadow-2xl font-sans max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-line flex-shrink-0">
          <div>
            <span className="text-[10px] uppercase font-mono tracking-wider text-muted block">
              Fleet Onboarding &bull; Validate Before Commit
            </span>
            <h3 className="font-display text-xl font-bold text-ink">
              Bulk Import Fields via CSV
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-pill border border-line hover:border-ink flex items-center justify-center text-muted hover:text-ink text-sm transition-colors"
          >
            ✕
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-panel bg-rose-50 border border-rose-200 text-rose-800 text-xs">
            {errorMsg}
          </div>
        )}

        {/* Step 1: Upload */}
        {step === 'upload' && (
          <div className="space-y-4 py-2">
            <p className="text-xs text-muted leading-relaxed">
              Upload a comma-separated CSV with field configurations and assigned sensor node IDs. Every row is rigorously validated against agronomic boundaries and sensor uniqueness prior to commit.
            </p>

            {/* Template Download Card */}
            <div className="p-3.5 rounded-panel border border-stone-200 bg-surface flex items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-semibold text-ink block">Standard CSV Template</span>
                <span className="text-[11px] text-muted">
                  Includes headers: name, crop_type, crop_stage, soil_type, area_acres, latitude, longitude, sensor_id
                </span>
              </div>
              <a
                href="/templates/sasyam_fields_template.csv"
                download="sasyam_fields_template.csv"
                className="px-3 py-1.5 rounded-pill border border-line hover:border-sage bg-bg text-ink text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-xs flex-shrink-0"
              >
                <span>📥</span>
                <span>Download Template</span>
              </a>
            </div>

            {/* Drag & Drop File Zone */}
            <label className="border-2 border-dashed border-stone-300 hover:border-ink rounded-panel p-8 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors bg-white/40">
              <span className="text-3xl">📄</span>
              <span className="font-semibold text-sm text-ink">Click or drag CSV file here</span>
              <span className="text-xs text-muted font-mono">Maximum 100 rows per batch</span>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                disabled={loading}
                className="hidden"
              />
            </label>

            {loading && (
              <div className="text-center py-4 text-xs font-mono text-muted flex items-center justify-center gap-2">
                <span className="w-2 h-2 rounded-full bg-sage animate-ping" />
                <span>Parsing CSV and validating coordinates &amp; sensor nodes...</span>
              </div>
            )}
          </div>
        )}

        {/* Step 2: Validate-Then-Preview */}
        {step === 'preview' && previewSummary && (
          <div className="space-y-4 flex-1 overflow-hidden flex flex-col">
            {/* Validation Statistics Bar */}
            <div className="grid grid-cols-3 gap-3 flex-shrink-0 text-xs">
              <div className="p-3 rounded-panel border border-stone-200 bg-white">
                <span className="text-[10px] font-mono uppercase text-muted block">Total Ingested</span>
                <span className="font-display text-lg font-bold text-ink">{previewSummary.totalRows}</span>
              </div>
              <div className="p-3 rounded-panel border border-emerald-200 bg-emerald-50/60">
                <span className="text-[10px] font-mono uppercase text-emerald-800 block">Valid Rows</span>
                <span className="font-display text-lg font-bold text-emerald-800">
                  {previewSummary.validCount}
                </span>
              </div>
              <div className="p-3 rounded-panel border border-rose-200 bg-rose-50/60">
                <span className="text-[10px] font-mono uppercase text-rose-800 block">Rejected / Invalid</span>
                <span className="font-display text-lg font-bold text-rose-800">
                  {previewSummary.invalidCount}
                </span>
              </div>
            </div>

            {/* Scrollable Row-by-Row Table */}
            <div className="border border-stone-200 rounded-panel overflow-y-auto flex-1 max-h-64 text-xs">
              <table className="w-full text-left">
                <thead className="bg-stone-100/80 border-b border-stone-200 text-stone-600 font-mono text-[10px] uppercase sticky top-0">
                  <tr>
                    <th className="p-2">Row</th>
                    <th className="p-2">Field Name</th>
                    <th className="p-2">Crop / Stage</th>
                    <th className="p-2">Sensor ID</th>
                    <th className="p-2">Status &amp; Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 font-sans">
                  {evaluatedRows.map((row) => (
                    <tr
                      key={row.index}
                      className={row.valid ? 'hover:bg-stone-50/50' : 'bg-rose-50/40'}
                    >
                      <td className="p-2 font-mono text-muted text-[11px]">{row.index}</td>
                      <td className="p-2 font-semibold text-ink">{row.raw.name || row.raw.fieldName || '—'}</td>
                      <td className="p-2 text-stone-600 text-[11px]">
                        {row.raw.crop_type || row.raw.cropType || '—'} ({row.raw.crop_stage || row.raw.cropStage || 'Initial'})
                      </td>
                      <td className="p-2 font-mono text-xs">{row.raw.sensor_id || row.raw.sensorId || '—'}</td>
                      <td className="p-2">
                        {row.valid ? (
                          <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            ✓ Valid
                          </span>
                        ) : (
                          <span
                            className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-rose-100 text-rose-800 border border-rose-300"
                            title={row.errors.join('; ')}
                          >
                            ✕ {row.errors[0] || 'Invalid'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Commit / Cancel Actions */}
            <div className="flex items-center justify-between pt-3 border-t border-line flex-shrink-0">
              <button
                type="button"
                onClick={handleReset}
                className="px-4 py-1.5 rounded-pill text-xs font-semibold border border-line bg-surface hover:bg-stone-100 text-ink transition-colors"
              >
                ← Choose Another File
              </button>

              <button
                type="button"
                disabled={loading || !previewSummary.canCommit}
                onClick={handleCommit}
                className="px-5 py-2 rounded-pill bg-ink text-on-dark text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center gap-2 shadow-xs"
              >
                <span>{loading ? 'Committing...' : `Commit ${previewSummary.validCount} Valid Fields`}</span>
                <span>→</span>
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Success Screen */}
        {step === 'success' && commitSummary && (
          <div className="text-center py-8 space-y-4">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center text-xl mx-auto font-bold">
              ✓
            </div>
            <h4 className="font-display text-xl font-bold text-ink">
              Bulk Field Import Complete!
            </h4>
            <p className="text-xs text-muted max-w-md mx-auto leading-relaxed">
              Successfully registered <strong>{commitSummary.importedCount}</strong> new agricultural plots and linked their IoT sensor telemetry nodes to your account.
              {commitSummary.skippedCount > 0 && (
                <span> (Skipped {commitSummary.skippedCount} invalid rows with duplicate sensor IDs).</span>
              )}
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2 rounded-pill bg-ink text-on-dark text-xs font-semibold hover:opacity-90 transition-opacity shadow-sm"
              >
                Done &bull; View My Fields
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
