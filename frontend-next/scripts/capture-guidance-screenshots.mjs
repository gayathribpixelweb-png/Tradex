import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const VIEWPORT = { width: 1440, height: 1000 };
const PAGE_TIMEOUT_MS = 30_000;
const BASE_URL = process.env.TRADEX_BASE_URL || "http://localhost:5000";
const BROWSER_PROXY =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy;
const OUTPUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public/guides/screenshots",
);
const SUMMARY_PATH = path.join(OUTPUT_DIR, "capture-summary.json");

const PAGES = [
  {
    name: "Dashboard",
    route: "/dashboard",
    heading: "Overview",
    masks: [".metric-grid", ".asset-balances"],
  },
  { name: "Markets", route: "/markets", heading: "Markets" },
  {
    name: "Spot Trading",
    route: "/trade",
    readySelector: ".pair-toolbar",
    masks: [".available-row strong", ".terminal-orders tbody"],
  },
  {
    name: "Wallet",
    route: "/wallet",
    heading: "Wallet",
    masks: [".panel .table-wrap tbody"],
  },
  {
    name: "Deposit",
    route: "/deposit",
    heading: "Deposit",
    readySelector: "select",
    waitForAssetOptions: true,
    masks: [".history-list"],
  },
  {
    name: "Withdrawal",
    route: "/withdrawal",
    heading: "Withdrawal",
    readySelector: "select",
    waitForAssetOptions: true,
    masks: [".balance-callout", ".history-list"],
  },
  {
    name: "KYC",
    route: "/kyc",
    heading: "KYC verification",
    masks: [".kyc-grid .detail-list", ".kyc-grid input", ".kyc-grid .notice.negative"],
  },
  {
    name: "Orders",
    route: "/orders",
    heading: "Order center",
    masks: [".panel .table-wrap tbody"],
  },
  {
    name: "Profile",
    route: "/profile",
    heading: "Profile & security",
    masks: [".profile-grid input:not([type=password])", ".profile-grid .detail-list"],
  },
];

const AUTH_PAGES = [
  {
    name: "Register",
    route: "/register",
    heading: "Create your TradeX account",
    filename: "register.png",
  },
  {
    name: "Login",
    route: "/login",
    heading: "Welcome back",
    filename: "login.png",
  },
];

function safeErrorMessage(error, secrets) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message;
}

async function writeSummary(summary) {
  summary.successfullyCapturedPages = summary.pages
    .filter((page) => page.status === "captured")
    .map(({ name }) => name);
  summary.failedPages = summary.pages
    .filter((page) => page.status === "failed")
    .map(({ name, route, reason }) => ({ name, route, reason }));
  summary.screenshotFilePaths = summary.pages
    .filter((page) => page.status === "captured")
    .map(({ screenshotPath }) => screenshotPath);
  summary.routesRequiringAnotherTestAccount = summary.pages
    .filter((page) => page.requiresAnotherTestAccount)
    .map(({ name, route, reason }) => ({ name, route, reason }));

  await writeFile(SUMMARY_PATH, `${JSON.stringify(summary, null, 2)}\n`);
  console.info(`Capture summary: ${SUMMARY_PATH}`);
}

