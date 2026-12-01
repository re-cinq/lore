import assert from "node:assert/strict";
import { test } from "node:test";
import { requiredSecretProblems } from "./required-secrets.mjs";

const HOOK = (weight) => ({
  "helm.sh/hook": "pre-upgrade",
  "helm.sh/hook-weight": String(weight),
});

function workload(namespace, env) {
  return {
    kind: "Deployment",
    metadata: { name: "app", namespace },
    spec: { template: { spec: { containers: [{ name: "app", env }] } } },
  };
}

const ref = (name, key, optional) => ({
  name: key.toUpperCase(),
  valueFrom: { secretKeyRef: { name, key, ...(optional ? { optional } : {}) } },
});

function check({
  own = [],
  more,
  weight = -5,
  account = "lore-api-upgrade-check",
}) {
  return [
    {
      kind: "Job",
      metadata: {
        name: "lore-api-upgrade-check",
        namespace: "lore-api",
        annotations: HOOK(weight),
      },
      spec: {
        template: {
          spec: {
            serviceAccountName: account,
            containers: [
              {
                name: "upgrade-check",
                env: [
                  {
                    name: "LORE_UPGRADE_CHECK_SECRETS",
                    value: JSON.stringify(own),
                  },
                  ref("github-app-credentials", "app-id", true),
                ],
              },
            ],
          },
        },
      },
    },
    ...(more
      ? [
          {
            kind: "ConfigMap",
            metadata: {
              name: "lore-upgrade-check-secrets",
              namespace: "lore-api",
              annotations: HOOK(-6),
            },
            data: { secrets: JSON.stringify(more) },
          },
        ]
      : []),
  ];
}

function access(
  namespace,
  names,
  { weight = -6, verbs = ["get"], name = "r" } = {},
) {
  return [
    {
      kind: "Role",
      metadata: { name, namespace, annotations: HOOK(weight) },
      rules: [
        {
          apiGroups: [""],
          resources: ["secrets"],
          resourceNames: names,
          verbs,
        },
      ],
    },
    {
      kind: "RoleBinding",
      metadata: { name, namespace, annotations: HOOK(weight) },
      roleRef: { kind: "Role", name },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "lore-api-upgrade-check",
          namespace: "lore-api",
        },
      ],
    },
  ];
}

const TOKEN = {
  namespace: "lore-api",
  name: "lore-gateway-token",
  key: "token",
};
const DB = { namespace: "lore-ui", name: "lore-db-password", key: "password" };
const COVERED = [
  workload("lore-api", [ref("lore-gateway-token", "token")]),
  workload("lore-ui", [ref("lore-db-password", "password")]),
  ...check({ own: [TOKEN], more: [DB] }),
  ...access("lore-api", ["lore-gateway-token"]),
  ...access("lore-ui", ["lore-db-password"]),
];

test("a render whose check reads every Secret its workloads need has no problem", () => {
  assert.deepEqual(requiredSecretProblems(COVERED, "lore"), []);
});

test("a render with no check Job is not judged", () => {
  assert.deepEqual(
    requiredSecretProblems([workload("lore-api", [ref("s", "k")])], "lore"),
    [],
  );
});

test("a Secret key a workload needs and the check does not read is a problem", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [...COVERED, workload("lore-api", [ref("lore-new-token", "token")])],
      "lore",
    ),
    [
      "a workload needs lore-api/lore-new-token key token, and the pre-upgrade check does not read it",
    ],
  );
});

test("an optional reference is not needed, and the check's own Job is not a workload", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [...COVERED, workload("lore-api", [ref("maybe", "k", true)])],
      "lore",
    ),
    [],
  );
});

test("a CronJob's pod and a Secret mounted whole count, in the release's namespace when none is given", () => {
  const cron = {
    kind: "CronJob",
    metadata: { name: "courier" },
    spec: {
      jobTemplate: {
        spec: {
          template: {
            spec: {
              containers: [],
              volumes: [{ secret: { secretName: "mounted" } }],
            },
          },
        },
      },
    },
  };

  assert.deepEqual(requiredSecretProblems([...COVERED, cron], "lore"), [
    "a workload needs lore/mounted (the Secret itself), and the pre-upgrade check does not read it",
  ]);
});

test("a key the check reads and no workload reads is a problem: it would stop an upgrade for nothing", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [
        workload("lore-api", [ref("lore-gateway-token", "token")]),
        ...check({ own: [TOKEN, { ...TOKEN, key: "other" }] }),
        ...access("lore-api", ["lore-gateway-token"]),
      ],
      "lore",
    ),
    [
      "the pre-upgrade check reads lore-api/lore-gateway-token key other, and no workload reads it",
    ],
  );
});

test("a Secret the check must read with no Role for its account is a problem", () => {
  assert.deepEqual(
    requiredSecretProblems(
      COVERED.filter(
        (object) =>
          object.metadata.namespace !== "lore-ui" ||
          object.kind === "Deployment",
      ),
      "lore",
    ),
    ["the check's account has no Role to get lore-ui/lore-db-password"],
  );
});

