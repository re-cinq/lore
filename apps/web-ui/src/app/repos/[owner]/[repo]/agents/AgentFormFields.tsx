// The agent form's individual fields. Split out so AgentForm itself reads as the shape of the request it builds rather than as every input in it.

import PromptEditor from "@/components/prompt-editor/PromptEditor";
import { KNOWN_MODELS } from "@/lib/agents-mirror";
import type { ListedModels } from "@/lib/agents-api";
import { modelOptionLabel } from "@/lib/model-option-label";
import { type AgentFormState, type PodResources } from "@/lib/agents-form";
import { SubmitButton } from "@/components/SubmitButton";
import styles from "./agents.module.css";
import { scopeNote } from "./agent-form-values";

/** Name is immutable after creation — it is the key the three precedence layers resolve by — so an existing agent shows it disabled and carries it in a hidden field. */
export function NameField({
  isNew,
  name,
}: {
  isNew: boolean;
  name: string;
}): React.ReactElement {
  if (isNew) {
    return <input name="name_input" placeholder="my-agent" required />;
  }

  return (
    <>
      <input type="hidden" name="name" value={name} />
      <input value={name} disabled />
    </>
  );
}

interface ModelFieldProps {
  selection: string;
  onSelect: (value: string) => void;
  customModel: string;
  listedModels: ListedModels | null;
}

/** A known model or a typed-in id. The custom box only exists while `Custom…` is selected, so a stale id can never be submitted alongside a picked one. */
export function ModelField(props: ModelFieldProps): React.ReactElement {
  return (
    <>
      <ModelSelect {...props} />
      {props.selection === "__custom__" && (
        <input
          name="model_custom"
          defaultValue={props.customModel}
          placeholder="model id (e.g. claude-opus-5-5)"
        />
      )}
    </>
  );
}

interface PodResourceProps {
  podResources: PodResources;
}

export function PodResourceFields({
  podResources,
}: PodResourceProps): React.ReactElement {
  return (
    <>
      <label>Pod resources</label>
      <ResourceGrid podResources={podResources} />
      <span className={styles.formNote}>
        Kubernetes quantities (e.g. <code>500m</code>, <code>4Gi</code>). Blank
        inherits the platform defaults shown as placeholders; the values are
        stored on this definition, so they survive releases.
      </span>
    </>
  );
}

interface ImageFieldsProps {
  image: string | null | undefined;
  defaultImage?: string;
  /** The approval PR is the repo-scoped two-key ceremony; the org default's image is gated by admin scope alone. */
  showApprovalPr: boolean;
}

export function ImageFields(props: ImageFieldsProps): React.ReactElement {
  const { image, defaultImage, showApprovalPr } = props;

  return (
    <>
      <label>Execution image (security-gated)</label>
      <input
        name="image"
        defaultValue={image ?? ""}
        placeholder={image ?? defaultImage ?? "(inherit default runner image)"}
      />
      <ImageNote defaultImage={defaultImage} showApprovalPr={showApprovalPr} />

      {showApprovalPr && (
        <>
          <label>Approval PR (only when changing the image)</label>
          <input name="approval_pr" placeholder="re-cinq/lore#123" />
        </>
      )}
    </>
  );
}

export function HiddenFields({
  repo,
  isNew,
  executionMode,
  reviewRequired,
}: {
  repo: string;
  isNew: boolean;
  executionMode: string;
  reviewRequired: string;
}): React.ReactElement {
  return (
    <>
      <input type="hidden" name="repo" value={repo} />
      <input type="hidden" name="is_new" value={isNew ? "1" : "0"} />
      <input type="hidden" name="execution_mode" value={executionMode} />
      <input type="hidden" name="review_required" value={reviewRequired} />
    </>
  );
}

export function ScopeNote({
  isNew,
  orgScope,
  inherited,
}: {
  isNew: boolean;
  orgScope: boolean;
  inherited: boolean;
}): React.ReactElement | null {
  if (isNew) {
    return null;
  }

  return (
    <p className={styles.formNote}>{scopeNote({ orgScope, inherited })}</p>
  );
}

export function FormActions({
  isNew,
  state,
}: {
  isNew: boolean;
  state: AgentFormState;
}): React.ReactElement {
  return (
    <div className={styles.formActions}>
      <SubmitButton pendingLabel={isNew ? "Creating…" : "Saving…"}>
        {isNew ? "Create agent" : "Save agent"}
      </SubmitButton>
      {state.twoKey && (
        <span className={styles.error}>image change needs an approval PR</span>
      )}
      {state.error && <span className={styles.error}>{state.error}</span>}
    </div>
  );
}

interface RunLimitsFieldsProps {
  timeoutMinutes: string | number | undefined;
  prompt: string | undefined;
  promptPlaceholder: string | undefined;
  promptInherited?: boolean;
}

