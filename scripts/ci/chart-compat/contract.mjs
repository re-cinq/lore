// The protected contract of a rendered chart, and the comparison of two of them.
//
// A render is every object Helm would apply. Its contract is each object whole,
// keyed by API version, kind, namespace and name. What is left out is named
// here and nowhere else:
//   - the tag and digest of a container image (`image` fields, and the value of
//     the environment variables in IMAGE_ENV); the repository is kept;
//   - the labels and annotations that carry a chart or application version
//     (VERSION_KEYS);
//   - the value of a release variable (VERSION_ENV), only where it equals the
//     tag of its own container's image: the pair moves together with a release,
//     and a value that is anything else is compared as it is;
//   - the values of a Secret: only its key names are kept, never a value;
//   - `status`, which no chart sets and a cluster fills in.
// A ConfigMap's `data` and `binaryData` are taken byte for byte: none of the
// above applies inside them, whatever their keys are called.
// Nothing else is left out, and lists stay lists: their order and grouping are
// part of the contract. A new exception is a change to this file, reviewed
// like code.
import { parseAllDocuments } from "yaml";

/** Labels and annotations that only say which chart version rendered the object. */
export const VERSION_KEYS = ["helm.sh/chart", "app.kubernetes.io/version"];

/** Environment variables whose value is the release, the tag of their container's image. */
export const VERSION_ENV = ["LORE_RELEASE"];

/** Environment variables whose value is an image reference. */
export const IMAGE_ENV = ["LORE_AGENT_IMAGE"];

