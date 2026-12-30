package imgworker_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"sync/atomic"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/imgworker"
	"github.com/gen2brain/webp"
)

type memCOS struct {
	objects map[string][]byte
	types   map[string]string
}

func newMemCOS() *memCOS {
	return &memCOS{
		objects: make(map[string][]byte),
		types:   make(map[string]string),
	}
}

func (m *memCOS) GetBytes(_ context.Context, _, key string, _ int64) ([]byte, error) {
	b, ok := m.objects[key]
	if !ok {
		return nil, errors.New("not found")
	}
	return b, nil
}

func (m *memCOS) PutBytes(_ context.Context, _, key string, data []byte, contentType string) error {
	m.objects[key] = append([]byte(nil), data...)
	m.types[key] = contentType
	return nil
}

func makeSampleJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x * 255) / max(1, w)),
				G: uint8((y * 255) / max(1, h)),
				B: 160,
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeSamplePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 111, G: 199, B: 177, A: 200})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDerivedKeysMatchPythonExactly(t *testing.T) {
	gOrig := "public/gallery/original/2026/12/abc123"
	dKey, err := imgworker.DeriveDisplayKey(gOrig, 2000)
	if err != nil || dKey != "public/gallery/derived/2026/12/abc123/display_2000.webp" {
		t.Fatalf("unexpected display key: %q err=%v", dKey, err)
	}
	tKey, err := imgworker.DeriveThumbKey(gOrig, 800)
	if err != nil || tKey != "public/gallery/derived/2026/12/abc123/thumb_800.webp" {
		t.Fatalf("unexpected thumb key: %q err=%v", tKey, err)
	}

	pOrig := "private/profiles/11111111-2222-3333-4444-555555555555/tok9"
	ptKey, err := imgworker.DeriveProfileThumbKey(pOrig, 800)
	if err != nil || ptKey != "private/profiles/11111111-2222-3333-4444-555555555555/thumb_800/tok9.webp" {
		t.Fatalf("unexpected profile thumb key: %q err=%v", ptKey, err)
	}

	if _, err := imgworker.DeriveDisplayKey("private/profiles/u1/tok", 2000); err == nil {
		t.Fatalf("expected error for non-gallery key")
	}
	if _, err := imgworker.DeriveProfileThumbKey("public/gallery/original/2026/12/tok", 800); err == nil {
		t.Fatalf("expected error for non-profile key")
	}
}

func TestDecompressionBombGuardAndWebPEncoding(t *testing.T) {
	jpg := makeSampleJPEG(t, 1600, 900)
	if _, _, _, err := imgworker.DecodeAndValidate(jpg, 1_000_000); !errors.Is(err, imgworker.ErrDecompressionBomb) {
		t.Fatalf("expected ErrDecompressionBomb for 1600x900 > 1MP, got %v", err)
	}

	mc := newMemCOS()
	origKey := "public/gallery/original/2026/12/photo1"
	mc.objects[origKey] = jpg

	proc := &imgworker.Processor{
		COS:          mc,
		DisplayMaxPx: 1000,
		ThumbMaxPx:   400,
		Quality:      85,
		MaxPixels:    40_000_000,
	}
	w, h, err := proc.ProcessGallery(context.Background(), "bkt", origKey)
	if err != nil || w != 1600 || h != 900 {
		t.Fatalf("ProcessGallery failed: %dx%d err=%v", w, h, err)
	}

	dispRaw := mc.objects["public/gallery/derived/2026/12/photo1/display_1000.webp"]
	thumbRaw := mc.objects["public/gallery/derived/2026/12/photo1/thumb_400.webp"]
	if len(dispRaw) == 0 || len(thumbRaw) == 0 {
		t.Fatalf("derived WebP missing: disp=%d thumb=%d", len(dispRaw), len(thumbRaw))
	}
	dispCfg, err := webp.DecodeConfig(bytes.NewReader(dispRaw))
	if err != nil || dispCfg.Width != 1000 || dispCfg.Height != 563 {
		t.Fatalf("unexpected display WebP dims: %+v err=%v", dispCfg, err)
	}
	thumbCfg, err := webp.DecodeConfig(bytes.NewReader(thumbRaw))
	if err != nil || thumbCfg.Width != 400 || thumbCfg.Height != 225 {
		t.Fatalf("unexpected thumb WebP dims: %+v err=%v", thumbCfg, err)
	}
}

