---
title: Configuration, secrets and releases
description: How configuration and secret values reach a cluster Argo CD deploys, what the Lore Application does not deploy, and what the release workflow does when a version tag is pushed.
sidebar:
  order: 5
---

This page is about the setup of [How Argo CD deploys Lore](/lore/argo-cd/how-it-works/): the chart in `deploy/chart` with a cluster values file.

## Configuration and secrets

Configuration is an edit to the values file or the chart, committed like any other change. In tag-only mode it is deployed with the next tag.

Secret values are never in git. They live in the cluster's secret backend. The chart renders an ExternalSecret for each entry under `platform.externalSecrets` in the values file, and the External Secrets Operator copies the value into a Kubernetes Secret through a ClusterSecretStore. Argo CD deploys the ExternalSecret object, never the value.

Adding a secret takes three steps, in this order:

1. Create the secret in the backend and give it a value.
2. Map it under `platform.externalSecrets` in the values file: the Kubernetes Secret name, its namespace, and the keys.
3. Reference it from the service's `secretKeyRef`, in the same change as step 2.

An ExternalSecret that cannot find its value in the backend leaves the new pod in `CreateContainerConfigError` while the old pod keeps serving.

## What this Application does not deploy

- **Cluster add-ons the chart assumes.** The External Secrets Operator and its ClusterSecretStore, the CloudNativePG operator, cert-manager, an ingress controller and, when monitoring is enabled, the Prometheus operator.
- **The floor and the agent subsystem.** They are separate applications with their own charts.
- **Utopia.** It is an application beside Lore, with its own chart.
- **Argo CD's own access.** The credential it uses to list and clone repositories is set up with Argo CD, not by this chart.

The published `lore-install` chart is different on the second and third point: it bundles the floor with the agent subsystem, and optionally Utopia. See [Option 3](/lore/argo-cd/your-values/#option-3-the-published-install-chart).

## What the release workflow does

Pushing a tag `vX.Y.Z` also starts `.github/workflows/release.yml` in the Lore repository. It is independent of Argo CD in both modes.

| Job | What it does |
| --- | --- |
| `verify` | Fails unless the tag is `vMAJOR.MINOR.PATCH` and its commit is on `main`. |
| `compatibility` | Packages the charts and checks that an install of the baseline release which upgrades to them, with the values it already has, gets the same objects, apart from the differences the repository records as accepted. It runs the check again under the oldest supported Helm. Nothing is tagged or published when it fails. |
| `images` | Adds the version tag to the images the values file names at that commit, and checks that every version tag points at the digest it was made from. No image is rebuilt. A service image is built under a private name, and the release copies that build to the public image at the version. |
| `chart` | Packages the `lore-install` chart at the same version, with the `lore-platform`, floor and Utopia charts inside, for installing Lore without this repository layout. It checks that the packaged chart names every image at that version, runs the compatibility check on that archive once more, then publishes it and the `lore-databases` chart. |
| `pack-tag` | Puts the same tag on the repository that holds the template of client packs. |
| `release` | Creates the GitHub release with the chart address and the table of images, or completes the release of that tag if one exists. |

In continuous mode the tag changes nothing on the cluster: it only names what was already deployed. In tag-only mode the same tag is also what Argo CD deploys, so the published version and the running version are the same commit.
