package main

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Server struct {
	envFile     string
	stackDir    string
	webFS       fs.FS
	indexHTML   []byte
	assetServer http.Handler
	components  []ComponentSpec
	auth        *AuthManager
	versions    *VersionManager
	updater     *UpgradeManager
	cpampProxy  http.Handler

	envMu sync.RWMutex
	env   map[string]string
}

func NewServer(envFile, stackDir, cpampURL string, webFS fs.FS, components []ComponentSpec, env map[string]string, auth *AuthManager, versions *VersionManager) (*Server, error) {
	indexHTML, err := fs.ReadFile(webFS, "index.html")
	if err != nil {
		return nil, fmt.Errorf("read index.html: %w", err)
	}
	proxy, err := newCPAMPProxy(cpampURL)
	if err != nil {
		return nil, err
	}
	s := &Server{
		envFile:     envFile,
		stackDir:    stackDir,
		webFS:       webFS,
		indexHTML:   indexHTML,
		assetServer: http.StripPrefix("/ops/", http.FileServer(http.FS(webFS))),
		components:  components,
		auth:        auth,
		versions:    versions,
		cpampProxy:  proxy,
		env:         env,
	}
	s.updater = NewUpgradeManager(stackDir, versions, s.getGHProxy, s.getSecrets)
	return s, nil
}

func (s *Server) getEnv(key string) string {
	s.envMu.RLock()
	defer s.envMu.RUnlock()
	return s.env[key]
}

func (s *Server) setEnvCache(updates map[string]string) {
	s.envMu.Lock()
	for k, v := range updates {
		s.env[k] = v
	}
	s.envMu.Unlock()
}

func (s *Server) getGHProxy() string {
	return s.getEnv("GH_PROXY")
}

func (s *Server) getSecrets() []string {
	s.envMu.RLock()
	defer s.envMu.RUnlock()
	var list []string
	for _, k := range []string{"CPA_MANAGEMENT_KEY", "CPAMP_ADMIN_KEY", "CPA_MANAGER_ADMIN_KEY", "INITIAL_API_KEY"} {
		if v := s.env[k]; v != "" {
			list = append(list, v)
		}
	}
	return list
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ops", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/ops/", http.StatusPermanentRedirect)
	})
	mux.HandleFunc("GET /ops/", s.handleIndex)
	mux.HandleFunc("GET /ops/assets/", s.handleAsset)
	mux.HandleFunc("GET /ops/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /ops/api/me", s.handleMe)
	mux.HandleFunc("POST /ops/api/login", s.handleLogin)
	mux.HandleFunc("POST /ops/api/logout", s.requireAuth(true, s.handleLogout))
	mux.HandleFunc("GET /ops/api/status", s.requireAuth(false, s.handleStatus))
	mux.HandleFunc("POST /ops/api/check-updates", s.requireAuth(true, s.handleCheckUpdates))
	mux.HandleFunc("POST /ops/api/settings/gh-proxy", s.requireAuth(true, s.handleSetGHProxy))
	mux.HandleFunc("POST /ops/api/upgrade", s.requireAuth(true, s.handleStartUpgrade))
	mux.HandleFunc("GET /ops/api/upgrade/stream", s.requireAuth(false, s.handleUpgradeStream))
	mux.HandleFunc("POST /ops/api/services/restart", s.requireAuth(true, s.handleRestartService))
	mux.HandleFunc("GET /ops/api/logs", s.requireAuth(false, s.handleLogs))
	mux.HandleFunc("POST /ops/api/self-check", s.requireAuth(true, s.handleSelfCheck))
	mux.HandleFunc("POST /ops/api/password", s.requireAuth(true, s.handleChangePassword))

	opsHandler := withSecurityHeaders(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ops" || strings.HasPrefix(r.URL.Path, "/ops/") {
			opsHandler.ServeHTTP(w, r)
			return
		}
		s.cpampProxy.ServeHTTP(w, r)
	})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requireAuth(checkCSRF bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.auth.IsAuthenticated(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "登录已过期，请重新登录"})
			return
		}
		if checkCSRF {
			if err := CheckCSRF(r); err != nil {
				writeJSON(w, http.StatusForbidden, map[string]any{"error": "非法请求来源（CSRF 校验未通过）"})
				return
			}
		}
		next(w, r)
	}
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/ops/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
	_, _ = w.Write(s.indexHTML)
}

