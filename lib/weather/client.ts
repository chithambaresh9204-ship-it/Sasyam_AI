/**
 * Sasyam AI - Weather Integration Client
 * Implements server-side caching, failover (OpenWeatherMap -> Tomorrow.io -> Stale Cache),
 * and common schema normalization.
 */
import { db } from '../db';
import { CONFIG } from '../config';
import { NormalizedWeatherResponse } from './types';
import {
  OpenWeatherMapProvider,
  TomorrowIoProvider,
  OpenMeteoProvider,
  generateSimulatedWeather,
} from './providers';

export class WeatherClient {
  private primary = new OpenWeatherMapProvider();
  private secondary = new TomorrowIoProvider();
  private tertiary = new OpenMeteoProvider();
  private inflightRefresh = new Map<string, Promise<void>>();

  private refreshInBackground(fieldId: string): void {
    if (this.inflightRefresh.has(fieldId)) return;
    const job = this.getForecastForField(fieldId, true)
      .then(() => undefined)
      .catch((err) => {
        console.warn(`[Weather] Background refresh notice for ${fieldId}:`, err?.message || err);
      })
      .finally(() => {
        this.inflightRefresh.delete(fieldId);
      });
    this.inflightRefresh.set(fieldId, job);
  }

  public async getForecastForField(
    fieldId: string,
    forceRefresh: boolean = false
  ): Promise<NormalizedWeatherResponse> {
    // 1. Fetch field coordinates
    const field = await db.get<{ latitude: number; longitude: number }>(
      'SELECT latitude, longitude FROM fields WHERE id = ?',
      [fieldId]
    );

    if (!field) {
      throw new Error(`Field '${fieldId}' not found`);
    }

    const { latitude, longitude } = field;

    // 2. Check weather cache unless forceRefresh
    if (!forceRefresh) {
      const cached = await db.get<{
        fetched_at: string;
        current_json: string;
        forecast_json: string;
        source: string;
        is_stale: number;
        expires_at: string;
        data_origin: string;
      }>('SELECT * FROM weather_cache WHERE field_id = ?', [fieldId]);

      if (cached) {
        const isExpired = new Date(cached.expires_at).getTime() < Date.now();
        if (cached.data_origin !== 'LEGACY_UNVERIFIED') {
          if (isExpired) {
            // Serve cached forecast immediately and refresh asynchronously to avoid 10-15s UI stalls
            this.refreshInBackground(fieldId);
          }
          return {
            fieldId,
            fetchedAt: cached.fetched_at,
            current: JSON.parse(cached.current_json),
            forecast: JSON.parse(cached.forecast_json),
            source: cached.source as any,
            isStale: cached.is_stale === 1,
            dataOrigin: cached.data_origin as 'PROVIDER_API' | 'DEMO_RESTORED' | 'SIMULATED',
          };
        }
      }
    }

    // 3. Fetch with failover logic (Section 3.3) — skip unconfigured providers without retry delays
    let weatherData: NormalizedWeatherResponse | null = null;
    let lastProviderError: string | null = null;

    if (CONFIG.OPENWEATHER_API_KEY) {
      try {
        weatherData = await this.primary.fetchForecast(fieldId, latitude, longitude);
      } catch (primaryErr: any) {
        lastProviderError = primaryErr?.message || 'OpenWeatherMap failed';
      }
    }

    if (!weatherData && CONFIG.TOMORROW_API_KEY) {
      try {
        weatherData = await this.secondary.fetchForecast(fieldId, latitude, longitude);
      } catch (secondaryErr: any) {
        lastProviderError = secondaryErr?.message || lastProviderError;
      }
    }

    if (!weatherData) {
      try {
        weatherData = await this.tertiary.fetchForecast(fieldId, latitude, longitude);
      } catch (tertiaryErr: any) {
        lastProviderError = tertiaryErr?.message || lastProviderError;
        console.error(`[Weather] All external weather providers failed.`);
      }
    }

    // Attempt 3: If external calls failed, serve last cached forecast marked STALE
    if (!weatherData) {
      const lastCached = await db.get<{
        fetched_at: string;
        current_json: string;
        forecast_json: string;
        source: string;
        data_origin: string;
      }>('SELECT * FROM weather_cache WHERE field_id = ?', [fieldId]);

      if (lastCached) {
        console.warn(`[Weather] Serving stale cached forecast for field ${fieldId}`);
        return {
          fieldId,
          fetchedAt: lastCached.fetched_at,
          current: JSON.parse(lastCached.current_json),
          forecast: JSON.parse(lastCached.forecast_json),
          source: 'cache_stale',
          isStale: true,
          dataOrigin: lastCached.data_origin as 'PROVIDER_API' | 'DEMO_RESTORED' | 'SIMULATED',
          syncError: lastProviderError || 'All external weather providers failed; serving stale cache.',
        };
      }

      // Final fallback: generate realistic agronomic simulation
      const simulated = generateSimulatedWeather(fieldId, latitude, longitude, 'simulated_provider');
      simulated.syncError = lastProviderError || 'External weather providers were unreachable; using simulated fallback.';
      weatherData = simulated;
    }

    const hasSevenDaysWithEt0 = weatherData.forecast.length >= 7 &&
      weatherData.forecast.slice(0, 7).every((day) => Number.isFinite(day.et0MmDay));
    if (!hasSevenDaysWithEt0 && weatherData.source !== 'simulated_provider') {
      try {
        weatherData = await this.tertiary.fetchForecast(fieldId, latitude, longitude);
      } catch (error: any) {
        console.warn(`[Weather] Could not enrich forecast with seven-day ET0 data: ${error.message}`);
      }
    }

    // 4. Save to cache
    const expiresAt = new Date(Date.now() + CONFIG.WEATHER_CACHE_TTL_MS).toISOString();
    const dataOrigin = ['openweathermap', 'tomorrow_io', 'open_meteo'].includes(weatherData.source)
      ? 'PROVIDER_API'
      : 'SIMULATED';
    await db.run(
      `INSERT INTO weather_cache (field_id, fetched_at, current_json, forecast_json, source, is_stale, data_origin, expires_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(field_id) DO UPDATE SET
         fetched_at = excluded.fetched_at,
         current_json = excluded.current_json,
         forecast_json = excluded.forecast_json,
         source = excluded.source,
         is_stale = 0,
         data_origin = excluded.data_origin,
         expires_at = excluded.expires_at`,
      [
        fieldId,
        weatherData.fetchedAt,
        JSON.stringify(weatherData.current),
        JSON.stringify(weatherData.forecast),
        weatherData.source,
        dataOrigin,
        expiresAt,
      ]
    );

    weatherData.dataOrigin = dataOrigin as 'PROVIDER_API' | 'DEMO_RESTORED' | 'SIMULATED';
    return weatherData;
  }

