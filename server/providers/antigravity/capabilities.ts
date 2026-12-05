import type { ProviderCapabilities } from "../../../shared/protocol/provider_capabilities.js";
import { POLICY_PRESETS, type PolicyProfile } from "../../../shared/protocol/execution_policy.js";

// `bypass` passes `--dangerously-skip-permissions`; `provider_default` (no profile) uses native rules.
export const bypassProfile = Object.freeze({ id: "bypass", label: "Bypass permissions", policy: Object.freeze({ ...POLICY_PRESETS.bypass }) }) satisfies PolicyProfile;

export const antigravityCapabilities: ProviderCapabilities = Object.freeze({
  steer: true, interrupt: true, rename: false, archive: false, unarchive: false,
  workspaceChange: false, modelCatalog: true, modelCatalogScope: "provider", modelCatalogAuthoritative: true, modelSelection: true, effortSelection: true,
  skillConfig: false, questions: false, skills: false, compact: false, revert: false, fork: false, accountReset: false,
  policyProfiles: Object.freeze([bypassProfile]), inputKinds: Object.freeze(["text", "image"] as const), imageDetail: false,
});
