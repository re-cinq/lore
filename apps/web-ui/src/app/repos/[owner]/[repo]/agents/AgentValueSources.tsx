import SourceMark, { type AgentSource } from "./SourceMark";

/** Lists every value of one agent beside the layer it comes from; nothing for an agent the pack does not know. */
export default function AgentValueSources({
  sources,
}: {
  sources: Record<string, AgentSource> | undefined;
}) {
  if (!sources) {
    return null;
  }

  return (
    <details>
      <summary>Where each value comes from</summary>
      <SourceItems sources={sources} />
    </details>
  );
}

function SourceItems({ sources }: { sources: Record<string, AgentSource> }) {
  return (
    <ul>
      {Object.keys(sources)
        .sort()
        .map((key) => (
          <SourceItem key={key} name={key} source={sources[key]} />
        ))}
    </ul>
  );
}

function SourceItem({ name, source }: { name: string; source: AgentSource }) {
  return (
    <li>
      <code>{name}</code>
      <SourceMark source={source} />
    </li>
  );
}
