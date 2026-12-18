package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestFetchIngestStateReturnsTheStoredCommit(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("kind"); got != "test-report" {
			t.Errorf("kind = %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer tok" {
			t.Errorf("auth = %q", got)
		}
		if r.URL.Path != "/api/repos/re-cinq/lore/ingest-state" {
			t.Errorf("path = %q", r.URL.Path)
		}
		json.NewEncoder(w).Encode(map[string]any{"kind": "test-report", "commit": "deadbeef"})
	}))
	defer srv.Close()

	got, err := fetchIngestState(context.Background(), srv.URL, "tok", "re-cinq/lore", testReportKind, srv.Client())
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if got == nil || *got != "deadbeef" {
		t.Fatalf("commit = %v, want deadbeef", got)
	}
}

func TestFetchIngestStateReadsNullAsNoState(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"kind": "test-report", "commit": nil})
	}))
	defer srv.Close()

	got, err := fetchIngestState(context.Background(), srv.URL, "tok", "re-cinq/lore", testReportKind, srv.Client())
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if got != nil {
		t.Fatalf("commit = %v, want nil (full ingest)", *got)
	}
}

func TestFetchIngestStateTreatsAMissingRouteAsNoState(t *testing.T) {
	// A lore-api that predates the incremental routes must degrade to a full
	// ingest, not fail the CI step.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer srv.Close()

	got, err := fetchIngestState(context.Background(), srv.URL, "tok", "re-cinq/lore", testReportKind, srv.Client())
	if err != nil {
		t.Fatalf("a 404 must not fail the caller, got %v", err)
	}
	if got != nil {
		t.Fatalf("commit = %v, want nil", *got)
	}
}

func TestPostIngestDeltaSendsTheObservedBaseAndReport(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/repos/re-cinq/lore/ingest" {
			t.Errorf("path = %q", r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &body)
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	base := "cafe1234"
	err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", BaseCommit: &base,
			Report: report(), Deleted: []string{"src/gone.test.ts"}}, srv.Client())
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if body["kind"] != "test-report" || body["commit"] != "abc123" || body["base_commit"] != "cafe1234" {
		t.Fatalf("body = %v", body)
	}
	if deleted, _ := body["deleted"].([]any); len(deleted) != 1 || deleted[0] != "src/gone.test.ts" {
		t.Fatalf("deleted = %v", body["deleted"])
	}
	if _, ok := body["report"].(map[string]any); !ok {
		t.Fatalf("report missing from body: %v", body)
	}
}

func TestPostIngestDeltaSendsNullBaseForAFullIngest(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &body)
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	if err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, srv.Client()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if v, present := body["base_commit"]; !present || v != nil {
		t.Fatalf("base_commit = %v (present %v), want explicit null", v, present)
	}
}

func TestPostIngestDeltaReportsAStaleBaseAsConflict(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		json.NewEncoder(w).Encode(map[string]any{"error": "stale base", "commit": "newer99"})
	}))
	defer srv.Close()

	err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, srv.Client())

	conflict, ok := err.(*staleStateError)
	if !ok {
		t.Fatalf("err = %v (%T), want *staleStateError", err, err)
	}
	if conflict.Current != "newer99" {
		t.Fatalf("current = %q, want newer99 — the caller re-diffs against it", conflict.Current)
	}
}

// flowDeps builds deltaDeps from plain values so the orchestration is tested on
// its own: which state it observes, what it diffs, and what it posts.
type recordedPost struct {
	delta ingestDelta
}

func flowDeps(states []*string, reachable bool, changed, deleted []string, responses []error) (deltaDeps, *[]recordedPost) {
	posts := &[]recordedPost{}
	fetches, sends := 0, 0
	return deltaDeps{
		fetchState: func(context.Context) (*string, error) {
			s := states[min(fetches, len(states)-1)]
			fetches++
			return s, nil
		},
		reachable: func(string) bool { return reachable },
		changedSince: func(string) ([]string, []string, error) {
			return changed, deleted, nil
		},
		tracked: func() ([]string, error) {
			return []string{"README.md", "src/a.test.ts", "src/b.test.ts", "src/c.test.ts"}, nil
		},
		post: func(_ context.Context, d ingestDelta) error {
			*posts = append(*posts, recordedPost{delta: d})
			err := responses[min(sends, len(responses)-1)]
			sends++
			return err
		},
	}, posts
}

func TestDeltaFlowPostsAFullIngestWithNullBaseWhenNoStateIsRecorded(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 1 {
		t.Fatalf("posts = %d, want 1", len(*posts))
	}
	got := (*posts)[0].delta
	if got.BaseCommit != nil {
		t.Fatalf("base_commit = %v, want nil", *got.BaseCommit)
	}
	if len(got.Report.Tests) != 3 {
		t.Fatalf("a full ingest sends every test, got %d", len(got.Report.Tests))
	}
}

