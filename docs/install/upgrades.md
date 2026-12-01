# Upgrades

One short page for each upgrade that needs more than the upgrade command: what to do, what you see, and what to do when it stops. The reference behind it has every detail.

| You run | You go to | Page |
| ------- | --------- | ---- |
| 1.3.0 | 2.2.0 | [Upgrade from 1.3.0 to 2.2.0](upgrade-1.3.0-to-2.2.0.md) |
| 1.3.0 | 2.1.0 | [Upgrade reference: every detail](upgrade-1.3.0-to-2.1.0.md) |

For two releases that are not in this table, use the upgrade command of your cluster's page ([GKE](gke.md#upgrade), [AKS](aks.md#upgrade), [one machine](local.md#upgrade)), or set the new chart version in your Argo CD application, and read the notes of the release you go to.

## What holds for every upgrade

- **Two charts, in this order.** Upgrade `lore-databases` first, then `lore-install`. Use the same version for both.
- **Read the page for your two versions before you start.** A step that is done too late, such as a Secret that a new release needs, stops the upgrade.
- **An upgrade keeps your data.** The database pods and their volumes stay. No Secret that already exists gets a new value, as long as every value the chart could generate is either kept by Helm or set by you.
- **A check that stops an upgrade stops it before any workload is replaced.** The release you had keeps serving. Fix what the message names and upgrade again.
- **Going back is its own procedure.** Read [Roll back from the GitHub-decides-access release](README.md#roll-back-from-the-github-decides-access-release) before you install an older release over a newer one.
