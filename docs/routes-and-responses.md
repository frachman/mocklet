# Routes and responses

Each route defines an HTTP method, path, status code, response body, content
type, optional response headers, and optional delay.

## Methods and paths

Supported methods are `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. Paths must be
absolute, such as `/users/{id}`. A path segment enclosed in braces matches one
segment at runtime; other segments match literally. The first matching route
for the request method is used.

An anonymous mock can contain up to five routes. A duplicate method and path is
rejected instead of silently replacing the existing route.

## Response fields

```json
{
  "method": "GET",
  "path": "/users/{id}",
  "status_code": 200,
  "content_type": "application/json",
  "headers": {"X-Fixture": "mocklet"},
  "body": "{\"id\":\"demo\"}",
  "delay_ms": 0
}
```

Status codes must be between 100 and 599. Supported content types are JSON,
plain text, XML, form-encoded, and binary content. The whole management request,
including the response body, is limited to 64 KiB (256 KiB for an OpenAPI
import), and delays to 10 seconds.

## Response headers

Headers you set are added to the mock response, with these exceptions:

- `Clear-Site-Data`, `Set-Cookie`, and `Set-Cookie2` are refused. Creating,
  updating, or importing a route that sets one of them fails with `400`, in any
  letter case. Mock responses share an origin with the web app, so a mock must
  not be able to clear or write that origin's storage or cookies.
- `Content-Length`, `Transfer-Encoding`, and `Connection` are also refused,
  because the service owns them.
- `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and the
  content type are always set by the service and cannot be overridden. They are
  also present on `404`, `429`, and preflight answers under `/m/`.

## Calling a mock from a browser

A page on another origin can call a mock's runtime URL with any supported method
(`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) and with custom request headers,
including `X-Mocklet-Scenario`. The browser first sends a preflight `OPTIONS`
request; Mocklet answers it for runtime URLs only. The management API does not
change: calls to it from another origin still use the narrower `GET`, `POST`,
and `OPTIONS` answer. See [Security baseline](security.md).

Use `PUT` to update a route and `DELETE` to remove it. Management operations
require the mock's management token.
