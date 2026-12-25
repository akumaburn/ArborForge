package api

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func namesOf(files []FileInfo) string {
	names := make([]string, 0, len(files))
	for _, f := range files {
		names = append(names, f.Name)
	}
	return strings.Join(names, " ")
}

func TestSortFiles(t *testing.T) {
	files := []FileInfo{
		{Name: "b.txt", Path: "/b.txt", Size: 30, ModTime: "2026-01-02T00:00:00Z", Rating: 0},
		{Name: "zoo", Path: "/zoo", IsDir: true, Size: 4096, ModTime: "2026-01-09T00:00:00Z"},
		{Name: "D.jpg", Path: "/D.jpg", Size: 10, ModTime: "2026-01-04T00:00:00Z", Rating: 90},
		{Name: "a.txt", Path: "/a.txt", Size: 20, ModTime: "2026-01-03T00:00:00Z", Rating: 0},
		{Name: "attic", Path: "/attic", IsDir: true, Size: 4096, ModTime: "2026-01-08T00:00:00Z"},
		{Name: "c.jpg", Path: "/c.jpg", Size: 40, ModTime: "2026-01-01T00:00:00Z", Rating: 15},
	}

	tests := []struct{ sortBy, order, want string }{
		{"name", "asc", "attic zoo a.txt b.txt c.jpg D.jpg"},
		{"name", "desc", "zoo attic D.jpg c.jpg b.txt a.txt"},
		{"size", "asc", "attic zoo D.jpg a.txt b.txt c.jpg"},
		{"size", "desc", "attic zoo c.jpg b.txt a.txt D.jpg"},
		{"date", "asc", "attic zoo c.jpg b.txt a.txt D.jpg"},
		{"date", "desc", "zoo attic D.jpg a.txt b.txt c.jpg"},
		{"type", "asc", "attic zoo c.jpg D.jpg a.txt b.txt"},
		{"type", "desc", "attic zoo a.txt b.txt c.jpg D.jpg"},
		// Unrated files have no score to rank, so they trail either way.
		{"rating", "desc", "attic zoo D.jpg c.jpg a.txt b.txt"},
		{"rating", "asc", "attic zoo c.jpg D.jpg a.txt b.txt"},
		{"", "", "attic zoo a.txt b.txt c.jpg D.jpg"},
	}
	for _, tt := range tests {
		t.Run(tt.sortBy+"_"+tt.order, func(t *testing.T) {
			got := slices.Clone(files)
			sortFiles(got, tt.sortBy, tt.order)
			if names := namesOf(got); names != tt.want {
				t.Errorf("got  %s\nwant %s", names, tt.want)
			}
		})
	}
}

func TestSortFilesOrdersEqualNamesByPath(t *testing.T) {
	files := []FileInfo{
		{Name: "clip.mp4", Path: "/b/clip.mp4", Size: 5},
		{Name: "clip.mp4", Path: "/a/clip.mp4", Size: 5},
	}
	sortFiles(files, "size", "desc")
	if files[0].Path != "/a/clip.mp4" {
		t.Errorf("first = %s, want /a/clip.mp4", files[0].Path)
	}
}

// search runs the real handler against dir and returns its raw file list.
func search(t *testing.T, dir, query, sortBy, order string) json.RawMessage {
	t.Helper()
	params := url.Values{"q": {query}, "path": {dir}, "sort": {sortBy}, "order": {order}}
	rec := httptest.NewRecorder()
	SearchFiles(nil)(rec, httptest.NewRequest("GET", "/api/search?"+params.Encode(), nil))

	var resp struct {
		Success bool `json:"success"`
		Data    struct {
			Files json.RawMessage `json:"files"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || !resp.Success {
		t.Fatalf("search failed: err=%v body=%s", err, rec.Body)
	}
	return resp.Data.Files
}

func TestSearchHonoursSortAndOrder(t *testing.T) {
	dir := t.TempDir()
	base := time.Unix(1700000000, 0)
	for i, f := range []struct {
		name string
		size int
	}{{"clip-a", 20}, {"sub/clip-b", 30}, {"clip-c", 10}} {
		path := filepath.Join(dir, f.name)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, make([]byte, f.size), 0644); err != nil {
			t.Fatal(err)
		}
		at := base.Add(time.Duration(-i) * time.Hour)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}

	tests := []struct{ sortBy, order, want string }{
		{"", "", "clip-a clip-b clip-c"},
		{"name", "desc", "clip-c clip-b clip-a"},
		{"size", "asc", "clip-c clip-a clip-b"},
		{"size", "desc", "clip-b clip-a clip-c"},
		{"date", "asc", "clip-c clip-b clip-a"},
	}
	for _, tt := range tests {
		t.Run(tt.sortBy+"_"+tt.order, func(t *testing.T) {
			var files []FileInfo
			if err := json.Unmarshal(search(t, dir, "clip", tt.sortBy, tt.order), &files); err != nil {
				t.Fatal(err)
			}
			if names := namesOf(files); names != tt.want {
				t.Errorf("got  %s\nwant %s", names, tt.want)
			}
		})
	}
}

// The frontend treats a null list as "not searching" and shows the folder.
func TestSearchWithoutMatchesReturnsEmptyList(t *testing.T) {
	if got := string(search(t, t.TempDir(), "nothing", "name", "asc")); got != "[]" {
		t.Errorf("files = %s, want []", got)
	}
}
