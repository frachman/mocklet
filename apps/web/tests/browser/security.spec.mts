import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { base, pgContainer } from "./helpers.mts";

// S2: mock responses are attacker-controlled bytes served from the same origin as the page that keeps the token.
// These tests prove the sandbox, nosniff and content type rules in a real browser behind the same-origin proxy.

type MockInit = { path: string; body: string; contentType: string; headers?: Record<string, string> };

async function createMock(request: APIRequestContext, init: MockInit) {
  const response = await request.post(`${base}/api/v1/mocks`, {
    data: { name: "s2", method: "GET", path: init.path, status_code: 200, content_type: init.contentType, body: init.body, headers: init.headers ?? {} },
  });
  expect(response.status()).toBe(201);
  const value = await response.json();
  return { key: value.public_key as string, token: value.management_token as string, url: `${base}/m/${value.public_key}${init.path}` };
}

const xhtml = (script: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>DOC</title></head><body><p id="p">hostile</p><script>${script}</script></body></html>`;
const hostileScript = `document.title='EXECUTED';try{document.title+=' '+localStorage.getItem('canary')}catch(e){document.title+=' storage:'+e.name}`;

async function plantCanary(page: import("@playwright/test").Page) {
  await page.goto("/m/none/none"); // any same-origin document; replaced below by the real app page
  await page.goto("/");
  await page.evaluate(() => window.localStorage.setItem("canary", "secret-token"));
}

test("application/xml holding an XHTML script does not run when opened directly and cannot reach localStorage", async ({ page, request }) => {
  const mock = await createMock(request, { path: "/doc", body: xhtml(hostileScript), contentType: "application/xml" });
  await plantCanary(page);
  const response = await page.goto(mock.url);
  expect(response?.headers()["content-security-policy"]).toBe("sandbox");
  expect(response?.headers()["x-content-type-options"]).toBe("nosniff");
  // The document is rendered as XHTML (so the test is meaningful) but its script did not run.
  await expect(page.locator("#p")).toHaveText("hostile");
  expect(await page.title()).toBe("DOC");
  // The sandbox gives the document an opaque origin: it cannot see the app's localStorage.
  expect(await page.evaluate(() => window.origin)).toBe("null");
  expect(await page.evaluate(() => { try { return window.localStorage.getItem("canary"); } catch (error) { return (error as Error).name; } })).toBe("SecurityError");
  await page.goto("/");
  expect(await page.evaluate(() => window.localStorage.getItem("canary"))).toBe("secret-token");
});

test("the same document in an iframe of the app page does not run and is not same-origin", async ({ page, request }) => {
  const mock = await createMock(request, { path: "/frame", body: xhtml(hostileScript + ";try{top.document.title='TOP-EXECUTED'}catch(e){}"), contentType: "application/xml" });
  await plantCanary(page);
  await page.evaluate((url) => new Promise<void>((resolve) => {
    const frame = document.createElement("iframe");
    frame.id = "hostile";
    frame.onload = () => resolve();
    frame.src = url;
    document.body.appendChild(frame);
  }), mock.url);
  const frame = page.frames().find((candidate) => candidate.url() === mock.url);
  expect(frame).toBeTruthy();
  expect(await frame!.title()).toBe("DOC");
  expect(await frame!.evaluate(() => window.origin)).toBe("null");
  expect(await page.title()).not.toContain("EXECUTED");
  // The app cannot read the frame document either: it is cross-origin from the app's point of view.
  expect(await page.evaluate(() => { const frame = document.getElementById("hostile") as HTMLIFrameElement; try { return frame.contentDocument === null ? "null" : "readable"; } catch { return "blocked"; } })).toMatch(/null|blocked/);
});

test("a mock URL used as a script source is refused, whatever its content type", async ({ page, request }) => {
  await plantCanary(page);
  for (const contentType of ["application/json", "text/plain", "application/xml", "application/octet-stream"]) {
    const mock = await createMock(request, { path: "/script.js", body: "window.__pwned = true; localStorage.setItem('pwned','1');", contentType });
    const outcome = await page.evaluate((url) => new Promise<string>((resolve) => {
      const script = document.createElement("script");
      script.src = url;
      script.onload = () => resolve(window.hasOwnProperty("__pwned") ? "executed" : "loaded-not-executed");
      script.onerror = () => resolve("refused");
      document.head.appendChild(script);
    }), mock.url);
    expect(outcome, contentType).toBe("refused");
    expect(await page.evaluate(() => window.localStorage.getItem("pwned"))).toBeNull();
  }
});

test("a mock URL cannot be registered as a service worker, even with Service-Worker-Allowed", async ({ page, request }) => {
  await plantCanary(page);
  for (const contentType of ["application/json", "text/plain", "application/xml", "application/octet-stream"]) {
    const mock = await createMock(request, { path: "/sw.js", body: "self.addEventListener('fetch',()=>{});", contentType, headers: { "Service-Worker-Allowed": "/" } });
    const outcome = await page.evaluate(async (url) => {
      try {
        await navigator.serviceWorker.register(url, { scope: "/" });
        return "registered";
      } catch (error) {
        return `refused:${(error as Error).name}`;
      }
    }, mock.url);
    expect(outcome, contentType).toMatch(/^refused:/);
  }
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

test("author headers cannot override sandbox, nosniff or Content-Type, in any letter case", async ({ request }) => {
  const mock = await createMock(request, {
    path: "/h",
    body: "{}",
    contentType: "application/json",
    headers: { "content-security-policy": "default-src *", "X-CONTENT-TYPE-OPTIONS": "x", "CONTENT-TYPE": "text/html", Location: "https://example.invalid/" },
  });
  const response = await request.get(mock.url);
  expect(response.headers()["content-security-policy"]).toBe("sandbox");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["content-type"]).toBe("application/json");
});

test("404 and HEAD/OPTIONS under /m/ carry both headers through the proxy", async ({ request }) => {
  const created = await createMock(request, { path: "/known", body: "{}", contentType: "application/json" });
  const probes = [
    await request.get(`${base}/m/ffffffffffffffffffffffff/none`),
    await request.get(`${base}/m/${created.key}/unknown-route`),
    await request.get(`${base}/m/${created.key}`),
    await request.fetch(created.url, { method: "HEAD" }),
    await request.fetch(created.url, { method: "OPTIONS" }),
  ];
  for (const response of probes) {
    expect(response.headers()["content-security-policy"], `${response.status()} ${response.url()}`).toBe("sandbox");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  }
});

const forbidden = ["clear-site-data", "set-cookie", "set-cookie2"];

function setStoredHeaders(key: string, headers: Record<string, string>) {
  if (!/^[0-9a-f]{24}$/.test(key)) throw new Error("unexpected key");
  const json = JSON.stringify(headers).replaceAll("'", "''");
  execFileSync("docker", ["exec", pgContainer, "psql", "-q", "-U", "mocklet", "-d", "mocklet", "-c",
    `UPDATE mock_endpoints SET headers = '${json}'::jsonb WHERE mock_api_id = (SELECT id FROM mock_apis WHERE public_key = '${key}')`]);
}

async function expectCanarySurvives(page: import("@playwright/test").Page, url: string) {
  await plantCanary(page);
  await page.evaluate(() => { document.cookie = "cookiecanary=1; path=/"; });
  const fetched = await page.evaluate((target) => fetch(target).then((response) => ({ status: response.status, headers: [...response.headers.keys()] })), url);
  expect(fetched.status).toBe(200);
  for (const name of forbidden) expect(fetched.headers, `fetched response has ${name}`).not.toContain(name);
  expect(await page.evaluate(() => window.localStorage.getItem("canary")), "after a same-origin fetch").toBe("secret-token");
  const navigated = await page.goto(url);
  for (const name of forbidden) expect(Object.keys(navigated!.headers()), `navigated response has ${name}`).not.toContain(name);
  await page.goto("/");
  expect(await page.evaluate(() => window.localStorage.getItem("canary")), "after navigating to the mock").toBe("secret-token");
  const cookies = await page.evaluate(() => document.cookie);
  expect(cookies).toContain("cookiecanary=1");
  expect(cookies).not.toContain("evil");
}

const hostileHeaders = { "Clear-Site-Data": '"*"', " set-cookie ": "evil=1; Path=/", "SET-COOKIE2": "evil2=1", "X-Fixture": "kept" };

test("a hostile mock cannot be created with Clear-Site-Data or cookie headers (any case, with spaces)", async ({ request }) => {
  for (const name of ["Clear-Site-Data", "clear-site-data", " CLEAR-SITE-DATA ", "Set-Cookie", " set-cookie2 "]) {
    const response = await request.post(`${base}/api/v1/mocks`, {
      data: { name: "s2", method: "GET", path: "/csd", status_code: 200, content_type: "application/json", body: "{}", headers: { [name]: '"*"' } },
    });
    expect(response.status(), name).toBe(400);
    expect(await response.text()).toContain("unsafe");
  }
});

test("Clear-Site-Data and cookie headers stored directly in the database are dropped: localStorage and cookies survive a fetch and a navigation", async ({ page, request }) => {
  const mock = await createMock(request, { path: "/csd", body: "{}", contentType: "application/json", headers: { "X-Fixture": "kept" } });
  setStoredHeaders(mock.key, hostileHeaders);
  const stored = execFileSync("docker", ["exec", pgContainer, "psql", "-q", "-t", "-A", "-U", "mocklet", "-d", "mocklet", "-c",
    `SELECT headers::text FROM mock_endpoints WHERE mock_api_id = (SELECT id FROM mock_apis WHERE public_key = '${mock.key}')`]).toString();
  expect(stored.toLowerCase()).toContain("clear-site-data"); // the row really holds the hostile header
  await expectCanarySurvives(page, mock.url);
  const direct = await request.get(mock.url);
  expect(direct.headers()["x-fixture"]).toBe("kept");
});

test("rate limited answers (429) carry both headers", async ({ request }) => {
  test.setTimeout(150000);
  let limited: Awaited<ReturnType<APIRequestContext["get"]>> | undefined;
  for (let index = 0; index < 140 && !limited; index += 1) {
    const response = await request.get(`${base}/m/ffffffffffffffffffffffff/rate`);
    if (response.status() === 429) limited = response;
  }
  expect(limited, "expected a 429 after the per-minute window limit").toBeTruthy();
  expect(limited!.headers()["content-security-policy"]).toBe("sandbox");
  expect(limited!.headers()["x-content-type-options"]).toBe("nosniff");
  // The limiter is shared by every client behind the proxy: wait for the window to pass so later tests are not affected.
  await new Promise((resolve) => setTimeout(resolve, 61000));
});

test("a database outage is a 500 for management calls, not a 401", async ({ request }) => {
  test.setTimeout(120000);
  const created = await createMock(request, { path: "/outage", body: "{}", contentType: "application/json" });
  const ok = await request.get(`${base}/api/v1/mocks/${created.key}`, { headers: { "X-Management-Token": created.token } });
  expect(ok.status()).toBe(200);
  const wrong = await request.get(`${base}/api/v1/mocks/${created.key}`, { headers: { "X-Management-Token": "x".repeat(43) } });
  expect(wrong.status()).toBe(401);
  execFileSync("docker", ["stop", pgContainer]);
  try {
    const down = await request.get(`${base}/api/v1/mocks/${created.key}`, { headers: { "X-Management-Token": created.token } });
    expect(down.status()).toBe(500);
    expect(await down.text()).not.toMatch(/connection|refused|postgres|dial/i);
  } finally {
    execFileSync("docker", ["start", pgContainer]);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const state = await request.get(`${base}/api/v1/mocks/${created.key}`, { headers: { "X-Management-Token": created.token } });
      if (state.status() === 200) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  const back = await request.get(`${base}/api/v1/mocks/${created.key}`, { headers: { "X-Management-Token": created.token } });
  expect(back.status()).toBe(200);
});
