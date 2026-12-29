/** Host controls are independent of conversation handles and surface rendering. */
export type WebHostBattery = {
  percentage: number;
  status: "charging" | "discharging" | "full" | "not-charging" | "unknown";
};
export type WebHostBatteryResponse = { battery: WebHostBattery | null };
export type WebHostOperation = {
  id: string;
  action: "restart" | "deploy" | "rollback";
  /** `draining` waits for running work to finish before restarting; new turns wait meanwhile. */
  phase: "starting" | "validating" | "draining" | "restarting" | "finished";
  message: string;
};
export type WebHostMetrics = { os: string; cpu: number | null; ram: number | null };
export type WebHostStatus = {
  metrics?: WebHostMetrics;
  instanceId: string;
  startedAt: string;
  available: boolean;
  runningCommit: string | null;
  checkout: { deployedCommit: string; rollbackCommit?: string; matchingRemoteRefs: string[]; deploymentInProgress: boolean } | null;
  operation: WebHostOperation | null;
};
export type WebHostAction =
  | { requestId: string; action: "restart" | "deploy"; branch?: string }
  | { requestId: string; action: "rollback"; checkout: string; commit: string };
