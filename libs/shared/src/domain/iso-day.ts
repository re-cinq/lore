// The day of an ISO timestamp, `2026-10-19` of `2026-10-19T10:00:00Z`: how the loops name a run or a post by its day.

const DAY_LENGTH = "2026-10-19".length;

export function isoDay(timestamp: string): string {
  return timestamp.slice(0, DAY_LENGTH);
}
