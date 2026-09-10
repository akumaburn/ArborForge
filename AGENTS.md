# ArborForge

## Build & Run
- Build: `go build -o arborforge -ldflags="-s -w" .`
- Run: `ARBORFORGE_PASSWORD=yourpass ./arborforge`
- Run with options: `ARBORFORGE_PORT=9090 ARBORFORGE_ALLOW_ROOT=true ARBORFORGE_PASSWORD=yourpass ./arborforge`
- Install: `./install.sh` (user) or `sudo ./install.sh` (system-wide)
- Start service: `systemctl --user enable --now arborforge`

## Project structure
- `main.go` - HTTP server, routes, SPA handler, auth handlers
- `internal/config/` - Env-based configuration
- `internal/auth/` - Session management, bcrypt password auth
- `internal/api/files.go` - All file operations (list, rename, delete, move, copy, mkdir, upload, info, mounts)
- `internal/api/search.go` - Recursive file search
- `internal/api/thumb.go` - Thumbnail generation and caching
- `web/` - Embedded SPA frontend: `js/app.js` (shell, file browser, preview player), `js/file-picker.js` (browse-and-pick media dialog), `js/compare-view.js` (pairwise compare), `css/style.css`
- `install.sh` - Auto-installation script
- `arborforge.service` - systemd unit

## Architecture
- Single Go binary with embedded web assets (`//go:embed web/*`)
- Session-based auth with cookies + X-Session-Token header for API
- All `/api/*` routes protected by auth middleware
- Frontend is vanilla JS SPA - no build tools needed
- Thumbnails cached to disk, cleaned weekly

## Key conventions
- Use `api.WriteJSON(w, status, api.APIResponse{...})` for JSON responses
- All file operation handlers take `auth *auth.Manager` and return `http.HandlerFunc`
- Blocked system paths: /proc, /sys, /dev, /run. /root blocked unless ALLOW_ROOT=true
- Sort/order params: sort=name|size|date|type, order=asc|desc
- Frontend uses `State` object for all app state

## Tests
- No test suite - manual API testing with curl
- Run full API test: start server, then exercise /api/login, /api/files, /api/search, /api/files/rename, etc.

## Dependencies
- `golang.org/x/crypto` - bcrypt password hashing
- `golang.org/x/image` - high-quality image resizing for thumbnails
- Go standard library for everything else (net/http, embed, image, etc.)
