import { useEffect, useState } from "react";
import { deviceId } from "../device";

type Device = { id: string; name: string };

export function DevicePicker() {
  const [devices, setDevices] = useState<Device[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch("/api/fleet", {
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (response.status === 404) return;
        const roster = response.ok ? (await response.json()).devices : [];
        if (!controller.signal.aborted) setDevices(roster);
      } catch {
        if (!controller.signal.aborted) setDevices([]);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  if (!deviceId && devices.length === 0) return null;
  const selected = devices.find((device) => device.id === deviceId);
  return (
    <div className="mx-4 mb-3">
      <select
        aria-label="Execution device"
        className="w-full truncate rounded-xl border border-line bg-canvas p-2 text-sm"
        value={deviceId}
        onChange={(event) => {
          const id = event.target.value;
          location.assign(id ? "/?device=" + encodeURIComponent(id) : "/");
        }}
      >
        <option value="">This host</option>
        {deviceId && !selected && (
          <option value={deviceId} disabled>
            Remote device unavailable
          </option>
        )}
        {devices.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </select>
    </div>
  );
}
