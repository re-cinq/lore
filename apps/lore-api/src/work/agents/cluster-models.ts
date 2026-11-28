import { z } from "zod";

// What each live cluster's model catalog lists, read from the floor's raw /version: defensively, since the floor may predate it.

const VendorSchema = z.object({
  error: z.string().default(""),
  models: z.array(z.object({ id: z.string() })).default([]),
});
const CatalogSchema = z.object({
  refreshedAt: z.string().nullable().default(null),
  vendors: z.array(VendorSchema).default([]),
});
const ClusterWire = z.object({ id: z.string(), models: z.unknown() });
const VersionWire = z.object({ clusters: z.array(z.unknown()).default([]) });

export interface ClusterModels {
  verified: boolean;
  models: string[];
  clusters: { id: string; refreshedAt: string | null; errors: string[] }[];
}

interface ClusterCatalog {
  id: string;
  catalog: z.infer<typeof CatalogSchema> | null;
}

const NOT_VERIFIED: ClusterModels = {
  verified: false,
  models: [],
  clusters: [],
};

export function clusterModels(rawVersion: unknown): ClusterModels {
  const version = VersionWire.safeParse(rawVersion);

  if (!version.success) {
    return NOT_VERIFIED;
  }
  const { clusters } = version.data;
  const catalogs = clusters.flatMap(readCluster);

  return {
    verified: catalogs.some(({ catalog }) => catalog),
    models: distinctModels(catalogs),
    clusters: catalogs.map(describeCluster),
  };
}

function readCluster(rawCluster: unknown): ClusterCatalog[] {
  const cluster = ClusterWire.safeParse(rawCluster);

  if (!cluster.success) {
    return [];
  }
  const catalog = CatalogSchema.safeParse(cluster.data.models);

  return [
    { id: cluster.data.id, catalog: catalog.success ? catalog.data : null },
  ];
}

function distinctModels(catalogs: ClusterCatalog[]): string[] {
  const ids = catalogs.flatMap(({ catalog }) =>
    (catalog?.vendors ?? []).flatMap((vendor) =>
      vendor.models.map((model) => model.id),
    ),
  );

  return [...new Set(ids)].sort();
}

function describeCluster({ id, catalog }: ClusterCatalog) {
  const errors = (catalog?.vendors ?? [])
    .map((vendor) => vendor.error)
    .filter(Boolean);

  return { id, refreshedAt: catalog?.refreshedAt ?? null, errors };
}
