import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function GET() {
  try {
    const isPg = db.isPostgres();
    const rows = await db.all('SELECT 1 as connected');
    return NextResponse.json({
      status: 'connected',
      engine: isPg ? 'PostgreSQL' : 'SQLite (WAL Mode)',
      ping: rows.length > 0 ? 'OK' : 'FAIL',
      database: isPg ? (process.env.PGDATABASE || 'smart_irrigation') : 'sasyam_ai.db',
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    return NextResponse.json(
      {
        status: 'error',
        error: error.message,
      },
      { status: 500 }
    );
  }
}
