import { describe, expect, it } from "vitest";
import {
  checkRequiredSecrets,
  requiredSecretsOf,
  SECRETS_HINT,
  type RequiredSecret,
} from "./upgrade-check-secrets.js";

const API = "https://kube.test";

function cluster(
  secrets: Record<string, Record<string, string> | number>,
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const [, namespace, name] =
      /namespaces\/([^/]+)\/secrets\/([^/]+)$/.exec(String(input)) ?? [];
    const held = secrets[`${namespace}/${name}`];

    if (typeof held === "number") {
      return new Response("{}", { status: held });
    }

    if (held === undefined) {
      return new Response("{}", { status: 404 });
    }
    const encoded = Object.fromEntries(
      Object.entries(held).map(([key, value]) => [
        key,
        Buffer.from(value).toString("base64"),
      ]),
    );

    return new Response(JSON.stringify({ data: encoded }), { status: 200 });
  }) as typeof fetch;
}

const check = (
  required: RequiredSecret[],
  held: Parameters<typeof cluster>[0],
) =>
  checkRequiredSecrets({
    required,
    apiUrl: API,
    token: "sa-token",
    fetch: cluster(held),
  });

const STATION: RequiredSecret[] = [
  {
    namespace: "lore-api",
    name: "lore-api-station-token",
    key: "token",
    equals: "station",
  },
  {
    namespace: "lore-stations",
    name: "lore-station-token",
    key: "token",
    equals: "station",
  },
];

describe("checkRequiredSecrets", () => {
  it("reports nothing when every Secret holds its key", async () => {
    expect(
      await check(
        [{ namespace: "lore-api", name: "lore-gateway-token", key: "token" }],
        { "lore-api/lore-gateway-token": { token: "a".repeat(48) } },
      ),
    ).toEqual([]);
  });

  it("names every missing Secret and every missing key in one run, then says nothing was changed", async () => {
    expect(
      await check(
        [
          { namespace: "lore-api", name: "lore-gateway-token", key: "token" },
          {
            namespace: "lore-floor",
            name: "floor-api",
            key: "gatewaySigningKey",
          },
          { namespace: "lore-floor", name: "floor-api", key: "serviceToken" },
          { namespace: "lore-api", name: "lore-webhook-secret", key: "secret" },
        ],
        {
          "lore-floor/floor-api": { serviceToken: "s".repeat(48) },
          "lore-api/lore-webhook-secret": { secret: "" },
        },
      ),
    ).toEqual([
      "Secret lore-api/lore-gateway-token is missing (key token)",
      "Secret lore-floor/floor-api has no key gatewaySigningKey",
      "Secret lore-api/lore-webhook-secret has an empty key secret",
      SECRETS_HINT,
    ]);
  });

  it("reports two Secrets that must hold the same value and do not, without printing either", async () => {
    const problems = await check(STATION, {
      "lore-api/lore-api-station-token": {
        token: "first-value-000000000000000000000",
      },
      "lore-stations/lore-station-token": {
        token: "other-value-000000000000000000000",
      },
    });

    expect(problems).toEqual([
      "Secret lore-api/lore-api-station-token key token and Secret lore-stations/lore-station-token key token must hold the same value",
      SECRETS_HINT,
    ]);
    expect(problems.join("\n")).not.toMatch(/first-value|other-value/);
  });

  it("accepts two Secrets that must hold the same value and do", async () => {
    expect(
      await check(STATION, {
        "lore-api/lore-api-station-token": { token: "same" },
        "lore-stations/lore-station-token": { token: "same" },
      }),
    ).toEqual([]);
  });

  it("reports a Secret it may not read by the status the API gave, and reads each Secret once", async () => {
    const asked: string[] = [];
    const inner = cluster({ "lore-ui/lore-db-password": 403 });
    const counting = ((input: string | URL | Request, init?: RequestInit) => {
      asked.push(String(input));

      return inner(input, init);
    }) as typeof fetch;

    expect({
      problems: await checkRequiredSecrets({
        required: [
          { namespace: "lore-ui", name: "lore-db-password", key: "password" },
          { namespace: "lore-ui", name: "lore-db-password", key: "other" },
        ],
        apiUrl: API,
        token: "sa-token",
        fetch: counting,
      }),
      asked,
    }).toEqual({
      problems: [
        "Secret lore-ui/lore-db-password could not be read: the Kubernetes API answered 403",
        SECRETS_HINT,
      ],
      asked: [`${API}/api/v1/namespaces/lore-ui/secrets/lore-db-password`],
    });
  });

  it("reports a Kubernetes API it cannot reach as a problem, not as a pass", async () => {
    const down = (() =>
      Promise.reject(new TypeError("fetch failed"))) as typeof fetch;

    expect(
      await checkRequiredSecrets({
        required: [{ namespace: "lore-api", name: "x", key: "k" }],
        apiUrl: API,
        token: "sa-token",
        fetch: down,
      }),
    ).toEqual([
      "Secret lore-api/x could not be read: fetch failed",
      SECRETS_HINT,
    ]);
  });
});

