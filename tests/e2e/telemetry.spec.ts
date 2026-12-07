import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";

const PASSWORD = process.env.DEMO_PASSWORD ?? "Demo!E2e-Luanda26";
const MANAGER = "logistica@kwanza.demo.agff.ao";

test.beforeAll(() => {
  execSync("npx tsx prisma/seed-demo.ts", { env: { ...process.env, DEMO_PASSWORD: PASSWORD }, stdio: "inherit" });
});

test("telemetria: registar dispositivo → enviar posições com a chave → histórico e geofence", async ({ browser }) => {
  const page = await (await browser.newContext({ locale: "pt-PT" })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(MANAGER);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));

  await page.goto("/app/telemetry");
  await expect(page.getByRole("heading", { name: "Telemetria" }).first()).toBeVisible();
  const serial = `E2E-${Date.now()}`;
  const deviceForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Registar dispositivo" }) });
  await deviceForm.getByLabel("Nome").fill("Rastreador e2e");
  await deviceForm.getByLabel("N.º de série / IMEI").fill(serial);
  await deviceForm.getByRole("button", { name: "Registar dispositivo" }).click();
  const token = (await page.getByTestId("device-token").textContent())?.trim() ?? "";
  expect(token).toMatch(/^mld_/);

  const now = Date.now();
  const res = await page.request.post("/api/v1/telemetry/positions", {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      positions: [
        { messageId: "1", recordedAt: new Date(now - 120_000).toISOString(), lat: -8.81, lng: 13.24, speedKmh: 30 },
        { messageId: "2", recordedAt: new Date(now - 60_000).toISOString(), lat: -8.806, lng: 13.247, speedKmh: 20 },
      ],
    },
  });
  expect(res.status()).toBe(202);
  expect((await res.json()).data).toMatchObject({ accepted: 2, duplicates: 0 });
  const bad = await page.request.post("/api/v1/telemetry/positions", {
    headers: { Authorization: "Bearer mld_000000000000_invalid" },
    data: { positions: [] },
  });
  expect(bad.status()).toBe(401);

  await page.reload();
  await page.getByRole("link", { name: "Rastreador e2e" }).first().click();
  await page.waitForURL(/\/app\/telemetry\/devices\/[^/]+$/);
  await expect(page.getByText("2 posições no período")).toBeVisible();

  await page.goto("/app/telemetry");
  const fenceForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Criar geofence" }) });
  await fenceForm.getByLabel("Nome").fill("Porto de Luanda e2e");
  await fenceForm.getByLabel("Latitude do centro").fill("-8.806");
  await fenceForm.getByLabel("Longitude do centro").fill("13.247");
  await fenceForm.getByRole("button", { name: "Criar geofence" }).click();
  await expect(page.getByText("Geofence criada.")).toBeVisible();
  await expect(page.getByText("Porto de Luanda e2e").first()).toBeVisible();
});
