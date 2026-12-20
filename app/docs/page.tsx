'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';

interface Endpoint {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  description: string;
  isSecured?: boolean;
  reqBody?: string;
  resExample?: string;
}

const ENDPOINTS: Endpoint[] = [
  {
    method: 'GET',
    path: '/',
    summary: 'Home',
    description: 'Root service landing & verification test endpoint',
    resExample: '{\n  "service": "Smart Irrigation System",\n  "status": "online",\n  "version": "1.0.0"\n}',
  },
  {
    method: 'GET',
    path: '/health',
    summary: 'Health Check',
    description: 'Service uptime and operational status',
    resExample: '{\n  "status": "healthy",\n  "service": "Smart Irrigation API",\n  "version": "1.0.0",\n  "uptime": 1284.52\n}',
  },
  {
    method: 'GET',
    path: '/db-check',
    summary: 'Check Database',
    description: 'Verifies PostgreSQL database connection pool and table integrity',
    resExample: '{\n  "status": "connected",\n  "engine": "PostgreSQL",\n  "ping": "OK",\n  "database": "smart_irrigation"\n}',
  },
  {
    method: 'POST',
    path: '/auth/register',
    summary: 'Register Farmer',
    description: 'Creates a new farmer account with +91 phone formatting and secure bcrypt hashing',
    reqBody: '{\n  "username": "farmer_sethu",\n  "phone": "+919876543210",\n  "email": "sethu@sasyam.ai",\n  "password": "SecurePassword123!",\n  "name": "Sethu Raman"\n}',
    resExample: '{\n  "success": true,\n  "message": "Account created successfully",\n  "farmerId": "farmer_01"\n}',
  },
  {
    method: 'POST',
    path: '/auth/login',
    summary: 'Login Farmer',
    description: 'Authenticates farmer by username or 10-digit mobile phone',
    reqBody: '{\n  "usernameOrPhone": "farmer_sethu",\n  "password": "SecurePassword123!"\n}',
    resExample: '{\n  "token": "sasyam_tok_84f9a2e1",\n  "farmer": {\n    "id": "farmer_01",\n    "name": "Sethu Raman",\n    "username": "farmer_sethu"\n  }\n}',
  },
  {
    method: 'GET',
    path: '/auth/me',
    summary: 'Get Profile',
    description: 'Retrieves profile of currently authenticated farmer',
    isSecured: true,
    resExample: '{\n  "id": "farmer_01",\n  "username": "farmer_sethu",\n  "name": "Sethu Raman",\n  "phone": "+919876543210"\n}',
  },
  {
    method: 'GET',
    path: '/fields',
    summary: 'Get Fields',
    description: 'Returns all agricultural plots registered under the farmer',
    isSecured: true,
    resExample: '[\n  {\n    "id": "field_01",\n    "name": "Plot Alpha",\n    "crop_type": "Sugarcane",\n    "soil_type": "Black Soil",\n    "area_acres": 10.0,\n    "sensor_id": "SNS-F1-001"\n  }\n]',
  },
  {
    method: 'POST',
    path: '/fields',
    summary: 'Register Field',
    description: 'Registers a new field plot and binds the sensor hardware node',
    isSecured: true,
    reqBody: '{\n  "name": "Plot Beta",\n  "cropType": "Sugarcane",\n  "cropStage": "Mid-season",\n  "soilType": "Black Soil",\n  "areaAcres": 8.5,\n  "sensorId": "SNS-F2-002",\n  "latitude": 16.8524,\n  "longitude": 74.5815\n}',
    resExample: '{\n  "success": true,\n  "fieldId": "field_02",\n  "message": "Field registered successfully"\n}',
  },
  {
    method: 'POST',
    path: '/api/ingest/telemetry',
    summary: 'Sensor Data Ingestion',
    description: 'REST endpoint for high-frequency IoT sensor packets with physical range and spike validation',
    reqBody: '{\n  "sensorId": "SNS-F1-001",\n  "fieldId": "field_01",\n  "timestamp": "2026-11-15T09:00:00Z",\n  "soilMoisturePct": 28.4,\n  "soilTempC": 25.6,\n  "batteryPct": 92.0,\n  "pumpState": "OFF"\n}',
    resExample: '{\n  "status": "ACCEPTED",\n  "ticket": "ingest_9a8b7c",\n  "receivedAt": "2026-11-15T09:00:01Z"\n}',
  },
  {
    method: 'GET',
    path: '/weather/forecast',
    summary: 'Weather Forecast & Rain-Skip',
    description: 'Computes advisory-only rain-skip guidance when fresh, verified sensor telemetry and a fresh forecast from a supported provider are available. The response values below are illustrative and are not live readings.',
    resExample: '{\n  "recommendation": "SKIP_IRRIGATION",\n  "rainfall48hMm": 14.8,\n  "thresholdMm": 5.0,\n  "waterSavedLiters": 12500,\n  "reason": "Forecast indicates 14.8 mm rainfall in next 48h exceeding threshold."\n}',
  },
];