func TestDeltaFlowSendsFullContentButObservedBaseWhenTheBaseIsUnreachable(t *testing.T) {
	// Force-pushed main or an over-shallow clone: the diff basis is gone, but the
	// CAS target is the state we OBSERVED — posting null against a recorded state
	// would 409 on every retry forever.
	base := "gone1234"
	deps, posts := flowDeps([]*string{&base}, false, nil, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	got := (*posts)[0].delta
	if got.BaseCommit == nil || *got.BaseCommit != "gone1234" {
		t.Fatalf("base_commit = %v, want the observed gone1234", got.BaseCommit)
	}
	if len(got.Report.Tests) != 3 {
		t.Fatalf("unreachable base must send full content, got %d tests", len(got.Report.Tests))
	}
}

func TestDeltaFlowDiffsAgainstAReachableBaseAndSendsOnlyTheDelta(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true,
		[]string{"src/b.test.ts"}, []string{"src/gone.test.ts"}, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	got := (*posts)[0].delta
	if want := []string{"t2"}; !reflect.DeepEqual(ids(got.Report.Tests), want) {
		t.Fatalf("tests = %v, want %v", ids(got.Report.Tests), want)
	}
	if !reflect.DeepEqual(got.Deleted, []string{"src/gone.test.ts"}) {
		t.Fatalf("deleted = %v", got.Deleted)
	}
	if got.BaseCommit == nil || *got.BaseCommit != "base1234" {
		t.Fatalf("base_commit = %v", got.BaseCommit)
	}
}

// A report already narrowed to the files the change affects (by `related`, or
// whole under --full) posts every test it holds: filtering it again by coverage
// drops the dependents in other packages and leaves a --full run nothing to post.
func TestDeltaFlowPostsEveryTestOfAnAlreadyScopedReport(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true,
		[]string{"src/b.test.ts"}, []string{"src/gone.test.ts"}, []error{nil})
	deps.reportIsScoped = true

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	got := (*posts)[0].delta
	if want := []string{"t1", "t2", "t3"}; !reflect.DeepEqual(ids(got.Report.Tests), want) {
		t.Fatalf("tests = %v, want %v", ids(got.Report.Tests), want)
	}
	if !reflect.DeepEqual(got.Deleted, []string{"src/gone.test.ts"}) {
		t.Fatalf("deleted = %v", got.Deleted)
	}
}