const IMAGE_REFERENCE =
  /^([a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+?)(?::([\w][\w.-]*))?(?:@sha256:[0-9a-f]{64})?$/;

/** Every object of a `helm template` output. A `---` with nothing after it is no object. */
export function parseRender(text) {
  const objects = [];

  for (const document of parseAllDocuments(text)) {
    if (document.errors.length > 0) {
      throw new Error(`the render is not YAML: ${document.errors[0].message}`);
    }

    const value = document.toJS();

    if (value === null || value === undefined) {
      continue;
    }

    if (typeof value !== "object" || !value.kind || !value.apiVersion) {
      throw new Error(
        `the render holds a document that is no Kubernetes object: ${JSON.stringify(value).slice(0, 120)}`,
      );
    }

    objects.push(value);
  }

  return objects;
}

export function identityOf(object) {
  const namespace = object.metadata?.namespace ?? "";

  return `${object.apiVersion} ${object.kind} ${namespace}/${object.metadata?.name ?? ""}`;
}

/** An image reference without its tag and digest; any other string unchanged. */
export function imageRepository(reference) {
  const match = IMAGE_REFERENCE.exec(reference);

  return match ? match[1] : reference;
}

/** The tag of an image reference, or undefined when it has none or is no reference. */
export function imageTag(reference) {
  return typeof reference === "string"
    ? IMAGE_REFERENCE.exec(reference)?.[2]
    : undefined;
}

function isMap(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withoutWaivedEnv(entry, tag) {
  const result = withoutWaived(entry);

  if (typeof entry.value !== "string") {
    return result;
  }

  if (
    VERSION_ENV.includes(entry.name) &&
    tag !== undefined &&
    entry.value === tag
  ) {
    result.value = "<the tag of this container's image>";
  }

  if (IMAGE_ENV.includes(entry.name)) {
    result.value = imageRepository(entry.value);
  }

  return result;
}

function withoutWaived(value, key) {
  if (Array.isArray(value)) {
    return value.map((item) => withoutWaived(item));
  }

  if (value === null || typeof value !== "object") {
    return key === "image" && typeof value === "string"
      ? imageRepository(value)
      : value;
  }

  const result = {};
  const tag = imageTag(value.image);

  for (const [name, child] of Object.entries(value)) {
    if (
      (key === "labels" || key === "annotations") &&
      VERSION_KEYS.includes(name)
    ) {
      continue;
    }

    result[name] =
      name === "env" && Array.isArray(child)
        ? child.map((item) =>
            isMap(item) ? withoutWaivedEnv(item, tag) : withoutWaived(item),
          )
        : withoutWaived(child, name);
  }

  return result;
}

/** One object as the contract holds it. */
export function normalize(object) {
  const { status: _status, ...rest } = object;
  const normalized = withoutWaived(rest);

  if (object.kind === "ConfigMap" && object.apiVersion === "v1") {
    for (const field of ["data", "binaryData"]) {
      if (object[field] !== undefined) {
        normalized[field] = structuredClone(object[field]);
      }
    }
  }

  if (object.kind === "Secret" && object.apiVersion === "v1") {
    const keys = [
      ...Object.keys(object.data ?? {}),
      ...Object.keys(object.stringData ?? {}),
    ];

    delete normalized.data;
    delete normalized.stringData;
    normalized.keys = [...new Set(keys)].sort();
  }

  return normalized;
}

/** identity → normalized object. Two objects with one identity are a broken render. */
export function contractOf(objects) {
  const contract = new Map();

  for (const object of objects) {
    const identity = identityOf(object);

    if (contract.has(identity)) {
      throw new Error(`the render holds ${identity} twice`);
    }

    contract.set(identity, normalize(object));
  }

  return contract;
}

function pointerToken(key) {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** Every entry a map with a name of its own, and at least one entry. */
function namedList(list) {
  const names = list.map((item) =>
    isMap(item) && typeof item.name === "string" ? item.name : undefined,
  );

  return (
    names.length > 0 &&
    !names.includes(undefined) &&
    new Set(names).size === names.length
  );
}

function namedListDifferences(before, after, path, out) {
  // A list Kubernetes itself reads by name (containers, env, volumes, ports):
  // one entry more must not report every entry after it as changed. Where an
  // entry sits still counts: an added or removed entry carries its place in
  // the list, and the order of the entries both sides have is compared too.
  const beforeNames = before.map((item) => item.name);
  const afterNames = after.map((item) => item.name);

  before.forEach((item, index) => {
    const child = `${path}/${pointerToken(`name=${item.name}`)}`;
    const match = after.find((other) => other.name === item.name);

    if (match === undefined) {
      out.push({ path: child, change: "removed", index, before: item });
    } else {
      fieldDifferences(item, match, child, out);
    }
  });

  after.forEach((item, index) => {
    if (!beforeNames.includes(item.name)) {
      out.push({
        path: `${path}/${pointerToken(`name=${item.name}`)}`,
        change: "added",
        index,
        after: item,
      });
    }
  });

  const keptBefore = beforeNames.filter((name) => afterNames.includes(name));
  const keptAfter = afterNames.filter((name) => beforeNames.includes(name));

  if (keptBefore.join("\n") !== keptAfter.join("\n")) {
    out.push({
      path,
      change: "reordered",
      before: keptBefore,
      after: keptAfter,
    });
  }
}

function fieldDifferences(before, after, path, out) {
  if (isMap(before) && isMap(after)) {
    for (const key of [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort()) {
      const child = `${path}/${pointerToken(key)}`;

      if (!(key in after)) {
        out.push({ path: child, change: "removed", before: before[key] });
      } else if (!(key in before)) {
        out.push({ path: child, change: "added", after: after[key] });
      } else {
        fieldDifferences(before[key], after[key], child, out);
      }
    }

    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (namedList(before) && namedList(after)) {
      namedListDifferences(before, after, path, out);

      return;
    }

    const shared = Math.min(before.length, after.length);

    for (let index = 0; index < shared; index += 1) {
      fieldDifferences(before[index], after[index], `${path}/${index}`, out);
    }

    for (let index = shared; index < before.length; index += 1) {
      out.push({
        path: `${path}/${index}`,
        change: "removed",
        before: before[index],
      });
    }

    for (let index = shared; index < after.length; index += 1) {
      out.push({
        path: `${path}/${index}`,
        change: "added",
        after: after[index],
      });
    }

    return;
  }

  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({ path, change: "changed", before, after });
  }
}

/**
 * Every difference between two contracts: an object gone, an object new (with
 * its whole normalized manifest), and each field of a shared object that
 * differs, by JSON pointer.
 */
export function compareContracts(baseline, candidate) {
  const differences = [];

  for (const [identity, before] of baseline) {
    const after = candidate.get(identity);

    if (after === undefined) {
      differences.push({ object: identity, path: "", change: "removed" });
      continue;
    }

    const fields = [];

    fieldDifferences(before, after, "", fields);

    for (const field of fields) {
      differences.push({ object: identity, ...field });
    }
  }

  for (const [identity, after] of candidate) {
    if (!baseline.has(identity)) {
      differences.push({ object: identity, path: "", change: "added", after });
    }
  }

  const key = (difference) => `${difference.object}\n${difference.path}`;

  return differences.sort((a, b) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0,
  );
}
