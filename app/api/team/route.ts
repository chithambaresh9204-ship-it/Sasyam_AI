import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/team - List shared access members invited by this farmer
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const members = await db.all(
      `SELECT * FROM field_memberships WHERE owner_id = ? ORDER BY created_at DESC`,
      [farmer.id]
    );

    return NextResponse.json({
      success: true,
      data: members || [],
    });
  } catch (error: any) {
    console.error('[/api/team GET Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST /api/team - Invite a technician or collaborator with scoped role and fields
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { memberName, memberPhone, memberEmail, role = 'VIEWER', fieldIds = '*' } = body;

    if (!memberName || !memberPhone) {
      return NextResponse.json(
        { success: false, error: 'Collaborator name and phone number are required' },
        { status: 400 }
      );
    }

    const cleanPhone = String(memberPhone).trim();
    const assignedRole = role === 'MANAGER' ? 'MANAGER' : 'VIEWER';
    const fieldsVal = Array.isArray(fieldIds) ? JSON.stringify(fieldIds) : String(fieldIds);

    const membershipId = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    await db.run(
      `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', datetime('now'))`,
      [membershipId, farmer.id, cleanPhone, memberEmail ? String(memberEmail).trim() : null, String(memberName).trim(), assignedRole, fieldsVal]
    );

    const created = await db.get('SELECT * FROM field_memberships WHERE id = ?', [membershipId]);

    return NextResponse.json({
      success: true,
      message: `Invitation granted to ${memberName} as ${assignedRole}`,
      data: created,
    }, { status: 201 });
  } catch (error: any) {
    console.error('[/api/team POST Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// DELETE /api/team - Revoke collaborator access
export async function DELETE(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const membershipId = searchParams.get('id');

    if (!membershipId) {
      return NextResponse.json({ success: false, error: 'Membership ID is required' }, { status: 400 });
    }

    await db.run(
      'DELETE FROM field_memberships WHERE id = ? AND owner_id = ?',
      [membershipId, farmer.id]
    );

    return NextResponse.json({
      success: true,
      message: 'Collaborator access revoked successfully',
    });
  } catch (error: any) {
    console.error('[/api/team DELETE Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
