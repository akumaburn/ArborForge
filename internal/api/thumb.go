package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"arborforge/internal/auth"
	"arborforge/internal/config"

	"golang.org/x/image/draw"
)

const (
	thumbJPEGQuality   = 85
	videoThumbTimeout  = 8 * time.Second
	videoThumbSeek     = "0.04"
	thumbImmutableTTL  = 604800 // a versioned URL can be cached for a week
	thumbPlaceholderCC = "private, max-age=60"
)

type ThumbnailCache struct {
	thumbDir string
	mem      *memCache
	flight   *flightGroup

	// Generation is CPU and process bound: cap both so a fast scroll through a
	// few thousand files cannot swamp the machine.
	imageSem chan struct{}
	videoSem chan struct{}

	ffmpegPath string
}

func NewThumbnailCache(cfg *config.Config) *ThumbnailCache {
	os.MkdirAll(cfg.ThumbDir, 0755)

	imageWorkers := runtime.NumCPU()
	if imageWorkers < 2 {
		imageWorkers = 2
	}
	videoWorkers := runtime.NumCPU() / 2
	if videoWorkers < 1 {
		videoWorkers = 1
	}
	if videoWorkers > 4 {
		videoWorkers = 4
	}

	tc := &ThumbnailCache{
		thumbDir: cfg.ThumbDir,
		mem:      newMemCache(int64(cfg.ThumbMemMB) * 1024 * 1024),
		flight:   newFlightGroup(),
		imageSem: make(chan struct{}, imageWorkers),
		videoSem: make(chan struct{}, videoWorkers),
	}

	// ffmpeg is optional: with it, video thumbnails are rendered and cached
	// server-side; without it the browser captures frames itself.
	if p, err := exec.LookPath("ffmpeg"); err == nil {
		tc.ffmpegPath = p
	}

	return tc
}

// HasVideoThumbnails reports whether the server can render video frames, so
// the frontend knows whether it needs to capture them itself.
func (tc *ThumbnailCache) HasVideoThumbnails() bool { return tc.ffmpegPath != "" }

// Stats reports thumbnail cache behaviour, which is the quickest way to tell
// whether a large folder is being served from RAM.
func (tc *ThumbnailCache) Stats(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s := tc.mem.stats()
		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data: map[string]interface{}{
				"memory":       s,
				"videoThumbs":  tc.HasVideoThumbnails(),
				"imageWorkers": cap(tc.imageSem),
				"videoWorkers": cap(tc.videoSem),
			},
		})
	}
}

func (tc *ThumbnailCache) Cleanup(maxAge int64) {
	entries, err := os.ReadDir(tc.thumbDir)
	if err != nil {
		return
	}
	now := time.Now().Unix()
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			continue
		}
		if now-info.ModTime().Unix() > maxAge {
			os.Remove(filepath.Join(tc.thumbDir, e.Name()))
		}
	}
}

func (tc *ThumbnailCache) Generate(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Query().Get("path")
		if path == "" {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "path parameter is required",
			})
			return
		}

		path = resolvePath(path)
		if isBlocked(path) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		size := 256
		if s := r.URL.Query().Get("size"); s != "" {
			if parsed, err := strconv.Atoi(s); err == nil && parsed > 0 && parsed <= 1024 {
				size = parsed
			}
		}

		ext := strings.ToLower(filepath.Ext(path))

		info, err := os.Stat(path)
		if err != nil || info.IsDir() {
			writePlaceholder(w, ext, false)
			return
		}

		// The key covers content identity, so an edited file never serves a
		// stale thumbnail out of either cache layer.
		key := thumbKey(path, size, info.ModTime().UnixNano(), info.Size())
		etag := `"` + key[:20] + `"`

		// Only a URL stamped with the file's *current* version may be cached
		// hard. A stamp left over from an earlier listing still gets a fresh
		// thumbnail, but must not be frozen in the browser under that URL.
		versioned := r.URL.Query().Get("v") == fileVersion(info)

		if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, etag) {
			writeThumbHeaders(w, "", etag, versioned)
			w.WriteHeader(http.StatusNotModified)
			return
		}

		entry := tc.mem.get(key)
		if entry == nil {
			entry, err = tc.flight.do(key, func() (*thumbEntry, error) {
				return tc.render(key, path, ext, size, etag)
			})
			if err != nil || entry == nil {
				writePlaceholder(w, ext, isVideoExt(ext))
				return
			}
			tc.mem.put(key, entry)
		}

		writeThumbHeaders(w, entry.contentType, entry.etag, versioned)
		w.Header().Set("Content-Length", strconv.Itoa(len(entry.body)))
		if r.Method == http.MethodHead {
			return
		}
		w.Write(entry.body)
	}
}

