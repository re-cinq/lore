import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../../../app/build-server.js";
import { generationOf } from "../../../work/auth/person-access.js";
import { onSessionEnded } from "../../../work/auth/session-ended.js";
import { decryptTokenPair } from "../../../work/auth/token-cipher.js";
import { freshAccessToken } from "../../../work/auth/user-token-refresh.js";

const API_URL = "https://lore-api.example.com";
const UI_URL = "https://lore-ui.example.com";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const WEBHOOK_SECRET = "app-revocation-test-secret";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const BASE_NOW_MS = new Date("2026-11-23T12:00:00.000Z").getTime();
const REFRESH_TIMEOUT_MS = 10_000;
const REFRESH_MARK_DEADLINE_OFFSET_MS = REFRESH_TIMEOUT_MS + 60_000;
const INITIAL_ACCESS_TOKEN = "ghu_initial_session_access";
const INITIAL_REFRESH_TOKEN = "ghr_initial_session_refresh";
const BASE_SESSION_TOKEN_COLUMNS = new Set([
  "token_id",
  "encrypted_tokens",
  "access_token_expires_at",
  "refresh_token_expires_at",
  "created_at",
  "updated_at",
]);

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type RefreshHandler = (
  body: Record<string, string>,
) => Promise<Response> | Response;

interface ViewerIdentity {
  id: number;
  login: string;
  name: string;
}

interface PoolState {
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  generations: Map<number, number>;
  committedSessionTokenUpdates: number;
  lockedSessionReads: number;
}

interface LockOwner {
  txId: string;
  release: () => void;
  wait: Promise<void>;
}

interface TxHandle {
  txId: string;
  heldLocks: Set<string>;
  writes: Array<(state: PoolState) => void>;
  active: boolean;
  abandoned: boolean;
}

interface HarnessOptions {
  onRefresh: RefreshHandler;
  onBeforeApiTokenInsert?: () => Promise<void> | void;
  onAfterMarkCommit?: () => Promise<void> | void;
}

