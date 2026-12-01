// Holds the pre-upgrade check's list of Secrets to what a render's workloads
// read. The check stops an upgrade before lore-api is scaled to zero, so it
// must read every Secret key a pod cannot start without: a key a workload
// reads, not optionally, that the check does not read is a problem. So is a
// key the check reads that no workload needs (it would stop an upgrade for
// nothing), a Secret the check's account has no Role to get, a Role that gives
// that account more than get on the Secrets it checks, and a Role or list that
// is not in place before the check runs.

const CHECK = "lore-api-upgrade-check";
const LISTS = [
  "lore-upgrade-check-secrets",
  "lore-upgrade-check-install-secrets",
];
const STOPPERS = ["lore-api-upgrade-cleanup"];

function podOf(object) {
  if (["Deployment", "StatefulSet", "DaemonSet", "Job"].includes(object.kind)) {
    return object.spec?.template?.spec;
  }

  return object.kind === "CronJob"
    ? object.spec?.jobTemplate?.spec?.template?.spec
    : undefined;
}

const needed = (reference) => reference && reference.optional !== true;

/** Every Secret a pod cannot start without: { secret: "namespace/name", key }, key "*" where the whole Secret is read. */
function neededBy(pod, namespace, wanted = needed) {
  const containers = [...(pod.containers ?? []), ...(pod.initContainers ?? [])];
  const keys = containers.flatMap((container) =>
    (container.env ?? [])
      .map((entry) => entry.valueFrom?.secretKeyRef)
      .filter(wanted)
      .map((reference) => ({ name: reference.name, key: reference.key })),
  );
  // A mounted Secret: the keys its items name, or "*" (the Secret itself)
  // when it is mounted whole.
  const mounted = [
    ...containers.flatMap((container) =>
      (container.envFrom ?? []).map((entry) => entry.secretRef),
    ),
    ...(pod.volumes ?? []).map(
      (volume) =>
        volume.secret && {
          name: volume.secret.secretName,
          optional: volume.secret.optional,
          items: volume.secret.items,
        },
    ),
    ...(pod.volumes ?? []).flatMap((volume) =>
      (volume.projected?.sources ?? []).map((source) => source.secret),
    ),
    // A pull Secret has no optional form: the image cannot be pulled without it.
    ...(pod.imagePullSecrets ?? []),
  ]
    .filter(wanted)
    .flatMap((reference) =>
      (reference.items ?? [{ key: "*" }]).map((item) => ({
        name: reference.name,
        key: item.key,
      })),
    );

  return [...keys, ...mounted].map(({ name, key }) => ({
    secret: `${namespace}/${name}`,
    key,
  }));
}

const words = ({ secret, key }) =>
  key === "*" ? `${secret} (the Secret itself)` : `${secret} key ${key}`;
const unique = (items) => [...new Set(items)];
const weightOf = (object) =>
  Number(object.metadata?.annotations?.["helm.sh/hook-weight"] ?? 0);
const isUpgradeHook = (object) =>
  String(object.metadata?.annotations?.["helm.sh/hook"] ?? "")
    .split(",")
    .includes("pre-upgrade");

function listOf(job, objects) {
  const env = job.spec?.template?.spec?.containers?.[0]?.env ?? [];
  const own = env.find((entry) => entry.name === "LORE_UPGRADE_CHECK_SECRETS");
  const more = objects
    .filter(
      (object) =>
        object.kind === "ConfigMap" && LISTS.includes(object.metadata?.name),
    )
    .flatMap((object) => JSON.parse(object.data?.secrets ?? "[]"));

  return [...JSON.parse(own?.value ?? "[]"), ...more].map((item) => ({
    secret: `${item.namespace}/${item.name}`,
    key: item.key ?? "*",
  }));
}

/** The Roles bound to the check's account, each with the namespace it applies in. */
function grantsOf(objects, namespaceOf) {
  return objects
    .filter(
      (object) =>
        object.kind === "RoleBinding" &&
        (object.subjects ?? []).some(
          (subject) =>
            subject.kind === "ServiceAccount" && subject.name === CHECK,
        ),
    )
    .map((binding) => ({
      binding,
      namespace: namespaceOf(binding),
      role: objects.find(
        (object) =>
          object.kind === "Role" &&
          object.metadata?.name === binding.roleRef?.name &&
          namespaceOf(object) === namespaceOf(binding),
      ),
    }));
}

const narrow = (rule) =>
  JSON.stringify(rule.apiGroups) === '[""]' &&
  JSON.stringify(rule.resources) === '["secrets"]' &&
  JSON.stringify(rule.verbs) === '["get"]' &&
  (rule.resourceNames ?? []).length > 0;

