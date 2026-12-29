package main

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxBinaryBytes  = 256 << 20 // 256 MiB
	maxArchiveBytes = 256 << 20 // 256 MiB
	healthWaitMax   = 10 * time.Second
)

type LogEvent struct {
	Type       string `json:"type"` // "log" | "done"
	Message    string `json:"message"`
	Timestamp  string `json:"timestamp"`
	Success    bool   `json:"success,omitempty"`
	Rollback   bool   `json:"rollback,omitempty"`
	Restarting bool   `json:"restarting,omitempty"`
}

type UpgradeJobSummary struct {
	ID          string `json:"id"`
	Component   string `json:"component"`
	TargetVer   string `json:"target_version"`
	Running     bool   `json:"running"`
	Success     bool   `json:"success"`
	Rollback    bool   `json:"rollback"`
	StartedAt   string `json:"started_at"`
	FinishedAt  string `json:"finished_at,omitempty"`
}

type UpgradeJob struct {
	ID         string
	Component  string
	TargetVer  string
	StartedAt  time.Time
	FinishedAt time.Time

	mu          sync.Mutex
	logs        []LogEvent
	done        bool
	success     bool
	rollback    bool
	subscribers map[chan LogEvent]struct{}
}

func newUpgradeJob(id, component, targetVer string) *UpgradeJob {
	return &UpgradeJob{
		ID:          id,
		Component:   component,
		TargetVer:   targetVer,
		StartedAt:   time.Now(),
		subscribers: make(map[chan LogEvent]struct{}),
	}
}

func (j *UpgradeJob) emit(evType, msg string, success, rollback, restarting bool) {
	ev := LogEvent{
		Type:       evType,
		Message:    msg,
		Timestamp:  time.Now().Format("15:04:05"),
		Success:    success,
		Rollback:   rollback,
		Restarting: restarting,
	}
	j.mu.Lock()
	j.logs = append(j.logs, ev)
	if evType == "done" {
		j.done = true
		j.success = success
		j.rollback = rollback
		j.FinishedAt = time.Now()
	}
	subs := make([]chan LogEvent, 0, len(j.subscribers))
	for ch := range j.subscribers {
		subs = append(subs, ch)
	}
	j.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
		}
		if evType == "done" {
			j.mu.Lock()
			if _, ok := j.subscribers[ch]; ok {
				delete(j.subscribers, ch)
				close(ch)
			}
			j.mu.Unlock()
		}
	}
}

func (j *UpgradeJob) logf(format string, args ...any) {
	j.emit("log", fmt.Sprintf(format, args...), false, false, false)
}

func (j *UpgradeJob) finish(success, rollback bool, msg string) {
	j.emit("done", msg, success, rollback, false)
}

func (j *UpgradeJob) finishWithRestart(msg string) {
	j.emit("done", msg, true, false, true)
}

func (j *UpgradeJob) subscribe() ([]LogEvent, chan LogEvent, bool) {
	j.mu.Lock()
	defer j.mu.Unlock()
	history := make([]LogEvent, len(j.logs))
	copy(history, j.logs)
	if j.done {
		return history, nil, true
	}
	ch := make(chan LogEvent, 64)
	j.subscribers[ch] = struct{}{}
	return history, ch, false
}

func (j *UpgradeJob) unsubscribe(ch chan LogEvent) {
	j.mu.Lock()
	if _, ok := j.subscribers[ch]; ok {
		delete(j.subscribers, ch)
		close(ch)
	}
	j.mu.Unlock()
}

func (j *UpgradeJob) summary() UpgradeJobSummary {
	j.mu.Lock()
	defer j.mu.Unlock()
	s := UpgradeJobSummary{
		ID:        j.ID,
		Component: j.Component,
		TargetVer: j.TargetVer,
		Running:   !j.done,
		Success:   j.success,
		Rollback:  j.rollback,
		StartedAt: j.StartedAt.Format(time.RFC3339),
	}
	if !j.FinishedAt.IsZero() {
		s.FinishedAt = j.FinishedAt.Format(time.RFC3339)
	}
	return s
}

type UpgradeManager struct {
	maintMu    sync.Mutex // Shared between upgrades and password rotation
	jobMu      sync.RWMutex
	currentJob *UpgradeJob
	stackDir   string
	versions   *VersionManager
	getSecrets func() []string
	getGHProxy func() string
}

func NewUpgradeManager(stackDir string, versions *VersionManager, getGHProxy func() string, getSecrets func() []string) *UpgradeManager {
	return &UpgradeManager{
		stackDir:   stackDir,
		versions:   versions,
		getGHProxy: getGHProxy,
		getSecrets: getSecrets,
	}
}