describe("Refreshing mark lifecycle and GitHub App authorization revocation (FR-393, FR-440, FR-441, FR-442, FR-397, FR-439, FR-228, FR-229, FR-018, FR-391, FR-435, FR-023, FR-339, FR-340, FR-341)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    configureEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("commits a refreshing mark with a deadline of set time plus request timeout plus one minute before sending the refresh request, and clears it in the transaction that stores the new pair", async () => {
    let updatesCommittedBeforeFetch = 0;
    let markDeadlinesDuringFetch: number[] = [];
    let refreshRound = 0;
    const harness = createHarness({
      onRefresh: () => {
        refreshRound += 1;

        if (refreshRound === 1) {
          updatesCommittedBeforeFetch =
            harness.state.committedSessionTokenUpdates;
          markDeadlinesDuringFetch = committedMarkDatesOf(
            harness.state.sessionTokens[0],
          );

          return tokenPairResponse("ghu_rotated_1", "ghr_rotated_1", 28800);
        }

        return tokenPairResponse("ghu_rotated_2", "ghr_rotated_2", 28800);
      },
    });
    const { sessionId } = await signIn(harness.server, harness.state);
    const firstToken = await freshAccessToken(harness.pool, sessionId);
    const markDatesAfterFirst = committedMarkDatesOf(
      harness.state.sessionTokens[0],
    );

    vi.setSystemTime(BASE_NOW_MS + 28_800_000 - 120_000);
    const secondToken = await freshAccessToken(harness.pool, sessionId);

    expect({
      updatesCommittedBeforeFetch,
      markDeadlinesDuringFetch,
      expectedDeadlineMs: BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS,
      firstToken,
      markDatesAfterFirst,
      storedPair: decryptTokenPair(
        String(harness.state.sessionTokens[0]?.encrypted_tokens ?? ""),
        ENCRYPTION_KEY,
      ),
      secondToken,
    }).toEqual({
      updatesCommittedBeforeFetch: 1,
      markDeadlinesDuringFetch: [BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS],
      expectedDeadlineMs: BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS,
      firstToken: "ghu_rotated_1",
      markDatesAfterFirst: [],
      storedPair: {
        accessToken: "ghu_rotated_2",
        expiresIn: 28800,
        refreshToken: "ghr_rotated_2",
        refreshTokenExpiresIn: 15897600,
      },
      secondToken: "ghu_rotated_2",
    });
  });

  it("waits without starting its own refresh when another refresh's mark is set and within its deadline, then ends the session and deletes stored tokens once the deadline passes", async () => {
    const endedAnnouncements: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      endedAnnouncements.push(id);
    });
    const refreshStarted = deferred();
    const harness = createHarness({
      onRefresh: () => {
        refreshStarted.resolve();

        return new Promise<Response>(() => {});
      },
    });

    try {
      const { sessionId, sessionToken } = await signIn(
        harness.server,
        harness.state,
      );

      void freshAccessToken(harness.pool, sessionId).catch(() => {});
      await refreshStarted.promise;
      harness.simulateProcessCrash();
      vi.setSystemTime(BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS - 500);
      const second = await probeWaitingRefresh(harness, sessionId);
      const meAfter = await harness.server.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${sessionToken}` },
      });

      expect({
        ...second,
        revoked: harness.state.apiTokens[0]?.revoked_at !== null,
        storedTokenRows: harness.state.sessionTokens.length,
        endedAnnouncements,
        meStatusAfter: meAfter.statusCode,
      }).toEqual({
        settledBeforeDeadline: false,
        refreshCallsBeforeDeadline: 1,
        refusedAfterDeadline: true,
        refreshCallsAfterDeadline: 1,
        revoked: true,
        storedTokenRows: 0,
        endedAnnouncements: [sessionId],
        meStatusAfter: 401,
      });
    } finally {
      unsubscribe();
    }
  });

  it("ends the session and deletes stored tokens in one transaction without calling GitHub when a request finds the refreshing mark past its deadline", async () => {
    const snapshots: Array<{
      id: string;
      revoked: boolean;
      storedTokenRows: number;
    }> = [];
    const refreshStarted = deferred();
    let callCount = 0;
    const harness = createHarness({
      onRefresh: () => {
        callCount += 1;

        if (callCount > 1) {
          return tokenPairResponse(
            "ghu_should_not_refresh",
            "ghr_should_not_refresh",
          );
        }
        refreshStarted.resolve();

        return new Promise<Response>(() => {});
      },
    });
    const unsubscribe = onSessionEnded((id) => {
      snapshots.push({
        id,
        revoked: harness.state.apiTokens[0]?.revoked_at !== null,
        storedTokenRows: harness.state.sessionTokens.length,
      });
    });

    try {
      const { sessionId, sessionToken } = await signIn(
        harness.server,
        harness.state,
      );

      void freshAccessToken(harness.pool, sessionId).catch(() => {});
      await refreshStarted.promise;
      harness.simulateProcessCrash();
      vi.setSystemTime(BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS + 1000);
      const refreshStatus = await statusOf(
        freshAccessToken(harness.pool, sessionId),
      );
      const meAfter = await harness.server.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${sessionToken}` },
      });

      expect({
        refused: refreshStatus === 401 || refreshStatus === 503,
        refreshCalls: harness.refreshTokensSent.length,
        snapshots,
        meStatusAfter: meAfter.statusCode,
      }).toEqual({
        refused: true,
        refreshCalls: 1,
        snapshots: [{ id: sessionId, revoked: true, storedTokenRows: 0 }],
        meStatusAfter: 401,
      });
    } finally {
      unsubscribe();
    }
  });

  it("clears the refreshing mark and keeps the session and stored tokens when a refresh request never left, so the next request retries the refresh", async () => {
    let canConnect = false;
    let markDeadlinesOnFirstAttempt: number[] = [];
    const harness = createHarness({
      onRefresh: () => {
        if (!canConnect) {
          markDeadlinesOnFirstAttempt = committedMarkDatesOf(
            harness.state.sessionTokens[0],
          );

          throw connectionRefusedError();
        }

        return tokenPairResponse("ghu_recovered_1", "ghr_recovered_1");
      },
    });
    const { sessionId } = await signIn(harness.server, harness.state);
    const firstAttemptStatus = await statusOf(
      freshAccessToken(harness.pool, sessionId),
    );
    const firstAttemptSnapshot = {
      markDeadlinesOnFirstAttempt,
      firstAttemptStatus,
      markDatesAfterNeverOpened: committedMarkDatesOf(
        harness.state.sessionTokens[0],
      ),
      revokedAfterFailure: harness.state.apiTokens[0]?.revoked_at !== null,
      storedRowsAfterFailure: harness.state.sessionTokens.length,
    };

    vi.setSystemTime(BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS + 5000);
    canConnect = true;
    const recoveredToken = await freshAccessToken(harness.pool, sessionId);

    expect({
      ...firstAttemptSnapshot,
      refreshCalls: harness.refreshTokensSent.length,
      recoveredToken,
    }).toEqual({
      markDeadlinesOnFirstAttempt: [
        BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS,
      ],
      firstAttemptStatus: 503,
      markDatesAfterNeverOpened: [],
      revokedAfterFailure: false,
      storedRowsAfterFailure: 1,
      refreshCalls: 2,
      recoveredToken: "ghu_recovered_1",
    });
  });

  it("takes the person's lock, adds one to their generation, deletes all stored tokens and ends every session of theirs in one transaction on a signed github_app_authorization revocation event", async () => {
    const snapshots: Array<{
      id: string;
      revoked: boolean;
      storedRowsForPerson: number;
    }> = [];
    const pauseRedeem = { armed: false };
    const redeemInsertStarted = deferred();
    const releaseRedeemInsert = deferred();
    const harness = createHarness({
      onRefresh: () => tokenPairResponse("ghu_unused", "ghr_unused"),
      onBeforeApiTokenInsert: async () => {
        if (!pauseRedeem.armed) {
          return;
        }
        pauseRedeem.armed = false;
        redeemInsertStarted.resolve();
        await releaseRedeemInsert.promise;
      },
    });
    const unsubscribe = onSessionEnded((id) => {
      snapshots.push({
        id,
        revoked:
          harness.state.apiTokens.find((row) => row.id === id)?.revoked_at !==
          null,
        storedRowsForPerson: countStoredTokensForPerson(harness.state, 4242),
      });
    });

    try {
      const race = await runRevocationPersonLockScenario(harness, {
        pauseRedeem,
        redeemInsertStarted: redeemInsertStarted.promise,
        releaseRedeemInsert: releaseRedeemInsert.resolve,
      });

      expect({
        ...race,
        announcedCount: snapshots.length,
        announcedAllClearedInSameTx:
          snapshots.length === 3 &&
          snapshots.every((s) => s.revoked && s.storedRowsForPerson === 0),
      }).toEqual({
        revocationSettledWhilePersonLocked: false,
        webhookStatus: 202,
        adaGenerationAfter: 1,
        adaSessionsEnded: 3,
        adaStoredTokensAfter: 0,
        preRevocationRedeemAfterStatus: 401,
        bobMeStatusAfter: 200,
        bobStoredTokensAfter: 1,
        announcedAllClearedInSameTx: true,
        announcedCount: 3,
      });
    } finally {
      unsubscribe();
    }
  });

  it("waits on the session token lock during a github_app_authorization revocation event while a refresh is in flight, deletes stored tokens and ends the session in one transaction, and refuses a waiting refresh without calling GitHub", async () => {
    const endedAnnouncements: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      endedAnnouncements.push(id);
    });
    const refreshStarted = deferred();
    const releaseRefresh = deferred();
    const harness = createHarness({
      onRefresh: async () => {
        refreshStarted.resolve();
        await releaseRefresh.promise;

        return tokenPairResponse("ghu_rotated_1", "ghr_rotated_1");
      },
    });

    try {
      const { sessionId, sessionToken } = await signIn(
        harness.server,
        harness.state,
      );
      const race = await runRevocationRefreshLockRace(
        harness,
        { sessionId, githubId: 4242 },
        {
          refreshStarted: refreshStarted.promise,
          releaseRefresh: releaseRefresh.resolve,
        },
      );
      const meAfter = await harness.server.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${sessionToken}` },
      });

      expect({
        ...race,
        revoked: harness.state.apiTokens[0]?.revoked_at !== null,
        storedTokenRows: harness.state.sessionTokens.length,
        endedAnnouncements,
        generation: await generationOf(harness.pool, 4242),
      }).toEqual({
        revocationSettledWhileRefreshLocked: false,
        webhookStatus: 202,
        revoked: true,
        storedTokenRows: 0,
        endedAnnouncements: [sessionId],
        waitingRefreshStatus: 401,
        generation: 1,
      });
      expect(meAfter.statusCode).toBe(401);
      expect(harness.refreshTokensSent).toEqual([INITIAL_REFRESH_TOKEN]);
    } finally {
      unsubscribe();
    }
  });

  it("polls on a committed in-deadline refreshing mark without holding the row lock until the in-flight refresh clears the mark and stores a new pair, then returns the new access token without sending a refresh of its own", async () => {
    const markCommitted = deferred();
    const releaseMarkPause = deferred();
    let markPauses = 0;
    const harness = createHarness({
      onRefresh: () => tokenPairResponse("ghu_rotated_1", "ghr_rotated_1"),
      onAfterMarkCommit: async () => {
        markPauses += 1;

        if (markPauses === 1) {
          markCommitted.resolve();
          await releaseMarkPause.promise;
        }
      },
    });
    const { sessionId } = await signIn(harness.server, harness.state);
    const outcome = await runMarkClearedWaitScenario(harness, sessionId, {
      markCommitted: markCommitted.promise,
      releaseMarkPause: releaseMarkPause.resolve,
    });

    expect({
      ...outcome,
      refreshTokensSent: harness.refreshTokensSent,
      marksRemaining: committedMarkDatesOf(harness.state.sessionTokens[0]),
    }).toEqual({
      waiterSettledWhileMarked: false,
      polledWhileMarked: true,
      heldLocksWhileMarked: 0,
      refreshCallsWhileMarked: 0,
      firstToken: "ghu_rotated_1",
      waiterToken: "ghu_rotated_1",
      refreshTokensSent: [INITIAL_REFRESH_TOKEN],
      marksRemaining: [],
    });
  });

  it("waits on the user_session_tokens row lock for each of a person's concurrent sessions during a github_app_authorization revocation event, then deletes all stored tokens and ends every session in one transaction", async () => {
    const endedAnnouncements: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      endedAnnouncements.push(id);
    });
    let callIndex = 0;
    const firstStarted = deferred();
    const secondStarted = deferred();
    const releaseFirst = deferred();
    const releaseSecond = deferred();
    const harness = createHarness({
      onRefresh: async () => {
        callIndex += 1;

        if (callIndex === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;

          return tokenPairResponse("ghu_rotated_1", "ghr_rotated_1");
        }
        secondStarted.resolve();
        await releaseSecond.promise;

        return tokenPairResponse("ghu_rotated_2", "ghr_rotated_2");
      },
    });

    try {
      const sessionOne = await signIn(harness.server, harness.state);
      const sessionTwo = await signIn(harness.server, harness.state);
      const sortedIds = [sessionOne.sessionId, sessionTwo.sessionId].sort() as [
        string,
        string,
      ];
      const race = await runMultiSessionRevocationLockRace(harness, sortedIds, {
        firstStarted: firstStarted.promise,
        secondStarted: secondStarted.promise,
        releaseFirst: releaseFirst.resolve,
        releaseSecond: releaseSecond.resolve,
      });
      const afterStatuses = [
        await statusOf(freshAccessToken(harness.pool, sortedIds[0])),
        await statusOf(freshAccessToken(harness.pool, sortedIds[1])),
      ];

      expect({
        ...race,
        revokedCount: harness.state.apiTokens.filter(
          (row) => row.revoked_at !== null,
        ).length,
        storedTokenRows: harness.state.sessionTokens.length,
        endedAnnouncements: [...endedAnnouncements].sort(),
        afterStatuses,
        refreshCalls: harness.refreshTokensSent.length,
      }).toEqual({
        settledWhileFirstLocked: false,
        settledWhileSecondLocked: false,
        webhookStatus: 202,
        revokedCount: 2,
        storedTokenRows: 0,
        endedAnnouncements: sortedIds,
        afterStatuses: [401, 401],
        refreshCalls: 2,
      });
    } finally {
      unsubscribe();
    }
  });
});

async function runMarkClearedWaitScenario(
  harness: ReturnType<typeof createHarness>,
  sessionId: string,
  gates: { markCommitted: Promise<void>; releaseMarkPause: () => void },
) {
  const first = freshAccessToken(harness.pool, sessionId);

  await gates.markCommitted;
  const { waiting, snapshotWhileMarked } = await observeWaiterWhileMarked(
    harness,
    sessionId,
  );

  gates.releaseMarkPause();
  const [firstToken, waiterToken] = await Promise.all([first, waiting]);

  return {
    ...snapshotWhileMarked,
    firstToken,
    waiterToken,
  };
}

async function observeWaiterWhileMarked(
  harness: ReturnType<typeof createHarness>,
  sessionId: string,
) {
  let waiterSettled = false;
  const waiting = freshAccessToken(harness.pool, sessionId).then((token) => {
    waiterSettled = true;

    return token;
  });

  await delay(120);

  return {
    waiting,
    snapshotWhileMarked: {
      waiterSettledWhileMarked: waiterSettled,
      polledWhileMarked: harness.state.lockedSessionReads >= 3,
      heldLocksWhileMarked: harness.heldLockCount(),
      refreshCallsWhileMarked: harness.refreshTokensSent.length,
    },
  };
}

async function probeWaitingRefresh(
  harness: ReturnType<typeof createHarness>,
  sessionId: string,
) {
  let isSettled = false;
  const settled = deferred();
  const attempt = statusOf(freshAccessToken(harness.pool, sessionId)).then(
    (status) => {
      isSettled = true;
      settled.resolve();

      return status;
    },
  );

  await Promise.race([delay(100), settled.promise]);
  const settledBeforeDeadline = isSettled;
  const refreshCallsBeforeDeadline = harness.refreshTokensSent.length;

  vi.setSystemTime(BASE_NOW_MS + REFRESH_MARK_DEADLINE_OFFSET_MS + 1000);
  const finalStatus = await Promise.race([
    attempt,
    delay(3000).then(() => "timed-out"),
  ]);

  return {
    settledBeforeDeadline,
    refreshCallsBeforeDeadline,
    refusedAfterDeadline: finalStatus === 401 || finalStatus === 503,
    refreshCallsAfterDeadline: harness.refreshTokensSent.length,
  };
}

async function runRevocationPersonLockScenario(
  harness: ReturnType<typeof createHarness>,
  controls: {
    pauseRedeem: { armed: boolean };
    redeemInsertStarted: Promise<void>;
    releaseRedeemInsert: () => void;
  },
) {
  await signIn(harness.server, harness.state);
  await signIn(harness.server, harness.state);
  harness.setActiveViewer({ id: 9999, login: "bob", name: "Bob" });
  const bobSession = await signIn(harness.server, harness.state);
  const revocation = await executeLockedRevocation(harness, controls);
  const bobMe = await harness.server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${bobSession.sessionToken}` },
  });

  return {
    ...revocation,
    bobMeStatusAfter: bobMe.statusCode,
    bobStoredTokensAfter: countStoredTokensForPerson(harness.state, 9999),
  };
}

