package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"arborforge/internal/auth"
)

type FileInfo struct {
	Name          string `json:"name"`
	Path          string `json:"path"`
	IsDir         bool   `json:"isDir"`
	Size          int64  `json:"size"`
	ModTime       string `json:"modTime"`
	Mode          string `json:"mode"`
	IsSymlink     bool   `json:"isSymlink"`
	SymlinkTarget string `json:"symlinkTarget,omitempty"`
	MimeType      string `json:"mimeType,omitempty"`
	Rating        int    `json:"rating"`
	Version       string `json:"version,omitempty"`
}

type ListResponse struct {
	Files       []FileInfo `json:"files"`
	CurrentPath string     `json:"currentPath"`
	ParentPath  string     `json:"parentPath"`
	DriveInfo   *DriveInfo `json:"driveInfo,omitempty"`
	TrashDir    string     `json:"trashDir,omitempty"`
	VideoThumbs bool       `json:"videoThumbs"`
}

type DriveInfo struct {
	Free  uint64 `json:"free"`
	Total uint64 `json:"total"`
	Name  string `json:"name"`
}

type APIResponse struct {
	Success bool        `json:"success"`
	Data    interface{} `json:"data,omitempty"`
	Error   string      `json:"error,omitempty"`
}

func WriteJSON(w http.ResponseWriter, status int, resp APIResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(resp)
}

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".bmp": true, ".webp": true, ".tiff": true, ".tif": true,
	".svg": true, ".ico": true, ".avif": true,
}

var videoExts = map[string]bool{
	".mp4": true, ".webm": true, ".ogg": true, ".mov": true,
	".avi": true, ".mkv": true, ".wmv": true, ".flv": true,
	".m4v": true, ".ts": true,
}

var audioExts = map[string]bool{
	".mp3": true, ".wav": true, ".flac": true, ".ogg": true,
	".m4a": true, ".wma": true, ".aac": true, ".opus": true,
}

func mimeTypeOf(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if imageExts[ext] {
		switch ext {
		case ".jpg", ".jpeg":
			return "image/jpeg"
		case ".png":
			return "image/png"
		case ".gif":
			return "image/gif"
		case ".webp":
			return "image/webp"
		case ".svg":
			return "image/svg+xml"
		case ".bmp":
			return "image/bmp"
		case ".avif":
			return "image/avif"
		case ".ico":
			return "image/x-icon"
		default:
			return "image/" + ext[1:]
		}
	}
	if videoExts[ext] {
		switch ext {
		case ".mp4":
			return "video/mp4"
		case ".webm":
			return "video/webm"
		case ".ogg":
			return "video/ogg"
		case ".mov":
			return "video/quicktime"
		case ".avi":
			return "video/x-msvideo"
		case ".mkv":
			return "video/x-matroska"
		default:
			return "video/" + ext[1:]
		}
	}
	if audioExts[ext] {
		switch ext {
		case ".mp3":
			return "audio/mpeg"
		case ".wav":
			return "audio/wav"
		case ".flac":
			return "audio/flac"
		case ".opus":
			return "audio/opus"
		default:
			return "audio/" + ext[1:]
		}
	}
	m := mime.TypeByExtension(ext)
	if m != "" {
		return m
	}
	return "application/octet-stream"
}

func getDriveInfo(path string) *DriveInfo {
	path = resolvePath(path)
	var stat syscall.Statfs_t
	err := syscall.Statfs(path, &stat)
	if err != nil {
		return nil
	}
	return &DriveInfo{
		Free:  stat.Bavail * uint64(stat.Bsize),
		Total: stat.Blocks * uint64(stat.Bsize),
		Name:  path,
	}
}

var blockedPaths = map[string]bool{
	"/proc": true, "/sys": true, "/dev": true, "/run": true,
}

var allowRoot bool

func SetAllowRoot(allowed bool) {
	allowRoot = allowed
}

// serverVideoThumbs tells the frontend whether video thumbnails arrive from
// /api/thumb or have to be captured in the browser.
var serverVideoThumbs bool

func SetServerVideoThumbs(enabled bool) {
	serverVideoThumbs = enabled
}

