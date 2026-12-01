// The accepted differences: every way this tree's contract may differ from the
// baseline's, each written down with its reason in accepted-changes.yaml. The
// check passes only when the differences it finds for a fixture are exactly the
// ones written there for that fixture, so a change to a protected field needs a
// change to that file in the same pull request, where a reviewer reads it.
//
// An added object is written down whole: `after` in the entry, or `afterFile`
// naming a manifest under accepted/. From then on it is held like any object of
// the baseline: gone or changed in a fixture that lists it, and the check fails.

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameDifference(entry, difference) {
  return (
    entry.object === difference.object &&
    (entry.path ?? "") === difference.path &&
    entry.change === difference.change &&
    entry.index === difference.index &&
    sameValue(entry.before, difference.before) &&
    sameValue(entry.after, difference.after)
  );
}

/** Kinds that keep data or open a door: an entry that adds one says why it must. */
const NEEDS_JUSTIFICATION = [
  "Cluster",
  "PersistentVolumeClaim",
  "StatefulSet",
  "Ingress",
  "ClusterRole",
  "ClusterRoleBinding",
];

function kindOf(identity) {
  return String(identity).split(" ")[1];
}

/** What is wrong with the accepted file itself, before any render is read. */
export function acceptedProblems(accepted, fixtureNames) {
  const problems = [];

  if (!Array.isArray(accepted)) {
    return ["accepted-changes.yaml is not a list"];
  }

  accepted.forEach((entry, index) => {
    const where = `entry ${index + 1}`;

    if (typeof entry?.object !== "string" || entry.object === "") {
      problems.push(`${where} names no object`);
    }

    if (!["added", "removed", "changed", "reordered"].includes(entry?.change)) {
      problems.push(
        `${where} has no change of added, removed, changed or reordered`,
      );
    }

    if (typeof entry?.reason !== "string" || entry.reason.trim().length < 20) {
      problems.push(`${where} gives no reason`);
    }

    if (!(Array.isArray(entry?.fixtures) && entry.fixtures.length > 0)) {
      problems.push(`${where} names no fixtures`);
    }

    for (const name of Array.isArray(entry?.fixtures) ? entry.fixtures : []) {
      if (!fixtureNames.includes(name)) {
        problems.push(
          `${where} names the fixture ${name}, which does not exist`,
        );
      }
    }

    const wholeObject = (entry?.path ?? "") === "";

    if (entry?.change === "added" && wholeObject) {
      if (entry.after === undefined) {
        problems.push(
          `${where} adds an object without its manifest (after or afterFile)`,
        );
      }

      if (
        NEEDS_JUSTIFICATION.includes(kindOf(entry.object)) &&
        !(
          typeof entry.justification === "string" &&
          entry.justification.trim().length >= 20
        )
      ) {
        problems.push(
          `${where} adds a ${kindOf(entry.object)} without a justification`,
        );
      }
    }
  });

  return problems;
}

/**
 * The differences of one fixture set against the accepted ones.
 * `unexpected`: found and not accepted. `stale`: accepted for this fixture and not found.
 */
export function judge(differences, accepted, fixture) {
  const owed = accepted.filter((entry) => entry.fixtures.includes(fixture));
  const unexpected = differences.filter(
    (difference) => !owed.some((entry) => sameDifference(entry, difference)),
  );
  const stale = owed.filter(
    (entry) =>
      !differences.some((difference) => sameDifference(entry, difference)),
  );

  return { unexpected, stale };
}

function rulesOf(object) {
  return Array.isArray(object.rules) ? object.rules : [];
}

function grants(rule, resource, verb) {
  const resources = rule.resources ?? [];
  const verbs = rule.verbs ?? [];

  return (
    (resources.includes(resource) || resources.includes("*")) &&
    (verbs.includes(verb) || verbs.includes("*"))
  );
}

function podSpecOf(object) {
  if (object.kind === "Job") {
    return object.spec?.template?.spec;
  }

  if (object.kind === "CronJob") {
    return object.spec?.jobTemplate?.spec?.template?.spec;
  }

  return undefined;
}

/**
 * What makes an added object unsafe whatever the reason given for it. Takes the
 * object as rendered (not normalized), every object of the same render, and the
 * same object from a second render of the same chart and values.
 */
export function additionProblems(added, rendered, renderedAgain) {
  const problems = [];
  const namespace = added.metadata?.namespace ?? "";

  if (added.kind === "Role" || added.kind === "ClusterRole") {
    if (rulesOf(added).some((rule) => grants(rule, "secrets", "create"))) {
      problems.push("it may create Secrets");
    }
  }

  const pod = podSpecOf(added);

  if (pod !== undefined) {
    const account = pod.serviceAccountName;

    if (
      typeof account !== "string" ||
      account === "" ||
      account === "default"
    ) {
      problems.push("it names no ServiceAccount of its own");
    } else if (
      !rendered.some(
        (other) =>
          other.kind === "ServiceAccount" &&
          other.metadata?.name === account &&
          (other.metadata?.namespace ?? "") === namespace,
      )
    ) {
      problems.push(
        `its ServiceAccount ${account} is not rendered with it, so it is not its own`,
      );
    } else {
      const users = rendered.filter(
        (other) =>
          other !== added &&
          (other.spec?.template?.spec?.serviceAccountName === account ||
            other.spec?.jobTemplate?.spec?.template?.spec
              ?.serviceAccountName === account) &&
          (other.metadata?.namespace ?? "") === namespace,
      );

      if (users.length > 0) {
        problems.push(
          `its ServiceAccount ${account} is shared with ${users[0].kind} ${users[0].metadata?.name}`,
        );
      }

      const clusterWide = rendered.some(
        (other) =>
          other.kind === "ClusterRoleBinding" &&
          (other.subjects ?? []).some(
            (subject) =>
              subject.kind === "ServiceAccount" &&
              subject.name === account &&
              (subject.namespace ?? "") === namespace,
          ),
      );

      if (clusterWide) {
        problems.push(
          `its ServiceAccount ${account} holds a cluster-wide role`,
        );
      }
    }
  }

  if (added.kind === "Secret" && added.apiVersion === "v1") {
    const values = (object) =>
      JSON.stringify([object?.data ?? {}, object?.stringData ?? {}]);

    if (
      renderedAgain === undefined ||
      values(added) !== values(renderedAgain)
    ) {
      problems.push(
        "its values differ from one render to the next, so every upgrade would change it",
      );
    }
  }

  return problems;
}
