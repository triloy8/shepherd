/** Checkout and build operations required by the deployment lifecycle. */
export interface DeploymentPort {
  checkBranch(branch: string): Promise<void>;
  hasLocalChanges(): Promise<boolean>;
  currentCommit(): Promise<string>;
  matchingRemoteRefs(commit: string): Promise<string[]>;
  rollbackCommit?(checkout: string): Promise<string | null>;
  recordDeployment?(previous: string, deployed: string): Promise<void>;
  fetchBranch(branch: string): Promise<string>;
  checkServiceSupport(commit: string): Promise<void>;
  requiresUiBuild(previous: string, next: string): Promise<boolean>;
  checkout(commit: string): Promise<void>;
  validate(options: { buildUi: boolean; supervised: boolean }): Promise<void>;
  rebuild(buildUi: boolean): Promise<void>;
}
