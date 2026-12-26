import { expect, test, type Page } from "@playwright/test";
import { createViaUi, importForm, open, openApiDocument } from "./helpers.mts";

// Review round 1: focus after "Keep current mock" / Escape, and the import preview coming into view.

const fiveRoutes = ["/a", "/b", "/c", "/d", "/e"];

async function previewFiveRoutes(page: Page) {
  const form = importForm(page);
  await form.getByLabel("OpenAPI document").fill(openApiDocument(fiveRoutes));
  await form.getByRole("button", { name: /Preview contract/ }).click();
  return page.getByRole("heading", { name: "5 routes ready to review" });
}

test.describe("focus returns to the button after the confirmation", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Create another mock: Keep current mock and Escape (keyboard only)", async ({ page }) => {
    await open(page);
    await createViaUi(page);
    const another = page.getByRole("button", { name: "Create another mock" });
    const keep = page.getByRole("button", { name: "Keep current mock" });
    await another.focus();
    await page.keyboard.press("Enter");
    await expect(keep).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(keep).toHaveCount(0);
    await expect(another).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(keep).toBeFocused();
    await page.keyboard.press("Enter"); // activates "Keep current mock"
    await expect(another).toBeFocused();
    // Nothing was forgotten.
    await expect(page.getByRole("heading", { name: /Your mock API is ready|Mock API created/ })).toBeVisible();
  });

  test("Create mock from contract: Keep current mock and Escape (keyboard only)", async ({ page }) => {
    await open(page);
    await createViaUi(page);
    const heading = await previewFiveRoutes(page);
    await expect(heading).toBeVisible();
    const importButton = page.getByRole("button", { name: "Create mock from contract" });
    await importButton.focus();
    await page.keyboard.press("Enter");
    const keep = page.getByRole("button", { name: "Keep current mock" }).last();
    await expect(keep).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(importButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(keep).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(importButton).toBeFocused();
  });
});

for (const [width, height] of [[320, 640], [390, 844], [1440, 844]] as const) {
  test.describe(`import preview comes into view at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("after a successful preview the heading and the first routes are in view; focus and typing are not disturbed", async ({ page }) => {
      await open(page);
      const form = importForm(page);
      const textarea = form.getByLabel("OpenAPI document");
      await textarea.fill(openApiDocument(fiveRoutes));
      const previewButton = form.getByRole("button", { name: /Preview contract/ });
      // The button sits at the bottom edge of the screen, so whatever appears below it starts off screen.
      await previewButton.evaluate((element) => {
  // Scroll so the button's bottom edge is 24 px above the bottom of the screen, as when a person has just scrolled down to it.
  const bottom = element.getBoundingClientRect().bottom + window.scrollY;
  window.scrollTo({ top: bottom - (window.innerHeight - 24), behavior: "instant" });
});
      const heading = page.getByRole("heading", { name: "5 routes ready to review" });
      await previewButton.click();
      await expect(heading).toBeAttached();
      // The message may be below the fold right after the click; wait for the (smooth) scroll to land.
      await expect(heading).toBeInViewport({ ratio: 1, timeout: 5000 });
      await expect.poll(async () => (await heading.boundingBox())!.y, { timeout: 5000 }).toBeGreaterThanOrEqual(0);
      const box = (await heading.boundingBox())!;
      console.log(`MEASURE preview ${width}x${height} headingViewportTop=${Math.round(box.y)} headingBottom=${Math.round(box.y + box.height)} scrollY=${await page.evaluate(() => Math.round(scrollY))}`);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      // Focus was not moved into the preview by the scroll.
      await expect(page.locator("#openapi-import section.result :focus")).toHaveCount(0);
      // Typing still works: the caret stays in the field, and the stale preview goes away.
      await textarea.focus();
      await page.keyboard.type("# x");
      await expect(textarea).toBeFocused();
      await expect(textarea).toHaveValue(/# x$/);
      await expect(heading).toHaveCount(0);
    });
  });
}

test.describe("reduced motion", () => {
  test.use({ viewport: { width: 1440, height: 844 }, reducedMotion: "reduce" });

  test("the preview jumps into view without smooth scrolling", async ({ page }) => {
    await open(page);
    const form = importForm(page);
    await form.getByLabel("OpenAPI document").fill(openApiDocument(fiveRoutes));
    await form.getByRole("button", { name: /Preview contract/ }).evaluate((element) => {
  // Scroll so the button's bottom edge is 24 px above the bottom of the screen, as when a person has just scrolled down to it.
  const bottom = element.getBoundingClientRect().bottom + window.scrollY;
  window.scrollTo({ top: bottom - (window.innerHeight - 24), behavior: "instant" });
});
    await form.getByRole("button", { name: /Preview contract/ }).click();
    const heading = page.getByRole("heading", { name: "5 routes ready to review" });
    await expect(heading).toBeInViewport({ ratio: 1, timeout: 1500 });
  });
});
