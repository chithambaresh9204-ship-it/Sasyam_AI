import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { weatherClient } from '@/lib/weather/client';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

async function getPrediction(req: NextRequest, fieldId: string) {
  await ensureDb();
  const farmer = await getAuthenticatedFarmer(req);
  if (!farmer) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Valid session required' },
      { status: 401 }
    );
  }

  const permission = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
  if (!permission.allowed) {
    return NextResponse.json(
      { success: false, error: permission.error || 'You do not have access to this field' },
      { status: 403 }
    );
  }

  const field = await db.get<{ id: string }>('SELECT id FROM fields WHERE id = ?', [fieldId]);
  if (!field) {
    return NextResponse.json({ success: false, error: 'Field not found' }, { status: 404 });
  }

  try {
    await weatherClient.getForecastForField(fieldId);
  } catch (error: any) {
    console.warn(`[ML Advisor] Weather refresh failed for ${fieldId}: ${error?.message || error}`);
  }

  const apiBase = process.env.SMART_IRRIGATION_API_URL || 'http://127.0.0.1:8000';
  try {
    const response = await fetch(
      new URL(`/api/v1/fields/${encodeURIComponent(fieldId)}/recommendation`, apiBase),
      { cache: 'no-store', signal: AbortSignal.timeout(10000) }
    );
    if (!response.headers.get('content-type')?.includes('application/json')) {
      console.error(`[ML Advisor] Python service returned non-JSON response (${response.status})`);
      return NextResponse.json(
        { success: false, error: 'The Python irrigation service returned an unexpected response.' },
        { status: 502 }
      );
    }
    const data = await response.json();
    if (!response.ok) {
      return NextResponse.json(
        { success: false, error: data.detail || data.error || 'The irrigation advisory service rejected the request' },
        { status: (response.status >= 400 && response.status < 500) || response.status === 503 ? response.status : 502 }
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error('[ML Advisor] Python advisory service request failed:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'The Python irrigation service could not be reached at its configured API URL.',
      },
      { status: 503 }
    );
  }
}

async function getPredictionSafely(req: NextRequest, fieldId: string) {
  try {
    return await getPrediction(req, fieldId);
  } catch (error) {
    console.error('[ML Advisor] Failed to prepare irrigation advisory:', error);
    return NextResponse.json(
      { success: false, error: 'The irrigation advisory could not be prepared.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  let body: { fieldId?: unknown };
  try {
    body = await req.json();
  } catch (error) {
    console.error('[ML Advisor] Invalid prediction request body:', error);
    return NextResponse.json({ success: false, error: 'Invalid prediction request body' }, { status: 400 });
  }

  try {
    const fieldId = String(body.fieldId || '').trim();
    if (!fieldId) {
      return NextResponse.json({ success: false, error: 'Field ID is required' }, { status: 400 });
    }
    return await getPredictionSafely(req, fieldId);
  } catch (error) {
    console.error('[ML Advisor] Failed to process prediction request:', error);
    return NextResponse.json({ success: false, error: 'Failed to process prediction request.' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const fieldId = searchParams.get('fieldId')?.trim();
  if (!fieldId) {
    return NextResponse.json({ success: false, error: 'Field ID is required' }, { status: 400 });
  }
  return getPredictionSafely(req, fieldId);
}
