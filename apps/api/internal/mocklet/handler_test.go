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
