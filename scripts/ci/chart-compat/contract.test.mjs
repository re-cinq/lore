// The check's own tests. For each kind of protected field, one test changes
// that field in a rendered copy and requires the comparison to report it: a
// field the comparison cannot see would let an upgrade break an install.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stringify } from "yaml";
import { acceptedProblems, additionProblems, judge } from "./accepted.mjs";
import {
  compareContracts,
  contractOf,
  identityOf,
  imageRepository,
  normalize,
  parseRender,
} from "./contract.mjs";

const RENDER = `
apiVersion: v1
kind: Namespace
metadata:
  name: lore-api
  labels:
    pod-security.kubernetes.io/enforce: restricted
    app.kubernetes.io/managed-by: Helm
  annotations:
    helm.sh/resource-policy: keep
    meta.helm.sh/release-name: lore-databases
---
apiVersion: v1
kind: Secret
metadata:
  name: lore-db-app
  namespace: lore-api
  annotations:
    helm.sh/resource-policy: keep
type: kubernetes.io/basic-auth
stringData:
  username: lore
  password: first-password
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: lore-migrations
  namespace: lore-ui
data:
  0001_init.sql: create table a ();
  0002_more.sql: create table b ();
  agent.yaml: |
    image: ghcr.io/re-cinq/lore-agent:v2.0.0
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: lore-dgraph
  namespace: lore-dgraph
  labels:
    helm.sh/chart: lore-platform-2.0.0
    app.kubernetes.io/version: 2.0.0
spec:
  serviceName: lore-dgraph
  selector:
    matchLabels: { app: lore-dgraph }
  template:
    metadata:
      labels: { app: lore-dgraph, app.kubernetes.io/version: 2.0.0 }
    spec:
      serviceAccountName: lore-dgraph
      containers:
        - name: alpha
          image: ghcr.io/re-cinq/lore-api:v2.0.0@sha256:${"a".repeat(64)}
          env:
            - name: LORE_RELEASE
              value: v2.0.0
            - name: LORE_AGENT_IMAGE
              value: ghcr.io/re-cinq/lore-agent:v2.0.0
            - name: LORE_DB_HOST
              value: lore-db-rw.lore-db.svc.cluster.local
            - name: LORE_DB_PASSWORD
              valueFrom:
                secretKeyRef: { name: lore-db-app, key: password }
          ports:
            - name: http
              containerPort: 8080
          volumeMounts:
            - name: config
              mountPath: /config
      volumes:
        - name: config
          configMap: { name: lore-dgraph-config }
  volumeClaimTemplates:
    - metadata: { name: data }
      spec:
        accessModes: [ReadWriteOnce]
        storageClassName: standard
        resources: { requests: { storage: 20Gi } }
---
apiVersion: v1
kind: Service
metadata:
  name: lore-api
  namespace: lore-api
spec:
  selector: { app: lore-api }
  ports:
    - name: http
      port: 80
      targetPort: 3001
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: lore-api
  namespace: lore-api
spec:
  ingressClassName: traefik
  tls:
    - hosts: [lore.example.com]
      secretName: lore-tls
  rules:
    - host: lore.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend: { service: { name: lore-api, port: { number: 80 } } }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: lore-api-upgrade
  namespace: lore-api
rules:
  - apiGroups: [apps]
    resources: [deployments/scale]
    verbs: [get, patch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: lore-api-upgrade
  namespace: lore-api
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: Role, name: lore-api-upgrade }
subjects:
  - kind: ServiceAccount
    name: lore-api-upgrade
    namespace: lore-api
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: lore-api
  namespace: lore-api
spec:
  podSelector: { matchLabels: { app: lore-api } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: traefik } }
          podSelector: { matchLabels: { app: traefik } }
        - ipBlock: { cidr: 10.0.0.0/8, except: [10.1.0.0/16] }
      ports:
        - protocol: TCP
          port: 3001
---
apiVersion: batch/v1
kind: Job
metadata:
  name: lore-migrate
  namespace: lore-ui
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "-5"
    helm.sh/hook-delete-policy: before-hook-creation
spec:
  template:
    spec:
      serviceAccountName: lore-migrate
      restartPolicy: Never
      containers:
        - name: migrate
          image: ghcr.io/re-cinq/lore-ui:v2.0.0
          envFrom:
            - secretRef: { name: lore-db-app }
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: lore-github-app
  namespace: lore-api
spec:
  refreshInterval: 1h
  secretStoreRef: { kind: ClusterSecretStore, name: gcp-secret-manager }
  target:
    name: lore-github-app
    creationPolicy: Owner
    template: { type: Opaque, data: { key: "{{ .private-key }}" } }
  data:
    - secretKey: private-key
      remoteRef: { key: lore-github-app-private-key }
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: agents.floor.re-cinq.com
spec:
  group: floor.re-cinq.com
  scope: Namespaced
  names: { kind: Agent, plural: agents }
  conversion: { strategy: None }
  versions:
    - name: v1
      served: true
      storage: true
      subresources: { status: {} }
      schema: { openAPIV3Schema: { type: object, properties: { spec: { type: object } } } }
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: lore-db
  namespace: lore-db
spec:
  instances: 1
  storage: { size: 20Gi, storageClass: standard }
  bootstrap:
    initdb: { database: lore, owner: lore, secret: { name: lore-db-app } }
---
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: lore-api
  namespace: lore-api
spec:
  selector: { matchLabels: { app: lore-api } }
  endpoints:
    - port: metrics
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: lore-floor-agent
rules:
  - apiGroups: [floor.re-cinq.com]
    resources: [agents]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: lore-floor-agent
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: lore-floor-agent }
subjects:
  - kind: ServiceAccount
    name: floor-agent
    namespace: lore-floor
---
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: lore-db
  namespace: lore-db
spec:
  retentionPolicy: 30d
  configuration:
    destinationPath: s3://backups/lore-db
---
apiVersion: postgresql.cnpg.io/v1
kind: ScheduledBackup
metadata:
  name: lore-db
  namespace: lore-db
spec:
  schedule: "0 0 2 * * *"
  method: plugin
  pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
  cluster: { name: lore-db }
`;

