package mocklet

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestValidateEndpoint(t *testing.T) {
	valid := &createRequest{Method: "get", Path: "/users/{id}", StatusCode: 200}
	if err := validateEndpoint(valid); err != nil || valid.Method != "GET" || valid.ContentType != "application/json" {
		t.Fatalf("valid endpoint rejected: %v", err)
	}
	for _, in := range []*createRequest{{Method: "TRACE", Path: "/x"}, {Method: "GET", Path: "users"}, {Method: "GET", Path: "/x", StatusCode: 700}, {Method: "GET", Path: "/x", DelayMS: 10001}, {Method: "GET", Path: "/x", ContentType: "text/html"}, {Method: "GET", Path: "/x", ContentType: "text/event-stream"}} {
		if validateEndpoint(in) == nil {
			t.Fatalf("expected rejection: %+v", in)
		}
	}
}

func TestMatchPathPattern(t *testing.T) {
	for _, path := range []string{"/products/123", "/products/abc"} {
		if !matchPathPattern("/products/{id}", path) {
			t.Errorf("expected template to match %s", path)
		}
	}
	for _, path := range []string{"/products", "/products/123/extra"} {
		if matchPathPattern("/products/{id}", path) {
			t.Errorf("expected template not to match %s", path)
		}
	}
	if !matchPathPattern("/health", "/health") || matchPathPattern("/health", "/healthz") {
		t.Fatal("literal path matching changed")
	}
}

func TestUsageBuffer(t *testing.T) {
	buffer := newUsageBuffer()
	for range 3 {
		if err := buffer.Add("runtime_requests"); err != nil {
			t.Fatal(err)
		}
	}
	if err := buffer.Add("unknown"); err == nil {
		t.Fatal("expected unknown usage event to be rejected")
	}
	counts := buffer.Take()
	if counts["runtime_requests"] != 3 || len(buffer.Take()) != 0 {
		t.Fatalf("unexpected buffered counts: %+v", counts)
	}
}

func TestPageViewRequiresSentinel(t *testing.T) {
	h := &Handler{repo: &Repository{usage: newUsageBuffer()}}
	for _, body := range []string{"", `{"source":"other"}`, `{"source":"landing","extra":true}`, `{"source":"landing"} {}`} {
		recorder := httptest.NewRecorder()
		h.pageView(recorder, httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/page-view", strings.NewReader(body)))
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("body %q returned %d", body, recorder.Code)
		}
	}
	recorder := httptest.NewRecorder()
	h.pageView(recorder, httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/page-view", strings.NewReader(`{"source":"landing"}`)))
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("valid sentinel returned %d", recorder.Code)
	}
}

func TestValidateScenario(t *testing.T) {
	scenario := &scenarioRequest{Name: "error", StatusCode: 500, ContentType: "application/json"}
	if err := validateScenario(scenario); err != nil {
		t.Fatal(err)
	}
	if validateScenario(&scenarioRequest{Name: "bad/name", StatusCode: 200}) == nil {
		t.Fatal("expected unsafe scenario name rejection")
	}
}

func TestTokenHashIsStable(t *testing.T) {
	if hashToken("abc") != hashToken("abc") || hashToken("abc") == hashToken("def") {
		t.Fatal("token hashing is not stable/unique")
	}
}

func TestCORSPreflight(t *testing.T) {
	recorder := httptest.NewRecorder()
	cors(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("next handler should not run") })).ServeHTTP(recorder, httptest.NewRequest(http.MethodOptions, "/api/v1/mocks", nil))
	if recorder.Code != http.StatusNoContent || recorder.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("unexpected preflight response: %d %v", recorder.Code, recorder.Header())
	}
}

func TestRateLimiter(t *testing.T) {
	limiter := newRateLimiter(2, time.Hour)
	if !limiter.Allow("client") || !limiter.Allow("client") || limiter.Allow("client") {
		t.Fatal("expected third request to be limited")
	}
}

func assertSandboxed(t *testing.T, label string, header http.Header) {
	t.Helper()
	if got := header.Values("Content-Security-Policy"); len(got) != 1 || got[0] != "sandbox" {
		t.Fatalf("%s: Content-Security-Policy = %q, want exactly [sandbox]", label, got)
	}
	if got := header.Values("X-Content-Type-Options"); len(got) != 1 || got[0] != "nosniff" {
		t.Fatalf("%s: X-Content-Type-Options = %q, want exactly [nosniff]", label, got)
	}
}

