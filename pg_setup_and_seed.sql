-- ====================================================================
-- Smart Irrigation Database Setup & Seed Script
-- Target: PostgreSQL 18 (smart_irrigation database)
-- ====================================================================

-- 1. Create fields table
CREATE TABLE IF NOT EXISTS fields (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    crop_type VARCHAR(100) NOT NULL,
    soil_type VARCHAR(100) NOT NULL,
    area_acres DOUBLE PRECISION NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. Create sensor_readings table (matching reference Image 2)
CREATE TABLE IF NOT EXISTS sensor_readings (
    id SERIAL PRIMARY KEY,
    field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
    sensor_id VARCHAR(100) NOT NULL,
    moisture_percent DOUBLE PRECISION NOT NULL,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Seed fields table
INSERT INTO fields (id, name, crop_type, soil_type, area_acres)
VALUES
    ('field_01', 'Plot North', 'Sugarcane', 'Black Soil', 12.0),
    ('field_02', 'Plot Alpha', 'Sugarcane', 'Black Soil', 10.0),
    ('field_03', 'Plot Beta', 'Cotton', 'Clay Loam', 8.5)
ON CONFLICT (id) DO NOTHING;

-- 4. Seed sensor_readings matching reference Image 2
INSERT INTO sensor_readings (id, field_id, sensor_id, moisture_percent, recorded_at)
VALUES
    (1, 'field_02', '12d', 54.0, '2026-11-14 20:49:18.745007+05:30'),
    (2, 'field_03', '13x', 89.0, '2026-11-14 21:34:05.685005+05:30'),
    (3, 'field_02', '12d', 28.4, '2026-11-15 08:30:00.000000+05:30')
ON CONFLICT (id) DO UPDATE SET
    moisture_percent = EXCLUDED.moisture_percent,
    recorded_at = EXCLUDED.recorded_at;

-- Reset sequence to prevent collision
SELECT setval('sensor_readings_id_seq', (SELECT MAX(id) FROM sensor_readings));

-- Verification queries:
-- select tablename from pg_tables where schemaname = 'public';
-- select * from sensor_readings;
-- select * from fields;

