import { NextRequest, NextResponse } from 'next/server';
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

// PATCH /api/farm-tasks/[id]
export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const existing = await db.get<any>('SELECT * FROM farm_tasks WHERE id = ?', [params.id]);
    if (!existing) {
      return NextResponse.json({ success: false, error: 'Task not found' }, { status: 404 });
    }
    if (String(existing.farmer_id) !== farmer.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: You do not own this task' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const nextTitle =
      body.title !== undefined
        ? typeof body.title === 'string'
          ? body.title.trim()
          : ''
        : String(existing.title);
    if (!nextTitle || nextTitle.length > 160) {
      return NextResponse.json(
        { success: false, error: 'Task name is required (1-160 characters).' },
        { status: 400 }
      );
    }

    const nextDate =
      body.taskDate !== undefined ? String(body.taskDate).trim() : String(existing.task_date);
    if (!isValidDateString(nextDate)) {
      return NextResponse.json(
        { success: false, error: 'A valid task date (YYYY-MM-DD) is required.' },
        { status: 400 }
      );
    }

    const nextCategory =
      body.category !== undefined
        ? String(body.category).trim().toUpperCase()
        : String(existing.category);
    if (!FARM_TASK_CATEGORIES.includes(nextCategory as FarmTaskCategory)) {
      return NextResponse.json({ success: false, error: 'Invalid task category.' }, { status: 400 });
    }

    let nextFieldId: string | null = existing.field_id ? String(existing.field_id) : null;
    if (body.fieldId !== undefined) {
      nextFieldId =
        typeof body.fieldId === 'string' && body.fieldId.trim() ? body.fieldId.trim() : null;
    }
    if (nextFieldId) {
      const access = await checkFieldAccess(farmer.id, nextFieldId, 'OPERATE');
      if (!access.allowed) {
        const status = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json(
          { success: false, error: access.error || 'Forbidden: Cannot assign task to this field' },
          { status }
        );
      }
    }

    const scheduleChanged =
      body.startTime !== undefined ||
      body.endTime !== undefined ||
      body.durationMinutes !== undefined ||
      body.taskDate !== undefined;

    let resolvedStart = String(existing.start_time);
    let resolvedEnd = String(existing.end_time);
    let resolvedDuration = Number(existing.duration_minutes);
    let resolvedOvernight = Boolean(Number(existing.spans_overnight));

    if (scheduleChanged) {
      const timeRes = resolveTaskScheduleTimes({
        startTime: body.startTime !== undefined ? body.startTime : String(existing.start_time),
        endTime: body.endTime,
        durationMinutes:
          body.endTime !== undefined ? body.durationMinutes : body.durationMinutes ?? Number(existing.duration_minutes),
        allowOvernight:
          body.allowOvernight !== undefined
            ? Boolean(body.allowOvernight)
            : Boolean(Number(existing.spans_overnight)),
      });
      if (!timeRes.ok) {
        return NextResponse.json({ success: false, error: timeRes.error }, { status: 400 });
      }
      resolvedStart = timeRes.value.startTime;
      resolvedEnd = timeRes.value.endTime;
      resolvedDuration = timeRes.value.durationMinutes;
      resolvedOvernight = timeRes.value.spansOvernight;

      const prevDate = getAdjacentDate(nextDate, -1);
      const nextAdjacentDate = getAdjacentDate(nextDate, 1);
      const nearbyRows = await db.all<any>(
        `SELECT id, title, task_date, start_time, end_time, duration_minutes
         FROM farm_tasks
         WHERE farmer_id = ? AND task_date IN (?, ?, ?) AND id <> ?`,
        [farmer.id, prevDate, nextDate, nextAdjacentDate, params.id]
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
          id: params.id,
          taskDate: nextDate,
          startTime: resolvedStart,
          durationMinutes: resolvedDuration,
        },
        nearbyTasks
      );
      if (conflicts.length > 0 && !body.allowOverlap) {
        return NextResponse.json(
          {
            success: false,
            error: `Time conflict with existing task: "${conflicts[0].title}" (${conflicts[0].startTime} - ${conflicts[0].endTime}).`,
            conflicts,
          },
          { status: 409 }
        );
      }
    }

    const nextDescription =
      body.description !== undefined
        ? typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : null
        : existing.description;
    const nextNotes =
      body.notes !== undefined
        ? typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim()
          : null
        : existing.notes;

    const nowIso = new Date().toISOString();
    let nextStatus: 'PENDING' | 'COMPLETED' = existing.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING';
    let nextCompletedAt: string | null = existing.completed_at ? String(existing.completed_at) : null;
    if (body.status === 'COMPLETED' || body.status === 'PENDING') {
      nextStatus = body.status;
      nextCompletedAt = nextStatus === 'COMPLETED' ? nextCompletedAt || nowIso : null;
    }

    await db.run(
      `UPDATE farm_tasks
       SET field_id = ?, title = ?, description = ?, task_date = ?, start_time = ?, end_time = ?,
           duration_minutes = ?, spans_overnight = ?, category = ?, notes = ?, status = ?,
           completed_at = ?, updated_at = ?
       WHERE id = ? AND farmer_id = ?`,
      [
        nextFieldId,
        nextTitle,
        nextDescription,
        nextDate,
        resolvedStart,
        resolvedEnd,
        resolvedDuration,
        resolvedOvernight ? 1 : 0,
        nextCategory,
        nextNotes,
        nextStatus,
        nextCompletedAt,
        nowIso,
        params.id,
        farmer.id,
      ]
    );

    const updated = await db.get<any>(
      `SELECT t.*, f.name AS field_name
       FROM farm_tasks t
       LEFT JOIN fields f ON t.field_id = f.id
       WHERE t.id = ? AND t.farmer_id = ?`,
      [params.id, farmer.id]
    );

    return NextResponse.json({
      success: true,
      task: mapFarmTaskRow(updated),
    });
  } catch (error: any) {
    console.error('[/api/farm-tasks/[id] PATCH Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to update farm task' },
      { status: 500 }
    );
  }
}

// DELETE /api/farm-tasks/[id]
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const existing = await db.get<any>('SELECT id, farmer_id FROM farm_tasks WHERE id = ?', [
      params.id,
    ]);
    if (!existing) {
      return NextResponse.json({ success: false, error: 'Task not found' }, { status: 404 });
    }
    if (String(existing.farmer_id) !== farmer.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: You do not own this task' },
        { status: 403 }
      );
    }

    await db.run('DELETE FROM farm_tasks WHERE id = ? AND farmer_id = ?', [
      params.id,
      farmer.id,
    ]);

    return NextResponse.json({ success: true, deletedId: params.id });
  } catch (error: any) {
    console.error('[/api/farm-tasks/[id] DELETE Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to delete farm task' },
      { status: 500 }
    );
  }
}
