# Security baseline

Mock definitions and request traffic are untrusted. Management tokens are returned once at creation and stored only as SHA-256 hashes. Public keys are separate from management capability. Resources expire after 24 hours. Management input, imported documents, response size, and artificial delay are bounded.

The service does not execute user code, proxy requests, render response bodies as trusted HTML, or support permanent resources. Endpoint response content types are allowlisted to JSON, plain text, XML, form-encoded, and binary content; HTML and other active text types are rejected. Public runtime responses include `X-Content-Type-Options: nosniff` and a sandbox content-security policy.

Anonymous landing-view telemetry requires the exact JSON sentinel `{"source":"landing"}`. It contains no visitor identifier, cookie, or payload data. Usage counters are buffered in memory and flushed periodically, so the public runtime path does not wait for a database write on every request.

Scenario names are data values only. They select stored deterministic responses and cannot execute code, expressions, templates, or outbound requests. Unknown scenario names fall back to the endpoint default response.

The initial browser API surface allows credential-free CORS (`Access-Control-Allow-Origin: *`) for `GET`, `POST`, and `OPTIONS`, with the `Content-Type`, `X-Management-Token`, and `Authorization` request headers; management authorization remains an explicit token header and is not cookie-based. That answer applies to the management API (`/api/`), which is unchanged: a browser page on another origin cannot call it with `PUT`, `PATCH`, or `DELETE`.

Mock runtime URLs (`/m/...`) answer cross-origin preflight requests more widely, because a mock stands in for someone else's API and a browser page under test must be able to call it. When a browser on another origin asks permission with an `OPTIONS` request, Mocklet allows `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, and `OPTIONS`, and allows the request headers `Content-Type`, `Authorization`, `Accept`, and `X-Mocklet-Scenario` plus any other header the browser says it will send (at most 32 well-formed names, and only if the request lists less than 1 KiB of them). The answer is cached by the browser for ten minutes. Runtime responses carry no credentials or cookies, so this exposes nothing beyond the public mock. Real responses from `/m/` keep the same CORS headers as before.

Mock response headers cannot include `Clear-Site-Data`, `Set-Cookie`, or `Set-Cookie2`, and the sandbox headers on `/m/` responses cannot be overridden (see [Routes and responses](routes-and-responses.md)). The Mocklet web app stores the active management token in the browser's local storage; see [Management token](management-token.md).

For management calls, `401` means the token is missing or wrong, and `500` means the service could not check it (for example a database failure).
