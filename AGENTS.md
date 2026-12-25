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
- `internal/api/sort.go` - Sort order shared by folder listings and search results
- `internal/api/thumb.go` - Thumbnail rendering (images, ffmpeg video frames), HTTP caching, `/api/thumb/stats`
- `internal/api/thumbcache.go` - Thumbnail RAM LRU and single-flight render collapsing
- `web/` - Embedded SPA frontend: `js/app.js` (shell, file browser, preview player), `js/thumbs.js` (client thumbnail LRU + viewport capture queue), `js/file-picker.js` (browse-and-pick media dialog), `js/compare-view.js` (pairwise compare), `css/style.css`
- `docs/media/` - README demo video, screenshots and their `CREDITS.md`
- `install.sh` - Auto-installation script
- `arborforge.service` - systemd unit

## Architecture
- Single Go binary with embedded web assets (`//go:embed web/*`)
- Session-based auth with cookies + X-Session-Token header for API
- All `/api/*` routes protected by auth middleware
- Frontend is vanilla JS SPA - no build tools needed
- Thumbnails cached in RAM (LRU, `ARBORFORGE_THUMB_MEM_MB`), on disk (cleaned weekly), and in the browser via versioned `v=` URLs
- File list scales to thousands of entries: delegated events, lazy `IntersectionObserver` thumbnails, class-flip selection, scroll retention keyed on folder/search/sort/view

## Key conventions
- Use `api.WriteJSON(w, status, api.APIResponse{...})` for JSON responses
- All file operation handlers take `auth *auth.Manager` and return `http.HandlerFunc`
- Blocked system paths: /proc, /sys, /dev, /run. /root blocked unless ALLOW_ROOT=true
- Sort/order params: sort=name|size|date|type|rating, order=asc|desc (folders first, unrated files last)
- Frontend uses `State` object for all app state

## Tests
- `go test ./...` - unit tests in `internal/api/`: thumbnail cache primitives, media cache headers, listing sort order and search
- No frontend test suite: exercise the UI in a browser, and the API with curl against /api/login, /api/files, /api/search, /api/files/rename, etc.

## Dependencies
- `golang.org/x/crypto` - bcrypt password hashing
- `golang.org/x/image` - high-quality image resizing for thumbnails
- `ffmpeg` (optional, external) - server-side video thumbnails; the browser captures frames when it is missing
- Go standard library for everything else (net/http, embed, image, etc.)
