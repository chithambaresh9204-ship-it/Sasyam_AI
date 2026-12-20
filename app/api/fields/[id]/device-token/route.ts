import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { generateSensorDeviceToken } from '@/lib/pipeline/device-auth';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

type RouteContext = { params: { id: string } };

/**
 * GET /api/fields/[id]/device-token
 * Returns non-secret provisioning metadata only (never returns plaintext credentials or hashes).
 */
export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const perm = await checkFieldAccess(farmer.id, params.id, 'ADMIN');
    if (!perm.allowed) {
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden' },
        { status: perm.error === 'Field not found' ? 404 : 403 }
      );
    }

    const field = await db.get<{ id: string; sensor_id: string | null }>(
      'SELECT id, sensor_id FROM fields WHERE id = ?',
      [params.id]
    );
    if (!field || !field.sensor_id) {
      return NextResponse.json(
        { success: false, error: 'No sensor is registered for this field.' },
        { status: 404 }
      );
    }

    const sensor = await db.get<{
      id: string;
      device_token: string | null;
      device_token_hash: string | null;
      device_token_prefix: string | null;
      device_token_created_at: string | null;
      data_source: string | null;
    }>(
      `SELECT id, device_token, device_token_hash, device_token_prefix, device_token_created_at, data_source
       FROM sensors WHERE id = ?`,
      [String(field.sensor_id).trim().toUpperCase()]
    );
    if (!sensor) {
      return NextResponse.json(
        { success: false, error: 'Assigned sensor record was not found.' },
        { status: 404 }
      );
    }

    const configured = Boolean(
      (sensor.device_token_hash && sensor.device_token_hash.trim()) ||
        (sensor.device_token && sensor.device_token.trim())
    );

    return NextResponse.json({
      success: true,
      sensorId: sensor.id,
      fieldId: field.id,
      dataSource: sensor.data_source || null,
      deviceTokenConfigured: configured,
      prefix: sensor.device_token_prefix || null,
      createdAt: sensor.device_token_created_at || null,
    });
  } catch (err: unknown) {
    console.error('[API /api/fields/[id]/device-token GET Error]:', err);
    return NextResponse.json(
      { success: false, error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/fields/[id]/device-token
 * Owner-only (ADMIN) endpoint to provision a credential for a legacy NULL-token sensor or rotate an existing token.
 * Stores SHA-256 hash only and returns the plaintext token ONCE.
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const perm = await checkFieldAccess(farmer.id, params.id, 'ADMIN');
    if (!perm.allowed) {
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden: Field owner access required to provision device credentials.' },
        { status: perm.error === 'Field not found' ? 404 : 403 }
      );
    }

    const field = await db.get<{ id: string; sensor_id: string | null }>(
      'SELECT id, sensor_id FROM fields WHERE id = ?',
      [params.id]
    );
    if (!field || !field.sensor_id) {
      return NextResponse.json(
        { success: false, error: 'No sensor is paired with this field.' },
        { status: 404 }
      );
    }

    const sensorId = String(field.sensor_id).trim().toUpperCase();
    const sensor = await db.get<{ id: string; field_id: string | null }>(
      'SELECT id, field_id FROM sensors WHERE id = ?',
      [sensorId]
    );
    if (!sensor || sensor.field_id !== field.id) {
      return NextResponse.json(
        { success: false, error: 'Assigned sensor is missing or mismatched with field.' },
        { status: 409 }
      );
    }

    let body: { activateHardware?: boolean } = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const credential = generateSensorDeviceToken(sensorId);
    if (body.activateHardware === true) {
      await db.run(
        `UPDATE sensors
         SET device_token_hash = ?,
             device_token_prefix = ?,
             device_token_created_at = ?,
             device_token = NULL,
             data_source = 'HARDWARE'
         WHERE id = ?`,
        [credential.tokenHash, credential.tokenPrefix, credential.createdAt, sensorId]
      );
    } else {
      await db.run(
        `UPDATE sensors
         SET device_token_hash = ?,
             device_token_prefix = ?,
             device_token_created_at = ?,
             device_token = NULL
         WHERE id = ?`,
        [credential.tokenHash, credential.tokenPrefix, credential.createdAt, sensorId]
      );
    }

    return NextResponse.json(
      {
        success: true,
        sensorId: credential.sensorId,
        fieldId: field.id,
        deviceToken: credential.deviceToken,
        prefix: credential.tokenPrefix,
        createdAt: credential.createdAt,
        oneTimeNotice: 'Store this device token securely; it will not be displayed again.',
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    console.error('[API /api/fields/[id]/device-token POST Error]:', err);
    return NextResponse.json(
      { success: false, error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
