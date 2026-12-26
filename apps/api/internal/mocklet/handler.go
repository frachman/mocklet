package mocklet

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
)

var pathPattern = regexp.MustCompile(`^/[A-Za-z0-9._~!$&'()*+,;=:@%{}\-/]+$`)
var methods = map[string]bool{"GET": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true}

const maxEndpoints = 5

type Handler struct {
	repo         *Repository
	limiter      *rateLimiter
	authenticate func(ctx context.Context, key, tokenHash string) (bool, error)
}

func NewHandler(repo *Repository) http.Handler {
	h := &Handler{repo: repo, limiter: newRateLimiter(120, time.Minute), authenticate: repo.Authenticate}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", h.health)
	mux.HandleFunc("/readyz", h.ready)
	mux.HandleFunc("/api/v1/mocks", h.create)
	mux.HandleFunc("/api/v1/mocks/import", h.importMocks)
	mux.HandleFunc("/api/v1/mocks/", h.manage)
	mux.HandleFunc("/api/v1/import/openapi/preview", h.openapiPreview)
	mux.HandleFunc("/api/v1/telemetry/page-view", h.pageView)
	mux.HandleFunc("/m/", h.runtime)
	return cors(mux)
}

// setSandboxHeaders marks a response as inert content. Mock responses are attacker-controlled and share an origin
// with the web app, so every response under /m/ must stay sandboxed and unsniffable.
func setSandboxHeaders(h http.Header) {
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")
}

func isRuntimePath(path string) bool {
	return path == "/m" || strings.HasPrefix(path, "/m/")
}

// Browsers on another origin may call a mock with any of the methods the service supports and with whatever headers the
// code under test sends, because a mock stands in for somebody else's API. /m/ is public, canned and carries no
// credentials, so its preflight answers are wider than /api/ (management), which keeps its fixed answer.
const (
	runtimeAllowMethods = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
	runtimeBaseHeaders  = "Content-Type, Authorization, Accept, X-Mocklet-Scenario"
	runtimePreflightAge = "600"
	maxRequestedHeaders = 32
	maxRequestedBytes   = 1024
)

// isCORSRuntimePath decides which CORS answer a path gets. It uses the cleaned path, the same view the mux has, so a path
// like /m/../api/v1/mocks/x cannot borrow the runtime answer for the management API.
func isCORSRuntimePath(rawPath string) bool {
	if !strings.HasPrefix(rawPath, "/") {
		return false
	}
	return isRuntimePath(path.Clean(rawPath))
}

// requestedHeaders returns the header names of Access-Control-Request-Headers that are valid HTTP tokens, without
// duplicates (ignoring case), in order. A request over the byte limit yields none; names beyond the count limit are dropped.
func requestedHeaders(values []string) []string {
	joined := strings.Join(values, ",")
	if len(joined) > maxRequestedBytes {
		return nil
	}
	seen := map[string]bool{}
	var names []string
	for _, name := range strings.Split(joined, ",") {
		name = strings.TrimSpace(name)
		if name == "" || !isHeaderToken(name) || seen[strings.ToLower(name)] {
			continue
		}
		seen[strings.ToLower(name)] = true
		names = append(names, name)
		if len(names) == maxRequestedHeaders {
			break
		}
	}
	return names
}

func isHeaderToken(name string) bool {
	for i := 0; i < len(name); i++ {
		c := name[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z':
		case strings.IndexByte("!#$%&'*+-.^_`|~", c) >= 0:
		default:
			return false
		}
	}
	return true
}

// runtimeAllowHeaders is the fixed base list plus the requested names that are not already in it.
func runtimeAllowHeaders(requested []string) string {
	base := strings.Split(runtimeBaseHeaders, ", ")
	known := map[string]bool{}
	for _, name := range base {
		known[strings.ToLower(name)] = true
	}
	list := runtimeBaseHeaders
	for _, name := range requested {
		if !known[strings.ToLower(name)] {
			list += ", " + name
		}
	}
	return list
}

