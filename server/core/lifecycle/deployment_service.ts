import type { DeploymentPort } from "../../ports/deployment.js";

export type DeploymentResult = {
  previousCommit: string;
  deployedCommit: string;
  changed: boolean;
  target: DeploymentTarget;
};

export type DeploymentTarget =
  | { kind: "main" }
  | { kind: "branch"; branch: string };

export const MAIN_DEPLOYMENT_TARGET: DeploymentTarget = { kind: "main" };

export type DeploymentStatus = {
  deployedCommit: string;
  matchingRemoteRefs: string[];
  deploymentInProgress: boolean;
};

export function deploymentTargetBranch(target: DeploymentTarget): string {
  return target.kind === "main" ? "main" : target.branch;
}

export function deploymentTargetLabel(target: DeploymentTarget): string {
  return `origin/${deploymentTargetBranch(target)}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DeploymentService {
  private deploymentInProgress = false;

  constructor(private readonly operations: DeploymentPort, private readonly serviceRole?: "hub" | "node") {}

  isDeploymentInProgress(): boolean {
    return this.deploymentInProgress;
  }

  async readStatus(): Promise<DeploymentStatus> {
    const deployedCommit = await this.operations.currentCommit();
    return {
      deployedCommit,
      matchingRemoteRefs: await this.operations.matchingRemoteRefs(deployedCommit),
      deploymentInProgress: this.deploymentInProgress,
    };
  }

  async deploy(target: DeploymentTarget = MAIN_DEPLOYMENT_TARGET): Promise<DeploymentResult> {
    if (this.deploymentInProgress) {
      throw new Error("A deployment is already in progress.");
    }

    this.deploymentInProgress = true;
    try {
      return await this.performDeployment(target);
    } finally {
      this.deploymentInProgress = false;
    }
  }

  private async performDeployment(target: DeploymentTarget): Promise<DeploymentResult> {
    const branch = deploymentTargetBranch(target);
    if (target.kind === "branch") {
      try {
        await this.operations.checkBranch(branch);
      } catch {
        throw new Error(`Invalid deployment branch: ${branch}`);
      }
    }

    if (await this.operations.hasLocalChanges()) {
      throw new Error("The deployed checkout has local changes. Commit or remove them before deploying.");
    }

    const previousCommit = await this.operations.currentCommit();
    const deployedCommit = await this.operations.fetchBranch(branch);
    const changed = previousCommit !== deployedCommit;
    if (this.serviceRole) {
      try {
        await this.operations.checkServiceSupport(deployedCommit);
      } catch {
        throw new Error("Target branch does not support the Shepherd service. Checkout unchanged.");
      }
    }
    const buildUi = this.serviceRole !== "node" && await this.operations.requiresUiBuild(previousCommit, deployedCommit);
    if (changed) await this.operations.checkout(deployedCommit);

    try {
      await this.operations.validate({ buildUi, supervised: Boolean(this.serviceRole) });
    } catch (error) {
      if (!changed) {
        throw new Error(`Deployment validation failed; the current commit was not changed.\n${message(error)}`);
      }

      try {
        await this.operations.checkout(previousCommit);
        await this.operations.rebuild(buildUi);
      } catch (rollbackError) {
        throw new Error(
          [
            `Deployment validation failed for ${deployedCommit}.`,
            `Automatic rollback to ${previousCommit} also failed: ${message(rollbackError)}`,
            `Original validation error: ${message(error)}`,
          ].join("\n"),
        );
      }

      throw new Error(
        `Deployment validation failed for ${deployedCommit}; restored ${previousCommit}.\n${message(error)}`,
      );
    }

    return {
      previousCommit,
      deployedCommit,
      changed,
      target,
    };
  }
}