// render resolves a thumbnail from the disk cache, or produces and caches one.
func (tc *ThumbnailCache) render(key, path, ext string, size int, etag string) (*thumbEntry, error) {
	diskPath := filepath.Join(tc.thumbDir, key+".jpg")
	if body, err := os.ReadFile(diskPath); err == nil && len(body) > 0 {
		return &thumbEntry{body: body, contentType: "image/jpeg", etag: etag}, nil
	}

	var body []byte
	var err error
	switch {
	case isImageExt(ext):
		body, err = tc.renderImage(path, size)
	case isVideoExt(ext):
		body, err = tc.renderVideo(path, size)
	default:
		return nil, fmt.Errorf("no thumbnail for %s", ext)
	}
	if err != nil {
		return nil, err
	}

	// Best effort: a failed write only costs us the next cold start. Writing
	// through a temp file keeps a torn thumbnail out of the cache.
	if tmp, tmpErr := os.CreateTemp(tc.thumbDir, "tmp-*"); tmpErr == nil {
		_, writeErr := tmp.Write(body)
		tmp.Close()
		if writeErr != nil || os.Rename(tmp.Name(), diskPath) != nil {
			os.Remove(tmp.Name())
		}
	}

	return &thumbEntry{body: body, contentType: "image/jpeg", etag: etag}, nil
}

