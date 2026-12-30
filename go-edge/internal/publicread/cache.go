// Package publicread serves high-frequency first-screen public read-only
// endpoints (site config/footer/legal, club intro/stats, published
// announcements, published dynamic pages, and public gallery listings/items)
// with bounded short-TTL in-memory caching and singleflight coalescing.
package publicread

import (
	"context"
	"sync"
	"time"
)

type cacheEntry struct {
	expiresAt time.Time
	value     any
}

type inflightEntry struct {
	done  chan struct{}
	value any
	err   error
}

// TTLCache provides bounded-memory short-TTL caching with per-key singleflight
// coalescing so cache misses under concurrent burst traffic only hit PG once.
type TTLCache struct {
	TTL        time.Duration
	MaxEntries int
	Now        func() time.Time

	mu       sync.RWMutex
	entries  map[string]cacheEntry
	inflight map[string]*inflightEntry
}

func (c *TTLCache) now() time.Time {
	if c != nil && c.Now != nil {
		return c.Now().UTC()
	}
	return time.Now().UTC()
}

func (c *TTLCache) maxEntries() int {
	if c != nil && c.MaxEntries > 0 {
		return c.MaxEntries
	}
	return 256
}

// GetOrLoad returns a cached value if fresh, or coalesces concurrent callers
// into a single loader execution. When shouldCache returns false (e.g. 404 or
// deep pagination), the result is returned without occupying cache memory.
func (c *TTLCache) GetOrLoad(
	ctx context.Context,
	key string,
	ttl time.Duration,
	shouldCache func(any) bool,
	loader func(context.Context) (any, error),
) (any, error) {
	if c == nil || ttl <= 0 {
		return loader(ctx)
	}
	now := c.now()

	c.mu.RLock()
	if e, ok := c.entries[key]; ok && now.Before(e.expiresAt) {
		val := e.value
		c.mu.RUnlock()
		return val, nil
	}
	c.mu.RUnlock()

	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[string]cacheEntry)
	}
	if c.inflight == nil {
		c.inflight = make(map[string]*inflightEntry)
	}
	if e, ok := c.entries[key]; ok && now.Before(e.expiresAt) {
		val := e.value
		c.mu.Unlock()
		return val, nil
	}
	if call, busy := c.inflight[key]; busy {
		c.mu.Unlock()
		select {
		case <-call.done:
			return call.value, call.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	call := &inflightEntry{done: make(chan struct{})}
	c.inflight[key] = call
	c.mu.Unlock()

	val, err := loader(ctx)

	c.mu.Lock()
	if err == nil && (shouldCache == nil || shouldCache(val)) {
		if len(c.entries) >= c.maxEntries() {
			c.evictExpiredLocked(now)
			if len(c.entries) >= c.maxEntries() {
				// Evict one arbitrary key to keep memory strictly bounded.
				for k := range c.entries {
					delete(c.entries, k)
					break
				}
			}
		}
		c.entries[key] = cacheEntry{
			expiresAt: c.now().Add(ttl),
			value:     val,
		}
	}
	delete(c.inflight, key)
	call.value = val
	call.err = err
	close(call.done)
	c.mu.Unlock()

	return val, err
}

func (c *TTLCache) evictExpiredLocked(now time.Time) {
	for k, e := range c.entries {
		if !now.Before(e.expiresAt) {
			delete(c.entries, k)
		}
	}
}

// Delete removes a single cached entry immediately (e.g. after a local write).
func (c *TTLCache) Delete(key string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	delete(c.entries, key)
	c.mu.Unlock()
}

// InvalidatePrefix removes all cached entries whose keys start with prefix.
func (c *TTLCache) InvalidatePrefix(prefix string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	for k := range c.entries {
		if len(k) >= len(prefix) && k[:len(prefix)] == prefix {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}
