import "./src/background";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { api, ApiError, clearToken, getToken, NetworkError, setToken, type DriverHome } from "./src/api";
import {
  DRIVER_KEYS,
  notifyOffer,
  pendingFix,
  sendFix,
  setupNotifications,
  startLocation,
  stopLocation,
} from "./src/background";
import { colors } from "./src/config";
import {
  category,
  dateTime,
  dropoffLabel,
  errorText,
  km,
  loginError,
  money,
  pickupLabel,
  place,
  t,
  time,
  tm,
} from "./src/i18n";

const HOME_CACHE = "mobilog.home";
/** Dados guardados de um motorista nunca podem aparecer a outro que entre no mesmo telemóvel. */
const clearDriverCache = () => AsyncStorage.multiRemove([HOME_CACHE, ...DRIVER_KEYS]);
const NEXT_STEP = { ACCEPTED: "arrive", AT_PICKUP: "pickUp", IN_TRANSIT: "deliver" } as const;

export default function App() {
  const [token, setTok] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    getToken().then((v) => setTok(v ?? null));
  }, []);
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView style={s.root}>
        {token === undefined ? (
          <ActivityIndicator color={colors.gold} style={{ flex: 1 }} />
        ) : token ? (
          <Home
            onSignOut={async () => {
              await stopLocation();
              await api("/auth/logout", {}).catch(() => undefined);
              await clearToken();
              await clearDriverCache();
              setTok(null);
            }}
            onExpired={async () => {
              await stopLocation();
              await clearToken();
              await clearDriverCache();
              setTok(null);
            }}
          />
        ) : (
          <Login
            onToken={async (v) => {
              await clearDriverCache();
              await setToken(v);
              setTok(v);
            }}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Login({ onToken }: { onToken: (t: string) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfa] = useState("");
  const [needMfa, setNeedMfa] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string }>(
        "/auth/login",
        { email, password, ...(needMfa ? { mfaCode } : {}) },
        null,
      );
      onToken(res.token);
    } catch (e) {
      if (e instanceof ApiError && e.code === "mfa_required") setNeedMfa(true);
      else setError(loginError(e instanceof NetworkError ? "network" : e instanceof ApiError ? e.code : ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={s.loginWrap}>
      <Image source={require("./assets/splash-icon.png")} style={s.logo} />
      <Text style={[s.brand, { textAlign: "center" }]}>MOBI LOG</Text>
      <Text style={[s.muted, { textAlign: "center", marginBottom: 12 }]}>{t("title")}</Text>
      <TextInput
        style={s.input}
        placeholder={tm("email")}
        placeholderTextColor={colors.silver}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
        accessibilityLabel={tm("email")}
      />
      <TextInput
        style={s.input}
        placeholder={tm("password")}
        placeholderTextColor={colors.silver}
        secureTextEntry
        autoComplete="password"
        value={password}
        onChangeText={setPassword}
        accessibilityLabel={tm("password")}
      />
      {needMfa && (
        <>
          <Text style={s.muted}>{tm("mfaPrompt")}</Text>
          <TextInput
            style={s.input}
            placeholder={tm("mfaCode")}
            placeholderTextColor={colors.silver}
            autoCapitalize="none"
            autoComplete="one-time-code"
            value={mfaCode}
            onChangeText={setMfa}
            accessibilityLabel={tm("mfaCode")}
          />
        </>
      )}
      {error && <Text style={s.error}>{error}</Text>}
      <Btn label={tm("signIn")} onPress={submit} busy={busy} disabled={!email || !password} />
    </KeyboardAvoidingView>
  );
}

function Home({ onSignOut, onExpired }: { onSignOut: () => void; onExpired: () => void }) {
  const [home, setHome] = useState<DriverHome | null>(null);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bgDenied, setBgDenied] = useState(false);
  const lastOffer = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const fix = await pendingFix();
      if (fix) await sendFix(fix);
      const h = await api<DriverHome>("/driver");
      setHome(h);
      setStaleAt(null);
      await AsyncStorage.setItem(HOME_CACHE, JSON.stringify({ at: new Date().toISOString(), h }));
      if ((h.presence?.online && h.vehicle) || h.trip) startLocation().catch(() => undefined);
      else stopLocation().catch(() => undefined);
      if (h.offer && h.offer.id !== lastOffer.current) {
        lastOffer.current = h.offer.id;
        Vibration.vibrate([0, 500, 250, 500]);
        notifyOffer(h.offer, h.offer.distanceToPickupKm).catch(() => undefined);
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return onExpired();
      const raw = await AsyncStorage.getItem(HOME_CACHE);
      if (raw) {
        const cached = JSON.parse(raw) as { at: string; h: DriverHome };
        setHome((cur) => cur ?? cached.h);
        setStaleAt(cached.at);
      }
    }
  }, [onExpired]);

  useEffect(() => {
    setupNotifications().catch(() => undefined);
    load();
    const id = setInterval(() => {
      if (AppState.currentState === "active") load();
    }, 5_000);
    const sub = AppState.addEventListener("change", (st) => st === "active" && load());
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(
        e instanceof NetworkError
          ? loginError("network")
          : e instanceof ApiError && e.code === "gps"
            ? t("gpsNeeded")
            : e instanceof ApiError
              ? errorText(e.message)
              : tm("genericError"),
      );
    } finally {
      setBusy(false);
    }
  };

  const currentFix = async () => {
    const pos =
      (await Location.getLastKnownPositionAsync({ maxAge: 60_000 })) ??
      (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }));
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  };

  const goOnline = () =>
    run(async () => {
      const fg = await Location.requestForegroundPermissionsAsync();
      if (!fg.granted) throw new ApiError(0, "gps", "gps");
      const bg = await Location.requestBackgroundPermissionsAsync();
      setBgDenied(!bg.granted);
      await api("/driver/online", { online: true, location: await currentFix() });
      if (bg.granted) await startLocation();
    }).then(() => undefined);

  const goOffline = () =>
    run(async () => {
      await stopLocation();
      await api("/driver/online", { online: false });
    });

  if (!home) return <ActivityIndicator color={colors.gold} style={{ flex: 1 }} />;
  const online = !!home.presence?.online;

  return (
    <ScrollView
      contentContainerStyle={s.page}
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={colors.gold} />}
    >
      <View style={s.header}>
        <View style={{ flex: 1 }}>
          <Text style={s.brand}>MOBI LOG</Text>
          <Text style={s.muted}>
            {home.user.name} · {home.user.organization}
          </Text>
        </View>
        <View style={[s.pill, { backgroundColor: online ? colors.green : colors.navy3 }]}>
          <Text style={s.pillText}>{online ? t("online").split(" — ")[0] : t("offline")}</Text>
        </View>
      </View>
      {staleAt && <Text style={s.banner}>{tm("staleData", { time: time(staleAt) })}</Text>}
      {home.vehicle ? (
        <Text style={s.muted}>
          {tm("vehicle")}: {home.vehicle.plate} · {category(home.vehicle.category)}
        </Text>
      ) : (
        <Text style={s.error}>{t("noVehicle")}</Text>
      )}

      {home.trip ? (
        <Trip trip={home.trip} busy={busy} run={run} fix={currentFix} />
      ) : home.offer ? (
        <Offer offer={home.offer} busy={busy} run={run} />
      ) : (
        <View style={{ gap: 12 }}>
          <Btn
            label={online ? t("goOffline") : t("goOnline")}
            tone={online ? "green" : "gold"}
            busy={busy}
            disabled={!online && !home.vehicle}
            onPress={online ? goOffline : goOnline}
          />
          {online && <Text style={[s.muted, { textAlign: "center" }]}>{t("waiting")}</Text>}
          {bgDenied && online && (
            <Pressable onPress={() => Linking.openSettings()}>
              <Text style={s.banner}>
                {tm("bgNeeded")} {tm("openSettings")} ›
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {error && <Text style={s.error}>{error}</Text>}

      <View style={s.card}>
        <Text style={s.h2}>{t("earnings")}</Text>
        <Text style={s.big}>{money(home.earningsTotal, home.done[0]?.currency ?? "AOA")}</Text>
        <Text style={[s.h2, { marginTop: 12 }]}>{t("history")}</Text>
        {home.done.length === 0 && <Text style={s.muted}>{t("noHistory")}</Text>}
        {home.done.map((d) => (
          <View key={d.id} style={s.row}>
            <View style={{ flex: 1 }}>
              <Text style={s.text}>
                {place(d.pickupLabel)} → {place(d.dropoffLabel)}
              </Text>
              <Text style={s.small}>
                {d.reference}
                {d.deliveredAt ? ` · ${dateTime(d.deliveredAt)}` : ""}
              </Text>
            </View>
            <Text style={s.text}>{money(d.netAmount, d.currency)}</Text>
          </View>
        ))}
      </View>
      <Pressable onPress={onSignOut} accessibilityRole="button">
        <Text style={[s.muted, { textAlign: "center", padding: 12 }]}>{tm("signOut")}</Text>
      </Pressable>
    </ScrollView>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<void>;

function Offer({ offer, busy, run }: { offer: NonNullable<DriverHome["offer"]>; busy: boolean; run: Run }) {
  const left = useSecondsLeft(offer.expiresAt);
  const r = offer.request;
  const respond = (accept: boolean) => run(() => api(`/offers/${offer.id}/respond`, { accept }));
  return (
    <View style={[s.card, { borderColor: colors.gold, borderWidth: 2 }]}>
      <Text style={s.h2}>{t("newOffer")}</Text>
      <Text style={s.countdown}>{t("secondsLeft", { s: left })}</Text>
      <Text style={s.big}>{money(offer.netAmount, r.currency)}</Text>
      <Text style={s.small}>{t("netAmount")}</Text>
      <Text style={s.text}>
        {km(offer.distanceToPickupKm)} {t("toPickup")}
      </Text>
      <Text style={s.text}>
        {place(r.pickupLabel)} → {place(r.dropoffLabel)} · {km(r.distanceKm)}
      </Text>
      <Text style={s.small}>
        {category(r.category)} · {r.cargoDescription}
        {r.containerType ? ` · ${r.containerType}` : ""}
        {r.weightKg ? ` · ${Number(r.weightKg).toLocaleString()} ${tm("kgUnit")}` : ""}
        {r.stevedores ? ` · ${tm("stevedores", { n: r.stevedores })}` : ""}
      </Text>
      {r.scheduledFor && (
        <Text style={s.small}>
          {t("scheduledPickup")}: {dateTime(r.scheduledFor)}
        </Text>
      )}
      <View style={{ flexDirection: "row", gap: 12, marginTop: 12 }}>
        <View style={{ flex: 1 }}>
          <Btn label={t("decline")} tone="dark" busy={busy} onPress={() => respond(false)} />
        </View>
        <View style={{ flex: 2 }}>
          <Btn label={t("accept")} busy={busy} disabled={left <= 0} onPress={() => respond(true)} />
        </View>
      </View>
    </View>
  );
}

function Trip({
  trip,
  busy,
  run,
  fix,
}: {
  trip: NonNullable<DriverHome["trip"]>;
  busy: boolean;
  run: Run;
  fix: () => Promise<{ lat: number; lng: number }>;
}) {
  const [code, setCode] = useState("");
  const step = NEXT_STEP[trip.status];
  const advance = () =>
    run(async () => {
      const location = await fix().catch(() => null);
      await api(`/trips/${trip.id}/advance`, { step, location, ...(step === "deliver" ? { deliveryCode: code } : {}) });
      setCode("");
    });
  const stops: [string, string, string | null, string, string][] = [
    [pickupLabel, trip.pickupLabel, trip.pickupAddress, trip.pickupLat, trip.pickupLng],
    [dropoffLabel, trip.dropoffLabel, trip.dropoffAddress, trip.dropoffLat, trip.dropoffLng],
  ];
  return (
    <View style={s.card}>
      <Text style={s.h2}>
        {t("currentTrip")} · {trip.reference}
      </Text>
      <Text style={s.big}>{money(trip.netAmount, trip.currency)}</Text>
      <Text style={s.small}>
        {t("shipper")}: {trip.organization.name}
      </Text>
      {trip.organization.phone && (
        <Pressable onPress={() => Linking.openURL(`tel:${trip.organization.phone}`)}>
          <Text style={s.link}>
            {tm("callShipper")} {trip.organization.phone}
          </Text>
        </Pressable>
      )}
      {trip.scheduledFor && (
        <Text style={s.small}>
          {t("scheduledPickup")}: {dateTime(trip.scheduledFor)}
        </Text>
      )}
      {stops.map(([label, name, address, lat, lng]) => (
        <View key={label} style={s.stop}>
          <Text style={s.small}>{label}</Text>
          <Text style={s.text}>{place(name)}</Text>
          {address && <Text style={s.small}>{address}</Text>}
          <Pressable onPress={() => Linking.openURL(`geo:${lat},${lng}?q=${lat},${lng}`)}>
            <Text style={s.link}>{t("navigate")} ›</Text>
          </Pressable>
        </View>
      ))}
      <Text style={s.small}>
        {trip.cargoDescription}
        {trip.containerType ? ` · ${trip.containerType}` : ""}
        {trip.weightKg ? ` · ${Number(trip.weightKg).toLocaleString()} ${tm("kgUnit")}` : ""}
      </Text>
      {step === "deliver" && (
        <TextInput
          style={s.input}
          placeholder={t("codePrompt")}
          placeholderTextColor={colors.silver}
          keyboardType="number-pad"
          value={code}
          onChangeText={setCode}
          accessibilityLabel={t("codePrompt")}
        />
      )}
      <Btn label={t(step)} busy={busy} disabled={step === "deliver" && !code.trim()} onPress={advance} />
    </View>
  );
}

function useSecondsLeft(iso: string) {
  const calc = () => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000));
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    const id = setInterval(() => setLeft(calc()), 500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iso]);
  return left;
}

function Btn({
  label,
  onPress,
  busy,
  disabled,
  tone = "gold",
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  tone?: "gold" | "green" | "dark";
}) {
  const bg = tone === "gold" ? colors.gold : tone === "green" ? colors.green : colors.navy3;
  const fg = tone === "gold" ? colors.navy : colors.white;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={busy || disabled}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: busy || disabled ? 0.5 : pressed ? 0.8 : 1 }]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, { color: fg }]}>{label}</Text>}
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  loginWrap: { flex: 1, padding: 24, justifyContent: "center", gap: 12 },
  logo: { width: 96, height: 96, alignSelf: "center" },
  page: { padding: 16, gap: 14 },
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  brand: { color: colors.gold, fontSize: 26, fontWeight: "900", letterSpacing: 1 },
  muted: { color: colors.silver, fontSize: 14 },
  text: { color: colors.white, fontSize: 16, fontWeight: "600" },
  small: { color: colors.silver, fontSize: 13 },
  h2: { color: colors.white, fontSize: 18, fontWeight: "800" },
  big: { color: colors.gold, fontSize: 30, fontWeight: "900" },
  countdown: { color: colors.gold, fontSize: 20, fontWeight: "800" },
  error: { color: colors.red, fontSize: 14 },
  banner: { color: colors.navy, backgroundColor: colors.silver, padding: 10, borderRadius: 10, fontSize: 13 },
  link: { color: colors.gold, fontSize: 14, textDecorationLine: "underline", marginTop: 2 },
  input: {
    backgroundColor: colors.navy2,
    color: colors.white,
    borderColor: colors.navy3,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  card: { backgroundColor: colors.navy2, borderRadius: 18, padding: 16, gap: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderTopColor: colors.navy3,
    borderTopWidth: 1,
  },
  stop: { borderLeftColor: colors.gold, borderLeftWidth: 3, paddingLeft: 10, marginVertical: 4 },
  pill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  pillText: { color: colors.white, fontWeight: "700", fontSize: 13 },
  btn: { borderRadius: 16, paddingVertical: 16, alignItems: "center", justifyContent: "center", minHeight: 56 },
  btnText: { fontSize: 17, fontWeight: "900", letterSpacing: 0.5 },
});