func (tc *ThumbnailCache) renderImage(path string, size int) ([]byte, error) {
	tc.imageSem <- struct{}{}
	defer func() { <-tc.imageSem }()

	img, err := decodeImage(path)
	if err != nil {
		return nil, err
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, resizeImage(img, size), &jpeg.Options{Quality: thumbJPEGQuality}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// renderVideo grabs a frame with ffmpeg. Seeking slightly into the clip avoids
// the black first frame many encoders produce; very short clips fall back to
// frame zero.
func (tc *ThumbnailCache) renderVideo(path string, size int) ([]byte, error) {
	if tc.ffmpegPath == "" {
		return nil, fmt.Errorf("ffmpeg not available")
	}

	tc.videoSem <- struct{}{}
	defer func() { <-tc.videoSem }()

	scale := fmt.Sprintf("scale=w=%d:h=%d:force_original_aspect_ratio=decrease", size, size)
	var lastErr error
	for _, seek := range []string{videoThumbSeek, "0"} {
		ctx, cancel := context.WithTimeout(context.Background(), videoThumbTimeout)
		cmd := exec.CommandContext(ctx, tc.ffmpegPath,
			"-nostdin", "-loglevel", "error",
			"-ss", seek,
			"-i", path,
			"-frames:v", "1",
			"-vf", scale,
			"-f", "mjpeg",
			"-q:v", "4",
			"-",
		)
		var out, errOut bytes.Buffer
		cmd.Stdout = &out
		cmd.Stderr = &errOut
		err := cmd.Run()
		cancel()

		if err == nil && out.Len() > 0 {
			return out.Bytes(), nil
		}
		detail := strings.TrimSpace(errOut.String())
		if len(detail) > 200 {
			detail = detail[:200]
		}
		switch {
		case err != nil && detail != "":
			lastErr = fmt.Errorf("ffmpeg: %w: %s", err, detail)
		case err != nil:
			lastErr = fmt.Errorf("ffmpeg: %w", err)
		case detail != "":
			lastErr = fmt.Errorf("ffmpeg produced no frame: %s", detail)
		default:
			lastErr = fmt.Errorf("ffmpeg produced no frame")
		}
	}
	return nil, lastErr
}

func thumbKey(path string, size int, modNano, fileSize int64) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s|%d|%d|%d", path, size, modNano, fileSize)))
	return hex.EncodeToString(h[:16])
}

func writeThumbHeaders(w http.ResponseWriter, contentType, etag string, versioned bool) {
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	w.Header().Set("ETag", etag)
	// A URL carrying the file's current version can be cached hard; anything
	// else revalidates and usually gets a cheap 304.
	if versioned {
		w.Header().Set("Cache-Control", fmt.Sprintf("private, max-age=%d, immutable", thumbImmutableTTL))
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
}

func writePlaceholder(w http.ResponseWriter, ext string, video bool) {
	w.Header().Set("Content-Type", "image/svg+xml")
	w.Header().Set("Cache-Control", thumbPlaceholderCC)
	if video {
		w.Write([]byte(videoPlaceholder))
		return
	}
	w.Write([]byte(filePlaceholder(ext)))
}

func isImageExt(ext string) bool { return imageExts[strings.ToLower(ext)] }
func isVideoExt(ext string) bool { return videoExts[strings.ToLower(ext)] }

func decodeImage(path string) (image.Image, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	img, err := png.Decode(f)
	if err == nil {
		return img, nil
	}

	f.Seek(0, 0)
	img, err = jpeg.Decode(f)
	if err == nil {
		return img, nil
	}

	f.Seek(0, 0)
	g, err := gif.Decode(f)
	if err == nil {
		return g, nil
	}

	f.Seek(0, 0)
	img, _, err = image.Decode(f)
	if err == nil {
		return img, nil
	}

	return nil, fmt.Errorf("unsupported image format")
}

func resizeImage(img image.Image, size int) image.Image {
	bounds := img.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()

	var newW, newH int
	if w > h {
		newW = size
		newH = h * size / w
	} else {
		newH = size
		newW = w * size / h
	}

	if newW < 1 {
		newW = 1
	}
	if newH < 1 {
		newH = 1
	}

	dst := image.NewRGBA(image.Rect(0, 0, newW, newH))
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, img.Bounds(), draw.Over, nil)
	return dst
}

func filePlaceholder(ext string) string {
	color := "#4a9eff"
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#1a1a2e" rx="16"/>
  <rect x="64" y="48" width="128" height="160" rx="8" fill="%s" opacity="0.2"/>
  <text x="128" y="128" text-anchor="middle" dominant-baseline="central" font-family="monospace" font-size="48" fill="%s" opacity="0.8">%s</text>
  <text x="128" y="200" text-anchor="middle" dominant-baseline="central" font-family="monospace" font-size="14" fill="#888">%s</text>
</svg>`, color, color, extToEmoji(ext), ext)
}

var videoPlaceholder = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#1a1a2e" rx="16"/>
  <polygon points="96,64 96,192 192,128" fill="#6c5ce7" opacity="0.9"/>
  <circle cx="60" cy="60" r="20" fill="#e74c3c" opacity="0.2"/>
  <rect x="44" y="44" width="32" height="32" rx="4" fill="#e74c3c" opacity="0.3"/>
  <text x="128" y="226" text-anchor="middle" font-family="monospace" font-size="14" fill="#888">video</text>
</svg>`

func extToEmoji(ext string) string {
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".bmp":
		return "🖼"
	case ".gif":
		return "🎞"
	case ".svg":
		return "🎨"
	case ".mp4", ".webm", ".mov", ".avi", ".mkv":
		return "🎬"
	case ".mp3", ".wav", ".flac":
		return "🎵"
	case ".pdf":
		return "📄"
	case ".zip", ".tar", ".gz", ".rar", ".7z":
		return "📦"
	case ".txt", ".md":
		return "📝"
	case ".doc", ".docx":
		return "📃"
	case ".xls", ".xlsx":
		return "📊"
	default:
		return "📄"
	}
}