const baseline = () => parseRender(RENDER);

/** The differences the comparison reports after `change` edited one object of the render. */
function differencesAfter(kind, name, change) {
  const objects = baseline();
  const target = objects.find(
    (object) => object.kind === kind && object.metadata.name === name,
  );

  assert.ok(target, `the test render holds no ${kind} ${name}`);
  change(target, objects);

  return compareContracts(contractOf(baseline()), contractOf(objects));
}

const statefulSet = (object) => object.spec.template.spec;

describe("a render compared with itself", () => {
  it("has no difference", () => {
    assert.deepEqual(
      compareContracts(contractOf(baseline()), contractOf(baseline())),
      [],
    );
  });

  it("survives a round trip through YAML", () => {
    const again = parseRender(
      baseline()
        .map((object) => stringify(object))
        .join("---\n"),
    );

    assert.deepEqual(
      compareContracts(contractOf(baseline()), contractOf(again)),
      [],
    );
  });
});

describe("what the contract leaves out", () => {
  it("an image's tag and digest, with the release that names the same tag", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        const container = statefulSet(object).containers[0];

        container.image = `ghcr.io/re-cinq/lore-api:v2.1.0@sha256:${"b".repeat(64)}`;
        container.env[0].value = "v2.1.0";
      },
    );

    assert.deepEqual(differences, []);
  });

  it("the tag and digest of an image that has no release beside it", () => {
    const differences = differencesAfter("Job", "lore-migrate", (object) => {
      object.spec.template.spec.containers[0].image = `ghcr.io/re-cinq/lore-ui:v2.1.0@sha256:${"b".repeat(64)}`;
    });

    assert.deepEqual(differences, []);
  });

  it("the labels that carry a chart or application version", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        object.metadata.labels["helm.sh/chart"] = "lore-platform-2.1.0";
        object.metadata.labels["app.kubernetes.io/version"] = "2.1.0";
        object.spec.template.metadata.labels["app.kubernetes.io/version"] =
          "2.1.0";
      },
    );

    assert.deepEqual(differences, []);
  });

  it("the release and the agent image, when a release moves them with the image", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        const container = statefulSet(object).containers[0];

        container.image = "ghcr.io/re-cinq/lore-api:v2.1.0";
        container.env[0].value = "v2.1.0";
        container.env[1].value = `ghcr.io/re-cinq/lore-agent:v2.1.0@sha256:${"c".repeat(64)}`;
      },
    );

    assert.deepEqual(differences, []);
  });

  it("a status, which no chart sets", () => {
    const differences = differencesAfter("Namespace", "lore-api", (object) => {
      object.status = { phase: "Active" };
    });

    assert.deepEqual(differences, []);
  });

  it("the value of a Secret, which is never kept", () => {
    const differences = differencesAfter("Secret", "lore-db-app", (object) => {
      object.stringData.password = "another-password";
    });

    assert.deepEqual(differences, []);
    const secret = normalize(
      baseline().find((object) => object.kind === "Secret"),
    );

    assert.equal(JSON.stringify(secret).includes("first-password"), false);
    assert.deepEqual(secret.keys, ["password", "username"]);
  });
});

