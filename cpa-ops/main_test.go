package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestUpdateEnvKeysPreservesUntouchedAndPermissions(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "cpa-stack.env")
	initial := "# header comment\nCPA_MANAGEMENT_KEY=keep-me-123\nCPAMP_ADMIN_KEY=oldpass\nGH_PROXY=\n"
	if err := os.WriteFile(envPath, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := UpdateEnvKeys(envPath, map[string]string{
		"CPAMP_ADMIN_KEY":       "newpass456789",
		"CPA_MANAGER_ADMIN_KEY": "newpass456789",
		"GH_PROXY":              "https://ghfast.top",
	}); err != nil {
		t.Fatalf("UpdateEnvKeys failed: %v", err)
	}

	info, err := os.Stat(envPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 permissions, got %o", info.Mode().Perm())
	}

	loaded, err := LoadEnvFile(envPath)
	if err != nil {
		t.Fatal(err)
	}
	if loaded["CPA_MANAGEMENT_KEY"] != "keep-me-123" {
		t.Fatalf("CPA_MANAGEMENT_KEY must not change, got %q", loaded["CPA_MANAGEMENT_KEY"])
	}
	if loaded["CPAMP_ADMIN_KEY"] != "newpass456789" || loaded["CPA_MANAGER_ADMIN_KEY"] != "newpass456789" {
		t.Fatalf("admin keys not updated: %+v", loaded)
	}
	if loaded["GH_PROXY"] != "https://ghfast.top" {
		t.Fatalf("GH_PROXY mismatch: %q", loaded["GH_PROXY"])
	}
	raw, _ := os.ReadFile(envPath)
	if !strings.Contains(string(raw), "# header comment") {
		t.Fatalf("comment should be preserved")
	}
}

func TestVersionHelpersAndAssetSelection(t *testing.T) {
	if got := parseCLIProxyVersion("CLIProxyAPI Version: 8.1.40, Commit: abc, BuiltAt: 2026-12-01"); got != "v8.1.40" {
		t.Fatalf("unexpected parsed version: %q", got)
	}
	if compareSemver("v1.14.15", "v1.14.14") != 1 {
		t.Fatal("expected v1.14.15 > v1.14.14")
	}
	if compareSemver("v1.14.14", "v1.14.14") != 0 {
		t.Fatal("expected equal")
	}
	if compareSemver("v2.0.0-rc.1", "v2.0.0") != -1 {
		t.Fatal("expected prerelease < stable")
	}
	if !isBreakingMajor("v1.14.14", "v2.0.0") {
		t.Fatal("expected 1.x -> 2.x to be flagged as breaking")
	}
	if isBreakingMajor("v1.14.14", "v1.14.15") {
		t.Fatal("expected 1.x patch bump not breaking")
	}

	cpaAssets := []githubAsset{
		{Name: "CLIProxyAPI_8.1.40_linux_aarch64_no-plugin.tar.gz", BrowserDownloadURL: "https://example.com/no-plugin"},
		{Name: "CLIProxyAPI_8.1.40_linux_aarch64.tar.gz", BrowserDownloadURL: "https://example.com/cpa-arm64"},
		{Name: "checksums.txt", BrowserDownloadURL: "https://example.com/sums"},
	}
	picked, sums := selectAsset(ComponentSpec{ID: "cliproxy"}, "arm64", cpaAssets)
	if picked.Name != "CLIProxyAPI_8.1.40_linux_aarch64.tar.gz" || sums != "https://example.com/sums" {
		t.Fatalf("unexpected cliproxy arm64 selection: %+v sums=%s", picked, sums)
	}

	cpampAssets := []githubAsset{
		{Name: "cpa-manager-plus_v1.14.14_linux_arm64.tar.gz", BrowserDownloadURL: "https://example.com/cpamp-arm64"},
	}
	picked, _ = selectAsset(ComponentSpec{ID: "cpamp"}, "arm64", cpampAssets)
	if picked.Name != "cpa-manager-plus_v1.14.14_linux_arm64.tar.gz" {
		t.Fatalf("unexpected cpamp arm64 selection: %+v", picked)
	}

	kitAssets := []githubAsset{
		{Name: "cpa-ops_linux_amd64.tar.gz", BrowserDownloadURL: "https://example.com/ops-amd64"},
		{Name: "cpa-ops_linux_arm64.tar.gz", BrowserDownloadURL: "https://example.com/ops-arm64"},
		{Name: "cpa-retry-proxy_linux_amd64.tar.gz", BrowserDownloadURL: "https://example.com/retry-amd64"},
		{Name: "cpa-retry-proxy_linux_arm64.tar.gz", BrowserDownloadURL: "https://example.com/retry-arm64"},
		{Name: "checksums.txt", BrowserDownloadURL: "https://example.com/kit-sums"},
	}
	opsSpec := ComponentSpec{ID: "cpa-ops", AssetPrefix: "cpa-ops_"}
	retrySpec := ComponentSpec{ID: "cpa-retry-proxy", AssetPrefix: "cpa-retry-proxy_"}
	for _, tc := range []struct {
		spec ComponentSpec
		arch string
		want string
	}{
		{opsSpec, "amd64", "cpa-ops_linux_amd64.tar.gz"},
		{opsSpec, "arm64", "cpa-ops_linux_arm64.tar.gz"},
		{retrySpec, "amd64", "cpa-retry-proxy_linux_amd64.tar.gz"},
		{retrySpec, "arm64", "cpa-retry-proxy_linux_arm64.tar.gz"},
	} {
		got, gotSums := selectAsset(tc.spec, tc.arch, kitAssets)
		if got.Name != tc.want || gotSums != "https://example.com/kit-sums" {
			t.Fatalf("selectAsset(%s, %s) = %q sums=%q, want %q", tc.spec.ID, tc.arch, got.Name, gotSums, tc.want)
		}
	}
}

