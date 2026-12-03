import type { ChangelogRelease } from "../../../domain/models/changelog-release.js";
import type { ChangelogWeek } from "../../../domain/models/changelog-week.js";
import type {
  ChangelogReleasePageQuery,
  ChangelogReleasesPort,
} from "../changelog-releases/changelog-releases-port.js";
import type { ChangelogWeeksPort } from "../changelog-weeks/changelog-weeks-port.js";

/** The repository's stored changelog (specs/repo-changelog): its finished weeks and its releases. */
export class Changelog {
  constructor(
    private readonly repo: string,
    private readonly stored: {
      weeks: ChangelogWeeksPort;
      releases: ChangelogReleasesPort;
    },
  ) {}

  /** The finished weeks, newest first, those before `before` when it is given. */
  weeks(query: { before?: string; limit: number }): Promise<ChangelogWeek[]> {
    return this.stored.weeks.page(this.repo, query);
  }

  /** The releases, newest first. */
  releases(query: ChangelogReleasePageQuery): Promise<ChangelogRelease[]> {
    return this.stored.releases.page(this.repo, query);
  }

  latestRelease(): Promise<ChangelogRelease | null> {
    return this.stored.releases.latest(this.repo);
  }
}