func TestDeltaFlowRefetchesAndRediffsOnceOnAStaleBase(t *testing.T) {
	// Two merges landing together: the first POST loses the CAS with a 409 that
	// names the current commit; the runner re-fetches, re-diffs and posts again.
	first, second := "old11111", "new22222"
	deps, posts := flowDeps([]*string{&first, &second}, true,
		[]string{"src/b.test.ts"}, nil,
		[]error{&staleStateError{Current: second}, nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 2 {
		t.Fatalf("posts = %d, want 2 (one retry)", len(*posts))
	}
	if b := (*posts)[1].delta.BaseCommit; b == nil || *b != "new22222" {
		t.Fatalf("retry base = %v, want the re-fetched new22222", b)
	}
}

func TestDeltaFlowGivesUpLoudlyAfterASecondStaleBase(t *testing.T) {
	s := "s1"
	deps, posts := flowDeps([]*string{&s}, true, nil, nil,
		[]error{&staleStateError{Current: "x"}, &staleStateError{Current: "y"}})

	err := runDeltaFlow(context.Background(), deps, report())
	if err == nil {
		t.Fatal("a second 409 must fail the step, not loop")
	}
	if len(*posts) != 2 {
		t.Fatalf("posts = %d, want exactly 2", len(*posts))
	}
}

var trackedTree = []string{"README.md", "src/a.test.ts", "src/b.test.ts", "src/c.test.ts"}

func TestDeltaFlowNamesTheTreeWhenNoStateIsRecorded(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if got := (*posts)[0].delta.Present; !reflect.DeepEqual(got, trackedTree) {
		t.Fatalf("present = %v, want %v", got, trackedTree)
	}
}

func TestDeltaFlowNamesTheTreeWhenTheBaseIsUnreachable(t *testing.T) {
	base := "gone1234"
	deps, posts := flowDeps([]*string{&base}, false, nil, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if got := (*posts)[0].delta.Present; !reflect.DeepEqual(got, trackedTree) {
		t.Fatalf("present = %v, want %v", got, trackedTree)
	}
}

func TestDeltaFlowNamesTheTreeAndTheDeletedPathsUnderFull(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true, nil, []string{"src/gone.test.ts"}, []error{nil})
	deps.reportIsScoped = true
	deps.full = true

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	got := (*posts)[0].delta
	if !reflect.DeepEqual(got.Present, trackedTree) {
		t.Fatalf("present = %v, want %v", got.Present, trackedTree)
	}
	if !reflect.DeepEqual(got.Deleted, []string{"src/gone.test.ts"}) {
		t.Fatalf("deleted = %v, want src/gone.test.ts", got.Deleted)
	}
}

func TestDeltaFlowLeavesTheTreeOutOfADiffedDelta(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true, []string{"src/b.test.ts"}, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if got := (*posts)[0].delta.Present; got != nil {
		t.Fatalf("a diffed delta must not name the tree, got %v", got)
	}
}

func TestDeltaFlowCountsAReportedFileGitDoesNotTrackAsPresent(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	deps.tracked = func() ([]string, error) { return []string{"README.md", "src/a.test.ts"}, nil }

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	want := []string{"README.md", "src/a.test.ts", "src/b.test.ts", "src/c.test.ts"}
	if got := (*posts)[0].delta.Present; !reflect.DeepEqual(got, want) {
		t.Fatalf("present = %v, want %v", got, want)
	}
}

func TestDeltaFlowPostsNothingWhenTheTreeCannotBeRead(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	deps.tracked = func() ([]string, error) { return nil, errors.New("ls-files failed") }

	err := runDeltaFlow(context.Background(), deps, report())

	if err == nil || !strings.Contains(err.Error(), "ls-files failed") {
		t.Fatalf("err = %v, want the ls-files failure", err)
	}
	if len(*posts) != 0 {
		t.Fatalf("posts = %d, want none", len(*posts))
	}
}

func TestDeltaFlowSendsTheTreeOnlyWithTheLastChunk(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	deps.maxChunkBytes = 200

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) < 2 {
		t.Fatalf("an oversize ingest must be chunked, got %d post(s)", len(*posts))
	}
	for i, p := range *posts {
		last := i == len(*posts)-1
		if last && !reflect.DeepEqual(p.delta.Present, trackedTree) {
			t.Fatalf("last chunk's present = %v, want %v", p.delta.Present, trackedTree)
		}
		if !last && p.delta.Present != nil {
			t.Fatalf("chunk %d carries present %v, want none", i+1, p.delta.Present)
		}
	}
}

func TestDeltaFlowSendsEveryChunkOfOneIngestUnderOneUploadAndTheReDiffAfterA409UnderANewOne(t *testing.T) {
	moved := "c0ffee0"
	deps, posts := flowDeps([]*string{nil, &moved}, true, nil, nil,
		[]error{nil, &staleStateError{Current: moved}, nil})
	deps.maxChunkBytes = 200
	ids := []string{"upload-1", "upload-2"}
	deps.uploadID = func() string {
		id := ids[0]
		ids = ids[1:]
		return id
	}

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	sent := []string{}
	for _, p := range *posts {
		sent = append(sent, p.delta.Upload)
	}
	want := []string{"upload-1", "upload-1"}
	for range (*posts)[2:] {
		want = append(want, "upload-2")
	}
	if !reflect.DeepEqual(sent, want) {
		t.Fatalf("upload per post = %v, want %v", sent, want)
	}
}

func TestNewUploadIDDiffersBetweenTwoSends(t *testing.T) {
	first, _ := newUploadID()
	second, _ := newUploadID()
	if len(first) != 32 || first == second {
		t.Fatalf("upload ids %q and %q, want two different 32-hex ids", first, second)
	}
}

func TestDeltaFlowSendsNothingWhenNoRandomUploadIDCanBeMade(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	saved := randomBytes
	randomBytes = func([]byte) (int, error) { return 0, errors.New("no entropy") }
	defer func() { randomBytes = saved }()

	err := runDeltaFlow(context.Background(), deps, report())

	if err == nil || len(*posts) != 0 {
		t.Fatalf("err = %v, posts = %d; want an error and nothing sent", err, len(*posts))
	}
}

func TestDeltaFlowSendsAnEmptyTrackedListOnlyWithTheLastChunk(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	deps.tracked = func() ([]string, error) { return []string{"README.md", "src/a.test.ts"}, nil }
	deps.maxChunkBytes = 200

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) < 2 {
		t.Fatalf("an oversize ingest must be chunked, got %d post(s)", len(*posts))
	}
	sent := []string{}
	for _, p := range *posts {
		body, _ := json.Marshal(p.delta)
		sent = append(sent, fmt.Sprint(strings.Contains(string(body), `"tracked":[]`)))
	}
	want := make([]string, len(*posts))
	for i := range want {
		want[i] = fmt.Sprint(i == len(want)-1)
	}
	if !reflect.DeepEqual(sent, want) {
		t.Fatalf("tracked:[] per chunk = %v, want it on the last chunk only", sent)
	}
}

func TestDeltaFlowSendsNoTrackedListWithADiffedDelta(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true, []string{"src/b.test.ts"}, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if got := (*posts)[0].delta.Tracked; got != nil {
		t.Fatalf("a diffed delta must not send a tracked list, got %v", *got)
	}
}