type fakeJobStore struct {
	queue         []*imgworker.ClaimedJob
	markedProc    bool
	markedReadyW  int
	markedReadyH  int
	finishedOK    *bool
}

func (f *fakeJobStore) Claim(_ context.Context) (*imgworker.ClaimedJob, error) {
	if len(f.queue) == 0 {
		return nil, nil
	}
	j := f.queue[0]
	f.queue = f.queue[1:]
	return j, nil
}
func (f *fakeJobStore) RenewLease(_ context.Context, _, _ string) (bool, error) { return true, nil }
func (f *fakeJobStore) MarkProcessing(_ context.Context, _ string) error {
	f.markedProc = true
	return nil
}
func (f *fakeJobStore) MarkReady(_ context.Context, _, _, _ string, w, h int) error {
	f.markedReadyW, f.markedReadyH = w, h
	return nil
}
func (f *fakeJobStore) Finish(_ context.Context, _ *imgworker.ClaimedJob, success bool) error {
	f.finishedOK = &success
	return nil
}

func TestRunnerExecutesProfileJobAndRetriesFailure(t *testing.T) {
	mc := newMemCOS()
	profKey := "private/profiles/11111111-2222-3333-4444-555555555555/p1"
	mc.objects[profKey] = makeSamplePNG(t, 1200, 600)

	store := &fakeJobStore{
		queue: []*imgworker.ClaimedJob{{
			JobID: "j1", Kind: "profile", ImageID: "img1", StoredObjectID: "so1",
			Bucket: "bkt", ObjectKey: profKey, LeaseToken: "lt1", Attempts: 1,
		}},
	}
	runner := &imgworker.Runner{
		Store: store,
		Processor: &imgworker.Processor{
			COS: mc, ThumbMaxPx: 600, Quality: 85, MaxPixels: 40_000_000,
		},
	}

	worked, err := runner.ProcessOnce(context.Background())
	if err != nil || !worked || !store.markedProc || store.markedReadyW != 1200 || store.markedReadyH != 600 || store.finishedOK == nil || !*store.finishedOK {
		t.Fatalf("profile job execution failed: worked=%v err=%v store=%+v", worked, err, store)
	}

	// Corrupt payload triggers Finish(false)
	mc.objects[profKey] = []byte("not-an-image")
	store2 := &fakeJobStore{
		queue: []*imgworker.ClaimedJob{{
			JobID: "j2", Kind: "profile", ImageID: "img2", StoredObjectID: "so2",
			Bucket: "bkt", ObjectKey: profKey, LeaseToken: "lt2", Attempts: 2,
		}},
	}
	runner.Store = store2
	worked, err = runner.ProcessOnce(context.Background())
	if err != nil || !worked || store2.finishedOK == nil || *store2.finishedOK {
		t.Fatalf("corrupt payload should mark Finish(false): worked=%v err=%v store=%+v", worked, err, store2)
	}

	// Backoff curve matches Python min(300, 5 * 2^(attempts-1))
	wantBackoffs := map[int]int{1: 5, 2: 10, 3: 20, 4: 40, 5: 80, 7: 300}
	for att, want := range wantBackoffs {
		if got := imgworker.BackoffSeconds(att); got != want {
			t.Fatalf("BackoffSeconds(%d)=%d, want %d", att, got, want)
		}
	}
}

type fakeReconciler struct {
	calls atomic.Int32
	grace atomic.Int64
}

func (f *fakeReconciler) ReconcileOrphanedJobs(_ context.Context, olderThan time.Duration) (int64, error) {
	f.grace.Store(int64(olderThan))
	if f.calls.Add(1) == 1 {
		return 2, nil
	}
	return 0, nil
}

func TestRunnerPeriodicOrphanPatrol(t *testing.T) {
	rec := &fakeReconciler{}
	runner := &imgworker.Runner{
		Store:             &fakeJobStore{},
		Reconciler:        rec,
		Concurrency:       1,
		PollInterval:      20 * time.Millisecond,
		ReconcileInterval: 25 * time.Millisecond,
		ReconcileGrace:    7 * time.Minute,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Millisecond)
	defer cancel()
	runner.Run(ctx)

	if rec.calls.Load() < 1 {
		t.Fatalf("expected periodic patrol to invoke ReconcileOrphanedJobs at least once, got %d", rec.calls.Load())
	}
	if time.Duration(rec.grace.Load()) != 7*time.Minute {
		t.Fatalf("expected grace 7m, got %s", time.Duration(rec.grace.Load()))
	}
}
