import type {
  SettingsPort,
  RepoRecord,
  WorkflowState,
} from "./settings-port.js";

/** Repo-bound settings over SettingsPort. */
export class Settings {
  constructor(
    private readonly repo: string,
    private readonly settings: SettingsPort,
  ) {}

  setRepoVariable(name: string, value: string): Promise<void> {
    return this.settings.setRepoVariable(this.repo, name, value);
  }

  setRepoSecret(name: string, value: string): Promise<void> {
    return this.settings.setRepoSecret(this.repo, name, value);
  }

  deleteRepoSecret(name: string): Promise<void> {
    return this.settings.deleteRepoSecret(this.repo, name);
  }

  workflowState(file: string): Promise<WorkflowState> {
    return this.settings.workflowState(this.repo, file);
  }

  enableWorkflow(file: string): Promise<void> {
    return this.settings.enableWorkflow(this.repo, file);
  }

  dispatchWorkflow(file: string, ref: string): Promise<void> {
    return this.settings.dispatchWorkflow(this.repo, file, ref);
  }

  /** The whole `lore.repos` row — the read the UI's repo pages share. */
  record(): Promise<RepoRecord | null> {
    return this.settings.record(this.repo);
  }

  rawSettings(): Promise<Record<string, unknown> | null> {
    return this.settings.rawSettings(this.repo);
  }

  updateSettings(settings: Record<string, unknown>): Promise<void> {
    return this.settings.updateSettings(this.repo, settings);
  }

  team(): Promise<string | null> {
    return this.settings.team(this.repo);
  }

  markIngested(): Promise<void> {
    return this.settings.markIngested(this.repo);
  }

  isOnboarded(): Promise<boolean> {
    return this.settings.isOnboarded(this.repo);
  }
}
