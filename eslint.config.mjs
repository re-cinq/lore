import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import stylistic from "@stylistic/eslint-plugin";
import markdown from "@eslint/markdown";
import css from "@eslint/css";
import importX from "eslint-plugin-import-x";
import reLint from "@re-cinq/eslint-plugin-re-lint";
import { MAX_EXPECTS_BASELINE } from "./eslint.baseline.max-expects.mjs";
import { NO_STRANDED_DOC_COMMENT_BASELINE } from "./eslint.baseline.no-stranded-doc-comment.mjs";
import noStrandedDocComment from "./scripts/eslint-rules/no-stranded-doc-comment.mjs";
import noMisplacedSpecLinks from "./scripts/eslint-rules/no-misplaced-spec-links.mjs";
import noDuplicateFrLabels from "./scripts/eslint-rules/no-duplicate-fr-labels.mjs";

/**
 * Repo-wide ESLint (flat config). One common linter across every package plus the
 * published `@re-cinq/eslint-plugin-re-lint` house rules (key `re-lint`). Type-aware via projectService so
 * typed rules run against each package's own tsconfig (there is no shared base).
 */
const lorePlugin = {
  rules: {
    "no-stranded-doc-comment": noStrandedDocComment,
    "no-misplaced-spec-links": noMisplacedSpecLinks,
    "no-duplicate-fr-labels": noDuplicateFrLabels,
  },
};

