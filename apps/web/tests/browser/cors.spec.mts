import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { base } from "./helpers.mts";

// Cross-origin use of mocks: a page on another origin calls /m/ with every method and custom headers.
// The foreign origin is a throwaway local server on a random port, so the test does not depend on any other service.

let foreign: Server;
let foreignOrigin = "";
test.beforeAll(async () => {
  foreign = createServer((_, response) => { response.setHeader("Content-Type", "text/html"); response.end("<!doctype html><title>foreign</title><p>foreign origin</p>"); });
  await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));
  foreignOrigin = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`;
});
test.afterAll(async () => { await new Promise((resolve) => foreign.close(resolve)); });

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

async function createMock(request: APIRequestContext) {
  const endpoints = methods.map((method) => ({
    method, path: "/c/{id}", status_code: method === "DELETE" ? 204 : 200, content_type: "application/json", body: method === "DELETE" ? "" : `{"method":"${method}","scenario":"base"}`,
    scenarios: method === "GET" ? [
      { name: "ok", is_default: true, status_code: 200, content_type: "application/json", body: '{"method":"GET","scenario":"ok"}' },
      { name: "boom", is_default: false, status_code: 200, content_type: "application/json", body: '{"method":"GET","scenario":"boom"}' },
    ] : [],
  }));
  const response = await request.post(`${base}/api/v1/mocks/import`, { data: { name: "cors", endpoints } });
  expect(response.status(), await response.text()).toBe(201);
  const value = await response.json();
  return { key: value.public_key as string, token: value.management_token as string };
}

type Outcome = { received: boolean; status?: number; body?: string; error?: string };
async function crossOriginFetch(page: Page, url: string, method: string, headers: Record<string, string>, body?: string): Promise<Outcome> {
  return page.evaluate(async ([target, verb, extra, payload]) => {
    try {
      const response = await fetch(target as string, { method: verb as string, headers: extra as Record<string, string>, body: (payload as string | undefined) });
      return { received: true, status: response.status, body: await response.text() };
    } catch (error) {
      return { received: false, error: String(error) };
    }
  }, [url, method, headers, body]);
}

const clientHeaders = { "Content-Type": "application/json", Authorization: "Bearer demo-token", "X-Api-Key": "demo-key", "X-Request-Id": "req-1" };

test.describe("a page on another origin calls a mock", () => {
  test("every method works with Content-Type, Authorization, X-Mocklet-Scenario and a custom header", async ({ page, request }) => {
    const mock = await createMock(request);
    await page.goto(foreignOrigin);
    expect(new URL(page.url()).origin).not.toBe(new URL(base).origin);
    for (const method of methods) {
      const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
      const outcome = await crossOriginFetch(page, `${base}/m/${mock.key}/c/42`, method, { ...clientHeaders, "X-Mocklet-Scenario": "ok" }, hasBody ? "{}" : undefined);
      expect(outcome, method).toMatchObject({ received: true, status: method === "DELETE" ? 204 : 200 });
      if (method !== "DELETE") expect(JSON.parse(outcome.body!).method).toBe(method);
    }
  });

  test("X-Mocklet-Scenario selects a scenario from the other origin", async ({ page, request }) => {
    const mock = await createMock(request);
    await page.goto(foreignOrigin);
    const boom = await crossOriginFetch(page, `${base}/m/${mock.key}/c/1`, "GET", { "X-Mocklet-Scenario": "boom" });
    expect(JSON.parse(boom.body!)).toEqual({ method: "GET", scenario: "boom" });
    const def = await crossOriginFetch(page, `${base}/m/${mock.key}/c/1`, "GET", {});
    expect(JSON.parse(def.body!).scenario).toBe("ok");
  });

  test("an unknown route is a readable 404 from the other origin", async ({ page, request }) => {
    const mock = await createMock(request);
    await page.goto(foreignOrigin);
    const outcome = await crossOriginFetch(page, `${base}/m/${mock.key}/nothing/here`, "PUT", { "Content-Type": "application/json", "X-Mocklet-Scenario": "ok" }, "{}");
    expect(outcome).toMatchObject({ received: true, status: 404 });
  });

  test("the management API stays blocked for PUT and DELETE from the other origin", async ({ page, request }) => {
    const mock = await createMock(request);
    await page.goto(foreignOrigin);
    const messages: string[] = [];
    page.on("console", (message) => { if (message.type() === "error") messages.push(message.text()); });
    for (const [method, path] of [["PUT", `/api/v1/mocks/${mock.key}/endpoints/00000000-0000-0000-0000-000000000000`], ["DELETE", `/api/v1/mocks/${mock.key}/endpoints/00000000-0000-0000-0000-000000000000`], ["DELETE", `/api/v1/mocks/${mock.key}`]] as const) {
      const outcome = await crossOriginFetch(page, `${base}${path}`, method, { "X-Management-Token": mock.token, "Content-Type": "application/json" }, method === "PUT" ? "{}" : undefined);
      expect(outcome, `${method} ${path}`).toMatchObject({ received: false });
    }
    expect(messages.some((text) => /Method (PUT|DELETE) is not allowed by Access-Control-Allow-Methods/.test(text))).toBe(true);
    // Nothing was changed on the server: the token still reads the mock.
    expect((await request.get(`${base}/api/v1/mocks/${mock.key}`, { headers: { "X-Management-Token": mock.token } })).status()).toBe(200);
  });
});

test.describe("preflight headers", () => {
  const apiHeaders = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "Content-Type, X-Management-Token, Authorization",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };

  async function preflight(request: APIRequestContext, path: string, method: string, requested?: string) {
    return request.fetch(`${base}${path}`, { method: "OPTIONS", headers: { Origin: foreignOrigin, "Access-Control-Request-Method": method, ...(requested ? { "Access-Control-Request-Headers": requested } : {}) } });
  }

  test("/m/ preflight lists all five methods, the base headers and what the browser asked for", async ({ request }) => {
    for (const method of methods) {
      const response = await preflight(request, "/m/aaaaaaaaaaaaaaaaaaaaaaaa/c/1", method, "x-api-key, X-Request-Id");
      expect(response.status()).toBe(204);
      const headers = response.headers();
      expect(headers["access-control-allow-origin"]).toBe("*");
      expect(headers["access-control-allow-methods"]).toBe("GET, POST, PUT, PATCH, DELETE, OPTIONS");
      expect(headers["access-control-allow-headers"]).toBe("Content-Type, Authorization, Accept, X-Mocklet-Scenario, x-api-key, X-Request-Id");
      expect(headers["access-control-max-age"]).toBe("600");
      expect(headers["vary"]).toContain("Access-Control-Request-Headers");
      expect(headers["content-security-policy"]).toBe("sandbox");
      expect(headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  test("/api/ preflight answers are exactly as before, for any method asked", async ({ request }) => {
    for (const path of ["/api/v1/mocks", "/api/v1/mocks/aaaaaaaaaaaaaaaaaaaaaaaa", "/api/v1/mocks/aaaaaaaaaaaaaaaaaaaaaaaa/endpoints/x", "/api/v1/mocks/m/x", "/api/v1/import/openapi/preview", "/api/v1/mocks/import"]) {
      for (const method of ["PUT", "DELETE", "POST"]) {
        const response = await preflight(request, path, method, "x-api-key, x-mocklet-scenario");
        expect(response.status(), path).toBe(204);
        const headers = response.headers();
        for (const [name, value] of Object.entries(apiHeaders)) expect(headers[name], `${path} ${name}`).toBe(value);
        expect(headers["access-control-max-age"], path).toBeUndefined();
        expect(headers["vary"], path).toBeUndefined();
        expect(headers["content-security-policy"], path).toBeUndefined();
      }
    }
  });

  test("a dot-segment path cannot borrow the /m/ answer for /api/ (raw request)", async () => {
    const answer = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
      const target = new URL(base);
      const outgoing = httpRequest({ host: target.hostname, port: target.port, method: "OPTIONS", path: "/m/../api/v1/mocks/aaaaaaaaaaaaaaaaaaaaaaaa", headers: { Origin: foreignOrigin, "Access-Control-Request-Method": "DELETE" } }, (response) => { resolve({ status: response.statusCode!, headers: response.headers }); response.resume(); });
      outgoing.on("error", reject);
      outgoing.end();
    });
    expect(answer.headers["access-control-allow-methods"] ?? "GET, POST, OPTIONS").toBe("GET, POST, OPTIONS");
    expect(String(answer.headers["access-control-allow-methods"] ?? "")).not.toContain("DELETE");
  });
});
