# Feature Specification: Two-Key Approval PR

| Field       | Value                                                                       |
|-------------|-----------------------------------------------------------------------------|
| Feature     | Two-key CODEOWNERS approval PR                                              |
| Status      | Retired                                                                     |
| Created     | 2026-06-10                                                                  |
| Owner       | Platform Engineering                                                        |

Lore holds no approval ceremony. A write that changes what code an agent pod runs used to need a second key beside the admin token: an open pull request labeled `dark-factory-approval` and approved by an owner of the target repository's `CLAUDE.md`. The ceremony guarded the `image` field of a repository's agent definition and was written first for the dark-factory settings route (ADR-016), which was deleted on 2026-10-02.

## What replaced it

A repository's agents change only through files in its own `.lore/agents/` folder, which reach the floor when the file is merged to the repository's default branch, so the repository's own pull request review and branch protection are the second key (`specs/repo-packs`, FR-RP-28). The routes that wrote a repository's agent override answer `410` and name that folder (`specs/repo-packs`, FR-RP-31b). The organisation default's `image` is set by an admin, and the repository base image setting is authorized by the admin scope alone.

The label name `dark-factory-approval` is no longer read by Lore.
