// The commit the Utopia coverage mirror's items are expressed in, kept in `pipeline.ingest_state` under its own kind so the pre-merge impact check reads a baseline that proves what the mirror holds. A report is mirrored in parts and item by item, so the commit is published only once every part of a report that covered lines has been pushed without a failed item; a report that starts, or a push that fails, withdraws it until then. The mirror's own progress names the report by its commit and the upload CI sent it in, so two CI runs for one commit are told apart; the published commit and the time a report began name the commit alone, as the impact check reads them.

import type { Pool } from "pg";
import {
  MIRRORED_COVERAGE_BEGAN_KIND,
  MIRRORED_COVERAGE_KIND,
} from "@re-cinq/lore-shared/project/trace/mirrored-docs-pg.js";
import { owedSweepGeneration } from "./pushed-items.js";

/** The report being mirrored, while no part of it has failed; the claim order reads its upload to keep that report's parts first. */
export const PENDING_KIND = `${MIRRORED_COVERAGE_KIND}-pending`;
/** The report being mirrored, once a part of it that covered lines was pushed. */
const COVERED_KIND = `${MIRRORED_COVERAGE_KIND}-covered`;
/** The report's last part pushed whole, as `<commit>@<seq>`. */
const PART_KIND = `${MIRRORED_COVERAGE_KIND}-part`;
/** The report whose every part was pushed whole while a sweep of the repo's sources is still owed: published once it is paid. */
const SEALED_KIND = `${MIRRORED_COVERAGE_KIND}-sealed`;
/** The report that began last, by commit and upload, kept like the commit it began at, so a report sees that another upload of its own commit overtook it. */
const BEGAN_REPORT_KIND = `${MIRRORED_COVERAGE_KIND}-began-report`;
const EVERY_KIND = [
  MIRRORED_COVERAGE_KIND,
  PENDING_KIND,
  COVERED_KIND,
  PART_KIND,
  SEALED_KIND,
  MIRRORED_COVERAGE_BEGAN_KIND,
  BEGAN_REPORT_KIND,
];

/** The name the mirror's progress gives a report: its commit, and the upload CI sent it in, when CI sent one. A commit is hex and an upload id holds no `~`, so the name parses back. */
export function reportKey(commit: string, upload?: string): string {
  return upload ? `${commit}~${upload}` : commit;
}

/** The commit and upload a report's name holds. */
export function reportOfKey(key: string): { commit: string; upload?: string } {
  const at = key.indexOf("~");

  return at < 0
    ? { commit: key }
    : { commit: key.slice(0, at), upload: key.slice(at + 1) };
}

const READ_SQL = `SELECT commit_sha FROM pipeline.ingest_state
  WHERE lower(repo) = lower($1) AND kind = $2`;

const WRITE_SQL = `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha)
  VALUES ($1, $2, $3)
  ON CONFLICT (repo, kind) DO UPDATE
    SET commit_sha = EXCLUDED.commit_sha, updated_at = now()`;

const BEGAN_AT_SQL = `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha, updated_at)
  VALUES ($1, $2, $3, to_timestamp($4::float8 / 1000))
  ON CONFLICT (repo, kind) DO UPDATE
    SET commit_sha = EXCLUDED.commit_sha, updated_at = EXCLUDED.updated_at`;

const PUBLISH_SQL = `WITH held AS (
    SELECT repo FROM pipeline.ingest_state
    WHERE lower(repo) = lower($1) AND kind = $2 AND commit_sha = $4
    FOR UPDATE
  ), done AS (
    DELETE FROM pipeline.ingest_state
    WHERE lower(repo) = lower($1) AND kind = ANY($5::text[]) AND commit_sha = $4
      AND EXISTS (SELECT 1 FROM held)
  )
  INSERT INTO pipeline.ingest_state (repo, kind, commit_sha)
  SELECT $1, $3, $6 FROM held
  ON CONFLICT (repo, kind) DO UPDATE
    SET commit_sha = EXCLUDED.commit_sha, updated_at = now()`;

/** Withdraws a commit another report published; this report's own, published by a worker meanwhile, stays. */
const CLEAR_OTHER_SQL = `DELETE FROM pipeline.ingest_state
  WHERE lower(repo) = lower($1) AND kind = $2 AND commit_sha <> $3`;

const CLEAR_SQL = `DELETE FROM pipeline.ingest_state
  WHERE lower(repo) = lower($1) AND kind = ANY($2::text[])`;