describe("an upgrade from 1.3.0 that added none of the Secrets 2.x needs", () => {
  it("names the station token of lore-api and of the stations, the gateway token and the floor's gateway signing key, and no Secret that is there", async () => {
    expect(
      await check(
        [
          ...STATION,
          { namespace: "lore-api", name: "lore-gateway-token", key: "token" },
          { namespace: "lore-api", name: "lore-webhook-secret", key: "secret" },
          { namespace: "lore-floor", name: "floor-api", key: "serviceToken" },
          {
            namespace: "lore-floor",
            name: "floor-api",
            key: "gatewaySigningKey",
          },
        ],
        {
          "lore-api/lore-webhook-secret": { secret: "w".repeat(40) },
          "lore-floor/floor-api": { serviceToken: "s".repeat(48) },
        },
      ),
    ).toEqual([
      "Secret lore-api/lore-api-station-token is missing (key token)",
      "Secret lore-stations/lore-station-token is missing (key token)",
      "Secret lore-api/lore-gateway-token is missing (key token)",
      "Secret lore-floor/floor-api has no key gatewaySigningKey",
      SECRETS_HINT,
    ]);
  });
});

describe("a Secret that only has to exist", () => {
  const PULL = [{ namespace: "lore-ui", name: "ghcr-pull-secret" }];

  it("is a problem when it is missing, and none whatever it holds", async () => {
    expect([
      await check(PULL, {}),
      await check(PULL, { "lore-ui/ghcr-pull-secret": {} }),
    ]).toEqual([
      ["Secret lore-ui/ghcr-pull-secret is missing", SECRETS_HINT],
      [],
    ]);
  });
});

describe("requiredSecretsOf", () => {
  it("keeps the value a key must equal when a later list names the key again without it", () => {
    const first = [
      { namespace: "lore-api", name: "t", key: "token", equals: "station" },
    ];
    const again = [{ namespace: "lore-api", name: "t", key: "token" }];

    expect(
      requiredSecretsOf({
        LORE_UPGRADE_CHECK_SECRETS: JSON.stringify(first),
        LORE_UPGRADE_CHECK_MORE_SECRETS: JSON.stringify(again),
        LORE_UPGRADE_CHECK_INSTALL_SECRETS: JSON.stringify(again),
      }),
    ).toEqual({ required: first, problems: [] });
  });

  it("joins the lists of both settings and drops a pair named twice", () => {
    const own = [{ namespace: "lore-api", name: "a", key: "k" }];
    const more = [
      { namespace: "lore-api", name: "a", key: "k" },
      { namespace: "lore-ui", name: "b", key: "k" },
    ];

    expect(
      requiredSecretsOf({
        LORE_UPGRADE_CHECK_SECRETS: JSON.stringify(own),
        LORE_UPGRADE_CHECK_MORE_SECRETS: JSON.stringify(more),
      }),
    ).toEqual({ required: more, problems: [] });
  });

  it("answers an empty list when neither setting is there", () => {
    expect(requiredSecretsOf({})).toEqual({ required: [], problems: [] });
  });

  it("reports a list it cannot read by the setting's name", () => {
    expect(
      requiredSecretsOf({ LORE_UPGRADE_CHECK_SECRETS: '[{"namespace":1}]' }),
    ).toEqual({
      required: [],
      problems: [
        "LORE_UPGRADE_CHECK_SECRETS is not a list of Secrets to check",
      ],
    });
  });
});
