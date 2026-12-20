/**
 * Sasyam AI - Third-Party Weather Providers (OpenWeatherMap & Tomorrow.io)
 * with robust simulated fallback for offline/development testing.
 */
import { CONFIG } from '../config';
import { NormalizedWeatherResponse, WeatherForecastDay } from './types';

export interface IWeatherProvider {
  name: string;
  fetchForecast(fieldId: string, lat: number, lon: number): Promise<NormalizedWeatherResponse>;
}

// 1. OpenWeatherMap Provider (Primary)
export class OpenWeatherMapProvider implements IWeatherProvider {
  name = 'openweathermap' as const;

  async fetchForecast(fieldId: string, lat: number, lon: number): Promise<NormalizedWeatherResponse> {
    const apiKey = CONFIG.OPENWEATHER_API_KEY;

    if (!apiKey) {
      throw new Error('OPENWEATHER_API_KEY is not configured');
    }

    try {
      // OpenWeather 5-day / 3-hour forecast API
      const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=metric&appid=${apiKey}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) {
        throw new Error(`OpenWeather API error: HTTP ${res.status}`);
      }
      const data = await res.json();

      // Aggregate 3-hour slices into daily forecasts
      const dailyMap = new Map<string, { temps: number[]; rain: number; popMax: number; conditions: string }>();

      for (const item of data.list) {
        const dateStr = item.dt_txt.split(' ')[0];
        const existing = dailyMap.get(dateStr) || { temps: [] as number[], rain: 0, popMax: 0, conditions: item.weather[0]?.main || 'Clear' };
        existing.temps.push(item.main.temp);
        const rainPart = item.rain ? item.rain['3h'] || 0 : 0;
        existing.rain += rainPart;
        existing.popMax = Math.max(existing.popMax, (item.pop || 0) * 100);
        dailyMap.set(dateStr, existing);
      }

      const forecast: WeatherForecastDay[] = Array.from(dailyMap.entries()).slice(0, 5).map(([date, val]) => {
        const avgTemp = val.temps.reduce((a, b) => a + b, 0) / val.temps.length;
        return {
          date,
          tempC: Math.round(avgTemp * 10) / 10,
          rainMm: Math.round(val.rain * 10) / 10,
          rainProbabilityPct: Math.round(val.popMax),
          conditions: val.conditions,
        };
      });

      const currentItem = data.list[0];
      return {
        fieldId,
        fetchedAt: new Date().toISOString(),
        current: {
          tempC: Math.round(currentItem.main.temp * 10) / 10,
          humidityPct: currentItem.main.humidity,
          windSpeedKmh: Math.round((currentItem.wind.speed * 3.6) * 10) / 10,
          conditions: currentItem.weather[0]?.description || 'Partly Cloudy',
        },
        forecast,
        source: 'openweathermap',
        isStale: false,
      };
    } catch (err: any) {
      console.warn(`[Weather] OpenWeatherMap failed for field ${fieldId}:`, err.message);
      throw err;
    }
  }
}

// 2. Tomorrow.io Provider (Secondary / Fallback)
export class TomorrowIoProvider implements IWeatherProvider {
  name = 'tomorrow_io' as const;

