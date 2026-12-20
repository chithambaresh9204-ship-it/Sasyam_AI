import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';

export const dynamic = 'force-dynamic';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'application/pdf',
]);

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB limit

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/copilot/attachments
 * Accepts multipart file uploads for field photos and soil test PDF reports.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureDb();

    // 1. Authenticate farmer
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required to upload files' },
        { status: 401 }
      );
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const fieldId = (formData.get('fieldId') || formData.get('field_id')) as string | null;
    const messageId = formData.get('messageId') as string | null;

    if (!file) {
      return NextResponse.json(
        { success: false, error: 'No file provided in form data' },
        { status: 400 }
      );
    }

    // 2. Validate MIME type
    const mimeType = (file.type || '').toLowerCase();
    const fileName = file.name || 'unnamed_attachment';
    const extFromFilename = path.extname(fileName).toLowerCase().replace('.', '');
    const isAllowedExt = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf'].includes(extFromFilename);

    if (!ALLOWED_MIME_TYPES.has(mimeType) && !isAllowedExt) {
      return NextResponse.json(
        {
          success: false,
          error: `Unsupported file format (${mimeType || extFromFilename}). Only images (JPG, PNG, WEBP, HEIC) and PDF reports are allowed.`,
        },
        { status: 400 }
      );
    }

    // 3. Validate size limit (10MB)
    if (file.size > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        {
          success: false,
          error: `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 10 MB limit.`,
        },
        { status: 400 }
      );
    }

    // 4. Validate field ownership if fieldId provided
    if (fieldId) {
      const field = await db.get<{ id: string }>(
        'SELECT id FROM fields WHERE id = ? AND farmer_id = ?',
        [fieldId, farmer.id]
      );
      if (!field) {
        return NextResponse.json(
          { success: false, error: `Field '${fieldId}' not found or not owned by authenticated farmer.` },
          { status: 403 }
        );
      }
    }

    // 5. Save to disk under public/uploads/attachments/
    const uploadDir = path.join(process.cwd(), 'public', 'uploads', 'attachments');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const safeExt = extFromFilename || (mimeType === 'application/pdf' ? 'pdf' : 'jpg');
    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const storedFileName = `att-${uniqueSuffix}.${safeExt}`;
    const targetFilePath = path.join(uploadDir, storedFileName);

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    fs.writeFileSync(targetFilePath, buffer);

    const publicUrl = `/uploads/attachments/${storedFileName}`;
    const attachmentId = `att-${uniqueSuffix}`;

    // 6. Record metadata in chat_attachments table
    await db.run(
      `INSERT INTO chat_attachments (id, farmer_id, field_id, message_id, file_url, file_name, mime_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        attachmentId,
        farmer.id,
        fieldId || null,
        messageId || null,
        publicUrl,
        fileName,
        mimeType || (safeExt === 'pdf' ? 'application/pdf' : 'image/jpeg'),
        file.size,
      ]
    );

    return NextResponse.json({
      success: true,
      attachment: {
        id: attachmentId,
        url: publicUrl,
        fileName,
        mimeType: mimeType || (safeExt === 'pdf' ? 'application/pdf' : 'image/jpeg'),
        sizeBytes: file.size,
        fieldId: fieldId || null,
      },
    });
  } catch (err: any) {
    console.error('[/api/copilot/attachments POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/copilot/attachments
 * Returns attachments filtered by fieldId or for the authenticated farmer.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const fieldId = searchParams.get('fieldId');

    let query = 'SELECT * FROM chat_attachments WHERE farmer_id = ?';
    const params: any[] = [farmer.id];

    if (fieldId) {
      query += ' AND field_id = ?';
      params.push(fieldId);
    }
    query += ' ORDER BY created_at DESC LIMIT 50';

    const attachments = await db.all(query, params);

    return NextResponse.json({
      success: true,
      data: attachments,
    });
  } catch (err: any) {
    console.error('[/api/copilot/attachments GET Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
