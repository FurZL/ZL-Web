// Package selection implements the Stage 3 private course selection sync API
// (/api/v1/educlient/preselection/selection/{term}) backed by a single shared
// Redis PSUBSCRIBE fan-out hub instead of 1 Redis connection per long-poll waiter.
package selection

import (
	"context"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

const topicPattern = "course-selection:*"

// Notifier abstracts single-connection pubsub fan-out and publishing for tests.
type Notifier interface {
	Subscribe(topic string) (ch <-chan struct{}, unsubscribe func(), healthy bool)
	Publish(ctx context.Context, topic, payload string)
}

// FanoutHub maintains ONE background Redis PSUBSCRIBE connection and fans out
// version wakeup signals to thousands of local HTTP long-poll goroutines in memory.
type FanoutHub struct {
	client  *redis.Client
	healthy atomic.Bool

	mu   sync.RWMutex
	subs map[string]map[chan struct{}]struct{}
}

// NewFanoutHub creates a FanoutHub; call Run(ctx) in a background goroutine.
func NewFanoutHub(client *redis.Client) *FanoutHub {
	return &FanoutHub{
		client: client,
		subs:   make(map[string]map[chan struct{}]struct{}),
	}
}

// Run maintains the single shared PSUBSCRIBE course-selection:* connection with
// automatic backoff reconnection until ctx is cancelled.
func (h *FanoutHub) Run(ctx context.Context) {
	if h == nil || h.client == nil {
		return
	}
	backoff := 250 * time.Millisecond
	for {
		if ctx.Err() != nil {
			h.healthy.Store(false)
			return
		}
		err := h.listenOnce(ctx)
		h.healthy.Store(false)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			log.Printf("zl-edge: selection hub redis reconnect (%v)", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 3*time.Second {
			backoff *= 2
		}
	}
}

func (h *FanoutHub) listenOnce(ctx context.Context) error {
	ps := h.client.PSubscribe(ctx, topicPattern)
	defer func() { _ = ps.Close() }()

	// Confirm pattern subscription before marking hub healthy so callers never
	// miss events between subscribe and DB revision check.
	subCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	_, err := ps.Receive(subCtx)
	cancel()
	if err != nil {
		return err
	}
	h.healthy.Store(true)

	ch := ps.Channel(redis.WithChannelSize(256))
	for {
		select {
		case <-ctx.Done():
			return nil
		case msg, ok := <-ch:
			if !ok {
				return context.Canceled
			}
			h.broadcast(msg.Channel)
		}
	}
}

// Subscribe registers a local waiter channel on topic and reports whether the
// shared Redis PSUBSCRIBE connection is currently live.
func (h *FanoutHub) Subscribe(topic string) (<-chan struct{}, func(), bool) {
	ch := make(chan struct{}, 1)
	h.mu.Lock()
	set := h.subs[topic]
	if set == nil {
		set = make(map[chan struct{}]struct{})
		h.subs[topic] = set
	}
	set[ch] = struct{}{}
	h.mu.Unlock()

	unsub := func() {
		h.mu.Lock()
		if set := h.subs[topic]; set != nil {
			delete(set, ch)
			if len(set) == 0 {
				delete(h.subs, topic)
			}
		}
		h.mu.Unlock()
	}

	return ch, unsub, h.healthy.Load()
}

// Publish notifies Redis (so other instances / Python wake up) and also fans
// out locally in-process so waiters on this instance wake immediately.
func (h *FanoutHub) Publish(ctx context.Context, topic, payload string) {
	h.broadcast(topic)
	if h == nil || h.client == nil {
		return
	}
	pubCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	_ = h.client.Publish(pubCtx, topic, payload).Err()
}

func (h *FanoutHub) broadcast(topic string) {
	h.mu.RLock()
	set := h.subs[topic]
	for ch := range set {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	h.mu.RUnlock()
}
