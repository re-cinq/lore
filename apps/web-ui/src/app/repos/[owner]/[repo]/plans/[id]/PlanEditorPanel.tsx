"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { PlanMeta } from "@re-cinq/planning-document";
import type { Doc } from "yjs";
import {
  PlanEditor,
  transportFor,
  type PlanEditorAdapters,
  type ProviderTransport,
  type RefineFailure,
} from "@re-cinq/planning-editor";
import { FormError } from "@/components/FormError";
import type { PlanStory } from "@/lib/api/plans";
import type { LiveSocketClient } from "@/lib/live-socket/client";
import { useLiveSocket } from "@/lib/live-socket/LiveSocketProvider";
import { planProvider } from "@/lib/live-socket/plan-provider";
import type { PlanPageState } from "@/lib/plan-page-state";
import type { PlanUser } from "@/lib/plan-user";
import type { PlanActions } from "./plan-actions";
import PlanBlockAnchor from "./PlanBlockAnchor";
import PlanMockup from "./PlanMockup";
import { PlanBodyLoading } from "./PlanDetailSkeleton";
import PlanOutlineFooter from "./PlanOutlineFooter";
import { useRefineAsk } from "./useRefineAsk";
import { reloadingWhenStale } from "@/lib/live-socket/stale-deployment";
import styles from "./PlanEditorPanel.module.scss";

interface PlanEditorPanelProps extends PlanActions {
  meta: PlanMeta;
  user: PlanUser;
  state: PlanPageState;
  prUrl: string | null;
  prNumber: number | null;
  prTitle: string | null;
  prUnresolvedThreads: number | null;
  /** The plan's user story, linked in the outline's actions. */
  story: PlanStory | null;
  /** Told which sections' refines failed, and why, each time that list changes. */
  onRefineFailures: (failures: readonly RefineFailure[]) => void;
}

interface ConnectedPlanProps extends PlanEditorPanelProps {
  transport: ProviderTransport;
  document: Doc;
}

type Connection =
  { transport: ProviderTransport; document: Doc } | { error: string };

export default function PlanEditorPanel(props: PlanEditorPanelProps) {
  const connection = usePlanConnection(props.meta, props.openSocket);

  if (!connection) {
    return <PlanBodyLoading label="Connecting…" />;
  }

  return "error" in connection ? (
    <FormError message={connection.error} />
  ) : (
    <ConnectedPlan
      {...props}
      transport={connection.transport}
      document={connection.document}
    />
  );
}

// An approved plan is read-only: lore-api's socket refuses writes to it already, and the editor says so instead of swallowing them.
function ConnectedPlan(props: ConnectedPlanProps) {
  const [canApprove, setCanApprove] = useState(false);
  const { meta, user, transport, document, refine, ...actions } = props;
  const { refusal, ask } = useRefineAsk(refine, props.state);
  const outline = { ...actions, canApprove, refusal, document };
  const onGeneratePrototype = () => rejectingRefusal(actions.generatePrototype);

  return (
    <>
      <PlanBlockAnchor />
      <FramedPlanEditor
        {...{ transport, user, onRefine: ask, onGeneratePrototype }}
        readOnly={meta.status === "approved"}
        validationPhase="approval"
        onValidation={(report) => setCanApprove(report.passed)}
        onRefineFailures={actions.onRefineFailures}
        outlineFooter={<PlanOutlineFooter {...outline} type={meta.type} />}
      />
    </>
  );
}

const SKETCH_ADAPTERS: PlanEditorAdapters = {
  renderMockup: (mockup) => <PlanMockup {...mockup} />,
};

// The editor shows a rejection under Generate prototype, as it does for a refused Refine.
async function rejectingRefusal(ask: PlanActions["generatePrototype"]) {
  const asked = await ask();

  if (asked.error) {
    throw new Error(asked.error);
  }
}

function FramedPlanEditor(props: ComponentProps<typeof PlanEditor>) {
  return (
    <div className={styles.editor}>
      <PlanEditor {...props} adapters={SKETCH_ADAPTERS} />
    </div>
  );
}

// One plan channel per mounted page on the tab's shared socket (ADR-048), closed on unmount; the socket itself outlives the page.
function usePlanConnection(
  meta: PlanMeta,
  openSocket: PlanActions["openSocket"],
): Connection | null {
  const client = useLiveSocket();
  const [connection, setConnection] = useState<Connection | null>(null);
  const latest = useLatest({ meta, openSocket });

  useEffect(
    () => openPlan(latest, client, setConnection),
    [meta.id, client, latest],
  );

  return connection;
}

type LatestPlan = {
  current: { meta: PlanMeta; openSocket: PlanActions["openSocket"] };
};

function openPlan(
  latest: LatestPlan,
  client: LiveSocketClient | null,
  setConnection: (connection: Connection) => void,
) {
  let closed = false;
  const opening = connectPlan(
    latest.current.meta,
    () => latest.current.openSocket(),
    client,
  );

  void opening.then((opened) => !closed && setConnection(opened));

  return () => {
    closed = true;
    void opening.then(
      (opened) => "transport" in opened && opened.transport.destroy(),
    );
  };
}

function useLatest<T>(value: T) {
  const latest = useRef(value);

  useEffect(() => {
    latest.current = value;
  });

  return latest;
}

const NO_SOCKET = "The live socket is not configured (LORE_WS_URL).";

// The first connect uses the token the socket came with (minted while the page rendered); every reconnect asks the server for a fresh one, so a channel outlives its ten-minute token.
async function connectPlan(
  meta: PlanMeta,
  openSocket: PlanActions["openSocket"],
  client: LiveSocketClient | null,
): Promise<Connection> {
  if (client === null) {
    return { error: NO_SOCKET };
  }
  const openSocketOrReload = reloadingWhenStale(openSocket);
  const socket = await openSocketOrReload();

  if ("error" in socket) {
    return socket;
  }
  const token = tokenSource(socket.token, openSocketOrReload);

  return planTransport(client, socket.documentName, meta, token);
}

/** `first` once, then a fresh token from `openSocket` on every call after. */
function tokenSource(
  first: string,
  openSocket: PlanActions["openSocket"],
): () => Promise<string> {
  let unused: string | null = first;

  return async () => {
    const token = unused;

    unused = null;

    if (token !== null) {
      return token;
    }
    const again = await openSocket();

    return "token" in again ? again.token : "";
  };
}

/** The editor's transport on a plan channel of the shared socket; destroying it tears the provider and its channel down together. */
function planTransport(
  client: LiveSocketClient,
  documentName: string,
  meta: PlanMeta,
  token: () => Promise<string>,
): { transport: ProviderTransport; document: Doc } {
  const plan = planProvider(client, documentName, token);
  const transport = transportFor(plan.provider, meta);

  // The editor's own teardown first (its subscriptions on the provider), then the provider and its channel; Hocuspocus's destroy tolerates the second call.
  return {
    document: plan.provider.document,
    transport: {
      ...transport,
      destroy: () => {
        transport.destroy();
        plan.destroy();
      },
    },
  };
}
