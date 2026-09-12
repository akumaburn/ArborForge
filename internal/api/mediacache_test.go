package api

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// statOf writes a file with the given contents and mtime and returns its info,
// which is all the cache headers are derived from.
func statOf(t *testing.T, body string, mtime time.Time) os.FileInfo {
	t.Helper()
	path := filepath.Join(t.TempDir(), "media.bin")
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatalf("chtimes: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	return info
}

func TestFileVersionTracksContentIdentity(t *testing.T) {
	at := time.Unix(1700000000, 1234)
	base := fileVersion(statOf(t, "hello", at))

	if again := fileVersion(statOf(t, "hello", at)); again != base {
		t.Errorf("same size and mtime gave %q then %q, want a stable version", base, again)
	}
	if len(base) != 16 {
		t.Errorf("version length = %d, want 16 hex characters", len(base))
	}

	// Overwriting in place is the case that used to serve stale bytes: the
	// name and the second are unchanged, only size and sub-second mtime move.
	if other := fileVersion(statOf(t, "hello!", at)); other == base {
		t.Error("a different size must change the version")
	}
	if other := fileVersion(statOf(t, "hello", at.Add(time.Nanosecond*500))); other == base {
		t.Error("a different mtime must change the version")
	}
}

func TestWriteMediaCacheHeaders(t *testing.T) {
	info := statOf(t, "some video bytes", time.Unix(1700000000, 0))
	version := fileVersion(info)

	cases := map[string]struct {
		url         string
		cacheHeader string
	}{
		"current version": {"/api/files/stream?path=/m/a.mp4&v=" + version, "private, max-age=604800, immutable"},
		"stale version":   {"/api/files/stream?path=/m/a.mp4&v=deadbeefdeadbeef", "private, no-cache"},
		"no version":      {"/api/files/stream?path=/m/a.mp4", "private, no-cache"},
	}

	for name, tc := range cases {
		rec := httptest.NewRecorder()
		writeMediaCacheHeaders(rec, httptest.NewRequest("GET", tc.url, nil), info)

		if got := rec.Header().Get("Cache-Control"); got != tc.cacheHeader {
			t.Errorf("%s: Cache-Control = %q, want %q", name, got, tc.cacheHeader)
		}
		if got := rec.Header().Get("ETag"); got != `"`+version+`"` {
			t.Errorf("%s: ETag = %q, want the file version", name, got)
		}
	}
}

func TestFileInfoToAPICarriesVersion(t *testing.T) {
	info := statOf(t, "picture", time.Unix(1700000000, 0))
	path := filepath.Join(t.TempDir(), "a.png")

	if got := fileInfoToAPI(path, info).Version; got != fileVersion(info) {
		t.Errorf("listing Version = %q, want the file version %q", got, fileVersion(info))
	}

	dir, err := os.Stat(t.TempDir())
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if got := fileInfoToAPI("/tmp", dir).Version; got != "" {
		t.Errorf("directory Version = %q, want empty", got)
	}
}