func resolvePath(p string) string {
	if p == "" {
		p = "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return filepath.Clean(p)
}

func isBlocked(path string) bool {
	clean := filepath.Clean(path)
	for bp := range blockedPaths {
		if clean == bp || strings.HasPrefix(clean, bp+"/") {
			return true
		}
	}
	if !allowRoot && (clean == "/root" || strings.HasPrefix(clean, "/root/")) {
		return true
	}
	return false
}

func ListFiles(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := resolvePath(r.URL.Query().Get("path"))

		if isBlocked(path) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		info, err := os.Stat(path)
		if err != nil {
			WriteJSON(w, http.StatusNotFound, APIResponse{
				Success: false, Error: "path not found",
			})
			return
		}

		if !info.IsDir() {
			f := fileInfoToAPI(path, info)
			WriteJSON(w, http.StatusOK, APIResponse{
				Success: true,
				Data: ListResponse{
					Files:       []FileInfo{f},
					CurrentPath: path,
					ParentPath:  filepath.Dir(path),
				},
			})
			return
		}

		entries, err := os.ReadDir(path)
		if err != nil {
			WriteJSON(w, http.StatusInternalServerError, APIResponse{
				Success: false, Error: "failed to read directory",
			})
			return
		}

		sortBy := r.URL.Query().Get("sort")
		if sortBy == "" {
			sortBy = "name"
		}
		order := r.URL.Query().Get("order")
		if order == "" {
			order = "asc"
		}

		files := make([]FileInfo, 0, len(entries))
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") {
				continue
			}
			fullPath := filepath.Join(path, entry.Name())
			if isBlocked(fullPath) {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				continue
			}
			files = append(files, fileInfoToAPI(fullPath, info))
		}

		sort.Slice(files, func(i, j int) bool {
			if files[i].IsDir != files[j].IsDir {
				return files[i].IsDir
			}
			var cmp bool
			switch sortBy {
			case "size":
				cmp = files[i].Size < files[j].Size
			case "date":
				cmp = files[i].ModTime < files[j].ModTime
			case "type":
				extI := strings.ToLower(filepath.Ext(files[i].Name))
				extJ := strings.ToLower(filepath.Ext(files[j].Name))
				if extI != extJ {
					cmp = extI < extJ
				} else {
					cmp = strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
				}
			case "rating":
				if files[i].Rating != files[j].Rating {
					cmp = files[i].Rating < files[j].Rating
				} else {
					cmp = strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
				}
			default:
				cmp = strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
			}
			if order == "desc" {
				return !cmp
			}
			return cmp
		})

		parentPath := filepath.Dir(path)
		if parentPath == path {
			parentPath = ""
		}

		driveInfo := getDriveInfo(path)
		if driveInfo != nil {
			driveInfo.Name = path
		}

		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data: ListResponse{
				Files:       files,
				CurrentPath: path,
				ParentPath:  parentPath,
				DriveInfo:   driveInfo,
				TrashDir:    findTrashDir(path),
				VideoThumbs: serverVideoThumbs,
			},
		})
	}
}

func findTrashDir(path string) string {
	for {
		trash := filepath.Join(path, ".Trash", "files")
		if info, err := os.Stat(trash); err == nil && info.IsDir() {
			return trash
		}
		trash = filepath.Join(path, ".trash")
		if info, err := os.Stat(trash); err == nil && info.IsDir() {
			return trash
		}
		parent := filepath.Dir(path)
		if parent == path {
			break
		}
		path = parent
	}
	return ""
}

func fileInfoToAPI(path string, info fs.FileInfo) FileInfo {
	fi := FileInfo{
		Name:      info.Name(),
		Path:      path,
		IsDir:     info.IsDir(),
		Size:      info.Size(),
		ModTime:   info.ModTime().Format(time.RFC3339),
		Mode:      info.Mode().String(),
		IsSymlink: info.Mode()&os.ModeSymlink != 0,
	}

	if fi.IsSymlink {
		if target, err := os.Readlink(path); err == nil {
			fi.SymlinkTarget = target
		}
	}

	if !fi.IsDir && !fi.IsSymlink {
		fi.MimeType = mimeTypeOf(info.Name())
		fi.Version = fileVersion(info)
	}

	fi.Rating = GetRating(path)

	return fi
}

// mediaImmutableTTL is how long a version-stamped media URL may sit in the
// browser cache. The stamp changes with the file, so this can be generous.
const mediaImmutableTTL = 604800 // one week

