# Security policy

Thank you for helping keep Lore and the people who run it safe.

## Reporting a vulnerability

Report a vulnerability privately, through GitHub:

1. Open the [new advisory form](https://github.com/re-cinq/lore/security/advisories/new) of the `re-cinq/lore` repository. It is also the **Report a vulnerability** button on the repository's **Security** tab.
2. Describe what you found and submit the form.

The report is visible only to you and to the Lore maintainers. We use the same private thread to ask questions, share the fix with you and agree on a publication date.

Please do not open a public issue, pull request or discussion for a vulnerability, and do not share its details anywhere else until a fix is released.

## What to include

A report we can act on quickly has:

- the Lore version, or the commit, and how it is deployed (the install chart, a local trial, a custom setup)
- the component: lore-api, the stations service, the MCP gateway, the web UI, the agent image, the install chart or a workflow
- the steps to reproduce it, or a proof of concept
- what an attacker gains, and what access they need to start with
- a fix or a mitigation, if you have one in mind

## What happens next

| Step | When |
| ---- | ---- |
| We confirm that we received your report | within 3 business days |
| We tell you whether we can reproduce it and how severe we judge it | within 10 business days |
| We keep you informed of progress on the fix | at least every 14 days |
| We release a fix and publish the advisory | as soon as the fix is ready, on a date agreed with you |

We ask for up to 90 days from your report before details are made public. If a fix needs longer we tell you why and agree a new date with you. When the fix is released we publish a GitHub security advisory, request a CVE where one applies, and credit you in the advisory unless you ask us not to.

We do not run a bug bounty programme and do not pay for reports.

## Supported versions

Security fixes go into the newest release. We do not backport them to earlier releases, so the remedy for an older version is to upgrade.

| Version | Supported |
| ------- | --------- |
| The latest release | yes |
| Any earlier release | no |

The [releases page](https://github.com/re-cinq/lore/releases) lists the latest release.

## Scope

In scope:

- the code in this repository
- the container images and Helm charts we publish under `ghcr.io/re-cinq`
- the workflows and files that Lore installs in a repository when it is onboarded

Out of scope:

- a Lore installation run by someone else. Report a problem with its configuration or its data to the people who operate it
- a vulnerability in a dependency that cannot be reached through Lore. Report it to that project
- findings that need a compromised machine, physical access, or an administrator who is already trusted with everything the finding gives
- social engineering of maintainers or users, and denial of service by volume of traffic

## Research in good faith

We will not take legal action against you, or ask anyone else to, for security research on Lore that:

- is done on an installation you own or have permission to test
- does not read, change or delete data that is not yours, beyond the minimum needed to show the problem
- does not degrade a service other people depend on
- is reported to us as described above, with reasonable time to fix it before anything is made public
