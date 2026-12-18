// Command lore-code-trace is the portable CI ingestion orchestrator. With no
// subcommand it reads a repo's .lore/test-commands.yml, runs the list + per-file
// run commands, and (with --post) sends the report to Lore; it is a faithful
// port of the TS buildTestReport/run-tests CLI so any onboarded repo runs one
// blessed binary instead of drifting inlined bash. `docs` sends the repo's
// changed specs and ADRs instead (docs_run.go).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
)

const (
	manifestRelPath = ".lore/test-commands.yml"
	runConcurrency  = 4
)

// invocation is the command line, read once: `docs` ingests specs and ADRs,
// `links` checks their test links, and no subcommand runs the tests and ingests
// their report.
type invocation struct {
	docs     bool
	affected bool
	links    bool
	post     bool
	force    bool
	all      bool
	full     bool
	base     string

	affectedRun bool
}

func parseArgs(args []string) (invocation, error) {
	parsed := invocation{}
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "docs":
			parsed.docs = true
		case "affected":
			parsed.affected = true
		case "links":
			parsed.links = true
		case "--post":
			parsed.post = true
		case "--force":
			parsed.force = true
		case "--all":
			parsed.all = true
		case "--full":
			parsed.full = true
		case "--affected":
			parsed.affectedRun = true
		case "--base":
			if i+1 == len(args) {
				return invocation{}, fmt.Errorf("--base needs the name of the branch the change targets")
			}
			i++
			parsed.base = args[i]
		}
	}
	return parsed, nil
}

func main() {
	wd, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, "lore-code-trace:", err)
		os.Exit(exitCode(err))
	}
	parsed, err := parseArgs(os.Args[1:])
	if err == nil {
		err = dispatch(parsed, wd)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "lore-code-trace:", err)
		os.Exit(exitCode(err))
	}
}

func exitCode(err error) int {
	if errors.Is(err, errRetryExhausted) {
		return 75
	}
	return 1
}

func dispatch(parsed invocation, wd string) error {
	if parsed.docs {
		return runDocs(wd, docsOptions{post: parsed.post, force: parsed.force}, os.Stdout)
	}
	if parsed.affected {
		if parsed.base == "" {
			return fmt.Errorf("affected needs --base <ref>")
		}
		return runAffected(wd, parsed.base, os.Stdout, os.Stderr)
	}
	if parsed.links {
		return runLinks(wd, linksOptions{all: parsed.all, base: parsed.base}, os.Stdout)
	}
	affectedBase := ""
	if parsed.affectedRun {
		if parsed.base == "" {
			return fmt.Errorf("--affected needs --base <ref>")
		}
		affectedBase = parsed.base
	}
	return run(wd, parsed.post, parsed.full, affectedBase, os.Stdout)
}

func run(startDir string, post, full bool, affectedBase string, stdout io.Writer) error {
	// Trust-boundary parity with the TS runner: never execute repo commands on the
	// shared server (it sets LORE_DB_HOST); only CI / local sandboxes do.
	if os.Getenv("LORE_DB_HOST") != "" {
		return fmt.Errorf("refusing to run: test commands execute only in a trusted sandbox (CI/local), not the shared server")
	}

	root, err := gitOutput(startDir, "rev-parse", "--show-toplevel")
	if err != nil {
		return fmt.Errorf("not inside a git repo: %w", err)
	}
	manifests, err := readManifests(root)
	if err != nil {
		return err
	}
	commit, branch, repo, err := gitMeta(root)
	if err != nil {
		return err
	}

	if affectedBase != "" {
		return runAffectedTests(manifests, root, affectedBase, reportMeta{Commit: commit, Branch: branch}, stdout)
	}

	token := os.Getenv("LORE_INGEST_TOKEN")
	apiBase := strings.TrimRight(os.Getenv("LORE_API_URL"), "/")
	var identity http.RoundTripper
	if post {
		var err error
		if identity, err = identityTransportFromEnv(apiBase); err != nil {
			return err
		}
	}
	if post && token == "" && identity == nil {
		return fmt.Errorf("--post requires LORE_INGEST_TOKEN")
	}
	// A delta is projected IN-PROCESS by lore-api before it answers — a chunk
	// of tests plus coverage takes longer than the webhook's immediate
	// 202 — so the delta path gets a client sized for the work rather than the
	// 60 s that timed out a bootstrap full ingest on chunk 3/26.
	deltaClient := &http.Client{Timeout: deltaRequestTimeout, Transport: identity}

	ctx := context.Background()
	superseded := func(sha string) bool { return commitSuperseded(ctx, root, branch, sha, os.Stderr) }
	ingestedBase := ""
	if post && apiBase != "" {
		fetchState := func(ctx context.Context) (*string, error) {
			return fetchIngestState(ctx, apiBase, token, repo, testReportKind, deltaClient)
		}
		var err error
		if full {
			err = refuseIfNotOnboarded(ctx, fetchState)
		} else {
			ingestedBase, err = scopeBase(ctx, root, fetchState, superseded, os.Stderr)
		}
		if errors.Is(err, errSuperseded) {
			return reportSuperseded(repo, commit)
		}
		if err != nil {
			return err
		}
	}
	combined, everyManifestNarrowed, err := buildCombinedReport(ctx, manifests, root, ingestedBase, reportMeta{Commit: commit, Branch: branch}, os.Stderr)
	if err != nil {
		return err
	}
	reportIsScoped := full || everyManifestNarrowed

	if !post {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(combined)
	}

	if apiBase == "" {
		return fmt.Errorf("--post requires LORE_API_URL")
	}
	err = runDeltaFlow(ctx, deltaDeps{
		fetchState: func(ctx context.Context) (*string, error) {
			return fetchIngestState(ctx, apiBase, token, repo, testReportKind, deltaClient)
		},
		reachable:    func(sha string) bool { return commitReachable(root, sha) },
		changedSince: func(base string) ([]string, []string, error) { return changedSince(root, base) },
		tracked:      func() ([]string, error) { return commitTreeFiles(root, commit) },
		post: func(ctx context.Context, d ingestDelta) error {
			return postIngestDelta(ctx, apiBase, token, repo, d, deltaClient)
		},
		reportIsScoped: reportIsScoped,
		full:           full,
		superseded:     superseded,
	}, combined)
	if errors.Is(err, errSuperseded) {
		return reportSuperseded(repo, commit)
	}
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "lore-code-trace: posted incremental test report for %s@%s\n",
		repo, shortSHA(commit))
	return nil
}