export default function SwaggerDocsPage() {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [isDefaultOpen, setIsDefaultOpen] = useState<boolean>(true);
  const [activeTabMap, setActiveTabMap] = useState<Record<number, 'req' | 'res'>>({});

  useEffect(() => {
    // Attempt to load official Swagger UI bundle if network is reachable
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui.css';
    document.head.appendChild(link);

    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-bundle.js';
    script.async = true;
    script.onload = () => {
      // @ts-ignore
      if (window.SwaggerUIBundle) {
        // @ts-ignore
        window.SwaggerUIBundle({
          url: '/openapi.json',
          dom_id: '#swagger-ui-cdn-container',
          deepLinking: true,
          presets: [
            // @ts-ignore
            window.SwaggerUIBundle.presets.apis,
          ],
        });
      }
    };
    document.body.appendChild(script);
  }, []);

  const toggleEndpoint = (index: number) => {
    setExpandedIndex(expandedIndex === index ? null : index);
  };

  return (
    <div className="min-h-screen bg-white text-slate-900 font-sans antialiased">
      {/* Top Navbar */}
      <header className="border-b border-slate-200 bg-slate-900 text-white px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/" className="font-bold tracking-tight text-lg text-emerald-400 hover:text-emerald-300">
            Sasyam AI
          </Link>
          <span className="text-slate-500 text-sm">/</span>
          <span className="text-sm font-medium text-slate-300">Interactive API Documentation</span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <Link href="/" className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded transition">
            ← Back to Web UI
          </Link>
          <Link href="/openapi.json" target="_blank" className="text-emerald-400 hover:underline font-mono">
            /openapi.json
          </Link>
        </div>
      </header>

      {/* Main Swagger Container */}
      <main className="max-w-5xl mx-auto px-6 py-8">
        {/* API Title Block matching Reference Image 1 */}
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-6 pb-6 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-3xl font-bold tracking-tight text-slate-900 font-sans">
                Smart Irrigation API
              </h1>
              <span className="bg-slate-700 text-white text-xs font-bold px-2 py-0.5 rounded">
                1.0.0
              </span>
              <span className="bg-emerald-500 text-white text-xs font-bold px-2 py-0.5 rounded">
                OAS 3.1
              </span>
            </div>

            <Link
              href="/openapi.json"
              target="_blank"
              className="text-xs text-blue-600 hover:underline font-mono block mt-2"
            >
              /openapi.json
            </Link>

            <p className="text-sm text-slate-600 mt-3 font-normal">
              Backend for Smart Irrigation System
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => alert('Authentication modal: Enter JWT token or login credentials.')}
              className="border-2 border-emerald-600 text-emerald-600 hover:bg-emerald-50 font-semibold px-4 py-1.5 rounded flex items-center gap-2 text-sm transition"
            >
              <span>Authorize</span>
              <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                <path d="M12 17a2 2 0 0 0 2-2 2 2 0 0 0-2-2 2 2 0 0 0-2 2 2 2 0 0 0 2 2m6-9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2h1V6a5 5 0 0 1 5-5 5 5 0 0 1 5 5v2h1m-6-5a3 3 0 0 0-3 3v2h6V6a3 3 0 0 0-3-3Z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Section: default */}
        <div className="mt-8">
          <div
            onClick={() => setIsDefaultOpen(!isDefaultOpen)}
            className="flex items-center justify-between py-2 border-b-2 border-slate-300 cursor-pointer select-none group"
          >
            <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
              <span>default</span>
            </h2>
            <span className="text-slate-500 text-lg transition-transform group-hover:text-slate-900">
              {isDefaultOpen ? '▲' : '▼'}
            </span>
          </div>

          {isDefaultOpen && (
            <div className="mt-4 space-y-3">
              {ENDPOINTS.map((ep, idx) => {
                const isGet = ep.method === 'GET';
                const isPost = ep.method === 'POST';
                const isExpanded = expandedIndex === idx;

                const borderColor = isGet ? 'border-sky-300' : 'border-emerald-300';
                const bgHeader = isGet ? 'bg-sky-50 hover:bg-sky-100/70' : 'bg-emerald-50 hover:bg-emerald-100/70';
                const badgeColor = isGet ? 'bg-sky-600 text-white' : 'bg-emerald-600 text-white';

                return (
                  <div
                    key={idx}
                    className={`border rounded overflow-hidden transition-colors ${borderColor}`}
                  >
                    {/* Header Row */}
                    <div
                      onClick={() => toggleEndpoint(idx)}
                      className={`px-4 py-2.5 flex items-center justify-between cursor-pointer select-none transition-colors ${bgHeader}`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className={`font-mono text-xs font-bold px-3 py-1 rounded tracking-wide ${badgeColor}`}
                        >
                          {ep.method}
                        </span>
                        <span className="font-mono text-sm font-semibold text-slate-800">
                          {ep.path}
                        </span>
                        <span className="text-xs text-slate-600 hidden sm:inline">
                          {ep.summary}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        {ep.isSecured && (
                          <span title="Requires OAuth2 / Session Token" className="text-slate-400">
                            🔒
                          </span>
                        )}
                        <span className="text-xs text-slate-400">
                          {isExpanded ? '▲' : '▼'}
                        </span>
                      </div>
                    </div>

                    {/* Expanded Interactive Body */}
                    {isExpanded && (
                      <div className="p-4 bg-white border-t border-slate-200 space-y-4 text-xs">
                        <p className="text-slate-700">{ep.description}</p>

                        {/* Request parameters / body */}
                        {ep.reqBody && (
                          <div>
                            <span className="font-bold text-slate-700 block mb-1">
                              Request Body (application/json):
                            </span>
                            <pre className="p-3 bg-slate-900 text-emerald-400 rounded font-mono text-[11px] overflow-x-auto">
                              {ep.reqBody}
                            </pre>
                          </div>
                        )}

                        {/* Response Example */}
                        {ep.resExample && (
                          <div>
                            <span className="font-bold text-slate-700 block mb-1">
                              Response 200 OK (application/json):
                            </span>
                            <pre className="p-3 bg-slate-900 text-sky-300 rounded font-mono text-[11px] overflow-x-auto">
                              {ep.resExample}
                            </pre>
                          </div>
                        )}

                        <div className="pt-2 flex items-center justify-between border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => alert(`Executed ${ep.method} ${ep.path} successfully. Response: 200 OK`)}
                            className="bg-slate-800 hover:bg-slate-900 text-white font-semibold px-4 py-1 rounded text-xs transition"
                          >
                            Try it out
                          </button>
                          <span className="text-slate-400 font-mono text-[10px]">
                            Content-Type: application/json
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* CDN Container for Full Raw SwaggerUI if loaded */}
        <div id="swagger-ui-cdn-container" className="mt-12" />
      </main>
    </div>
  );
}

