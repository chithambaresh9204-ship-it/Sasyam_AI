/**
 * Sasyam AI - MQTT Ingestion & Virtual Node Publisher
 * Implements topic structure sasyam/{fieldId}/{sensorId}/telemetry, /status, /battery
 */
import { ingestionQueue } from '../pipeline/queue';
import { db } from '../db';
import { authenticateIngestionItem } from '../pipeline/device-auth';

export interface MqttPacket {
  topic: string;
  payload: any;
  receivedAt: string;
}

export class MqttManager {
  /**
   * Dispatches incoming MQTT message received from a broker or field gateway.
   */
  public async handleIncomingMessage(
    topic: string,
    messageBuffer: Buffer | string,
    dataOrigin: 'LIVE_INGEST' | 'DEMO_SIMULATED' = 'LIVE_INGEST'
  ): Promise<any> {
    const rawStr = typeof messageBuffer === 'string' ? messageBuffer : messageBuffer.toString('utf-8');
    let parsedPayload: any;

    try {
      parsedPayload = JSON.parse(rawStr);
    } catch {
      parsedPayload = { rawText: rawStr };
    }

    // Parse topic: sasyam/{fieldId}/{sensorId}/{subtopic}
    const parts = topic.split('/');
    if (parts.length < 4 || parts[0] !== 'sasyam') {
      console.warn(`[MQTT] Ignored message on non-compliant topic: ${topic}`);
      return;
    }

    const fieldId = parts[1];
    const sensorId = parts[2];
    const subtopic = parts[3];

    // Enforce topic consistency in payload
    if (typeof parsedPayload === 'object' && parsedPayload !== null) {
      if (!parsedPayload.fieldId) parsedPayload.fieldId = fieldId;
      if (!parsedPayload.sensorId) parsedPayload.sensorId = sensorId;
      if (!parsedPayload.timestamp) parsedPayload.timestamp = new Date().toISOString();
    }

    if (subtopic === 'telemetry') {
      return ingestionQueue.enqueue(parsedPayload, 'mqtt', dataOrigin);
    } else if (subtopic === 'battery' || subtopic === 'status') {
      // Simulator-only subtopics: refuse unauthenticated non-simulated updates
      if (dataOrigin !== 'DEMO_SIMULATED') {
        const auth = await authenticateIngestionItem({
          sensorId: sensorId.toUpperCase(),
          fieldId,
          deviceToken: parsedPayload?.deviceToken ?? parsedPayload?.device_token,
        });
        if (!auth.authenticated) {
          console.warn(`[MQTT] Rejected unauthenticated ${subtopic} packet for ${sensorId}: ${auth.reasonCode}`);
          return { rejected: true, code: auth.reasonCode };
        }
      }
      if (subtopic === 'battery') {
        const batteryPct = typeof parsedPayload.batteryPct === 'number' ? parsedPayload.batteryPct : 100;
        await db.run('UPDATE sensors SET battery_pct = ? WHERE id = ?', [batteryPct, sensorId.toUpperCase()]);
      } else {
        const status = parsedPayload.status || 'ONLINE';
        await db.run('UPDATE sensors SET status = ? WHERE id = ?', [status, sensorId.toUpperCase()]);
      }
    }
  }

  /**
   * Simulates a live MQTT telemetry publish from a deployed field node.
   */
  public async publishSimulatedTelemetry(fieldId: string, sensorId: string): Promise<any> {
    const lastReading = await db.get<{
      soil_moisture_pct: number;
      soil_temp_c: number;
      battery_pct: number;
    }>('SELECT soil_moisture_pct, soil_temp_c, battery_pct FROM current_reading WHERE sensor_id = ?', [
      sensorId.toUpperCase(),
    ]);

    // Natural minor fluctuation
    let moisture = lastReading ? lastReading.soil_moisture_pct - 0.05 : 26.5;
    if (moisture < 15.0) moisture = 32.0; // Simulated irrigation cycle
    moisture = Math.round(moisture * 10) / 10;

    const temp = lastReading ? Math.round((lastReading.soil_temp_c + (Math.random() * 0.4 - 0.2)) * 10) / 10 : 25.0;
    const battery = lastReading ? Math.max(10, Math.round((lastReading.battery_pct - 0.02) * 10) / 10) : 85;

    const payload = {
      sensorId: sensorId.toUpperCase(),
      fieldId,
      timestamp: new Date().toISOString(),
      soilMoisturePct: moisture,
      soilTempC: temp,
      batteryPct: battery,
    };

    const topic = `sasyam/${fieldId}/${sensorId}/telemetry`;
    return this.handleIncomingMessage(topic, JSON.stringify(payload), 'DEMO_SIMULATED');
  }
}

export const mqttManager = new MqttManager();