async function executeLockedRevocation(
  harness: ReturnType<typeof createHarness>,
  controls: {
    pauseRedeem: { armed: boolean };
    redeemInsertStarted: Promise<void>;
    releaseRedeemInsert: () => void;
  },
) {
  harness.setActiveViewer({ id: 4242, login: "ada", name: "Ada" });
  const { inFlightRedeem, preRevocationCode } = await startInFlightRedeem(
    harness,
    controls,
  );
  const webhookProbe = await sendRevocationWhileLocked(
    harness,
    4242,
    "ada-new",
  );

  controls.releaseRedeemInsert();
  await inFlightRedeem;
  const webhookResponse = await webhookProbe.promise;
  const lateRedeem = await harness.server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: preRevocationCode },
  });
  const adaSessions = harness.state.apiTokens.filter(
    (row) => row.github_id === 4242,
  );

  return {
    revocationSettledWhilePersonLocked: webhookProbe.settledWhileLocked,
    webhookStatus: webhookResponse.statusCode,
    adaGenerationAfter: await generationOf(harness.pool, 4242),
    adaSessionsEnded: adaSessions.filter((row) => row.revoked_at !== null)
      .length,
    adaStoredTokensAfter: countStoredTokensForPerson(harness.state, 4242),
    preRevocationRedeemAfterStatus: lateRedeem.statusCode,
    announcedAllClearedInSameTx:
      countStoredTokensForPerson(harness.state, 4242) === 0,
    announcedCount: adaSessions.length,
  };
}

