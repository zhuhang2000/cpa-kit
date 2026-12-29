package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	versionCheckInterval = 6 * time.Hour
	manualCheckCooldown  = 60 * time.Second
)

var (
	cpaVersionRe    = regexp.MustCompile(`(?i)version:\s*v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)`)
	semverRe        = regexp.MustCompile(`^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?$`)
	strictVerLineRe = regexp.MustCompile(`^v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$`)
)

type ComponentSpec struct {
	ID           string
	Name         string
	Repo         string
	AssetPrefix  string
	DirName      string
	BinaryName   string
	Service      string
	HealthAddr   string
	CheckArgs    []string
	SelfUpdate   bool
	UseKitMirror bool
}

type kitManifest struct {
	Version    string `json:"version"`
	Components map[string]struct {
		Version string `json:"version"`
		Assets  map[string]struct {
			File string `json:"file"`
		} `json:"assets"`
	} `json:"components"`
}

type githubAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

type githubRelease struct {
	TagName     string        `json:"tag_name"`
	PublishedAt string        `json:"published_at"`
	HTMLURL     string        `json:"html_url"`
	Assets      []githubAsset `json:"assets"`
}

type ReleaseInfo struct {
	TagName      string `json:"tag_name"`
	Version      string `json:"version"`
	AssetName    string `json:"asset_name"`
	DownloadURL  string `json:"download_url"`
	ChecksumsURL string `json:"checksums_url"`
	HTMLURL      string `json:"html_url"`
	PublishedAt  string `json:"published_at"`
	Error        string `json:"error,omitempty"`
}

type VersionCache struct {
	CheckedAt     time.Time              `json:"checked_at"`
	LastManualTry time.Time              `json:"last_manual_try,omitempty"`
	Releases      map[string]ReleaseInfo `json:"releases"`
}

type ComponentStatus struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Repo            string `json:"repo"`
	Service         string `json:"service"`
	CurrentVersion  string `json:"current_version"`
	LatestVersion   string `json:"latest_version"`
	AssetName       string `json:"asset_name"`
	ReleaseURL      string `json:"release_url"`
	UpdateAvailable bool   `json:"update_available"`
	BreakingMajor   bool   `json:"breaking_major"`
	Error           string `json:"error,omitempty"`
}

type VersionManager struct {
	mu             sync.RWMutex
	stackDir       string
	cachePath      string
	components     []ComponentSpec
	cache          VersionCache
	client         *http.Client
	apiBase        string
	kitReleaseBase string
}

func NewVersionManager(stackDir string, components []ComponentSpec, kitReleaseBaseOpt ...string) *VersionManager {
	kitBase := ""
	if len(kitReleaseBaseOpt) > 0 {
		kitBase = strings.TrimRight(strings.TrimSpace(kitReleaseBaseOpt[0]), "/")
	}
	vm := &VersionManager{
		stackDir:   stackDir,
		cachePath:  filepath.Join(stackDir, "ops", "version-cache.json"),
		components: components,
		cache: VersionCache{
			Releases: make(map[string]ReleaseInfo),
		},
		client: &http.Client{
			Timeout: 15 * time.Second,
		},
		apiBase:        "https://api.github.com",
		kitReleaseBase: kitBase,
	}
	vm.loadCache()
	return vm
}

func (vm *VersionManager) loadCache() {
	data, err := os.ReadFile(vm.cachePath)
	if err != nil {
		return
	}
	var c VersionCache
	if err := json.Unmarshal(data, &c); err != nil {
		return
	}
	if c.Releases == nil {
		c.Releases = make(map[string]ReleaseInfo)
	}
	vm.mu.Lock()
	vm.cache = c
	vm.mu.Unlock()
}

func (vm *VersionManager) saveCacheLocked() {
	data, err := json.MarshalIndent(vm.cache, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(vm.cachePath), 0o755)
	tmp, err := os.CreateTemp(filepath.Dir(vm.cachePath), ".version-cache-*.tmp")
	if err != nil {
		return
	}
	tmpPath := tmp.Name()
	_ = tmp.Chmod(0o600)
	if _, err := tmp.Write(data); err == nil {
		_ = tmp.Sync()
		_ = tmp.Close()
		_ = os.Rename(tmpPath, vm.cachePath)
		return
	}
	_ = tmp.Close()
	_ = os.Remove(tmpPath)
}

