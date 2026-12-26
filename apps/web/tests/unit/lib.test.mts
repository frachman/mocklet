import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { asCreated, describe, text } from "../../app/lib/api";
import { curlCommand, routeUrl, shellQuote, withSampleValues } from "../../app/lib/curl";
import { formatExpiry } from "../../app/lib/format";
import { contractTooLarge, messages, parseStatus, requestTooLarge, validateJsonBody, validatePath } from "../../app/lib/validation";

const key = "0123456789abcdef01234567";
const token = "A".repeat(43);
const future = "2099-01-01T00:00:00.123456Z";

test("path rules match the API pattern", () => {
  for (const ok of ["/checkout/session", "/users/{id}", "/a", "/a.b_c~d-e", "/x:y@z", "/it's"]) assert.equal(validatePath(ok), null, ok);
  for (const bad of ["", "/", "checkout", "/a b", "/a?b=1", "/a#b", "/a\"b", "/a<b", "/a|b", "/a[b]", "/é", "/a\nb"]) assert.equal(validatePath(bad), messages.invalidPath, JSON.stringify(bad));
});

test("status code must be a whole number from 100 to 599", () => {
  assert.deepEqual(parseStatus("200"), { value: 200 });
  assert.deepEqual(parseStatus(" 599 "), { value: 599 });
  for (const bad of ["", "0", "99", "600", "200.5", "-1", "abc", "1e2", "0200x", "1000"]) assert.deepEqual(parseStatus(bad), { error: messages.invalidStatus }, bad);
});

test("JSON body: empty allowed, anything else must parse", () => {
  for (const ok of ["", "   ", "{}", "[]", '"text"', "123", "null", '{"a":[1,2,{"b":true}]}']) assert.equal(validateJsonBody(ok), null, ok);
  for (const bad of ['{"a":', "{'a':1}", "{a:1}", "[1,]", "undefined", '{"a":1} x']) assert.equal(validateJsonBody(bad), messages.invalidJson, bad);
});

test("request and contract size are measured in bytes", () => {
  assert.equal(requestTooLarge({ body: "a".repeat(1000) }), false);
  assert.equal(requestTooLarge({ body: "a".repeat(64 * 1024) }), true);
  // 20,000 three-byte characters are under 64 KiB as characters but over it as bytes.
  assert.equal(requestTooLarge({ body: "€".repeat(22000) }), true);
  assert.equal(contractTooLarge("a".repeat(256 * 1024)), false);
  assert.equal(contractTooLarge("a".repeat(256 * 1024 + 1)), true);
});

test("shellQuote survives a hostile path in a real POSIX shell", () => {
  const hostile = ["/a'; touch /tmp/mocklet-pwned; echo '", "/$(touch /tmp/mocklet-pwned)", "/`id`", "/a&b;c|d>e<f", "/it's/{id}", "/a\\b\"c"];
  for (const path of hostile) {
    const out = execFileSync("sh", ["-c", `printf %s ${shellQuote(path)}`]).toString();
    assert.equal(out, path);
  }
  assert.throws(() => execFileSync("test", ["-e", "/tmp/mocklet-pwned"]));
});

test("curl command uses the method, quotes the URL and never carries a token", () => {
  const url = routeUrl("http://127.0.0.1:13100", key, "/orders/{id}/items/{item}");
  assert.equal(url, `http://127.0.0.1:13100/m/${key}/orders/sample/items/sample`);
  const command = curlCommand("POST", url);
  assert.equal(command, `curl -X POST '${url}'`);
  assert.ok(!command.includes(token) && !/token/i.test(command));
  assert.equal(withSampleValues("/a/{b}/c"), "/a/sample/c");
});

test("API answers become the approved texts", () => {
  const http = (status: number, body = "") => ({ kind: "http" as const, status, text: body });
  assert.equal(describe("create", { kind: "network" }).message, "We could not reach Mocklet. Check your connection and try again.");
  assert.equal(describe("add", http(401, "unauthorized")).unauthorized, true);
  assert.equal(describe("add", http(401, "unauthorized")).message, text.unauthorized);
  assert.equal(describe("create", http(429, "rate limit exceeded")).message, "Too many requests. Wait a minute, then try again.");
  for (const status of [500, 502, 503, 504]) assert.equal(describe("create", http(status, "<html>Bad gateway</html>")).message, "Something went wrong on our side. Try again.");
  assert.equal(describe("add", http(409, "method and path already exist")).duplicate, true);
  assert.equal(describe("add", http(409, "method and path already exist")).message, "This mock already has a route with that method and path.");
  assert.equal(describe("add", http(409, "anonymous mock route limit reached")).routeLimit, true);
  assert.equal(describe("add", http(409, "anonymous mock route limit reached")).message, "This mock has reached its 5-route limit. Create another mock to add more.");
  assert.equal(describe("create", http(400, "status_code must be between 100 and 599")).message, "Use a status code from 100 to 599.");
  assert.match(describe("create", http(400, "path must be an absolute route path")).message, /^Start the path with \//);
});

test("OpenAPI preview and import failures", () => {
  const http = (status: number, body: string) => ({ kind: "http" as const, status, text: body });
  const unreadable = describe("preview", http(400, "invalid OpenAPI document: yaml: line 2"));
  assert.equal(unreadable.message, "We could not read this contract. Check that it is a valid OpenAPI 3.x document.");
  assert.equal(unreadable.technical, "invalid OpenAPI document: yaml: line 2");
  assert.equal(describe("preview", http(400, "OpenAPI validation failed: x")).technical, "OpenAPI validation failed: x");
  assert.equal(describe("preview", http(400, "document is limited to 256 KiB")).message, "This contract is too large. Keep it under 256 KiB.");
  assert.equal(describe("preview", http(400, "OpenAPI import is limited to 5 endpoints")).message, "This contract has more than 5 routes. Remove some routes and try again.");
  assert.equal(describe("preview", http(400, "OpenAPI document contains no supported response routes")).message, "We found no supported responses in this contract.");
  assert.equal(describe("import", http(400, "content_type is not allowed")).message, "This contract uses a response type that Mocklet does not support.");
  const other = describe("preview", http(400, 'unsupported path "/a b"'));
  assert.equal(other.message, "We could not complete this request. Check the details and try again.");
  assert.equal(other.technical, 'unsupported path "/a b"');
  // HTML from a proxy is never shown as technical details.
  assert.equal(describe("create", http(404, "<!DOCTYPE html><html></html>")).technical, undefined);
});

test("API result shapes are checked before they reach state", () => {
  const form = asCreated({ public_key: key, management_token: token, expires_at: future, endpoint: { method: "GET", path: "/a", status_code: 200 } });
  assert.deepEqual(form?.routes.map((route) => route.path), ["/a"]);
  const imported = asCreated({ public_key: key, management_token: token, expires_at: future, endpoints: [{ method: "GET", path: "/a", status_code: 200 }, { method: "POST", path: "/b", status_code: 201 }] });
  assert.equal(imported?.routes.length, 2);
  assert.equal(asCreated({ public_key: key }), null);
  assert.equal(asCreated({ public_key: key, management_token: token, expires_at: future, endpoints: "nope" }), null);
  assert.equal(asCreated(null), null);
});

test("expiry is shown in a readable local format, not ISO", () => {
  const shown = formatExpiry("2026-12-26T09:30:00Z", "en-US");
  assert.match(shown, /Dec 26, 2026/);
  assert.doesNotMatch(shown, /T\d\d:|Z$/);
  assert.equal(formatExpiry("garbage"), "garbage");
});
