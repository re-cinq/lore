package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// The CI half of the incremental-ingest handshake (specs/ci-incremental-ingest
// FR5): observe the last commit Lore absorbed, diff against it, post the delta
// straight to lore-api, which projects in-process — no event, no assembly run,
// no pod.

const testReportKind = "test-report"

// ingestDelta is the body of POST /api/repos/{owner}/{repo}/ingest.
// BaseCommit is the state OBSERVED, sent as an explicit null on a full ingest —
// the server CASes the pointer against it, so "absent" and "null" must not be
// confused.
type ingestDelta struct {
	Kind       string   `json:"kind"`
	Commit     string   `json:"commit"`
	BaseCommit *string  `json:"base_commit"`
	Deleted    []string `json:"deleted,omitempty"`
	// Present names every path the tree holds, on a full ingest's last chunk: with
	// no diff to say what went away, lore-api drops the rows of any test file the
	// list leaves out.
	Present []string `json:"present,omitempty"`
	// Tracked is the paths of the commit's tree that present does not name,
	// beside it on the same chunk: present already holds the whole tree, so it
	// is an empty list, sent so lore-api knows the runner sends it; with no graph
	// store, lore-api prunes test files from Utopia only when the delta carries
	// it, which a runner from before it never does.
	Tracked *[]string  `json:"tracked,omitempty"`
	Report  TestReport `json:"report"`
	// The chunk envelope, set only when one body would exceed lore-api's cap:
	// every chunk CASes against the same base, and the server advances the
	// state only with the final one (seq == total).
	Seq   *int `json:"seq,omitempty"`
	Total *int `json:"total,omitempty"`
	// Upload names one send of a delta: every chunk of it carries the same
	// value, and a transport retry re-sends the same body, so it stays; a new
	// CI run, or the re-diff after a 409, sends under a new one. lore-api keeps
	// a test report's chunk once per upload, so a second run for the same
	// commit is not mistaken for a retry of the first.
	Upload string `json:"upload,omitempty"`
}

// deltaChunkBytes is the report bytes one delta post carries where it can.
// lore-api's cost of a chunk is mostly per chunk, not per byte: on 2026-12-09 a
// full ingest of this repository went as about 250 chunks of 900 KB, one after
// the other, and each took lore-api 13 to 20 s to project however many tests it
// held. 8 MB is half of lore-api's 16 MiB cap on an ingest body
// (MAX_INGEST_DELTA_BODY_BYTES, the ingress allows the same), so the last
// chunk keeps room for the tree it names. A typical delta is a handful of tests
// and never chunks; the full ingest that follows a missing or unreachable state
// is what this exists for.
const deltaChunkBytes = 8_000_000

// minDeltaChunkBytes is the least a chunk's budget falls to when the tree the
// last chunk names would otherwise take that chunk past lore-api's body cap.
const minDeltaChunkBytes = 900_000

// staleStateError is the server's 409: the pointer moved under us (a racing
// merge landed first). Current is what it moved to — the caller re-fetches and
// re-diffs against it rather than guessing.
type staleStateError struct {
	Current string
}

func (e *staleStateError) Error() string {
	return fmt.Sprintf("ingest state is stale: server is at %s", shortSHA(e.Current))
}

var errRetryExhausted = errors.New("retryable ingest request exhausted")

type retryExhaustedError struct{ cause error }

func (e retryExhaustedError) Error() string {
	return fmt.Sprintf("%v (after %d attempts)", e.cause, deltaPostAttempts)
}

// deltaRequestTimeout is how long one delta post waits for lore-api, which
// projects the chunk before it answers. Timing out does not stop that
// projection, so the timeout must outlast the slowest chunk: at 5 minutes, on
// 2026-10-27, every attempt at chunk 1 timed out while the ones before it were
// still running. The lore-api ingress allows an hour.
const deltaRequestTimeout = 30 * time.Minute

