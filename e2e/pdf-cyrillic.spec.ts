/**
 * E2E test: PDF report generation with Cyrillic (Ukrainian) text.
 *
 * Verifies that when a Ukrainian-language contract is scanned on
 * www.fineclause.com the downloaded PDF embeds the NotoSans font and does NOT
 * render Cyrillic characters as `?????`.
 *
 * Required env vars (for the authenticated test):
 *   E2E_TEST_EMAIL    – email of an existing FineClause account
 *   E2E_TEST_PASSWORD – password for that account
 *
 * Run against production:
 *   E2E_BASE_URL=https://www.fineclause.com \
 *   E2E_TEST_EMAIL=... E2E_TEST_PASSWORD=... \
 *   npx playwright test e2e/pdf-cyrillic.spec.ts
 */

import { test, expect } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

// ---------------------------------------------------------------------------
// Fixture: a short Ukrainian-language contract text file
// ---------------------------------------------------------------------------

const UKRAINIAN_CONTRACT_TEXT = `ДОГОВІР ПРО НАДАННЯ ПОСЛУГ

Цей договір укладається між Виконавцем та Замовником.

1. ПРЕДМЕТ ДОГОВОРУ
Виконавець зобов'язується надати послуги з консультування у сфері
інформаційних технологій відповідно до умов цього договору.

2. ОПЛАТА
Замовник зобов'язується сплатити винагороду у розмірі 5000 (п'ять тисяч)
гривень протягом 5 (п'яти) робочих днів після підписання акту виконаних робіт.

3. ВІДПОВІДАЛЬНІСТЬ СТОРІН
У разі порушення умов договору винна сторона зобов'язана відшкодувати
збитки в повному обсязі.

4. СТРОК ДІЇ ДОГОВОРУ
Договір набирає чинності з дня підписання і діє протягом одного року.

Підписи сторін:
Виконавець: _______________
Замовник:   _______________
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function loginUser(
  page: import("@playwright/test").Page,
  email: string,
  password: string
) {
  await page.goto("/login");
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.locator('[data-testid="login-submit-btn"]').click();
  // Wait until redirected away from /login
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe("PDF report – Cyrillic / NotoSans font", () => {
  // --- Font endpoint health check (no auth needed) ---

  test("NotoSans-Regular.ttf is served from production", async ({ page }) => {
    const baseURL = process.env.E2E_BASE_URL || "http://localhost:8080";
    const response = await page.request.get(`${baseURL}/fonts/NotoSans-Regular.ttf`);
    expect(response.status()).toBe(200);
    const contentType = response.headers()["content-type"] ?? "";
    expect(contentType).toMatch(/font|octet-stream/);
    const body = await response.body();
    // TTF magic bytes: 0x00 0x01 0x00 0x00 or "OTTO" for OTF
    expect(body.length).toBeGreaterThan(100_000); // ~560 KB
  });

  test("NotoSans-Bold.ttf is served from production", async ({ page }) => {
    const baseURL = process.env.E2E_BASE_URL || "http://localhost:8080";
    const response = await page.request.get(`${baseURL}/fonts/NotoSans-Bold.ttf`);
    expect(response.status()).toBe(200);
    expect((await response.body()).length).toBeGreaterThan(100_000);
  });

  // --- Full authenticated flow: scan Ukrainian contract, download PDF ---

  test("downloaded PDF embeds NotoSans font (no Cyrillic ?????)", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(180_000);
    const email = process.env.E2E_TEST_EMAIL;
    const password = process.env.E2E_TEST_PASSWORD;

    if (!email || !password) {
      test.skip(
        true,
        "Set E2E_TEST_EMAIL and E2E_TEST_PASSWORD to run this test"
      );
      return;
    }

    // 1. Log in
    await loginUser(page, email, password);

    // 2. Navigate to scan page
    await page.goto("/scan");
    await expect(page).toHaveURL(/scan/, { timeout: 10_000 });

    // 3. Switch to "Paste Text" tab (avoids dynamic file-input complexity)
    await page.getByRole("button", { name: /paste text/i }).click();

    // 4. Paste Ukrainian contract text
    const textArea = page.locator("textarea").first();
    await expect(textArea).toBeVisible({ timeout: 5_000 });
    await textArea.fill(UKRAINIAN_CONTRACT_TEXT);

    // 5. Dismiss cookie consent banner if present (it can overlay the consent checkbox)
    const acceptCookies = page.getByRole("button", {
      name: /accept all|essential only/i,
    });
    if (await acceptCookies.first().isVisible({ timeout: 3_000 }).catch(() => false)) {
      await acceptCookies.first().click();
      // Wait for banner to disappear
      await acceptCookies.first().waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
    }

    // 6. Accept AI consent checkbox (required before scanning) — scroll it into view first
    const consentCheckbox = page.locator("#scan-consent-ai");
    await consentCheckbox.scrollIntoViewIfNeeded();
    await expect(consentCheckbox).toBeVisible({ timeout: 5_000 });
    const isChecked = await consentCheckbox.isChecked();
    if (!isChecked) await consentCheckbox.click();

    // 7. Click "Scan for Risks"
    const scanBtn = page.getByRole("button", { name: /scan for risks/i });
    await expect(scanBtn).toBeEnabled({ timeout: 5_000 });
    await scanBtn.click();

    // 8. Wait for results to appear (AI call can take ~60 s)
    const downloadBtn = page.getByRole("button", { name: /download report/i });
    await expect(downloadBtn).toBeVisible({ timeout: 120_000 });

    // 9. Dismiss cookie banner again if it reappeared before clicking Download
    const cookieBanner2 = page.getByRole("button", { name: /accept all|essential only/i });
    if (await cookieBanner2.first().isVisible({ timeout: 2_000 }).catch(() => false)) {
      await cookieBanner2.first().click();
      await cookieBanner2.first().waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
    }

    // 10. Scroll Download Report into view and click — capture the PDF download
    await downloadBtn.scrollIntoViewIfNeeded();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60_000 }),
      downloadBtn.click(),
    ]);

    // 11. Save to temp dir
    const pdfPath = path.join(os.tmpdir(), `fineclause-report-${Date.now()}.pdf`);
    await download.saveAs(pdfPath);

    // 12. Verify the file exists and is a valid PDF
    expect(fs.existsSync(pdfPath)).toBe(true);
    const pdfBytes = fs.readFileSync(pdfPath);
    expect(pdfBytes.length).toBeGreaterThan(10_000);
    expect(pdfBytes.subarray(0, 4).toString("ascii")).toBe("%PDF");

    // 13. Verify NotoSans font is embedded (font name is plain text in PDF structure)
    const pdfText = pdfBytes.toString("binary");
    expect(pdfText).toContain("NotoSans");

    // 14. Verify no long `?????` sequences (Cyrillic rendered as replacement char)
    const questionMarkRuns = (pdfText.match(/\?{5,}/g) ?? []).length;
    expect(questionMarkRuns).toBe(0);

    // Cleanup
    fs.unlinkSync(pdfPath);
  });
});
