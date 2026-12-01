// Runs the required-Secrets check from inside the pre-upgrade Job: the list the chart handed over, read through the cluster's own API with the Job's service account.
import {
  checkRequiredSecrets,
  listNamespacesOf,
  requiredSecretsOf,
  SECRETS_HINT,
} from "./upgrade-check-secrets.js";

export interface SecretCheckRun {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  /** The Job's service account token, as the kubelet mounts it. */
  readToken: () => string;
}

/** One answer from the Kubernetes API gets ten seconds, like one answer from GitHub. */
const REQUEST_MS = 10_000;

/** The problems with the Secrets the release needs; empty when the chart handed over no list. A list that cannot be checked is a problem, never a pass, and the lists that can be read are checked all the same. */
export async function runSecretCheck(run: SecretCheckRun): Promise<string[]> {
  const { required, problems } = requiredSecretsOf(run.env);

  if (required.length === 0) {
    return problems;
  }
  const access = accessOf(run);
  const found =
    typeof access === "string"
      ? [`the required Secrets could not be checked: ${access}`, SECRETS_HINT]
      : await checkRequiredSecrets({
          required,
          ...access,
          fetch: timed(run.fetch),
        });

  return [...problems, ...found];
}

function accessOf(
  run: SecretCheckRun,
): { apiUrl: string; token: string } | string {
  const host = run.env.KUBERNETES_SERVICE_HOST;

  if (!host) {
    return "KUBERNETES_SERVICE_HOST is not set";
  }

  try {
    return {
      apiUrl: `https://${host.includes(":") ? `[${host}]` : host}:${run.env.KUBERNETES_SERVICE_PORT ?? "443"}`,
      token: run.readToken().trim(),
    };
  } catch (err) {
    return `the Job's service account token could not be read (${err instanceof Error ? err.message : String(err)})`;
  }
}

function timed(doFetch: typeof fetch): typeof fetch {
  return ((input, init) =>
    doFetch(input, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_MS),
    })) as typeof fetch;
}

/** The RoleBinding each chart makes for the list it hands over, in the order of the lists' settings: lore-api's chart for its own list, the platform chart for the other services', the install chart for the floor's and Utopia's. Each exists only in the namespaces its list names. */
const BINDING_OF_LIST = [
  "lore-api-upgrade-check",
  "lore-upgrade-check-secrets",
  "lore-upgrade-check-install-secrets",
];

/** Takes the check's own rights away: a failed check leaves its Roles behind until the next attempt, and they must then let nobody read a Secret. It asks only for the RoleBindings the charts made, lore-api's own last, because the cluster refuses a name the check has no right to, there or not. Answers one line for each of those that could not be removed, which a person must then delete; one that is already gone is removed. */
export async function revokeCheckAccess(
  run: SecretCheckRun,
): Promise<string[]> {
  const access = accessOf(run);
  const bindings = bindingsOf(run.env);
  const unknown = unknownBindings(run.env);

  if (typeof access === "string") {
    return bindings.length + unknown.length > 0 ? [`${KEPT}: ${access}`] : [];
  }
  const kept: string[] = [];

  for (const { namespace, name } of bindings) {
    kept.push(...(await deleteBinding(run.fetch, access, namespace, name)));
  }

  return [...kept, ...unknown];
}

/** One line for each list that cannot be read: the check cannot tell which namespaces that list's RoleBinding is in, so a person must look. */
function unknownBindings(env: SecretCheckRun["env"]): string[] {
  return listNamespacesOf(env).flatMap((namespaces, list) =>
    namespaces === null
      ? [
          `${KEPT}: every RoleBinding named ${BINDING_OF_LIST[list]}, in whichever namespace`,
        ]
      : [],
  );
}

/** What the check does about its own rights once it knows how it ended: nothing after a check that passed, which the upgrade removes with its rights; after one that failed and stays, it gives them up, and answers the lines of revokeCheckAccess. */
export async function giveUpAccessAfter(
  exitCode: number,
  run: SecretCheckRun,
): Promise<string[]> {
  return exitCode === 0 ? [] : revokeCheckAccess(run);
}

/** The RoleBindings the charts made for the lists in the environment, lore-api's own last. */
function bindingsOf(
  env: SecretCheckRun["env"],
): { namespace: string; name: string }[] {
  return listNamespacesOf(env)
    .map((namespaces, list) =>
      (namespaces ?? []).map((namespace) => ({
        namespace,
        name: BINDING_OF_LIST[list],
      })),
    )
    .reverse()
    .flat();
}

const KEPT =
  "the failed check could not give up its right to read Secrets, so delete its RoleBindings by hand";

/** Deletes one RoleBinding, trying a second time when the first try fails; gone already (404) is removed. */
async function deleteBinding(
  doFetch: typeof fetch,
  access: { apiUrl: string; token: string },
  namespace: string,
  name: string,
): Promise<string[]> {
  const url = `${access.apiUrl}/apis/rbac.authorization.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/rolebindings/${name}`;
  const remove = (): Promise<boolean> =>
    timed(doFetch)(url, {
      method: "DELETE",
      headers: { authorization: `Bearer ${access.token}` },
    }).then(
      (res) => res.ok || res.status === 404,
      () => false,
    );

  return (await remove()) || (await remove())
    ? []
    : [`${KEPT}: RoleBinding ${namespace}/${name}`];
}
