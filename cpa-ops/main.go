package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

// Version is overridden at build time via -ldflags "-X main.Version=vX.Y.Z".
var Version = "dev"

//go:embed web/index.html
var embeddedWeb embed.FS

func defaultComponents() []ComponentSpec {
	return []ComponentSpec{
		{
			ID:         "cliproxy",
			Name:       "CLIProxyAPI",
			Repo:       "router-for-me/CLIProxyAPI",
			DirName:    "cli-proxy",
			BinaryName: "cli-proxy-api",
			Service:    "cliproxy",
			HealthAddr: "127.0.0.1:8317",
			CheckArgs:  []string{"-h"},
		},
		{
			ID:         "cpamp",
			Name:       "CPA Manager Plus",
			Repo:       "cpamp-hq/cpamp",
			DirName:    "cpamp",
			BinaryName: "cpa-manager-plus",
			Service:    "cpa-manager-plus",
			HealthAddr: "127.0.0.1:18317",
			CheckArgs:  []string{"-v"},
		},
	}
}

func main() {
	listen := flag.String("listen", "127.0.0.1:18320", "listen address")
	cpampURL := flag.String("cpamp-url", "http://127.0.0.1:18317", "upstream CPA Manager Plus URL")
	envFile := flag.String("env-file", "/etc/cpa-stack.env", "path to cpa-stack env file")
	stackDir := flag.String("stack-dir", "/opt/cpa-stack", "path to cpa-stack root directory")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(Version)
		return
	}

	env, err := LoadEnvFile(*envFile)
	if err != nil {
		log.Fatalf("load env file %s: %v", *envFile, err)
	}
	adminKey := strings.TrimSpace(env["CPAMP_ADMIN_KEY"])
	if adminKey == "" {
		adminKey = strings.TrimSpace(env["CPA_MANAGER_ADMIN_KEY"])
	}
	if adminKey == "" {
		log.Fatalf("missing CPAMP_ADMIN_KEY in %s", *envFile)
	}

	htmlBytes, err := embeddedWeb.ReadFile("web/index.html")
	if err != nil {
		log.Fatalf("load embedded web/index.html: %v", err)
	}

	auth, err := NewAuthManager(adminKey)
	if err != nil {
		log.Fatalf("init auth manager: %v", err)
	}

	components := defaultComponents()
	versions := NewVersionManager(*stackDir, components)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	versions.StartBackgroundLoop(ctx)

	server, err := NewServer(*envFile, *stackDir, *cpampURL, htmlBytes, components, env, auth, versions)
	if err != nil {
		log.Fatalf("init server: %v", err)
	}
	httpSrv := &http.Server{
		Addr:              *listen,
		Handler:           server.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      0, // SSE 升级日志流需要长连接，不设 WriteTimeout
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("cpa-ops %s listening on %s (cpamp=%s, stack=%s)", Version, *listen, *cpampURL, *stackDir)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http server error: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutdownCtx)
}