/** How long a run may take and what it is told to do. Both fall back to the INHERITED value when left blank — the placeholder says so, because an empty field here means "use the org default", not "no timeout" or "no prompt". */
export function RunLimitsFields(props: RunLimitsFieldsProps) {
  const { timeoutMinutes, prompt, promptPlaceholder, promptInherited } = props;

  return (
    <>
      <TimeoutField timeoutMinutes={timeoutMinutes} />

      <label>Prompt</label>
      {promptInherited && (
        <span className="prompt-note">inherited from org</span>
      )}
      <PromptEditor
        name="prompt"
        defaultValue={prompt}
        placeholder={promptPlaceholder}
      />
    </>
  );
}

/** The picker itself: every known model plus the escape hatch that reveals the custom box. */
function ModelSelect(props: ModelFieldProps): React.ReactElement {
  return (
    <select
      name="model_select"
      value={props.selection}
      onChange={(e) => props.onSelect(e.target.value)}
    >
      <option value="">(inherit)</option>
      {KNOWN_MODELS.map((m) => (
        <option key={m.id} value={m.id}>
          {modelOptionLabel(m, props.listedModels)}
        </option>
      ))}
      <option value="__custom__">Custom…</option>
    </select>
  );
}

/** The requests/limits grid. Placeholders carry the PLATFORM defaults rather than prefilling them, so a definition that has chosen nothing stores nothing — and picks up a new default when the platform changes one. */
function ResourceGrid({ podResources }: PodResourceProps): React.ReactElement {
  return (
    <div className={styles.resourceGrid}>
      <ResourceGridHead />
      <ResourceRow
        label="Requests"
        prefix="requests"
        values={podResources.requests}
        placeholders={["250m", "512Mi", "2Gi"]}
      />
      <ResourceRow
        label="Limits"
        prefix="limits"
        values={podResources.limits}
        placeholders={["1", "1Gi", "4Gi"]}
      />
    </div>
  );
}

interface ResourceRowProps {
  label: string;
  prefix: string;
  values: PodResources["requests"];
  placeholders: [string, string, string];
}

/** One row of the requests/limits grid. Blank inherits the platform default, which is what the placeholder shows. */
function ResourceRow(props: ResourceRowProps): React.ReactElement {
  const { label, prefix, values, placeholders } = props;
  const fields = resourceFields(values, placeholders);

  return (
    <>
      <span className={styles.resourceHeading}>{label}</span>
      {fields.map(([field, value, placeholder]) => (
        <input
          key={field}
          name={`res_${prefix}_${field}`}
          defaultValue={value ?? ""}
          placeholder={placeholder}
        />
      ))}
    </>
  );
}

/** The grid's column headings. The leading empty cell is the row-label column, which has no heading of its own. */
function ResourceGridHead(): React.ReactElement {
  return (
    <>
      <span />
      <span className={styles.resourceHeading}>CPU</span>
      <span className={styles.resourceHeading}>Memory</span>
      <span className={styles.resourceHeading}>Ephemeral storage</span>
    </>
  );
}

/** The three quantities a row edits, paired with the platform default each shows when left blank. */
function resourceFields(
  values: PodResources["requests"],
  placeholders: [string, string, string],
): [string, string | undefined, string][] {
  return [
    ["cpu", values?.cpu, placeholders[0]],
    ["memory", values?.memory, placeholders[1]],
    ["ephemeral", values?.["ephemeral-storage"], placeholders[2]],
  ];
}

/** What blank means, and what changing it costs. The approval requirement is stated HERE rather than only enforced server-side, so the ceremony is visible before the save fails. */
function ImageNote(props: {
  defaultImage?: string;
  showApprovalPr: boolean;
}): React.ReactElement {
  const { defaultImage, showApprovalPr } = props;

  return (
    <span className={styles.formNote}>
      Inherits the default runner image
      {defaultImage ? (
        <>
          {" "}
          (<code>{defaultImage}</code>)
        </>
      ) : null}{" "}
      when blank.
      {showApprovalPr && <ApprovalPrNote />}
    </span>
  );
}

function ApprovalPrNote(): React.ReactElement {
  return (
    <>
      {" "}
      Changing it requires a CODEOWNERS-approved{" "}
      <code>dark-factory-approval</code> PR — reference it below.
    </>
  );
}

/** Blank means inherit rather than "no timeout", which the placeholder rather than the bounds is what says so. */
function TimeoutField({
  timeoutMinutes,
}: Pick<RunLimitsFieldsProps, "timeoutMinutes">) {
  return (
    <>
      <label>Timeout (minutes)</label>
      <input
        name="timeout_minutes"
        type="number"
        min={1}
        max={1440}
        defaultValue={timeoutMinutes}
        placeholder="(inherit)"
      />
    </>
  );
}
