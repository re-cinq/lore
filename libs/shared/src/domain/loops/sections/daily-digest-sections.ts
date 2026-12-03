// The daily digest in the shared loop sections, from what `lore.digest_posts` recorded for the repository.
import type { LoopRowFields, LoopSections } from "../loop-sections.js";
import { isoDay } from "../../iso-day.js";

export interface DigestRow extends LoopRowFields {
  /** The day the digest was posted, `2026-10-23`. */
  ref: string;
}

/** The daily digest in the shared loop sections: Current, a post going out now; Parked, the newest post when it failed; Recently addressed, the posts that went out this week. Backlog and Awaiting merge stay empty. */
export type DailyDigest = LoopSections<DigestRow>;

export interface DigestLoopPost {
  /** The run that made the post, when it could be found. */
  runId: string | null;
  /** `claimed` while it is being posted, `posted`, or `failed`. */
  status: string;
  postedAt: string;
}

export interface DigestReads {
  /** The repository's posts of this week, newest first. */
  posts(): Promise<readonly DigestLoopPost[]>;
}

/** From the repository's posts, newest first. */
export function digestQueues(posts: readonly DigestLoopPost[]): DailyDigest {
  const settled = posts.filter((post) => post.status !== "claimed");
  const newest = settled.at(0);

  return {
    current: posts.filter((post) => post.status === "claimed").map(row),
    backlog: [],
    parked: newest?.status === "failed" ? [row(newest)] : [],
    awaiting_merge: [],
    recent: posts.filter((post) => post.status === "posted").map(row),
  };
}

function row(post: DigestLoopPost): DigestRow {
  return {
    ref: isoDay(post.postedAt),
    title: "Daily digest",
    state: post.status,
    run_id: post.runId,
    pipeline: null,
    created_at: post.postedAt,
  };
}