func (s *Server) handleAsset(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(r.URL.Path, "/") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	s.assetServer.ServeHTTP(w, r)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": s.auth.IsAuthenticated(r),
		"version":       Version,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if locked, rem := s.auth.CheckLock(ip); locked {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error": fmt.Sprintf("连续失败次数过多，已锁定，请 %d 秒后重试", rem),
		})
		return
	}

	var req struct {
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式无效"})
		return
	}

	if !s.auth.VerifyPassword(req.Password) {
		locked, left := s.auth.RecordFailure(ip)
		if locked {
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error": "连续 5 次密码错误，已锁定 5 分钟",
			})
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error": fmt.Sprintf("管理密码错误，还可以尝试 %d 次", left),
		})
		return
	}

	s.auth.RecordSuccess(ip)
	cookie, err := s.auth.IssueSessionCookie(r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "签发会话失败"})
		return
	}
	http.SetCookie(w, cookie)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, s.auth.ClearSessionCookie(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	comps, checkedAt := s.versions.Statuses()
	checkedStr := ""
	if !checkedAt.IsZero() {
		checkedStr = checkedAt.Format(time.RFC3339)
	}

	var jobSummary *UpgradeJobSummary
	if job := s.updater.CurrentJob(); job != nil {
		sum := job.summary()
		jobSummary = &sum
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ops_version":  Version,
		"api_domain":   s.getEnv("API_DOMAIN"),
		"panel_domain": s.getEnv("PANEL_DOMAIN"),
		"gh_proxy":     s.getGHProxy(),
		"checked_at":   checkedStr,
		"components":   comps,
		"services":     GetServiceStatuses(),
		"system":       GetSystemStats(),
		"current_job":  jobSummary,
	})
}

func (s *Server) handleCheckUpdates(w http.ResponseWriter, r *http.Request) {
	rem, err := s.versions.Refresh(r.Context(), true)
	if rem > 0 {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":             err.Error(),
			"retry_after_secs":  rem,
		})
		return
	}
	comps, checkedAt := s.versions.Statuses()
	resp := map[string]any{
		"ok":         err == nil,
		"checked_at": checkedAt.Format(time.RFC3339),
		"components": comps,
	}
	if err != nil {
		resp["warning"] = err.Error()
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSetGHProxy(w http.ResponseWriter, r *http.Request) {
	var req struct {
		GHProxy string `json:"gh_proxy"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式无效"})
		return
	}
	clean, err := validateGHProxy(req.GHProxy)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	if err := UpdateEnvKeys(s.envFile, map[string]string{"GH_PROXY": clean}); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "写入配置失败: " + err.Error()})
		return
	}
	s.setEnvCache(map[string]string{"GH_PROXY": clean})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "gh_proxy": clean})
}

func (s *Server) handleStartUpgrade(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Component string `json:"component"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式无效"})
		return
	}
	var target *ComponentSpec
	for i := range s.components {
		if s.components[i].ID == req.Component {
			target = &s.components[i]
			break
		}
	}
	if target == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "未知组件: " + req.Component})
		return
	}
	job, err := s.updater.StartUpgrade(*target)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"ok":     true,
		"job_id": job.ID,
		"job":    job.summary(),
	})
}

