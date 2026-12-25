# ArborForge

Browser-based file manager for Linux. Self-hosted, lightweight, fast.
Single binary, zero runtime dependencies.

[![ArborForge demo: mass preview, a 2,440-file folder, synced compare and round-robin ranking](docs/media/demo-preview.webp)](docs/media/arborforge-demo.mp4)

**[Watch the full demo](docs/media/arborforge-demo.mp4)** (80 seconds, no sound)

| | |
|:---:|:---:|
| [![Photo folder in grid view with score badges](docs/media/browse.webp)](docs/media/browse.webp)<br>Browse with thumbnails and scores | [![Nine videos playing in a 3 by 3 grid](docs/media/mass-preview.webp)](docs/media/mass-preview.webp)<br>Mass preview with bulk select |
| [![Two encodes of the same clip side by side](docs/media/compare.webp)](docs/media/compare.webp)<br>Synced side-by-side compare | [![Video player with resolution, bitrate and frame rate](docs/media/player.webp)](docs/media/player.webp)<br>Player with stats and scoring |

<sub>Demo media is openly licensed stock footage and photos. See [credits](docs/media/CREDITS.md).</sub>

## Features

- Browse all mounted drives and filesystems
- **Mass preview** — 3×3 grid of auto-playing videos with bulk delete
- **Side-by-side compare** — full round-robin comparison tool for images and videos. Groups files by first-frame similarity (block-hash at 120px with 95% threshold), then runs every file against every other file. Tracks wins and converts to a 1–100 score: `score = round(wins / (N−1) × 100)`. Videos are synced (seek, play/pause). Supports images and videos together.
- **Player compare** — a **Compare** button next to Shuffle in the preview player picks any other image or video (browse to any folder) and puts the two side by side: synced seek/play/pause, per-side resolution/bitrate/FPS, audio solo, scoring and delete, plus swap sides and change the compared file without leaving the view.
- **Star rating → Score (1-100)** — rate files with +/- buttons in the preview modal. Scores get a color-coded badge (red→green).
- **Sort by score** — highest first, or lowest first on a second click; unrated files always come last
- **Inline image viewer** with prev/next navigation
- **Inline video playback** with resolution, bitrate, and FPS stats
- **Video looping** in single preview; **shuffle mode** plays random videos with repeat-spacing
- Rename, delete (trash-aware), move/copy files and folders
- Create folders, drag-and-drop upload with progress
- Recursive search with depth-limit protection
- Sort folders and search results by name, date, size, type, and score
- Multi-file selection with bulk download/move/copy/delete
- **Built for large folders** — thousands of files per folder: thumbnails load only for what is on screen, selecting a file repaints just that tile, and **Refresh keeps your scroll position** instead of throwing you back to the top
- Keyboard shortcuts (with modal-aware guard to prevent conflicts)
- Password-protected web interface with persistent sessions (7-day TTL)
- Responsive, touch/VR-friendly UI (adaptive grid, hover-reveal controls)
- REST API for automation
- **Real thumbnails for images and videos**, cached in RAM, on disk and in the browser — see [Thumbnails](#thumbnails)
- No cloud services or external dependencies

## Quick Start

```bash
# Run directly
export ARBORFORGE_PASSWORD=your_password
./arborforge

# Open http://localhost:8080
```

`ffmpeg` on `PATH` is optional. With it, video thumbnails are rendered on the
server; without it, the browser captures frames itself for the tiles you can see.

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
| `ARBORFORGE_THUMB_DIR` | /tmp/arborforge-thumbs | Thumbnail disk cache |
| `ARBORFORGE_THUMB_MEM_MB` | 192 | Thumbnail RAM cache budget (0 disables it) |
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
| GET | `/api/search?q=&path=&sort=&order=` | Search files (depth-limited) |
| GET | `/api/thumb?path=&size=&v=` | Thumbnail (`v` = file version, enables immutable caching) |
| GET | `/api/thumb/stats` | Thumbnail cache counters and worker limits |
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

## Thumbnails

Opening a folder of several thousand files asks for one thumbnail per file, so
each one is rendered once and then answered from the cheapest place that still
has it:

1. **Browser** — thumbnail URLs carry the file's modification time (`v=`), so
   they are served `immutable` for a week. Revisiting a folder issues no
   thumbnail requests at all; a replaced file gets a new URL and a new frame.
2. **RAM** — a least-recently-used cache (`ARBORFORGE_THUMB_MEM_MB`, 192 MB by
   default) holds the hottest thumbnails, evicting against a byte budget.
3. **Disk** — `ARBORFORGE_THUMB_DIR`, keyed by path, size, mtime and file size,
   so it survives restarts and is cleaned weekly.

Rendering itself is bounded and deduplicated: concurrent requests for the same
thumbnail collapse into one render, image decodes are capped at one per CPU, and
ffmpeg runs at most four at a time. Video frames come from ffmpeg when it is
installed; otherwise the browser captures them with a canvas, a few at a time,
and keeps the results in an in-page LRU of object URLs.

The client only asks for what it needs. Tiles are lazy images watched by an
`IntersectionObserver`, so scrolling streams thumbnails in rather than firing
thousands of requests on open.

## Building

```bash
go build -o arborforge -ldflags="-s -w" .
```

## Architecture

- **Backend**: Go single binary with embedded web assets (`//go:embed web/*`)
- **Session auth**: bcrypt password, in-memory sessions with periodic cleanup
- **Ratings**: JSON file in `$ARBORFORGE_DATA_DIR/ratings.json`
- **Thumbnails**: Server-side rendering (Catmull-Rom scaling for images, ffmpeg for video frames) behind a RAM LRU, a disk cache and versioned immutable URLs; browser canvas capture as the video fallback
- **Scene detection**: 160×120 block-hash (16×12 grid of 10×10 grayscale blocks) with aspect-ratio gating
- **Frontend**: Vanilla JS SPA, no build tools or npm — `app.js` (shell, browser, player), `thumbs.js` (thumbnail cache and viewport queue), `file-picker.js` (media chooser), `compare-view.js` (pairwise compare)
- **Large folders**: one delegated listener per event for the whole list, selection as a class flip rather than a re-render, and scroll restored whenever the folder, search, sort and view are unchanged

## License

Apache 2.0
