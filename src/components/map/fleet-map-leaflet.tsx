"use client";

import "leaflet/dist/leaflet.css";
import { useEffect } from "react";
import { Circle, CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";
import type { FleetMapProps } from "./fleet-map";

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const LUANDA: [number, number] = [-8.8383, 13.2344];

function Fit({ coords }: { coords: [number, number][] }) {
  const map = useMap();
  const key = coords.map((c) => c.join(",")).join("|");
  useEffect(() => {
    if (coords.length === 1) map.setView(coords[0], 14);
    else if (coords.length > 1) map.fitBounds(coords, { padding: [32, 32] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

export default function FleetMapLeaflet({ devices = [], track = [], fences = [], className }: FleetMapProps) {
  const route = track.map((p) => [p.lat, p.lng] as [number, number]);
  const fit = route.length
    ? route
    : [
        ...devices.map((d) => [d.lat, d.lng] as [number, number]),
        ...fences.map((f) => [f.lat, f.lng] as [number, number]),
      ];
  return (
    <MapContainer center={LUANDA} zoom={11} scrollWheelZoom={false} className={className ?? "h-80 w-full rounded-lg"}>
      <TileLayer
        url={TILE_URL}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        maxZoom={19}
      />
      <Fit coords={fit} />
      {fences.map((f) => (
        <Circle
          key={f.id}
          center={[f.lat, f.lng]}
          radius={f.radiusM}
          pathOptions={{ color: "#D4A337", weight: 2, fillOpacity: 0.08, dashArray: f.active ? undefined : "4 6" }}
        >
          <Tooltip>{f.name}</Tooltip>
        </Circle>
      ))}
      {route.length > 1 && <Polyline positions={route} pathOptions={{ color: "#0B1D3A", weight: 3 }} />}
      {track.length > 0 && (
        <CircleMarker
          center={route[route.length - 1]}
          radius={8}
          pathOptions={{ color: "#0B1D3A", weight: 2, fillColor: "#D4A337", fillOpacity: 1 }}
        >
          <Tooltip direction="top">{track[track.length - 1].label}</Tooltip>
        </CircleMarker>
      )}
      {devices.map((d) => (
        <CircleMarker
          key={d.id}
          center={[d.lat, d.lng]}
          radius={8}
          pathOptions={{ color: "#0B1D3A", weight: 2, fillColor: d.online ? "#22c55e" : "#94a3b8", fillOpacity: 1 }}
        >
          <Tooltip direction="top">{d.label}</Tooltip>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
