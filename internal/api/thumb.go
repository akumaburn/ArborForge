package api

import (
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"image/gif"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"arborforge/internal/auth"
	"arborforge/internal/config"

	"golang.org/x/image/draw"
)

type ThumbnailCache struct {
	thumbDir string
}

func NewThumbnailCache(cfg *config.Config) *ThumbnailCache {
	os.MkdirAll(cfg.ThumbDir, 0755)
	return &ThumbnailCache{thumbDir: cfg.ThumbDir}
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
	fn := func(w http.ResponseWriter, r *http.Request) {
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

		thumbName := fmt.Sprintf("%s_%d.jpg", thumbnailHash(path), size)
		thumbPath := filepath.Join(tc.thumbDir, thumbName)

		if _, err := os.Stat(thumbPath); err == nil {
			http.ServeFile(w, r, thumbPath)
			return
		}

		ext := filepath.Ext(path)
		if videoExts[ext] {
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Write([]byte(videoPlaceholder))
			return
		}

		if !imageExts[ext] {
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Write([]byte(filePlaceholder(ext)))
			return
		}

		img, err := decodeImage(path)
		if err != nil {
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Write([]byte(filePlaceholder(ext)))
			return
		}

		thumb := resizeImage(img, size)
		if err := saveJPEG(thumb, thumbPath, 85); err != nil {
			w.Header().Set("Content-Type", "image/jpeg")
			jpeg.Encode(w, thumb, &jpeg.Options{Quality: 85})
			return
		}

		http.ServeFile(w, r, thumbPath)
	}
	return fn
}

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

func saveJPEG(img image.Image, path string, quality int) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()

	return jpeg.Encode(f, img, &jpeg.Options{Quality: quality})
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
