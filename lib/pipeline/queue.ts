/**
 * Sasyam AI - Asynchronous Ingestion Queue & Worker Manager
 */
import { validateTelemetryPayload } from './validator';
import { calculateSensorHealth, parseConsistentTimestamp } from './normalizer';
import { db } from '../db';
import { evaluateTelemetryAlerts } from '../notifications/alert-engine';

function sanitizeRawPayload(payload: any): string {
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return JSON.stringify(payload);
  const copy = { ...payload };
  if ('deviceToken' in copy) copy.deviceToken = '[REDACTED]';
  if ('device_token' in copy) copy.device_token = '[REDACTED]';
  return JSON.stringify(copy);
}

export interface IngestionTask {
  ticketId: string;
  source: 'mqtt' | 'rest' | 'batch';
  dataOrigin: 'LIVE_INGEST' | 'DEMO_SIMULATED';
  payload: any;
  receivedAt: string;
  retryCount: number;
}

class IngestionQueueManager {
  private queue: IngestionTask[] = [];
  private isProcessing = false;
  private processedCount = 0;
  private acceptedCount = 0;
  private rejectedCount = 0;
  private flaggedCount = 0;

  public enqueue(
    payload: any,
    source: 'mqtt' | 'rest' | 'batch' = 'rest',
    dataOrigin: IngestionTask['dataOrigin'] = 'LIVE_INGEST'
  ): {
    ticketId: string;
    status: string;
    queueLength: number;
    receivedAt: string;
    dataOrigin: IngestionTask['dataOrigin'];
  } {
    const ticketId = `tkt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const receivedAt = new Date().toISOString();

    const task: IngestionTask = {
      ticketId,
      source,
      dataOrigin,
      payload,
      receivedAt,
      retryCount: 0,
    };

    this.queue.push(task);
    this.scheduleProcessing();

    return {
      ticketId,
      status: 'QUEUED',
      queueLength: this.queue.length,
      receivedAt,
      dataOrigin,
    };
  }

  public getStats() {
    return {
      queueLength: this.queue.length,
      isProcessing: this.isProcessing,
      processedCount: this.processedCount,
      acceptedCount: this.acceptedCount,
      rejectedCount: this.rejectedCount,
      flaggedCount: this.flaggedCount,
    };
  }

  private scheduleProcessing() {
    if (this.isProcessing) return;
    this.isProcessing = true;
    setTimeout(() => this.processNextBatch(), 5);
  }

  private async processNextBatch() {
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      if (!task) break;

      try {
        await this.processTask(task);
        this.processedCount++;
      } catch (err: any) {
        console.error('[IngestionQueue] Unhandled error processing task:', err);
        task.retryCount++;
        if (task.retryCount > 2) {
          // Route to Dead Letter Queue (Section 2.5)
          await db.run(
            `INSERT INTO dead_letter_queue (timestamp, source, raw_payload, error_code, error_detail, retry_count, resolved, created_at)
             VALUES (datetime('now'), ?, ?, 'WORKER_CRASH', ?, ?, 0, datetime('now'))`,
            [task.source, sanitizeRawPayload(task.payload), err.message || 'Fatal worker exception', task.retryCount]
          );
        } else {
          // Requeue for retry
          this.queue.push(task);
        }
      }
    }
    this.isProcessing = false;
  }

  public async processTask(task: IngestionTask): Promise<void> {
    const { source, dataOrigin, payload } = task;
    const rawJson = sanitizeRawPayload(payload);

    // 1. Validate payload (fail-closed device auth unless explicitly DEMO_SIMULATED)
    const validation = await validateTelemetryPayload(payload, source, { dataOrigin });

    const sensorId = (payload?.sensorId || payload?.sensor_id || 'UNKNOWN').toString().trim().toUpperCase();
    const fieldId = (payload?.fieldId || payload?.field_id || 'UNKNOWN').toString().trim();
    const parsedPacketTs = parseConsistentTimestamp(payload?.timestamp ?? payload?.recordedAt ?? payload?.ts);
    const packetTimestamp = parsedPacketTs ? parsedPacketTs.toISOString() : new Date().toISOString();

    if (!validation.isValid) {
      this.rejectedCount++;
      // Log rejection in Ingestion Audit Log (Section 2.4 Stage 6)
      await db.run(
        `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload, created_at)
         VALUES (?, ?, ?, ?, 'REJECTED', ?, ?, ?, datetime('now'))`,
        [packetTimestamp, source, sensorId, fieldId, validation.reasonCode, validation.reasonDetail, rawJson]
      );

      // Route repeated or critical bounds/schema errors to dead-letter queue
      if (
        validation.reasonCode === 'SCHEMA_ERROR' ||
        validation.reasonCode === 'INVALID_TIMESTAMP' ||
        validation.reasonCode === 'BOUNDS_EXCEEDED'
      ) {
        await db.run(
          `INSERT INTO dead_letter_queue (timestamp, source, raw_payload, error_code, error_detail, retry_count, resolved, created_at)
           VALUES (?, ?, ?, ?, ?, 1, 0, datetime('now'))`,
          [packetTimestamp, source, rawJson, validation.reasonCode, validation.reasonDetail]
        );
      }
      return;
    }

    const normalized = validation.normalizedPayload!;
    const status = validation.isFlagged ? 'FLAGGED' : 'ACCEPTED';
    if (validation.isFlagged) {
      this.flaggedCount++;
    } else {
      this.acceptedCount++;
    }

    // 2. Dual Write-Through:
    // Write 1: Update current_reading snapshot only if reading is >= existing snapshot timestamp
    const health = calculateSensorHealth(normalized.timestamp, normalized.reportingIntervalMin);
    const existingSnapshot = await db.get<{ timestamp: string }>(
      'SELECT timestamp FROM current_reading WHERE sensor_id = ?',
      [normalized.sensorId]
    );
    const existingSnapshotTime = existingSnapshot ? parseConsistentTimestamp(existingSnapshot.timestamp) : null;
    const incomingTime = parseConsistentTimestamp(normalized.timestamp)!;
    const shouldUpdateSnapshot =
      !existingSnapshotTime || incomingTime.getTime() >= existingSnapshotTime.getTime();

    if (shouldUpdateSnapshot) {
      const dataSource = dataOrigin === 'LIVE_INGEST' ? 'HARDWARE' : 'SIMULATED';
      const validationStatus =
        dataOrigin === 'LIVE_INGEST' ? 'HARDWARE_VERIFIED' : 'SIMULATED_VALID';
      await db.run(
        `INSERT INTO current_reading 
         (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, battery_voltage, pump_state, age_minutes, is_stale, status, data_origin, data_source, validation_status, simulation_status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(sensor_id) DO UPDATE SET
           field_id = excluded.field_id,
           timestamp = excluded.timestamp,
           soil_moisture_pct = excluded.soil_moisture_pct,
           soil_temp_c = excluded.soil_temp_c,
           battery_pct = excluded.battery_pct,
           battery_voltage = excluded.battery_voltage,
           pump_state = excluded.pump_state,
           age_minutes = excluded.age_minutes,
           is_stale = excluded.is_stale,
           status = excluded.status,
           data_origin = excluded.data_origin,
           data_source = excluded.data_source,
           validation_status = excluded.validation_status,
           simulation_status = excluded.simulation_status,
           updated_at = datetime('now')`,
        [
          normalized.sensorId,
          normalized.fieldId,
          normalized.timestamp,
          normalized.soilMoisturePct,
          normalized.soilTempC,
          normalized.batteryPct,
          normalized.batteryVoltage,
          normalized.pumpState || 'OFF',
          health.ageMinutes,
          db.toBool(health.isStale),
          health.status,
          dataOrigin,
          dataSource,
          validationStatus,
          dataOrigin === 'LIVE_INGEST' ? 'HARDWARE' : 'ACTIVE',
        ]
      );

      if (dataOrigin === 'LIVE_INGEST') {
        await db.run(
          `UPDATE sensors SET
             last_seen = ?,
             battery_pct = COALESCE(?, battery_pct),
             status = ?,
             data_source = 'HARDWARE'
           WHERE id = ?`,
          [
            normalized.timestamp,
            normalized.batteryPct,
            health.status === 'FRESH' ? 'ONLINE' : health.status,
            normalized.sensorId,
          ]
        );
      }
    }

    // Write 2: Append full history to TimescaleDB / Time-series store
    const historyDataSource = dataOrigin === 'LIVE_INGEST' ? 'HARDWARE' : 'SIMULATED';
    const historyValidationStatus =
      dataOrigin === 'LIVE_INGEST' ? 'HARDWARE_VERIFIED' : 'SIMULATED_VALID';
    await db.run(
      `INSERT INTO telemetry_history 
       (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, battery_voltage, pump_state, is_interpolated, flagged_anomaly, anomaly_reason, data_origin, data_source, validation_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [
        normalized.sensorId,
        normalized.fieldId,
        normalized.timestamp,
        normalized.soilMoisturePct,
        normalized.soilTempC,
        normalized.batteryPct,
        normalized.batteryVoltage,
        normalized.pumpState || 'OFF',
        db.toBool(false),
        db.toBool(validation.isFlagged),
        validation.isFlagged ? validation.reasonDetail : null,
        dataOrigin,
        historyDataSource,
        historyValidationStatus,
      ]
    );

    // 3. Event Log: Append to Ingestion Audit Log (backing store for dashboard live terminal event stream)
    const ingestInsert = await db.run(
      `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [
        normalized.timestamp,
        source,
        normalized.sensorId,
        normalized.fieldId,
        status,
        dataOrigin === 'DEMO_SIMULATED' && !validation.isFlagged
          ? 'DEMO_SIMULATED'
          : validation.reasonCode,
        validation.reasonDetail,
        rawJson,
      ]
    );

    if (status === 'ACCEPTED' && dataOrigin === 'LIVE_INGEST') {
      try {
        await evaluateTelemetryAlerts({
          fieldId: normalized.fieldId,
          sensorId: normalized.sensorId,
          soilMoisturePct: normalized.soilMoisturePct,
          timestamp: normalized.timestamp,
          status,
          dataOrigin,
          ingestionEventId: ingestInsert.lastID > 0 ? ingestInsert.lastID : null,
        });
      } catch (alertErr) {
        console.error('[AlertEngine] Non-fatal telemetry alert evaluation error:', alertErr);
      }
    }
  }
}

// Global singleton instance
declare global {
  // eslint-disable-next-line no-var
  var __sasyam_ingestion_queue__: IngestionQueueManager | undefined;
}

export const ingestionQueue =
  global.__sasyam_ingestion_queue__ || new IngestionQueueManager();

if (process.env.NODE_ENV !== 'production') {
  global.__sasyam_ingestion_queue__ = ingestionQueue;
}