describe("what the contract keeps: a change to it is reported", () => {
  const cases = [
    [
      "a NetworkPolicy's protocol",
      "NetworkPolicy",
      "lore-api",
      (o) => (o.spec.ingress[0].ports[0].protocol = "UDP"),
    ],
    [
      "a NetworkPolicy's IP block",
      "NetworkPolicy",
      "lore-api",
      (o) => (o.spec.ingress[0].from[1].ipBlock.cidr = "0.0.0.0/0"),
    ],
    [
      "a NetworkPolicy's IP block exception",
      "NetworkPolicy",
      "lore-api",
      (o) => (o.spec.ingress[0].from[1].ipBlock.except = []),
    ],
    [
      "an ExternalSecret's template",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.target.template.type = "kubernetes.io/tls"),
    ],
    [
      "an ExternalSecret's secret key",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.data[0].secretKey = "key"),
    ],
    [
      "the ConfigMap a workload mounts",
      "StatefulSet",
      "lore-dgraph",
      (o) => (statefulSet(o).volumes[0].configMap.name = "other"),
    ],
    [
      "where a workload mounts a volume",
      "StatefulSet",
      "lore-dgraph",
      (o) => (statefulSet(o).containers[0].volumeMounts[0].mountPath = "/etc"),
    ],
    [
      "a RoleBinding subject's name",
      "RoleBinding",
      "lore-api-upgrade",
      (o) => (o.subjects[0].name = "default"),
    ],
    [
      "a ClusterRoleBinding subject's name",
      "ClusterRoleBinding",
      "lore-floor-agent",
      (o) => (o.subjects[0].name = "default"),
    ],
    [
      "a Service's port number",
      "Service",
      "lore-api",
      (o) => (o.spec.ports[0].port = 8080),
    ],
    [
      "a ServiceMonitor's endpoint",
      "ServiceMonitor",
      "lore-api",
      (o) => (o.spec.endpoints[0].port = "http"),
    ],
    [
      "a hook removed from an object",
      "Job",
      "lore-migrate",
      (o) => delete o.metadata.annotations["helm.sh/hook"],
    ],
    [
      "a database's name",
      "Cluster",
      "lore-db",
      (o) => (o.spec.bootstrap.initdb.database = "other"),
    ],
    [
      "a database's storage class",
      "Cluster",
      "lore-db",
      (o) => (o.spec.storage.storageClass = "premium"),
    ],
    [
      "a Namespace's owning release",
      "Namespace",
      "lore-api",
      (o) => (o.metadata.annotations["meta.helm.sh/release-name"] = "lore"),
    ],
    [
      "a Namespace's managed-by label",
      "Namespace",
      "lore-api",
      (o) => delete o.metadata.labels["app.kubernetes.io/managed-by"],
    ],
    [
      "a definition's storage version",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) => (o.spec.versions[0].storage = false),
    ],
    [
      "a definition's conversion",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) => (o.spec.conversion.strategy = "Webhook"),
    ],
    [
      "a definition's subresources",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) => delete o.spec.versions[0].subresources,
    ],
    [
      "an image tag inside a ConfigMap, which is content",
      "ConfigMap",
      "lore-migrations",
      (o) =>
        (o.data["agent.yaml"] = "image: ghcr.io/re-cinq/lore-agent:v2.1.0\n"),
    ],
    [
      "an object's API version",
      "Ingress",
      "lore-api",
      (o) => (o.apiVersion = "networking.k8s.io/v1beta1"),
    ],
    [
      "an object's kind",
      "Role",
      "lore-api-upgrade",
      (o) => (o.kind = "ClusterRole"),
      "any",
    ],
    [
      "a release that is not its image's tag",
      "StatefulSet",
      "lore-dgraph",
      (o) => (statefulSet(o).containers[0].env[0].value = "v9.9.9"),
    ],
    [
      "a release removed",
      "StatefulSet",
      "lore-dgraph",
      (o) => statefulSet(o).containers[0].env.splice(0, 1),
    ],
    [
      "a release left behind when the image moves",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (statefulSet(o).containers[0].image =
          "ghcr.io/re-cinq/lore-api:v2.1.0"),
    ],
    [
      "a ClusterRole rule",
      "ClusterRole",
      "lore-floor-agent",
      (o) => o.rules[0].verbs.push("delete"),
    ],
    [
      "a ClusterRoleBinding subject",
      "ClusterRoleBinding",
      "lore-floor-agent",
      (o) => (o.subjects[0].namespace = "default"),
    ],
    [
      "a ClusterRoleBinding's roleRef",
      "ClusterRoleBinding",
      "lore-floor-agent",
      (o) => (o.roleRef.name = "cluster-admin"),
    ],
    [
      "a backup's destination",
      "ObjectStore",
      "lore-db",
      (o) => (o.spec.configuration.destinationPath = "s3://other/lore-db"),
    ],
    [
      "a backup's retention",
      "ObjectStore",
      "lore-db",
      (o) => (o.spec.retentionPolicy = "1d"),
    ],
    [
      "a backup's schedule",
      "ScheduledBackup",
      "lore-db",
      (o) => (o.spec.schedule = "0 0 3 * * *"),
    ],
    [
      "a backup's plugin",
      "ScheduledBackup",
      "lore-db",
      (o) => (o.spec.pluginConfiguration.name = "other"),
    ],
    [
      "the cluster a backup is taken of",
      "ScheduledBackup",
      "lore-db",
      (o) => (o.spec.cluster.name = "floor-db"),
    ],
    [
      "an image moved to another repository",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (statefulSet(o).containers[0].image = "ghcr.io/other/lore-api:v2.0.0"),
    ],
    [
      "the agent image moved to another repository",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (statefulSet(o).containers[0].env[1].value =
          "ghcr.io/other/lore-agent:v2.0.0"),
    ],
    [
      "a selector label",
      "StatefulSet",
      "lore-dgraph",
      (o) => (o.spec.selector.matchLabels.app = "dgraph"),
    ],
    [
      "a pod template label",
      "StatefulSet",
      "lore-dgraph",
      (o) => (o.spec.template.metadata.labels.app = "dgraph"),
    ],
    [
      "a workload's ServiceAccount",
      "StatefulSet",
      "lore-dgraph",
      (o) => (statefulSet(o).serviceAccountName = "default"),
    ],
    [
      "a StatefulSet's serviceName",
      "StatefulSet",
      "lore-dgraph",
      (o) => (o.spec.serviceName = "dgraph"),
    ],
    [
      "a volume claim template's name",
      "StatefulSet",
      "lore-dgraph",
      (o) => (o.spec.volumeClaimTemplates[0].metadata.name = "storage"),
    ],
    [
      "a volume claim template's storage class",
      "StatefulSet",
      "lore-dgraph",
      (o) => (o.spec.volumeClaimTemplates[0].spec.storageClassName = "premium"),
    ],
    [
      "a volume claim template's size",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (o.spec.volumeClaimTemplates[0].spec.resources.requests.storage =
          "50Gi"),
    ],
    [
      "a volume claim template's access mode",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (o.spec.volumeClaimTemplates[0].spec.accessModes = ["ReadWriteMany"]),
    ],
    [
      "the Secret an environment variable reads",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (statefulSet(o).containers[0].env[3].valueFrom.secretKeyRef.name =
          "other"),
    ],
    [
      "a service address in an environment variable",
      "StatefulSet",
      "lore-dgraph",
      (o) =>
        (statefulSet(o).containers[0].env[2].value =
          "lore-db-rw.data.svc.cluster.local"),
    ],
    [
      "an environment variable removed",
      "StatefulSet",
      "lore-dgraph",
      (o) => statefulSet(o).containers[0].env.splice(2, 1),
    ],
    [
      "an environment variable added",
      "StatefulSet",
      "lore-dgraph",
      (o) => statefulSet(o).containers[0].env.push({ name: "NEW", value: "1" }),
    ],
    [
      "the order of environment variables",
      "StatefulSet",
      "lore-dgraph",
      (o) => statefulSet(o).containers[0].env.reverse(),
    ],
    [
      "a container port",
      "StatefulSet",
      "lore-dgraph",
      (o) => (statefulSet(o).containers[0].ports[0].containerPort = 9090),
    ],
    [
      "a Service's selector",
      "Service",
      "lore-api",
      (o) => (o.spec.selector.app = "api"),
    ],
    [
      "a Service's port",
      "Service",
      "lore-api",
      (o) => (o.spec.ports[0].targetPort = 3002),
    ],
    [
      "an Ingress host",
      "Ingress",
      "lore-api",
      (o) => (o.spec.rules[0].host = "other.example.com"),
    ],
    [
      "an Ingress backend",
      "Ingress",
      "lore-api",
      (o) => (o.spec.rules[0].http.paths[0].backend.service.name = "lore-ui"),
    ],
    [
      "an Ingress TLS secret",
      "Ingress",
      "lore-api",
      (o) => (o.spec.tls[0].secretName = "other-tls"),
    ],
    [
      "an Ingress class",
      "Ingress",
      "lore-api",
      (o) => (o.spec.ingressClassName = "nginx"),
    ],
    [
      "a Role rule",
      "Role",
      "lore-api-upgrade",
      (o) => o.rules[0].verbs.push("delete"),
    ],
    [
      "a RoleBinding subject's namespace",
      "RoleBinding",
      "lore-api-upgrade",
      (o) => (o.subjects[0].namespace = "default"),
    ],
    [
      "a RoleBinding's roleRef",
      "RoleBinding",
      "lore-api-upgrade",
      (o) => (o.roleRef.name = "admin"),
    ],
    [
      "a NetworkPolicy's pod selector",
      "NetworkPolicy",
      "lore-api",
      (o) => (o.spec.podSelector.matchLabels.app = "api"),
    ],
    [
      "a NetworkPolicy's namespace selector",
      "NetworkPolicy",
      "lore-api",
      (o) =>
        (o.spec.ingress[0].from[0].namespaceSelector.matchLabels[
          "kubernetes.io/metadata.name"
        ] = "nginx"),
    ],
    [
      "a NetworkPolicy's port",
      "NetworkPolicy",
      "lore-api",
      (o) => (o.spec.ingress[0].ports[0].port = 3002),
    ],
    [
      "a NetworkPolicy's direction",
      "NetworkPolicy",
      "lore-api",
      (o) => o.spec.policyTypes.push("Egress"),
    ],
    [
      "a NetworkPolicy peer split in two, which admits more",
      "NetworkPolicy",
      "lore-api",
      (o) =>
        (o.spec.ingress[0].from = [
          { namespaceSelector: o.spec.ingress[0].from[0].namespaceSelector },
          { podSelector: o.spec.ingress[0].from[0].podSelector },
        ]),
    ],
    [
      "a hook's events",
      "Job",
      "lore-migrate",
      (o) => (o.metadata.annotations["helm.sh/hook"] = "pre-install"),
    ],
    [
      "a hook's weight",
      "Job",
      "lore-migrate",
      (o) => (o.metadata.annotations["helm.sh/hook-weight"] = "5"),
    ],
    [
      "a hook's delete policy",
      "Job",
      "lore-migrate",
      (o) =>
        (o.metadata.annotations["helm.sh/hook-delete-policy"] =
          "hook-succeeded"),
    ],
    [
      "a hook Job's ServiceAccount",
      "Job",
      "lore-migrate",
      (o) => (o.spec.template.spec.serviceAccountName = "default"),
    ],
    [
      "the Secret a hook Job reads",
      "Job",
      "lore-migrate",
      (o) =>
        (o.spec.template.spec.containers[0].envFrom[0].secretRef.name =
          "other"),
    ],
    [
      "an ExternalSecret's target",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.target.name = "other"),
    ],
    [
      "an ExternalSecret's creation policy",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.target.creationPolicy = "Merge"),
    ],
    [
      "an ExternalSecret's store",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.secretStoreRef.name = "vault"),
    ],
    [
      "an ExternalSecret's remote key",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.data[0].remoteRef.key = "other"),
    ],
    [
      "an ExternalSecret's refresh interval",
      "ExternalSecret",
      "lore-github-app",
      (o) => (o.spec.refreshInterval = "24h"),
    ],
    [
      "a definition's served version",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) => (o.spec.versions[0].served = false),
    ],
    [
      "a definition's schema",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) =>
        (o.spec.versions[0].schema.openAPIV3Schema.properties.spec.type =
          "string"),
    ],
    [
      "a definition's scope",
      "CustomResourceDefinition",
      "agents.floor.re-cinq.com",
      (o) => (o.spec.scope = "Cluster"),
    ],
    [
      "a ServiceMonitor's selector",
      "ServiceMonitor",
      "lore-api",
      (o) => (o.spec.selector.matchLabels.app = "api"),
    ],
    [
      "a database's bootstrap owner",
      "Cluster",
      "lore-db",
      (o) => (o.spec.bootstrap.initdb.owner = "postgres"),
    ],
    [
      "a database's credentials Secret",
      "Cluster",
      "lore-db",
      (o) => (o.spec.bootstrap.initdb.secret.name = "other"),
    ],
    [
      "a database's instances",
      "Cluster",
      "lore-db",
      (o) => (o.spec.instances = 3),
    ],
    [
      "a database's storage size",
      "Cluster",
      "lore-db",
      (o) => (o.spec.storage.size = "10Gi"),
    ],
    ["a Secret's type", "Secret", "lore-db-app", (o) => (o.type = "Opaque")],
    [
      "a Secret's key added",
      "Secret",
      "lore-db-app",
      (o) => (o.stringData.uri = "postgres://"),
    ],
    [
      "a Secret's key removed",
      "Secret",
      "lore-db-app",
      (o) => delete o.stringData.username,
    ],
    [
      "a Secret's keep annotation",
      "Secret",
      "lore-db-app",
      (o) => delete o.metadata.annotations["helm.sh/resource-policy"],
    ],
    [
      "a Namespace's keep annotation",
      "Namespace",
      "lore-api",
      (o) => delete o.metadata.annotations["helm.sh/resource-policy"],
    ],
    [
      "a Namespace's Pod Security label",
      "Namespace",
      "lore-api",
      (o) =>
        (o.metadata.labels["pod-security.kubernetes.io/enforce"] =
          "privileged"),
    ],
    [
      "a migration's content",
      "ConfigMap",
      "lore-migrations",
      (o) => (o.data["0001_init.sql"] = "drop table a;"),
    ],
    [
      "a migration removed",
      "ConfigMap",
      "lore-migrations",
      (o) => delete o.data["0002_more.sql"],
    ],
    [
      "a migration added",
      "ConfigMap",
      "lore-migrations",
      (o) => (o.data["0003_new.sql"] = "create table c ();"),
    ],
  ];

  for (const [title, kind, name, change, scope] of cases) {
    it(title, () => {
      const differences = differencesAfter(
        kind,
        name,
        (object) => void change(object),
      );

      assert.notEqual(
        differences.length,
        0,
        `${title}: the comparison reported nothing`,
      );

      if (scope !== "any") {
        for (const difference of differences) {
          assert.match(difference.object, new RegExp(` ${kind} `));
        }
      }
    });
  }

  it("an object removed", () => {
    const differences = differencesAfter(
      "Service",
      "lore-api",
      (object, objects) => void objects.splice(objects.indexOf(object), 1),
    );

    assert.deepEqual(differences, [
      { object: "v1 Service lore-api/lore-api", path: "", change: "removed" },
    ]);
  });

  it("an object renamed, as one removed and one added", () => {
    const differences = differencesAfter(
      "Service",
      "lore-api",
      (object) => void (object.metadata.name = "api"),
    );

    assert.deepEqual(
      differences.map(
        (difference) => `${difference.change} ${difference.object}`,
      ),
      ["added v1 Service lore-api/api", "removed v1 Service lore-api/lore-api"],
    );
  });

  it("an object moved to another namespace", () => {
    const differences = differencesAfter(
      "Service",
      "lore-api",
      (object) => void (object.metadata.namespace = "dev-lore-api"),
    );

    assert.equal(differences.length, 2);
  });

  it("an object added, with its whole manifest", () => {
    const added = {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "new", namespace: "lore-api" },
      data: { a: "1" },
    };
    const differences = differencesAfter(
      "Service",
      "lore-api",
      (_object, objects) => void objects.push(added),
    );

    assert.deepEqual(differences, [
      {
        object: "v1 ConfigMap lore-api/new",
        path: "",
        change: "added",
        after: added,
      },
    ]);
  });
});

