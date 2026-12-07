import Constants from "expo-constants";

export const API_URL: string =
  (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ?? "https://mobilog-os.vercel.app";

export const colors = {
  navy: "#0B1D3A",
  navy2: "#132B52",
  navy3: "#1E3A66",
  gold: "#D4A337",
  silver: "#C9CED6",
  white: "#FFFFFF",
  green: "#059669",
  red: "#F87171",
};