// reportSuperseded says why a run posted nothing. It is no failure: what the run
// would have sent is in Lore already, from the newer commit.
func reportSuperseded(repo, commit string) error {
	fmt.Fprintf(os.Stderr, "lore-code-trace: no test report posted for %s@%s: a newer commit's report is already recorded\n",
		repo, shortSHA(commit))
	return nil
}

// buildCombinedReport builds one report from every manifest entry that lists its
// tests. A run-whole entry has none to list, so it is skipped with a log line, and
// never run, rather than failing the report its siblings fill (#3958). Nor does it
// count when the run asks whether every entry was narrowed to the tests a change
// affects: it adds nothing to the report for the delta to filter.
func buildCombinedReport(ctx context.Context, manifests []Manifest, root, ingestedBase string, meta reportMeta, logw io.Writer) (TestReport, bool, error) {
	if ingestedBase == "" {
		return buildReportWithScope(ctx, manifests, root, meta, logw, func(m Manifest) testScope {
			return scopeFor(ctx, m, root, ingestedBase, logw)
		})
	}
	scope := everyTest
	files, all, err := selectAffected(ctx, root, ingestedBase, true, logw)
	if err != nil {
		fmt.Fprintf(logw, "[lore-code-trace] affected selection failed — running every test: %v\n", err)
	} else if !all {
		scope = onlyFiles(files)
	}
	return buildReportWithScope(ctx, manifests, root, meta, logw, func(Manifest) testScope { return scope })
}

func buildReportWithScope(ctx context.Context, manifests []Manifest, root string, meta reportMeta, logw io.Writer, scopeOf func(Manifest) testScope) (TestReport, bool, error) {
	combined := TestReport{Commit: meta.Commit, Branch: meta.Branch, Tests: []TestDescriptor{}, Results: []TaggedRunResult{}}
	everyManifestNarrowed := true
	listable, succeeded := 0, 0
	for _, m := range manifests {
		if m.runsWhole() {
			fmt.Fprintf(logw, "[lore-code-trace] skipping run-whole entry %q — it has no list command, so it has no tests to report\n", m.Run)
			continue
		}
		listable++
		scope := scopeOf(m)
		everyManifestNarrowed = everyManifestNarrowed && !scope.all
		report, err := buildReport(ctx, m, root, meta, scope, runConcurrency, logw)
		if err != nil {
			fmt.Fprintf(logw, "[lore-code-trace] skipping manifest entry %q — %v\n", m.Run, err)
			continue
		}
		succeeded++
		combined.Tests = append(combined.Tests, report.Tests...)
		combined.Results = append(combined.Results, report.Results...)
	}
	if listable > 0 && succeeded == 0 {
		return combined, everyManifestNarrowed, fmt.Errorf("every manifest entry with a list command failed (%d)", listable)
	}
	return combined, everyManifestNarrowed, nil
}

func shortSHA(s string) string {
	if len(s) > 7 {
		return s[:7]
	}
	return s
}

// runAffectedTests runs only the test files the change since base affects, prints
// the report, and fails when any of them fails. It never posts.
func runAffectedTests(manifests []Manifest, root, base string, meta reportMeta, stdout io.Writer) error {
	ctx := context.Background()
	files, all, err := selectAffected(ctx, root, base, false, os.Stderr)
	if err != nil {
		return err
	}
	if !all && len(files) == 0 {
		fmt.Fprintln(os.Stderr, "[lore-code-trace] no affected tests")
		return nil
	}
	scope := everyTest
	if !all {
		scope = onlyFiles(files)
	}
	report, _, err := buildReportWithScope(ctx, manifests, root, meta, os.Stderr, func(Manifest) testScope { return scope })
	if err != nil {
		return err
	}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(report); err != nil {
		return err
	}
	return failedFilesError(report)
}

// failedFilesError fails every selected file with a test that has no passing result:
// a failed result, or none at all (a crash, unparseable output, a timeout).
func failedFilesError(report TestReport) error {
	passedTests := map[string]bool{}
	for _, result := range report.Results {
		passedTests[result.ID] = result.Passed
	}
	failed := map[string]struct{}{}
	for _, test := range report.Tests {
		if _, seen := failed[test.File]; seen || passedTests[test.ID] {
			continue
		}
		failed[test.File] = struct{}{}
		fmt.Fprintf(os.Stderr, "[lore-code-trace] failed: %s\n", test.File)
	}
	if len(failed) == 0 {
		return nil
	}
	return fmt.Errorf("%d affected test file(s) failed", len(failed))
}