func TestDeltaFlowPostsTheReportWithoutTrackedWhenItWouldPassTheBodyCap(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	deps.maxBodyBytes = 100

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	got := (*posts)[0].delta
	if len(*posts) != 1 || got.Tracked != nil || !reflect.DeepEqual(got.Present, trackedTree) {
		t.Fatalf("posts = %d, tracked = %v, present = %v, want one post with the tree and no tracked list", len(*posts), got.Tracked, got.Present)
	}
}

func TestFullPostNamesTheReportedCommitsTreeThoughTheIndexDropsAFileAndPathsEndInSpaces(t *testing.T) {
	var present []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			json.NewEncoder(w).Encode(map[string]any{"kind": testReportKind, "commit": nil})
			return
		}
		var body ingestDelta
		json.NewDecoder(r.Body).Decode(&body)
		present = body.Present
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()
	dir, _ := fullPostRepo(t, srv.URL)
	writeFile(t, dir, " lead.txt", "x")
	writeFile(t, dir, "trail.txt ", "x")
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-q", "-m", "edge spaces")
	gitRun(t, dir, "rm", "-q", "--cached", ".lore/test-commands.yml")

	if err := run(dir, true, true, "", io.Discard); err != nil {
		t.Fatalf("err = %v", err)
	}
	want := []string{" lead.txt", ".lore/test-commands.yml", "trail.txt ", "a.go"}
	if !reflect.DeepEqual(present, want) {
		t.Fatalf("present = %q, want %q", present, want)
	}
}

func TestPostIngestDeltaSerializesTheChunkEnvelopeOnlyWhenSet(t *testing.T) {
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &b)
		bodies = append(bodies, b)
		json.NewEncoder(w).Encode(map[string]any{"state": "pending-chunks"})
	}))
	defer srv.Close()

	seq, total := 2, 5
	_ = postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report(), Seq: &seq, Total: &total}, srv.Client())
	_ = postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, srv.Client())

	if bodies[0]["seq"] != float64(2) || bodies[0]["total"] != float64(5) {
		t.Fatalf("chunked body = %v", bodies[0])
	}
	if _, has := bodies[1]["seq"]; has {
		t.Fatalf("an unchunked delta must not carry seq: %v", bodies[1])
	}
}

func TestDeltaFlowChunksAnOversizeIngestUnderTheBodyCap(t *testing.T) {
	// lore-api caps a body at 1 MB; a full ingest (~26 MB on this repo) rides the
	// server's {seq,total} envelope — every chunk CASes against the same base,
	// the state advances only with the final one, and the deleted paths go once.
	deps, posts := flowDeps([]*string{nil}, false, nil, []string{"src/gone.test.ts"}, []error{nil})
	deps.maxChunkBytes = 200 // three descriptors will not fit one 200-byte body

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) < 2 {
		t.Fatalf("an oversize ingest must be chunked, got %d post(s)", len(*posts))
	}
	total := len(*posts)
	seen := 0
	for i, p := range *posts {
		d := p.delta
		if d.Seq == nil || d.Total == nil || *d.Seq != i+1 || *d.Total != total {
			t.Fatalf("chunk %d envelope = seq %v total %v, want %d/%d", i, d.Seq, d.Total, i+1, total)
		}
		if d.BaseCommit != nil {
			t.Fatalf("every chunk must carry the observed base (nil here), got %v", *d.BaseCommit)
		}
		seen += len(d.Report.Tests)
	}
	if seen != 3 {
		t.Fatalf("chunks must partition every test exactly once, saw %d", seen)
	}
}

func TestDeltaFlowSendsASmallDeltaAsOneUnchunkedBody(t *testing.T) {
	base := "base1234"
	deps, posts := flowDeps([]*string{&base}, true, []string{"src/b.test.ts"}, nil, []error{nil})
	deps.maxChunkBytes = 900_000

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 1 || (*posts)[0].delta.Seq != nil {
		t.Fatalf("a delta under the cap must be one unchunked post, got %d post(s), seq %v",
			len(*posts), (*posts)[0].delta.Seq)
	}
}

func noRetrySleep(t *testing.T) {
	t.Helper()
	prev := retrySleep
	retrySleep = func(time.Duration) {}
	t.Cleanup(func() { retrySleep = prev })
}

func deltaTo(srv *httptest.Server) error {
	return postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, srv.Client())
}