// fileVersion is a short token that changes whenever a file's contents could
// have. Listings hand it to the frontend, which puts it in thumbnail and
// stream URLs, so a replaced file is fetched under a URL no cache has seen
// rather than served stale from one that has.
//
// ModTime alone is not enough: it is second-granular over the wire and can be
// carried across by a copy, so size rides along with the full nanosecond stamp.
func fileVersion(info fs.FileInfo) string {
	h := sha256.Sum256(fmt.Appendf(nil, "%d|%d", info.ModTime().UnixNano(), info.Size()))
	return hex.EncodeToString(h[:8])
}

// writeMediaCacheHeaders sets the caching policy for raw file bytes. The
// content is private to the session either way; a URL carrying the file's
// current version can be cached hard, while anything else must be revalidated
// or an edited file keeps playing out of the browser cache.
func writeMediaCacheHeaders(w http.ResponseWriter, r *http.Request, info fs.FileInfo) {
	version := fileVersion(info)
	w.Header().Set("ETag", `"`+version+`"`)
	if r.URL.Query().Get("v") == version {
		w.Header().Set("Cache-Control", fmt.Sprintf("private, max-age=%d, immutable", mediaImmutableTTL))
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
}

func DownloadFile(auth *auth.Manager) http.HandlerFunc {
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

		info, err := os.Stat(path)
		if err != nil || info.IsDir() {
			WriteJSON(w, http.StatusNotFound, APIResponse{
				Success: false, Error: "file not found",
			})
			return
		}

		w.Header().Set("X-Accel-Buffering", "no")
		writeMediaCacheHeaders(w, r, info)
		http.ServeFile(w, r, path)
	}
	return fn
}

func StreamFile(auth *auth.Manager) http.HandlerFunc {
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

		file, err := os.Open(path)
		if err != nil {
			WriteJSON(w, http.StatusNotFound, APIResponse{
				Success: false, Error: "file not found",
			})
			return
		}
		defer file.Close()

		stat, err := file.Stat()
		if err != nil {
			WriteJSON(w, http.StatusInternalServerError, APIResponse{
				Success: false, Error: "failed to stat file",
			})
			return
		}

		w.Header().Set("Content-Type", mimeTypeOf(path))
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("X-Accel-Buffering", "no")
		writeMediaCacheHeaders(w, r, stat)

		// ServeContent fills in Content-Length (the partial one for a range
		// request) and answers the conditional requests our ETag invites.
		http.ServeContent(w, r, stat.Name(), stat.ModTime(), file)
	}
	return fn
}

func RenameFile(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path    string `json:"path"`
			NewName string `json:"newName"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid request body",
			})
			return
		}

		path := resolvePath(req.Path)
		if isBlocked(path) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		if strings.Contains(req.NewName, "/") || req.NewName == "" || req.NewName == "." || req.NewName == ".." {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid name",
			})
			return
		}

		newPath := filepath.Join(filepath.Dir(path), req.NewName)
		if isBlocked(newPath) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to destination is restricted",
			})
			return
		}

		if err := os.Rename(path, newPath); err != nil {
			WriteJSON(w, http.StatusInternalServerError, APIResponse{
				Success: false, Error: err.Error(),
			})
			return
		}

		WriteJSON(w, http.StatusOK, APIResponse{Success: true})
	}
	return fn
}

func DeleteFiles(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Paths     []string `json:"paths"`
			Permanent bool     `json:"permanent"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid request body",
			})
			return
		}

		// Use trash dir if available and not permanent
		useTrash := !req.Permanent

		var errors []string
		for _, p := range req.Paths {
			path := resolvePath(p)
			if isBlocked(path) {
				errors = append(errors, fmt.Sprintf("access to %s is restricted", p))
				continue
			}

			if useTrash {
				trashDir := findTrashDir(path)
				if trashDir != "" {
					os.MkdirAll(trashDir, 0755)
					trashName := filepath.Join(trashDir, filepath.Base(path))
					// Handle name collisions
					if _, err := os.Stat(trashName); err == nil {
						trashName = filepath.Join(trashDir,
							fmt.Sprintf("%s_%d", filepath.Base(path), time.Now().UnixNano()))
					}
					if err := os.Rename(path, trashName); err != nil {
						errors = append(errors, fmt.Sprintf("failed to trash %s: %v", p, err))
					}
					continue
				}
			}

			if err := os.RemoveAll(path); err != nil {
				errors = append(errors, fmt.Sprintf("failed to delete %s: %v", p, err))
			}
		}

		if len(errors) > 0 {
			WriteJSON(w, http.StatusMultiStatus, APIResponse{
				Success: false,
				Error:   strings.Join(errors, "; "),
				Data:    map[string]interface{}{"errors": errors},
			})
			return
		}

		WriteJSON(w, http.StatusOK, APIResponse{Success: true})
	}
	return fn
}

