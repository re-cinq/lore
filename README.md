<p align="center">
  <img src="apps/web-ui/public/logo.svg" width="120" alt="Lore" />
</p>

<h1 align="center">Lore</h1>

<p align="center">
  A software factory for your repositories.<br/>
  Tickets and plans go in, reviewed pull requests come out.
</p>

<p align="center">
  The documentation is at <a href="https://re-cinq.github.io/lore/">https://re-cinq.github.io/lore/</a>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-production-blue" alt="Status" />
  <img src="https://img.shields.io/badge/platform-Kubernetes-326CE5?logo=kubernetes" alt="Kubernetes" />
  <img src="https://img.shields.io/badge/agents-Claude_+_Gemini-orange" alt="Agents" />
  <img src="https://img.shields.io/badge/license-Apache_2.0-green" alt="License" />
</p>

---

Lore takes the tickets and plans of your GitHub repositories and turns them into reviewed pull requests. Agents write the tests and the code, Lore reviews every pull request, and your developers' own Claude Code sessions read the same shared context the agents read: conventions, architecture decisions, specs and what earlier work learned.

## Documentation

Every guide is on the documentation site. Pick the one that matches what you are doing.

| I want to | Read |
| --- | --- |
| understand what Lore is and how it works | [What Lore is](https://re-cinq.github.io/lore/start/what-is-lore/), [How Lore works](https://re-cinq.github.io/lore/start/how-it-works/) |
| connect my Claude Code to Lore | [Connect Claude Code](https://re-cinq.github.io/lore/use/connect-claude-code/) |
| hand work to Lore, plan a feature, triage issues | [Use Lore](https://re-cinq.github.io/lore/use/tools/) |
| install or upgrade Lore | [Install](https://re-cinq.github.io/lore/install/), [Upgrades](https://re-cinq.github.io/lore/upgrade/) |
| onboard repositories and run an install | [Run Lore](https://re-cinq.github.io/lore/run/onboard/) |
| add my own agents and assembly lines | [Pack layout reference](https://re-cinq.github.io/lore/packs/layout/), [Station services](https://re-cinq.github.io/lore/station-services/overview/) |
| call Lore from my own code | [SDK](https://re-cinq.github.io/lore/sdk/install/) |
| work on Lore's own code | [Contributing](https://re-cinq.github.io/lore/contribute/contributing/), [Architecture](https://re-cinq.github.io/lore/contribute/architecture/) |

Lore runs its assembly lines on [the floor](https://re-cinq.github.io/floor/), and the floor runs each agent in a pod through the [ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/).

## License

Apache License 2.0. See [LICENSE](LICENSE).