/** The steps of mirroring one report at `commit`, in the order the mirror takes them. */
export interface CoverageLedger {
  /** The report's first part: whatever was published no longer describes what the mirror is about to hold. The time it began is kept beside the published commit: code pushed since then may not be the code the report's ranges count from. The first part sent again while the report is pending keeps that time. Given the time CI sent the report, that is the time it began, so code mirrored while the report waited for the worker counts as moved. */
  begin(arrivedAt?: number): Promise<void>;
  /** A part that covered lines was pushed whole. */
  covered(): Promise<void>;
  /** The report's last part was pushed whole: publish its commit when no part failed, one covered lines and the repo owes no sweep; with a sweep owed, the report is sealed and finished again once the sweep is paid. */
  finish(): Promise<void>;
  /** A push failed after some items may have landed: nothing is published until a report is mirrored whole. The time this report began is kept, so an older report still sending sees it was overtaken; a report that began since this one keeps its own state but loses a commit it published, which this report's items may have overwritten. */
  forget(): Promise<void>;
  /** Another report began since this one did, so what is recorded is that report's. */
  overtaken(): Promise<boolean>;
  /** Part `seq` was pushed whole: whether it follows the last part this report pushed whole, or is that part sent again by CI, so a part lost on the way (a lore-api that stopped with it still queued) is noticed before the report is published. */
  partInOrder(seq: number): Promise<boolean>;
  /** Before part `seq` is pushed: whether it still belongs to the report the ledger records, following its last part pushed whole or being that part sent again. A part 1 always may: it begins its report. A part that may not is not pushed, so it cannot overwrite the items of the report that overtook it. */
  mayPush(seq: number): Promise<boolean>;
}

/** Whether a report begins under its commit and upload. Off while the unique index per commit of the owed parts stands: a lore-api from before the upload reads progress named by the commit alone, and two uploads of one commit cannot both be owed. Every ledger reads progress under either name, so turning this on later leaves no running lore-api unable to go on with a report. */
export const BEGIN_UNDER_UPLOAD = false;

/** The ledger of the report at `commit` that CI sent in `upload`; `beginUnderUpload` overrides {@link BEGIN_UNDER_UPLOAD}; `exact` reads its progress under that one name only, as a sealed report read by its name is finished. Without an upload, the commit's report as a runner from before the upload id sent it. */
export function coverageLedger(
  pool: Pool,
  repo: string,
  commit: string,
  {
    upload,
    beginUnderUpload = BEGIN_UNDER_UPLOAD,
    exact = false,
  }: { upload?: string; beginUnderUpload?: boolean; exact?: boolean } = {},
): CoverageLedger {
  return new PgCoverageLedger(pool, repo, commit, {
    key: reportKey(commit, upload),
    beginUnderUpload,
    exact,
  });
}

/** The report's progress is read under its commit and upload or under its commit alone, and written under the name it began with. */
class PgCoverageLedger implements CoverageLedger {
  private readonly names: string[];
  /** The name a report begins under. */
  private readonly beginName: string;

  constructor(
    private readonly pool: Pool,
    private readonly repo: string,
    private readonly commit: string,
    {
      key,
      beginUnderUpload,
      exact,
    }: { key: string; beginUnderUpload: boolean; exact: boolean },
  ) {
    this.beginName = beginUnderUpload ? key : commit;
    this.names = key === commit || exact ? [key] : [key, commit];
  }

  async begin(arrivedAt?: number): Promise<void> {
    if (await this.resent()) {
      await this.pool.query(CLEAR_OTHER_SQL, [
        this.repo,
        MIRRORED_COVERAGE_KIND,
        this.commit,
      ]);

      return;
    }
    await this.clear(EVERY_KIND);
    await this.writeBegan(arrivedAt);
    await this.write(BEGAN_REPORT_KIND, this.beginName);
    await this.write(PENDING_KIND, this.beginName);
    await this.clear([MIRRORED_COVERAGE_KIND]);
  }

  async covered(): Promise<void> {
    const own = await this.own();

    if (own !== undefined) {
      await this.write(COVERED_KIND, own);
    }
  }

  /** Clears only this report's pending state: one that failed has none left, and another report's is that report's. */
  async finish(): Promise<void> {
    const own = await this.own();

    if (own === undefined) {
      return;
    }

    if ((await this.read(COVERED_KIND)) !== own) {
      await this.clear([PENDING_KIND, COVERED_KIND, SEALED_KIND]);

      return;
    }

    if (await this.owesSweep()) {
      await this.write(SEALED_KIND, own);

      return;
    }
    await this.publish(own);
  }

  async forget(): Promise<void> {
    if (await this.overtaken()) {
      await this.clear([MIRRORED_COVERAGE_KIND]);

      return;
    }
    await this.clear([
      MIRRORED_COVERAGE_KIND,
      PENDING_KIND,
      COVERED_KIND,
      PART_KIND,
      SEALED_KIND,
    ]);
  }

