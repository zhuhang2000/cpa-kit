package main

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	maxInjectHTMLBytes = 16 << 20 // 16 MiB（CPAMP 单文件 management.html 约 6.5 MB）
	opsETagSuffix      = "-cpaops1"
)

// opsFabSnippet 注入到 CPAMP 的 </body> 前（位于 #root 之外，不受前端 SPA 路由重渲染影响）。
var opsFabSnippet = []byte(`
<style id="cpa-ops-fab-style">
  #cpa-ops-fab {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 2147483000;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 9px 14px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.9);
    color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.34);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
    font-size: 13px;
    font-weight: 600;
    line-height: 1;
    text-decoration: none;
    letter-spacing: 0.01em;
    transition: transform 0.16s ease, border-color 0.16s ease, background 0.16s ease, color 0.16s ease;
  }
  #cpa-ops-fab:hover {
    transform: translateY(-1px);
    background: rgba(30, 41, 59, 0.96);
    border-color: rgba(96, 165, 250, 0.72);
    color: #ffffff;
  }
  #cpa-ops-fab:focus-visible {
    outline: 3px solid #60a5fa;
    outline-offset: 2px;
  }
  #cpa-ops-fab svg {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
  }
  @media (max-width: 640px) {
    #cpa-ops-fab {
      right: 12px;
      bottom: 12px;
      padding: 8px 12px;
      font-size: 12px;
    }
  }
</style>
<a id="cpa-ops-fab" href="/ops/" title="打开 CPA 运维与一键更新助手">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3"></circle>
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
  </svg>
  <span>运维与更新</span>
</a>
`)

func newCPAMPProxy(targetRaw string) (http.Handler, error) {
	u, err := url.Parse(targetRaw)
	if err != nil {
		return nil, fmt.Errorf("invalid cpamp url %q: %w", targetRaw, err)
	}

	proxy := httputil.NewSingleHostReverseProxy(u)
	proxy.FlushInterval = -1
	proxy.Transport = &http.Transport{
		Proxy:              nil,  // 本机回环通信不走系统代理
		DisableCompression: true, // 禁止 Transport 自动补回 Accept-Encoding: gzip
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 100,
		IdleConnTimeout:     90 * time.Second,
	}

	origDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		origDirector(req)
		if isLikelyHTMLNavigation(req) {
			// 让 CPAMP 返回未压缩完整 HTML，便于直接注入；非 HTML 资源保持原样透传
			req.Header.Del("Accept-Encoding")
			req.Header.Del("Range")
			rewriteIfNoneMatch(req.Header)
		}
	}

	proxy.ModifyResponse = func(resp *http.Response) error {
		if resp.Request == nil || resp.Request.Method != http.MethodGet {
			return nil
		}
		if resp.StatusCode == http.StatusNotModified {
			if isLikelyHTMLNavigation(resp.Request) {
				tagETag(resp.Header)
			}
			return nil
		}
		if resp.StatusCode != http.StatusOK {
			return nil
		}
		ct := strings.ToLower(resp.Header.Get("Content-Type"))
		if !strings.Contains(ct, "text/html") {
			return nil
		}
		if resp.ContentLength > maxInjectHTMLBytes {
			return nil
		}

		enc := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding")))
		if enc != "" && enc != "gzip" {
			return nil
		}

		origBody := resp.Body
		limited, err := io.ReadAll(io.LimitReader(origBody, maxInjectHTMLBytes+1))
		if err != nil {
			_ = origBody.Close()
			return err
		}
		if int64(len(limited)) > maxInjectHTMLBytes {
			resp.Body = struct {
				io.Reader
				io.Closer
			}{io.MultiReader(bytes.NewReader(limited), origBody), origBody}
			return nil
		}
		_ = origBody.Close()

		rawHTML := limited
		if enc == "gzip" {
			gr, err := gzip.NewReader(bytes.NewReader(limited))
			if err != nil {
				resp.Body = io.NopCloser(bytes.NewReader(limited))
				return nil
			}
			decoded, err := io.ReadAll(io.LimitReader(gr, maxInjectHTMLBytes+1))
			_ = gr.Close()
			if err != nil || int64(len(decoded)) > maxInjectHTMLBytes {
				resp.Body = io.NopCloser(bytes.NewReader(limited))
				return nil
			}
			rawHTML = decoded
		}

		injected, ok := injectBeforeBodyClose(rawHTML, opsFabSnippet)
		if !ok {
			resp.Body = io.NopCloser(bytes.NewReader(limited))
			return nil
		}

		resp.Body = io.NopCloser(bytes.NewReader(injected))
		resp.ContentLength = int64(len(injected))
		resp.Header.Set("Content-Length", strconv.Itoa(len(injected)))
		resp.Header.Del("Content-Encoding")
		resp.Header.Del("Accept-Ranges")
		tagETag(resp.Header)
		return nil
	}

	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		log.Printf("[cpamp-proxy] %s %s failed: %v", r.Method, r.URL.Path, err)
		if isLikelyHTMLNavigation(r) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CPAMP 正在启动</title><style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#0e1217;color:#e6edf3;font-family:system-ui,sans-serif}main{max-width:26rem;padding:1.5rem;border:1px solid #2d3540;border-radius:12px;background:#161c24;text-align:center}a{display:inline-block;margin-top:1rem;padding:10px 18px;border-radius:8px;background:#6ea8fe;color:#071b36;font-weight:600;text-decoration:none}</style></head><body><main><h2>CPA Manager Plus 暂不可达</h2><p>服务可能正在重启或升级，可稍后刷新，或直接前往运维页查看日志与状态。</p><a href="/ops/">打开运维与一键更新页</a></main></body></html>`))
			return
		}
		http.Error(w, "CPAMP upstream unavailable", http.StatusBadGateway)
	}

	return proxy, nil
}

func isLikelyHTMLNavigation(req *http.Request) bool {
	if req == nil || req.Method != http.MethodGet {
		return false
	}
	p := strings.ToLower(req.URL.Path)
	if p == "/" || strings.HasSuffix(p, ".html") {
		return true
	}
	return strings.Contains(strings.ToLower(req.Header.Get("Accept")), "text/html")
}

func injectBeforeBodyClose(html, snippet []byte) ([]byte, bool) {
	if bytes.Contains(html, []byte(`id="cpa-ops-fab"`)) {
		return html, false
	}
	lower := bytes.ToLower(html)
	idx := bytes.LastIndex(lower, []byte("</body>"))
	if idx < 0 {
		return html, false
	}
	out := make([]byte, 0, len(html)+len(snippet))
	out = append(out, html[:idx]...)
	out = append(out, snippet...)
	out = append(out, html[idx:]...)
	return out, true
}

func tagETag(h http.Header) {
	etag := strings.TrimSpace(h.Get("ETag"))
	if etag == "" || strings.Contains(etag, opsETagSuffix) {
		return
	}
	if strings.HasSuffix(etag, `"`) {
		h.Set("ETag", etag[:len(etag)-1]+opsETagSuffix+`"`)
	} else {
		h.Set("ETag", etag+opsETagSuffix)
	}
}

// rewriteIfNoneMatch 让旧版未注入按钮的浏览器缓存自动失效，同时保留注入后的 304 缓存命中。
func rewriteIfNoneMatch(h http.Header) {
	inm := strings.TrimSpace(h.Get("If-None-Match"))
	if inm == "" {
		return
	}
	if !strings.Contains(inm, opsETagSuffix) {
		h.Del("If-None-Match")
		return
	}
	h.Set("If-None-Match", strings.ReplaceAll(inm, opsETagSuffix, ""))
}
