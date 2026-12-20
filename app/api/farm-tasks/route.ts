import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { db } from '@/lib/db';
import { initDatabase as ensureDb } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  FARM_TASK_CATEGORIES,
  findOverlappingTasks,
  isValidDateString,
  resolveTaskScheduleTimes,
  type FarmTaskCategory,
  type FarmTaskRecord,
} from '@/lib/schedule/farm-tasks';

export const dynamic = 'force-dynamic';

function mapFarmTaskRow(row: any): FarmTaskRecord {
  return {
    id: String(row.id),
    farmerId: String(row.farmer_id),
    fieldId: row.field_id ? String(row.field_id) : null,
    fieldName: row.field_name ? String(row.field_name) : null,
    title: String(row.title),
    description: row.description ? String(row.description) : null,
    taskDate: String(row.task_date),
    startTime: String(row.start_time),
    endTime: String(row.end_time),
    durationMinutes: Number(row.duration_minutes),
    spansOvernight: Boolean(Number(row.spans_overnight)),
    category: (FARM_TASK_CATEGORIES.includes(row.category) ? row.category : 'OTHER') as FarmTaskCategory,
    notes: row.notes ? String(row.notes) : null,
    status: row.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING',
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function getAdjacentDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

// GET /api/farm-tasks?date=YYYY-MM-DD
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const rawDate = searchParams.get('date');
    const taskDate =
      rawDate && isValidDateString(rawDate) ? rawDate.trim() : new Date().toISOString().slice(0, 10);

    if (rawDate && !isValidDateString(rawDate)) {
      return NextResponse.json(
        { success: false, error: 'Invalid date format. Expected YYYY-MM-DD.' },
        { status: 400 }
      );
    }

    const rows = await db.all<any>(
      `SELECT t.*, f.name AS field_name
       FROM farm_tasks t
       LEFT JOIN fields f ON t.field_id = f.id
       WHERE t.farmer_id = ? AND t.task_date = ?
       ORDER BY t.start_time ASC, t.created_at ASC`,
      [farmer.id, taskDate]
    );

    const tasks = (rows || []).map(mapFarmTaskRow);
    const completedCount = tasks.filter((t) => t.status === 'COMPLETED').length;
    const totalPlannedMinutes = tasks.reduce((sum, t) => sum + t.durationMinutes, 0);

    return NextResponse.json({
      success: true,
      date: taskDate,
      tasks,
      summary: {
        totalCount: tasks.length,
        completedCount,
        pendingCount: tasks.length - completedCount,
        totalPlannedMinutes,
      },
    });
  } catch (error: any) {
    console.error('[/api/farm-tasks GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load farm tasks' },
      { status: 500 }
    );
  }
}

// POST /api/farm-tasks
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description =
      typeof body.description === 'string' && body.description.trim() ? body.description.trim() : null;
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const taskDate = typeof body.taskDate === 'string' ? body.taskDate.trim() : '';
    const fieldId = typeof body.fieldId === 'string' && body.fieldId.trim() ? body.fieldId.trim() : null;
    const rawCategory = typeof body.category === 'string' ? body.category.trim().toUpperCase() : 'OTHER';
    const allowOvernight = Boolean(body.allowOvernight);
    const allowOverlap = Boolean(body.allowOverlap);

    if (!title || title.length > 160) {
      return NextResponse.json(
        { success: false, error: 'Task name is required (1-160 characters).' },
        { status: 400 }
      );
    }

    if (!isValidDateString(taskDate)) {
      return NextResponse.json(
        { success: false, error: 'A valid task date (YYYY-MM-DD) is required.' },
        { status: 400 }
      );
    }

    if (!FARM_TASK_CATEGORIES.includes(rawCategory as FarmTaskCategory)) {
      return NextResponse.json(
        { success: false, error: 'Invalid task category.' },
        { status: 400 }
      );
    }

    if (fieldId) {
      const access = await checkFieldAccess(farmer.id, fieldId, 'OPERATE');
      if (!access.allowed) {
        const status = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json(
          { success: false, error: access.error || 'Forbidden: Cannot schedule task on this field' },
          { status }
        );
      }
    }

    const timeRes = resolveTaskScheduleTimes({
      startTime: body.startTime,
      endTime: body.endTime,
      durationMinutes: body.durationMinutes,
      allowOvernight,
    });
    if (!timeRes.ok) {
      return NextResponse.json({ success: false, error: timeRes.error }, { status: 400 });
    }

    const prevDate = getAdjacentDate(taskDate, -1);
    const nextDate = getAdjacentDate(taskDate, 1);
    const nearbyRows = await db.all<any>(
      `SELECT id, title, task_date, start_time, end_time, duration_minutes
       FROM farm_tasks
       WHERE farmer_id = ? AND task_date IN (?, ?, ?)`,
      [farmer.id, prevDate, taskDate, nextDate]
    );
    const nearbyTasks = (nearbyRows || []).map((r) => ({
      id: String(r.id),
      title: String(r.title),
      taskDate: String(r.task_date),
      startTime: String(r.start_time),
      endTime: String(r.end_time),
      durationMinutes: Number(r.duration_minutes),
    }));

    const conflicts = findOverlappingTasks(
      {
        taskDate,
        startTime: timeRes.value.startTime,
        durationMinutes: timeRes.value.durationMinutes,
      },
      nearbyTasks
    );

    if (conflicts.length > 0 && !allowOverlap) {
      return NextResponse.json(
        {
          success: false,
          error: `Time conflict with existing task: "${conflicts[0].title}" (${conflicts[0].startTime} - ${conflicts[0].endTime}).`,
          conflicts,
        },
        { status: 409 }
      );
    }

    const id = `ftask_${crypto.randomBytes(8).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const status = body.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING';
    const completedAt = status === 'COMPLETED' ? nowIso : null;

    await db.run(
      `INSERT INTO farm_tasks
       (id, farmer_id, field_id, title, description, task_date, start_time, end_time, duration_minutes, spans_overnight, category, notes, status, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        farmer.id,
        fieldId,
        title,
        description,
        taskDate,
        timeRes.value.startTime,
        timeRes.value.endTime,
        timeRes.value.durationMinutes,
        timeRes.value.spansOvernight ? 1 : 0,
        rawCategory,
        notes,
        status,
        completedAt,
        nowIso,
        nowIso,
      ]
    );

    const created = await db.get<any>(
      `SELECT t.*, f.name AS field_name
       FROM farm_tasks t
       LEFT JOIN fields f ON t.field_id = f.id
       WHERE t.id = ? AND t.farmer_id = ?`,
      [id, farmer.id]
    );

    return NextResponse.json(
      {
        success: true,
        task: mapFarmTaskRow(created),
        conflicts,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[/api/farm-tasks POST Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to create farm task' },
      { status: 500 }
    );
  }
}
