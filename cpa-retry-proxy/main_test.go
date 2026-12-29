package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/textproto"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

func TestRetryOnThinkingSignatureInvalid(t *testing.T) {
	var calls int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		if err := json.Unmarshal(body, &payload); err != nil {
			t.Fatalf("invalid json: %v", err)
		}
		input := payload["input"].([]any)
		if n == 1 {
			if len(input) != 4 {
				t.Fatalf("expected 4 input items on first call, got %d", len(input))
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"code":"thinking_signature_invalid","message":"The encrypted content for item rs_1 could not be verified. Reason: Encrypted content item_id did not match the target item id.","type":"invalid_request_error"}}`))
			return
		}
		// 第二次应只剩 2 项（user + 无密文 reasoning；2 条带 encrypted_content 的 reasoning 都被删掉）
		if len(input) != 2 {
			t.Fatalf("expected 2 input items on retry, got %d", len(input))
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: {\"type\":\"response.completed\"}\n\n"))
	}))
	defer upstream.Close()

	u, _ := url.Parse(upstream.URL)
	proxySrv := httptest.NewServer(newProxy(u, http.DefaultTransport))
	defer proxySrv.Close()

	reqBody := `{
		"model": "gpt-6.2-astra",
		"stream": true,
		"input": [
			{"type": "message", "role": "user", "content": "hi"},
			{"type": "reasoning", "id": "rs_0", "encrypted_content": ""},
			{"type": "reasoning", "id": "rs_1", "encrypted_content": "gAAAAAB_bad_1"},
			{"type": "reasoning", "id": "rs_2", "encrypted_content": "gAAAAAB_bad_2"}
		]
	}`
	resp, err := http.Post(proxySrv.URL+"/v1/responses", "application/json", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("post failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after retry, got %d", resp.StatusCode)
	}
	if atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("expected 2 upstream calls, got %d", calls)
	}
}

func TestPassthroughOther400And429And503(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"moderation_400", 400, `{"error":{"code":"moderation_blocked","type":"image_generation_user_error"}}`},
		{"rate_limit_429", 429, `{"error":{"code":"rate_limit_exceeded"}}`},
		{"unavail_503", 503, `{"error":{"code":"internal_server_error"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				atomic.AddInt32(&calls, 1)
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()

			u, _ := url.Parse(upstream.URL)
			proxySrv := httptest.NewServer(newProxy(u, http.DefaultTransport))
			defer proxySrv.Close()

			resp, err := http.Post(proxySrv.URL+"/v1/responses", "application/json", bytes.NewBufferString(`{"input":[{"type":"reasoning","encrypted_content":"abc"}]}`))
			if err != nil {
				t.Fatalf("post failed: %v", err)
			}
			defer resp.Body.Close()

			gotBody, _ := io.ReadAll(resp.Body)
			if resp.StatusCode != tc.status || string(gotBody) != tc.body {
				t.Fatalf("unexpected response: %d %s", resp.StatusCode, string(gotBody))
			}
			if atomic.LoadInt32(&calls) != 1 {
				t.Fatalf("expected 1 call (no retry), got %d", calls)
			}
		})
	}
}

func TestDisconnectWhenUpstreamDown(t *testing.T) {
	// 指向一个立刻关闭的无效端口
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	deadURL := dead.URL
	dead.Close()

	u, _ := url.Parse(deadURL)
	proxySrv := httptest.NewServer(newProxy(u, http.DefaultTransport))
	defer proxySrv.Close()

	resp, err := http.Get(proxySrv.URL + "/v1/models")
	if err == nil {
		_ = resp.Body.Close()
		t.Fatalf("expected connection error (hijack close), got HTTP %d", resp.StatusCode)
	}
}

func TestUnauthorizedLargeBodyReturns401WithExpectContinue(t *testing.T) {
	var sawExpect int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.EqualFold(r.Header.Get("Expect"), "100-continue") {
			atomic.StoreInt32(&sawExpect, 1)
		}
		// 模拟 CPA 鉴权失败：不读请求体，直接回 401 并关闭连接
		w.Header().Set("Connection", "close")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"invalid api key"}`))
	}))
	defer upstream.Close()

	u, _ := url.Parse(upstream.URL)
	proxySrv := httptest.NewServer(newProxy(u, http.DefaultTransport))
	defer proxySrv.Close()

	// 发送 2MB 大请求体，验证不会因上游提前关连接触发 connection reset by peer
	largeBody := `{"input":[{"type":"message","role":"user","content":"` + strings.Repeat("a", 2<<20) + `"}]}`
	resp, err := http.Post(proxySrv.URL+"/v1/responses", "application/json", strings.NewReader(largeBody))
	if err != nil {
		t.Fatalf("expected clean 401, got transport error: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", resp.StatusCode)
	}
	if atomic.LoadInt32(&sawExpect) != 1 {
		t.Fatalf("expected upstream request to carry Expect: 100-continue")
	}
}

func TestSuppressUnsolicited100ContinueToDownstream(t *testing.T) {
	var sawExpect int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.EqualFold(r.Header.Get("Expect"), "100-continue") {
			atomic.StoreInt32(&sawExpect, 1)
		}
		// 读取请求体，触发 net/http 服务器向上游客户端（代理）发送 HTTP/1.1 100 Continue
		_, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	u, _ := url.Parse(upstream.URL)
	proxySrv := httptest.NewServer(newProxy(u, http.DefaultTransport))
	defer proxySrv.Close()

	var got100 int32
	req, err := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/responses", strings.NewReader(`{"input":"hi"}`))
	if err != nil {
		t.Fatalf("new request failed: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
		Got1xxResponse: func(code int, _ textproto.MIMEHeader) error {
			if code == http.StatusContinue {
				atomic.AddInt32(&got100, 1)
			}
			return nil
		},
	}))

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("post failed: %v", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != `{"ok":true}` {
		t.Fatalf("unexpected response: %d %s", resp.StatusCode, string(body))
	}
	if atomic.LoadInt32(&sawExpect) != 1 {
		t.Fatalf("expected upstream request to carry Expect: 100-continue")
	}
	if atomic.LoadInt32(&got100) != 0 {
		t.Fatalf("downstream client should not receive unsolicited 100 Continue, got %d", got100)
	}
}
