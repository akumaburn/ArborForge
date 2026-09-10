# ArborForge

Browser-based file manager for Linux. Self-hosted, lightweight, fast.
Single binary, zero runtime dependencies.

## Features

- Browse all mounted drives and filesystems
- **Mass preview** — 3×3 grid of auto-playing videos with bulk delete
- **Side-by-side compare** — full round-robin comparison tool for images and videos. Groups files by first-frame similarity (block-hash at 120px with 95% threshold), then runs every file against every other file. Tracks wins and converts to a 1–100 score: `score = round(wins / (N−1) × 100)`. Videos are synced (seek, play/pause). Supports images and videos together.
- **Player compare** — a **Compare** button next to Shuffle in the preview player picks any other image or video (browse to any folder) and puts the two side by side: synced seek/play/pause, per-side resolution/bitrate/FPS, audio solo, scoring and delete, plus swap sides and change the compared file without leaving the view.
- **Star rating → Score (1-100)** — rate files with +/- buttons in the preview modal. Scores get a color-coded badge (red→green).
- **Sort by score** — rated files first, unrated last
- **Inline image viewer** with prev/next navigation
- **Inline video playback** with resolution, bitrate, and FPS stats
- **Video looping** in single preview; **shuffle mode** plays random videos with repeat-spacing
- Rename, delete (trash-aware), move/copy files and folders
- Create folders, drag-and-drop upload with progress
- Recursive search with depth-limit protection
- Sort by name, date, size, type, and score
- Multi-file selection with bulk download/move/copy/delete
- Keyboard shortcuts (with modal-aware guard to prevent conflicts)
- Password-protected web interface with persistent sessions (7-day TTL)
- Responsive, touch/VR-friendly UI (adaptive grid, hover-reveal controls)
- REST API for automation
- **Client-side video thumbnails** — real frames captured to canvas, no SVG placeholders
- No cloud services or external dependencies

## Quick Start

```bash
# Run directly
export ARBORFORGE_PASSWORD=your_password
./arborforge

# Open http://localhost:8080
```

## Installation

```bash
# Run install script (user-level)
./install.sh

# Or system-wide
sudo ./install.sh
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `ARBORFORGE_PASSWORD` | required | Web interface password |
| `ARBORFORGE_PORT` | 8080 | HTTP server port |
| `ARBORFORGE_SESSION_TTL` | 604800 (7d) | Session expiry in seconds |
| `ARBORFORGE_THUMB_DIR` | /tmp/arborforge-thumbs | Thumbnail cache |
| `ARBORFORGE_DATA_DIR` | /tmp/arborforge-data | Persistent data (ratings) |
| `ARBORFORGE_LOG` | true | Request logging |
| `ARBORFORGE_ALLOW_ROOT` | false | Allow browsing /root |

## REST API

All endpoints require `X-Session-Token` header or session cookie.

| Method | Path | Description |
|---|---|---|
| POST | `/api/login` | Authenticate |
| POST | `/api/logout` | Deauthenticate |
| GET | `/api/check` | Check auth status |
| GET | `/api/files?path=&sort=&order=` | List directory |
| GET | `/api/files/download?path=` | Download file |
| GET | `/api/files/stream?path=` | Stream file (range requests) |
| POST | `/api/files/upload?path=` | Upload files (multipart) |
| POST | `/api/files/rename` | Rename file/folder |
| POST | `/api/files/delete` | Delete files (trash-aware) |
| POST | `/api/files/copy` | Move/copy files |
| POST | `/api/files/mkdir` | Create folder |
| GET | `/api/files/info?path=` | File metadata + drive info |
| GET | `/api/search?q=&path=` | Search files (depth-limited) |
| GET | `/api/thumb?path=&size=` | Thumbnail generation |
| GET | `/api/ratings?path=` | Get rating for path |
| POST | `/api/ratings` | Set rating (0–100) |
| GET | `/api/mounts` | List mount points |

## Keyboard Shortcuts

| Key | Action |
|---|---|
| Arrow Up/Down | Navigate files |
| Enter | Open folder / file |
| Space | Preview file |
| F2 | Rename selected |
| Delete | Delete selected |
| Ctrl+A | Select all |
| Ctrl+C | Copy |
| Ctrl+X | Cut |
| Ctrl+V | Paste |
| Home | Go to root |
| Backspace | Go up |
| ← / → | In preview: prev/next; In round-robin compare: pick winner |
| C | In preview: compare with another file |
| S | In round-robin compare: skip match; In player compare: toggle sync |
| R | In player compare: restart both clips |
| X | In player compare: swap sides |
| Space | In player compare: play/pause both |
| Esc | Close modal / preview |

## Building

```bash
go build -o arborforge -ldflags="-s -w" .
```

## Architecture

- **Backend**: Go single binary with embedded web assets (`//go:embed web/*`)
- **Session auth**: bcrypt password, in-memory sessions with periodic cleanup
- **Ratings**: JSON file in `$ARBORFORGE_DATA_DIR/ratings.json`
- **Thumbnails**: Server-side for images (Catmull-Rom scaling), client-side for videos (canvas capture)
- **Scene detection**: 160×120 block-hash (16×12 grid of 10×10 grayscale blocks) with aspect-ratio gating
- **Frontend**: Vanilla JS SPA, no build tools or npm — `app.js` (shell, browser, player), `file-picker.js` (media chooser), `compare-view.js` (pairwise compare)

## License

Apache 2.0
