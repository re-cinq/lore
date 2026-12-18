package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// laterMerge is a CI checkout of main at one merge, whose origin has since taken
// a newer one the checkout does not know: what a run that finishes late sees.
type laterMerge struct {
	origin, checkout string
	older, newer     string
}

func mergedAfterCheckout(t *testing.T) laterMerge {
	t.Helper()
	origin := filepath.Join(t.TempDir(), "re-cinq", "lore")
	gitRun(t, t.TempDir(), "init", "-q", "-b", "main", origin)
	gitRun(t, origin, "config", "user.email", "t@t.com")
	gitRun(t, origin, "config", "user.name", "t")
	writeFile(t, origin, ".lore/test-commands.yml", ingestScopeBaseManifest)
	writeFile(t, origin, "lib/x.ts", "1\n")
	gitRun(t, origin, "add", "-A")
	gitRun(t, origin, "commit", "-q", "-m", "older merge")
	older := headOf(t, origin)

	checkout := filepath.Join(t.TempDir(), "checkout")
	gitRun(t, origin, "clone", "-q", origin, checkout)

	writeFile(t, origin, "lib/x.ts", "2\n")
	gitRun(t, origin, "commit", "-q", "-am", "newer merge")
	return laterMerge{origin: origin, checkout: checkout, older: older, newer: headOf(t, origin)}
}

func TestSupersededWhenTheRecordedCommitIsALaterOneOfTheBranch(t *testing.T) {
	m := mergedAfterCheckout(t)

	if !commitSuperseded(context.Background(), m.checkout, "main", m.newer, io.Discard) {
		t.Fatalf("superseded = false, want true: %s is a later commit of main than %s", m.newer, m.older)
	}
}

func TestNotSupersededWhenMainWasResetToAnOlderCommit(t *testing.T) {
	// main was force-pushed back: the recorded commit still descends from HEAD, but
	// the branch no longer holds it, so HEAD is the newest state and must be sent.
	m := mergedAfterCheckout(t)
	gitRun(t, m.checkout, "fetch", "-q", "origin", "main")
	gitRun(t, m.origin, "reset", "-q", "--hard", m.older)

	if commitSuperseded(context.Background(), m.checkout, "main", m.newer, io.Discard) {
		t.Fatal("superseded = true, want false: main no longer holds the recorded commit")
	}
}

func TestNotSupersededWhenTheRecordedCommitIsHeadOrBeforeIt(t *testing.T) {
	m := mergedAfterCheckout(t)
	gitRun(t, m.checkout, "pull", "-q", "origin", "main")

	for name, recorded := range map[string]string{"HEAD": m.newer, "before HEAD": m.older} {
		if commitSuperseded(context.Background(), m.checkout, "main", recorded, io.Discard) {
			t.Errorf("recorded commit %s: superseded = true, want false", name)
		}
	}
}

func TestNotSupersededWhenTheRecordedCommitIsOnAnotherLine(t *testing.T) {
	m := mergedAfterCheckout(t)
	gitRun(t, m.checkout, "config", "user.email", "t@t.com")
	gitRun(t, m.checkout, "config", "user.name", "t")
	gitRun(t, m.checkout, "commit", "-q", "--allow-empty", "-m", "a commit main does not hold")

	if commitSuperseded(context.Background(), m.checkout, "main", m.newer, io.Discard) {
		t.Fatal("superseded = true, want false: HEAD is no ancestor of the recorded commit")
	}
}

func TestNotSupersededAndSaysSoWhenTheBranchCannotBeFetched(t *testing.T) {
	// persist-credentials: false on a private repository, or an outage.
	m := mergedAfterCheckout(t)
	gitRun(t, m.checkout, "remote", "set-url", "origin", filepath.Join(t.TempDir(), "re-cinq", "gone"))
	var log strings.Builder

	if commitSuperseded(context.Background(), m.checkout, "main", m.newer, &log) {
		t.Fatal("superseded = true, want false when the branch cannot be read")
	}
	if !strings.Contains(log.String(), "cannot fetch main") {
		t.Fatalf("log = %q, want it to say main cannot be fetched", log.String())
	}
}