func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The sandbox headers keep going by the raw path, as before.
		if isRuntimePath(r.URL.Path) {
			setSandboxHeaders(w.Header())
		}
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions && isCORSRuntimePath(r.URL.Path) {
			w.Header().Set("Access-Control-Allow-Methods", runtimeAllowMethods)
			w.Header().Set("Access-Control-Allow-Headers", runtimeAllowHeaders(requestedHeaders(r.Header.Values("Access-Control-Request-Headers"))))
			w.Header().Set("Access-Control-Max-Age", runtimePreflightAge)
			w.Header().Add("Vary", "Access-Control-Request-Headers")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		// Everything else, including the real responses from /m/, keeps today's headers.
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Management-Token, Authorization")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) health(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"status":"ok"}`))
}

func (h *Handler) ready(w http.ResponseWriter, r *http.Request) {
	if err := h.repo.Ready(r.Context()); err != nil {
		http.Error(w, "not ready", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func (h *Handler) pageView(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var in struct {
		Source string `json:"source"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil || in.Source != "landing" {
		http.Error(w, "invalid telemetry", http.StatusBadRequest)
		return
	}
	var extra any
	if decoder.Decode(&extra) == nil {
		http.Error(w, "invalid telemetry", http.StatusBadRequest)
		return
	}
	_ = h.repo.IncrementUsage(r.Context(), "landing_views")
	w.WriteHeader(http.StatusNoContent)
}

type createRequest struct {
	Name        string            `json:"name"`
	Method      string            `json:"method"`
	Path        string            `json:"path"`
	Body        string            `json:"body"`
	ContentType string            `json:"content_type"`
	StatusCode  int               `json:"status_code"`
	DelayMS     int               `json:"delay_ms"`
	Headers     map[string]string `json:"headers"`
}

type importRequest struct {
	Name      string             `json:"name"`
	Endpoints []importedEndpoint `json:"endpoints"`
}

type importedEndpoint struct {
	createRequest
	Scenarios []scenarioRequest `json:"scenarios"`
}

func (h *Handler) openapiPreview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
	if err != nil {
		http.Error(w, "document is limited to 256 KiB", 400)
		return
	}
	preview, err := previewOpenAPI(data)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	writeJSON(w, http.StatusOK, preview)
}

func (h *Handler) importMocks(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	var in importRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&in) != nil {
		http.Error(w, "invalid JSON", 400)
		return
	}
	if in.Name == "" {
		in.Name = "Imported mock"
	}
	if len(in.Endpoints) == 0 || len(in.Endpoints) > maxEndpoints {
		http.Error(w, fmt.Sprintf("endpoints must contain 1 to %d items", maxEndpoints), 400)
		return
	}
	endpoints := make([]Endpoint, 0, len(in.Endpoints))
	for _, item := range in.Endpoints {
		if err := validateEndpoint(&item.createRequest); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		e := endpointFromRequest(item.createRequest)
		for _, scenario := range item.Scenarios {
			if err := validateScenario(&scenario); err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			e.Scenarios = append(e.Scenarios, scenarioFromRequest(scenario))
		}
		endpoints = append(endpoints, e)
	}
	token, _ := randomToken()
	m, err := h.repo.CreateImported(r.Context(), in.Name, hashToken(token), time.Now().Add(24*time.Hour), endpoints)
	if err != nil {
		writeRepositoryError(w, err)
		return
	}
	_ = h.repo.IncrementUsage(r.Context(), "mocks_created")
	writeJSON(w, http.StatusCreated, map[string]any{"public_key": m.PublicKey, "management_token": token, "name": m.Name, "expires_at": m.ExpiresAt, "endpoints": endpoints})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", 405)
		return
	}
	var in createRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
		http.Error(w, "invalid JSON", 400)
		return
	}
	if in.Name == "" {
		in.Name = "Untitled mock"
	}
	if err := validateEndpoint(&in); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	token, _ := randomToken()
	expires := time.Now().Add(24 * time.Hour)
	e := Endpoint{Method: strings.ToUpper(in.Method), Path: in.Path, StatusCode: in.StatusCode, Body: in.Body, ContentType: in.ContentType, DelayMS: in.DelayMS, Headers: in.Headers}
	m, err := h.repo.Create(r.Context(), in.Name, hashToken(token), expires, e)
	if err != nil {
		http.Error(w, "could not create mock", 500)
		return
	}
	_ = h.repo.IncrementUsage(r.Context(), "mocks_created")
	writeJSON(w, 201, map[string]any{"public_key": m.PublicKey, "management_token": token, "name": m.Name, "expires_at": m.ExpiresAt, "endpoint": m.Endpoints[0]})
}

func (h *Handler) manage(w http.ResponseWriter, r *http.Request) {
	_ = h.repo.IncrementUsage(r.Context(), "management_requests")
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) < 4 || len(parts) > 8 || parts[0] != "api" || parts[1] != "v1" || parts[2] != "mocks" {
		http.NotFound(w, r)
		return
	}
	key := parts[3]
	ok, err := h.authenticate(r.Context(), key, hashToken(tokenFromRequest(r)))
	if err != nil {
		// The query is SELECT EXISTS, so an error is a database failure, not a bad credential.
		log.Printf("authenticate failed: %v", err)
		http.Error(w, "service unavailable", http.StatusInternalServerError)
		return
	}
	if !ok {
		http.Error(w, "unauthorized", 401)
		return
	}
	if len(parts) == 5 && parts[4] == "endpoints" {
		h.endpointCollection(w, r, key)
		return
	}
	if len(parts) == 6 && parts[4] == "endpoints" {
		h.endpointItem(w, r, key, parts[5])
		return
	}
	if len(parts) == 7 && parts[4] == "endpoints" && parts[6] == "scenarios" {
		h.scenarioCollection(w, r, key, parts[5])
		return
	}
	if len(parts) == 8 && parts[4] == "endpoints" && parts[6] == "scenarios" {
		h.scenarioItem(w, r, key, parts[5], parts[7])
		return
	}
	if len(parts) != 4 {
		http.NotFound(w, r)
		return
	}
	m, err := h.repo.FindByPublicKey(r.Context(), key)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	writeJSON(w, 200, m)
}

type scenarioRequest struct {
	Name        string            `json:"name"`
	IsDefault   bool              `json:"is_default"`
	StatusCode  int               `json:"status_code"`
	Body        string            `json:"body"`
	ContentType string            `json:"content_type"`
	DelayMS     int               `json:"delay_ms"`
	Headers     map[string]string `json:"headers"`
}

func (h *Handler) scenarioCollection(w http.ResponseWriter, r *http.Request, key, endpointID string) {
	switch r.Method {
	case http.MethodGet:
		scenarios, err := h.repo.ListScenarios(r.Context(), key, endpointID)
		if err != nil {
			writeRepositoryError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, scenarios)
	case http.MethodPost:
		var in scenarioRequest
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
			http.Error(w, "invalid JSON", 400)
			return
		}
		if err := validateScenario(&in); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		s, err := h.repo.CreateScenario(r.Context(), key, endpointID, scenarioFromRequest(in))
		if err != nil {
			writeRepositoryError(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, s)
	default:
		http.Error(w, "method not allowed", 405)
	}
}

func (h *Handler) scenarioItem(w http.ResponseWriter, r *http.Request, key, endpointID, scenarioID string) {
	if r.Method == http.MethodDelete {
		if err := h.repo.DeleteScenario(r.Context(), key, endpointID, scenarioID); err != nil {
			writeRepositoryError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPut {
		http.Error(w, "method not allowed", 405)
		return
	}
	var in scenarioRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
		http.Error(w, "invalid JSON", 400)
		return
	}
	if err := validateScenario(&in); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	s, err := h.repo.UpdateScenario(r.Context(), key, endpointID, scenarioID, scenarioFromRequest(in))
	if err != nil {
		writeRepositoryError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s)
}

func (h *Handler) endpointCollection(w http.ResponseWriter, r *http.Request, key string) {
	m, err := h.repo.FindByPublicKey(r.Context(), key)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, 200, m.Endpoints)
	case http.MethodPost:
		if len(m.Endpoints) >= maxEndpoints {
			http.Error(w, "anonymous mock route limit reached", 409)
			return
		}
		var in createRequest
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
			http.Error(w, "invalid JSON", 400)
			return
		}
		if err := validateEndpoint(&in); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		e, err := h.repo.AddEndpoint(r.Context(), m.ID, endpointFromRequest(in))
		if err != nil {
			writeRepositoryError(w, err)
			return
		}
		writeJSON(w, 201, e)
	default:
		http.Error(w, "method not allowed", 405)
	}
}

func (h *Handler) endpointItem(w http.ResponseWriter, r *http.Request, key, endpointID string) {
	m, err := h.repo.FindByPublicKey(r.Context(), key)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	if r.Method == http.MethodDelete {
		if err := h.repo.DeleteEndpoint(r.Context(), m.ID, endpointID); err != nil {
			writeRepositoryError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPut {
		http.Error(w, "method not allowed", 405)
		return
	}
	var in createRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
		http.Error(w, "invalid JSON", 400)
		return
	}
	if err := validateEndpoint(&in); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	e, err := h.repo.UpdateEndpoint(r.Context(), m.ID, endpointID, endpointFromRequest(in))
	if err != nil {
		writeRepositoryError(w, err)
		return
	}
	writeJSON(w, 200, e)
}

func (h *Handler) runtime(w http.ResponseWriter, r *http.Request) {
	setSandboxHeaders(w.Header())
	_ = h.repo.IncrementUsage(r.Context(), "runtime_requests")
	if !h.limiter.Allow(clientIP(r)) {
		_ = h.repo.IncrementUsage(r.Context(), "rate_limited_requests")
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	parts := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/m/"), "/", 2)
	if len(parts) != 2 {
		http.NotFound(w, r)
		return
	}
	m, err := h.repo.FindByPublicKey(r.Context(), parts[0])
	if err != nil || time.Now().After(m.ExpiresAt) {
		http.NotFound(w, r)
		return
	}
	var endpoint *Endpoint
	for i := range m.Endpoints {
		if m.Endpoints[i].Method == r.Method && matchPathPattern(m.Endpoints[i].Path, "/"+parts[1]) {
			endpoint = &m.Endpoints[i]
			break
		}
	}
	if endpoint == nil {
		http.NotFound(w, r)
		return
	}
	response := Scenario{StatusCode: endpoint.StatusCode, Body: endpoint.Body, ContentType: endpoint.ContentType, DelayMS: endpoint.DelayMS, Headers: endpoint.Headers}
	selector := r.Header.Get("X-Mocklet-Scenario")
	if selector == "" {
		selector = r.URL.Query().Get("__scenario")
	}
	for _, scenario := range endpoint.Scenarios {
		if (selector != "" && scenario.Name == selector) || (selector == "" && scenario.IsDefault) {
			response = scenario
			break
		}
	}
	if response.DelayMS > 0 {
		time.Sleep(time.Duration(response.DelayMS) * time.Millisecond)
	}
	writeRuntimeResponse(w, response)
}

// writeRuntimeResponse writes a mock response. The sandbox headers and Content-Type are the last writes after the
// author headers, so an author cannot override or duplicate them (Header.Set canonicalizes the key and replaces).
func writeRuntimeResponse(w http.ResponseWriter, response Scenario) {
	for k, v := range response.Headers {
		// Rows stored before a header was forbidden are still in the database, so check again when writing.
		if forbiddenResponseHeader(k) {
			continue
		}
		w.Header().Set(k, v)
	}
	setSandboxHeaders(w.Header())
	if response.ContentType != "" {
		w.Header().Set("Content-Type", response.ContentType)
	}
	w.WriteHeader(response.StatusCode)
	w.Write([]byte(response.Body))
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

type rateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	clients map[string]rateWindow
}
type rateWindow struct {
	started time.Time
	count   int
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{limit: limit, window: window, clients: make(map[string]rateWindow)}
}
func (l *rateLimiter) Allow(client string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	entry := l.clients[client]
	if now.Sub(entry.started) >= l.window {
		entry = rateWindow{started: now}
	}
	entry.count++
	l.clients[client] = entry
	return entry.count <= l.limit
}

func validateEndpoint(in *createRequest) error {
	in.Method = strings.ToUpper(strings.TrimSpace(in.Method))
	if !methods[in.Method] {
		return &clientError{"method must be GET, POST, PUT, PATCH, or DELETE"}
	}
	if !pathPattern.MatchString(in.Path) || !strings.HasPrefix(in.Path, "/") {
		return &clientError{"path must be an absolute route path"}
	}
	if in.StatusCode == 0 {
		in.StatusCode = 200
	}
	if in.StatusCode < 100 || in.StatusCode > 599 {
		return &clientError{"status_code must be between 100 and 599"}
	}
	if in.DelayMS < 0 || in.DelayMS > 10000 {
		return &clientError{"delay_ms must be between 0 and 10000"}
	}
	if in.ContentType == "" {
		in.ContentType = "application/json"
	}
	if !allowedContentType(in.ContentType) {
		return &clientError{"content_type is not allowed"}
	}
	if len(in.Body) > 1<<20 {
		return &clientError{"body is limited to 1 MiB"}
	}
	for name, value := range in.Headers {
		if !validHeader(name, value) {
			return &clientError{"headers contain an unsafe name or value"}
		}
	}
	return nil
}

func matchPathPattern(pattern, path string) bool {
	patternParts := splitPath(pattern)
	pathParts := splitPath(path)
	if len(patternParts) != len(pathParts) {
		return false
	}
	for i := range patternParts {
		segment := patternParts[i]
		if strings.HasPrefix(segment, "{") && strings.HasSuffix(segment, "}") {
			continue
		}
		if segment != pathParts[i] {
			return false
		}
	}
	return true
}

func splitPath(path string) []string {
	trimmed := strings.Trim(path, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func allowedContentType(value string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.SplitN(value, ";", 2)[0]))
	switch base {
	case "application/json", "text/plain", "application/xml", "application/x-www-form-urlencoded", "application/octet-stream":
		return true
	default:
		return false
	}
}

func endpointFromRequest(in createRequest) Endpoint {
	return Endpoint{Method: in.Method, Path: in.Path, StatusCode: in.StatusCode, Body: in.Body, ContentType: in.ContentType, DelayMS: in.DelayMS, Headers: in.Headers}
}

func scenarioFromRequest(in scenarioRequest) Scenario {
	return Scenario{Name: in.Name, IsDefault: in.IsDefault, StatusCode: in.StatusCode, Body: in.Body, ContentType: in.ContentType, DelayMS: in.DelayMS, Headers: in.Headers}
}

func validateScenario(in *scenarioRequest) error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || strings.ContainsAny(in.Name, "/\r\n") {
		return &clientError{"scenario name must be a non-empty path-safe value"}
	}
	endpoint := &createRequest{Method: http.MethodGet, Path: "/scenario", StatusCode: in.StatusCode, Body: in.Body, ContentType: in.ContentType, DelayMS: in.DelayMS, Headers: in.Headers}
	if err := validateEndpoint(endpoint); err != nil {
		return err
	}
	in.StatusCode, in.ContentType, in.DelayMS = endpoint.StatusCode, endpoint.ContentType, endpoint.DelayMS
	return nil
}

// forbiddenResponseHeaders are headers an author must never set on a mock response. Mock responses are served from
// the same origin as the web app, so a header that clears or writes that origin's storage or cookies would reach the
// stored management token: Clear-Site-Data wipes storage and cookies, Set-Cookie and Set-Cookie2 write cookies.
// The other names are ones the service itself owns (framing and connection).
// Headers that do not touch storage or cookies (Location, Refresh, Strict-Transport-Security, ...) are not listed.
var forbiddenResponseHeaders = map[string]bool{
	"clear-site-data":   true,
	"set-cookie":        true,
	"set-cookie2":       true,
	"content-length":    true,
	"transfer-encoding": true,
	"connection":        true,
}

// forbiddenResponseHeader matches ignoring letter case and surrounding white space.
func forbiddenResponseHeader(name string) bool {
	return forbiddenResponseHeaders[strings.ToLower(strings.TrimSpace(name))]
}

func validHeader(name, value string) bool {
	if strings.TrimSpace(name) == "" || strings.ContainsAny(name, "\r\n") || strings.ContainsAny(value, "\r\n") {
		return false
	}
	return !forbiddenResponseHeader(name)
}
func writeRepositoryError(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "not found", 404)
		return
	}
	if strings.Contains(err.Error(), "duplicate key") {
		http.Error(w, "method and path already exist", 409)
		return
	}
	http.Error(w, "could not persist endpoint", 500)
}

type clientError struct{ message string }

func (e *clientError) Error() string { return e.message }
func randomToken() (string, error) {
	b := make([]byte, 32)
	_, err := rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b), err
}
func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
func tokenFromRequest(r *http.Request) string {
	if v := r.Header.Get("X-Management-Token"); v != "" {
		return v
	}
	v, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return v
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
