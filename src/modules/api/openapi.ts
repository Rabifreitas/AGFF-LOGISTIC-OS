import { ShipmentStatus } from "@prisma/client";
import { API_SCOPES } from "@/modules/iam/permissions";
import { TRACKING_CODES } from "@/modules/trk/tracking-codes";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const errorResponses = {
  "401": {
    description: "Missing, invalid, expired or revoked API key",
    content: { "application/json": { schema: ref("Error") } },
  },
  "403": {
    description: "The API key lacks the required scope",
    content: { "application/json": { schema: ref("Error") } },
  },
  "404": { description: "Not found in this organization", content: { "application/json": { schema: ref("Error") } } },
};
const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };

/** Contrato OpenAPI 3.1 da API v1 (servido em /api/v1/openapi.json). */
export function openApiDocument(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "MOBI LOG OS API",
      version: "1.0.0",
      description:
        "Organization-scoped REST API. Authenticate with an API key created in Organização → API: `Authorization: Bearer mlk_…`. " +
        "Every key belongs to one organization and only sees that organization's data. Scopes: " +
        API_SCOPES.join(", ") +
        ".",
    },
    servers: [{ url: `${serverUrl}/api/v1` }],
    security: [{ apiKey: [] }],
    paths: {
      "/shipments": {
        get: {
          summary: "List shipments",
          description: "Scope: tms.shipments.read. Newest first, at most 200.",
          parameters: [
            { name: "status", in: "query", schema: { type: "string", enum: Object.values(ShipmentStatus) } },
            { name: "q", in: "query", description: "Reference contains", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Shipments",
              content: {
                "application/json": {
                  schema: { type: "object", properties: { data: { type: "array", items: ref("Shipment") } } },
                },
              },
            },
            ...errorResponses,
          },
        },
      },
      "/shipments/{id}": {
        get: {
          summary: "Get a shipment with its stops",
          description: "Scope: tms.shipments.read.",
          parameters: [idParam],
          responses: {
            "200": {
              description: "Shipment",
              content: {
                "application/json": { schema: { type: "object", properties: { data: ref("ShipmentDetail") } } },
              },
            },
            ...errorResponses,
          },
        },
      },
      "/shipments/{id}/tracking-events": {
        get: {
          summary: "List tracking events of a shipment",
          description: "Scope: trk.events.read.",
          parameters: [idParam],
          responses: {
            "200": {
              description: "Tracking events, newest first",
              content: {
                "application/json": {
                  schema: { type: "object", properties: { data: { type: "array", items: ref("TrackingEvent") } } },
                },
              },
            },
            ...errorResponses,
          },
        },
        post: {
          summary: "Record a tracking event",
          description:
            "Scope: trk.events.create. Events that imply a status change (e.g. PICKED_UP, DELIVERED) move the shipment " +
            "through its state machine; invalid jumps return 409. Send an `Idempotency-Key` header to retry safely: " +
            "a repeated request returns the stored response with `Idempotent-Replayed: true`.",
          parameters: [
            idParam,
            { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 200 } },
          ],
          requestBody: { required: true, content: { "application/json": { schema: ref("TrackingEventInput") } } },
          responses: {
            "201": {
              description: "Recorded",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: {
                        allOf: [
                          ref("TrackingEvent"),
                          { type: "object", properties: { shipmentStatus: { type: "string" } } },
                        ],
                      },
                    },
                  },
                },
              },
            },
            "409": {
              description: "Invalid state, or same Idempotency-Key still in progress",
              content: { "application/json": { schema: ref("Error") } },
            },
            "422": {
              description: "Validation error, or Idempotency-Key reused with a different body",
              content: { "application/json": { schema: ref("Error") } },
            },
            ...errorResponses,
          },
        },
      },
      "/telemetry/positions": {
        post: {
          summary: "Send device positions (batch)",
          description:
            "Authenticated with the device key shown when the device is registered in Telemetria " +
            "(`Authorization: Bearer mld_…`), not with an API key. Send up to 500 positions; devices that were offline " +
            "can resend what they stored. Positions with a `messageId` already received are ignored; without one, " +
            "the id is derived from time and coordinates. Positions older than the last one received are kept in the " +
            "history but do not trigger geofence or speed alerts. More than 5 min in the future or 30 days old: rejected.",
          security: [{ deviceKey: [] }],
          requestBody: { required: true, content: { "application/json": { schema: ref("PositionBatch") } } },
          responses: {
            "202": {
              description: "Batch processed",
              content: {
                "application/json": { schema: { type: "object", properties: { data: ref("PositionBatchResult") } } },
              },
            },
            "401": {
              description: "Missing, invalid or revoked device key",
              content: { "application/json": { schema: ref("Error") } },
            },
            "422": { description: "Invalid batch", content: { "application/json": { schema: ref("Error") } } },
          },
        },
      },
      "/events": {
        get: {
          summary: "Organization event feed (transactional outbox)",
          description:
            "Scope: integrations.events.read. Versioned domain events in commit order. Poll with `after=<nextCursor>`. " +
            "Types: shipment.created, shipment.status_changed, tracking.event_recorded.",
          parameters: [
            {
              name: "after",
              in: "query",
              description: "Return events with sequence greater than this",
              schema: { type: "string" },
            },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: {
            "200": {
              description: "Events",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: { type: "array", items: ref("Event") },
                      nextCursor: { type: ["string", "null"] },
                    },
                  },
                },
              },
            },
            ...errorResponses,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", bearerFormat: "mlk_<prefix>_<secret>" },
        deviceKey: { type: "http", scheme: "bearer", bearerFormat: "mld_<prefix>_<secret>" },
      },
      schemas: {
        PositionBatch: {
          type: "object",
          required: ["positions"],
          properties: {
            positions: {
              type: "array",
              minItems: 1,
              maxItems: 500,
              items: {
                type: "object",
                required: ["recordedAt", "lat", "lng"],
                properties: {
                  messageId: { type: "string", maxLength: 100 },
                  recordedAt: { type: "string", format: "date-time" },
                  lat: { type: "number", minimum: -90, maximum: 90 },
                  lng: { type: "number", minimum: -180, maximum: 180 },
                  speedKmh: { type: "number", minimum: 0 },
                  headingDeg: { type: "integer", minimum: 0, maximum: 359 },
                  accuracyM: { type: "number", minimum: 0 },
                },
              },
            },
          },
        },
        PositionBatchResult: {
          type: "object",
          properties: {
            accepted: { type: "integer" },
            duplicates: { type: "integer" },
            rejected: { type: "integer" },
            geofencesEntered: { type: "integer" },
            geofencesExited: { type: "integer" },
            alertsRaised: { type: "integer" },
          },
        },
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
            },
          },
        },
        PartyRef: { type: ["object", "null"], properties: { id: { type: "string" }, name: { type: "string" } } },
        Shipment: {
          type: "object",
          properties: {
            id: { type: "string" },
            reference: { type: "string" },
            status: { type: "string", enum: Object.values(ShipmentStatus) },
            mode: { type: "string" },
            plannedPickupAt: { type: ["string", "null"], format: "date-time" },
            plannedDeliveryAt: { type: ["string", "null"], format: "date-time" },
            carrier: ref("PartyRef"),
            customer: ref("PartyRef"),
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        ShipmentDetail: {
          allOf: [
            ref("Shipment"),
            {
              type: "object",
              properties: {
                stops: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      sequence: { type: "integer" },
                      type: { type: "string" },
                      name: { type: ["string", "null"] },
                      address: { type: "string" },
                      city: { type: ["string", "null"] },
                      country: { type: "string" },
                      plannedAt: { type: ["string", "null"], format: "date-time" },
                      arrivedAt: { type: ["string", "null"], format: "date-time" },
                      departedAt: { type: ["string", "null"], format: "date-time" },
                    },
                  },
                },
              },
            },
          ],
        },
        TrackingEvent: {
          type: "object",
          properties: {
            id: { type: "string" },
            code: { type: "string", enum: [...TRACKING_CODES] },
            description: { type: ["string", "null"] },
            latitude: { type: ["number", "null"] },
            longitude: { type: ["number", "null"] },
            occurredAt: { type: "string", format: "date-time", description: "When it happened (event time)" },
            receivedAt: { type: "string", format: "date-time", description: "When the platform received it" },
            source: { type: "string", enum: ["MANUAL", "API", "SYSTEM", "DRIVER_APP", "SHIPPER"] },
          },
        },
        TrackingEventInput: {
          type: "object",
          required: ["code"],
          additionalProperties: false,
          properties: {
            code: { type: "string", enum: [...TRACKING_CODES] },
            description: { type: "string", maxLength: 1000 },
            occurredAt: { type: "string", format: "date-time", description: "ISO 8601 with timezone; default now" },
            latitude: { type: "number", minimum: -90, maximum: 90 },
            longitude: { type: "number", minimum: -180, maximum: 180 },
          },
        },
        Event: {
          type: "object",
          required: [
            "id",
            "sequence",
            "type",
            "schemaVersion",
            "occurredAt",
            "receivedAt",
            "source",
            "resource",
            "data",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            sequence: { type: "string", description: "Monotonic cursor (bigint as string)" },
            type: { type: "string" },
            schemaVersion: { type: "integer" },
            occurredAt: { type: "string", format: "date-time" },
            receivedAt: { type: "string", format: "date-time" },
            source: { type: "string", description: "web, api:<clientId> or system" },
            organizationId: { type: ["string", "null"] },
            resource: { type: "object", properties: { type: { type: "string" }, id: { type: "string" } } },
            actorUserId: { type: ["string", "null"] },
            idempotencyKey: { type: ["string", "null"] },
            data: { type: "object" },
          },
        },
      },
    },
  };
}