func TestPostIngestDeltaRetriesA5xxAndThenSucceeds(t *testing.T) {
	// The bootstrap full ingest on 2026-09-03 died on chunk 13/40 with a 502
	// during a deploy: one transient answer, no retry, and the state never
	// advanced — so the NEXT push was a full ingest again. Same policy as the
	// webhook path: a 5xx earns another attempt, and ingest is idempotent.
	noRetrySleep(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if calls == 1 {
			http.Error(w, "<html>bad gateway</html>", http.StatusBadGateway)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	if err := deltaTo(srv); err != nil {
		t.Fatalf("err = %v, want success after a retry", err)
	}
	if calls != 2 {
		t.Fatalf("calls = %d, want 2", calls)
	}
}

func TestPostIngestDeltaSendsTheSameUploadAgainWhenItRetriesA502(t *testing.T) {
	noRetrySleep(t)
	uploads := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var sent struct {
			Upload string `json:"upload"`
		}
		json.NewDecoder(r.Body).Decode(&sent)
		uploads = append(uploads, sent.Upload)
		if len(uploads) == 1 {
			http.Error(w, "bad gateway", http.StatusBadGateway)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report(), Upload: "run-7f3a"}, srv.Client())

	if err != nil || !reflect.DeepEqual(uploads, []string{"run-7f3a", "run-7f3a"}) {
		t.Fatalf("err = %v, uploads = %v; want run-7f3a sent twice", err, uploads)
	}
}

func TestPostIngestDeltaRetriesATransportErrorAndThenSucceeds(t *testing.T) {
	// chunk 28/40 on 2026-09-03: "read: connection reset by peer".
	noRetrySleep(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if calls == 1 {
			conn, _, _ := w.(http.Hijacker).Hijack()
			conn.Close()
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	if err := deltaTo(srv); err != nil {
		t.Fatalf("err = %v, want success after a retry", err)
	}
	if calls != 2 {
		t.Fatalf("calls = %d, want 2", calls)
	}
}

func TestPostIngestDeltaGivesUpAfterTheAttemptBudget(t *testing.T) {
	noRetrySleep(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		http.Error(w, "still down", http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	err := deltaTo(srv)
	if err == nil || !strings.Contains(err.Error(), "after 7 attempts") {
		t.Fatalf("err = %v, want the exhausted-budget error", err)
	}
	if calls != deltaPostAttempts {
		t.Fatalf("calls = %d, want %d", calls, deltaPostAttempts)
	}
}

func TestPostIngestDeltaClassifiesExhaustedRetryableFailures(t *testing.T) {
	noRetrySleep(t)
	for _, tc := range []struct {
		name      string
		status    int
		exhausted bool
	}{
		{name: "503", status: http.StatusServiceUnavailable, exhausted: true},
		{name: "400", status: http.StatusBadRequest, exhausted: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
			}))
			defer srv.Close()

			err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
				docDelta{Kind: "specs", Commit: "abc123"}, srv.Client())

			if errors.Is(err, errRetryExhausted) != tc.exhausted {
				t.Fatalf("errors.Is(err, errRetryExhausted) = %t, want %t (err = %v)", errors.Is(err, errRetryExhausted), tc.exhausted, err)
			}
		})
	}
}

func TestPostIngestDeltaNeverRetriesAConflictOrAClientError(t *testing.T) {
	// A 409 is a lost CAS — re-sending the same base can only lose again; the
	// flow re-diffs instead. A 400 is a real client error a retry cannot heal.
	noRetrySleep(t)
	for _, tc := range []struct {
		status int
		body   string
	}{
		{http.StatusConflict, `{"error":"stale","commit":"newer99"}`},
		{http.StatusBadRequest, `{"error":"unknown kind"}`},
	} {
		calls := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls++
			w.WriteHeader(tc.status)
			io.WriteString(w, tc.body)
		}))
		err := deltaTo(srv)
		srv.Close()
		if err == nil {
			t.Fatalf("status %d: expected an error", tc.status)
		}
		if calls != 1 {
			t.Fatalf("status %d: calls = %d, want exactly 1 (no retry)", tc.status, calls)
		}
		if _, isStale := err.(*staleStateError); tc.status == http.StatusConflict && !isStale {
			t.Fatalf("409 must surface as *staleStateError, got %T", err)
		}
	}
}

