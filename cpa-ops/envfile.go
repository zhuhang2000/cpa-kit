package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// LoadEnvFile parses a simple KEY=VALUE env file (comments and blank lines ignored).
func LoadEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	values := make(map[string]string)
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		idx := strings.IndexByte(line, '=')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:idx])
		val := strings.TrimSpace(line[idx+1:])
		if len(val) >= 2 {
			if (val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'') {
				val = val[1 : len(val)-1]
			}
		}
		values[key] = val
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return values, nil
}

// UpdateEnvKeys atomically updates only the given keys in path while preserving
// comments, line ordering, untouched keys, and 0600 file permissions.
func UpdateEnvKeys(path string, updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	for k, v := range updates {
		if strings.TrimSpace(k) == "" || strings.ContainsAny(k, "=\r\n \t") {
			return fmt.Errorf("invalid env key: %q", k)
		}
		if strings.ContainsAny(v, "\r\n") {
			return fmt.Errorf("env value for %s must not contain newlines", k)
		}
	}

	var lines []string
	data, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil {
		raw := string(data)
		raw = strings.TrimSuffix(raw, "\n")
		if raw != "" {
			lines = strings.Split(raw, "\n")
		}
	}

	seen := make(map[string]bool, len(updates))
	for i, orig := range lines {
		trimmed := strings.TrimSpace(orig)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		candidate := strings.TrimPrefix(trimmed, "export ")
		idx := strings.IndexByte(candidate, '=')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(candidate[:idx])
		if newVal, ok := updates[key]; ok {
			lines[i] = key + "=" + formatEnvValue(newVal)
			seen[key] = true
		}
	}

	missing := make([]string, 0, len(updates))
	for k := range updates {
		if !seen[k] {
			missing = append(missing, k)
		}
	}
	sort.Strings(missing)
	for _, k := range missing {
		lines = append(lines, k+"="+formatEnvValue(updates[k]))
	}

	var b strings.Builder
	for _, line := range lines {
		b.WriteString(line)
		b.WriteByte('\n')
	}

	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".cpa-env-*.tmp")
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

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.WriteString(b.String()); err != nil {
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

func formatEnvValue(val string) string {
	if strings.ContainsAny(val, " \t#'\"\\$`") {
		escaped := strings.ReplaceAll(val, `\`, `\\`)
		escaped = strings.ReplaceAll(escaped, `"`, `\"`)
		return `"` + escaped + `"`
	}
	return val
}
