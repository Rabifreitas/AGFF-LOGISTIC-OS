-- CreateEnum
CREATE TYPE "DeviceKind" AS ENUM ('GPS_TRACKER', 'PHONE', 'OBD', 'AIS', 'OTHER');

-- CreateEnum
CREATE TYPE "DeviceStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "AlertRuleKind" AS ENUM ('GEOFENCE_ENTER', 'GEOFENCE_EXIT', 'OVERSPEED', 'DEVICE_OFFLINE');

-- CreateEnum
CREATE TYPE "TelemetryAlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateTable
CREATE TABLE "telemetry_devices" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "serial" TEXT NOT NULL,
    "kind" "DeviceKind" NOT NULL,
    "status" "DeviceStatus" NOT NULL DEFAULT 'ACTIVE',
    "last_seen_at" TIMESTAMP(3),
    "last_recorded_at" TIMESTAMP(3),
    "last_latitude" DECIMAL(9,6),
    "last_longitude" DECIMAL(9,6),
    "last_speed_kmh" DECIMAL(6,1),
    "revoked_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telemetry_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_credentials" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "device_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_bindings" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "bound_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unbound_at" TIMESTAMP(3),
    "bound_by_id" TEXT,

    CONSTRAINT "device_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "positions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "vehicle_id" TEXT,
    "message_id" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "speed_kmh" DECIMAL(6,1),
    "heading_deg" INTEGER,
    "accuracy_m" DECIMAL(8,1),

    CONSTRAINT "positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "geofences" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "center_lat" DECIMAL(9,6) NOT NULL,
    "center_lng" DECIMAL(9,6) NOT NULL,
    "radius_m" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "geofences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_geofence_states" (
    "organization_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "geofence_id" TEXT NOT NULL,
    "inside" BOOLEAN NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "device_geofence_states_pkey" PRIMARY KEY ("device_id","geofence_id")
);

-- CreateTable
CREATE TABLE "alert_rules" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "AlertRuleKind" NOT NULL,
    "geofence_id" TEXT,
    "speed_limit_kmh" INTEGER,
    "offline_minutes" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemetry_alerts" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "rule_id" TEXT,
    "device_id" TEXT NOT NULL,
    "vehicle_id" TEXT,
    "kind" "AlertRuleKind" NOT NULL,
    "status" "TelemetryAlertStatus" NOT NULL DEFAULT 'OPEN',
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "details" JSONB NOT NULL DEFAULT '{}',
    "acknowledged_at" TIMESTAMP(3),
    "acknowledged_by_id" TEXT,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "telemetry_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "telemetry_devices_organization_id_status_idx" ON "telemetry_devices"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "telemetry_devices_organization_id_serial_key" ON "telemetry_devices"("organization_id", "serial");

-- CreateIndex
CREATE UNIQUE INDEX "device_credentials_key_prefix_key" ON "device_credentials"("key_prefix");

-- CreateIndex
CREATE INDEX "device_credentials_device_id_idx" ON "device_credentials"("device_id");

-- CreateIndex
CREATE INDEX "device_bindings_device_id_bound_at_idx" ON "device_bindings"("device_id", "bound_at");

-- CreateIndex
CREATE INDEX "device_bindings_vehicle_id_bound_at_idx" ON "device_bindings"("vehicle_id", "bound_at");

-- CreateIndex
CREATE INDEX "positions_device_id_recorded_at_idx" ON "positions"("device_id", "recorded_at");

-- CreateIndex
CREATE INDEX "positions_vehicle_id_recorded_at_idx" ON "positions"("vehicle_id", "recorded_at");

-- CreateIndex
CREATE INDEX "positions_organization_id_recorded_at_idx" ON "positions"("organization_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "positions_device_id_message_id_key" ON "positions"("device_id", "message_id");

-- CreateIndex
CREATE INDEX "geofences_organization_id_active_idx" ON "geofences"("organization_id", "active");

-- CreateIndex
CREATE INDEX "alert_rules_organization_id_active_idx" ON "alert_rules"("organization_id", "active");

-- CreateIndex
CREATE INDEX "telemetry_alerts_organization_id_status_occurred_at_idx" ON "telemetry_alerts"("organization_id", "status", "occurred_at");

-- CreateIndex
CREATE INDEX "telemetry_alerts_rule_id_device_id_status_idx" ON "telemetry_alerts"("rule_id", "device_id", "status");

-- AddForeignKey
ALTER TABLE "telemetry_devices" ADD CONSTRAINT "telemetry_devices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "telemetry_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "telemetry_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_bindings" ADD CONSTRAINT "device_bindings_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "positions" ADD CONSTRAINT "positions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "positions" ADD CONSTRAINT "positions_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "telemetry_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "positions" ADD CONSTRAINT "positions_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "geofences" ADD CONSTRAINT "geofences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_geofence_states" ADD CONSTRAINT "device_geofence_states_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_geofence_states" ADD CONSTRAINT "device_geofence_states_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "telemetry_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_geofence_states" ADD CONSTRAINT "device_geofence_states_geofence_id_fkey" FOREIGN KEY ("geofence_id") REFERENCES "geofences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_geofence_id_fkey" FOREIGN KEY ("geofence_id") REFERENCES "geofences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_alerts" ADD CONSTRAINT "telemetry_alerts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_alerts" ADD CONSTRAINT "telemetry_alerts_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_alerts" ADD CONSTRAINT "telemetry_alerts_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "telemetry_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_alerts" ADD CONSTRAINT "telemetry_alerts_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- No máximo uma associação activa por dispositivo.
CREATE UNIQUE INDEX "device_bindings_one_active_per_device" ON "device_bindings"("device_id") WHERE "unbound_at" IS NULL;

-- Excesso de velocidade e dispositivo sem sinal: um só alerta aberto por regra e dispositivo.
CREATE UNIQUE INDEX "telemetry_alerts_one_open_per_rule_device" ON "telemetry_alerts"("rule_id", "device_id")
  WHERE "status" <> 'RESOLVED' AND "kind" IN ('OVERSPEED', 'DEVICE_OFFLINE');

ALTER TABLE "geofences" ADD CONSTRAINT "geofences_radius_range" CHECK ("radius_m" BETWEEN 10 AND 100000);
ALTER TABLE "positions" ADD CONSTRAINT "positions_heading_range" CHECK ("heading_deg" IS NULL OR "heading_deg" BETWEEN 0 AND 359);
