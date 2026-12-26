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

Use `PUT` to update a route and `DELETE` to remove it. Management operations
require the mock's management token.
