import { expect, test, type Page } from "@playwright/test";
import { open, addForm, countRequests, createForm, createViaUi, importForm, openApiDocument, resultHeading } from "./helpers.mts";

// Regression tests for the reported problems P2, P3, P4, P5 and P7. They are written to fail on the code before the fix.
test.use({ viewport: { width: 390, height: 844 } });

async function nearButton(page: Page, alertText: RegExp, button: RegExp, form: ReturnType<typeof createForm>) {
  const alert = form.getByRole("alert").filter({ hasText: alertText });
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport();
  const buttonBox = await form.getByRole("button", { name: button }).boundingBox();
  const alertBox = await alert.boundingBox();
  expect(buttonBox && alertBox).toBeTruthy();
  // The error sits directly below the pressed button, not somewhere else on the page.
  expect(alertBox!.y).toBeGreaterThanOrEqual(buttonBox!.y + buttonBox!.height - 2);
  expect(alertBox!.y - (buttonBox!.y + buttonBox!.height)).toBeLessThan(120);
}

test("P4: a double click on each submit button sends exactly one request", async ({ page }) => {
  const created = await countRequests(page, "**/api/v1/mocks");
  const added = await countRequests(page, "**/api/v1/mocks/*/endpoints");
  const previewed = await countRequests(page, "**/api/v1/import/openapi/preview");
  const imported = await countRequests(page, "**/api/v1/mocks/import");
  await open(page);

  await importForm(page).getByLabel("OpenAPI document").fill(openApiDocument(["/orders"]));
  await importForm(page).getByRole("button", { name: /Preview contract/ }).dblclick();
  await page.waitForTimeout(1200);
  expect(previewed.count).toBe(1);
  await page.getByRole("button", { name: /Create reviewed mock|Create mock from contract/ }).waitFor();
  await page.getByRole("button", { name: /Create reviewed mock|Create mock from contract/ }).dblclick();
  await page.waitForTimeout(1200);
  expect(imported.count).toBe(1);

  await open(page);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await createForm(page).getByRole("button", { name: "Create disposable mock" }).dblclick();
  await page.waitForTimeout(1200);
  expect(created.count).toBe(1);

  await open(page);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await createViaUi(page);
  await addForm(page).getByLabel("Path").fill("/second");
  await addForm(page).getByRole("button", { name: /^Add (route|endpoint)/ }).dblclick();
  await page.waitForTimeout(1200);
  expect(added.count).toBe(1);
});

test("P5: a network failure is caught and shown next to the button", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v1/mocks", (route) => route.abort("failed"));
  await open(page);
  await createForm(page).getByRole("button", { name: "Create disposable mock" }).click();
  await nearButton(page, /We could not reach Mocklet/, /Create disposable mock/, createForm(page));
  expect(errors).toEqual([]);
  // The user's input is kept.
  await expect(createForm(page).getByLabel("Path")).toHaveValue("/checkout/session");
});

test("P7: invalid JSON is held in the browser with a field message", async ({ page }) => {
  const created = await countRequests(page, "**/api/v1/mocks");
  await open(page);
  const form = createForm(page);
  await form.getByLabel("JSON response body", { exact: true }).fill('{"a":');
  await form.getByRole("button", { name: "Create disposable mock" }).click();
  await expect(form.getByText("This is not valid JSON. Check for missing quotes, commas, or brackets.")).toBeVisible();
  await expect(form.getByLabel("JSON response body", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("JSON response body", { exact: true })).toHaveValue('{"a":');
  await page.waitForTimeout(500);
  expect(created.count).toBe(0);
});

test("P2: preview errors and the import result appear where the user is looking", async ({ page }) => {
  await open(page);
  const form = importForm(page);
  await form.getByLabel("OpenAPI document").fill("not: [valid");
  await form.getByRole("button", { name: /Preview contract/ }).click();
  await nearButton(page, /We could not read this contract/, /Preview contract/, form);

  await form.getByLabel("OpenAPI document").fill(openApiDocument(["/orders"]));
  await form.getByRole("button", { name: /Preview contract/ }).click();
  const importButton = page.getByRole("button", { name: /Create reviewed mock|Create mock from contract/ });
  await importButton.click();
  const heading = page.getByRole("heading", { name: resultHeading });
  await expect(heading).toBeVisible();
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
});

test("P3: an add-route error appears next to the Add button", async ({ page }) => {
  await open(page);
  await createViaUi(page);
  const form = addForm(page);
  await form.getByLabel("Path").fill("/checkout/session");
  await form.getByRole("button", { name: /^Add (route|endpoint)/ }).click();
  await nearButton(page, /already has a route with that method and path/, /^Add (route|endpoint)/, form);
});