// isClientTimeout says the post gave up waiting, while lore-api may still be
// projecting the chunk: another attempt would start the same projection beside
// it, so it is never retried.
func isClientTimeout(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// deltaPostAttempts outlasts a lore-api rollout: lore-api runs one replica, a
// deploy refuses requests for the minute or two the new pod takes to start, and
// it was deployed 20 times on 2026-10-26. The webhook path's 3 attempts gave up
// after 10 s, so a chunk in flight during any deploy failed the whole upload;
// 7 attempts on the same n*n*2s backoff wait about 3 minutes in all.
const deltaPostAttempts = 7

func (e retryExhaustedError) Unwrap() []error { return []error{errRetryExhausted, e.cause} }

// repoNotOnboardedCode is the code lore-api puts in the 404 of an ingest route
// for a repository it has not onboarded (specs/machine-callers-own-credentials
// FR-497). A 404 without it is a route an older lore-api does not serve.
const repoNotOnboardedCode = "repo_not_onboarded"

// errRepoNotOnboarded marks lore-api's refusal of a repository it has not
// onboarded: nothing this run could retry or fall back to would be accepted.
var errRepoNotOnboarded = errors.New("repository not onboarded in Lore")

// notOnboardedError reads a 404's body and answers a clear error when lore-api
// says the repository is not onboarded, or nil for any other 404.
func notOnboardedError(repo string, body io.Reader) error {
	raw, _ := io.ReadAll(io.LimitReader(body, 4096))
	var refusal struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(raw, &refusal) != nil || refusal.Code != repoNotOnboardedCode {
		return nil
	}
	return fmt.Errorf("%w: %s must be onboarded in Lore before its CI can ingest into it", errRepoNotOnboarded, repo)
}

func repoURL(apiBase, repo, tail string) string {
	return apiBase + "/api/repos/" + repo + tail
}

// fetchIngestState answers the last-ingested commit for this repo and kind, or
// nil when there is none — and nil, too, when the route does not exist yet: "no
// recorded state" and "no state endpoint" both mean diff against nothing. A 404
// that says the repository is not onboarded is an error, so no full ingest is
// prepared for a repository lore-api will refuse.
func fetchIngestState(ctx context.Context, apiBase, token, repo, kind string, client *http.Client) (*string, error) {
	q := url.Values{"kind": {kind}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		repoURL(apiBase, repo, "/ingest-state?"+q.Encode()), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetching ingest state: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		if err := notOnboardedError(repo, resp.Body); err != nil {
			return nil, err
		}
		io.Copy(io.Discard, resp.Body)
		return nil, nil
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("ingest state returned %s", resp.Status)
	}
	var body struct {
		Commit *string `json:"commit"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, fmt.Errorf("decoding ingest state: %w", err)
	}
	return body.Commit, nil
}

// postIngestDelta sends one delta (a test report's or a doc kind's) under the
// webhook path's retry policy: a
// transport error, a 5xx or a 429 earns another attempt with the same backoff
// (ingest is idempotent, so a re-send is always safe), while a 409 comes back
// typed at once — a lost CAS can only lose again with the same base, the flow
// re-diffs instead — and a 404 fails the step outright (the route is now fully
// deployed; a missing route is a configuration error). Any other 4xx is a real
// client error and aborts immediately.
//
// The bootstrap full ingests on 2026-09-03 (26-40 chunks each) died mid-sequence
// on exactly the transients this covers — a 502 during a deploy, a connection
// reset, a client timeout — and because the state advances only with the final
// chunk, each failure made the NEXT push a full ingest again.
func postIngestDelta(ctx context.Context, apiBase, token, repo string, d any, client *http.Client) error {
	b, err := json.Marshal(d)
	if err != nil {
		return fmt.Errorf("encoding delta: %w", err)
	}
	return retryIngestTransient(func() (error, bool) {
		return sendIngestDelta(ctx, apiBase, token, repo, b, client)
	})
}

// retryTransient runs one attempt at a time under the webhook path's budget and
// backoff. An attempt answers its error and whether another try could help.
func retryTransient(attempt func() (error, bool)) error {
	return retryWithExhaustion(postAttempts, attempt, func(lastErr error) error {
		return fmt.Errorf("%w (after %d attempts)", lastErr, postAttempts)
	})
}

// retryIngestTransient marks an exhausted request so the CLI can distinguish a
// retryable graph-projection failure from an ordinary command failure.
func retryIngestTransient(attempt func() (error, bool)) error {
	return retryWithExhaustion(deltaPostAttempts, attempt, func(lastErr error) error {
		return retryExhaustedError{cause: lastErr}
	})
}

func retryWithExhaustion(attempts int, attempt func() (error, bool), exhausted func(error) error) error {
	var lastErr error
	for n := 1; n <= attempts; n++ {
		if n > 1 {
			failed := n - 1
			retrySleep(time.Duration(failed*failed) * 2 * time.Second)
		}
		err, retry := attempt()
		if !retry {
			return err
		}
		lastErr = err
	}
	return exhausted(lastErr)
}

// sendIngestDelta is one attempt. The second result says whether the failure is
// worth another try.
func sendIngestDelta(ctx context.Context, apiBase, token, repo string, body []byte, client *http.Client) (error, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		repoURL(apiBase, repo, "/ingest"), bytes.NewReader(body))
	if err != nil {
		return err, false
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("posting delta: %w", err), !isClientTimeout(err)
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode < 300:
		io.Copy(io.Discard, resp.Body)
		return nil, false
	case resp.StatusCode == http.StatusNotFound:
		if err := notOnboardedError(repo, resp.Body); err != nil {
			return err, false
		}
		io.Copy(io.Discard, resp.Body)
		return fmt.Errorf("incremental ingest route not found: lore-api does not serve /api/repos/.../ingest"), false
	case resp.StatusCode == http.StatusConflict:
		var conflict struct {
			Commit string `json:"commit"`
		}
		json.NewDecoder(resp.Body).Decode(&conflict)
		return &staleStateError{Current: conflict.Commit}, false
	default:
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return fmt.Errorf("ingest returned %s: %s", resp.Status, bytes.TrimSpace(msg)), retryable(resp.StatusCode)
	}
}

// deltaDeps are the four things the flow reaches outside itself for, so the
// orchestration (which state, which basis, what to post, when to retry) is
// tested with plain values.
type deltaDeps struct {
	fetchState   func(context.Context) (*string, error)
	reachable    func(sha string) bool
	changedSince func(base string) (changed, deleted []string, err error)
	tracked      func() ([]string, error)
	post         func(context.Context, ingestDelta) error
	// Body budget per post; zero means deltaChunkBytes.
	maxChunkBytes int
	// The largest body lore-api accepts; zero means maxIngestBodyBytes.
	maxBodyBytes int
	// The most tracked paths lore-api accepts; zero means maxTrackedPaths.
	maxTrackedPaths int
	// Names one send of a delta; nil means a random one (newUploadID).
	uploadID func() string
	// The report holds only what the change affects (or, under --full, all of
	// it), so the diff names the deleted paths and filters nothing.
	reportIsScoped bool
	// --full: the delta names the tree even when a diff could describe it, which
	// is what clears the rows of test files that went away before anything named
	// them.
	full bool
	// Says whether a recorded commit is a later one of this run's branch; nil
	// means never.
	superseded func(sha string) bool
}

// errSuperseded ends a run whose commit is older than the one Lore recorded: the
// newer merge's report already covers it, and sending this one would put the
// older state back.
var errSuperseded = errors.New("a newer commit's report is already recorded")

// runDeltaFlow is FR5 end to end. No state ⇒ full ingest against null. A state
// whose commit is UNREACHABLE (force-pushed main, over-shallow clone) ⇒ full
// CONTENT but the observed commit as base — the CAS target is what we saw, not
// what we diffed against, and null against a recorded state would 409 forever.
// Otherwise the diff decides. A delta no diff describes, or a --full one, also
// names the tree. One 409 earns one re-fetch and re-diff; a second fails the step
// out loud.
//
// A recorded commit that is a later one of the same branch ends the flow with
// errSuperseded, but only while this run has sent nothing. A 409 can follow a
// chunk lore-api took: stopping there would leave it under the newer commit's
// pointer, where the next merge's diff does not see it. Sending the whole older
// report moves the pointer back instead, and the next merge repairs it. A --full
// run is sent too, as somebody or a schedule asked for everything.
func runDeltaFlow(ctx context.Context, deps deltaDeps, report TestReport) error {
	sent := false
	return retryOnceOnStale(func() error {
		state, err := deps.fetchState(ctx)
		if err != nil {
			return err
		}
		if state != nil && !sent && !deps.full && deps.superseded != nil && deps.superseded(*state) {
			return errSuperseded
		}
		delta := ingestDelta{Kind: testReportKind, Commit: report.Commit, BaseCommit: state, Report: report}
		diffable := state != nil && deps.reachable(*state)
		if diffable {
			changed, deleted, err := deps.changedSince(*state)
			if err != nil {
				return err
			}
			if !deps.reportIsScoped {
				delta.Report = selectDelta(report, changed)
			}
			delta.Deleted = deleted
		}
		if deps.full || !diffable {
			if delta.Present, delta.Tracked, err = presentPaths(deps, report); err != nil {
				return err
			}
		}
		sent = true
		return postDeltaChunked(ctx, deps, delta)
	})
}

// presentPaths is every path the tree tracks, because any file can hold a test
// row a spec cited, plus the report's own test files, so a runner reporting a
// path git does not track never reads as a file that went away; and the tree's
// paths present leaves out, which are none.
func presentPaths(deps deltaDeps, report TestReport) (present []string, rest *[]string, err error) {
	tracked, err := deps.tracked()
	if err != nil {
		return nil, nil, err
	}
	paths := slices.Clone(tracked)
	seen := make(map[string]struct{}, len(paths))
	for _, path := range paths {
		seen[path] = struct{}{}
	}
	for _, test := range report.Tests {
		if _, ok := seen[test.File]; !ok {
			seen[test.File] = struct{}{}
			paths = append(paths, test.File)
		}
	}
	outside := pathsOutside(tracked, paths)
	return paths, &outside, nil
}

// retryOnceOnStale runs one handshake and, when the server's pointer moved
// under it, exactly one more: the second run re-fetches the state and re-diffs.
func retryOnceOnStale(handshake func() error) error {
	err := handshake()
	var stale *staleStateError
	if errors.As(err, &stale) {
		return handshake()
	}
	return err
}

// postDeltaChunked sends a delta whole when it fits one body, and otherwise
// splits its report per descriptor into the {seq,total} envelope. Deleted
// paths ride the first chunk only — the prune is idempotent, but there is no
// reason to drive it once per chunk — and the present and tracked lists the
// last, so that prune runs once. A last chunk the tracked list would take past
// lore-api's body cap goes without it, decided before anything is posted. Any
// chunk's 409 surfaces as-is so the flow's single re-diff applies to the whole
// ingest.
func postDeltaChunked(ctx context.Context, deps deltaDeps, delta ingestDelta) error {
	budget := chunkBudget(deps, delta)
	chunks := []ingestDelta{delta}
	if jsonLen(delta) > budget {
		chunks = reportChunks(delta, budget)
	}
	id, err := newUploadID()
	if deps.uploadID != nil {
		id, err = deps.uploadID(), nil
	}
	if err != nil {
		return fmt.Errorf("making an upload id: %w", err)
	}
	for i := range chunks {
		chunks[i].Upload = id
	}
	last := &chunks[len(chunks)-1]
	caps := trackedCaps{bytes: deps.maxBodyBytes, paths: deps.maxTrackedPaths}
	last.Tracked = trackedWithin(last.Tracked, func() int { return jsonLen(*last) }, caps, delta.Kind)
	for i, chunk := range chunks {
		if err := deps.post(ctx, chunk); err != nil {
			if len(chunks) == 1 {
				return err
			}
			return fmt.Errorf("chunk %d/%d: %w", i+1, len(chunks), err)
		}
	}
	return nil
}

// chunkBudget is the report bytes per chunk: deltaChunkBytes, less what the
// tree named by the last chunk and that chunk's own fields would take it past
// lore-api's body cap, down to minDeltaChunkBytes. The tracked list is not
// counted: trackedWithin leaves it out of a chunk it would take past the cap.
func chunkBudget(deps deltaDeps, delta ingestDelta) int {
	budget := deps.maxChunkBytes
	if budget <= 0 {
		budget = deltaChunkBytes
	}
	if delta.Present == nil {
		return budget
	}
	bodyCap := deps.maxBodyBytes
	if bodyCap <= 0 {
		bodyCap = maxIngestBodyBytes
	}
	room := bodyCap - jsonLen(lastChunkEnvelope(delta)) + jsonLen(TestReport{})
	return max(min(budget, room), min(budget, minDeltaChunkBytes))
}

// lastChunkEnvelope is the last chunk with no report: its kind, commits and
// tree, an upload id as long as newUploadID makes and a seq and total of the
// most digits a chunk count reaches. Its empty report is taken back out of
// the room, as the budget counts the chunk's report whole.
func lastChunkEnvelope(delta ingestDelta) ingestDelta {
	most := math.MaxInt32
	return ingestDelta{
		Kind: delta.Kind, Commit: delta.Commit, BaseCommit: delta.BaseCommit,
		Present: delta.Present, Upload: strings.Repeat("0", 32), Seq: &most, Total: &most,
	}
}

// randomBytes fills b from the system's random source; a test swaps it.
var randomBytes = rand.Read

// newUploadID is 128 random bits in hex: no two sends of a delta share one.
// With no random source it fails, so no send goes out under an id another
// could share.
func newUploadID() (string, error) {
	b := make([]byte, 16)
	if _, err := randomBytes(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func reportChunks(delta ingestDelta, budget int) []ingestDelta {
	parts := chunkReport(delta.Report, budget)
	total := len(parts)
	chunks := make([]ingestDelta, 0, total)
	for i, part := range parts {
		seq := i + 1
		chunk := ingestDelta{
			Kind: delta.Kind, Commit: delta.Commit, BaseCommit: delta.BaseCommit,
			Report: part, Seq: &seq, Total: &total,
		}
		if i == 0 {
			chunk.Deleted = delta.Deleted
		}
		if i == total-1 {
			chunk.Present, chunk.Tracked = delta.Present, delta.Tracked
		}
		chunks = append(chunks, chunk)
	}
	return chunks
}
