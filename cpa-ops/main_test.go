package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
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
	picked, sums := selectAsset("cliproxy", "arm64", cpaAssets)
	if picked.Name != "CLIProxyAPI_8.1.40_linux_aarch64.tar.gz" || sums != "https://example.com/sums" {
		t.Fatalf("unexpected cliproxy arm64 selection: %+v sums=%s", picked, sums)
	}

	cpampAssets := []githubAsset{
		{Name: "cpa-manager-plus_v1.14.14_linux_arm64.tar.gz", BrowserDownloadURL: "https://example.com/cpamp-arm64"},
	}
	picked, _ = selectAsset("cpamp", "arm64", cpampAssets)
	if picked.Name != "cpa-manager-plus_v1.14.14_linux_arm64.tar.gz" {
		t.Fatalf("unexpected cpamp arm64 selection: %+v", picked)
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
