import { execFileSync } from "node:child_process";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

export const base = process.env.MOCKLET_BASE_URL ?? "http://127.0.0.1:3000";
// Where the API answers. Same as base behind the proxy; set it when the page is served by a dev server on another port.
export const apiBase = process.env.MOCKLET_API_URL ?? base;
export const pgContainer = process.env.MOCKLET_PG_CONTAINER ?? "mocklet-test-pg";
export const storageKey = "mocklet.activeMock";

export const widths = [320, 390, 1440] as const;
export const heights: Record<number, number> = { 320: 640, 390: 844, 1440: 900 };

export type Created = { key: string; token: string; expiresAt: string };

export async function createViaApi(request: APIRequestContext, path = "/checkout/session", body = '{"ok":true}'): Promise<Created> {
  const response = await request.post(`${apiBase}/api/v1/mocks`, { data: { name: "test", method: "GET", path, status_code: 200, content_type: "application/json", body } });
  expect(response.status()).toBe(201);
  const value = await response.json();
  return { key: value.public_key, token: value.management_token, expiresAt: value.expires_at };
}

export async function addRouteViaApi(request: APIRequestContext, created: Created, method: string, path: string) {
  const response = await request.post(`${apiBase}/api/v1/mocks/${created.key}/endpoints`, { headers: { "X-Management-Token": created.token }, data: { name: "e", method, path, status_code: 200, content_type: "application/json", body: "{}" } });
  expect(response.status()).toBe(201);
}

/** Seeds localStorage before any page script runs (also on reload). */
export async function seedStorage(page: Page, values: Record<string, string>) {
  await page.addInitScript((entries) => {
    if (window.sessionStorage.getItem("__seeded")) return;
    window.sessionStorage.setItem("__seeded", "1");
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value);
  }, values);
}

export function storedValue(created: Created) {
  return JSON.stringify({ v: 1, key: created.key, token: created.token, expiresAt: created.expiresAt });
}

/** Expires a mock in the preview database so the API answers 401 (management) and 404 (runtime). */
export function expireInDatabase(key: string) {
  if (!/^[0-9a-f]{24}$/.test(key)) throw new Error("unexpected key");
  execFileSync("docker", ["exec", pgContainer, "psql", "-q", "-U", "mocklet", "-d", "mocklet", "-c", `UPDATE mock_apis SET expires_at = now() - interval '1 minute' WHERE public_key = '${key}'`]);
}

export function createForm(page: Page): Locator {
  return page.locator("form", { has: page.getByRole("button", { name: /Create disposable mock|Creating mock/ }) });
}
export function addForm(page: Page): Locator {
  return page.locator("form", { has: page.getByRole("button", { name: /^(Add route|Add endpoint|Adding route)/ }) });
}
export function importForm(page: Page): Locator {
  return page.locator("form", { has: page.getByRole("button", { name: /Preview contract|Reading contract/ }) });
}

export const resultHeading = /Your mock API is ready|Mock API created/;

export async function createViaUi(page: Page) {
  await page.getByRole("button", { name: "Create disposable mock" }).click();
  await expect(page.getByText(resultHeading).first()).toBeVisible();
}

export function openApiDocument(paths: string[], status = 200): string {
  const entries = paths.map((path) => `  ${path}:\n    get:\n${[...path.matchAll(/\{(\w+)\}/g)].map((m) => `      parameters:\n        - name: ${m[1]}\n          in: path\n          required: true\n          schema:\n            type: string\n`).join("")}      responses:\n        "${status}":\n          description: ok\n          content:\n            application/json:\n              example: {"ok": true}\n`);
  return `openapi: 3.0.3\ninfo:\n  title: Test\n  version: 1.0.0\npaths:\n${entries.join("")}`;
}

/** Count POST requests whose URL matches the pattern while still letting them through. */
export async function countRequests(page: Page, pattern: string, method = "POST") {
  const counter = { count: 0 };
  await page.route(pattern, async (route) => {
    if (route.request().method() === method) counter.count += 1;
    await route.continue();
  });
  return counter;
}

export async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll("body *"))) {
      if (element.closest("pre")) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.right > window.innerWidth + 1) offenders.push(`${element.tagName.toLowerCase()}.${String((element as HTMLElement).className)}`);
    }
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, offenders: Array.from(new Set(offenders)).slice(0, 12) };
  });
}

/** Geometry of the first element matching the selector, in document and viewport space. */
export async function box(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, viewportTop: rect.top, viewportBottom: rect.bottom, left: rect.left, right: rect.right };
  });
}

/** Opens the page and waits until React has hydrated, so typing is not overwritten by hydration. */
export async function open(page: Page, path = "/") {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}
