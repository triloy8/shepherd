import { useState } from "react";
import { Network } from "../icons";
import { useApi } from "../api";
import { SwarmWorkspace } from "./SwarmPanel";

export function GlobalSwarms() {
  const { devicePrefix } = useApi();
  const [device, setDevice] = useState<string>();
  const open = device === devicePrefix;
  return <>
    <button type="button" className="launchSwarm" aria-label="Open swarms" title="Swarms"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setDevice(devicePrefix)}>
      <Network size={18} />
    </button>
    {open && <SwarmWorkspace close={() => setDevice(undefined)} />}
  </>;
}
