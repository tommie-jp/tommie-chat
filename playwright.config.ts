import { defineConfig } from "@playwright/test";

// 3000 番は npm run dev やほかのアプリが使うので、E2E は専用のポートで Vite を起動する。
// 起動済みのサーバーに向けるときは E2E_BASE_URL を指定する（Vite は起動しない）。
const E2E_PORT = process.env.E2E_PORT ?? "3100";
const EXTERNAL_BASE_URL = process.env.E2E_BASE_URL;
const LOCAL_BASE_URL = `http://localhost:${E2E_PORT}`;

export default defineConfig({
  testDir: "./test/e2e",
  timeout: 60_000,
  retries: 0,
  // 1 つのサーバーを共有する。並行させると、ほかのテストの入退室がチャット欄を流してしまう
  workers: 1,
  use: {
    baseURL: EXTERNAL_BASE_URL ?? LOCAL_BASE_URL,
    headless: true,
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
  outputDir: "test/e2e/results",
  reporter: [["list"], ["html", { outputFolder: "test/e2e/report", open: "never" }]],
  webServer: EXTERNAL_BASE_URL ? undefined : {
    // --bypass-lock: npm run dev と並べて起動できるようにする
    command: `npx vite --no-open --port ${E2E_PORT} --strictPort --bypass-lock`,
    url: LOCAL_BASE_URL,
    // 別のアプリが同じポートにいたら、つながずに失敗させる
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
