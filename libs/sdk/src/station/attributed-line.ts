// The {"source":{...},"event":<line>} envelope the agent subsystem wraps an output line in; Lore's telemetry sink peels it too (libs/shared work/agent-stream/unwrap-attribution.ts).

export interface AttributedLine {
  source: unknown;
  event: unknown;
}

export function isAttributedLine(value: unknown): value is AttributedLine {
  return (
    typeof value === "object" &&
    value !== null &&
    "source" in value &&
    "event" in value
  );
}
