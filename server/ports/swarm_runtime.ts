import type { DynamicToolCallParams, DynamicToolCallResponse } from "../../shared/protocol/dynamic_tools.js";

export type SwarmManagerHandler = (params: DynamicToolCallParams) => Promise<unknown>;

export type SwarmWaitHooks = {
  waiting: (owner: string, group: string, child: string) => boolean;
  settled: (owner: string, group: string) => void;
};

/** Runtime capabilities supplied to swarm orchestration, without process ownership. */
export type SwarmManagerBridge = {
  connect: (handler: SwarmManagerHandler, waits?: SwarmWaitHooks) => () => void;
  watch: (params: DynamicToolCallParams, group: string, threads: Array<{ threadId: string; label: string }>) => Promise<DynamicToolCallResponse>;
  unwatch?: (params: DynamicToolCallParams, group: string, threadIds: string[]) => Promise<DynamicToolCallResponse>;
};
