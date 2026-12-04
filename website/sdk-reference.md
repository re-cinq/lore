This reference is written from the types of `@re-cinq/lore-sdk` on every build of the site, so it says what the package exports and nothing else. The package has four entries:

| Module | Import | What it holds |
| --- | --- | --- |
| `index` | `@re-cinq/lore-sdk` | the client, its views and its error |
| `routes` | `@re-cinq/lore-sdk/routes.js` | the list of the Lore routes the client calls |
| `station` | `@re-cinq/lore-sdk/station` | helpers for a station: reading what an agent wrote and what a run was handed |
| `testing` | `@re-cinq/lore-sdk/testing` | the fake Lore, in a test and as a server |

The pages under [Install and authenticate](/lore/sdk/install/) show each call with an example.