describe("how a difference is located", () => {
  it("one more environment variable reports that variable and no other", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        statefulSet(object).containers[0].env.splice(1, 0, {
          name: "GITHUB_ORG",
          value: "acme",
        });
      },
    );

    assert.deepEqual(differences, [
      {
        object: "apps/v1 StatefulSet lore-dgraph/lore-dgraph",
        path: "/spec/template/spec/containers/name=alpha/env/name=GITHUB_ORG",
        change: "added",
        index: 1,
        after: { name: "GITHUB_ORG", value: "acme" },
      },
    ]);
  });

  it("the same variable added at another place is another difference", () => {
    const addedAt = (place) =>
      differencesAfter("StatefulSet", "lore-dgraph", (object) => {
        statefulSet(object).containers[0].env.splice(place, 0, {
          name: "GITHUB_ORG",
          value: "acme",
        });
      });

    assert.notDeepEqual(addedAt(1), addedAt(3));
    assert.equal(addedAt(3)[0].index, 3);
  });

  it("a removed variable carries the place it had", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        statefulSet(object).containers[0].env.splice(2, 1);
      },
    );

    assert.equal(differences.length, 1);
    assert.equal(differences[0].change, "removed");
    assert.equal(differences[0].index, 2);
  });

  it("the same environment variables in another order are one reordered difference", () => {
    const differences = differencesAfter(
      "StatefulSet",
      "lore-dgraph",
      (object) => {
        statefulSet(object).containers[0].env.reverse();
      },
    );

    assert.equal(differences.length, 1);
    assert.equal(differences[0].change, "reordered");
    assert.equal(
      differences[0].path,
      "/spec/template/spec/containers/name=alpha/env",
    );
    assert.deepEqual(differences[0].after, [
      "LORE_DB_PASSWORD",
      "LORE_DB_HOST",
      "LORE_AGENT_IMAGE",
      "LORE_RELEASE",
    ]);
  });

  it("a label key with a slash is one step of the path", () => {
    const differences = differencesAfter("Namespace", "lore-api", (object) => {
      object.metadata.labels["pod-security.kubernetes.io/enforce"] = "baseline";
    });

    assert.equal(
      differences[0].path,
      "/metadata/labels/pod-security.kubernetes.io~1enforce",
    );
  });
});