test("a Role that lets the check's account do more than get the Secrets it checks is a problem", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [
        ...COVERED,
        ...access("lore-ui", ["lore-other"], { name: "wide" }),
        ...access("lore-ui", ["lore-db-password"], {
          name: "lister",
          verbs: ["get", "list"],
        }),
      ],
      "lore",
    ),
    [
      "the check's account may read lore-ui/lore-other, which it does not check",
      "Role lore-ui/lister gives the check's account more than get on named Secrets and the removal of its own binding",
    ],
  );
});

test("the check's Role and list must be pre-upgrade hooks that run before the check, and the check before anything is stopped", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [
        workload("lore-api", [ref("lore-gateway-token", "token")]),
        ...check({ own: [TOKEN], weight: 0 }),
        ...access("lore-api", ["lore-gateway-token"], { weight: 0 }),
        {
          kind: "Job",
          metadata: {
            name: "lore-api-upgrade-cleanup",
            namespace: "lore-api",
            annotations: HOOK(0),
          },
        },
      ],
      "lore",
    ),
    [
      "Role lore-api/r does not run before the check (hook weight 0, the check's 0)",
      "RoleBinding lore-api/r does not run before the check (hook weight 0, the check's 0)",
      "the check (hook weight 0) does not run before lore-api-upgrade-cleanup (0)",
    ],
  );
});

test("a check that does not run as its own account is a problem", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [
        workload("lore-api", [ref("lore-gateway-token", "token")]),
        ...check({ own: [TOKEN], account: "lore-api" }),
        ...access("lore-api", ["lore-gateway-token"]),
      ],
      "lore",
    ),
    ["the check runs as lore-api, not as lore-api-upgrade-check"],
  );
});

test("a mounted Secret is covered key by key where the mount names items, and by any checked key where it is mounted whole", () => {
  const mounting = (volume) => ({
    kind: "Deployment",
    metadata: { name: "m", namespace: "lore-api" },
    spec: { template: { spec: { containers: [], volumes: [volume] } } },
  });
  const rest = [
    workload("lore-api", [ref("bundle", "unrelated")]),
    ...check({
      own: [{ namespace: "lore-api", name: "bundle", key: "unrelated" }],
    }),
    ...access("lore-api", ["bundle"]),
  ];
  const items = [{ key: "cert", path: "tls.crt" }];

  assert.deepEqual(
    [
      requiredSecretProblems(
        [...rest, mounting({ secret: { secretName: "bundle", items } })],
        "lore",
      ),
      requiredSecretProblems(
        [
          ...rest,
          mounting({
            projected: { sources: [{ secret: { name: "bundle", items } }] },
          }),
        ],
        "lore",
      ),
      requiredSecretProblems(
        [...rest, mounting({ secret: { secretName: "bundle" } })],
        "lore",
      ),
    ],
    [
      [
        "a workload needs lore-api/bundle key cert, and the pre-upgrade check does not read it",
      ],
      [
        "a workload needs lore-api/bundle key cert, and the pre-upgrade check does not read it",
      ],
      [],
    ],
  );
});

test("a key the check reads is fine when a workload reads it optionally", () => {
  assert.deepEqual(
    requiredSecretProblems(
      [
        workload("lore-api", [ref("lore-gateway-token", "token", true)]),
        ...check({ own: [TOKEN] }),
        ...access("lore-api", ["lore-gateway-token"]),
      ],
      "lore",
    ),
    [],
  );
});

test("an image pull Secret must be checked for existence, and a Role may let the check remove its own binding and no other", () => {
  const pulling = {
    kind: "Deployment",
    metadata: { name: "p", namespace: "lore-api" },
    spec: {
      template: {
        spec: { containers: [], imagePullSecrets: [{ name: "pull" }] },
      },
    },
  };
  const revoke = (name) => ({
    apiGroups: ["rbac.authorization.k8s.io"],
    resources: ["rolebindings"],
    resourceNames: [name],
    verbs: ["delete"],
  });
  const granted = (names, rule) => {
    const [role, binding] = access("lore-api", names);

    return [{ ...role, rules: [...role.rules, rule] }, binding];
  };
  const base = [
    workload("lore-api", [ref("lore-gateway-token", "token")]),
    pulling,
  ];

  assert.deepEqual(
    [
      requiredSecretProblems(
        [
          ...base,
          ...check({ own: [TOKEN] }),
          ...granted(["lore-gateway-token"], revoke("r")),
        ],
        "lore",
      ),
      requiredSecretProblems(
        [
          ...base,
          ...check({ own: [TOKEN, { namespace: "lore-api", name: "pull" }] }),
          ...granted(["lore-gateway-token", "pull"], revoke("r")),
        ],
        "lore",
      ),
      requiredSecretProblems(
        [
          ...base,
          ...check({ own: [TOKEN, { namespace: "lore-api", name: "pull" }] }),
          ...granted(["lore-gateway-token", "pull"], revoke("other")),
        ],
        "lore",
      ),
    ],
    [
      [
        "a workload needs lore-api/pull (the Secret itself), and the pre-upgrade check does not read it",
      ],
      [],
      [
        "Role lore-api/r gives the check's account more than get on named Secrets and the removal of its own binding",
      ],
    ],
  );
});
