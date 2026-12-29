package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookieName  = "cpa_ops_session"
	sessionTTL         = 24 * time.Hour
	maxLoginFailures   = 5
	loginLockDuration  = 5 * time.Minute
	csrfHeaderName     = "X-Requested-With"
	csrfHeaderExpected = "cpa-ops"
)

type loginAttempt struct {
	failures    int
	lockedUntil time.Time
}

type AuthManager struct {
	mu           sync.RWMutex
	passwordHash [32]byte
	signKey      [32]byte
	attempts     map[string]*loginAttempt
	nowFunc      func() time.Time
}

func NewAuthManager(password string) (*AuthManager, error) {
	if strings.TrimSpace(password) == "" {
		return nil, errors.New("CPAMP_ADMIN_KEY must not be empty")
	}
	am := &AuthManager{
		passwordHash: sha256.Sum256([]byte(password)),
		attempts:     make(map[string]*loginAttempt),
		nowFunc:      time.Now,
	}
	if _, err := rand.Read(am.signKey[:]); err != nil {
		return nil, err
	}
	return am, nil
}

func (a *AuthManager) VerifyPassword(password string) bool {
	digest := sha256.Sum256([]byte(password))
	a.mu.RLock()
	expected := a.passwordHash
	a.mu.RUnlock()
	return subtle.ConstantTimeCompare(digest[:], expected[:]) == 1
}

// RotatePassword updates the expected password hash and rotates the HMAC signing
// key so every existing browser session is immediately invalidated.
func (a *AuthManager) RotatePassword(newPassword string) error {
	var newKey [32]byte
	if _, err := rand.Read(newKey[:]); err != nil {
		return err
	}
	a.mu.Lock()
	a.passwordHash = sha256.Sum256([]byte(newPassword))
	a.signKey = newKey
	a.attempts = make(map[string]*loginAttempt)
	a.mu.Unlock()
	return nil
}

// CheckLock returns whether ip is currently locked and the remaining seconds.
func (a *AuthManager) CheckLock(ip string) (bool, int) {
	now := a.nowFunc()
	a.mu.Lock()
	defer a.mu.Unlock()
	rec, ok := a.attempts[ip]
	if !ok {
		return false, 0
	}
	if !rec.lockedUntil.IsZero() && now.Before(rec.lockedUntil) {
		rem := int(rec.lockedUntil.Sub(now).Seconds())
		if rem < 1 {
			rem = 1
		}
		return true, rem
	}
	if !rec.lockedUntil.IsZero() && !now.Before(rec.lockedUntil) {
		delete(a.attempts, ip)
	}
	return false, 0
}

// RecordFailure increments failure counter for ip and locks after maxLoginFailures.
func (a *AuthManager) RecordFailure(ip string) (locked bool, remainingAttempts int) {
	now := a.nowFunc()
	a.mu.Lock()
	defer a.mu.Unlock()
	rec, ok := a.attempts[ip]
	if !ok || (!rec.lockedUntil.IsZero() && !now.Before(rec.lockedUntil)) {
		rec = &loginAttempt{}
		a.attempts[ip] = rec
	}
	rec.failures++
	if rec.failures >= maxLoginFailures {
		rec.lockedUntil = now.Add(loginLockDuration)
		return true, 0
	}
	return false, maxLoginFailures - rec.failures
}

func (a *AuthManager) RecordSuccess(ip string) {
	a.mu.Lock()
	delete(a.attempts, ip)
	a.mu.Unlock()
}

func (a *AuthManager) IssueSessionCookie(r *http.Request) (*http.Cookie, error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	exp := a.nowFunc().Add(sessionTTL).Unix()
	payload := fmt.Sprintf("%d.%s", exp, hex.EncodeToString(nonce))
	encodedPayload := base64.RawURLEncoding.EncodeToString([]byte(payload))

	a.mu.RLock()
	sig := signPayload(encodedPayload, a.signKey[:])
	a.mu.RUnlock()

	value := encodedPayload + "." + base64.RawURLEncoding.EncodeToString(sig)
	return &http.Cookie{
		Name:     sessionCookieName,
		Value:    value,
		Path:     "/ops/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(r),
		MaxAge:   int(sessionTTL.Seconds()),
	}, nil
}

func (a *AuthManager) ClearSessionCookie(r *http.Request) *http.Cookie {
	return &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/ops/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(r),
		MaxAge:   -1,
	}
}

func (a *AuthManager) IsAuthenticated(r *http.Request) bool {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || c.Value == "" {
		return false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 2 {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	a.mu.RLock()
	expected := signPayload(parts[0], a.signKey[:])
	a.mu.RUnlock()
	if !hmac.Equal(sig, expected) {
		return false
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return false
	}
	idx := strings.IndexByte(string(rawPayload), '.')
	if idx <= 0 {
		return false
	}
	exp, err := strconv.ParseInt(string(rawPayload[:idx]), 10, 64)
	if err != nil {
		return false
	}
	return a.nowFunc().Unix() < exp
}

func signPayload(encodedPayload string, key []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(encodedPayload))
	return mac.Sum(nil)
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if isLoopbackRemote(r.RemoteAddr) {
		proto := strings.TrimSpace(strings.ToLower(r.Header.Get("X-Forwarded-Proto")))
		return proto == "https"
	}
	return false
}

func isLoopbackRemote(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if isLoopbackRemote(r.RemoteAddr) {
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if idx := strings.IndexByte(xff, ','); idx >= 0 {
				return strings.TrimSpace(xff[:idx])
			}
			return xff
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
	}
	return host
}

// CheckCSRF defends mutating POST requests using a custom header + Origin host check.
func CheckCSRF(r *http.Request) error {
	if r.Header.Get(csrfHeaderName) != csrfHeaderExpected {
		return errors.New("missing or invalid CSRF header")
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Host == "" {
			return errors.New("invalid Origin header")
		}
		if !strings.EqualFold(u.Host, r.Host) {
			return errors.New("cross-origin request blocked")
		}
	}
	return nil
}

func ValidateNewPassword(pw string) error {
	if len(pw) < 12 || len(pw) > 128 {
		return errors.New("新密码长度须为 12–128 位")
	}
	for i := 0; i < len(pw); i++ {
		ch := pw[i]
		if ch < 33 || ch > 126 {
			return errors.New("新密码仅支持可打印 ASCII 字符且不能包含空格")
		}
		if ch == '"' || ch == '\'' || ch == '\\' {
			return errors.New("新密码不能包含引号或反斜杠")
		}
	}
	return nil
}