func TestRuntimeResponseIgnoresAuthorOverrides(t *testing.T) {
	cases := []map[string]string{
		{"Content-Security-Policy": "default-src *", "X-Content-Type-Options": "x", "Content-Type": "text/html"},
		{"content-security-policy": "default-src *", "x-content-type-options": "x", "content-type": "text/html"},
		{"CONTENT-SECURITY-POLICY": "script-src *", "X-CONTENT-TYPE-OPTIONS": "", "CONTENT-TYPE": "text/html"},
		// Several spellings at once: map iteration order is random, so the final writes must still win.
		{"Content-Security-Policy": "a", "content-security-policy": "b", "CONTENT-SECURITY-POLICY": "c", "Content-Type": "text/html", "content-type": "image/svg+xml"},
	}
	for i, headers := range cases {
		recorder := httptest.NewRecorder()
		writeRuntimeResponse(recorder, Scenario{StatusCode: 200, Body: "<svg/>", ContentType: "application/json", Headers: headers})
		assertSandboxed(t, "case "+string(rune('0'+i)), recorder.Header())
		if got := recorder.Header().Values("Content-Type"); len(got) != 1 || got[0] != "application/json" {
			t.Fatalf("case %d: Content-Type = %q, want [application/json]", i, got)
		}
	}
}

func TestRuntimeErrorsAndPreflightAreSandboxed(t *testing.T) {
	repo := &Repository{usage: newUsageBuffer()}
	handler := NewHandler(repo)
	for _, tc := range []struct {
		name, method, path string
		status             int
	}{
		{"missing route part", http.MethodGet, "/m/key", http.StatusNotFound},
		{"bare prefix", http.MethodGet, "/m/", http.StatusNotFound},
		{"preflight", http.MethodOptions, "/m/key/path", http.StatusNoContent},
	} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(tc.method, tc.path, nil))
		if recorder.Code != tc.status {
			t.Fatalf("%s: status %d, want %d", tc.name, recorder.Code, tc.status)
		}
		assertSandboxed(t, tc.name, recorder.Header())
	}
	var limited *httptest.ResponseRecorder
	for i := 0; i < 130; i++ {
		limited = httptest.NewRecorder()
		handler.ServeHTTP(limited, httptest.NewRequest(http.MethodGet, "/m/key", nil))
	}
	if limited.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after the window limit, got %d", limited.Code)
	}
	assertSandboxed(t, "429", limited.Header())
}