func (um *UpgradeManager) CurrentJob() *UpgradeJob {
	um.jobMu.RLock()
	defer um.jobMu.RUnlock()
	return um.currentJob
}

func (um *UpgradeManager) StartUpgrade(spec ComponentSpec) (*UpgradeJob, error) {
	if !um.maintMu.TryLock() {
		return nil, errors.New("已有升级或改密任务正在执行，请等待当前任务完成")
	}

	rel, ok := um.versions.GetRelease(spec.ID)
	if !ok || rel.DownloadURL == "" {
		um.maintMu.Unlock()
		return nil, errors.New("未获取到匹配的发布包信息，请先点击「立即检查更新」")
	}

	dir := filepath.Join(um.stackDir, spec.DirName)
	binPath := filepath.Join(dir, spec.BinaryName)
	currentVer := um.versions.detectCurrentVersion(spec, binPath, dir)
	if spec.ID == "cpamp" && isBreakingMajor(currentVer, rel.Version) {
		um.maintMu.Unlock()
		return nil, fmt.Errorf("检测到跨大版本升级 (%s -> %s)，CPAMP v2 数据库结构不兼容 v1，已阻止自动覆盖升级", currentVer, rel.Version)
	}

	jobID := fmt.Sprintf("%s-%d", spec.ID, time.Now().UnixNano())
	job := newUpgradeJob(jobID, spec.ID, rel.Version)
	um.jobMu.Lock()
	um.currentJob = job
	um.jobMu.Unlock()

	go func() {
		defer um.maintMu.Unlock()
		um.runUpgrade(job, spec, rel)
	}()

	return job, nil
}