describe("reading a render", () => {
  it("skips the empty documents Helm leaves between templates", () => {
    assert.equal(
      parseRender(
        "---\n---\n# Source: x\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: { name: a }\n",
      ).length,
      1,
    );
  });

  it("refuses a document that is no object", () => {
    assert.throws(() => parseRender("just: text\n"), /no Kubernetes object/);
  });

  it("refuses one identity rendered twice", () => {
    const twice =
      "apiVersion: v1\nkind: ConfigMap\nmetadata: { name: a }\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: { name: a }\n";

    assert.throws(() => contractOf(parseRender(twice)), /twice/);
  });

  it("names an object by API version, kind, namespace and name", () => {
    assert.equal(
      identityOf({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "a", namespace: "b" },
      }),
      "apps/v1 Deployment b/a",
    );
  });

  it("reads an image's repository whatever follows it, and leaves other text alone", () => {
    assert.equal(
      imageRepository("ghcr.io/re-cinq/lore-api:v2.0.0"),
      "ghcr.io/re-cinq/lore-api",
    );
    assert.equal(
      imageRepository(`ghcr.io/re-cinq/lore-api@sha256:${"a".repeat(64)}`),
      "ghcr.io/re-cinq/lore-api",
    );
    assert.equal(
      imageRepository("localhost:5000/lore-api:dev"),
      "localhost:5000/lore-api",
    );
    assert.equal(imageRepository("not an image"), "not an image");
  });
});