// lore-api runs one replica and was deployed 20 times on 2026-10-26; a chunk
// in flight during a deploy got 502s for the minute or two the new pod took to
// start, and three attempts 10 s apart gave up long before it was back.
func TestPostIngestDeltaWaitsOutALoreApiRollout(t *testing.T) {
	var waited time.Duration
	retrySleep = func(d time.Duration) { waited += d }
	t.Cleanup(func() { retrySleep = time.Sleep })
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if calls < deltaPostAttempts {
			http.Error(w, "<html>bad gateway</html>", http.StatusBadGateway)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()

	if err := deltaTo(srv); err != nil {
		t.Fatalf("err = %v, want success once lore-api is back", err)
	}
	if waited < 2*time.Minute {
		t.Fatalf("waited %v between attempts, want at least 2m to outlast a rollout", waited)
	}
}

// A timed-out post leaves lore-api still projecting the chunk: retrying started
// the same projection again beside it, and on 2026-10-27 seven of them on chunk
// 1 kept Dgraph busy until every attempt timed out.
func TestPostIngestDeltaNeverRetriesItsOwnTimeout(t *testing.T) {
	noRetrySleep(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		time.Sleep(200 * time.Millisecond)
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()
	client := srv.Client()
	client.Timeout = 50 * time.Millisecond

	err := postIngestDelta(context.Background(), srv.URL, "tok", "re-cinq/lore",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, client)

	if err == nil || calls != 1 {
		t.Fatalf("err = %v after %d calls, want the timeout after exactly one", err, calls)
	}
}

func notOnboardedServer(t *testing.T, calls *int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		*calls++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		json.NewEncoder(w).Encode(map[string]any{"error": "repository not onboarded", "code": repoNotOnboardedCode})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestFetchIngestStateRefusesARepositoryLoreHasNotOnboarded(t *testing.T) {
	calls := 0
	srv := notOnboardedServer(t, &calls)

	got, err := fetchIngestState(context.Background(), srv.URL, "tok", "e2e-other/unknown-repo", testReportKind, srv.Client())
	if !errors.Is(err, errRepoNotOnboarded) || got != nil {
		t.Fatalf("got %v, err = %v, want the not-onboarded error", got, err)
	}
	if !strings.Contains(err.Error(), "e2e-other/unknown-repo must be onboarded in Lore") {
		t.Fatalf("err = %q, want it to name the repository and say it must be onboarded", err)
	}
}

func TestFetchIngestStateTreatsA404WithoutTheOnboardingCodeAsNoState(t *testing.T) {
	// An older lore-api answers its own JSON 404 for a route it does not serve.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		json.NewEncoder(w).Encode(map[string]any{"statusCode": 404, "error": "Not Found"})
	}))
	defer srv.Close()

	got, err := fetchIngestState(context.Background(), srv.URL, "tok", "re-cinq/lore", testReportKind, srv.Client())
	if err != nil || got != nil {
		t.Fatalf("got %v, err = %v, want no state and no error", got, err)
	}
}

func TestPostIngestDeltaRefusesARepositoryLoreHasNotOnboardedWithoutRetrying(t *testing.T) {
	noRetrySleep(t)
	calls := 0
	srv := notOnboardedServer(t, &calls)

	err := postIngestDelta(context.Background(), srv.URL, "tok", "e2e-other/unknown-repo",
		ingestDelta{Kind: "test-report", Commit: "abc123", Report: report()}, srv.Client())
	if !errors.Is(err, errRepoNotOnboarded) || errors.Is(err, errRetryExhausted) {
		t.Fatalf("err = %v, want the not-onboarded error and no exhausted retry", err)
	}
	if calls != 1 || !strings.Contains(err.Error(), "e2e-other/unknown-repo must be onboarded in Lore") {
		t.Fatalf("calls = %d, err = %q, want one call and a message naming the repository", calls, err)
	}
}