func CopyFile(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Paths       []string `json:"paths"`
			Destination string   `json:"destination"`
			Action      string   `json:"action"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid request body",
			})
			return
		}

		dest := resolvePath(req.Destination)
		if isBlocked(dest) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to destination is restricted",
			})
			return
		}

		os.MkdirAll(dest, 0755)

		var errors []string
		for _, p := range req.Paths {
			src := resolvePath(p)
			if isBlocked(src) {
				errors = append(errors, fmt.Sprintf("access to %s is restricted", p))
				continue
			}

			target := filepath.Join(dest, filepath.Base(src))

			if req.Action == "move" {
				if err := os.Rename(src, target); err != nil {
					// Cross-device move fallback to copy+delete
					if err := copyRecursive(src, target); err != nil {
						errors = append(errors, fmt.Sprintf("failed to move %s: %v", p, err))
					} else {
						os.RemoveAll(src)
					}
				}
			} else {
				if err := copyRecursive(src, target); err != nil {
					errors = append(errors, fmt.Sprintf("failed to copy %s: %v", p, err))
				}
			}
		}

		if len(errors) > 0 {
			WriteJSON(w, http.StatusMultiStatus, APIResponse{
				Success: false,
				Error:   strings.Join(errors, "; "),
			})
			return
		}

		WriteJSON(w, http.StatusOK, APIResponse{Success: true})
	}
	return fn
}

func copyRecursive(src, dst string) error {
	srcInfo, err := os.Stat(src)
	if err != nil {
		return err
	}

	if srcInfo.IsDir() {
		if err := os.MkdirAll(dst, srcInfo.Mode()); err != nil {
			return err
		}

		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}

		for _, entry := range entries {
			s := filepath.Join(src, entry.Name())
			d := filepath.Join(dst, entry.Name())
			if err := copyRecursive(s, d); err != nil {
				return err
			}
		}
		return nil
	}

	srcFile, err := os.Open(src)
	if err != nil {
		return err
	}
	defer srcFile.Close()

	dstFile, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer dstFile.Close()

	if _, err := io.Copy(dstFile, srcFile); err != nil {
		return err
	}

	return os.Chtimes(dst, srcInfo.ModTime(), srcInfo.ModTime())
}

func CreateDir(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path string `json:"path"`
			Name string `json:"name"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid request body",
			})
			return
		}

		dirPath := resolvePath(req.Path)
		if isBlocked(dirPath) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		if strings.Contains(req.Name, "/") || req.Name == "" || req.Name == "." || req.Name == ".." {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "invalid name",
			})
			return
		}

		newDir := filepath.Join(dirPath, req.Name)
		if isBlocked(newDir) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to destination is restricted",
			})
			return
		}
		if err := os.MkdirAll(newDir, 0755); err != nil {
			WriteJSON(w, http.StatusInternalServerError, APIResponse{
				Success: false, Error: err.Error(),
			})
			return
		}

		WriteJSON(w, http.StatusOK, APIResponse{Success: true})
	}
	return fn
}

type UploadResult struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Size  int64  `json:"size"`
	Error string `json:"error,omitempty"`
}