describe("accepted differences", () => {
  const difference = {
    object: "batch/v1 Job a/check",
    path: "/spec/activeDeadlineSeconds",
    change: "added",
    after: 240,
  };
  const entry = {
    ...difference,
    fixtures: ["one"],
    reason: "The check gets a time limit of its own.",
  };

  it("a difference written down passes", () => {
    assert.deepEqual(judge([difference], [entry], "one"), {
      unexpected: [],
      stale: [],
    });
  });

  it("a difference not written down is unexpected", () => {
    assert.deepEqual(judge([difference], [], "one").unexpected, [difference]);
  });

  it("a difference written down with another value is unexpected, and the entry stale", () => {
    const result = judge([{ ...difference, after: 600 }], [entry], "one");

    assert.equal(result.unexpected.length, 1);
    assert.equal(result.stale.length, 1);
  });

  it("a difference written down for another fixture is unexpected", () => {
    assert.equal(judge([difference], [entry], "two").unexpected.length, 1);
  });

  it("an entry that is no longer found is stale", () => {
    assert.deepEqual(judge([], [entry], "one").stale, [entry]);
  });

  it("an entry at another place of a list does not match", () => {
    const placed = { ...difference, index: 1 };

    assert.equal(
      judge([{ ...placed, index: 3 }], [{ ...entry, index: 1 }], "one")
        .unexpected.length,
      1,
    );
    assert.deepEqual(judge([placed], [{ ...entry, index: 1 }], "one"), {
      unexpected: [],
      stale: [],
    });
  });

  describe("an added object, once accepted", () => {
    const manifest = {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "dashboard", namespace: "a" },
      data: { a: "1" },
    };
    const added = {
      object: "v1 ConfigMap a/dashboard",
      path: "",
      change: "added",
      after: manifest,
    };
    const accepted = {
      object: added.object,
      change: "added",
      after: manifest,
      fixtures: ["one"],
      reason: "A dashboard nothing else reads.",
    };

    it("passes while the fixture renders it as written", () => {
      assert.deepEqual(judge([added], [accepted], "one"), {
        unexpected: [],
        stale: [],
      });
    });

    it("fails when the fixture no longer renders it", () => {
      assert.deepEqual(judge([], [accepted], "one").stale, [accepted]);
    });

    it("fails when it changed", () => {
      const changed = { ...added, after: { ...manifest, data: { a: "2" } } };
      const result = judge([changed], [accepted], "one");

      assert.equal(result.unexpected.length, 1);
      assert.equal(result.stale.length, 1);
    });

    it("is refused without its manifest", () => {
      const { after: _after, ...bare } = accepted;

      assert.match(acceptedProblems([bare], ["one"]).join(), /manifest/);
    });

    it("needs a justification when it keeps data, opens a door or is cluster-wide", () => {
      for (const kind of [
        "postgresql.cnpg.io/v1 Cluster a/db",
        "v1 PersistentVolumeClaim a/data",
        "apps/v1 StatefulSet a/store",
        "networking.k8s.io/v1 Ingress a/door",
        "rbac.authorization.k8s.io/v1 ClusterRole /wide",
        "rbac.authorization.k8s.io/v1 ClusterRoleBinding /wide",
      ]) {
        const stateful = { ...accepted, object: kind };

        assert.match(
          acceptedProblems([stateful], ["one"]).join(),
          /without a justification/,
          kind,
        );
        assert.deepEqual(
          acceptedProblems(
            [
              {
                ...stateful,
                justification: "Nothing existing can hold this data.",
              },
            ],
            ["one"],
          ),
          [],
        );
      }
    });
  });

  it("an entry without a reason, a change, an object or fixtures is refused", () => {
    assert.deepEqual(acceptedProblems([entry], ["one"]), []);
    assert.match(
      acceptedProblems([{ ...entry, reason: "ok" }], ["one"]).join(),
      /no reason/,
    );
    assert.match(
      acceptedProblems([{ ...entry, change: "whatever" }], ["one"]).join(),
      /no change/,
    );
    assert.match(
      acceptedProblems([{ ...entry, object: "" }], ["one"]).join(),
      /no object/,
    );
    assert.match(
      acceptedProblems([{ ...entry, fixtures: [] }], ["one"]).join(),
      /no fixtures/,
    );
    assert.match(
      acceptedProblems([{ ...entry, fixtures: "all" }], ["one"]).join(),
      /no fixtures/,
    );
    assert.match(
      acceptedProblems([{ ...entry, fixtures: ["gone"] }], ["one"]).join(),
      /does not exist/,
    );
    assert.match(acceptedProblems({}, ["one"]).join(), /not a list/);
  });
});