async function startInFlightRedeem(
  harness: ReturnType<typeof createHarness>,
  controls: {
    pauseRedeem: { armed: boolean };
    redeemInsertStarted: Promise<void>;
  },
) {
  const inFlightCode = await obtainRedeemCode(harness.server);
  const preRevocationCode = await obtainRedeemCode(harness.server);

  controls.pauseRedeem.armed = true;
  const inFlightRedeem = harness.server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: inFlightCode },
  });

  await controls.redeemInsertStarted;

  return { inFlightRedeem, preRevocationCode };
}

async function runRevocationRefreshLockRace(
  harness: ReturnType<typeof createHarness>,
  session: { sessionId: string; githubId: number },
  gates: { refreshStarted: Promise<void>; releaseRefresh: () => void },
) {
  const { firstRefresh, webhookProbe, waitingRefresh } =
    await queueRevocationAndRefresh(harness, session, gates);

  gates.releaseRefresh();
  await firstRefresh.catch(() => {});
  const webhookResponse = await webhookProbe.promise;

  return {
    revocationSettledWhileRefreshLocked: webhookProbe.settledWhileLocked,
    webhookStatus: webhookResponse.statusCode,
    waitingRefreshStatus: await waitingRefresh,
  };
}

async function queueRevocationAndRefresh(
  harness: ReturnType<typeof createHarness>,
  session: { sessionId: string; githubId: number },
  gates: { refreshStarted: Promise<void> },
) {
  const firstRefresh = freshAccessToken(harness.pool, session.sessionId);

  await gates.refreshStarted;
  const webhookProbe = await sendRevocationWhileLocked(
    harness,
    session.githubId,
    "ada",
  );
  const waiting = queueWaitingRefresh(harness, session.sessionId);

  await waiting.locked;

  return { firstRefresh, webhookProbe, waitingRefresh: waiting.promise };
}

function queueWaitingRefresh(
  harness: ReturnType<typeof createHarness>,
  sessionId: string,
) {
  const settled = deferred();
  const promise = statusOf(freshAccessToken(harness.pool, sessionId)).then(
    (status) => {
      settled.resolve();

      return status;
    },
  );
  const waitingLock = harness.nextLockWaiter();

  const locked = Promise.race([waitingLock.promise, settled.promise]).then(
    () => {
      waitingLock.cancel();
    },
  );

  return { promise, locked };
}

async function runMultiSessionRevocationLockRace(
  harness: ReturnType<typeof createHarness>,
  sessionIds: [string, string],
  gates: {
    firstStarted: Promise<void>;
    secondStarted: Promise<void>;
    releaseFirst: () => void;
    releaseSecond: () => void;
  },
) {
  const { firstRefresh, secondRefresh } = await startTwoSessionRefreshes(
    harness,
    sessionIds,
    gates,
  );
  const webhookProbe = await sendRevocationWhileLocked(harness, 4242, "ada");
  const { trackedWebhook, settledWhileSecondLocked } =
    await releaseFirstAndAwaitSecondWait(
      harness,
      webhookProbe.promise,
      firstRefresh,
      gates.releaseFirst,
    );

  gates.releaseSecond();
  await secondRefresh;
  const webhookResponse = await trackedWebhook;

  return {
    settledWhileFirstLocked: webhookProbe.settledWhileLocked,
    settledWhileSecondLocked,
    webhookStatus: webhookResponse.statusCode,
  };
}

async function releaseFirstAndAwaitSecondWait<T>(
  harness: ReturnType<typeof createHarness>,
  webhookPromise: Promise<T>,
  firstRefresh: Promise<unknown>,
  releaseFirst: () => void,
) {
  let settledBeforeSecondRelease = false;
  const trackedWebhook = webhookPromise.then((response) => {
    settledBeforeSecondRelease = true;

    return response;
  });
  const waitingOnSecondLock = harness.nextLockWaiter();

  releaseFirst();
  await firstRefresh;
  await waitingOnSecondLock.promise;
  waitingOnSecondLock.cancel();

  return {
    trackedWebhook,
    settledWhileSecondLocked: settledBeforeSecondRelease,
  };
}

async function startTwoSessionRefreshes(
  harness: ReturnType<typeof createHarness>,
  [firstId, secondId]: [string, string],
  gates: {
    firstStarted: Promise<void>;
    secondStarted: Promise<void>;
  },
) {
  const firstRefresh = freshAccessToken(harness.pool, firstId);

  await gates.firstStarted;
  const secondRefresh = freshAccessToken(harness.pool, secondId);

  await gates.secondStarted;

  return { firstRefresh, secondRefresh };
}

async function sendRevocationWhileLocked(
  harness: ReturnType<typeof createHarness>,
  githubId: number,
  login: string,
) {
  let settledWhileLocked = false;
  const settled = deferred();
  const waitingLock = harness.nextLockWaiter();
  const promise = sendRevocationWebhook(harness.server, githubId, login).then(
    (response) => {
      settledWhileLocked = true;
      settled.resolve();

      return response;
    },
  );

  await Promise.race([waitingLock.promise, settled.promise]);
  waitingLock.cancel();

  return { promise, settledWhileLocked };
}

function sendRevocationWebhook(
  server: ReturnType<typeof buildServer>,
  githubId: number,
  login: string,
) {
  const payload = JSON.stringify({
    action: "revoked",
    sender: { id: githubId, login },
  });
  const signature =
    "sha256=" +
    createHmac("sha256", WEBHOOK_SECRET).update(payload).digest("hex");

  return server.inject({
    method: "POST",
    url: "/api/webhook/github",
    headers: {
      "content-type": "application/json",
      "x-github-event": "github_app_authorization",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": signature,
    },
    payload,
  });
}

function countStoredTokensForPerson(
  state: PoolState,
  githubId: number,
): number {
  const sessionIds = new Set(
    state.apiTokens
      .filter((row) => row.github_id === githubId)
      .map((row) => String(row.id)),
  );

  return state.sessionTokens.filter((row) =>
    sessionIds.has(String(row.token_id)),
  ).length;
}

function committedMarkDatesOf(
  row: Record<string, unknown> | undefined,
): number[] {
  if (!row) {
    return [];
  }

  return Object.entries(row)
    .filter(([key]) => !BASE_SESSION_TOKEN_COLUMNS.has(key))
    .map(([, value]) => value)
    .filter((value): value is Date => value instanceof Date)
    .map((date) => date.getTime());
}

function configureEnv(): void {
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.LORE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.GITHUB_TOKEN = "ghs_app_env_token";
}