  public async resolveFieldWeatherSummary(fieldId: string): Promise<{
    weather: any | null;
    weatherDiagnostic: string | null;
  }> {
    try {
      const providerWeather = await this.getForecastForField(fieldId);
      const fetchedAt = new Date(providerWeather.fetchedAt).getTime();
      const isExternalVerified =
        ['openweathermap', 'tomorrow_io', 'open_meteo'].includes(providerWeather.source) &&
        (providerWeather.dataOrigin === 'PROVIDER_API' ||
          (providerWeather.source === 'open_meteo' && providerWeather.dataOrigin === 'DEMO_RESTORED'));
      const isSimulated =
        ['simulated_weather', 'simulated_provider'].includes(providerWeather.source) &&
        providerWeather.dataOrigin === 'SIMULATED';
      const usableWeather =
        (isExternalVerified || isSimulated) &&
        !providerWeather.isStale &&
        Number.isFinite(fetchedAt) &&
        fetchedAt <= Date.now() &&
        Date.now() - fetchedAt <= 6 * 60 * 60 * 1000 &&
        providerWeather.forecast.length >= 2;

      if (!usableWeather) {
        return {
          weather: null,
          weatherDiagnostic:
            providerWeather.syncError ||
            (providerWeather.isStale
              ? 'Weather cache is stale; external provider sync failed.'
              : 'Unverified weather source.'),
        };
      }

      const forecast = providerWeather.forecast;
      const next48Hours = forecast.slice(0, 2);
      return {
        weather: {
          source: providerWeather.source,
          dataOrigin: providerWeather.dataOrigin,
          isSimulated,
          fetchedAt: providerWeather.fetchedAt,
          rainfall48hMm: next48Hours.reduce((sum, day) => sum + day.rainMm, 0),
          rainProbabilityPct: Math.max(...next48Hours.map((day) => day.rainProbabilityPct)),
          currentTempC: providerWeather.current.tempC,
          humidityPct: providerWeather.current.humidityPct,
          windSpeedKmh: providerWeather.current.windSpeedKmh ?? null,
          et0MmDay: forecast[0].et0MmDay ?? null,
          forecast,
        },
        weatherDiagnostic: isSimulated
          ? providerWeather.syncError || 'Simulated coordinate-based agricultural weather active.'
          : null,
      };
    } catch (error: any) {
      return {
        weather: null,
        weatherDiagnostic: error?.message || 'Weather provider lookup failed.',
      };
    }
  }
}

export const weatherClient = new WeatherClient();