func TestKitReleaseMirrorManifestAndGHProxy(t *testing.T) {
	if got := applyGHProxy("https://ghfast.top", "https://github.com/zhuhang2000/cpa-kit/releases/latest/download/cpa-ops_linux_amd64.tar.gz"); got != "https://ghfast.top/https://github.com/zhuhang2000/cpa-kit/releases/latest/download/cpa-ops_linux_amd64.tar.gz" {
		t.Fatalf("expected github URL proxied, got %q", got)
	}
	if got := applyGHProxy("https://ghfast.top", "https://dl.example.com/releases/latest/cpa-ops_linux_amd64.tar.gz"); got != "https://dl.example.com/releases/latest/cpa-ops_linux_amd64.tar.gz" {
		t.Fatalf("non-github mirror URL must not be proxied, got %q", got)
	}

	arch := runtime.GOARCH
	manifestJSON := `{
		"version": "v0.2.0",
		"components": {
			"cpa-ops": {
				"version": "v0.2.0",
				"assets": {"` + arch + `": {"file": "cpa-ops_linux_` + arch + `.tar.gz"}}
			},
			"cpa-retry-proxy": {
				"version": "v0.2.0",
				"assets": {"` + arch + `": {"file": "cpa-retry-proxy_linux_` + arch + `.tar.gz"}}
			}
		}
	}`

	var manifestHits int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/manifest.json" {
			manifestHits++
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(manifestJSON))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	comps := []ComponentSpec{
		{ID: "cpa-ops", Name: "CPA 运维助手", DirName: "ops", BinaryName: "cpa-ops", UseKitMirror: true},
		{ID: "cpa-retry-proxy", Name: "CPA 400 重试代理", DirName: "retry-proxy", BinaryName: "cpa-retry-proxy", UseKitMirror: true},
	}
	vm := NewVersionManager(t.TempDir(), comps, srv.URL)
	vm.client = srv.Client()

	if _, err := vm.Refresh(context.Background(), false); err != nil {
		t.Fatalf("Refresh failed: %v", err)
	}
	if manifestHits != 1 {
		t.Fatalf("expected manifest.json fetched once per refresh, got %d", manifestHits)
	}
	rel, ok := vm.GetRelease("cpa-ops")
	if !ok || rel.Version != "v0.2.0" || rel.DownloadURL != srv.URL+"/cpa-ops_linux_"+arch+".tar.gz" || rel.ChecksumsURL != srv.URL+"/checksums.txt" {
		t.Fatalf("unexpected cpa-ops mirror release: ok=%v %+v", ok, rel)
	}
	relRetry, ok := vm.GetRelease("cpa-retry-proxy")
	if !ok || relRetry.Version != "v0.2.0" || relRetry.DownloadURL != srv.URL+"/cpa-retry-proxy_linux_"+arch+".tar.gz" {
		t.Fatalf("unexpected cpa-retry-proxy mirror release: ok=%v %+v", ok, relRetry)
	}
}

