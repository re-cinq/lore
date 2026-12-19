import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { adapterRefusal } from "@re-cinq/lore-server-core/outbound/oldest-adapter.js";

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

/** Answers every tool call with one line once lore-api names an oldest served release above this adapter's baked version (specs/npx-install FR-033). A refusal already known stops the call before it runs; the call that first learns of the header has run, and its answer is replaced too. */
export function refuseOldAdapter(
  server: McpServer,
  adapterVersion: string | undefined,
): void {
  const handlers = (
    server.server as unknown as { _requestHandlers: Map<string, Handler> }
  )._requestHandlers;
  const inner = handlers.get("tools/call");

  if (!inner) {
    return;
  }
  handlers.set("tools/call", async (request, extra) => {
    const known = adapterRefusal(adapterVersion);

    if (known) {
      return refusal(known);
    }

    return refusedAfter(await inner(request, extra), adapterVersion);
  });
}

/** The call that first learns of the header has run; its answer is replaced all the same. */
function refusedAfter(answer: unknown, adapterVersion: string | undefined) {
  const learned = adapterRefusal(adapterVersion);

  return learned ? refusal(learned) : answer;
}

function refusal(line: string) {
  return { isError: true, content: [{ type: "text", text: line }] };
}
