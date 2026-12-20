import { NextResponse } from 'next/server';

export async function GET() {
  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'Smart Irrigation API',
      version: '1.0.0',
      description: 'Backend for Smart Irrigation System',
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Local Next.js Development Server',
      },
    ],
    components: {
      securitySchemes: {
        OAuth2PasswordBearer: {
          type: 'oauth2',
          flows: {
            password: {
              tokenUrl: '/api/auth/login',
              scopes: {},
            },
          },
        },
      },
      schemas: {
        FarmerRegister: {
          type: 'object',
          required: ['username', 'phone', 'email', 'password', 'name'],
          properties: {
            username: { type: 'string', example: 'farmer_sethu' },
            phone: { type: 'string', example: '+919876543210' },
            email: { type: 'string', example: 'sethu@sasyam.ai' },
            password: { type: 'string', example: 'SecureFarm123!' },
            name: { type: 'string', example: 'Sethu Raman' },
          },
        },
        FarmerLogin: {
          type: 'object',
          required: ['usernameOrPhone', 'password'],
          properties: {
            usernameOrPhone: { type: 'string', example: 'farmer_sethu' },
            password: { type: 'string', example: 'SecureFarm123!' },
          },
        },
        FieldCreate: {
          type: 'object',
          required: ['name', 'cropType', 'cropStage', 'soilType', 'areaAcres', 'sensorId'],
          properties: {
            name: { type: 'string', example: 'Plot Alpha' },
            cropType: { type: 'string', example: 'Sugarcane' },
            cropStage: { type: 'string', example: 'Mid-season' },
            soilType: { type: 'string', example: 'Black Soil' },
            areaAcres: { type: 'number', example: 10.0 },
            sensorId: { type: 'string', example: 'SNS-F1-001' },
            latitude: { type: 'number', example: 16.8524 },
            longitude: { type: 'number', example: 74.5815 },
          },
        },
        SensorReading: {
          type: 'object',
          required: ['sensorId', 'fieldId', 'timestamp', 'soilMoisturePct'],
          properties: {
            sensorId: { type: 'string', example: 'SNS-F1-001' },
            fieldId: { type: 'string', example: 'field_01' },
            timestamp: { type: 'string', format: 'date-time', example: '2026-11-15T09:00:00Z' },
            soilMoisturePct: { type: 'number', example: 28.4 },
            soilTempC: { type: 'number', example: 25.6 },
            batteryPct: { type: 'number', example: 92.0 },
            pumpState: { type: 'string', enum: ['ON', 'OFF'], example: 'OFF' },
          },
        },
      },
    },
    paths: {
      '/': {
        get: {
          summary: 'Home',
          description: 'Root service landing & verification',
          tags: ['default'],
          responses: {
            '200': {
              description: 'Successful Response',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/health': {
        get: {
          summary: 'Health Check',
          description: 'Service uptime and operational status',
          tags: ['default'],
          responses: {
            '200': {
              description: 'Service is healthy',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/db-check': {
        get: {
          summary: 'Check Database',
          description: 'Verifies PostgreSQL database connection pool and table integrity',
          tags: ['default'],
          responses: {
            '200': {
              description: 'Database is reachable',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/auth/register': {
        post: {
          summary: 'Register Farmer',
          description: 'Creates a new farmer account with +91 phone formatting and secure bcrypt hashing',
          tags: ['default'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/FarmerRegister' },
              },
            },
          },
          responses: {
            '201': { description: 'Farmer registered successfully' },
            '400': { description: 'Validation error' },
          },
        },
      },
      '/auth/login': {
        post: {
          summary: 'Login Farmer',
          description: 'Authenticates farmer by username or 10-digit mobile phone',
          tags: ['default'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/FarmerLogin' },
              },
            },
          },
          responses: {
            '200': { description: 'Session token issued' },
            '401': { description: 'Invalid credentials' },
          },
        },
      },
      '/auth/me': {
        get: {
          summary: 'Get Profile',
          description: 'Retrieves profile of currently authenticated farmer',
          tags: ['default'],
          security: [{ OAuth2PasswordBearer: [] }],
          responses: {
            '200': { description: 'Current farmer profile' },
            '401': { description: 'Unauthorized' },
          },
        },
      },
      '/fields': {
        get: {
          summary: 'Get Fields',
          description: 'Returns all agricultural plots registered under the farmer',
          tags: ['default'],
          security: [{ OAuth2PasswordBearer: [] }],
          responses: {
            '200': { description: 'List of fields' },
          },
        },
        post: {
          summary: 'Register Field',
          description: 'Registers a new field plot and binds the sensor hardware node',
          tags: ['default'],
          security: [{ OAuth2PasswordBearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/FieldCreate' },
              },
            },
          },
          responses: {
            '201': { description: 'Field created successfully' },
          },
        },
      },
      '/api/ingest/telemetry': {
        post: {
          summary: 'Ingest Telemetry',
          description: 'REST endpoint for high-frequency IoT sensor packets with physical range and spike validation',
          tags: ['default'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SensorReading' },
              },
            },
          },
          responses: {
            '202': { description: 'Packet validated & queued for write-through' },
            '422': { description: 'Physical bounds exceeded or malformed' },
          },
        },
      },
      '/weather/forecast': {
        get: {
          summary: 'Weather Forecast & Rain-Skip',
          description: 'Integrates meteorological forecast (Open-Meteo / Tomorrow.io) and computes automated rain-skip advice',
          tags: ['default'],
          parameters: [
            {
              name: 'fieldId',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'field_01' },
            },
          ],
          responses: {
            '200': { description: 'Forecast & rain-skip decision' },
          },
        },
      },
    },
  };

  return NextResponse.json(spec, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': 'application/json',
    },
  });
}

