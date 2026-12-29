package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"time"
)

const (
	maxRetryBodyBytes = 10 << 20 // 超过 10MB（如大图请求）直接透传不缓存
	maxErrorBodyBytes = 64 << 10
)

type retryTransport struct {
	base http.RoundTripper
}

// 拼回已读部分，保留剩余流和原始 Close。
func restoreBody(prefix []byte, body io.ReadCloser) io.ReadCloser {
	return struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(prefix), body), body}
}

func (t *retryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	// 仅拦截 POST /v1/responses；WebSocket(GET) 与其他接口直接透传
	if req.Method != http.MethodPost || req.URL.Path != "/v1/responses" ||
		req.Body == nil || req.ContentLength > maxRetryBodyBytes {
		return t.base.RoundTrip(req)
	}

	// 读取最多 maxRetryBodyBytes+1 字节（兼容 chunked 传输 ContentLength == -1）
	origBody := req.Body
	limited, err := io.ReadAll(io.LimitReader(origBody, maxRetryBodyBytes+1))
	if err != nil {
		_ = origBody.Close()
		return nil, err
	}
	if len(limited) > maxRetryBodyBytes {
		reqPass := req.Clone(req.Context())
		reqPass.Body = restoreBody(limited, origBody)
		return t.base.RoundTrip(reqPass)
	}
	_ = origBody.Close()

	send := func(body []byte) (*http.Response, error) {
		r := req.Clone(req.Context())
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		return t.base.RoundTrip(r)
	}

	resp, err := send(limited)
	if err != nil || resp.StatusCode != http.StatusBadRequest {
		// 非 400（包括 200 SSE 流式、401/429/503 等）立刻返回，零缓冲透传
		return resp, err
	}

	// 只检查 400 响应的前 64 KiB，未重试时完整透传。
	errBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
	resp.Body = restoreBody(errBody, resp.Body)
	if readErr != nil || !isEncryptedContentError(errBody, resp.Header.Get("Content-Encoding")) {
		return resp, nil
	}

	cleanedBody, removed := stripEncryptedReasoning(limited)
	if removed == 0 {
		return resp, nil
	}

	_ = resp.Body.Close()
	log.Printf("[retry] 400 thinking_signature_invalid: stripped %d encrypted reasoning item(s) (%d -> %d bytes), retrying %s",
		removed, len(limited), len(cleanedBody), req.URL.Path)
	return send(cleanedBody)
}

func isEncryptedContentError(body []byte, contentEncoding string) bool {
	decoded := body
	if strings.EqualFold(strings.TrimSpace(contentEncoding), "gzip") {
		if gr, err := gzip.NewReader(bytes.NewReader(body)); err == nil {
			if raw, err := io.ReadAll(io.LimitReader(gr, maxErrorBodyBytes)); err == nil {
				decoded = raw
			}
			_ = gr.Close()
		}
	}
	s := string(decoded)
	return strings.Contains(s, "thinking_signature_invalid") ||
		strings.Contains(s, "invalid_encrypted_content") ||
		strings.Contains(s, "Encrypted content item_id did not match")
}

func stripEncryptedReasoning(raw []byte) ([]byte, int) {
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, 0
	}
	input, ok := payload["input"].([]any)
	if !ok || len(input) == 0 {
		return nil, 0
	}

	filtered := slices.DeleteFunc(input, func(item any) bool {
		m, _ := item.(map[string]any)
		ec, _ := m["encrypted_content"].(string)
		return m["type"] == "reasoning" && ec != ""
	})
	removed := len(input) - len(filtered)
	if removed == 0 {
		return nil, 0
	}
	payload["input"] = filtered
	out, err := json.Marshal(payload)
	if err != nil {
		return nil, 0
	}
	return out, removed
}

// 代理自行添加 Expect 时，避免将 CPA 的 100 Continue 透传给 Nginx。
type suppress100ResponseWriter struct {
	http.ResponseWriter
}

func (w *suppress100ResponseWriter) WriteHeader(code int) {
	if code != http.StatusContinue {
		w.ResponseWriter.WriteHeader(code)
	}
}

func (w *suppress100ResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func newProxy(target *url.URL, baseTransport http.RoundTripper) http.Handler {
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.FlushInterval = -1 // SSE 流式立即 flush，零缓冲
	proxy.Transport = &retryTransport{base: baseTransport}

	origDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		origDirector(req)
		// 对带请求体的请求启用 100-continue，让 CPA 先校验 Header 中的 API Key；
		// 避免余额不足/无效 Key 时 CPA 提前 401 关连接导致写请求体触发 connection reset by peer 误报 502。
		if req.ContentLength != 0 {
			req.Header.Set("Expect", "100-continue")
		}
	}

	// 连不上本机 CPA 时直接断连，让 nginx 触发 proxy_next_upstream error 切到备用节点并标 down
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		log.Printf("[error] upstream %s %s failed: %v", r.Method, r.URL.Path, err)
		if conn, _, err := http.NewResponseController(w).Hijack(); err == nil {
			_ = conn.Close()
			return
		}
		w.WriteHeader(http.StatusBadGateway)
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Expect")), "100-continue") {
			w = &suppress100ResponseWriter{w}
		}
		proxy.ServeHTTP(w, r)
	})
}

func main() {
	listen := flag.String("listen", "127.0.0.1:8327", "listen address")
	target := flag.String("target", "http://127.0.0.1:8317", "upstream CPA URL")
	flag.Parse()

	u, err := url.Parse(*target)
	if err != nil {
		log.Fatal(err)
	}

	baseTransport := &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		MaxIdleConns:          200,
		MaxIdleConnsPerHost:   200,
		IdleConnTimeout:       90 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		ResponseHeaderTimeout: 0, // 不限制流式首字与持续时间，由 nginx proxy_read_timeout 控制
	}

	log.Printf("cpa-retry-proxy listening on %s -> %s", *listen, *target)
	log.Fatal(http.ListenAndServe(*listen, newProxy(u, baseTransport)))
}
