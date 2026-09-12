package api

import (
	"container/list"
	"sync"
)

// thumbEntry is one rendered thumbnail, ready to write to a response.
type thumbEntry struct {
	body        []byte
	contentType string
	etag        string
}

func (e *thumbEntry) size() int64 {
	if e == nil {
		return 0
	}
	return int64(len(e.body)) + int64(len(e.contentType)) + int64(len(e.etag)) + 64
}

// memCache keeps the hottest thumbnails in RAM so scrolling a large folder
// never touches the disk twice. Eviction is least-recently-used against a
// byte budget rather than an entry count, since thumbnail sizes vary.
type memCache struct {
	mu      sync.Mutex
	limit   int64
	used    int64
	order   *list.List               // front = most recently used
	entries map[string]*list.Element // key -> element holding *memNode
	hits    uint64
	misses  uint64
}

type memNode struct {
	key   string
	entry *thumbEntry
}

func newMemCache(limitBytes int64) *memCache {
	if limitBytes < 0 {
		limitBytes = 0
	}
	return &memCache{
		limit:   limitBytes,
		order:   list.New(),
		entries: make(map[string]*list.Element),
	}
}

func (c *memCache) get(key string) *thumbEntry {
	c.mu.Lock()
	defer c.mu.Unlock()

	el, ok := c.entries[key]
	if !ok {
		c.misses++
		return nil
	}
	c.order.MoveToFront(el)
	c.hits++
	return el.Value.(*memNode).entry
}

func (c *memCache) put(key string, entry *thumbEntry) {
	if entry == nil || c.limit == 0 {
		return
	}
	size := entry.size()
	if size > c.limit {
		return // a single entry that large would evict everything else
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if el, ok := c.entries[key]; ok {
		node := el.Value.(*memNode)
		c.used -= node.entry.size()
		node.entry = entry
		c.used += size
		c.order.MoveToFront(el)
	} else {
		c.entries[key] = c.order.PushFront(&memNode{key: key, entry: entry})
		c.used += size
	}

	for c.used > c.limit {
		oldest := c.order.Back()
		if oldest == nil {
			break
		}
		node := oldest.Value.(*memNode)
		c.order.Remove(oldest)
		delete(c.entries, node.key)
		c.used -= node.entry.size()
	}
}

type memStats struct {
	Entries int    `json:"entries"`
	Bytes   int64  `json:"bytes"`
	Limit   int64  `json:"limit"`
	Hits    uint64 `json:"hits"`
	Misses  uint64 `json:"misses"`
}

func (c *memCache) stats() memStats {
	c.mu.Lock()
	defer c.mu.Unlock()
	return memStats{
		Entries: len(c.entries),
		Bytes:   c.used,
		Limit:   c.limit,
		Hits:    c.hits,
		Misses:  c.misses,
	}
}

// flightGroup collapses concurrent requests for the same thumbnail into a
// single render. A folder of identical thumbnails being scrolled quickly can
// otherwise ask for the same key dozens of times before the first one lands.
type flightGroup struct {
	mu    sync.Mutex
	calls map[string]*flightCall
}

type flightCall struct {
	wg    sync.WaitGroup
	entry *thumbEntry
	err   error
}

func newFlightGroup() *flightGroup {
	return &flightGroup{calls: make(map[string]*flightCall)}
}

// do runs fn for key, sharing the result with any caller that arrives while
// fn is still running.
func (g *flightGroup) do(key string, fn func() (*thumbEntry, error)) (*thumbEntry, error) {
	g.mu.Lock()
	if call, ok := g.calls[key]; ok {
		g.mu.Unlock()
		call.wg.Wait()
		return call.entry, call.err
	}
	call := &flightCall{}
	call.wg.Add(1)
	g.calls[key] = call
	g.mu.Unlock()

	call.entry, call.err = fn()
	call.wg.Done()

	g.mu.Lock()
	delete(g.calls, key)
	g.mu.Unlock()

	return call.entry, call.err
}
