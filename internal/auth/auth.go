package auth

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"arborforge/internal/config"

	"golang.org/x/crypto/bcrypt"
)

type Session struct {
	Token     string
	ExpiresAt time.Time
}

type Manager struct {
	mu          sync.RWMutex
	sessions    map[string]*Session
	password    string
	sessionTTL  time.Duration
}

func NewManager(cfg *config.Config) (*Manager, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(cfg.Password), bcrypt.DefaultCost)
	if err != nil {
		return nil, err
	}

	return &Manager{
		sessions:   make(map[string]*Session),
		password:   string(hash),
		sessionTTL: time.Duration(cfg.SessionTTL) * time.Second,
	}, nil
}

func (m *Manager) CreateSession() string {
	m.mu.Lock()
	defer m.mu.Unlock()

	token := config.RandomToken()
	m.sessions[token] = &Session{
		Token:     token,
		ExpiresAt: time.Now().Add(m.sessionTTL),
	}

	return token
}

func (m *Manager) StartCleanupLoop(stop <-chan struct{}) {
	go func() {
		ticker := time.NewTicker(10 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				m.cleanup()
			case <-stop:
				return
			}
		}
	}()
}

func (m *Manager) ValidateSession(token string) bool {
	if token == "" {
		return false
	}

	m.mu.RLock()
	s, ok := m.sessions[token]
	m.mu.RUnlock()

	if !ok {
		return false
	}

	if time.Now().After(s.ExpiresAt) {
		m.mu.Lock()
		delete(m.sessions, token)
		m.mu.Unlock()
		return false
	}

	return true
}

func (m *Manager) InvalidateSession(token string) {
	m.mu.Lock()
	delete(m.sessions, token)
	m.mu.Unlock()
}

func (m *Manager) VerifyPassword(password string) bool {
	err := bcrypt.CompareHashAndPassword([]byte(m.password), []byte(password))
	return err == nil
}

func (m *Manager) cleanup() {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now()
	for token, s := range m.sessions {
		if now.After(s.ExpiresAt) {
			delete(m.sessions, token)
		}
	}
}

func AuthMiddleware(auth *Manager, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := ""
		if c, err := r.Cookie("session"); err == nil {
			token = c.Value
		}
		if token == "" {
			token = r.Header.Get("X-Session-Token")
		}

		if !auth.ValidateSession(token) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			json.NewEncoder(w).Encode(map[string]interface{}{
				"success": false,
				"error":   "unauthorized",
			})
			return
		}

		next(w, r)
	}
}
