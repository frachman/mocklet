# Management token

The management token authorizes changes and reads for one disposable mock.
It is returned once when the mock is created or imported. Mocklet stores only a
SHA-256 hash, so the original token cannot be recovered from the service.

Send it with either header when calling management endpoints:

```bash
curl -sS \
  -H "X-Management-Token: $MANAGEMENT_TOKEN" \
  'https://mocklet.mikrolyt.com/api/v1/mocks/PUBLIC_KEY'
```

The `Authorization: Bearer ...` form is also accepted. Keep the token in a
local secret store or environment variable. Never put it in a browser bundle,
runtime URL, logs, screenshots, or source control.

## Token saved in the browser

The Mocklet web app keeps the active mock (its public key, management token,
and expiry) in this browser's local storage so the result card survives a page
reload. Anyone who can use this browser profile can read that token, so avoid
the web app on a shared or untrusted profile. If the browser blocks local
storage, the card warns you to copy the token immediately, because it will not
survive a reload.

The saved token is forgotten when the mock expires, when the API answers `401`
for it, and when you choose "Create another mock" and confirm with "Forget and
continue". After it is forgotten you can no longer manage that mock from the
browser, so copy the token with its copy button if you need it later. The result
card has copy buttons for the runtime URL, the token, the example `curl`
command, and each route URL.

The public key and management token have different roles: the public key
selects runtime traffic, while the management token grants access to the mock's
configuration.
