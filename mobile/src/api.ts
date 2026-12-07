import * as SecureStore from "expo-secure-store";
import { API_URL } from "./config";

const TOKEN_KEY = "mobilog.token";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Falha de rede (sem resposta do servidor), distinta de um erro devolvido pela API. */
export class NetworkError extends Error {}

export const getToken = () => SecureStore.getItemAsync(TOKEN_KEY);
export const setToken = (t: string) => SecureStore.setItemAsync(TOKEN_KEY, t);
export const clearToken = () => SecureStore.deleteItemAsync(TOKEN_KEY);

export async function api<T>(path: string, body?: unknown, token?: string | null): Promise<T> {
  const auth = token === undefined ? await getToken() : token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/mobile/v1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError("network");
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { code: string; message: string } };
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? "error", json.error?.message ?? "error");
  return json.data as T;
}

export type Place = { label: string; address?: string; lat: string; lng: string };

export type DriverHome = {
  user: { name: string; organization: string };
  vehicle: { plate: string; category: string } | null;
  presence: { online: boolean } | null;
  offer: {
    id: string;
    expiresAt: string;
    distanceToPickupKm: string;
    netAmount: number;
    request: {
      reference: string;
      category: string;
      pickupLabel: string;
      dropoffLabel: string;
      distanceKm: string;
      cargoDescription: string;
      weightKg: string | null;
      containerType: string | null;
      stevedores: number;
      currency: string;
      scheduledFor: string | null;
    };
  } | null;
  trip: {
    id: string;
    status: "ACCEPTED" | "AT_PICKUP" | "IN_TRANSIT";
    reference: string;
    pickupLabel: string;
    pickupAddress: string | null;
    pickupLat: string;
    pickupLng: string;
    dropoffLabel: string;
    dropoffAddress: string | null;
    dropoffLat: string;
    dropoffLng: string;
    cargoDescription: string;
    weightKg: string | null;
    containerType: string | null;
    currency: string;
    scheduledFor: string | null;
    netAmount: number;
    organization: { name: string; phone: string | null };
  } | null;
  done: {
    id: string;
    reference: string;
    pickupLabel: string;
    dropoffLabel: string;
    deliveredAt: string | null;
    currency: string;
    netAmount: number;
  }[];
  earningsTotal: number;
};

export type Poll = { offer: { id: string; expiresAt: string } | null; trip: { id: string; status: string } | null };