func (um *UpgradeManager) runUpgrade(job *UpgradeJob, spec ComponentSpec, rel ReleaseInfo) {
	dir := filepath.Join(um.stackDir, spec.DirName)
	destPath := filepath.Join(dir, spec.BinaryName)
	bakPath := destPath + ".bak"
	newPath := destPath + ".new"
	versionFile := filepath.Join(dir, ".version")

	ghProxy := ""
	if um.getGHProxy != nil {
		ghProxy = um.getGHProxy()
	}

	job.logf("开始升级 %s -> %s (%s)", spec.Name, rel.Version, rel.AssetName)
	if ghProxy != "" {
		job.logf("使用 GitHub 下载加速前缀: %s", ghProxy)
	}

	tmpDir, err := os.MkdirTemp("", "cpa-upgrade-*")
	if err != nil {
		job.finish(false, false, "创建临时目录失败: "+err.Error())
		return
	}
	defer os.RemoveAll(tmpDir)
	defer os.Remove(newPath)

	archivePath := filepath.Join(tmpDir, rel.AssetName)
	downloadURL := applyGHProxy(ghProxy, rel.DownloadURL)
	job.logf("正在下载发布包: %s", rel.AssetName)
	if err := downloadFile(downloadURL, archivePath, maxArchiveBytes, job); err != nil {
		job.finish(false, false, "下载失败: "+err.Error())
		return
	}

	if rel.ChecksumsURL != "" {
		job.logf("正在校验 SHA-256 校验和...")
		checksumsPath := filepath.Join(tmpDir, "checksums.txt")
		if err := downloadFile(applyGHProxy(ghProxy, rel.ChecksumsURL), checksumsPath, 1<<20, nil); err != nil {
			job.finish(false, false, "下载 checksums.txt 失败: "+err.Error())
			return
		}
		rawSum, err := os.ReadFile(checksumsPath)
		if err != nil {
			job.finish(false, false, "读取 checksums.txt 失败: "+err.Error())
			return
		}
		expected := parseChecksum(string(rawSum), rel.AssetName)
		if expected == "" {
			job.logf("警告：checksums.txt 未列出 %s，跳过校验", rel.AssetName)
		} else {
			if err := verifyFileSHA256(archivePath, expected); err != nil {
				job.finish(false, false, "SHA-256 校验失败: "+err.Error())
				return
			}
			job.logf("SHA-256 校验通过")
		}
	}

	job.logf("正在解压目标二进制: %s", spec.BinaryName)
	if err := extractBinaryFromTarGz(archivePath, spec.BinaryName, newPath); err != nil {
		job.finish(false, false, "解压失败: "+err.Error())
		return
	}

	// 停止线上服务前先试跑版本/帮助参数，确认二进制架构与动态库正常
	if len(spec.CheckArgs) > 0 {
		job.logf("执行预检: %s %s", spec.BinaryName, strings.Join(spec.CheckArgs, " "))
		out, err := runWithTimeout(5*time.Second, newPath, spec.CheckArgs...)
		if spec.SelfUpdate {
			if err != nil || strings.TrimSpace(out) == "" {
				job.finish(false, false, fmt.Sprintf("自更新预检失败（%v），已中止覆盖以保护当前服务", err))
				return
			}
			job.logf("预检通过: %s", strings.TrimSpace(out))
		} else if err != nil {
			job.logf("警告：预检命令返回非零状态 (%v)，继续校验可执行性...", err)
			info, statErr := os.Stat(newPath)
			if statErr != nil || info.Size() == 0 {
				job.finish(false, false, "新二进制无效，已中止升级")
				return
			}
		}
	}

	prevVersionBytes, hadPrevVersion := readFileOptional(versionFile)
	hasBackup := false
	if _, err := os.Stat(destPath); err == nil {
		job.logf("备份现有二进制 -> %s", bakPath)
		if err := copyFileAtomic(destPath, bakPath, 0o755); err != nil {
			job.finish(false, false, "备份旧版本失败: "+err.Error())
			return
		}
		hasBackup = true
	}

	// 自更新模式不可提前 systemctl stop 自己（否则会杀死当前进程导致替换中断）
	if spec.SelfUpdate {
		job.logf("原子替换运行中的 %s 二进制并写入 .version (%s)", spec.BinaryName, rel.Version)
		if err := os.Rename(newPath, destPath); err != nil {
			job.finish(false, false, "替换二进制失败: "+err.Error())
			return
		}
		if err := os.Chmod(destPath, 0o755); err != nil {
			job.logf("警告：chmod 失败: %v", err)
		}
		if err := writeFileAtomic(versionFile, []byte(rel.Version+"\n"), 0o644); err != nil {
			job.logf("警告：写入 .version 失败: %v", err)
		}
		job.finishWithRestart(fmt.Sprintf("%s 已替换为 %s，服务将在 1 秒后平滑重启，页面自动重连", spec.Name, rel.Version))
		go func() {
			time.Sleep(800 * time.Millisecond)
			_ = runSystemctlNoBlock(15*time.Second, "restart", spec.Service)
		}()
		return
	}

	job.logf("停止服务 %s ...", spec.Service)
	if err := runSystemctl(20*time.Second, "stop", spec.Service); err != nil {
		job.finish(false, false, "停止服务失败: "+err.Error())
		return
	}

	job.logf("原子替换二进制并写入 .version (%s)", rel.Version)
	if err := os.Rename(newPath, destPath); err != nil {
		if hasBackup {
			_ = runSystemctl(20*time.Second, "start", spec.Service)
		}
		job.finish(false, false, "替换二进制失败: "+err.Error())
		return
	}
	if err := os.Chmod(destPath, 0o755); err != nil {
		job.logf("警告：chmod 失败: %v", err)
	}
	if err := writeFileAtomic(versionFile, []byte(rel.Version+"\n"), 0o644); err != nil {
		job.logf("警告：写入 .version 失败: %v", err)
	}

	job.logf("启动服务 %s 并等待健康检查 (%s)...", spec.Service, spec.HealthAddr)
	startErr := runSystemctl(20*time.Second, "start", spec.Service)
	if startErr == nil {
		startErr = waitServiceHealthy(spec.Service, spec.HealthAddr, healthWaitMax)
	}

	if startErr == nil {
		job.logf("健康检查通过：%s 已成功运行在 %s", spec.Service, rel.Version)
		job.finish(true, false, fmt.Sprintf("%s 已升级到 %s", spec.Name, rel.Version))
		return
	}

	job.logf("新版本启动或健康检查失败: %v", startErr)
	var secrets []string
	if um.getSecrets != nil {
		secrets = um.getSecrets()
	}
	if logs, logErr := GetServiceLogs(spec.Service, 20, secrets); logErr == nil && strings.TrimSpace(logs) != "" {
		job.logf("--- %s 最近错误日志（已脱敏）---\n%s", spec.Service, strings.TrimSpace(logs))
	}

	if !hasBackup {
		job.finish(false, false, "启动失败且无可用备份可供回滚")
		return
	}

	job.logf("正在自动回滚到上一版本...")
	_ = runSystemctl(15*time.Second, "stop", spec.Service)
	if err := copyFileAtomic(bakPath, destPath, 0o755); err != nil {
		job.finish(false, false, "自动回滚失败（无法还原备份）: "+err.Error())
		return
	}
	if hadPrevVersion {
		_ = writeFileAtomic(versionFile, prevVersionBytes, 0o644)
	} else {
		_ = os.Remove(versionFile)
	}
	if err := runSystemctl(20*time.Second, "start", spec.Service); err != nil {
		job.finish(false, true, "已还原旧二进制，但拉起旧服务失败: "+err.Error())
		return
	}
	if err := waitServiceHealthy(spec.Service, spec.HealthAddr, healthWaitMax); err != nil {
		job.finish(false, true, "已还原旧二进制，但健康检查仍未通过: "+err.Error())
		return
	}
	job.logf("自动回滚成功：服务已恢复至旧版本")
	job.finish(false, true, fmt.Sprintf("升级失败（%v），已自动回滚到上一版本", startErr))
}