  async fetchForecast(fieldId: string, lat: number, lon: number): Promise<NormalizedWeatherResponse> {
    const apiKey = CONFIG.TOMORROW_API_KEY;

    if (!apiKey) {
      throw new Error('TOMORROW_API_KEY is not configured');
    }

    try {
      const url = `https://api.tomorrow.io/v4/weather/forecast?location=${lat},${lon}&timesteps=1d&apikey=${apiKey}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) {
        throw new Error(`Tomorrow.io API error: HTTP ${res.status}`);
      }
      const data = await res.json();

      const forecast: WeatherForecastDay[] = (data.timelines?.daily || []).slice(0, 5).map((d: any) => ({
        date: d.time.split('T')[0],
        tempC: Math.round(d.values.temperatureAvg * 10) / 10,
        rainMm: Math.round((d.values.precipitationAccumulation || 0) * 10) / 10,
        rainProbabilityPct: Math.round(d.values.precipitationProbability || 0),
        conditions: d.values.weatherCodeMax > 4000 ? 'Rain' : 'Clear',
      }));

      const today = data.timelines?.daily[0]?.values || {};
      return {
        fieldId,
        fetchedAt: new Date().toISOString(),
        current: {
          tempC: Math.round(today.temperatureAvg * 10) / 10,
          humidityPct: Math.round(today.humidityAvg || 60),
          windSpeedKmh: Math.round((today.windSpeedAvg || 10) * 10) / 10,
          conditions: today.weatherCodeMax > 4000 ? 'Showers' : 'Clear Sky',
        },
        forecast,
        source: 'tomorrow_io',
        isStale: false,
      };
    } catch (err: any) {
      console.warn(`[Weather] Tomorrow.io failed for field ${fieldId}:`, err.message);
      throw err;
    }
  }
}

export class OpenMeteoProvider implements IWeatherProvider {
  name = 'open_meteo' as const;

  async fetchForecast(fieldId: string, lat: number, lon: number): Promise<NormalizedWeatherResponse> {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      current: 'temperature_2m,relative_humidity_2m,wind_speed_10m',
      hourly: 'temperature_2m,relative_humidity_2m,precipitation_probability,precipitation,wind_speed_10m,et0_fao_evapotranspiration,direct_radiation',
      daily: 'temperature_2m_mean,temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max,et0_fao_evapotranspiration',
      forecast_days: '7',
      timezone: 'auto',
      wind_speed_unit: 'kmh',
    }).toString();

    const response = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!response.ok) {
      throw new Error(`Open-Meteo API error: HTTP ${response.status}`);
    }

    const data = await response.json();
    const daily = data.daily;
    if (
      !daily ||
      !Array.isArray(daily.time) ||
      daily.time.length < 7 ||
      !Array.isArray(daily.precipitation_sum) ||
      !Array.isArray(daily.precipitation_probability_max)
    ) {
      throw new Error('Open-Meteo returned an incomplete seven-day forecast');
    }

    const hourlyByDate = new Map<string, any[]>();
    const hourly = data.hourly;
    if (hourly && Array.isArray(hourly.time)) {
      for (let i = 0; i < hourly.time.length; i++) {
        const ts = String(hourly.time[i] || '');
        const dayKey = ts.slice(0, 10);
        if (!dayKey) continue;
        const bucket = hourlyByDate.get(dayKey) || [];
        bucket.push({
          time: ts,
          temp_c: Number.isFinite(Number(hourly.temperature_2m?.[i])) ? Number(hourly.temperature_2m[i]) : undefined,
          humidity_pct: Number.isFinite(Number(hourly.relative_humidity_2m?.[i])) ? Number(hourly.relative_humidity_2m[i]) : undefined,
          wind_speed_kmh: Number.isFinite(Number(hourly.wind_speed_10m?.[i])) ? Number(hourly.wind_speed_10m[i]) : undefined,
          rain_mm: Number.isFinite(Number(hourly.precipitation?.[i])) ? Number(hourly.precipitation[i]) : undefined,
          rain_probability_pct: Number.isFinite(Number(hourly.precipitation_probability?.[i])) ? Number(hourly.precipitation_probability[i]) : undefined,
          et0_mm: Number.isFinite(Number(hourly.et0_fao_evapotranspiration?.[i])) ? Number(hourly.et0_fao_evapotranspiration[i]) : undefined,
          solar_radiation_wm2: Number.isFinite(Number(hourly.direct_radiation?.[i])) ? Number(hourly.direct_radiation[i]) : undefined,
        });
        hourlyByDate.set(dayKey, bucket);
      }
    }

    const forecast = daily.time.map((date: string, index: number) => ({
      date,
      tempC: Number(daily.temperature_2m_mean?.[index]),
      minTempC: Number(daily.temperature_2m_min?.[index]),
      maxTempC: Number(daily.temperature_2m_max?.[index]),
      rainMm: Number(daily.precipitation_sum[index]),
      rainProbabilityPct: Number(daily.precipitation_probability_max[index]),
      et0MmDay: Number(daily.et0_fao_evapotranspiration?.[index]),
      ...(hourlyByDate.has(date) ? { hourly: hourlyByDate.get(date) } : {}),
    }));
    const current = {
      tempC: Number(data.current?.temperature_2m),
      humidityPct: Number(data.current?.relative_humidity_2m),
      windSpeedKmh: Number(data.current?.wind_speed_10m),
      conditions: 'Current conditions from Open-Meteo',
    };
    if (
      !Number.isFinite(current.tempC) ||
      !Number.isFinite(current.humidityPct) ||
      !Number.isFinite(current.windSpeedKmh) ||
      forecast.some((day: WeatherForecastDay) =>
        !Number.isFinite(day.tempC) ||
        !Number.isFinite(day.rainMm) ||
        !Number.isFinite(day.rainProbabilityPct) ||
        !Number.isFinite(day.et0MmDay)
      )
    ) {
      throw new Error('Open-Meteo returned invalid current conditions or forecast values');
    }

    return {
      fieldId,
      fetchedAt: new Date().toISOString(),
      current,
      forecast,
      source: 'open_meteo',
      isStale: false,
    };
  }
}

/**
 * Realistic agricultural microclimate simulator based on geolocation.
 * Used for offline dev, unit tests, and seamless demonstration.
 */
export function generateSimulatedWeather(
  fieldId: string,
  lat: number,
  lon: number,
  source: 'openweathermap' | 'tomorrow_io' | 'open_meteo' | 'simulated_provider' = 'simulated_provider'
): NormalizedWeatherResponse {
  const now = new Date();
  const seed = (Math.sin(lat * 10 + lon * 5) + 1) / 2; // 0 to 1 based on coords

  // Seasonal/geographic baseline temp for India agricultural belts
  const baseTemp = 26.0 + seed * 6.0;
  const currentHumidity = Math.round(50 + seed * 25);

  const forecast: WeatherForecastDay[] = [];
  // 5-day forecast
  for (let i = 0; i < 5; i++) {
    const d = new Date(now.getTime() + i * 24 * 60 * 60 * 1000);
    const dateStr = d.toISOString().split('T')[0];

    // Day 2 has an incoming rain front to demonstrate Rain-Skip
    let rainMm = 0;
    let rainPop = 10;
    let conditions = 'Partly Cloudy';

    if (i === 1) {
      rainMm = Math.round((6.5 + seed * 12.0) * 10) / 10;
      rainPop = 75;
      conditions = 'Thunderstorms';
    } else if (i === 2) {
      rainMm = Math.round((2.0 + seed * 4.0) * 10) / 10;
      rainPop = 40;
      conditions = 'Scattered Showers';
    } else {
      rainMm = 0;
      rainPop = 15;
      conditions = 'Sunny';
    }

    forecast.push({
      date: dateStr,
      tempC: Math.round((baseTemp + Math.sin(i) * 2.0) * 10) / 10,
      rainMm,
      rainProbabilityPct: rainPop,
      conditions,
    });
  }

  return {
    fieldId,
    fetchedAt: new Date().toISOString(),
    current: {
      tempC: Math.round(baseTemp * 10) / 10,
      humidityPct: currentHumidity,
      windSpeedKmh: 14.2,
      conditions: 'Partly Cloudy',
    },
    forecast,
    source,
    isStale: false,
  };
}

