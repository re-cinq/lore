package main

import "encoding/json"

// chunkReport splits a report so each chunk's JSON stays under maxBytes (mirrors
// chunkTestReport in spec-trace-tools.ts). Packing is per test file, carrying
// each descriptor's matching result, so a file's tests never straddle two
// chunks: lore-api mirrors one Utopia item per test file, and a chunk holding
// part of a file would replace that item with the part. A single file larger
// than maxBytes is emitted as its own (over-size) chunk rather than dropped.
func chunkReport(r TestReport, maxBytes int) []TestReport {
	empty := jsonLen(TestReport{Commit: r.Commit, Branch: r.Branch, Tests: []TestDescriptor{}, Results: []TaggedRunResult{}})
	var chunks []TestReport
	cur, curSize := TestReport{Commit: r.Commit, Branch: r.Branch}, reportSize{}
	for _, file := range reportByFile(r) {
		size := sizeOf(file)
		if curSize.plus(size).bytes(empty) > maxBytes && len(cur.Tests) > 0 {
			chunks = append(chunks, cur)
			cur, curSize = TestReport{Commit: r.Commit, Branch: r.Branch}, reportSize{}
		}
		if cur.Tests == nil {
			cur.Tests, cur.Results = []TestDescriptor{}, []TaggedRunResult{}
		}
		cur.Tests = append(cur.Tests, file.Tests...)
		cur.Results = append(cur.Results, file.Results...)
		curSize = curSize.plus(size)
	}
	return append(chunks, cur)
}

// reportSize is what a report's tests and results add to its JSON: the bytes
// of their elements and how many there are, so a chunk's size is summed per
// test file rather than measured by marshalling the whole chunk again for each
// file it takes, which grew with the square of the budget.
type reportSize struct {
	testBytes, tests, resultBytes, results int
}

func sizeOf(file TestReport) reportSize {
	s := reportSize{tests: len(file.Tests), results: len(file.Results)}
	for _, test := range file.Tests {
		s.testBytes += jsonLen(test)
	}
	for _, result := range file.Results {
		s.resultBytes += jsonLen(result)
	}
	return s
}

func (s reportSize) plus(o reportSize) reportSize {
	return reportSize{s.testBytes + o.testBytes, s.tests + o.tests, s.resultBytes + o.resultBytes, s.results + o.results}
}

// bytes is the JSON length of a report holding these tests and results, given
// the length of the same report with both lists empty: each list adds its
// elements and a comma between two of them.
func (s reportSize) bytes(empty int) int {
	return empty + s.testBytes + commas(s.tests) + s.resultBytes + commas(s.results)
}

func commas(n int) int {
	if n == 0 {
		return 0
	}
	return n - 1
}

// reportByFile groups the report's descriptors by test file, in the order each
// file first appears, each with the results of its descriptors.
func reportByFile(r TestReport) []TestReport {
	resultByID := make(map[string]TaggedRunResult, len(r.Results))
	for _, res := range r.Results {
		resultByID[res.ID] = res
	}

	indexByFile := map[string]int{}
	var files []TestReport
	for _, d := range r.Tests {
		at, seen := indexByFile[d.File]
		if !seen {
			at = len(files)
			indexByFile[d.File] = at
			files = append(files, TestReport{})
		}
		files[at].Tests = append(files[at].Tests, d)
		if res, hasRes := resultByID[d.ID]; hasRes {
			files[at].Results = append(files[at].Results, res)
		}
	}
	return files
}

func jsonLen(v any) int {
	b, _ := json.Marshal(v)
	return len(b)
}