// StartBackgroundLoop checks immediately when cache is stale and repeats every 6h.
func (vm *VersionManager) StartBackgroundLoop(ctx context.Context) {
	vm.mu.RLock()
	stale := vm.cache.CheckedAt.IsZero() || time.Since(vm.cache.CheckedAt) >= versionCheckInterval
	vm.mu.RUnlock()

	if stale {
		go vm.Refresh(ctx, false)
	}

	ticker := time.NewTicker(versionCheckInterval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				vm.Refresh(ctx, false)
			}
		}
	}()
}

// Refresh fetches latest GitHub release info for all components.
// Manual checks enforce a 60-second cooldown and return remaining seconds.
func (vm *VersionManager) Refresh(ctx context.Context, manual bool) (int, error) {
	now := time.Now()
	vm.mu.Lock()
	if manual && !vm.cache.LastManualTry.IsZero() {
		elapsed := now.Sub(vm.cache.LastManualTry)
		if elapsed < manualCheckCooldown {
			rem := int((manualCheckCooldown - elapsed).Seconds())
			if rem < 1 {
				rem = 1
			}
			vm.mu.Unlock()
			return rem, fmt.Errorf("检查过于频繁，请 %d 秒后重试", rem)
		}
	}
	if manual {
		vm.cache.LastManualTry = now
	}
	vm.mu.Unlock()

	results := make(map[string]ReleaseInfo, len(vm.components))
	repoCache := make(map[string]githubRelease)
	repoErrs := make(map[string]error)
	var manifest *kitManifest
	var manifestErr error
	manifestLoaded := false
	var firstErr error

	for _, spec := range vm.components {
		var info ReleaseInfo
		var err error
		if spec.UseKitMirror && vm.kitReleaseBase != "" {
			if !manifestLoaded {
				manifest, manifestErr = vm.fetchKitManifest(ctx)
				manifestLoaded = true
			}
			if manifestErr != nil {
				err = manifestErr
			} else {
				info, err = resolveFromManifest(spec, runtime.GOARCH, vm.kitReleaseBase, manifest)
			}
		} else {
			rel, ok := repoCache[spec.Repo]
			if !ok {
				if prevErr, failed := repoErrs[spec.Repo]; failed {
					err = prevErr
				} else {
					rel, err = vm.fetchRepoRelease(ctx, spec.Repo)
					if err != nil {
						repoErrs[spec.Repo] = err
					} else {
						repoCache[spec.Repo] = rel
					}
				}
			}
			if err == nil {
				info = buildReleaseInfo(spec, runtime.GOARCH, rel)
			}
		}
		if err != nil {
			info.Error = err.Error()
			if firstErr == nil {
				firstErr = err
			}
		} else if info.Error != "" && firstErr == nil {
			firstErr = errors.New(info.Error)
		}
		results[spec.ID] = info
	}

	vm.mu.Lock()
	if vm.cache.Releases == nil {
		vm.cache.Releases = make(map[string]ReleaseInfo)
	}
	for id, info := range results {
		// Preserve last successful release metadata if a transient GitHub error occurs.
		if info.Error != "" {
			prev, ok := vm.cache.Releases[id]
			if ok && prev.Version != "" {
				prev.Error = info.Error
				vm.cache.Releases[id] = prev
				continue
			}
		}
		vm.cache.Releases[id] = info
	}
	vm.cache.CheckedAt = now
	vm.saveCacheLocked()
	vm.mu.Unlock()
	return 0, firstErr
}

func (vm *VersionManager) fetchKitManifest(ctx context.Context) (*kitManifest, error) {
	endpoint := strings.TrimRight(vm.kitReleaseBase, "/") + "/manifest.json"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "cpa-ops/0.1")

	resp, err := vm.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("镜像 manifest.json 返回 HTTP %d", resp.StatusCode)
	}
	var m kitManifest
	if err := json.Unmarshal(body, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

func resolveFromManifest(spec ComponentSpec, goarch, baseURL string, m *kitManifest) (ReleaseInfo, error) {
	if m == nil {
		return ReleaseInfo{}, errors.New("manifest.json 为空")
	}
	comp, ok := m.Components[spec.ID]
	if !ok {
		return ReleaseInfo{}, fmt.Errorf("manifest.json 中未包含组件 %s", spec.ID)
	}
	asset, ok := comp.Assets[goarch]
	if !ok || strings.TrimSpace(asset.File) == "" {
		return ReleaseInfo{}, fmt.Errorf("manifest.json 中未找到 %s 对应 linux/%s 的发布包", spec.ID, goarch)
	}
	tag := strings.TrimSpace(comp.Version)
	if tag == "" {
		tag = strings.TrimSpace(m.Version)
	}
	cleanBase := strings.TrimRight(baseURL, "/")
	cleanFile := strings.TrimLeft(asset.File, "/")
	return ReleaseInfo{
		TagName:      tag,
		Version:      normalizeVersion(tag),
		AssetName:    filepath.Base(cleanFile),
		DownloadURL:  cleanBase + "/" + cleanFile,
		ChecksumsURL: cleanBase + "/checksums.txt",
	}, nil
}

func (vm *VersionManager) fetchRepoRelease(ctx context.Context, repo string) (githubRelease, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/releases/latest", strings.TrimRight(vm.apiBase, "/"), repo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return githubRelease{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "cpa-ops/0.1")

	resp, err := vm.client.Do(req)
	if err != nil {
		return githubRelease{}, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return githubRelease{}, err
	}
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
			return githubRelease{}, fmt.Errorf("GitHub API 限流 (HTTP %d)，请稍后重试", resp.StatusCode)
		}
		return githubRelease{}, fmt.Errorf("GitHub API 返回 HTTP %d", resp.StatusCode)
	}

	var rel githubRelease
	if err := json.Unmarshal(body, &rel); err != nil {
		return githubRelease{}, err
	}
	return rel, nil
}

