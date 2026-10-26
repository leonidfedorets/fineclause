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
  }) => {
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

    // 3. Write the Ukrainian contract to a temp file and upload it
    const tmpFile = path.join(os.tmpdir(), `ukrainian-contract-${Date.now()}.txt`);
    fs.writeFileSync(tmpFile, UKRAINIAN_CONTRACT_TEXT, "utf8");

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(tmpFile);

    // 4. Accept AI consent checkbox if visible
    const consentCheckbox = page.locator(
      'input[type="checkbox"][id*="consent"], label:has-text("AI")'
    );
    if (await consentCheckbox.first().isVisible({ timeout: 2_000 }).catch(() => false)) {
      await consentCheckbox.first().click();
    }

    // 5. Click the scan/analyse button
    const scanBtn = page.getByRole("button", {
      name: /analyz|scan|check|analyse/i,
    });
    await expect(scanBtn).toBeEnabled({ timeout: 5_000 });
    await scanBtn.click();

    // 6. Wait for results to appear (AI call can take ~30 s)
    await expect(
      page.getByRole("button", { name: /download report/i })
    ).toBeVisible({ timeout: 90_000 });

    // 7. Click "Download Report" and capture the PDF download
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /download report/i }).click(),
    ]);

    // 8. Save to temp dir
    const pdfPath = path.join(os.tmpdir(), `fineclause-report-${Date.now()}.pdf`);
    await download.saveAs(pdfPath);

    // 9. Verify the file exists and is a valid PDF
    expect(fs.existsSync(pdfPath)).toBe(true);
    const pdfBytes = fs.readFileSync(pdfPath);
    expect(pdfBytes.length).toBeGreaterThan(10_000); // not empty/corrupt
    // PDF magic bytes: %PDF
    expect(pdfBytes.subarray(0, 4).toString("ascii")).toBe("%PDF");

    // 10. Verify NotoSans font is embedded (font name appears as plain text in PDF structure)
    const pdfText = pdfBytes.toString("binary");
    expect(pdfText).toContain("NotoSans");

    // 11. Verify no long `?????` sequences (Cyrillic rendered as replacement char)
    //     Five or more consecutive `?` strongly indicates encoding failure
    const questionMarkRuns = (pdfText.match(/\?{5,}/g) ?? []).length;
    expect(questionMarkRuns).toBe(0);

    // Cleanup temp files
    fs.unlinkSync(tmpFile);
    fs.unlinkSync(pdfPath);
  });
});