func TestManageDistinguishesBadCredentialsFromDatabaseFailure(t *testing.T) {
	for _, tc := range []struct {
		name   string
		ok     bool
		err    error
		status int
	}{
		{"wrong token or expired", false, nil, http.StatusUnauthorized},
		{"database failure", false, errors.New("connection refused"), http.StatusInternalServerError},
		{"database failure never authorizes", true, errors.New("boom"), http.StatusInternalServerError},
	} {
		h := &Handler{repo: &Repository{usage: newUsageBuffer()}, authenticate: func(context.Context, string, string) (bool, error) { return tc.ok, tc.err }}
		recorder := httptest.NewRecorder()
		h.manage(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/mocks/abc", nil))
		if recorder.Code != tc.status {
			t.Fatalf("%s: status %d, want %d", tc.name, recorder.Code, tc.status)
		}
		if strings.Contains(recorder.Body.String(), "refused") || strings.Contains(recorder.Body.String(), "boom") {
			t.Fatalf("%s: internal error leaked: %q", tc.name, recorder.Body.String())
		}
	}
}

func TestAllowedContentTypeRejectsActiveTypes(t *testing.T) {
	for _, ok := range []string{"application/json", "application/json; charset=utf-8", "text/plain", "application/xml", "application/x-www-form-urlencoded", "application/octet-stream", "APPLICATION/JSON"} {
		if !allowedContentType(ok) {
			t.Fatalf("expected %q to be allowed", ok)
		}
	}
	for _, bad := range []string{
		"text/html", "TEXT/HTML; charset=utf-8", "application/xhtml+xml", "application/javascript", "text/javascript", "application/ecmascript",
		"text/ecmascript", "application/x-javascript", "image/svg+xml", "text/xml", "text/css", "application/wasm", "multipart/form-data", "",
	} {
		if allowedContentType(bad) {
			t.Fatalf("expected %q to be rejected", bad)
		}
	}
}

var storageHeaderSpellings = []string{
	"Clear-Site-Data", "clear-site-data", "CLEAR-SITE-DATA", "  Clear-Site-Data ", "\tclear-site-data",
	"Set-Cookie", "set-cookie", "SET-COOKIE", " Set-Cookie ", "Set-Cookie2", "set-cookie2", " SET-COOKIE2 ",
}

func TestStorageAndCookieHeadersAreRejectedOnCreateUpdateAndImport(t *testing.T) {
	for _, name := range storageHeaderSpellings {
		headers := map[string]string{name: `"*"`}
		if validateEndpoint(&createRequest{Method: "GET", Path: "/x", StatusCode: 200, Headers: headers}) == nil {
			t.Fatalf("endpoint header %q was accepted", name)
		}
		if validateScenario(&scenarioRequest{Name: "s", StatusCode: 200, Headers: headers}) == nil {
			t.Fatalf("scenario header %q was accepted", name)
		}
	}
	// Other headers, including ones that were considered, keep working.
	for _, name := range []string{"X-Fixture", "Location", "Refresh", "Strict-Transport-Security", "Cache-Control"} {
		if err := validateEndpoint(&createRequest{Method: "GET", Path: "/x", StatusCode: 200, Headers: map[string]string{name: "v"}}); err != nil {
			t.Fatalf("header %q rejected: %v", name, err)
		}
	}
}

func TestStoredStorageAndCookieHeadersAreDroppedWhenWritten(t *testing.T) {
	headers := map[string]string{"X-Fixture": "kept"}
	for _, name := range storageHeaderSpellings {
		headers[name] = "\"*\""
	}
	recorder := httptest.NewRecorder()
	writeRuntimeResponse(recorder, Scenario{StatusCode: 200, Body: "{}", ContentType: "application/json", Headers: headers})
	for _, name := range []string{"Clear-Site-Data", "Set-Cookie", "Set-Cookie2"} {
		if got := recorder.Header().Values(name); len(got) != 0 {
			t.Fatalf("%s was written: %q", name, got)
		}
	}
	for name := range recorder.Header() {
		if forbiddenResponseHeader(name) {
			t.Fatalf("forbidden header %q present", name)
		}
	}
	if recorder.Header().Get("X-Fixture") != "kept" {
		t.Fatal("ordinary author header was dropped")
	}
	assertSandboxed(t, "stored headers", recorder.Header())
}

func preflightRequest(handler http.Handler, path, method string, requested ...string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodOptions, path, nil)
	request.Header.Set("Origin", "https://app.example")
	request.Header.Set("Access-Control-Request-Method", method)
	for _, value := range requested {
		request.Header.Add("Access-Control-Request-Headers", value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func neverCalled(t *testing.T) http.Handler {
	return http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("next handler should not run for a preflight") })
}

func TestRuntimePreflightAllowsAllMethodsAndEchoesRequestedHeaders(t *testing.T) {
	handler := cors(neverCalled(t))
	for _, method := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
		recorder := preflightRequest(handler, "/m/aaaaaaaaaaaaaaaaaaaaaaaa/c/1", method, "x-api-key, X-Request-Id")
		h := recorder.Header()
		if recorder.Code != http.StatusNoContent {
			t.Fatalf("%s: status %d", method, recorder.Code)
		}
		want := map[string]string{
			"Access-Control-Allow-Origin":  "*",
			"Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
			"Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, X-Mocklet-Scenario, x-api-key, X-Request-Id",
			"Access-Control-Max-Age":       "600",
			"Vary":                         "Access-Control-Request-Headers",
		}
		for name, value := range want {
			if got := h.Get(name); got != value {
				t.Fatalf("%s %s = %q, want %q", method, name, got, value)
			}
		}
		assertSandboxed(t, method, h)
	}
	// Without a requested header only the base list is sent; names already in the base list are not repeated.
	h := preflightRequest(handler, "/m/key/x", "PUT").Header()
	if got := h.Get("Access-Control-Allow-Headers"); got != runtimeBaseHeaders {
		t.Fatalf("base list = %q", got)
	}
	h = preflightRequest(handler, "/m/key/x", "PUT", "x-mocklet-scenario,AUTHORIZATION, content-type").Header()
	if got := h.Get("Access-Control-Allow-Headers"); got != runtimeBaseHeaders {
		t.Fatalf("repeated names = %q", got)
	}
}