func TestPostIngestDeltaKeepsAPlain404AsAMissingRoute(t *testing.T) {
	noRetrySleep(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer srv.Close()

	err := deltaTo(srv)
	if err == nil || errors.Is(err, errRepoNotOnboarded) || !strings.Contains(err.Error(), "incremental ingest route not found") {
		t.Fatalf("err = %v, want the missing-route error", err)
	}
}

func TestDeltaFlowPreparesNoFullIngestForARepositoryLoreHasNotOnboarded(t *testing.T) {
	calls, prepared, posted := 0, 0, 0
	srv := notOnboardedServer(t, &calls)

	err := runDeltaFlow(context.Background(), deltaDeps{
		fetchState: func(ctx context.Context) (*string, error) {
			return fetchIngestState(ctx, srv.URL, "tok", "e2e-other/unknown-repo", testReportKind, srv.Client())
		},
		reachable:    func(string) bool { return false },
		changedSince: func(string) ([]string, []string, error) { prepared++; return nil, nil, nil },
		tracked:      func() ([]string, error) { prepared++; return nil, nil },
		post:         func(context.Context, ingestDelta) error { posted++; return nil },
	}, report())
	if !errors.Is(err, errRepoNotOnboarded) || prepared != 0 || posted != 0 {
		t.Fatalf("err = %v, prepared = %d, posted = %d, want the not-onboarded error before anything is prepared", err, prepared, posted)
	}
}

func TestDocsFlowPreparesNothingForARepositoryLoreHasNotOnboarded(t *testing.T) {
	calls, prepared, posted := 0, 0, 0
	srv := notOnboardedServer(t, &calls)

	err := runDocsFlow(context.Background(), docsDeps{
		fetchState: func(ctx context.Context) (*string, error) {
			return fetchIngestState(ctx, srv.URL, "tok", "e2e-other/unknown-repo", "specs", srv.Client())
		},
		reachable:    func(string) bool { return false },
		changedSince: func(string) ([]string, []string, error) { prepared++; return nil, nil, nil },
		tracked:      func() ([]string, error) { prepared++; return nil, nil },
		read:         func(string) (string, error) { prepared++; return "", nil },
		post:         func(context.Context, docDelta) error { posted++; return nil },
	}, docsRun{kind: "specs", commit: "abc123"})
	if !errors.Is(err, errRepoNotOnboarded) || prepared != 0 || posted != 0 {
		t.Fatalf("err = %v, prepared = %d, posted = %d, want the not-onboarded error before anything is prepared", err, prepared, posted)
	}
}

func TestScopeBaseStopsTheTestRunForARepositoryLoreHasNotOnboarded(t *testing.T) {
	calls := 0
	srv := notOnboardedServer(t, &calls)
	var logw strings.Builder

	base, err := scopeBase(context.Background(), t.TempDir(), func(ctx context.Context) (*string, error) {
		return fetchIngestState(ctx, srv.URL, "tok", "e2e-other/unknown-repo", testReportKind, srv.Client())
	}, func(string) bool { return false }, &logw)
	if !errors.Is(err, errRepoNotOnboarded) || base != "" {
		t.Fatalf("base = %q, err = %v, want the not-onboarded error", base, err)
	}
}

func TestScopeBaseRunsEveryTestWhenTheStateIsUnreadable(t *testing.T) {
	var logw strings.Builder

	base, err := scopeBase(context.Background(), t.TempDir(), func(context.Context) (*string, error) {
		return nil, errors.New("ingest state returned 503")
	}, func(string) bool { return false }, &logw)
	if err != nil || base != "" || !strings.Contains(logw.String(), "running every test") {
		t.Fatalf("base = %q, err = %v, log = %q, want no base, no error and the warning", base, err, logw.String())
	}
}

func fullPostRepo(t *testing.T, apiURL string) (dir, marker string) {
	t.Helper()
	t.Setenv("LORE_DB_HOST", "")
	t.Setenv("LORE_CI_AUTH", "")
	t.Setenv("LORE_API_URL", apiURL)
	t.Setenv("LORE_INGEST_TOKEN", "tok")
	marker = filepath.Join(t.TempDir(), "tests-ran")
	dir = repoWithManifest(t, fmt.Sprintf(`list: "touch %[1]s && printf '%%s' '[{\"id\":\"x::1\",\"name\":\"1\",\"file\":\"a.go\"}]'"
run: "touch %[1]s && printf '%%s' '{\"passed\":true,\"covered\":[]}' # {selector}"
coverage_format: json
`, marker))
	return dir, marker
}

func TestFullPostRunsNoTestsAndPostsNothingForARepositoryLoreHasNotOnboarded(t *testing.T) {
	calls := 0
	srv := notOnboardedServer(t, &calls)
	dir, marker := fullPostRepo(t, srv.URL)

	err := run(dir, true, true, "", io.Discard)
	if !errors.Is(err, errRepoNotOnboarded) {
		t.Fatalf("err = %v, want the not-onboarded error", err)
	}
	if _, statErr := os.Stat(marker); !errors.Is(statErr, os.ErrNotExist) || calls != 1 {
		t.Fatalf("tests ran (%v) or calls = %d, want no test run and only the ingest-state call", statErr, calls)
	}
}

func TestFullPostStillRunsEveryTestWhenIngestStateIsAPlain404(t *testing.T) {
	posted := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		posted++
		json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
	}))
	defer srv.Close()
	dir, marker := fullPostRepo(t, srv.URL)

	if err := run(dir, true, true, "", io.Discard); err != nil {
		t.Fatalf("err = %v, want the full run to post", err)
	}
	if _, statErr := os.Stat(marker); statErr != nil || posted == 0 {
		t.Fatalf("tests ran: %v, posted = %d, want the full suite run and posted", statErr, posted)
	}
}

func TestFullPostRunsEveryTestWhenIngestStateDoesNotAnswerWithinTheCheckTimeout(t *testing.T) {
	prev := onboardedCheckTimeout
	onboardedCheckTimeout = 50 * time.Millisecond
	t.Cleanup(func() { onboardedCheckTimeout = prev })
	var gets, posted atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			posted.Add(1)
			json.NewEncoder(w).Encode(map[string]any{"state": "advanced"})
			return
		}
		if gets.Add(1) == 1 {
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
			}
			return
		}
		http.Error(w, "not found", http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	dir, marker := fullPostRepo(t, srv.URL)

	started := time.Now()
	err := run(dir, true, true, "", io.Discard)
	if elapsed := time.Since(started); err != nil || elapsed > 5*time.Second {
		t.Fatalf("err = %v after %v, want the full run to go on past the check timeout", err, elapsed)
	}
	if _, statErr := os.Stat(marker); statErr != nil || posted.Load() == 0 {
		t.Fatalf("tests ran: %v, posted = %d, want the full suite run and posted", statErr, posted.Load())
	}
}