func TestTheSupersededCheckLeavesTheCheckoutsRemoteBranchAlone(t *testing.T) {
	m := mergedAfterCheckout(t)

	commitSuperseded(context.Background(), m.checkout, "main", m.newer, io.Discard)

	out, err := exec.Command("git", "-C", m.checkout, "rev-parse", "origin/main").Output()
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(out)); got != m.older {
		t.Fatalf("origin/main = %s, want it still at %s", got, m.older)
	}
}

func TestDeltaFlowSendsNothingWhenANewerCommitIsRecorded(t *testing.T) {
	newer := "newer123"
	deps, posts := flowDeps([]*string{&newer}, false, nil, nil, []error{nil})
	deps.superseded = func(string) bool { return true }

	err := runDeltaFlow(context.Background(), deps, report())

	if !errors.Is(err, errSuperseded) {
		t.Fatalf("err = %v, want errSuperseded", err)
	}
	if len(*posts) != 0 {
		t.Fatalf("posts = %d, want 0", len(*posts))
	}
}

func TestDeltaFlowNeverStopsHalfwayOnceItSentSomething(t *testing.T) {
	// The 409 can follow a chunk lore-api already took, and the newer commit's next
	// report would not repair it: the pointer would say the newer state is whole.
	first, newer := "old11111", "newer123"
	deps, posts := flowDeps([]*string{&first, &newer}, false, nil, nil,
		[]error{&staleStateError{Current: newer}, nil})
	deps.superseded = func(sha string) bool { return sha == newer }

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 2 {
		t.Fatalf("posts = %d, want 2", len(*posts))
	}
	if got := len((*posts)[1].delta.Report.Tests); got != 3 {
		t.Fatalf("the second send holds %d tests, want all 3", got)
	}
}

func TestDeltaFlowPostsAFullRunWhenANewerCommitIsRecorded(t *testing.T) {
	newer := "newer123"
	deps, posts := flowDeps([]*string{&newer}, false, nil, nil, []error{nil})
	deps.superseded = func(string) bool { return true }
	deps.full = true

	if err := runDeltaFlow(context.Background(), deps, report()); err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(*posts) != 1 {
		t.Fatalf("posts = %d, want 1", len(*posts))
	}
}

// loreRecording answers the n-th ingest-state request with the n-th commit (the
// last one from then on) and counts the deltas posted.
func loreRecording(t *testing.T, commits ...string) *int {
	t.Helper()
	var mu sync.Mutex
	asked, posted := 0, 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == http.MethodPost {
			if strings.HasSuffix(r.URL.Path, "/ingest") {
				posted++
			}
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"commit": commits[min(asked, len(commits)-1)]})
		asked++
	}))
	t.Cleanup(srv.Close)
	t.Setenv("LORE_API_URL", srv.URL)
	t.Setenv("LORE_INGEST_TOKEN", "tok")
	t.Setenv("LORE_CI_AUTH", "")
	t.Setenv("LORE_DB_HOST", "")
	return &posted
}

func TestRunStopsBeforeItsTestsWhenANewerMergeIsRecorded(t *testing.T) {
	m := mergedAfterCheckout(t)
	posted := loreRecording(t, m.newer)

	if err := run(m.checkout, true, false, "", io.Discard); err != nil {
		t.Fatalf("run: %v", err)
	}

	if *posted != 0 {
		t.Fatalf("posts = %d, want 0", *posted)
	}
	if log := ranLog(t, m.checkout); log != "" {
		t.Fatalf("ran.log = %q, want no test run", log)
	}
}

func TestRunPostsNothingWhenANewerMergeIsRecordedWhileItsTestsRan(t *testing.T) {
	m := mergedAfterCheckout(t)
	posted := loreRecording(t, m.older, m.newer)

	if err := run(m.checkout, true, false, "", io.Discard); err != nil {
		t.Fatalf("run: %v", err)
	}

	if *posted != 0 {
		t.Fatalf("posts = %d, want 0", *posted)
	}
}

func TestRunPostsTheNewerMergeAfterTheOlderOne(t *testing.T) {
	m := mergedAfterCheckout(t)
	gitRun(t, m.checkout, "pull", "-q", "origin", "main")
	posted := loreRecording(t, m.older)

	if err := run(m.checkout, true, false, "", io.Discard); err != nil {
		t.Fatalf("run: %v", err)
	}

	if *posted != 1 {
		t.Fatalf("posts = %d, want 1", *posted)
	}
}
