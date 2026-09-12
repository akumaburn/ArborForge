package main

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"arborforge/internal/api"
	"arborforge/internal/auth"
	"arborforge/internal/config"
)

//go:embed web/*
var webFS embed.FS

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("Configuration error: %v", err)
	}

	authMgr, err := auth.NewManager(cfg)
	if err != nil {
		log.Fatalf("Auth initialization error: %v", err)
	}

	thumbCache := api.NewThumbnailCache(cfg)
	api.SetAllowRoot(cfg.AllowRoot)
	api.SetServerVideoThumbs(thumbCache.HasVideoThumbnails())
	api.InitRatings(cfg.DataDir)

	stopCleanup := make(chan struct{})
	go func() {
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				thumbCache.Cleanup(86400 * 7)
			case <-stopCleanup:
				return
			}
		}
	}()

	authMgr.StartCleanupLoop(stopCleanup)

	mux := http.NewServeMux()

	// Auth routes
	mux.HandleFunc("/api/login", loginHandler(authMgr, cfg.SessionTTL))
	mux.HandleFunc("/api/logout", logoutHandler(authMgr))
	mux.HandleFunc("/api/check", checkAuthHandler(authMgr))

	// Protected routes
	protected := func(h http.HandlerFunc) http.HandlerFunc {
		return withLogging(auth.AuthMiddleware(authMgr, h))
	}

	// File operations
	mux.HandleFunc("/api/files", protected(api.ListFiles(authMgr)))
	mux.HandleFunc("/api/files/download", protected(api.DownloadFile(authMgr)))
	mux.HandleFunc("/api/files/stream", protected(api.StreamFile(authMgr)))
	mux.HandleFunc("/api/files/upload", protected(api.UploadFile(authMgr)))
	mux.HandleFunc("/api/files/rename", protected(api.RenameFile(authMgr)))
	mux.HandleFunc("/api/files/delete", protected(api.DeleteFiles(authMgr)))
	mux.HandleFunc("/api/files/copy", protected(api.CopyFile(authMgr)))
	mux.HandleFunc("/api/files/mkdir", protected(api.CreateDir(authMgr)))
	mux.HandleFunc("/api/files/info", protected(api.FileInfoEndpoint(authMgr)))

	// Search
	mux.HandleFunc("/api/search", protected(api.SearchFiles(authMgr)))

	// Thumbnails
	mux.HandleFunc("/api/thumb", protected(thumbCache.Generate(authMgr)))
	mux.HandleFunc("/api/thumb/stats", protected(thumbCache.Stats(authMgr)))

	// Ratings
	mux.HandleFunc("/api/ratings", protected(api.RatingsEndpoint(authMgr)))

	// Mounts
	mux.HandleFunc("/api/mounts", protected(api.MountsEndpoint(authMgr)))

	// SPA handler - serve index.html for all non-API, non-static routes
	mux.HandleFunc("/", spaHandler(webFS))

	// Graceful shutdown
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	server := &http.Server{
		Addr:         fmt.Sprintf(":%d", cfg.Port),
		Handler:      corsMiddleware(securityMiddleware(mux)),
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}

	go func() {
		addr := fmt.Sprintf(":%d", cfg.Port)
		log.Printf("ArborForge starting on %s", addr)
		log.Printf("Open http://localhost:%s in your browser", strings.TrimPrefix(addr, ":"))
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Server error: %v", err)
		}
	}()

	<-sigCh
	log.Println("Shutting down...")
	close(stopCleanup)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	server.Shutdown(ctx)
}

func loginHandler(auth *auth.Manager, sessionTTL int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			api.WriteJSON(w, http.StatusMethodNotAllowed, api.APIResponse{
				Success: false, Error: "method not allowed",
			})
			return
		}

		var req struct {
			Password string `json:"password"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			api.WriteJSON(w, http.StatusBadRequest, api.APIResponse{
				Success: false, Error: "invalid request",
			})
			return
		}

		if !auth.VerifyPassword(req.Password) {
			api.WriteJSON(w, http.StatusUnauthorized, api.APIResponse{
				Success: false, Error: "invalid password",
			})
			return
		}

		token := auth.CreateSession()

		http.SetCookie(w, &http.Cookie{
			Name:     "session",
			Value:    token,
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   sessionTTL,
		})

		api.WriteJSON(w, http.StatusOK, api.APIResponse{
			Success: true,
			Data:    map[string]string{"token": token},
		})
	}
}

func logoutHandler(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := ""
		if c, err := r.Cookie("session"); err == nil {
			token = c.Value
		}

		if token != "" {
			auth.InvalidateSession(token)
		}

		http.SetCookie(w, &http.Cookie{
			Name:     "session",
			Value:    "",
			Path:     "/",
			HttpOnly: true,
			MaxAge:   -1,
		})

		api.WriteJSON(w, http.StatusOK, api.APIResponse{Success: true})
	}
}

func checkAuthHandler(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := ""
		if c, err := r.Cookie("session"); err == nil {
			token = c.Value
		}
		if token == "" {
			token = r.Header.Get("X-Session-Token")
		}

		if auth.ValidateSession(token) {
			api.WriteJSON(w, http.StatusOK, api.APIResponse{
				Success: true,
				Data:    map[string]bool{"authenticated": true},
			})
		} else {
			api.WriteJSON(w, http.StatusOK, api.APIResponse{
				Success: true,
				Data:    map[string]bool{"authenticated": false},
			})
		}
	}
}

func spaHandler(webFS embed.FS) http.HandlerFunc {
	subFS, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("Failed to get web sub-filesystem: %v", err)
	}
	fileServer := http.FileServer(http.FS(subFS))

	return func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			api.WriteJSON(w, http.StatusNotFound, api.APIResponse{
				Success: false, Error: "endpoint not found",
			})
			return
		}

		path := r.URL.Path
		if path == "/" {
			path = "/index.html"
		}

		// Check if the file exists
		f, err := subFS.Open(strings.TrimPrefix(path, "/"))
		if err != nil {
			// SPA fallback: serve index.html for client-side routing
			r.URL.Path = "/index.html"
			fileServer.ServeHTTP(w, r)
			return
		}
		f.Close()

		fileServer.ServeHTTP(w, r)
	}
}

func withLogging(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		lw := &loggingResponseWriter{ResponseWriter: w, statusCode: http.StatusOK}
		next(lw, r)
		duration := time.Since(start)
		if lw.statusCode >= 400 {
			log.Printf("%s %s %d %s", r.Method, r.URL.Path, lw.statusCode, duration)
		}
	}
}

type loggingResponseWriter struct {
	http.ResponseWriter
	statusCode int
}

func (lw *loggingResponseWriter) WriteHeader(code int) {
	lw.statusCode = code
	lw.ResponseWriter.WriteHeader(code)
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Session-Token")
		w.Header().Set("Access-Control-Allow-Credentials", "true")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("X-XSS-Protection", "1; mode=block")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")

		next.ServeHTTP(w, r)
	})
}