// bulkyReport is a report of files test files, each with one test whose
// coverage makes its JSON about bytesPerFile bytes, as a coverage report's are.
func bulkyReport(files, bytesPerFile int) TestReport {
	r := TestReport{Commit: "abc", Branch: "main"}
	for f := range files {
		file := fmt.Sprintf("src/f%04d.test.ts", f)
		id := file + "::t"
		r.Tests = append(r.Tests, TestDescriptor{ID: id, Name: "t", File: file})
		covered := make([]CoveredChunk, 0, bytesPerFile/50)
		for c := range bytesPerFile / 50 {
			covered = append(covered, CoveredChunk{File: "src/source.ts", StartLine: c, EndLine: c})
		}
		r.Results = append(r.Results, TaggedRunResult{ID: id, Passed: true, Covered: covered})
	}
	return r
}

func TestDeltaFlowSendsA20MBReportInThreeChunksOfAtMost8MB(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})

	if err := runDeltaFlow(context.Background(), deps, bulkyReport(40, 500_000)); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 3 {
		t.Fatalf("posts = %d, want 3 chunks for a 20 MB report", len(*posts))
	}
	for i, p := range *posts {
		if n := jsonLen(p.delta.Report); n > 8_000_000 {
			t.Fatalf("chunk %d carries %d report bytes, over 8 MB", i+1, n)
		}
	}
}

func TestDeltaFlowShrinksItsChunksSoTheLastOneWithTheTreeStaysUnderTheBodyCap(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	tree := make([]string, 0, 25_000)
	for i := range 25_000 {
		tree = append(tree, fmt.Sprintf("apps/some-app/src/module-%05d/file.ts", i))
	}
	deps.tracked = func() ([]string, error) { return tree, nil }
	deps.maxBodyBytes = 3_000_000

	if err := runDeltaFlow(context.Background(), deps, bulkyReport(10, 500_000)); err != nil {
		t.Fatalf("err = %v", err)
	}
	for i, p := range *posts {
		if n := jsonLen(p.delta); n > 3_000_000 {
			t.Fatalf("chunk %d/%d is %d bytes, over the 3 MB body cap", i+1, len(*posts), n)
		}
	}
	if last := (*posts)[len(*posts)-1].delta; len(last.Present) != len(tree)+10 {
		t.Fatalf("the last chunk names %d paths, want the tree and the report's files", len(last.Present))
	}
}

func TestChunkBudgetKeepsAFullLastChunkWithItsTreeAndEnvelopeWithinTheBodyCap(t *testing.T) {
	base := "base1234"
	delta := ingestDelta{Kind: testReportKind, Commit: strings.Repeat("c", 40), BaseCommit: &base,
		Present: []string{"README.md", "src/a.test.ts"}}
	deps := deltaDeps{maxChunkBytes: 10_000_000, maxBodyBytes: 2_000_000}

	budget := chunkBudget(deps, delta)
	full := TestReport{Commit: strings.Repeat("a", budget-jsonLen(TestReport{}))}
	seq := 999
	last := delta
	last.Report, last.Upload, last.Seq, last.Total = full, strings.Repeat("f", 32), &seq, &seq

	if jsonLen(full) != budget {
		t.Fatalf("the report is %d bytes, want exactly the budget %d", jsonLen(full), budget)
	}
	if n := jsonLen(last); n > 2_000_000 {
		t.Fatalf("a last chunk filled to its budget is %d bytes, over the 2 MB body cap", n)
	}
}

func TestDeltaFlowNeverShrinksItsChunksBelowTheFloorWhenTheTreeFillsTheBodyCap(t *testing.T) {
	deps, posts := flowDeps([]*string{nil}, false, nil, nil, []error{nil})
	tree := make([]string, 0, 90_000)
	for i := range 90_000 {
		tree = append(tree, fmt.Sprintf("apps/some-app/src/module-%05d/file.ts", i))
	}
	deps.tracked = func() ([]string, error) { return tree, nil }
	deps.maxBodyBytes = 3_000_000

	if err := runDeltaFlow(context.Background(), deps, bulkyReport(10, 300_000)); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) < 2 || len(*posts) >= 10 {
		t.Fatalf("posts = %d, want the 10 files packed up to 900 KB a chunk, so 2 to 9 posts", len(*posts))
	}
	for i, p := range *posts {
		if n := jsonLen(p.delta.Report); n > 900_000 {
			t.Fatalf("chunk %d carries %d report bytes, over the 900 KB floor", i+1, n)
		}
	}
}

func TestChunkBudgetIsNotShrunkForADeltaThatNamesNoTree(t *testing.T) {
	delta := ingestDelta{Kind: testReportKind, Commit: "abc"}

	if got := chunkBudget(deltaDeps{maxBodyBytes: 3_000_000}, delta); got != deltaChunkBytes {
		t.Fatalf("default budget = %d, want %d", got, deltaChunkBytes)
	}
	if got := chunkBudget(deltaDeps{maxChunkBytes: 123_456, maxBodyBytes: 3_000_000}, delta); got != 123_456 {
		t.Fatalf("set budget = %d, want 123456", got)
	}
}
