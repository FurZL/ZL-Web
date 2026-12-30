// Package ratelimit implements Redis fixed-window rate limiting sharing the exact
// key schema as backend/app/api/deps.py:rate_limit().
package ratelimit

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

// Counter abstracts the minimal Redis increment+expire operation for unit testing.
type Counter interface {
	IncrementWindow(ctx context.Context, key string, ttl time.Duration) (int64, error)
}

// RedisCounter uses a Redis transaction pipeline (INCR + EXPIRE).
type RedisCounter struct {
	Client *redis.Client
}

// IncrementWindow atomically increments key and refreshes its TTL.
func (rc *RedisCounter) IncrementWindow(ctx context.Context, key string, ttl time.Duration) (int64, error) {
	pipe := rc.Client.TxPipeline()
	incr := pipe.Incr(ctx, key)
	pipe.Expire(ctx, key, ttl)
	if _, err := pipe.Exec(ctx); err != nil {
		return 0, err
	}
	return incr.Val(), nil
}

// Limiter enforces per-IP fixed-window quotas and fails open on Redis outages,
// identical to Python deps.rate_limit().
type Limiter struct {
	Counter Counter
	Now     func() time.Time
}

// Allow checks and increments the fixed-window bucket for (scope, clientIP).
// Returns (allowed=true, retryAfter="") when permitted or when Redis fails open.
func (l *Limiter) Allow(ctx context.Context, scope, clientIP string, limit, windowSeconds int) (bool, string) {
	if l == nil || l.Counter == nil || limit <= 0 || windowSeconds <= 0 {
		return true, ""
	}
	nowFn := l.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	bucket := nowFn().Unix() / int64(windowSeconds)
	key := fmt.Sprintf("ratelimit:%s:%s:%d", scope, clientIP, bucket)

	reqCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()

	count, err := l.Counter.IncrementWindow(reqCtx, key, time.Duration(windowSeconds*2)*time.Second)
	if err != nil {
		// Fail open on Redis outage so legitimate users aren't locked out.
		return true, ""
	}
	if count > int64(limit) {
		return false, strconv.Itoa(windowSeconds)
	}
	return true, ""
}
