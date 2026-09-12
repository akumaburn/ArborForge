package api

import (
	"fmt"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func entryOfSize(n int) *thumbEntry {
	return &thumbEntry{body: make([]byte, n), contentType: "image/jpeg", etag: "tag"}
}

func TestMemCacheRoundTrip(t *testing.T) {
	c := newMemCache(1 << 20)
	want := entryOfSize(128)
	c.put("a", want)

	got := c.get("a")
	if got != want {
		t.Fatalf("get(a) = %v, want the entry that was put", got)
	}
	if miss := c.get("b"); miss != nil {
		t.Fatalf("get(b) = %v, want nil", miss)
	}

	s := c.stats()
	if s.Entries != 1 || s.Hits != 1 || s.Misses != 1 {
		t.Fatalf("stats = %+v, want 1 entry, 1 hit, 1 miss", s)
	}
	if s.Bytes != want.size() || s.Limit != 1<<20 {
		t.Fatalf("stats bytes/limit = %d/%d, want %d/%d", s.Bytes, s.Limit, want.size(), 1<<20)
	}
}

func TestMemCacheEvictsLeastRecentlyUsed(t *testing.T) {
	// Room for two entries, so the third must push one out.
	c := newMemCache(entryOfSize(100).size() * 2)
	c.put("a", entryOfSize(100))
	c.put("b", entryOfSize(100))

	if c.get("a") == nil { // makes "b" the least recently used
		t.Fatal("get(a) = nil, want the entry just put")
	}
	c.put("c", entryOfSize(100))

	if c.get("b") != nil {
		t.Error("get(b) != nil, want the least recently used entry evicted")
	}
	if c.get("a") == nil {
		t.Error("get(a) = nil, want the recently used entry kept")
	}
	if c.get("c") == nil {
		t.Error("get(c) = nil, want the newest entry kept")
	}
	if s := c.stats(); s.Bytes > s.Limit {
		t.Errorf("stats bytes %d exceed limit %d", s.Bytes, s.Limit)
	}
}

func TestMemCacheRejectsOversizedAndDisabled(t *testing.T) {
	c := newMemCache(entryOfSize(10).size())
	c.put("big", entryOfSize(1000))
	if c.get("big") != nil {
		t.Error("an entry larger than the whole budget must not be stored")
	}

	off := newMemCache(0)
	off.put("a", entryOfSize(10))
	if off.get("a") != nil || off.stats().Entries != 0 {
		t.Error("a zero budget must disable the cache")
	}

	negative := newMemCache(-1)
	if negative.stats().Limit != 0 {
		t.Errorf("limit = %d, want a negative budget clamped to 0", negative.stats().Limit)
	}
}

func TestMemCacheReplaceKeepsAccounting(t *testing.T) {
	c := newMemCache(1 << 20)
	c.put("a", entryOfSize(100))
	c.put("a", entryOfSize(400))

	s := c.stats()
	if s.Entries != 1 {
		t.Fatalf("entries = %d, want 1 after replacing a key", s.Entries)
	}
	if s.Bytes != entryOfSize(400).size() {
		t.Fatalf("bytes = %d, want only the replacement counted (%d)", s.Bytes, entryOfSize(400).size())
	}
}

func TestFlightGroupCollapsesConcurrentRenders(t *testing.T) {
	g := newFlightGroup()
	var calls int32
	release := make(chan struct{})
	shared := entryOfSize(16)

	const waiters = 8
	var wg, ready sync.WaitGroup
	results := make([]*thumbEntry, waiters)
	for i := 0; i < waiters; i++ {
		wg.Add(1)
		ready.Add(1)
		go func(i int) {
			defer wg.Done()
			ready.Done()
			got, err := g.do("same", func() (*thumbEntry, error) {
				atomic.AddInt32(&calls, 1)
				<-release
				return shared, nil
			})
			if err != nil {
				t.Errorf("do() error = %v", err)
			}
			results[i] = got
		}(i)
	}

	// Hold the first render open long enough for every caller to join it.
	ready.Wait()
	time.Sleep(100 * time.Millisecond)
	close(release)
	wg.Wait()

	if n := atomic.LoadInt32(&calls); n != 1 {
		t.Errorf("render ran %d times, want 1 for %d concurrent callers", n, waiters)
	}
	for i, got := range results {
		if got != shared {
			t.Errorf("caller %d got %v, want the shared entry", i, got)
		}
	}
}

func TestFlightGroupSharesErrorsAndForgetsTheKey(t *testing.T) {
	g := newFlightGroup()
	wantErr := fmt.Errorf("boom")

	if _, err := g.do("k", func() (*thumbEntry, error) { return nil, wantErr }); err != wantErr {
		t.Fatalf("err = %v, want %v", err, wantErr)
	}
	// A failed render must not poison the key for the next caller.
	want := entryOfSize(8)
	got, err := g.do("k", func() (*thumbEntry, error) { return want, nil })
	if err != nil || got != want {
		t.Fatalf("second do() = (%v, %v), want (entry, nil)", got, err)
	}
}

func TestThumbKeyTracksContentIdentity(t *testing.T) {
	base := thumbKey("/m/a.png", 256, 1000, 50)
	same := thumbKey("/m/a.png", 256, 1000, 50)
	if base != same {
		t.Fatal("the same file at the same size must produce the same key")
	}
	if len(base) != 32 {
		t.Fatalf("key length = %d, want 32 hex characters", len(base))
	}

	for name, other := range map[string]string{
		"path":     thumbKey("/m/b.png", 256, 1000, 50),
		"size":     thumbKey("/m/a.png", 512, 1000, 50),
		"mtime":    thumbKey("/m/a.png", 256, 1001, 50),
		"fileSize": thumbKey("/m/a.png", 256, 1000, 51),
	} {
		if other == base {
			t.Errorf("a different %s must change the key", name)
		}
	}
}

func TestWriteThumbHeadersCachePolicy(t *testing.T) {
	versioned := httptest.NewRecorder()
	writeThumbHeaders(versioned, "image/jpeg", "abc", httptest.NewRequest("GET", "/api/thumb?path=/m/a.png&v=17", nil))
	if got := versioned.Header().Get("Cache-Control"); got != "private, max-age=604800, immutable" {
		t.Errorf("versioned Cache-Control = %q, want an immutable policy", got)
	}
	if got := versioned.Header().Get("ETag"); got != "abc" {
		t.Errorf("ETag = %q, want abc", got)
	}
	if got := versioned.Header().Get("Content-Type"); got != "image/jpeg" {
		t.Errorf("Content-Type = %q, want image/jpeg", got)
	}

	plain := httptest.NewRecorder()
	writeThumbHeaders(plain, "image/jpeg", "abc", httptest.NewRequest("GET", "/api/thumb?path=/m/a.png", nil))
	if got := plain.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Errorf("unversioned Cache-Control = %q, want revalidation", got)
	}
}
