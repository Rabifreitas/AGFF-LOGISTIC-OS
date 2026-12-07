"use client";

import dynamic from "next/dynamic";

export type FleetMapProps = {
  devices?: { id: string; lat: number; lng: number; label: string; online: boolean }[];
  track?: { lat: number; lng: number; label?: string }[];
  fences?: { id: string; lat: number; lng: number; radiusM: number; name: string; active: boolean }[];
  className?: string;
};

/** Mapa de frota (posições actuais, trajecto e geofences), só no browser. */
export const FleetMap = dynamic(() => import("./fleet-map-leaflet"), {
  ssr: false,
  loading: () => <div className="h-80 w-full animate-pulse rounded-lg bg-slate-100" />,
});