func TestRedactSecrets(t *testing.T) {
	raw := "Authorization: Bearer my-super-secret\nkey=sk-1234567890abcdef\nCPAMP_ADMIN_KEY=AdminPass123456\nexact=my-custom-mgmt-key-999"
	out := RedactSecrets(raw, []string{"my-custom-mgmt-key-999"})
	for _, leaked := range []string{"my-super-secret", "sk-1234567890abcdef", "AdminPass123456", "my-custom-mgmt-key-999"} {
		if strings.Contains(out, leaked) {
			t.Fatalf("secret leaked in redacted output: %s\noutput=%s", leaked, out)
		}
	}
}

func TestAuthBruteForceLockout(t *testing.T) {
	am, err := NewAuthManager("InitialSecret123")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1700000000, 0)
	am.nowFunc = func() time.Time { return now }

	for i := 0; i < 4; i++ {
		locked, _ := am.RecordFailure("203.0.113.5")
		if locked {
			t.Fatalf("should not lock on attempt %d", i+1)
		}
	}
	locked, _ := am.RecordFailure("203.0.113.5")
	if !locked {
		t.Fatal("should lock on 5th consecutive failure")
	}
	if isLocked, rem := am.CheckLock("203.0.113.5"); !isLocked || rem <= 0 {
		t.Fatalf("expected locked with positive remaining secs, got locked=%v rem=%d", isLocked, rem)
	}
	now = now.Add(6 * time.Minute)
	if isLocked, _ := am.CheckLock("203.0.113.5"); isLocked {
		t.Fatal("expected lock to expire after 6 minutes")
	}
}

