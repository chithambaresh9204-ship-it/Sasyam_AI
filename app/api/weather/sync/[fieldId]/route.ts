import { NextRequest, NextResponse } from 'next/server';
import { weatherClient } from '@/lib/weather/client';
import { initDatabase } from '@/lib/db/init';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// POST /api/weather/sync/:fieldId - Scheduled sync job endpoint (Section 3.2)
export async function POST(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;

    const weather = await weatherClient.getForecastForField(fieldId, true);
    const verified =
      weather.dataOrigin === 'PROVIDER_API' &&
      !weather.isStale &&
      ['openweathermap', 'tomorrow_io', 'open_meteo'].includes(weather.source);
    const simulated = weather.dataOrigin === 'SIMULATED';

    if (!verified && !simulated) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          simulated: false,
          job: 'WEATHER_SYNC_JOB',
          fieldId,
          source: weather.source,
          dataOrigin: weather.dataOrigin,
          fetchedAt: weather.fetchedAt,
          isStale: Boolean(weather.isStale),
          error:
            weather.syncError ||
            'External weather providers could not be reached; cached/stale weather cannot be treated as verified.',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      verified,
      simulated,
      job: 'WEATHER_SYNC_JOB',
      fieldId,
      source: weather.source,
      dataOrigin: weather.dataOrigin,
      fetchedAt: weather.fetchedAt,
      isStale: false,
      note: simulated ? weather.syncError || 'Using software-simulated field weather model.' : null,
    });
  } catch (error: any) {
    console.error(`[API /api/weather/sync/${params.fieldId} POST] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