describe("an added object that is unsafe whatever its reason", () => {
  const job = (account) => ({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: "copy", namespace: "a" },
    spec: { template: { spec: { serviceAccountName: account } } },
  });
  const account = (name, namespace = "a") => ({
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: { name, namespace },
  });
  const role = (verbs, resources = ["secrets"]) => ({
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "Role",
    metadata: { name: "copy", namespace: "a" },
    rules: [{ apiGroups: [""], resources, verbs }],
  });
  const secret = (password) => ({
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "generated", namespace: "a" },
    stringData: { password },
  });

  it("a Role that may create Secrets", () => {
    assert.match(
      additionProblems(role(["create"]), []).join(),
      /create Secrets/,
    );
    assert.match(additionProblems(role(["*"]), []).join(), /create Secrets/);
    assert.match(
      additionProblems(role(["create"], ["*"]), []).join(),
      /create Secrets/,
    );
    assert.deepEqual(
      additionProblems(role(["get", "update", "patch"]), []),
      [],
    );
    assert.deepEqual(
      additionProblems(role(["create"], ["configmaps"]), []),
      [],
    );
  });

  it("a ClusterRole that may create Secrets", () => {
    assert.match(
      additionProblems({ ...role(["create"]), kind: "ClusterRole" }, []).join(),
      /create Secrets/,
    );
  });

  it("a CronJob without a ServiceAccount of its own, or sharing one with another CronJob", () => {
    const cron = (name, serviceAccountName) => ({
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name, namespace: "a" },
      spec: {
        jobTemplate: { spec: { template: { spec: { serviceAccountName } } } },
      },
    });
    const added = cron("copy", "copy");
    const other = cron("sweep", "copy");

    assert.match(
      additionProblems(cron("copy", undefined), []).join(),
      /of its own/,
    );
    assert.match(
      additionProblems(cron("copy", "default"), []).join(),
      /of its own/,
    );
    assert.deepEqual(additionProblems(added, [added, account("copy")]), []);
    assert.match(
      additionProblems(added, [added, other, account("copy")]).join(),
      /shared with CronJob sweep/,
    );
  });

  it("a Job without a ServiceAccount of its own", () => {
    assert.match(additionProblems(job(undefined), []).join(), /of its own/);
    assert.match(additionProblems(job("default"), []).join(), /of its own/);

    const added = job("lore-api");
    const deployment = {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "lore-api", namespace: "a" },
      spec: { template: { spec: { serviceAccountName: "lore-api" } } },
    };

    assert.match(
      additionProblems(added, [added, deployment, account("lore-api")]).join(),
      /shared with Deployment lore-api/,
    );
    assert.deepEqual(
      additionProblems(job("copy"), [deployment, account("copy")]),
      [],
    );
    assert.match(
      additionProblems(job("copy"), [deployment]).join(),
      /not rendered with it/,
    );
    assert.match(
      additionProblems(job("copy"), [account("copy", "b")]).join(),
      /not rendered with it/,
    );
  });

  it("a Job whose ServiceAccount holds a cluster-wide role", () => {
    const added = job("copy");
    const binding = (namespace) => ({
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: { name: "copy" },
      subjects: [{ kind: "ServiceAccount", name: "copy", namespace }],
    });

    assert.match(
      additionProblems(added, [added, account("copy"), binding("a")]).join(),
      /cluster-wide role/,
    );
    assert.deepEqual(
      additionProblems(added, [added, account("copy"), binding("b")]),
      [],
    );
  });

  it("a Secret whose value is generated at each render", () => {
    assert.match(
      additionProblems(secret("first"), [], secret("second")).join(),
      /every upgrade would change it/,
    );
    assert.match(
      additionProblems(secret("first"), [], undefined).join(),
      /every upgrade would change it/,
    );
    assert.deepEqual(additionProblems(secret("same"), [], secret("same")), []);
  });

  it("a ConfigMap is none of these", () => {
    assert.deepEqual(
      additionProblems(
        { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "a" } },
        [],
      ),
      [],
    );
  });
});