func TestExtractBinaryFromTarGzAndChecksum(t *testing.T) {
	dir := t.TempDir()
	archivePath := filepath.Join(dir, "pkg.tar.gz")
	outPath := filepath.Join(dir, "extracted")

	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gw)
	content := []byte("fake-binary-bytes")
	hdr := &tar.Header{
		Name: "CLIProxyAPI_8.1.40_linux_amd64/cli-proxy-api",
		Mode: 0o755,
		Size: int64(len(content)),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(content); err != nil {
		t.Fatal(err)
	}
	_ = tw.Close()
	_ = gw.Close()
	if err := os.WriteFile(archivePath, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := extractBinaryFromTarGz(archivePath, "cli-proxy-api", outPath); err != nil {
		t.Fatalf("extractBinaryFromTarGz failed: %v", err)
	}
	got, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "fake-binary-bytes" {
		t.Fatalf("unexpected content: %q", string(got))
	}

	fakeSum := strings.Repeat("a", 64)
	sumText := fakeSum + "  CLIProxyAPI_8.1.40_linux_amd64.tar.gz\n"
	if parseChecksum(sumText, "CLIProxyAPI_8.1.40_linux_amd64.tar.gz") != fakeSum {
		t.Fatal("parseChecksum failed")
	}
}

func TestCPAMPProxyInjectsButtonAndHandlesETagAndRouting(t *testing.T) {
	const rawHTML = `<!doctype html><html><head><title>CPAMP</title></head><body><div id="root"></div></body></html>`
	var upstreamHits int
	var lastIfNoneMatch string
	var lastAcceptEncoding string

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits++
		lastIfNoneMatch = r.Header.Get("If-None-Match")
		lastAcceptEncoding = r.Header.Get("Accept-Encoding")
		switch r.URL.Path {
		case "/":
			w.Header().Set("Location", "/management.html")
			w.WriteHeader(http.StatusTemporaryRedirect)
		case "/management.html":
			w.Header().Set("ETag", `"abc123"`)
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			if lastIfNoneMatch == `"abc123"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			_, _ = w.Write([]byte(rawHTML))
		case "/gzip.html":
			var buf bytes.Buffer
			gw := gzip.NewWriter(&buf)
			_, _ = gw.Write([]byte(rawHTML))
			_ = gw.Close()
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Encoding", "gzip")
			_, _ = w.Write(buf.Bytes())
		case "/api/ping":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"pong":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	am, err := NewAuthManager("InitialSecret123")
	if err != nil {
		t.Fatal(err)
	}
	stackDir := t.TempDir()
	vm := NewVersionManager(stackDir, defaultComponents())
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	srv, err := NewServer(filepath.Join(stackDir, "cpa-stack.env"), stackDir, upstream.URL, webFS, defaultComponents(), map[string]string{}, am, vm)
	if err != nil {
		t.Fatalf("NewServer failed: %v", err)
	}
	handler := srv.Routes()

	// 1. /ops/health handled directly by cpa-ops, never forwarded to CPAMP
	recOps := httptest.NewRecorder()
	reqOps := httptest.NewRequest(http.MethodGet, "/ops/health", nil)
	handler.ServeHTTP(recOps, reqOps)
	if recOps.Code != http.StatusOK || upstreamHits != 0 {
		t.Fatalf("expected /ops/health handled locally (200, 0 upstream hits), got %d hits=%d", recOps.Code, upstreamHits)
	}

	// 2. 307 redirect passed through untouched
	recRoot := httptest.NewRecorder()
	reqRoot := httptest.NewRequest(http.MethodGet, "/", nil)
	handler.ServeHTTP(recRoot, reqRoot)
	if recRoot.Code != http.StatusTemporaryRedirect || recRoot.Header().Get("Location") != "/management.html" {
		t.Fatalf("unexpected redirect: %d location=%q", recRoot.Code, recRoot.Header().Get("Location"))
	}

	// 3. Plain HTML with stale (untagged) If-None-Match gets busted -> 200 injected + tagged ETag
	recHTML := httptest.NewRecorder()
	reqHTML := httptest.NewRequest(http.MethodGet, "/management.html", nil)
	reqHTML.Header.Set("If-None-Match", `"abc123"`)
	reqHTML.Header.Set("Accept-Encoding", "gzip")
	handler.ServeHTTP(recHTML, reqHTML)
	if recHTML.Code != http.StatusOK {
		t.Fatalf("expected 200 for stale ETag, got %d", recHTML.Code)
	}
	if lastIfNoneMatch != "" || lastAcceptEncoding != "" {
		t.Fatalf("expected stale If-None-Match and Accept-Encoding stripped, got inm=%q ae=%q", lastIfNoneMatch, lastAcceptEncoding)
	}
	bodyHTML := recHTML.Body.String()
	if !strings.Contains(bodyHTML, `id="cpa-ops-fab"`) || !strings.Contains(bodyHTML, `href="/ops/"`) {
		t.Fatalf("expected injected floating button in HTML")
	}
	if strings.Index(bodyHTML, `id="cpa-ops-fab"`) > strings.LastIndex(bodyHTML, "</body>") {
		t.Fatalf("floating button must be placed before </body>")
	}
	if gotCL := recHTML.Header().Get("Content-Length"); gotCL != strconv.Itoa(len(bodyHTML)) {
		t.Fatalf("Content-Length mismatch: header=%q bodyLen=%d", gotCL, len(bodyHTML))
	}
	if recHTML.Header().Get("Accept-Ranges") != "" {
		t.Fatalf("Accept-Ranges should be removed on injected HTML")
	}
	wantETag := `"abc123` + opsETagSuffix + `"`
	if recHTML.Header().Get("ETag") != wantETag {
		t.Fatalf("expected ETag %s, got %q", wantETag, recHTML.Header().Get("ETag"))
	}

	// 4. Tagged If-None-Match hits upstream 304 and re-tags response ETag
	rec304 := httptest.NewRecorder()
	req304 := httptest.NewRequest(http.MethodGet, "/management.html", nil)
	req304.Header.Set("If-None-Match", wantETag)
	handler.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Header().Get("ETag") != wantETag {
		t.Fatalf("expected 304 with tagged ETag %s, got %d etag=%q", wantETag, rec304.Code, rec304.Header().Get("ETag"))
	}

	// 5. Gzipped HTML is decoded, injected, and returned uncompressed
	recGz := httptest.NewRecorder()
	reqGz := httptest.NewRequest(http.MethodGet, "/gzip.html", nil)
	handler.ServeHTTP(recGz, reqGz)
	gzBody, _ := io.ReadAll(recGz.Body)
	if recGz.Code != http.StatusOK || recGz.Header().Get("Content-Encoding") != "" || !strings.Contains(string(gzBody), `id="cpa-ops-fab"`) {
		t.Fatalf("gzip injection failed: code=%d enc=%q", recGz.Code, recGz.Header().Get("Content-Encoding"))
	}

	// 6. JSON API response passed through completely untouched
	recJSON := httptest.NewRecorder()
	reqJSON := httptest.NewRequest(http.MethodGet, "/api/ping", nil)
	handler.ServeHTTP(recJSON, reqJSON)
	if recJSON.Code != http.StatusOK || recJSON.Body.String() != `{"pong":true}` {
		t.Fatalf("JSON passthrough mismatch: %d %q", recJSON.Code, recJSON.Body.String())
	}
}

func TestOpsStaticAssetsServed(t *testing.T) {
	am, err := NewAuthManager("InitialSecret123")
	if err != nil {
		t.Fatal(err)
	}
	stackDir := t.TempDir()
	vm := NewVersionManager(stackDir, defaultComponents())
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	srv, err := NewServer(filepath.Join(stackDir, "cpa-stack.env"), stackDir, "http://127.0.0.1:18317", webFS, defaultComponents(), map[string]string{}, am, vm)
	if err != nil {
		t.Fatalf("NewServer failed: %v", err)
	}
	handler := srv.Routes()

	recIndex := httptest.NewRecorder()
	handler.ServeHTTP(recIndex, httptest.NewRequest(http.MethodGet, "/ops/", nil))
	if recIndex.Code != http.StatusOK || !strings.Contains(recIndex.Body.String(), "./assets/base.css") || !strings.Contains(recIndex.Body.String(), "./assets/app.js") {
		t.Fatalf("unexpected /ops/ response: code=%d", recIndex.Code)
	}

	recCSS := httptest.NewRecorder()
	handler.ServeHTTP(recCSS, httptest.NewRequest(http.MethodGet, "/ops/assets/base.css", nil))
	if recCSS.Code != http.StatusOK || !strings.Contains(recCSS.Header().Get("Content-Type"), "text/css") {
		t.Fatalf("unexpected /ops/assets/base.css response: code=%d ct=%q", recCSS.Code, recCSS.Header().Get("Content-Type"))
	}

	recJS := httptest.NewRecorder()
	handler.ServeHTTP(recJS, httptest.NewRequest(http.MethodGet, "/ops/assets/app.js", nil))
	if recJS.Code != http.StatusOK || !strings.Contains(recJS.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("unexpected /ops/assets/app.js response: code=%d ct=%q", recJS.Code, recJS.Header().Get("Content-Type"))
	}

	recDir := httptest.NewRecorder()
	handler.ServeHTTP(recDir, httptest.NewRequest(http.MethodGet, "/ops/assets/", nil))
	if recDir.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for directory listing /ops/assets/, got %d", recDir.Code)
	}
}
