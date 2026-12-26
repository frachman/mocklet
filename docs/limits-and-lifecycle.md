# Limits and lifecycle

Mocklet is intentionally disposable.

| Resource or setting | Current behavior |
| --- | --- |
| Resource lifetime | 24 hours |
| Routes per anonymous mock | 5 |
| Management request body (the whole JSON request, including the response body field) | 64 KiB |
| OpenAPI document/import body | 256 KiB |
| Artificial delay | 0–10,000 ms |
| Runtime rate limit | 120 requests per minute per tracked client |

Because the whole management request is limited to 64 KiB, a configured response
body can never reach the 1 MiB response-size check; in practice a response body
is under 64 KiB (under 256 KiB when it arrives through an OpenAPI import). The web form checks these limits before sending and
shows a message next to the field; the API remains the authority.

When a mock expires, its runtime and management operations are no longer
available. Create a new mock for a new test session. These values describe the
current service limits and may change as the product evolves.