func waitServiceHealthy(service, healthAddr string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		active := queryServiceState(service) == "active"
		tcpOK := false
		if active {
			conn, err := net.DialTimeout("tcp", healthAddr, time.Second)
			if err == nil {
				_ = conn.Close()
				tcpOK = true
			}
		}
		if active && tcpOK {
			return nil
		}
		if time.Now().After(deadline) {
			if !active {
				return fmt.Errorf("服务 %s 状态异常（非 active）", service)
			}
			return fmt.Errorf("服务 %s 已启动，但端口 %s 无法连通", service, healthAddr)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func downloadFile(rawURL, destPath string, maxBytes int64, job *UpgradeJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "cpa-ops/0.1")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}

	out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}

	limited := io.LimitReader(resp.Body, maxBytes+1)
	buf := make([]byte, 32*1024)
	var written int64
	lastLog := time.Now()
	for {
		n, readErr := limited.Read(buf)
		if n > 0 {
			written += int64(n)
			if written > maxBytes {
				_ = out.Close()
				_ = os.Remove(destPath)
				return fmt.Errorf("下载文件超出大小限制 (%d bytes)", maxBytes)
			}
			if _, wErr := out.Write(buf[:n]); wErr != nil {
				_ = out.Close()
				return wErr
			}
			if job != nil && time.Since(lastLog) >= 2*time.Second {
				if resp.ContentLength > 0 {
					job.logf("已下载 %.1f / %.1f MB (%.0f%%)", float64(written)/(1<<20), float64(resp.ContentLength)/(1<<20), float64(written)*100/float64(resp.ContentLength))
				} else {
					job.logf("已下载 %.1f MB", float64(written)/(1<<20))
				}
				lastLog = time.Now()
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = out.Close()
			return readErr
		}
	}
	if err := out.Close(); err != nil {
		return err
	}
	if job != nil {
		job.logf("下载完成（%.1f MB）", float64(written)/(1<<20))
	}
	return nil
}

func parseChecksum(content, filename string) string {
	for _, line := range strings.Split(content, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		sum := strings.ToLower(strings.TrimSpace(fields[0]))
		name := strings.TrimPrefix(strings.TrimSpace(fields[1]), "*")
		if name == filename && len(sum) == 64 {
			return sum
		}
	}
	return ""
}

func verifyFileSHA256(path, expectedHex string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(got, expectedHex) {
		return fmt.Errorf("期望 %s，实际 %s", expectedHex, got)
	}
	return nil
}

func extractBinaryFromTarGz(archivePath, targetName, outPath string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gr, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gr.Close()

	tr := tar.NewReader(gr)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			continue
		}
		if filepath.Base(hdr.Name) != targetName {
			continue
		}
		if hdr.Size > maxBinaryBytes {
			return fmt.Errorf("二进制体积超出限制: %d", hdr.Size)
		}
		dir := filepath.Dir(outPath)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		tmp, err := os.CreateTemp(dir, ".bin-extract-*")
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
		written, err := io.Copy(tmp, io.LimitReader(tr, maxBinaryBytes+1))
		if err != nil {
			_ = tmp.Close()
			return err
		}
		if written > maxBinaryBytes || written == 0 {
			_ = tmp.Close()
			return fmt.Errorf("解压文件体积异常: %d", written)
		}
		if err := tmp.Chmod(0o755); err != nil {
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
		if err := os.Rename(tmpPath, outPath); err != nil {
			return err
		}
		cleanup = false
		return nil
	}
	return fmt.Errorf("压缩包中未找到目标二进制 %s", targetName)
}

func copyFileAtomic(src, dst string, perm os.FileMode) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return writeFileAtomic(dst, data, perm)
}

func readFileOptional(path string) ([]byte, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	return data, true
}
