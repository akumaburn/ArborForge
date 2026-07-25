# ArborForge

Browser-based file manager for Linux. Self-hosted, lightweight, fast.

## Features

- Browse all mounted drives and filesystems
- Fast thumbnail grid for images
- Inline image viewer & video playback
- Rename, delete, move/copy files and folders
- Create folders, drag-and-drop upload
- Search files and folders
- Sort by name, date, size, and type
- Multi-file selection with bulk operations
- Keyboard shortcuts
- Password-protected web interface
- REST API for automation
- Responsive, touch/VR-friendly UI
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
| `ARBORFORGE_SESSION_TTL` | 86400 | Session expiry in seconds |
| `ARBORFORGE_THUMB_DIR` | /tmp/arborforge-thumbs | Thumbnail cache |
| `ARBORFORGE_LOG` | true | Request logging |
| `ARBORFORGE_ALLOW_ROOT` | false | Allow browsing /root |

## REST API

All endpoints require `X-Session-Token` header or session cookie.

| Method | Path | Description |
|---|---|---|
| POST | `/api/login` | Authenticate |
| POST | `/api/logout` | Deauthenticate |
| GET | `/api/check` | Check auth status |
| GET | `/api/files?path=` | List directory |
| GET | `/api/files/download?path=` | Download file |
| GET | `/api/files/stream?path=` | Stream file |
| POST | `/api/files/upload?path=` | Upload files |
| POST | `/api/files/rename` | Rename file/folder |
| POST | `/api/files/delete` | Delete files |
| POST | `/api/files/copy` | Move/copy files |
| POST | `/api/files/mkdir` | Create folder |
| GET | `/api/files/info?path=` | File metadata |
| GET | `/api/search?q=&path=` | Search files |
| GET | `/api/thumb?path=&size=` | Thumbnail |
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

## Building

```bash
go build -o arborforge -ldflags="-s -w" .
```

## License

Apache 2.0
