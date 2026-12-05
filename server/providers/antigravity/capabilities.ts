import type { ProviderCapabilities } from "../../../shared/protocol/provider_capabilities.js";
import { POLICY_PRESETS, type PolicyProfile } from "../../../shared/protocol/execution_policy.js";

// Native settings can enforce more than this ceiling. Shepherd relies on none of those restrictions.
export const nativeProfile = Object.freeze({ id: "native", label: "Antigravity permissions", policy: Object.freeze({ ...POLICY_PRESETS.bypass }) }) satisfies PolicyProfile;

export const antigravityCapabilities: ProviderCapabilities = Object.freeze({
  steer: true, interrupt: true, rename: false, archive: false, unarchive: false,
  workspaceChange: false, modelCatalog: true, modelCatalogScope: "conversation", modelSelection: true, effortSelection: true,
  skillConfig: false, questions: false, skills: false, compact: false, revert: false, fork: false, accountReset: false,
  policyProfiles: Object.freeze([nativeProfile]), inputKinds: Object.freeze(["text", "image"] as const), imageDetail: false,
});