func (s *Server) handleUpgradeStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "streaming unsupported"})
		return
	}

	job := s.updater.CurrentJob()
	wantID := r.URL.Query().Get("job_id")
	if job == nil || (wantID != "" && job.ID != wantID) {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "未找到对应的升级任务"})
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sendEvent := func(ev LogEvent) {
		data, err := json.Marshal(ev)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
		flusher.Flush()
	}

	history, ch, done := job.subscribe()
	for _, ev := range history {
		sendEvent(ev)
	}
	if done || ch == nil {
		return
	}
	defer job.unsubscribe(ch)

	keepAlive := time.NewTicker(15 * time.Second)
	defer keepAlive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			sendEvent(ev)
			if ev.Type == "done" {
				return
			}
		case <-keepAlive.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleRestartService(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Service string `json:"service"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式无效"})
		return
	}
	if err := RestartAllowedService(req.Service); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": req.Service,
		"state":   queryServiceState(req.Service),
	})
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	service := r.URL.Query().Get("service")
	lines := 100
	if raw := r.URL.Query().Get("lines"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			lines = n
		}
	}
	text, err := GetServiceLogs(service, lines, s.getSecrets())
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": service,
		"logs":    text,
	})
}

func (s *Server) handleSelfCheck(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"results": RunSelfCheck(s.getEnv("INITIAL_API_KEY")),
	})
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式无效"})
		return
	}
	if !s.auth.VerifyPassword(req.OldPassword) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "原管理密码不正确"})
		return
	}
	if err := ValidateNewPassword(req.NewPassword); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	if !s.updater.maintMu.TryLock() {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "当前有升级或改密任务正在执行，请稍后再试"})
		return
	}
	defer s.updater.maintMu.Unlock()

	cpampDir := filepath.Join(s.stackDir, "cpamp")
	cpampBin := filepath.Join(cpampDir, "cpa-manager-plus")
	dbPath := filepath.Join(cpampDir, "data", "usage.sqlite")

	// 先停止 cpa-manager-plus，避免 reset-admin-key 抢不到 SQLite 进程锁
	if err := runSystemctl(20*time.Second, "stop", "cpa-manager-plus"); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "停止 cpa-manager-plus 失败: " + err.Error()})
		return
	}

	if _, err := os.Stat(dbPath); err == nil {
		tmp, err := os.CreateTemp(cpampDir, ".new-admin-key-*")
		if err != nil {
			_ = runSystemctl(20*time.Second, "start", "cpa-manager-plus")
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "创建临时密钥文件失败: " + err.Error()})
			return
		}
		tmpPath := tmp.Name()
		defer os.Remove(tmpPath)

		if err := tmp.Chmod(0o600); err != nil {
			_ = tmp.Close()
			_ = runSystemctl(20*time.Second, "start", "cpa-manager-plus")
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "设置临时密钥权限失败"})
			return
		}
		if _, err := tmp.WriteString(req.NewPassword + "\n"); err != nil {
			_ = tmp.Close()
			_ = runSystemctl(20*time.Second, "start", "cpa-manager-plus")
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "写入临时密钥文件失败"})
			return
		}
		_ = tmp.Close()

		if out, err := runWithTimeout(15*time.Second, cpampBin, "reset-admin-key", "--db-path", dbPath, "--admin-key-file", tmpPath); err != nil {
			_ = runSystemctl(20*time.Second, "start", "cpa-manager-plus")
			msg := RedactSecrets(strings.TrimSpace(out), append(s.getSecrets(), req.NewPassword))
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"error": fmt.Sprintf("重置 CPAMP 面板密码失败（已恢复旧服务）: %s", msg),
			})
			return
		}
	}

	// 严禁触碰 CPA_MANAGEMENT_KEY，仅更新面板与运维页共用的管理密码
	updates := map[string]string{
		"CPAMP_ADMIN_KEY":       req.NewPassword,
		"CPA_MANAGER_ADMIN_KEY": req.NewPassword,
	}
	if err := UpdateEnvKeys(s.envFile, updates); err != nil {
		_ = runSystemctl(20*time.Second, "start", "cpa-manager-plus")
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "更新环境文件失败: " + err.Error()})
		return
	}
	s.setEnvCache(updates)

	if err := runSystemctl(20*time.Second, "start", "cpa-manager-plus"); err != nil {
		log.Printf("warning: restart cpa-manager-plus after password change failed: %v", err)
	} else if err := waitServiceHealthy("cpa-manager-plus", "127.0.0.1:18317", healthWaitMax); err != nil {
		log.Printf("warning: cpa-manager-plus health check after password change: %v", err)
	}

	if err := s.auth.RotatePassword(req.NewPassword); err != nil {
		log.Printf("warning: rotate auth key failed: %v", err)
	}
	http.SetCookie(w, s.auth.ClearSessionCookie(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "管理密码已更新（CPA_MANAGEMENT_KEY 未改动），服务即将重启，请使用新密码重新登录。",
	})

	go func() {
		time.Sleep(800 * time.Millisecond)
		if err := runSystemctlNoBlock(15*time.Second, "restart", "cpa-ops"); err != nil {
			log.Printf("warning: self-restart cpa-ops failed: %v", err)
		}
	}()
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
