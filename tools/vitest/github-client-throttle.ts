// Octokit spaces two writes a second apart. Against a fake GitHub that is a second of waiting per write and nothing else: one enrol test made 24 writes and took 25 s.
process.env.LORE_GITHUB_CLIENT_THROTTLE ??= "off";