  /** Records this part as the report's last one in order, under the name the report is pending under, unless a newer report began: its parts are that report's to record. A part out of order is not recorded, so the same part sent again after a stop is still refused. */
  async partInOrder(seq: number): Promise<boolean> {
    const inOrder = await this.follows(seq);

    if (!inOrder || (await this.overtaken())) {
      return inOrder;
    }
    const name = (await this.own()) ?? this.commit;

    await this.write(PART_KIND, `${name}@${seq}`);

    return inOrder;
  }

  async mayPush(seq: number): Promise<boolean> {
    return (
      seq === 1 || ((await this.follows(seq)) && !(await this.overtaken()))
    );
  }

  /** Another report began since this one: another commit, or another upload of this commit when the report that began names its upload. A report-began row that names another commit than the time-began row is left from before a report that recorded none, so the commit alone decides. */
  async overtaken(): Promise<boolean> {
    const began = await this.read(MIRRORED_COVERAGE_BEGAN_KIND);
    const report = await this.read(BEGAN_REPORT_KIND);

    if (began === undefined) {
      return false;
    }

    if (report !== undefined && reportOfKey(report).commit === began) {
      return !this.names.includes(report);
    }

    return began !== this.commit;
  }

  /** The name this report is pending under, if it is pending. */
  private async own(): Promise<string | undefined> {
    const pending = await this.read(PENDING_KIND);

    return pending !== undefined && this.names.includes(pending)
      ? pending
      : undefined;
  }

  /** Whether part `seq` follows the last part this report pushed whole, or is that part again. */
  private async follows(seq: number): Promise<boolean> {
    const last = await this.read(PART_KIND);

    return (
      seq === 1 ||
      this.names.some(
        (name) => last === `${name}@${seq - 1}` || last === `${name}@${seq}`,
      )
    );
  }

  /** Part 1 of this report sent again while the report is still pending: it began already, and the time it began stays, so code mirrored since still counts as moved. A commit still published that is not this report's is an older report's, which a begin that failed before its last clear left in place, and is withdrawn; this report's own, published by a worker meanwhile, stays. */
  private async resent(): Promise<boolean> {
    return (
      (await this.read(MIRRORED_COVERAGE_BEGAN_KIND)) === this.commit &&
      (await this.own()) !== undefined
    );
  }

  /** Publishes the commit in one statement that holds the report's pending row, so a report that begins meanwhile either has taken the row and nothing is published, or waits for the row and withdraws the commit after it wrote its own pending state, as its first clear could not yet see it. */
  private async publish(own: string): Promise<void> {
    await this.pool.query(PUBLISH_SQL, [
      this.repo,
      PENDING_KIND,
      MIRRORED_COVERAGE_KIND,
      own,
      [PENDING_KIND, COVERED_KIND, SEALED_KIND],
      this.commit,
    ]);
  }

  /** A sweep that tombstones of the repo left owed: items only marked missing would still be read as coverage. */
  private async owesSweep(): Promise<boolean> {
    return (await owedSweepGeneration(this.pool, this.repo)) !== null;
  }

  private async read(kind: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ commit_sha: string }>(READ_SQL, [
      this.repo,
      kind,
    ]);

    return rows.at(0)?.commit_sha;
  }

  /** The time-began row names the commit alone: the impact check reads it beside the published commit. */
  private async writeBegan(arrivedAt: number | undefined): Promise<void> {
    if (arrivedAt === undefined) {
      await this.write(MIRRORED_COVERAGE_BEGAN_KIND, this.commit);

      return;
    }
    await this.pool.query(BEGAN_AT_SQL, [
      this.repo,
      MIRRORED_COVERAGE_BEGAN_KIND,
      this.commit,
      arrivedAt,
    ]);
  }

  private async write(kind: string, value: string): Promise<void> {
    await this.pool.query(WRITE_SQL, [this.repo, kind, value]);
  }

  private async clear(kinds: string[]): Promise<void> {
    await this.pool.query(CLEAR_SQL, [this.repo, kinds]);
  }
}

const SEALED_SQL = `SELECT repo, commit_sha FROM pipeline.ingest_state
  WHERE kind = $1 ORDER BY updated_at`;

/** A report sealed while a sweep was owed: its commit, and the upload CI sent it in when it sent one. */
export interface SealedReport {
  repo: string;
  commit: string;
  upload?: string;
}

/** Every report sealed while a sweep was owed, which the worker finishes once it paid the sweep, by commit and upload, so finishing one upload's report leaves another upload of the same commit alone. */
export async function sealedReports(pool: Pool): Promise<SealedReport[]> {
  const { rows } = await pool.query<{ repo: string; commit_sha: string }>(
    SEALED_SQL,
    [SEALED_KIND],
  );

  return rows.map((row) => ({
    repo: row.repo,
    ...reportOfKey(row.commit_sha),
  }));
}
