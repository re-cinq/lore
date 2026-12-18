package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// matches the trailing owner/repo of an SSH or HTTPS git remote, with optional
// `.git` suffix and trailing slash.
var remoteRe = regexp.MustCompile(`[:/]([^/:]+)/([^/]+?)(?:\.git)?/?$`)

func parseRepoFromRemote(url string) (string, error) {
	m := remoteRe.FindStringSubmatch(strings.TrimSpace(url))
	if m == nil {
		return "", fmt.Errorf("could not parse owner/repo from remote %q", url)
	}
	return m[1] + "/" + m[2], nil
}

func gitOutput(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return strings.TrimSpace(string(out)), nil
}

// gitMeta reads commit, branch, and owner/repo (from origin) for the report.
func gitMeta(dir string) (commit, branch, repo string, err error) {
	if commit, err = gitOutput(dir, "rev-parse", "HEAD"); err != nil {
		return
	}
	if branch, err = gitOutput(dir, "rev-parse", "--abbrev-ref", "HEAD"); err != nil {
		return
	}
	remote, err := gitOutput(dir, "config", "--get", "remote.origin.url")
	if err != nil {
		return "", "", "", err
	}
	repo, err = parseRepoFromRemote(remote)
	return
}

// commitReachable reports whether sha is in this checkout's history — false
// after a force-push or from an over-shallow clone, either of which makes the
// recorded state unusable as a diff basis.
func commitReachable(dir, sha string) bool {
	return isAncestor(dir, sha, "HEAD")
}

// isAncestor is false, too, when the checkout does not hold one of the commits.
func isAncestor(dir, ancestor, descendant string) bool {
	cmd := exec.Command("git", "merge-base", "--is-ancestor", ancestor, descendant)
	cmd.Dir = dir
	return cmd.Run() == nil
}

// commitSuperseded reports whether sha is a later commit of branch than HEAD: a
// newer merge's run recorded it first. Both halves count. A checkout of the
// older merge does not hold sha, so the branch is fetched; and a branch reset to
// an older commit no longer holds sha, so HEAD is its newest state and not
// superseded. A branch that cannot be fetched answers false, which sends the
// report as before.
func commitSuperseded(ctx context.Context, dir, branch, sha string, logw io.Writer) bool {
	if commitReachable(dir, sha) {
		return false
	}
	tip, err := fetchBranchTip(ctx, dir, branch)
	if err != nil {
		fmt.Fprintf(logw, "[lore-code-trace] cannot fetch %s to see whether %s is a later commit, so the report is sent: %v\n", branch, shortSHA(sha), err)
		return false
	}
	return isAncestor(dir, "HEAD", sha) && isAncestor(dir, sha, tip)
}

// branchFetchTimeout bounds the one fetch commitSuperseded makes.
const branchFetchTimeout = 2 * time.Minute

// fetchBranchTip fetches branch from origin and answers its commit. The empty
// --refmap leaves the checkout's own origin/<branch> where it was, and no
// terminal prompt means a checkout without credentials fails instead of waiting
// for a password.
func fetchBranchTip(ctx context.Context, dir, branch string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, branchFetchTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "fetch", "--quiet", "--no-tags", "--refmap=", "origin", branch)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("git fetch origin %s: %w: %s", branch, err, strings.TrimSpace(string(out)))
	}
	return gitOutput(dir, "rev-parse", "FETCH_HEAD")
}

// changedSince lists paths changed and deleted between base and HEAD.
func changedSince(dir, base string) (changed, deleted []string, err error) {
	// core.quotePath=false: emit non-ASCII paths verbatim instead of C-quoted, so
	// they match the descriptors' File fields (parseNameStatus unquotes whatever
	// git insists on quoting anyway, i.e. control characters).
	out, err := gitOutput(dir, "-c", "core.quotePath=false", "diff", "--name-status", base+"..HEAD")
	if err != nil {
		return nil, nil, err
	}
	changed, deleted = parseNameStatus(out)
	return changed, deleted, nil
}

// commitTreeFiles lists every path in the commit's tree: the commit a delta
// reports, not the index, which `git rm --cached` can have changed. NUL
// separated and never trimmed, so a path that starts or ends with a space keeps
// it, and git quotes nothing.
func commitTreeFiles(dir, commit string) ([]string, error) {
	cmd := exec.Command("git", "ls-tree", "-r", "-z", "--name-only", commit)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git ls-tree -r -z --name-only %s: %w", commit, err)
	}
	paths := []string{}
	for _, path := range strings.Split(string(out), "\x00") {
		if path != "" {
			paths = append(paths, path)
		}
	}
	return paths, nil
}

// trackedFiles lists every path git tracks at HEAD, unquoted for the same
// reason changedSince is.
func trackedFiles(dir string) ([]string, error) {
	out, err := gitOutput(dir, "-c", "core.quotePath=false", "ls-files")
	if err != nil {
		return nil, err
	}
	paths := []string{}
	for _, line := range strings.Split(out, "\n") {
		if line != "" {
			paths = append(paths, unquotePath(line))
		}
	}
	return paths, nil
}