/** The one other thing a Role may give: deleting the RoleBinding that binds it, so a failed check can give its rights up. */
const revokesItself = (rule, binding) =>
  JSON.stringify(rule.apiGroups) === '["rbac.authorization.k8s.io"]' &&
  JSON.stringify(rule.resources) === '["rolebindings"]' &&
  JSON.stringify(rule.verbs) === '["delete"]' &&
  JSON.stringify(rule.resourceNames) ===
    JSON.stringify([binding.metadata?.name]);

function accessProblems(grants, checked) {
  const readable = grants.flatMap(({ role, namespace }) =>
    (role?.rules ?? [])
      .filter(narrow)
      .flatMap((rule) => rule.resourceNames)
      .map((name) => `${namespace}/${name}`),
  );
  const secrets = unique(checked.map((item) => item.secret));

  return [
    ...secrets
      .filter((secret) => !readable.includes(secret))
      .map((secret) => `the check's account has no Role to get ${secret}`),
    ...unique(readable)
      .filter((secret) => !secrets.includes(secret))
      .map(
        (secret) =>
          `the check's account may read ${secret}, which it does not check`,
      ),
    ...grants
      .filter(
        ({ role, binding }) =>
          !role ||
          !(role.rules ?? []).every(
            (rule) => narrow(rule) || revokesItself(rule, binding),
          ),
      )
      .map(
        ({ binding, namespace }) =>
          `Role ${namespace}/${binding.roleRef?.name} gives the check's account more than get on named Secrets and the removal of its own binding`,
      ),
  ];
}

function orderProblems(job, objects, grants, namespaceOf) {
  const at = weightOf(job);
  const before = [
    ...grants.flatMap(({ role, binding }) => [role, binding]),
    ...objects.filter(
      (object) =>
        (object.kind === "ConfigMap" &&
          LISTS.includes(object.metadata?.name)) ||
        (object.kind === "ServiceAccount" && object.metadata?.name === CHECK),
    ),
  ].filter(Boolean);

  return [
    ...before
      .filter((object) => !isUpgradeHook(object) || weightOf(object) >= at)
      .map(
        (object) =>
          `${object.kind} ${namespaceOf(object)}/${object.metadata.name} does not run before the check (hook weight ${weightOf(object)}, the check's ${at})`,
      ),
    ...objects
      .filter(
        (object) =>
          object.kind === "Job" && STOPPERS.includes(object.metadata?.name),
      )
      .filter((stopper) => !isUpgradeHook(job) || weightOf(stopper) <= at)
      .map(
        (stopper) =>
          `the check (hook weight ${at}) does not run before ${stopper.metadata.name} (${weightOf(stopper)})`,
      ),
  ];
}

/** What is wrong between a render's workloads and its pre-upgrade check; empty when the render has no check Job. */
export function requiredSecretProblems(objects, releaseNamespace) {
  const namespaceOf = (object) =>
    object.metadata?.namespace ?? releaseNamespace;
  const job = objects.find(
    (object) => object.kind === "Job" && object.metadata?.name === CHECK,
  );

  if (!job) {
    return [];
  }
  const checked = listOf(job, objects);
  const required = objects
    .filter((object) => object !== job)
    .flatMap((object) => {
      const pod = podOf(object);

      return pod ? neededBy(pod, namespaceOf(object)) : [];
    });
  // A checked key covers the same key, and any checked key covers a Secret
  // that only has to exist; a Secret checked for existence covers no key.
  const covers = (item, reference) =>
    item.secret === reference.secret &&
    (reference.key === "*" || item.key === reference.key);
  const grants = grantsOf(objects, namespaceOf);
  const account = job.spec?.template?.spec?.serviceAccountName;
  // The station token is read optionally by the stations and checked all the
  // same, so a checked key must be read by a workload, needed or not.
  const read = objects
    .filter((object) => object !== job)
    .flatMap((object) => {
      const pod = podOf(object);

      return pod ? neededBy(pod, namespaceOf(object), Boolean) : [];
    });
  const unread = checked.filter(
    (item) =>
      !read.some(
        (reference) =>
          item.secret === reference.secret &&
          (item.key === "*" ||
            reference.key === "*" ||
            item.key === reference.key),
      ),
  );

  return [
    ...unique(
      required
        .filter((reference) => !checked.some((item) => covers(item, reference)))
        .map(words),
    ).map(
      (item) =>
        `a workload needs ${item}, and the pre-upgrade check does not read it`,
    ),
    ...unique(unread.map(words)).map(
      (item) => `the pre-upgrade check reads ${item}, and no workload reads it`,
    ),
    ...accessProblems(grants, checked),
    ...orderProblems(job, objects, grants, namespaceOf),
    ...(account === CHECK
      ? []
      : [`the check runs as ${account}, not as ${CHECK}`]),
  ];
}
