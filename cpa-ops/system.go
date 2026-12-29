package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var (
	statusServices = []string{
		"cliproxy",
		"cpa-retry-proxy",
		"cpa-manager-plus",
		"caddy",
		"cpa-ops",
	}
	restartAllowlist = map[string]bool{
		"cliproxy":         true,
		"cpa-manager-plus": true,
		"cpa-retry-proxy":  true,
	}
	logAllowlist = map[string]bool{
		"cliproxy":         true,
		"cpa-retry-proxy":  true,
		"cpa-manager-plus": true,
		"caddy":            true,
		"cpa-ops":          true,
	}

	redactPatterns = []*regexp.Regexp{
		regexp.MustCompile(`sk-[A-Za-z0-9_-]{8,}`),
		regexp.MustCompile(`cpamp_[A-Za-z0-9_-]{8,}`),
	}
	redactGroupPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(authorization:\s*bearer\s+)\S+`),
		regexp.MustCompile(`(?i)(secret-key\s*:\s*)\S+`),
		regexp.MustCompile(`(?i)(--admin-key(?:=|\s+))\S+`),
		regexp.MustCompile(`(?i)((?:CPA_MANAGEMENT_KEY|CPAMP_ADMIN_KEY|CPA_MANAGER_ADMIN_KEY|INITIAL_API_KEY)\s*=\s*)\S+`),
	}
)

type ServiceStatus struct {
	Name        string `json:"name"`
	State       string `json:"state"`
	Active      bool   `json:"active"`
	Restartable bool   `json:"restartable"`
}

type SystemStats struct {
	Arch        string  `json:"arch"`
	CPUCores    int     `json:"cpu_cores"`
	Load1       string  `json:"load_1"`
	Load5       string  `json:"load_5"`
	Load15      string  `json:"load_15"`
	MemTotalMB  uint64  `json:"mem_total_mb"`
	MemUsedMB   uint64  `json:"mem_used_mb"`
	MemPct      float64 `json:"mem_pct"`
	DiskTotalGB float64 `json:"disk_total_gb"`
	DiskUsedGB  float64 `json:"disk_used_gb"`
	DiskPct     float64 `json:"disk_pct"`
	Uptime      string  `json:"uptime"`
}

type CheckResult struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Status string `json:"status"`
	Detail string `json:"detail"`
}

func GetServiceStatuses() []ServiceStatus {
	out := make([]ServiceStatus, 0, len(statusServices))
	for _, svc := range statusServices {
		state := queryServiceState(svc)
		out = append(out, ServiceStatus{
			Name:        svc,
			State:       state,
			Active:      state == "active",
			Restartable: restartAllowlist[svc],
		})
	}
	return out
}

func queryServiceState(service string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", "is-active", service)
	out, err := cmd.Output()
	state := strings.TrimSpace(string(out))
	if state != "" {
		return state
	}
	if err != nil {
		return "inactive"
	}
	return "unknown"
}

func runSystemctl(timeout time.Duration, action, service string) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", action, service)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("systemctl %s %s failed: %s", action, service, msg)
	}
	return nil
}

func runSystemctlNoBlock(timeout time.Duration, action, service string) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", "--no-block", action, service)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("systemctl --no-block %s %s failed: %s", action, service, msg)
	}
	return nil
}

func RestartAllowedService(service string) error {
	if !restartAllowlist[service] {
		return fmt.Errorf("不允许重启服务: %s", service)
	}
	return runSystemctl(20*time.Second, "restart", service)
}

func GetServiceLogs(service string, lines int, secrets []string) (string, error) {
	if !logAllowlist[service] {
		return "", fmt.Errorf("不支持查看服务日志: %s", service)
	}
	if lines <= 0 {
		lines = 100
	}
	if lines > 300 {
		lines = 300
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "journalctl", "-u", service, "-n", strconv.Itoa(lines), "--no-pager")
	out, err := cmd.CombinedOutput()
	text := RedactSecrets(string(out), secrets)
	if err != nil && text == "" {
		return "", err
	}
	return text, nil
}

// RedactSecrets masks exact secret values and common token/key patterns in log output.
func RedactSecrets(raw string, secrets []string) string {
	result := raw
	for _, secret := range secrets {
		s := strings.TrimSpace(secret)
		if len(s) >= 6 {
			result = strings.ReplaceAll(result, s, "[REDACTED]")
		}
	}
	for _, re := range redactPatterns {
		result = re.ReplaceAllString(result, "[REDACTED]")
	}
	for _, re := range redactGroupPatterns {
		result = re.ReplaceAllString(result, "${1}[REDACTED]")
	}
	return result
}

func GetSystemStats() SystemStats {
	stats := SystemStats{
		Arch:     runtime.GOARCH,
		CPUCores: runtime.NumCPU(),
		Load1:    "-",
		Load5:    "-",
		Load15:   "-",
		Uptime:   "-",
	}

	if data, err := os.ReadFile("/proc/loadavg"); err == nil {
		fields := strings.Fields(string(data))
		if len(fields) >= 3 {
			stats.Load1 = fields[0]
			stats.Load5 = fields[1]
			stats.Load15 = fields[2]
		}
	}

	if data, err := os.ReadFile("/proc/meminfo"); err == nil {
		var memTotalKB, memAvailKB uint64
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			val, err := strconv.ParseUint(fields[1], 10, 64)
			if err != nil {
				continue
			}
			switch fields[0] {
			case "MemTotal:":
				memTotalKB = val
			case "MemAvailable:":
				memAvailKB = val
			}
		}
		if memTotalKB > 0 {
			stats.MemTotalMB = memTotalKB / 1024
			usedKB := uint64(0)
			if memTotalKB > memAvailKB {
				usedKB = memTotalKB - memAvailKB
			}
			stats.MemUsedMB = usedKB / 1024
			stats.MemPct = float64(usedKB) * 100 / float64(memTotalKB)
		}
	}

	if data, err := os.ReadFile("/proc/uptime"); err == nil {
		fields := strings.Fields(string(data))
		if len(fields) >= 1 {
			if secs, err := strconv.ParseFloat(fields[0], 64); err == nil {
				stats.Uptime = formatDurationShort(time.Duration(secs) * time.Second)
			}
		}
	}

	var st syscall.Statfs_t
	if err := syscall.Statfs("/", &st); err == nil && st.Blocks > 0 {
		bsize := uint64(st.Bsize)
		totalBytes := uint64(st.Blocks) * bsize
		availBytes := uint64(st.Bavail) * bsize
		usedBytes := uint64(0)
		if totalBytes > availBytes {
			usedBytes = totalBytes - availBytes
		}
		const gb = 1024 * 1024 * 1024
		stats.DiskTotalGB = float64(totalBytes) / gb
		stats.DiskUsedGB = float64(usedBytes) / gb
		stats.DiskPct = float64(usedBytes) * 100 / float64(totalBytes)
	}

	return stats
}

func formatDurationShort(d time.Duration) string {
	totalMin := int(d.Minutes())
	days := totalMin / (60 * 24)
	hours := (totalMin % (60 * 24)) / 60
	mins := totalMin % 60
	if days > 0 {
		return fmt.Sprintf("%d天%d小时", days, hours)
	}
	if hours > 0 {
		return fmt.Sprintf("%d小时%d分", hours, mins)
	}
	return fmt.Sprintf("%d分钟", mins)
}

func RunSelfCheck(initialAPIKey string) []CheckResult {
	client := &http.Client{
		Timeout: 3 * time.Second,
		Transport: &http.Transport{
			Proxy: nil,
		},
	}

	probe := func(name, targetURL, bearer string, expect func(int) (bool, string)) CheckResult {
		req, err := http.NewRequest(http.MethodGet, targetURL, nil)
		if err != nil {
			return CheckResult{Name: name, OK: false, Status: "ERR", Detail: err.Error()}
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := client.Do(req)
		if err != nil {
			return CheckResult{Name: name, OK: false, Status: "ERR", Detail: err.Error()}
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		ok, detail := expect(resp.StatusCode)
		return CheckResult{
			Name:   name,
			OK:     ok,
			Status: fmt.Sprintf("HTTP %d", resp.StatusCode),
			Detail: detail,
		}
	}

	results := []CheckResult{
		probe("CPA 鉴权防线 (:8317 无 Key)", "http://127.0.0.1:8317/v1/models", "", func(code int) (bool, string) {
			if code == http.StatusUnauthorized {
				return true, "鉴权已生效（正确拦截无 Key 请求）"
			}
			return false, fmt.Sprintf("期望 401，实际返回 %d，请检查 api-keys", code)
		}),
		probe("重试代理鉴权透传 (:8327 无 Key)", "http://127.0.0.1:8327/v1/models", "", func(code int) (bool, string) {
			if code == http.StatusUnauthorized {
				return true, "重试代理正常转发并维持鉴权"
			}
			return false, fmt.Sprintf("期望 401，实际返回 %d", code)
		}),
	}

	if strings.TrimSpace(initialAPIKey) != "" {
		results = append(results, probe("API 接口连通性 (:8327 带初始 Key)", "http://127.0.0.1:8327/v1/models", initialAPIKey, func(code int) (bool, string) {
			if code != http.StatusUnauthorized && code < 500 {
				return true, "初始 Key 鉴权通过"
			}
			return false, fmt.Sprintf("返回 %d（如您已删掉初始 Key 可忽略）", code)
		}))
	}

	cpampCheck := probe("CPAMP 管理面板 (:18317)", "http://127.0.0.1:18317/health", "", func(code int) (bool, string) {
		if code < 500 {
			return true, "面板服务响应正常"
		}
		return false, fmt.Sprintf("服务异常 HTTP %d", code)
	})
	if !cpampCheck.OK && strings.HasPrefix(cpampCheck.Status, "HTTP 4") {
		cpampCheck = probe("CPAMP 管理面板 (:18317)", "http://127.0.0.1:18317/", "", func(code int) (bool, string) {
			if code < 500 {
				return true, "面板服务响应正常"
			}
			return false, fmt.Sprintf("服务异常 HTTP %d", code)
		})
	}
	results = append(results, cpampCheck)

	return results
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".cpa-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