function createHarness(options: HarnessOptions) {
  const state: PoolState = {
    apiTokens: [],
    sessionTokens: [],
    handoffs: new Map(),
    generations: new Map(),
    committedSessionTokenUpdates: 0,
    lockedSessionReads: 0,
  };
  const lockWaiters: Array<() => void> = [];
  const activeTxs = new Map<string, TxHandle>();
  const locks = new Map<string, LockOwner>();
  let activeViewer: ViewerIdentity = { id: 4242, login: "ada", name: "Ada" };
  const pool = createLockingPool(
    state,
    { locks, activeTxs },
    {
      onLockWait: () => {
        const notify = lockWaiters.shift();

        if (notify) {
          notify();
        }
      },
      onBeforeApiTokenInsert: options.onBeforeApiTokenInsert,
      onAfterMarkCommit: options.onAfterMarkCommit,
    },
  );
  const refreshTokensSent: string[] = [];

  setPool(pool as never);
  const server = buildServer(() => pool as never);

  globalThis.fetch = createGithubFetch(
    options.onRefresh,
    refreshTokensSent,
    () => activeViewer,
  );

  return {
    server,
    pool,
    state,
    refreshTokensSent,
    heldLockCount: () => locks.size,
    setActiveViewer: (viewer: ViewerIdentity) => {
      activeViewer = viewer;
    },
    nextLockWaiter: () => {
      let waiter: (() => void) | null = null;
      const promise = new Promise<void>((resolve) => {
        waiter = resolve;
        lockWaiters.push(resolve);
      });

      return {
        promise,
        cancel: () => {
          if (!waiter) {
            return;
          }
          const idx = lockWaiters.indexOf(waiter);

          if (idx !== -1) {
            lockWaiters.splice(idx, 1);
          }
        },
      };
    },
    simulateProcessCrash: () => {
      for (const tx of activeTxs.values()) {
        tx.abandoned = true;
        tx.active = false;
        tx.writes.length = 0;
        releaseLocks(locks, tx.txId, tx.heldLocks);
      }
      activeTxs.clear();
    },
  };
}

function createGithubFetch(
  onRefresh: RefreshHandler,
  refreshTokensSent: string[],
  getViewer: () => ViewerIdentity,
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const bodyText = typeof init?.body === "string" ? init.body : "";

    if (url === "https://github.com/login/oauth/access_token") {
      return handleOAuthToken(bodyText, onRefresh, refreshTokensSent);
    }

    return handleGithubApiGet(url, getViewer());
  };
}

function handleOAuthToken(
  bodyText: string,
  onRefresh: RefreshHandler,
  refreshTokensSent: string[],
): Promise<Response> | Response {
  const body = JSON.parse(bodyText || "{}") as Record<string, string>;

  if (body.grant_type === "refresh_token") {
    refreshTokensSent.push(body.refresh_token ?? "");

    return onRefresh(body);
  }

  return tokenPairResponse(INITIAL_ACCESS_TOKEN, INITIAL_REFRESH_TOKEN, 120);
}

function handleGithubApiGet(url: string, viewer: ViewerIdentity): Response {
  if (url === "https://api.github.com/user") {
    return jsonResponse({
      id: viewer.id,
      login: viewer.login,
      name: viewer.name,
      avatar_url: "https://a/1",
    });
  }

  if (
    url === `https://api.github.com/user/memberships/orgs/${GITHUB_ORG}` ||
    url ===
      `https://api.github.com/orgs/${GITHUB_ORG}/memberships/${viewer.login}`
  ) {
    return jsonResponse({ state: "active", role: "member" });
  }

  if (
    url ===
    `https://api.github.com/user/installations/${INSTALLATION_ID}/repositories?per_page=100`
  ) {
    return jsonResponse({
      repositories: [{ full_name: "acme/app", owner: { login: "acme" } }],
    });
  }

  return jsonResponse({ message: `unexpected ${url}` }, 404);
}

function tokenPairResponse(
  accessToken: string,
  refreshToken: string,
  expiresIn = 28800,
): Response {
  return jsonResponse({
    access_token: accessToken,
    token_type: "bearer",
    expires_in: expiresIn,
    refresh_token: refreshToken,
    refresh_token_expires_in: 15897600,
  });
}