async function captureAuthPages() {
  let previousSummary = null;
  try {
    previousSummary = JSON.parse(await readFile(SUMMARY_PATH, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    accountAuthorizationAssessed:
      previousSummary?.accountAuthorizationAssessed || false,
    pages: AUTH_PAGES.map(({ name, route }) => ({
      name,
      route,
      status: "pending",
      screenshotPath: null,
      reason: null,
      requiresAnotherTestAccount: null,
    })),
  };
  let browser;

  await mkdir(OUTPUT_DIR, { recursive: true });

  try {
    const baseUrl = new URL(BASE_URL);
    if (!["http:", "https:"].includes(baseUrl.protocol)) {
      throw new Error("TRADEX_BASE_URL must use HTTP or HTTPS.");
    }

    browser = await chromium.launch({
      headless: true,
      ...(BROWSER_PROXY ? { proxy: { server: BROWSER_PROXY } } : {}),
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
        : {}),
    });

    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });

    for (const [index, pageConfig] of AUTH_PAGES.entries()) {
      const result = summary.pages[index];
      try {
        await page.goto(new URL(pageConfig.route, baseUrl).toString(), {
          waitUntil: "domcontentloaded",
        });
        await page.getByRole("heading", {
          name: pageConfig.heading,
          exact: true,
        }).waitFor({ state: "visible", timeout: PAGE_TIMEOUT_MS });
        await page.locator(".auth-card form").waitFor({
          state: "visible",
          timeout: PAGE_TIMEOUT_MS,
        });

        const currentPath = new URL(page.url()).pathname;
        if (currentPath !== pageConfig.route) {
          throw new Error(
            `Expected ${pageConfig.route}, but TradeX redirected to ${currentPath}.`,
          );
        }

        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.waitForTimeout(500);
        await page.addStyleTag({
          content: "nextjs-portal { display: none !important; }",
        });

        const screenshotPath = path.join(OUTPUT_DIR, pageConfig.filename);
        await page.screenshot({
          path: screenshotPath,
          fullPage: true,
          animations: "disabled",
          mask: [page.locator(".auth-card input")],
          maskColor: "#111827",
        });
        result.status = "captured";
        result.screenshotPath = screenshotPath;
        console.info(`Captured ${pageConfig.name}: ${screenshotPath}`);
      } catch (error) {
        result.status = "failed";
        result.reason = safeErrorMessage(error, []);
        console.error(
          `Failed ${pageConfig.name} (${pageConfig.route}): ${result.reason}`,
        );
      }
    }

    await context.close();
  } catch (error) {
    const reason = safeErrorMessage(error, []);
    for (const result of summary.pages) {
      if (result.status === "pending") {
        result.status = "failed";
        result.reason = reason;
      }
    }
    console.error(`[Screenshot capture] ${reason}`);
  } finally {
    if (browser) await browser.close();
    if (previousSummary) {
      const updatedRoutes = new Set(summary.pages.map(({ route }) => route));
      summary.pages = [
        ...previousSummary.pages.filter(({ route }) => !updatedRoutes.has(route)),
        ...summary.pages,
      ];
    }
    await writeSummary(summary);
  }

  if (summary.pages.some((page) => page.status === "failed")) {
    process.exitCode = 1;
  }
}

async function waitForPageData(page, pageConfig) {
  const readyLocator = pageConfig.heading
    ? page.getByRole("heading", { name: pageConfig.heading, exact: true })
    : page.locator(`main.page ${pageConfig.readySelector}`);
  await readyLocator.waitFor({ state: "visible", timeout: PAGE_TIMEOUT_MS });

  if (pageConfig.readySelector && pageConfig.heading) {
    await page.locator(`main.page ${pageConfig.readySelector}`).waitFor({
      state: "visible",
      timeout: PAGE_TIMEOUT_MS,
    });
  }

  if (pageConfig.waitForAssetOptions) {
    await page.waitForFunction(
      () => {
        const select = document.querySelector("main.page select");
        return Boolean(select && select.options.length > 1);
      },
      null,
      { timeout: PAGE_TIMEOUT_MS },
    );
  }

  await page.waitForFunction(
    () => {
      const main = document.querySelector("main.page");
      if (!main || main.querySelector(".skeleton")) return false;

      const loadingStatus = [...main.querySelectorAll('[role="status"]')]
        .some((element) => /loading/i.test(element.textContent || ""));
      const tradingLoading = [...main.querySelectorAll(".pair-price, .chart-status")]
        .some((element) => /loading/i.test(element.textContent || ""));
      return !loadingStatus && !tradingLoading;
    },
    null,
    { timeout: PAGE_TIMEOUT_MS },
  );

  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(500);

  const errors = await page
    .locator("main.page .error-state, main.page .chart-empty[role='alert']")
    .allTextContents();
  if (errors.length > 0) {
    throw new Error(`Page data did not load successfully: ${errors.join(" ")}`);
  }
}

