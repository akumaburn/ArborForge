package config

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
)

type Config struct {
	Port        int
	Password    string
	SessionTTL  int
	ThumbDir    string
	ThumbMemMB  int
	DataDir     string
	LogRequests bool
	AllowRoot   bool
}

func Load() (*Config, error) {
	cfg := &Config{
		Port:        8080,
		SessionTTL:  604800,
		ThumbDir:    "/tmp/arborforge-thumbs",
		ThumbMemMB:  192,
		DataDir:     "/tmp/arborforge-data",
		LogRequests: true,
		AllowRoot:   false,
	}

	if v := os.Getenv("ARBORFORGE_PORT"); v != "" {
		p, err := strconv.Atoi(v)
		if err != nil {
			return nil, fmt.Errorf("invalid ARBORFORGE_PORT: %w", err)
		}
		cfg.Port = p
	}

	cfg.Password = os.Getenv("ARBORFORGE_PASSWORD")
	if cfg.Password == "" {
		return nil, fmt.Errorf("ARBORFORGE_PASSWORD environment variable is required")
	}

	if v := os.Getenv("ARBORFORGE_SESSION_TTL"); v != "" {
		ttl, err := strconv.Atoi(v)
		if err != nil {
			return nil, fmt.Errorf("invalid ARBORFORGE_SESSION_TTL: %w", err)
		}
		cfg.SessionTTL = ttl
	}

	if v := os.Getenv("ARBORFORGE_THUMB_DIR"); v != "" {
		cfg.ThumbDir = v
	}

	if v := os.Getenv("ARBORFORGE_THUMB_MEM_MB"); v != "" {
		mb, err := strconv.Atoi(v)
		if err != nil || mb < 0 {
			return nil, fmt.Errorf("invalid ARBORFORGE_THUMB_MEM_MB: %s", v)
		}
		cfg.ThumbMemMB = mb
	}

	if v := os.Getenv("ARBORFORGE_DATA_DIR"); v != "" {
		cfg.DataDir = v
	}

	if v := os.Getenv("ARBORFORGE_LOG"); v == "0" || v == "false" {
		cfg.LogRequests = false
	}

	if v := os.Getenv("ARBORFORGE_ALLOW_ROOT"); v == "1" || v == "true" {
		cfg.AllowRoot = true
	}

	return cfg, nil
}

func RandomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic("failed to generate random token: " + err.Error())
	}
	return hex.EncodeToString(b)
}