func TestRequestedHeadersAreValidatedAndCapped(t *testing.T) {
	cases := []struct {
		name  string
		input []string
		want  []string
	}{
		{"plain", []string{"x-a,x-b"}, []string{"x-a", "x-b"}},
		{"spaces and empty", []string{" x-a , ,x-b "}, []string{"x-a", "x-b"}},
		{"duplicates ignoring case", []string{"X-A, x-a, X-A"}, []string{"X-A"}},
		{"several header lines", []string{"x-a", "x-b"}, []string{"x-a", "x-b"}},
		{"invalid names dropped", []string{"x a, x;y, x\"y, x(y), ok-1, é"}, []string{"ok-1"}},
		{"token punctuation kept", []string{"x.y_z~1!#$%&'*+^`|"}, []string{"x.y_z~1!#$%&'*+^`|"}},
		{"over 1 KiB gives nothing", []string{strings.Repeat("a", 1025)}, nil},
		{"exactly 1 KiB is accepted", []string{strings.Repeat("a", 1024)}, []string{strings.Repeat("a", 1024)}},
	}
	for _, tc := range cases {
		got := requestedHeaders(tc.input)
		if strings.Join(got, "|") != strings.Join(tc.want, "|") {
			t.Fatalf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}
	var many []string
	for i := 0; i < 40; i++ {
		many = append(many, "x-h"+strings.Repeat("a", i%3)+string(rune('a'+i%26))+string(rune('a'+i/26)))
	}
	if got := requestedHeaders([]string{strings.Join(many, ",")}); len(got) != 32 {
		t.Fatalf("kept %d names, want 32", len(got))
	}
}

// The management API keeps exactly its old answer, whatever method or headers are asked for.
func TestManagementPreflightIsUnchanged(t *testing.T) {
	handler := cors(neverCalled(t))
	paths := []string{
		"/api/v1/mocks", "/api/v1/mocks/key", "/api/v1/mocks/key/endpoints/id", "/api/v1/mocks/m/x", "/api/v1/mocks/import",
		"/api/v1/import/openapi/preview", "/api/v1/telemetry/page-view", "/healthz", "/readyz", "/", "/metrics/x", "/mx/y", "/m2/a",
		"/m/../api/v1/mocks/x", "/m/./../api/v1/mocks/x", "/m//../api/v1/mocks/key", "/m/a/../../api/v1/mocks/key", "/api/../m/../api/v1/mocks",
		"relative", "",
	}
	for _, path := range paths {
		for _, method := range []string{"PUT", "DELETE", "PATCH", "POST", "GET"} {
			request := httptest.NewRequest(http.MethodOptions, "/", nil)
			request.URL.Path = path
			request.Header.Set("Access-Control-Request-Method", method)
			request.Header.Set("Access-Control-Request-Headers", "x-mocklet-scenario, x-api-key")
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, request)
			h := recorder.Header()
			if path != "" && isRuntimePath(path) {
				// Raw /m/... paths still get the sandbox headers, as before; only the CORS answer is decided on the cleaned path.
				assertSandboxed(t, path, h)
			}
			if recorder.Code != http.StatusNoContent ||
				h.Get("Access-Control-Allow-Origin") != "*" ||
				h.Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS" ||
				h.Get("Access-Control-Allow-Headers") != "Content-Type, X-Management-Token, Authorization" ||
				h.Get("Access-Control-Max-Age") != "" || h.Get("Vary") != "" {
				t.Fatalf("%q %s: management answer changed: %d %v", path, method, recorder.Code, h)
			}
		}
	}
}

func TestCORSRuntimePathUsesCleanedPath(t *testing.T) {
	for path, want := range map[string]bool{
		"/m": true, "/m/": true, "/m/key/x": true, "/m/key/../x": true, "/m/key/%2e%2e/x": true,
		"/m/../api/v1/mocks": false, "/api/v1/mocks/m/x": false, "/mx": false, "": false, "m/x": false, "/api/../m/key/x": true,
	} {
		if got := isCORSRuntimePath(path); got != want {
			t.Fatalf("isCORSRuntimePath(%q) = %v, want %v", path, got, want)
		}
	}
}

// Real responses from /m/ keep the same headers they had before; only preflights changed.
func TestRuntimeActualResponsesKeepTheirCORSHeaders(t *testing.T) {
	handler := cors(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(method, "/m/key/x", nil))
		h := recorder.Header()
		if h.Get("Access-Control-Allow-Origin") != "*" || h.Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS" || h.Get("Access-Control-Max-Age") != "" {
			t.Fatalf("%s: %v", method, h)
		}
		assertSandboxed(t, method, h)
	}
}

// Author headers still replace the real response's CORS headers (unchanged behaviour), but never the preflight.
func TestAuthorHeadersDoNotTouchPreflightAndStillOverrideResponses(t *testing.T) {
	recorder := httptest.NewRecorder()
	writeRuntimeResponse(recorder, Scenario{StatusCode: 200, Body: "{}", ContentType: "application/json", Headers: map[string]string{"Access-Control-Allow-Origin": "https://only.example", "Access-Control-Expose-Headers": "X-Fixture", "X-Fixture": "1"}})
	if recorder.Header().Get("Access-Control-Allow-Origin") != "https://only.example" || recorder.Header().Get("Access-Control-Expose-Headers") != "X-Fixture" {
		t.Fatalf("author CORS headers changed: %v", recorder.Header())
	}
}
