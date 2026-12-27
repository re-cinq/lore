// Octokit spaces two writes a second apart and waits 1, 4 and 9 seconds between the retries of a failed read. Against a fake GitHub that is waiting and nothing else: one enrol test made 24 writes and took 25 s.
process.env.LORE_GITHUB_CLIENT_WAITS ??= "off";