async function obtainRedeemCode(
  server: ReturnType<typeof buildServer>,
): Promise<string> {
  const loginResponse = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
  });
  const oauthState =
    new URL(String(loginResponse.headers.location)).searchParams.get("state") ??
    "";
  const callbackResponse = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=gh-code&state=${encodeURIComponent(oauthState)}`,
  });

  return (
    new URL(String(callbackResponse.headers.location)).searchParams.get(
      "code",
    ) ?? ""
  );
}

async function signIn(
  server: ReturnType<typeof buildServer>,
  state: PoolState,
) {
  const code = await obtainRedeemCode(server);
  const redeemResponse = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code },
  });
  const payload = redeemResponse.result as { token: string };
  const sessionId = String(state.apiTokens.at(-1)?.id ?? "");

  return { sessionId, sessionToken: payload.token };
}

function createLockingPool(
  committed: PoolState,
  tracking: {
    locks: Map<string, LockOwner>;
    activeTxs: Map<string, TxHandle>;
  },
  hooks: {
    onLockWait: () => void;
    onBeforeApiTokenInsert?: () => Promise<void> | void;
    onAfterMarkCommit?: () => Promise<void> | void;
  },
): Pool {
  const pool = makePool();

  pool.connect.mockImplementation(async () =>
    createTxClient(committed, tracking, hooks),
  );
  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) =>
      executeSql(committed, String(rawSql).trim(), params, null),
  );

  return pool as unknown as Pool;
}

function createTxClient(
  committed: PoolState,
  tracking: {
    locks: Map<string, LockOwner>;
    activeTxs: Map<string, TxHandle>;
  },
  hooks: {
    onLockWait: () => void;
    onBeforeApiTokenInsert?: () => Promise<void> | void;
    onAfterMarkCommit?: () => Promise<void> | void;
  },
) {
  const tx: TxHandle = {
    txId: randomUUID(),
    heldLocks: new Set<string>(),
    writes: [],
    active: false,
    abandoned: false,
  };

  return {
    query: async (rawSql: string, params: unknown[] = []) =>
      runTxClientQuery(
        tx,
        {
          committed,
          tracking,
          onLockWait: hooks.onLockWait,
          onBeforeApiTokenInsert: hooks.onBeforeApiTokenInsert,
          onAfterMarkCommit: hooks.onAfterMarkCommit,
        },
        String(rawSql).trim(),
        params,
      ),
    release: vi.fn(() => {
      tracking.activeTxs.delete(tx.txId);

      if (!tx.active) {
        return;
      }
      tx.writes.length = 0;
      tx.active = false;
      releaseLocks(tracking.locks, tx.txId, tx.heldLocks);
    }),
  };
}

const TX_CONTROL = new Set(["BEGIN", "COMMIT", "ROLLBACK"]);

async function runTxClientQuery(
  tx: TxHandle,
  ctx: {
    committed: PoolState;
    tracking: {
      locks: Map<string, LockOwner>;
      activeTxs: Map<string, TxHandle>;
    };
    onLockWait: () => void;
    onBeforeApiTokenInsert?: () => Promise<void> | void;
    onAfterMarkCommit?: () => Promise<void> | void;
  },
  sql: string,
  params: unknown[],
) {
  enforceTrue(!tx.abandoned, Error, "connection terminated by simulated crash");

  if (TX_CONTROL.has(sql)) {
    return applyTxControl(tx, ctx, sql);
  }
  await acquireLocksForStatement(tx, ctx, sql, params);
  await pauseBeforeInsertIfArmed(ctx.onBeforeApiTokenInsert, sql);

  return executeSql(
    buildTxView(ctx.committed, tx.writes),
    sql,
    params,
    tx.active ? tx.writes : null,
  );
}

async function acquireLocksForStatement(
  tx: TxHandle,
  ctx: {
    committed: PoolState;
    tracking: { locks: Map<string, LockOwner> };
    onLockWait: () => void;
  },
  sql: string,
  params: unknown[],
): Promise<void> {
  if (!tx.active) {
    return;
  }

  for (const key of lockKeysFor(sql, params, ctx.committed, tx.writes)) {
    await acquireLock(
      { locks: ctx.tracking.locks, onLockWait: ctx.onLockWait },
      tx,
      key,
    );
  }

  if (isSessionLockSql(sql) && sql.startsWith("SELECT")) {
    ctx.committed.lockedSessionReads += 1;
  }
}

async function pauseBeforeInsertIfArmed(
  onBeforeApiTokenInsert: (() => Promise<void> | void) | undefined,
  sql: string,
): Promise<void> {
  if (
    onBeforeApiTokenInsert &&
    sql.includes("INSERT INTO pipeline.api_tokens")
  ) {
    await onBeforeApiTokenInsert();
  }
}

async function applyTxControl(
  tx: TxHandle,
  ctx: {
    committed: PoolState;
    tracking: {
      locks: Map<string, LockOwner>;
      activeTxs: Map<string, TxHandle>;
    };
    onAfterMarkCommit?: () => Promise<void> | void;
  },
  sql: string,
) {
  if (sql === "BEGIN") {
    tx.active = true;
    tx.writes.length = 0;
    ctx.tracking.activeTxs.set(tx.txId, tx);

    return { rows: [] };
  }
  const updatesBefore = ctx.committed.committedSessionTokenUpdates;

  if (sql === "COMMIT") {
    for (const write of tx.writes) {
      write(ctx.committed);
    }
  }
  tx.writes.length = 0;
  tx.active = false;
  ctx.tracking.activeTxs.delete(tx.txId);
  releaseLocks(ctx.tracking.locks, tx.txId, tx.heldLocks);

  if (
    ctx.onAfterMarkCommit &&
    didCommitRefreshingMark(ctx.committed, updatesBefore)
  ) {
    await ctx.onAfterMarkCommit();
  }

  return { rows: [] };
}

function didCommitRefreshingMark(
  committed: PoolState,
  updatesBefore: number,
): boolean {
  if (committed.committedSessionTokenUpdates <= updatesBefore) {
    return false;
  }

  return committed.sessionTokens.some(
    (row) => row.refreshing_until instanceof Date,
  );
}

function lockKeysFor(
  sql: string,
  params: unknown[],
  committed: PoolState,
  writes: Array<(state: PoolState) => void>,
): string[] {
  if (sql.includes("pg_advisory_xact_lock")) {
    return [`person:${String(params[0])}`];
  }

  if (isSessionLockSql(sql)) {
    return sessionLockKeys(sql, params, committed, writes);
  }

  if (!isTokenLockSql(sql)) {
    return [];
  }

  return tokenLockKeys(sql, params, committed, writes);
}

function sessionLockKeys(
  sql: string,
  params: unknown[],
  committed: PoolState,
  writes: Array<(state: PoolState) => void>,
): string[] {
  const view = buildTxView(committed, writes);

  if (hasGithubIdFilter(sql)) {
    const ids = view.apiTokens
      .filter((row) => Number(row.github_id) === Number(params[0]))
      .map((row) => `session:${String(row.id)}`)
      .sort();

    return ids;
  }

  if (Array.isArray(params[0])) {
    return params[0].map((id) => `session:${String(id)}`).sort();
  }

  return [`session:${String(params[0])}`];
}

function tokenLockKeys(
  sql: string,
  params: unknown[],
  committed: PoolState,
  writes: Array<(state: PoolState) => void>,
): string[] {
  const view = buildTxView(committed, writes);

  if (hasGithubIdFilter(sql)) {
    return view.apiTokens
      .filter((row) => Number(row.github_id) === Number(params[0]))
      .map((row) => `session:${String(row.id)}`)
      .sort();
  }
  const found = view.apiTokens.find(
    (entry) => entry.token_hash === params[0] || entry.id === params[0],
  );

  return found ? [`session:${String(found.id)}`] : [];
}

function isSessionLockSql(sql: string): boolean {
  if (!sql.includes("pipeline.user_session_tokens")) {
    return false;
  }

  return (
    sql.includes("FOR UPDATE") ||
    sql.includes("UPDATE") ||
    sql.includes("DELETE")
  );
}

function isTokenLockSql(sql: string): boolean {
  if (!sql.includes("pipeline.api_tokens")) {
    return false;
  }

  return sql.includes("FOR UPDATE") || sql.includes("revoked_at = now()");
}

async function acquireLock(
  ctx: { locks: Map<string, LockOwner>; onLockWait: () => void },
  tx: { txId: string; heldLocks: Set<string> },
  key: string,
): Promise<void> {
  while (true) {
    const current = ctx.locks.get(key);

    if (!current || current.txId === tx.txId) {
      break;
    }
    ctx.onLockWait();
    await current.wait;
  }

  if (tx.heldLocks.has(key)) {
    return;
  }
  const gate = deferred();

  ctx.locks.set(key, {
    txId: tx.txId,
    release: gate.resolve,
    wait: gate.promise,
  });
  tx.heldLocks.add(key);
}

function releaseLocks(
  locks: Map<string, LockOwner>,
  txId: string,
  heldLocks: Set<string>,
): void {
  for (const key of heldLocks) {
    const owner = locks.get(key);

    if (owner?.txId === txId) {
      locks.delete(key);
      owner.release();
    }
  }
  heldLocks.clear();
}

function buildTxView(
  committed: PoolState,
  writes: Array<(state: PoolState) => void>,
): PoolState {
  const view: PoolState = {
    apiTokens: committed.apiTokens.map((row) => ({ ...row })),
    sessionTokens: committed.sessionTokens.map((row) => ({ ...row })),
    handoffs: new Map(
      [...committed.handoffs.entries()].map(([key, row]) => [key, { ...row }]),
    ),
    generations: new Map(committed.generations),
    committedSessionTokenUpdates: committed.committedSessionTokenUpdates,
    lockedSessionReads: committed.lockedSessionReads,
  };

  for (const write of writes) {
    write(view);
  }

  return view;
}

function executeSql(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("lore.login_handoffs")) {
    return executeHandoffSql(state, sql, params, writes);
  }

  if (sql.includes("pipeline.person_generations")) {
    return executeGenerationsSql(state, sql, params, writes);
  }

  if (isSessionTokensPrimarySql(sql)) {
    return executeSessionTokensSql(state, sql, params, writes);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return executeApiTokensSql(state, sql, params, writes);
  }

  return executeMiscSql(sql);
}

function executeMiscSql(sql: string): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("lore.repos")) {
    return {
      rows: sql.toLowerCase().includes("as total") ? [{ total: 0 }] : [],
    };
  }

  return { rows: [] };
}

function executeGenerationsSql(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const githubId = Number(params[0]);

  if (sql.includes("INSERT INTO pipeline.person_generations")) {
    applyMutation(state, writes, (target) => {
      const current = target.generations.get(githubId) ?? 0;

      target.generations.set(githubId, current + 1);
    });

    return { rows: [] };
  }
  const generation = state.generations.get(githubId);

  return { rows: generation === undefined ? [] : [{ generation }] };
}

function isSessionTokensPrimarySql(sql: string): boolean {
  if (sql.startsWith("SELECT")) {
    return sql.includes("FROM pipeline.user_session_tokens");
  }

  return (
    sql.startsWith("INSERT INTO pipeline.user_session_tokens") ||
    sql.startsWith("UPDATE pipeline.user_session_tokens") ||
    sql.startsWith("DELETE FROM pipeline.user_session_tokens")
  );
}

function executeHandoffSql(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    const columns = insertColumnsOf(sql, "lore.login_handoffs");
    const row = mapColumns(columns, params);

    applyMutation(state, writes, (target) => {
      target.handoffs.set(String(row.code_hash), row);
    });

    return { rows: [] };
  }

  if (!sql.includes("RETURNING")) {
    return { rows: [] };
  }
  const key = String(params[0]);
  const found = state.handoffs.get(key);

  if (!found || found.phase !== String(params[1])) {
    return { rows: [] };
  }

  applyMutation(state, writes, (target) => {
    target.handoffs.delete(key);
  });

  return {
    rows: [
      {
        returnUrl: found.return_url,
        grant: JSON.parse(String(found.grant_json)),
        encryptedTokens: found.encrypted_tokens,
        generation: found.generation ?? null,
        accessTokenExpiresAt: found.access_token_expires_at,
        refreshTokenExpiresAt: found.refresh_token_expires_at,
      },
    ],
  };
}

function executeApiTokensSql(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertApiTokenRow(state, sql, params, writes);
  }

  if (sql.includes("UPDATE pipeline.api_tokens")) {
    return updateApiToken(state, sql, params, writes);
  }

  return selectApiTokens(state, sql, params);
}

function selectApiTokens(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const requireOpen = sql.includes("revoked_at IS NULL");

  if (hasGithubIdFilter(sql)) {
    const matched = state.apiTokens.filter(
      (entry) =>
        Number(entry.github_id) === Number(params[0]) &&
        (!requireOpen || entry.revoked_at === null),
    );

    return { rows: matched.map((row) => projectApiToken(state, row)) };
  }
  const found = state.apiTokens.find(
    (entry) => entry.token_hash === params[0] || entry.id === params[0],
  );

  if (!found || (requireOpen && found.revoked_at !== null)) {
    return { rows: [] };
  }

  return { rows: [projectApiToken(state, found)] };
}

function insertApiTokenRow(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const columns = insertColumnsOf(sql, "pipeline.api_tokens");
  const id = randomUUID();
  const now = new Date(Date.now());
  const stored: Record<string, unknown> = {
    ...mapColumns(columns, params),
    id,
    created_at: now,
    repos_refreshed_at: now,
    revoked_at: null,
  };

  applyMutation(state, writes, (target) => {
    target.apiTokens.push(stored);
  });

  return {
    rows: [
      {
        id,
        name: stored.name,
        scopes: stored.scopes,
        created_at: now.toISOString(),
      },
    ],
  };
}

function updateApiToken(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const matches = matchingApiTokens(state, sql, params).filter(
    (entry) => entry.revoked_at === null,
  );

  if (matches.length === 0) {
    return { rows: [] };
  }
  const now = new Date(Date.now());
  const matchIds = new Set(matches.map((entry) => entry.id));

  applyMutation(state, writes, (target) => {
    for (const row of target.apiTokens) {
      if (matchIds.has(row.id)) {
        applyApiTokenPatch(row, sql, now);
      }
    }
  });

  return {
    rows: sql.includes("RETURNING")
      ? matches.map((entry) => projectApiToken(state, entry))
      : [],
  };
}

function matchingApiTokens(
  state: PoolState,
  sql: string,
  params: unknown[],
): Array<Record<string, unknown>> {
  if (hasGithubIdFilter(sql)) {
    return state.apiTokens.filter(
      (entry) => Number(entry.github_id) === Number(params[0]),
    );
  }
  const byId = sql.includes("WHERE id = $1");

  return state.apiTokens.filter((entry) =>
    byId ? entry.id === params[0] : entry.token_hash === params[0],
  );
}

function applyApiTokenPatch(
  row: Record<string, unknown>,
  sql: string,
  now: Date,
): void {
  if (sql.includes("last_used = now()")) {
    row.last_used = now;
  }

  if (sql.includes("repos_refreshed_at = now()")) {
    row.repos_refreshed_at = now;
  }

  if (sql.includes("revoked_at = now()")) {
    row.revoked_at = now;
  }
}

function projectApiToken(
  state: PoolState,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const sessionRow = state.sessionTokens.find(
    (entry) => entry.token_id === row.id,
  );
  const refreshedAt = row.repos_refreshed_at ?? row.created_at;
  const encryptedTokens = sessionRow?.encrypted_tokens ?? null;

  return {
    id: row.id,
    scopes: row.scopes,
    kind: row.kind,
    github_id: row.github_id,
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    repos: row.repos,
    startedAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at,
    revoked_at: row.revoked_at,
    generation: row.generation,
    reposRefreshedAt: refreshedAt,
    repos_refreshed_at: refreshedAt,
    encryptedTokens,
    encrypted_tokens: encryptedTokens,
  };
}

function executeSessionTokensSql(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO pipeline.user_session_tokens")) {
    return insertSessionTokenRow(state, sql, params, writes);
  }

  if (sql.includes("UPDATE pipeline.user_session_tokens")) {
    return updateSessionTokenRows(state, sql, params, writes);
  }

  if (sql.includes("DELETE FROM pipeline.user_session_tokens")) {
    return deleteSessionTokenRows(state, sql, params, writes);
  }

  return selectSessionTokenRows(state, sql, params);
}

function insertSessionTokenRow(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const columns = insertColumnsOf(sql, "pipeline.user_session_tokens");
  const now = new Date(Date.now());
  const row: Record<string, unknown> = {
    created_at: now,
    updated_at: now,
    ...mapColumns(columns, params),
  };

  applyMutation(state, writes, (target) => {
    target.sessionTokens.push(row);
  });

  return { rows: [] };
}

function updateSessionTokenRows(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const targetIds = matchingSessionTokenIds(state, sql, params);
  const assignments = parseSetAssignments(sql, params);

  applyMutation(state, writes, (target) => {
    target.committedSessionTokenUpdates += 1;

    for (const row of target.sessionTokens) {
      if (targetIds.has(String(row.token_id))) {
        Object.assign(row, assignments);
      }
    }
  });

  return { rows: [] };
}

function deleteSessionTokenRows(
  state: PoolState,
  sql: string,
  params: unknown[],
  writes: Array<(state: PoolState) => void> | null,
): { rows: Array<Record<string, unknown>> } {
  const targetIds = matchingSessionTokenIds(state, sql, params);

  applyMutation(state, writes, (target) => {
    target.sessionTokens = target.sessionTokens.filter(
      (entry) => !targetIds.has(String(entry.token_id)),
    );
  });

  return { rows: [] };
}

function selectSessionTokenRows(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const targetIds = matchingSessionTokenIds(state, sql, params);
  const aliases = parseSelectAliases(sql);

  return {
    rows: state.sessionTokens
      .filter((row) => isSelectableSessionRow(state, sql, row, targetIds))
      .map((row) => projectSessionTokenRow(state, row, aliases)),
  };
}

function isSelectableSessionRow(
  state: PoolState,
  sql: string,
  row: Record<string, unknown>,
  targetIds: Set<string>,
): boolean {
  if (!targetIds.has(String(row.token_id))) {
    return false;
  }

  if (!sql.includes("revoked_at IS NULL")) {
    return true;
  }
  const apiRow = state.apiTokens.find((entry) => entry.id === row.token_id);

  return apiRow ? apiRow.revoked_at === null : true;
}

function projectSessionTokenRow(
  state: PoolState,
  row: Record<string, unknown>,
  aliases: Array<{ col: string; alias: string }>,
): Record<string, unknown> {
  const apiRow = state.apiTokens.find((entry) => entry.id === row.token_id);
  const revokedAt = apiRow ? apiRow.revoked_at : null;
  const projected: Record<string, unknown> = {
    revokedAt,
    revoked_at: revokedAt,
  };

  for (const [col, value] of Object.entries(row)) {
    projected[col] = value;
    projected[toCamelCase(col)] = value;
  }

  for (const { col, alias } of aliases) {
    projected[alias] = row[col] ?? null;
  }

  return projected;
}

function matchingSessionTokenIds(
  state: PoolState,
  sql: string,
  params: unknown[],
): Set<string> {
  if (hasGithubIdFilter(sql)) {
    return new Set(
      state.apiTokens
        .filter((row) => Number(row.github_id) === Number(params[0]))
        .map((row) => String(row.id)),
    );
  }

  if (Array.isArray(params[0])) {
    return new Set(params[0].map((id) => String(id)));
  }

  return new Set([String(params[0])]);
}

function hasGithubIdFilter(sql: string): boolean {
  const withoutReturning = sql.split(/\bRETURNING\b/i)[0] ?? sql;

  return /\bWHERE\b[\s\S]*\bgithub_id\b/i.test(withoutReturning);
}

function parseSetAssignments(
  sql: string,
  params: unknown[],
): Record<string, unknown> {
  const match = /\bSET\b([\s\S]*?)\bWHERE\b/i.exec(sql);

  if (!match) {
    return {};
  }
  const result: Record<string, unknown> = {};

  for (const part of splitTopLevelCommas(match[1])) {
    const eqIndex = part.indexOf("=");

    if (eqIndex !== -1) {
      const col = part.slice(0, eqIndex).trim().replaceAll('"', "");
      const expr = part.slice(eqIndex + 1).trim();

      result[col] = evalSqlExpr(expr, params);
    }
  }

  return result;
}

function evalSqlExpr(expr: string, params: unknown[]): unknown {
  const normalized = expr.trim();
  const paramMatch = /^\$(\d+)(?:::[a-z0-9_]+)?$/i.exec(normalized);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  if (/^null$/i.test(normalized)) {
    return null;
  }

  if (/^now\(\)$/i.test(normalized)) {
    return new Date(Date.now());
  }

  return normalized;
}

function parseSelectAliases(
  sql: string,
): Array<{ col: string; alias: string }> {
  const match = /^\s*SELECT\b([\s\S]*?)\bFROM\b/i.exec(sql);

  if (!match) {
    return [];
  }

  return splitTopLevelCommas(match[1])
    .map((part) => parseSingleSelectItem(part))
    .filter(
      (aliasEntry): aliasEntry is { col: string; alias: string } =>
        aliasEntry !== null,
    );
}

function parseSingleSelectItem(
  part: string,
): { col: string; alias: string } | null {
  const asMatch = /^([a-z0-9_."]+)\s+AS\s+"?([a-z0-9_]+)"?$/i.exec(part.trim());

  if (!asMatch) {
    return null;
  }
  const col = asMatch[1].split(".").at(-1)?.replaceAll('"', "") ?? "";

  return { col, alias: asMatch[2] };
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "(") {
      depth += 1;
      continue;
    }

    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }

    if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));

  return parts;
}

function toCamelCase(name: string): string {
  return name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function applyMutation(
  state: PoolState,
  writes: Array<(state: PoolState) => void> | null,
  mutate: (target: PoolState) => void,
): void {
  mutate(state);

  if (writes) {
    writes.push(mutate);
  }
}

function insertColumnsOf(sql: string, tableName: string): string[] {
  const tableIndex = sql.indexOf(tableName);

  if (tableIndex === -1) {
    return [];
  }
  const openParen = sql.indexOf("(", tableIndex + tableName.length);
  const closeParen = sql.indexOf(")", openParen + 1);

  if (openParen === -1 || closeParen === -1) {
    return [];
  }

  return sql
    .slice(openParen + 1, closeParen)
    .split(",")
    .map((col) => col.trim());
}

function mapColumns(
  columns: string[],
  params: unknown[],
): Record<string, unknown> {
  const record: Record<string, unknown> = {};

  columns.forEach((col, index) => {
    record[col] = params[index];
  });

  return record;
}

function statusOf(attempt: Promise<unknown>): Promise<number | string> {
  return attempt.then(
    () => 200,
    (err: { output?: { statusCode?: number }; message?: string }) =>
      err.output?.statusCode ?? `error:${err.message ?? String(err)}`,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function connectionRefusedError(): TypeError {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
    code: "ECONNREFUSED",
  });

  return Object.assign(new TypeError("fetch failed"), { cause });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}