func UploadFile(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Query().Get("path")
		if path == "" {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "path parameter is required",
			})
			return
		}

		dirPath := resolvePath(path)
		if isBlocked(dirPath) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 100<<30)
		if err := r.ParseMultipartForm(100 << 20); err != nil {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "failed to parse upload: " + err.Error(),
			})
			return
		}

		var results []UploadResult
		files := r.MultipartForm.File["files"]
		for _, fh := range files {
			safeName := filepath.Base(fh.Filename)
			if safeName == "." || safeName == ".." || safeName == "" {
				results = append(results, UploadResult{
					Name: fh.Filename, Error: "invalid filename",
				})
				continue
			}
			src, err := fh.Open()
			if err != nil {
				results = append(results, UploadResult{
					Name: fh.Filename, Error: err.Error(),
				})
				continue
			}

			destPath := filepath.Join(dirPath, safeName)
			if isBlocked(destPath) {
				src.Close()
				results = append(results, UploadResult{
					Name: fh.Filename, Error: "access to destination is restricted",
				})
				continue
			}
			dst, err := os.Create(destPath)
			if err != nil {
				src.Close()
				results = append(results, UploadResult{
					Name: fh.Filename, Error: err.Error(),
				})
				continue
			}

			written, err := io.Copy(dst, src)
			src.Close()
			dst.Close()

			if err != nil {
				os.Remove(destPath)
				results = append(results, UploadResult{
					Name: fh.Filename, Error: err.Error(),
				})
				continue
			}

			results = append(results, UploadResult{
				Name: fh.Filename, Path: destPath, Size: written,
			})
		}

		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data:    results,
		})
	}
	return fn
}

func FileInfoEndpoint(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		path := resolvePath(r.URL.Query().Get("path"))
		if path == "" {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "path parameter is required",
			})
			return
		}

		if isBlocked(path) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		info, err := os.Stat(path)
		if err != nil {
			WriteJSON(w, http.StatusNotFound, APIResponse{
				Success: false, Error: "path not found",
			})
			return
		}

		fi := fileInfoToAPI(path, info)
		drives := GetMountsForPath(path)

		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data: map[string]interface{}{
				"file":   fi,
				"drives": drives,
			},
		})
	}
	return fn
}

func GetMountsForPath(path string) []DriveInfo {
	var drives []DriveInfo
	seen := make(map[string]bool)

	var stat syscall.Statfs_t
	for _, mountPath := range []string{"/", "/mnt", "/media", "/home"} {
		if _, err := os.Stat(mountPath); err != nil {
			continue
		}
		p := resolvePath(mountPath)
		if seen[p] {
			continue
		}
		if err := syscall.Statfs(p, &stat); err == nil {
			drives = append(drives, DriveInfo{
				Free:  stat.Bavail * uint64(stat.Bsize),
				Total: stat.Blocks * uint64(stat.Bsize),
				Name:  p,
			})
			seen[p] = true
		}
	}

	return drives
}

func MountsEndpoint(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		var drives []map[string]interface{}
		seen := make(map[string]bool)

		entries, err := os.ReadDir("/mnt")
		if err == nil {
			for _, e := range entries {
				p := filepath.Join("/mnt", e.Name())
				info, err := os.Stat(p)
				if err != nil || !info.IsDir() {
					continue
				}
				realPath, _ := filepath.EvalSymlinks(p)
				if seen[realPath] {
					continue
				}
				seen[realPath] = true

				di := getDriveInfo(p)
				d := map[string]interface{}{
					"path": p,
					"name": e.Name(),
				}
				if di != nil {
					d["free"] = di.Free
					d["total"] = di.Total
				}
				drives = append(drives, d)
			}
		}

		entries2, err := os.ReadDir("/media")
		if err == nil {
			for _, e := range entries2 {
				p := filepath.Join("/media", e.Name())
				info, err := os.Stat(p)
				if err != nil || !info.IsDir() {
					continue
				}
				realPath, _ := filepath.EvalSymlinks(p)
				if seen[realPath] {
					continue
				}
				seen[realPath] = true

				di := getDriveInfo(p)
				d := map[string]interface{}{
					"path": p,
					"name": e.Name(),
				}
				if di != nil {
					d["free"] = di.Free
					d["total"] = di.Total
				}
				drives = append(drives, d)
			}
		}

		// Always include root
		rootReal, _ := filepath.EvalSymlinks("/")
		if !seen[rootReal] {
			di := getDriveInfo("/")
			d := map[string]interface{}{
				"path": "/",
				"name": "/ (root)",
			}
			if di != nil {
				d["free"] = di.Free
				d["total"] = di.Total
			}
			drives = append(drives, d)
		}

		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data:    drives,
		})
	}
	return fn
}