async function openProtectedPage(page, pageConfig, baseUrl) {
  await page.goto(new URL(pageConfig.route, baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });

  try {
    await page.waitForFunction(
      ({ route, heading, readySelector }) => {
        if (window.location.pathname !== route) return true;

        const main = document.querySelector("main.page");
        if (!main) return false;
        if (heading) {
          return [...main.querySelectorAll("h1, h2, h3")]
            .some((element) => element.textContent.trim() === heading);
        }
        return Boolean(main.querySelector(readySelector));
      },
      {
        route: pageConfig.route,
        heading: pageConfig.heading,
        readySelector: pageConfig.readySelector,
      },
      { timeout: PAGE_TIMEOUT_MS },
    );

    const currentPath = new URL(page.url()).pathname;
    if (currentPath === "/kyc" && pageConfig.route !== "/kyc") {
      throw new Error(
        "The test account was redirected to /kyc; this route requires a normally KYC-approved account.",
      );
    }
    if (currentPath !== pageConfig.route) {
      throw new Error(
        `Could not load ${pageConfig.route}; the browser ended up at ${currentPath}. Check the legitimate account authorization and server availability.`,
      );
    }

    await waitForPageData(page, pageConfig);
  } catch (error) {
    const currentPath = new URL(page.url()).pathname;
    if (currentPath === "/kyc" && pageConfig.route !== "/kyc") {
      throw new Error(
        `The test account was redirected to /kyc; this route requires a normally KYC-approved account.`,
      );
    }
    if (currentPath !== pageConfig.route) {
      throw new Error(
        `Could not load ${pageConfig.route}; the browser ended up at ${currentPath}. Check the legitimate account authorization and server availability.`,
      );
    }
    throw error;
  }

  if (new URL(page.url()).pathname !== pageConfig.route) {
    throw new Error(`Expected ${pageConfig.route}, but TradeX redirected elsewhere.`);
  }
}

async function main() {
  if (process.argv.includes("--auth-only")) {
    await captureAuthPages();
    return;
  }

  const email = process.env.TRADEX_TEST_EMAIL;
  const password = process.env.TRADEX_TEST_PASSWORD;
  const secrets = [email, password].filter(Boolean);
  const summary = {
    generatedAt: new Date().toISOString(),
    accountAuthorizationAssessed: false,
    pages: PAGES.map(({ name, route }) => ({
      name,
      route,
      status: "pending",
      screenshotPath: null,
      reason: null,
      requiresAnotherTestAccount: null,
    })),
  };
  let browser;

  await mkdir(OUTPUT_DIR, { recursive: true });

  try {
    if (!email || !password) {
      throw new Error(
        "Set TRADEX_TEST_EMAIL and TRADEX_TEST_PASSWORD for a legitimate test account. Credential values are never logged.",
      );
    }

    const baseUrl = new URL(BASE_URL);
    if (!["http:", "https:"].includes(baseUrl.protocol)) {
      throw new Error("TRADEX_BASE_URL must use HTTP or HTTPS.");
    }

    browser = await chromium.launch({
      headless: true,
      ...(BROWSER_PROXY ? { proxy: { server: BROWSER_PROXY } } : {}),
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
        : {}),
    });

    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });

    try {
      await page.goto(new URL("/login", baseUrl).toString(), {
        waitUntil: "domcontentloaded",
      });
      await page.locator('input[name="identifier"]').fill(email);
      await page.locator('input[name="password"]').fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(
        (url) => url.pathname !== "/login",
        { timeout: PAGE_TIMEOUT_MS },
      );
      summary.accountAuthorizationAssessed = true;
    } catch {
      throw new Error(
        "Sign-in did not complete. Check the test account and backend; credentials are not printed by this script.",
      );
    }

    for (const [index, pageConfig] of PAGES.entries()) {
      const result = summary.pages[index];
      try {
        await openProtectedPage(page, pageConfig, baseUrl);
        const screenshotPath = path.join(
          OUTPUT_DIR,
          `${pageConfig.name.toLowerCase().replaceAll(" ", "-")}.png`,
        );
        await page.screenshot({
          path: screenshotPath,
          fullPage: true,
          animations: "disabled",
          mask: [
            page.locator(".sidebar-account"),
            ...(pageConfig.masks ?? []).map((selector) => page.locator(selector)),
          ],
          maskColor: "#111827",
        });
        result.status = "captured";
        result.screenshotPath = screenshotPath;
        console.info(`Captured ${pageConfig.name}: ${screenshotPath}`);
      } catch (error) {
        result.status = "failed";
        result.reason = safeErrorMessage(error, secrets);
        result.requiresAnotherTestAccount =
          pageConfig.route !== "/kyc" && new URL(page.url()).pathname === "/kyc";
        console.error(`Failed ${pageConfig.name} (${pageConfig.route}): ${result.reason}`);
      }
    }

    await context.close();
  } catch (error) {
    const reason = safeErrorMessage(error, secrets);
    for (const result of summary.pages) {
      if (result.status === "pending") {
        result.status = "failed";
        result.reason = reason;
      }
    }
    console.error(`[Screenshot capture] ${reason}`);
  } finally {
    if (browser) await browser.close();
    await writeSummary(summary);
  }

  if (summary.pages.some((page) => page.status === "failed")) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[Screenshot capture] ${error.message}`);
  process.exitCode = 1;
});