const ENFORCE_MODULE = {
  specifier: "@re-cinq/lore-shared/lib/enforce.js",
  sourceDir: "libs/shared/src",
};
const FIRST_PARTY = { firstPartyScopes: ["@re-cinq"] };

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      // routes/dist is SOURCE (the /dist download endpoint), not build output
      "!apps/lore-api/src/api/routes/dist/**",
      "**/.next/**",
      // Astro's generated types for the documentation site (website/).
      "**/.astro/**",
      "**/node_modules/**",
      // A git worktree is a SECOND checkout of this repo living inside it
      // (gitignored, .gitignore:48). Linting it re-reports every finding in the
      // tree under a path that is not source — 6k duplicate errors, and a
      // spec-link check that resolves its corpus against the wrong root.
      "**/.claude/worktrees/**",
      "**/coverage/**",
      "**/.lore-pgdata/**",
      "**/.lore-dgraphdata/**",
      "apps/lore-code-trace/**",
      // Deliberately-wrong fixtures; scripts/check-eslint-canaries.sh lints them
      // with --no-ignore and FAILS if the rules stop reporting them.
      "tools/eslint-canaries/**",
      "**/__tests__/fixtures/**",
      "**/next-env.d.ts",
      // Generated from apps/lore-api/openapi.json by openapi-typescript — its
      // output does not follow the repo's stylistic rules and must not be edited.
      "apps/web-ui/src/lib/api/schema.d.ts",
      "apps/mcp-server/src/transport/api/schema.d.ts",
      // The SDK's contract, cut from the same document by libs/sdk/scripts/gen-contract.ts.
      "libs/sdk/src/generated/**",
    ],
  },

  // Type-aware TypeScript across all first-party packages.
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.node },
    },
    plugins: { "re-lint": reLint, "import-x": importX },
    settings: {
      "import-x/resolver": {
        typescript: { alwaysTryTypes: true },
      },
      // Without this the plugin cannot parse a .ts dependency, so it sees no
      // imports in it and reports no cycles — a silent pass, not a clean one.
      "import-x/parsers": {
        "@typescript-eslint/parser": [".ts", ".tsx", ".mts", ".cts"],
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "re-lint/prefer-enforce-true": [
        "error",
        { enforceModule: ENFORCE_MODULE },
      ],
      "re-lint/no-catch-as-control-flow": "error",
      "re-lint/no-forwarding-class": "error",
      "re-lint/require-colocated-tests": "error",
      "re-lint/max-boolean-operators": ["error", { max: 2 }],
      "re-lint/require-spec-link": "error",
      // Repo-WIDE on purpose. A table restated in a port, an adapter or a route
      // is the same defect as one restated in a view, and scoping this to
      // web-ui would guard the tier least likely to reach a database. Error
      // since 2026-09-04: the 70-copy queue was decided one type at a time
      // (model it, derive it, or keep a genuine projection). Where a shape is
      // a THIRD PARTY's — GitHub's, an MCP tool's arg names, an on-disk config
      // — it keeps an inline disable naming whose shape it is, because the
      // rule cannot tell those from a transcribed column. See #1418 and #1421.
      "re-lint/no-row-types-outside-models": [
        "error",
        { modelsDir: "libs/shared/src/models", exemptNames: ["PipelineTask"] },
      ],
      // error since 2026-09-04. The 22-suite queue split exactly as the first
      // draft of this note guessed: 16 suites whose subject is an artifact
      // rather than a module (boundaries, migrations, CSS tokens) now pass
      // honestly, because reading the file IS loading the subject; the other 6
      // were real copies and now import the thing they test. One had drifted —
      // a Slack HMAC helper whose parameter order was reversed.
      "re-lint/test-imports-its-subject": ["error", FIRST_PARTY],
      // error from day one: the rollout sweep fixed all 195 pre-existing sites
      // (guard clauses, two-ifs splits, wrapped-tail flips) in the same branch
      // that introduced the rule, so there is no triage queue to stay yellow for.
      "re-lint/prefer-early-return": "error",
      "re-lint/require-fetch-timeout": "error",
      // error from day one, mirroring the `prefer-early-return` rollout: the
      // introduction sweep fixed every pre-existing site (204 nested ifs, 109
      // nested loops, 41 nested ternaries) in the same branch, so there is no
      // triage queue to stay yellow for. `max-nested-callbacks` was already at
      // zero when it arrived.
      "re-lint/no-nested-if": "error",
      "re-lint/no-nested-loop": "error",
      "no-nested-ternary": "error",
      "max-nested-callbacks": ["error", { max: 3 }],
      // The craftsmanship triage queues. Each is a warn because every site is
      // a decision (compress or delete prose; extract, split, rename; regroup
      // a signature into a typed options interface), not a codemod, and
      // turning them red would block unrelated work. Promotion condition for
      // all five: error when the queue hits zero. Queue sizes at introduction
      // (2026-09-03, after the nesting sweep): max-comment-lines 5644,
      // max-lines-per-function 1334, complexity 582, no-vague-names 291,
      // max-params 81. max-comment-lines, max-params and complexity reached
      // zero on 2026-09-04, followed by no-vague-names and
      // no-row-types-outside-models, and all are errors; max-lines-per-function
      // is ratcheted to 100 the same day. `max-lines` below was added after the
      // others closed and reached zero on 2026-09-04; no queue is open now.
      "max-params": ["error", { max: 4 }],
      "re-lint/max-comment-lines": ["error", { max: 1 }],
      "re-lint/no-vague-names": "error",
      // 20 everywhere, no override: the RATCHET that took 100 → 50 → 30 → 20
      // closed on 2026-09-09, the last 1,486 functions with it. Each step ran
      // per package — a package left the draining override in the same PR that
      // emptied its queue, so no bound was ever unenforced — and the override
      // block is gone because nothing is left in it. A rule carries ONE
      // severity, so nothing under the bound is reported; to see what a lower
      // target would cost, set `max` here and run eslint, then put it back.
      // Inline disables carry the reason they are not split (an iterative graph
      // walk, a d3 canvas renderer, a test harness whose closures share state,
      // and a composition root).
      "max-lines-per-function": [
        "error",
        { max: 20, skipBlankLines: true, skipComments: true },
      ],
      complexity: ["error", 6],
      // A module that needs 300 lines to state its job is usually holding more
      // than one. Counting matches max-lines-per-function so the two agree, and
      // tests are exempt below. Queue of 75 drained on 2026-09-04, so this is
      // an error. A budget can say a file is too big but not where its seam
      // belongs, so each split was a named job, never a cut at line 300.
      "max-lines": [
        "error",
        { max: 300, skipBlankLines: true, skipComments: true },
      ],
      // Three queues opened 2026-09-04 against the failure modes a generated
      // patch has that a hand-written one does not. Each starts at `warn` and
      // is promoted at zero, like the queues above. Sizes at introduction:
      // no-unnecessary-condition 307, no-cycle 54, no-reexport-only-module 10.
      //
      // A condition the types say can never fire. Needs type info, so it is off
      // wherever projectService is (tests, scripts). Queue of 307 drained on
      // 2026-09-05, so this is an error — but read the site before deleting a
      // guard, because the third possibility is that the TYPE is wrong. Roughly
      // half the queue was that: a cast dropping `| null` off a nullable
      // column, an interface claiming fields its own Zod schema marks optional,
      // octokit typing a user non-null that GitHub nulls for deleted accounts,
      // and — because `noUncheckedIndexedAccess` is off repo-wide — every
      // `arr[i]` guard. Those were fixed at the declaration, or kept under a
      // disable naming why. A guard around a `let` a callback mutates is also
      // real: TS narrows it back to its initial value and cannot see the write.
      "@typescript-eslint/no-unnecessary-condition": "error",
      // Splitting a file is how an import cycle gets made, and `max-lines`
      // above now forces splitting, so this guards a risk the repo just took
      // on. Cycles resolve at runtime often enough to pass tests and fail in
      // one import order. The `import-x/parsers` setting above is load-bearing:
      // without it this rule reports zero on a repo that had 54. Queue drained
      // on 2026-09-05, so this is an error; 51 of the 54 were the split shape
      // (parent re-exports the extracted sibling, sibling imports its constants
      // back) and were fixed by lifting what both need into a third module.
      // Type-only edges are not counted, which is right — `import type` erases,
      // so it makes no runtime edge, and tsc stops anyone laundering a real
      // value import through it.
      "import-x/no-cycle": ["error", { maxDepth: Infinity }],
      // The other half of that bargain: a size budget can be met by moving
      // every body out and leaving the exports, which satisfies the rule
      // without deciding the module was the wrong shape. Queue of 10 drained on
      // 2026-09-05, so this is an error. Two were dead (nothing imported them),
      // five were back-compat shims whose callers now name the real module, and
      // `index-*.ts` joined the exemption — a barrel that outgrows `max-lines`
      // continues under a second filename and is still the public surface. One
      // carries an inline disable: a folder surface reached by `await import()`.
      "re-lint/no-reexport-only-module": "error",
      // The layering lives in layers.yaml at the repo root, where it can be
      // read as a statement of the architecture rather than inferred from
      // imports. Only packages named there are checked, so it arrives one
      // package at a time; six are described as of 2026-09-05 and the queue
      // each opened is drained, so this is an error. Adding a package is
      // therefore a real piece of work, not a config line: state the layering
      // the package is MEANT to have, then move the code that disagrees.
      // Two sites carry an inline disable naming why they stand.
      "re-lint/no-cross-layer-import": ["error", FIRST_PARTY],
      // The Clean Code rules that arrived with the re-lint package on
      // 2026-09-08. Each is a warn until its queue drains, then an error in
      // the PR that empties it, like every queue above. Sizes at introduction
      // are recorded in the cutover PR.
      // Error since 2026-09-09, drained across #1915, #1921 and this PR. The
      // rule needed three fixes of its own first: an assertion's boolean, a
      // stored value like useState(false), and a mock stub's answer are none
      // of them a behaviour the callee selects.
      "re-lint/no-flag-params": "error",
      // Error since 2026-09-08: the queue was one comment — a SQL fragment
      // quoted in an in-memory double — and it is reworded as prose.
      "re-lint/no-commented-out-code": "error",
      // Error since 2026-09-08: all 12 sites were a guard's trailing comment,
      // which now sits above the guard it explains rather than after its brace.
      // One of the 12 is in a .mjs script this block's files glob does not
      // reach; it is fixed for consistency, not because the rule saw it.
      "re-lint/no-closing-brace-comments": "error",
      // Error since 2026-09-08: the predicates state the positive case and
      // negate at the use site, the empty-state components are named Empty*,
      // and the 404 views name what is missing. One inline disable stands, on
      // the OpenAPI response key whose name is part of the published contract.
      "re-lint/no-negative-names": "error",
      // Error since 2026-09-08: all five sites became lookup tables keyed by
      // the tag, which a mapped type still checks for exhaustiveness.
      "re-lint/prefer-polymorphism": "error",
      // Error since 2026-09-08, drained package by package (#1875, #1876,
      // #1878, #1881, #1885). Naming the collaborator turned into real
      // dependency narrowing — a helper that took a whole GitHub client now
      // takes the one sub-API it calls — and the payload readers removed
      // duplication rather than just satisfying the rule. Off in tests below,
      // where an assertion reaching into captured data is navigation.
      "re-lint/max-member-chain": "error",
      // A file reads downward: the caller first, the helpers it calls below it.
      // Error everywhere since 2026-09-10 — the baseline drained to zero.
      "re-lint/callee-below-caller": "error",
      // Error since 2026-09-08: 20 declarations moved down to their first use.
      // The other 19 carry an inline disable, because moving them would change
      // what they capture (a spy installed before the call it records, a clock
      // read before the work it times, a cwd saved before a stub replaces it)
      // or would split a group whose order is the point.
      "re-lint/declare-near-use": "error",
      // Error since 2026-09-08: the in-memory doubles now expose their
      // collections readonly, which also stops a captured reference from
      // desyncing when one is pruned. Off in tests, below.
      "re-lint/no-hybrid-class": "error",
    },
  },

  // Rules that used to gate themselves on the web-ui path now take the scope
  // from here. `prefer-enforce-true` stays off in web-ui, where a thrown
  // precondition has no hapi bouncer to land in.
  {
    files: ["apps/web-ui/src/**/*.{ts,tsx}"],
    rules: {
      "re-lint/prefer-enforce-true": "off",
      "re-lint/no-prop-mutation": "error",
      "re-lint/no-inline-styles": "error",
      "re-lint/default-export-matches-filename": "error",
      "re-lint/no-io-in-view": [
        "error",
        { dataModules: ["@/lib/db", "@/lib/github"] },
      ],
    },
  },

  // web-ui only, two guards against the hand-rolled action-button duplication
  // this repo kept reinventing — ONE block, since a second `no-restricted-
  // syntax` block on the same `files` glob would silently REPLACE this rule's
  // value instead of adding to it (flat config merges same-key rule options
  // per block, not across blocks; a first attempt at this split the two
  // selectors into separate blocks and the second one went live with the
  // first one dead, caught only because a later migration re-tripped the
  // "already fixed" file). Both start at error with the introducing branch's
  // backlog already drained; every exemption is an inline eslint-disable at
  // the site, not a path in `ignores`, for the same reason — a block-level
  // `ignores` here would exempt a file from BOTH selectors even when only one
  // applies to it.
  //
  // 1. An action button's pending state is PendingActionButton's job (action/
  // text/pendingText, or ConfirmedActionButton for a confirm-first flow), not
  // a bespoke useTransition next to a `disabled={pending}` button. Migrated:
  // RunStationButton, RerunNodeButton, PauseClusterButton, ImplementationLoop
  // View's LoopHeader, OnboardingBanner's OnboardButton, RestartClusterButton,
  // FixIngestButton, ConfirmDialog's ConfirmButton,
  // ConfirmedActionButton's AskButton. `useRefreshingAction.ts` (Confirmed
  // ActionButton's shared hook) plainly no longer needs useTransition either,
  // once `run` just returns the promise directly. The one legitimate holder
  // left is SearchForm's router.push transition (not an HTTP action), which
  // carries its own inline disable.
  //
  // 2. A `<button type="submit">` with no `disabled` at all gives a double-
  // click nothing to stop it and the person no sign the request is in flight
  // — one form (RegenerateTokenForm) was even destructive. `SubmitButton`
  // (components/SubmitButton.tsx, useFormStatus-backed) is the fix; its own
  // `<button type="submit" disabled={busy || disabled}>` always carries
  // `disabled`, so it never matches this selector itself, and neither does a
  // button that already wires its own (SearchForm's transition-backed submit,
  // ConfirmDialog's, PendingActionButton's) — this only flags the *absence*
  // of pending wiring, not the mechanism. Two kinds of native full-page
  // submit (no client JS state to show either way, browser navigation
  // carries its own pending affordance) carry an inline disable at the site:
  // a plain `method="get"` filter/search form (AuditView, EpisodesView,
  // SearchView) and a plain `action="/api/..."` POST that reloads the whole
  // page on completion (TriggerReviewButton, CancelTaskButton, TaskSummary
  // Card's RunNowAction).
  {
    files: ["apps/web-ui/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='useTransition']",
          message:
            "Don't hand-roll useTransition for a pending/disabled button — use PendingActionButton (action/text/pendingText) or ConfirmedActionButton (confirm-first) from @/components instead. If this truly isn't an action button, add an inline eslint-disable naming why.",
        },
        {
          selector:
            "JSXOpeningElement[name.name='button']:has(JSXAttribute[name.name='type'] > Literal[value='submit']):not(:has(JSXAttribute[name.name='disabled']))",
          message:
            'A submit button needs pending/disabled feedback so a double-click can\'t double-submit — use <SubmitButton> from @/components/SubmitButton instead of a bare <button type="submit">.',
        },
      ],
    },
  },

  // The stations service reaches infrastructure through the shared port
  // adapters, never the vendor SDK directly.
  {
    files: ["apps/stations/src/**/*.ts"],
    rules: {
      "re-lint/no-forbidden-imports": [
        "error",
        {
          forbidden: [
            {
              specifier: "@google-cloud/storage",
              message:
                "The stations service reaches infrastructure through @re-cinq/lore-shared port adapters, not @google-cloud/storage directly.",
            },
          ],
        },
      ],
    },
  },

  {
    files: ["**/*-memory.ts"],
    rules: { "re-lint/no-row-types-outside-models": "off" },
  },

  // Duplicated blocks, found by jscpd over the same roots `npm run dup` scans.
  // Every clone is reported on both sides with its full range. Warn until the
  // queue drains.
  {
    files: ["{apps,libs}/*/src/**/*.{ts,tsx}"],
    rules: {
      "re-lint/no-duplicate-code": [
        "error",
        {
          roots: ["apps", "libs"],
          formats: ["typescript", "tsx"],
          minTokens: 50,
          ignore: [
            "**/dist/**",
            "**/.next/**",
            "**/node_modules/**",
            "**/schema.d.ts",
            "**/fixtures/**",
            // web-ui builds in isolation and is not an npm workspace, so it
            // cannot import @re-cinq/lore-shared; these files are deliberate
            // hand mirrors, each named as one in its own header and held to
            // its source by a *.parity.test.ts or a drift-check script. That
            // guard compares behaviour or bytes, which is strictly stronger
            // than token similarity, so reporting them here only buries the
            // duplication that is nobody's decision.
            "apps/web-ui/src/lib/agents-mirror.ts",
            "apps/web-ui/src/lib/github.ts",
            "apps/web-ui/src/lib/ingest-workflow.ts",
            "apps/web-ui/src/lib/octokit-retry-policy.ts",
            "apps/web-ui/src/lib/references.ts",
            "apps/web-ui/src/lib/run-graph.ts",
            "apps/web-ui/src/lib/spec-graph.ts",
            "apps/web-ui/src/lib/spec-status.ts",
            "apps/web-ui/src/lib/trace-impact-workflow.ts",
            "apps/web-ui/src/lib/trace-types.ts",
            "apps/web-ui/src/app/repos/**/assembled/trace-types.ts",
          ],
        },
      ],
    },
  },

  // An HTTP refusal is a precondition, so it goes through the same bouncer as
  // every other guard. Scoped to the hapi server — the rule rewrites to
  // `apiError`, and the server owns its own copy of that helper (shared cannot
  // hold it without dragging @hapi/boom into the lean MCP adapter, ADR-032).
  {
    files: ["apps/lore-api/src/**/*.ts"],
    rules: {
      "re-lint/prefer-api-error": [
        "error",
        {
          enforceModule: ENFORCE_MODULE,
          errorModules: [
            { root: "apps/lore-api/src", path: "server/api-error.js" },
          ],
        },
      ],
    },
  },

  // SVG transforms and measured iframe heights are computed per render — there is
  // no class that can express them, so these turn the style rule off by path
  // rather than accumulating inline disables. Next.js `icon.tsx` metadata routes
  // are the same situation: `next/og`'s `ImageResponse` renders through Satori,
  // which only accepts inline style objects — there is no stylesheet it can read.
  {
    files: [
      "apps/web-ui/src/app/repos/**/graph/**",
      "apps/web-ui/src/app/repos/**/plans/**/MermaidCanvas.tsx",
      "apps/web-ui/src/app/**/icon.tsx",
    ],
    rules: { "re-lint/no-inline-styles": "off" },
  },

  // Reserved Next filenames outside the features vertical still declare their
  // component inline (57 of them). The convention lands vertical by vertical:
  // delete a path from `ignores` as each one converts, and delete this whole
  // block when the list is empty. Non-reserved files are already at zero
  // violations, so that half is enforced everywhere from day one.
  {
    files: [
      "apps/web-ui/src/app/**/{page,layout,error,loading,template,not-found,global-error,default}.tsx",
    ],
    ignores: ["apps/web-ui/src/app/repos/**/features/**"],
    rules: {
      "re-lint/default-export-matches-filename": ["error", { reserved: "off" }],
    },
  },

  // House style everywhere (JS + TS, incl. scripts/.mjs and tests): mandatory
  // braces + blank-line padding. Rules-only so it layers onto each file's parser
  // without touching the type-aware setup above.
  {
    files: ["**/*.{ts,tsx,mts,cts,mjs,cjs,js}"],
    plugins: { "@stylistic": stylistic },
    rules: {
      curly: ["error", "all"],
      "@stylistic/padding-line-between-statements": [
        "error",
        { blankLine: "always", prev: "*", next: "return" },
        { blankLine: "always", prev: "import", next: "*" },
        { blankLine: "any", prev: "import", next: "import" },
        { blankLine: "always", prev: ["const", "let", "var"], next: "*" },
        {
          blankLine: "any",
          prev: ["const", "let", "var"],
          next: ["const", "let", "var"],
        },
        {
          blankLine: "always",
          prev: "*",
          next: ["if", "for", "while", "switch", "try", "do"],
        },
      ],
    },
  },

  // web-ui: Next 15 / React 19, browser + node globals, react-hooks correctness rules.
  //
  // `no-sql-in-web-ui` is an ERROR now that the last of the 143 queries has moved
  // behind lore-api. It shipped as a warning while the debt existed, so it marked
  // every site without red-lighting a repo that could not be fixed in one change;
  // that condition is gone, and a warning in a pile of thousands is a wish rather
  // than a fence. `pg` is no longer a web-ui dependency either, so a new query
  // would have to reintroduce the driver to run at all — this rule is what says
  // so at review time instead of at deploy time.
  {
    files: ["apps/web-ui/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/set-state-in-effect": "error",
      "re-lint/no-sql-in-web-ui": "error",
      // Warns while the five buttons it finds are undrained: a second click on a
      // button whose request is still in flight starts that request again, and
      // nothing on screen says the first one is running. Promote to error once
      // those five own their pending state.
      "re-lint/no-unguarded-async-button": "warn",
      "re-lint/no-credential-env": "error",
    },
  },

  // The one web-ui module that owns a credential: the GitHub App private key.
  {
    files: ["apps/web-ui/src/lib/github-client.ts"],
    rules: { "re-lint/no-credential-env": "off" },
  },

  // Tooling/config TS not covered by any package tsconfig (root config, scripts,
  // vitest config + setup): lint syntactically, no type info.
  {
    files: [
      "scripts/**/*.ts",
      "**/*.config.{ts,mts}",
      "**/vitest.setup.ts",
      "eslint.config.mjs",
    ],
    languageOptions: {
      parserOptions: { projectService: false, project: false },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
    },
  },

  // The `npm start` launcher (scripts/dev, run by tsx). It is dev tooling made of
  // process, terminal and table code, not a package with spec statements, so the
  // per-function budgets and the spec-link requirement do not describe it.
  {
    files: ["scripts/dev/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { projectService: false, project: false },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
      "max-lines-per-function": "off",
      "max-params": "off",
      complexity: "off",
      "re-lint/prefer-polymorphism": "off",
      "re-lint/no-flag-params": "off",
      "re-lint/callee-below-caller": "off",
      "re-lint/require-spec-link": "off",
    },
  },

  // Tests run syntactically (some live outside their package's tsconfig, e.g.
  // lore-station excludes *.test.ts) and may lean on `any` for doubles. Keep the
  // custom + syntactic rules on; drop the type-aware ones.
  {
    files: ["**/*.test.{ts,tsx}"],
    languageOptions: {
      parserOptions: { projectService: false, project: false },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
      // Zero comments in tests: the test NAME carries the meaning. Queue hit
      // zero on 2026-09-04, so this is an error.
      "re-lint/max-comment-lines": ["error", { max: 0 }],
      // An assertion reaching into data the test itself captured
      // (`expect(calls[0].init.headers)`) is navigation, not the reach-through
      // between collaborators the rule is about. 1023 of 1356 findings were
      // this; leaving them in would bury the 332 that are real.
      "re-lint/max-member-chain": "off",
      // A test states its arrangement in full so it can be read on its own,
      // so a small arrange-act-assert shape recurring is the style working,
      // not a defect. The repo also anchors spec statements at individual
      // test lines: 1420 of the rule's 1422 test findings sit in files a
      // spec links by line, and the fix jscpd asks for — one table-driven
      // test instead of twenty — would delete the very call sites those
      // links point at. Duplication that matters between tests is a shared
      // fixture, which is a judgement the author makes, not a token count.
      "re-lint/no-duplicate-code": "off",
      // A recording double IS half data and half behaviour: the code under
      // test writes the field and the test reads it. That is the point.
      "re-lint/no-hybrid-class": "off",
      // Three, not one: across 2949 findings the median test asserted two
      // things and p90 was four, so one was the rule being wrong rather than
      // the tests. A returned value and the side effect it caused are two
      // assertions about one behaviour. Error everywhere except the files
      // listed in eslint.baseline.max-expects.mjs, which predate the rule.
      "re-lint/max-expects": ["error", { max: 3 }],
      // Error since 2026-09-08: a test that reads the wall clock is one the
      // calendar can fail. Filler timestamps are fixed literals now, and the
      // tests that measure an age pin the clock with fake timers over Date
      // only, so setTimeout and promises stay real.
      "re-lint/no-nondeterministic-tests": "error",
      // re-lint 1.15.0's test rules, warnings until each queue is drained.
      // An assertion of shape (toHaveLength, toBeDefined, .length) passes with
      // the wrong value; a refusal asserted as "not 200" passes for a crash; a
      // guard mocked to say yes and never no hides a route that stops asking
      // it; a fetch stub that never fails hides a reader that fails soft.
      "re-lint/no-weak-assertion": "warn",
      "re-lint/no-vague-refusal-assertion": "warn",
      "re-lint/no-stub-answers-everything": "warn",
      "re-lint/no-guard-mock-always-allows": [
        "warn",
        {
          guards: [
            { module: "@/lib/user-repo-access" },
            { module: "./user-repo-access" },
          ],
        },
      ],
      // A describe callback is one function holding every test, so per-function
      // line/callback budgets are meaningless here. Per-it bodies stay covered
      // by complexity and the nesting rules.
      "max-lines-per-function": "off",
      "max-nested-callbacks": "off",
      // A suite grows a case at a time and its length is the count of things
      // checked, not a module doing too much. Splitting one scatters assertions
      // about one subject across files for no reading gain.
      "max-lines": "off",
    },
  },
  // No test of the repository gives itself more than 10 seconds
  // (specs/testing-standards, Speed): a test that needs more sits in a real
  // wait, as the stations suite did for 739 s, and the wait is what goes.
  {
    files: ["**/*.test.{ts,tsx,mjs}"],
    plugins: { "re-lint": reLint },
    rules: { "re-lint/no-test-timeout-override": ["error", { max: 10_000 }] },
  },
  // A unit test gets vitest's 5 seconds and does not raise its own limit.
  {
    files: ["apps/{stations,lore-api,mcp-server}/src/**/*.test.ts"],
    ignores: ["apps/lore-api/src/integration-tests/**"],
    rules: { "re-lint/no-test-timeout-override": ["error", { max: 5_000 }] },
  },
  // The stations entry checks the environment before it loads the program: a
  // static import here is loaded before the check and makes a refused start,
  // and the test of one, pay for the whole service.
  {
    files: ["apps/stations/src/index.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex:
                "^(?!\\./outbound/boot-env\\.js$|@re-cinq/lore-shared/lib/process-entry\\.js$)",
              message:
                "The stations entry imports only the boot check and the entry helper; the program is loaded by import() after the check, in start-stations.ts.",
            },
          ],
        },
      ],
    },
  },
  // Writing 100,000 paragraphs into a live plan is 9 s of real work.
  {
    files: ["apps/lore-api/src/integration-tests/plan-routes.test.ts"],
    rules: { "re-lint/no-test-timeout-override": ["error", { max: 30_000 }] },
  },

  // Spec/ADR markdown — the statement-side of spec-test coverage. Every testable
  // statement should carry an inline ([validated by](test.ts#Lline)) link; a gap
  // warns. A rejected spec / superseded ADR is skipped. Every doc must also open
  // with a lead paragraph (before the first ## section) so the web-UI spec/ADR
  // cards render a description — a gap errors. Every doc must further declare a
  // parseable lifecycle status matching its test-link coverage (no links → Draft,
  // some → In Progress, all → Shipped) so the status pill and the org backlog
  // cannot outrun what the tests actually validate — a mismatch errors. Scoped to
  // spec.md + ADR bodies — not the exploratory plan.md/tasks.md/research.md
  // siblings. First markdown-language block in the repo.
  // `no-ungrounded-spec-name` warns, not errors: every code path in a spec is
  // written as inline code so `no-dead-md-links` cannot see it, which is how a
  // spec came to name three files deleted two days earlier (#2550). The corpus
  // predates the rule, so its findings are a queue to drain, not a gate yet.
  // The canary spec is covered too; `tools/eslint-canaries/**` is ignored
  // repo-wide and reached only by scripts/check-eslint-canaries.sh --no-ignore.
  {
    files: [
      "specs/**/spec.md",
      "adrs/**/*.md",
      "tools/eslint-canaries/**/spec.md",
    ],
    language: "markdown/gfm",
    plugins: { markdown, "re-lint": reLint },
    rules: {
      "re-lint/require-statement-links": "warn",
      "re-lint/require-intro-paragraph": "error",
      // A link counts only when its file resolves, and the rule resolves it from the working directory by default: run from inside tools/eslint-canaries it saw no test file, found no evidence, and went quiet (#2655). The config's own folder is the repo root whatever the working directory is.
      "re-lint/require-status-matches-coverage": [
        "error",
        { specsRoot: import.meta.dirname },
      ],
      "re-lint/no-ungrounded-spec-name": "warn",
    },
  },
  // A `([validated by @hash](test.ts#Lnn))` link names its line by content: the
  // hash follows the line when the file moves around it. `eslint --fix` (so
  // `npm run format` and the CI `format` job) adds a missing hash and repoints a
  // link, but only on spec lines the branch wrote: the rest is repointed after the
  // merge by the `spec-link-upkeep` workflow, in a pull request of its own. So a
  // stale anchor is a warning; only a link nothing can repoint fails the branch.
  // Wider than the block above: tasks.md and plan siblings carry links too.
  {
    files: ["specs/**/*.md", "adrs/**/*.md", ".specify/spec.md"],
    language: "markdown/gfm",
    plugins: { markdown, "re-lint": reLint },
    rules: {
      "re-lint/no-stale-spec-links": [
        "warn",
        { scope: "authored", reportUnhealable: false },
      ],
      "re-lint/no-rotten-spec-links": "error",
    },
  },
  // The two link mistakes the CI `spec-links` job fails a pull request for that
  // no rule above reports: a test link with text after it in its statement (it
  // validates nothing) and a `#Lnn` past the end of the cited file. Read with the
  // same parser lore-api answers that job with, so a local run and an editor see
  // them before the push. The globs are the doc kinds in `.lore/ingest.yml`.
  {
    files: ["specs/**/*.md", "adrs/**/*.md", ".specify/**/*.md"],
    language: "markdown/gfm",
    plugins: { markdown, lore: lorePlugin },
    rules: {
      "lore/no-misplaced-spec-links": [
        "error",
        { repoRoot: import.meta.dirname },
      ],
      // The Utopia mirror names a statement by its FR label, so two statements of one document with one label are told apart only by their order (specs/utopia-graph-mirror, Names). 14 labels repeat in the specs today, so this warns until they are relabelled.
      "lore/no-duplicate-fr-labels": "warn",
    },
  },
  // Every markdown link to a repo file, wherever docs live. `require-spec-link`
  // resolves the validated-by form from the TEST's side — whether each test is
  // linked — and nothing asks whether each link lands. A rename sweep rewrites a
  // dead link as faithfully as a live one, which is how two stale references
  // survived the tier migration. The queue is drained, so this errors: a link
  // that no longer lands is a defect, not a backlog item. The `.specify`
  // templates link `./spec.md` and `./plan.md` beside the spec they generate,
  // which do not exist next to the template, so they are left out.
  {
    files: [
      "specs/**/*.md",
      "adrs/**/*.md",
      ".specify/**/*.md",
      "docs/**/*.md",
      "runbooks/**/*.md",
      "apps/*/README.md",
      "libs/*/README.md",
      "CLAUDE.md",
    ],
    ignores: [".specify/templates/**"],
    language: "markdown/gfm",
    plugins: { markdown, "re-lint": reLint },
    rules: { "re-lint/no-dead-md-links": "error" },
  },

  // Stylesheets draw every color, spacing, type, radius, shadow and z-index
  // value from the theme.css tokens, so a theme overrides one variable instead
  // of chasing literals. `tolerant` lets the CSS parser read SCSS nesting; a
  // 1px hairline is a border width, not a spacing decision.
  {
    files: ["apps/web-ui/src/**/*.{css,scss}"],
    language: "css/css",
    languageOptions: { tolerant: true },
    plugins: { css, "re-lint": reLint },
    rules: { "re-lint/prefer-design-tokens": ["error", { allow: ["1px"] }] },
  },

  // The pre-existing half of the max-expects queue: still reported, so the
  // list is visible and shrinking, but not red while nobody has cleaned it.
  {
    files: MAX_EXPECTS_BASELINE,
    rules: { "re-lint/max-expects": ["warn", { max: 3 }] },
  },

  // Catch doc comments stranded by function extraction: two adjacent /** */
  // blocks mean the first describes nothing. Error for new code; the baseline
  // below tracks sites that predate the rule as warn so they show up in the
  // queue without blocking unrelated work.
  //
  // No `files` filter: ESLint 10 resolves the files pattern relative to the
  // config file, so a fixture written to /tmp would compute a relative path
  // starting with `..` — which minimatch's `**` (dot:false) never matches.
  // Keeping this global ensures the rule fires even on out-of-tree files.
  {
    plugins: { lore: lorePlugin },
    rules: { "lore/no-stranded-doc-comment": "error" },
  },
  {
    files: NO_STRANDED_DOC_COMMENT_BASELINE,
    rules: { "lore/no-stranded-doc-comment": "warn" },
  },

  // A route, server action or MCP tool must have a test that refuses, and a
  // refusal test must show nothing was written. Warnings until the queue of
  // existing files is drained.
  {
    files: [
      "apps/web-ui/src/app/**/route.test.ts",
      "apps/web-ui/src/app/**/actions.test.ts",
      "apps/lore-api/src/transport/routes/**/*.test.ts",
      "apps/mcp-server/src/transport/tools/**/*.test.ts",
    ],
    rules: {
      "re-lint/require-refusal-test": "warn",
      "re-lint/refusal-asserts-no-side-effect": "warn",
    },
  },
);
