// Runs the required-Secrets check from inside the pre-upgrade Job: the list the chart handed over, read through the cluster's own API with the Job's service account.
import {
  checkRequiredSecrets,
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

/** The RoleBindings the chart gives the check's account, by the names the three charts use. */
const BINDINGS = [
  "lore-upgrade-check-install-secrets",
  "lore-upgrade-check-secrets",
  "lore-api-upgrade-check",
];

/** Takes the check's own rights away, in every namespace it was given any: a failed check leaves its Roles behind until the next attempt, and they must then let nobody read a Secret. Answers one line for each RoleBinding that could not be removed, which a person must then delete; a binding that is not there is removed. */
export async function revokeCheckAccess(
  run: SecretCheckRun,
): Promise<string[]> {
  const access = accessOf(run);
  const namespaces = [
    ...new Set(requiredSecretsOf(run.env).required.map((one) => one.namespace)),
  ];

  if (typeof access === "string") {
    return namespaces.length > 0 ? [`${KEPT}: ${access}`] : [];
  }
  const kept: string[] = [];

  for (const name of BINDINGS) {
    const remove = (namespace: string): Promise<string[]> =>
      deleteBinding(run.fetch, access, namespace, name);

    kept.push(...(await Promise.all(namespaces.map(remove))).flat());
  }

  return kept;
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
