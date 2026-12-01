// The Secrets the new release's workloads cannot start without, read before anything is stopped: a missing one stops the upgrade here, while the running release still serves. The chart hands the list over (LORE_UPGRADE_CHECK_SECRETS, and the two lists that follow it in SETTINGS) and a Role that may read exactly those Secrets.
import { z } from "zod";

const RequiredSecretSchema = z.object({
  namespace: z.string().min(1),
  name: z.string().min(1),
  /** Left out for a Secret that only has to exist: an image pull Secret. */
  key: z.string().min(1).optional(),
  /** Keys that carry the same word here must hold the same value. */
  equals: z.string().min(1).optional(),
});

export type RequiredSecret = z.infer<typeof RequiredSecretSchema>;

export const SECRETS_HINT =
  "Nothing was changed. The Secrets and their keys are listed in deploy/install/README.md: create what is missing, then upgrade again";

const SETTINGS = [
  "LORE_UPGRADE_CHECK_SECRETS",
  "LORE_UPGRADE_CHECK_MORE_SECRETS",
  "LORE_UPGRADE_CHECK_INSTALL_SECRETS",
] as const;

type Env = Record<string, string | undefined>;

/** For each setting, in the order of SETTINGS: the namespaces its list names, in which the chart that hands the list over binds the check's account; null for a list that cannot be read. */
export function listNamespacesOf(env: Env): (string[] | null)[] {
  return SETTINGS.map((setting) => {
    const list = listOf(setting, env[setting]);

    return list.problems.length > 0
      ? null
      : [...new Set(list.required.map((one) => one.namespace))];
  });
}

/** The Secrets the settings name, each namespace, name and key once; a setting that is no such list is a problem by its name. */
export function requiredSecretsOf(env: Env): {
  required: RequiredSecret[];
  problems: string[];
} {
  const lists = SETTINGS.map((setting) => listOf(setting, env[setting]));
  const byPair = new Map<string, RequiredSecret>();

  for (const secret of lists.flatMap((list) => list.required)) {
    const pair = `${ref(secret)}#${secret.key ?? ""}`;

    byPair.set(pair, merged(byPair.get(pair), secret));
  }

  return {
    required: [...byPair.values()],
    problems: lists.flatMap((list) => list.problems),
  };
}

/** One key named twice keeps the value it must equal, whichever naming carried it. */
function merged(
  first: RequiredSecret | undefined,
  second: RequiredSecret,
): RequiredSecret {
  const equals = first?.equals ?? second.equals;

  return equals === undefined ? second : { ...second, equals };
}

function listOf(
  setting: string,
  raw: string | undefined,
): { required: RequiredSecret[]; problems: string[] } {
  if ((raw ?? "").trim() === "") {
    return { required: [], problems: [] };
  }
  const parsed = z.array(RequiredSecretSchema).safeParse(jsonOf(raw ?? ""));

  return parsed.success
    ? { required: parsed.data, problems: [] }
    : {
        required: [],
        problems: [`${setting} is not a list of Secrets to check`],
      };
}

function jsonOf(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export interface SecretCheckInput {
  required: readonly RequiredSecret[];
  apiUrl: string;
  token: string;
  fetch: typeof fetch;
}

/** What `data` of a Secret holds, or why it could not be read. */
type Held =
  | { kind: "data"; data: Record<string, string> }
  | { kind: "missing" }
  | { kind: "unreadable"; why: string };

/** Every problem with the required Secrets, in the order the chart listed them, followed by one line on what to do. No value is ever part of a problem. */
export async function checkRequiredSecrets(
  input: SecretCheckInput,
): Promise<string[]> {
  const held = await readAll(input);
  const problems = [
    ...unreadable(held),
    ...input.required.flatMap((secret) => keyProblem(secret, held)),
    ...unequal(input.required, held),
  ];

  return problems.length > 0 ? [...new Set(problems), SECRETS_HINT] : [];
}

async function readAll(input: SecretCheckInput): Promise<Map<string, Held>> {
  const refs = [...new Set(input.required.map(ref))];
  const read = await Promise.all(refs.map((one) => readSecret(input, one)));

  return new Map(refs.map((one, index) => [one, read[index]]));
}

async function readSecret(input: SecretCheckInput, one: string): Promise<Held> {
  const [namespace, name] = one.split("/");
  const url = `${input.apiUrl}/api/v1/namespaces/${encodeURIComponent(namespace)}/secrets/${encodeURIComponent(name)}`;

  try {
    const res = await input.fetch(url, {
      headers: { authorization: `Bearer ${input.token}` },
    });

    return await heldOf(res);
  } catch (err) {
    return {
      kind: "unreadable",
      why: err instanceof Error ? err.message : String(err),
    };
  }
}

async function heldOf(res: Response): Promise<Held> {
  if (res.status === 404) {
    return { kind: "missing" };
  }

  if (!res.ok) {
    return {
      kind: "unreadable",
      why: `the Kubernetes API answered ${res.status}`,
    };
  }
  const body = (await res.json()) as { data?: Record<string, string> };

  return { kind: "data", data: body.data ?? {} };
}

function unreadable(held: Map<string, Held>): string[] {
  return [...held].flatMap(([one, state]) =>
    state.kind === "unreadable"
      ? [`Secret ${one} could not be read: ${state.why}`]
      : [],
  );
}

function keyProblem(secret: RequiredSecret, held: Map<string, Held>): string[] {
  const state = held.get(ref(secret));

  if (state?.kind === "missing") {
    return [`Secret ${ref(secret)} is missing${keyNote(secret.key)}`];
  }

  return state?.kind === "data"
    ? heldKeyProblem(ref(secret), secret.key, state.data)
    : [];
}

function keyNote(key: string | undefined): string {
  return key === undefined ? "" : ` (key ${key})`;
}

function heldKeyProblem(
  secret: string,
  key: string | undefined,
  keys: Record<string, string>,
): string[] {
  if (key === undefined) {
    return [];
  }

  if (!(key in keys)) {
    return [`Secret ${secret} has no key ${key}`];
  }

  return keys[key] === "" ? [`Secret ${secret} has an empty key ${key}`] : [];
}

/** Two keys that must hold the same value and are both there with different ones. */
function unequal(
  required: readonly RequiredSecret[],
  held: Map<string, Held>,
): string[] {
  const groups = new Map<string, RequiredSecret[]>();

  for (const secret of required) {
    if (secret.equals !== undefined) {
      groups.set(secret.equals, [...(groups.get(secret.equals) ?? []), secret]);
    }
  }

  return [...groups.values()].flatMap((group) => unequalIn(group, held));
}

function unequalIn(group: RequiredSecret[], held: Map<string, Held>): string[] {
  const present = group.filter((secret) => valueOf(secret, held) !== undefined);
  const values = new Set(present.map((secret) => valueOf(secret, held)));

  return values.size > 1
    ? [`${present.map(keyRef).join(" and ")} must hold the same value`]
    : [];
}

function valueOf(
  secret: RequiredSecret,
  held: Map<string, Held>,
): string | undefined {
  const state = held.get(ref(secret));
  const value =
    state?.kind === "data" && secret.key !== undefined
      ? state.data[secret.key]
      : undefined;

  return value === "" ? undefined : value;
}

function ref(secret: { namespace: string; name: string }): string {
  return `${secret.namespace}/${secret.name}`;
}

function keyRef(secret: RequiredSecret): string {
  return `Secret ${ref(secret)} key ${secret.key}`;
}
