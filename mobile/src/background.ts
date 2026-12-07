import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { api, ApiError, type Poll } from "./api";
import { colors } from "./config";
import { t, tm } from "./i18n";

export const LOCATION_TASK = "mobilog-driver-location";
export const OFFER_CHANNEL = "offers";
const NOTIFIED_KEY = "mobilog.notifiedOffer";
const LAST_FIX_KEY = "mobilog.lastFix";
export const DRIVER_KEYS = [NOTIFIED_KEY, LAST_FIX_KEY];

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function setupNotifications() {
  await Notifications.setNotificationChannelAsync(OFFER_CHANNEL, {
    name: t("newOffer"),
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
    vibrationPattern: [0, 600, 300, 600, 300, 600],
    lightColor: colors.gold,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  const current = await Notifications.getPermissionsAsync();
  if (!current.granted) await Notifications.requestPermissionsAsync();
}

/** Alerta local (som + vibração) uma única vez por oferta; não precisa de Firebase. */
export async function notifyOffer(offer: { id: string }, distanceKm?: string) {
  if ((await AsyncStorage.getItem(NOTIFIED_KEY)) === offer.id) return false;
  await AsyncStorage.setItem(NOTIFIED_KEY, offer.id);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `MOBI LOG — ${t("newOffer")}`,
      body: distanceKm ? tm("offerNotification", { km: Number(distanceKm).toFixed(1) }) : t("secondsLeft", { s: 30 }),
      sound: "default",
      priority: Notifications.AndroidNotificationPriority.MAX,
      color: colors.gold,
    },
    trigger: { channelId: OFFER_CHANNEL },
  });
  return true;
}

type Fix = { lat: number; lng: number; at: number };

/** O servidor grava a hora de recepção e usa a posição no despacho: uma leitura antiga já não serve. */
const MAX_FIX_AGE_MS = 2 * 60_000;

/** Envia a posição mais recente; sem rede guarda-a e volta a tentar na próxima leitura de GPS. */
export async function sendFix(fix: Fix): Promise<Poll | null> {
  if (Date.now() - fix.at > MAX_FIX_AGE_MS) {
    await AsyncStorage.removeItem(LAST_FIX_KEY);
    return null;
  }
  try {
    const poll = await api<Poll>("/driver/location", { lat: fix.lat, lng: fix.lng });
    await AsyncStorage.removeItem(LAST_FIX_KEY);
    if (poll.offer) await notifyOffer(poll.offer);
    return poll;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.message === "odf.errors.offline")) {
      await stopLocation();
      return null;
    }
    await AsyncStorage.setItem(LAST_FIX_KEY, JSON.stringify(fix));
    return null;
  }
}

export async function pendingFix(): Promise<Fix | null> {
  const raw = await AsyncStorage.getItem(LAST_FIX_KEY);
  return raw ? (JSON.parse(raw) as Fix) : null;
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const last = data.locations[data.locations.length - 1];
  await sendFix({ lat: last.coords.latitude, lng: last.coords.longitude, at: last.timestamp });
});

export async function startLocation() {
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) return;
  await Location.startLocationUpdatesAsync(LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: 15_000,
    distanceInterval: 0,
    deferredUpdatesInterval: 15_000,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: tm("serviceTitle"),
      notificationBody: tm("serviceBody"),
      notificationColor: colors.gold,
      killServiceOnDestroy: false,
    },
  });
}

export async function stopLocation() {
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
}
