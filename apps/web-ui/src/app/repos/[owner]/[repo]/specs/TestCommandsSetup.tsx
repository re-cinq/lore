import { TEST_COMMAND_SETUP_PROMPT } from "@/lib/test-command-setup-prompt";
import CollapsibleCard from "@/components/CollapsibleCard";
import CopyableMarkdown from "@/components/CopyableMarkdown";

/** Setup prompt to wire repo's tests into traceability graph; folded closed by default. */
export default function TestCommandsSetup() {
  return (
    <CollapsibleCard title="Set up test commands">
      <p className="meta">
        Copy this prompt and run it with Claude in your repo to generate{" "}
        <code>.lore/test-commands.yml</code>.
      </p>
      <CopyableMarkdown markdown={TEST_COMMAND_SETUP_PROMPT} />
    </CollapsibleCard>
  );
}