func buildReleaseInfo(spec ComponentSpec, goarch string, rel githubRelease) ReleaseInfo {
	asset, checksumsURL := selectAsset(spec, goarch, rel.Assets)
	info := ReleaseInfo{
		TagName:      rel.TagName,
		Version:      normalizeVersion(rel.TagName),
		AssetName:    asset.Name,
		DownloadURL:  asset.BrowserDownloadURL,
		ChecksumsURL: checksumsURL,
		HTMLURL:      rel.HTMLURL,
		PublishedAt:  rel.PublishedAt,
	}
	if asset.BrowserDownloadURL == "" {
		info.Error = fmt.Sprintf("未在 %s 中找到匹配 linux/%s 的发布包", rel.TagName, goarch)
	}
	return info
}

func selectAsset(spec ComponentSpec, goarch string, assets []githubAsset) (githubAsset, string) {
	var checksumsURL string
	for _, a := range assets {
		if strings.EqualFold(a.Name, "checksums.txt") {
			checksumsURL = a.BrowserDownloadURL
		}
	}

	var patterns []string
	switch goarch {
	case "amd64":
		patterns = []string{"linux_amd64.tar.gz"}
	case "arm64":
		if spec.ID == "cliproxy" {
			patterns = []string{"linux_aarch64.tar.gz", "linux_arm64.tar.gz"}
		} else {
			patterns = []string{"linux_arm64.tar.gz", "linux_aarch64.tar.gz"}
		}
	default:
		return githubAsset{}, checksumsURL
	}

	wantPrefix := strings.ToLower(spec.AssetPrefix)
	for _, suffix := range patterns {
		for _, a := range assets {
			lower := strings.ToLower(a.Name)
			if strings.Contains(lower, "no-plugin") {
				continue
			}
			if wantPrefix != "" && !strings.HasPrefix(lower, wantPrefix) {
				continue
			}
			if strings.HasSuffix(lower, suffix) {
				return a, checksumsURL
			}
		}
	}
	return githubAsset{}, checksumsURL
}

func (vm *VersionManager) GetRelease(id string) (ReleaseInfo, bool) {
	vm.mu.RLock()
	defer vm.mu.RUnlock()
	info, ok := vm.cache.Releases[id]
	return info, ok
}

func (vm *VersionManager) Statuses() ([]ComponentStatus, time.Time) {
	vm.mu.RLock()
	checkedAt := vm.cache.CheckedAt
	releases := make(map[string]ReleaseInfo, len(vm.cache.Releases))
	for k, v := range vm.cache.Releases {
		releases[k] = v
	}
	vm.mu.RUnlock()

	out := make([]ComponentStatus, 0, len(vm.components))
	for _, spec := range vm.components {
		dir := filepath.Join(vm.stackDir, spec.DirName)
		binPath := filepath.Join(dir, spec.BinaryName)
		current := vm.detectCurrentVersion(spec, binPath, dir)
		rel := releases[spec.ID]

		breaking := spec.ID == "cpamp" && isBreakingMajor(current, rel.Version)
		updateAvail := false
		if rel.Version != "" && current != "" && current != "unknown" && !breaking {
			updateAvail = compareSemver(rel.Version, current) > 0
		}
		out = append(out, ComponentStatus{
			ID:              spec.ID,
			Name:            spec.Name,
			Repo:            spec.Repo,
			Service:         spec.Service,
			CurrentVersion:  current,
			LatestVersion:   rel.Version,
			AssetName:       rel.AssetName,
			ReleaseURL:      rel.HTMLURL,
			UpdateAvailable: updateAvail,
			BreakingMajor:   breaking,
			Error:           rel.Error,
		})
	}
	return out, checkedAt
}

