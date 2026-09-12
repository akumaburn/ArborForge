package api

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"arborforge/internal/auth"
)

type SearchResult struct {
	Files     []FileInfo `json:"files"`
	Query     string     `json:"query"`
	Path      string     `json:"path"`
	Elapsed   string     `json:"elapsed"`
	Total     int        `json:"total"`
	Truncated bool       `json:"truncated"`
}

func SearchFiles(auth *auth.Manager) http.HandlerFunc {
	fn := func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("q")
		path := r.URL.Query().Get("path")

		if q == "" {
			WriteJSON(w, http.StatusBadRequest, APIResponse{
				Success: false, Error: "search query is required",
			})
			return
		}

		searchPath := resolvePath(path)
		if isBlocked(searchPath) {
			WriteJSON(w, http.StatusForbidden, APIResponse{
				Success: false, Error: "access to this path is restricted",
			})
			return
		}

		start := time.Now()
		query := strings.ToLower(q)
		maxResults := 1000
		var results []FileInfo

		searchDir(searchPath, query, &results, maxResults)

		sort.Slice(results, func(i, j int) bool {
			if results[i].IsDir != results[j].IsDir {
				return results[i].IsDir
			}
			return strings.ToLower(results[i].Name) < strings.ToLower(results[j].Name)
		})

		if len(results) > maxResults {
			results = results[:maxResults]
		}

		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data: SearchResult{
				Files:     results,
				Query:     q,
				Path:      searchPath,
				Elapsed:   time.Since(start).Round(time.Millisecond).String(),
				Total:     len(results),
				Truncated: len(results) >= maxResults,
			},
		})
	}
	return fn
}

func searchDir(dir, query string, results *[]FileInfo, max int, depth ...int) {
	if len(*results) >= max {
		return
	}

	d := 0
	if len(depth) > 0 {
		d = depth[0]
	}
	if d > 64 {
		return
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}

	for _, entry := range entries {
		if len(*results) >= max {
			return
		}

		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}

		if strings.Contains(strings.ToLower(name), query) {
			fullPath := filepath.Join(dir, name)
			if info, err := entry.Info(); err == nil {
				*results = append(*results, fileInfoToAPI(fullPath, info))
			}
		}

		if entry.IsDir() {
			searchDir(filepath.Join(dir, name), query, results, max, d+1)
		}
	}
}