func (vm *VersionManager) detectCurrentVersion(spec ComponentSpec, binPath, dir string) string {
	switch spec.ID {
	case "cliproxy":
		return detectCLIProxyVersion(binPath, dir)
	case "cpamp":
		return detectCPAMPVersion(binPath, dir)
	case "cpa-ops":
		if v := normalizeVersion(Version); v != "" {
			return v
		}
		return readDotVersion(dir)
	default:
		return readDotVersion(dir)
	}
}

func detectCLIProxyVersion(binPath, dir string) string {
	if out, err := runWithTimeout(5*time.Second, binPath, "-h"); err == nil {
		if v := parseCLIProxyVersion(out); v != "" {
			return v
		}
	}
	return readDotVersion(dir)
}

func parseCLIProxyVersion(output string) string {
	m := cpaVersionRe.FindStringSubmatch(output)
	if len(m) >= 2 {
		return normalizeVersion(m[1])
	}
	return ""
}

func detectCPAMPVersion(binPath, dir string) string {
	if v := readDotVersion(dir); v != "unknown" {
		return v
	}
	if out, err := runWithTimeout(5*time.Second, binPath, "-v"); err == nil {
		line := strings.TrimSpace(out)
		if idx := strings.IndexByte(line, '\n'); idx >= 0 {
			line = strings.TrimSpace(line[:idx])
		}
		if semverRe.MatchString(line) {
			return normalizeVersion(line)
		}
	}
	if out, err := runWithTimeout(5*time.Second, "strings", binPath); err == nil {
		for _, line := range strings.Split(out, "\n") {
			trimmed := strings.TrimSpace(line)
			if strictVerLineRe.MatchString(trimmed) {
				if v := normalizeVersion(trimmed); v != "" && !strings.HasPrefix(v, "v0.") {
					return v
				}
			}
		}
	}
	return "unknown"
}

func readDotVersion(dir string) string {
	data, err := os.ReadFile(filepath.Join(dir, ".version"))
	if err != nil {
		return "unknown"
	}
	v := normalizeVersion(strings.TrimSpace(string(data)))
	if v == "" {
		return "unknown"
	}
	return v
}

func runWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func normalizeVersion(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	m := semverRe.FindStringSubmatch(s)
	if m == nil {
		return ""
	}
	v := fmt.Sprintf("v%s.%s.%s", m[1], m[2], m[3])
	if m[4] != "" {
		v += "-" + m[4]
	}
	return v
}

func parseSemverParts(raw string) (major, minor, patch int, pre string, ok bool) {
	m := semverRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, 0, 0, "", false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, 0, 0, "", false
	}
	return maj, min, pat, m[4], true
}

// compareSemver returns 1 if a > b, -1 if a < b, 0 if equal or unparseable.
func compareSemver(a, b string) int {
	amaj, amin, apat, apre, aok := parseSemverParts(a)
	bmaj, bmin, bpat, bpre, bok := parseSemverParts(b)
	if !aok || !bok {
		return 0
	}
	if amaj != bmaj {
		if amaj > bmaj {
			return 1
		}
		return -1
	}
	if amin != bmin {
		if amin > bmin {
			return 1
		}
		return -1
	}
	if apat != bpat {
		if apat > bpat {
			return 1
		}
		return -1
	}
	if apre == bpre {
		return 0
	}
	if apre == "" {
		return 1
	}
	if bpre == "" {
		return -1
	}
	if apre > bpre {
		return 1
	}
	return -1
}

// isBreakingMajor blocks blind 1.x -> 2.x upgrades for CPAMP whose SQLite schema changed.
func isBreakingMajor(current, latest string) bool {
	cmaj, _, _, _, cok := parseSemverParts(current)
	lmaj, _, _, _, lok := parseSemverParts(latest)
	if !cok || !lok {
		return false
	}
	return cmaj == 1 && lmaj >= 2
}

func validateGHProxy(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New("加速前缀必须为合法的 http:// 或 https:// 地址，或留空关闭")
	}
	return strings.TrimRight(s, "/"), nil
}

func applyGHProxy(proxyPrefix, rawURL string) string {
	p := strings.TrimRight(strings.TrimSpace(proxyPrefix), "/")
	if p == "" {
		return rawURL
	}
	if !strings.HasPrefix(rawURL, "https://github.com/") && !strings.HasPrefix(rawURL, "https://raw.githubusercontent.com/") {
		return rawURL
	}
	return p + "/" + rawURL
}
