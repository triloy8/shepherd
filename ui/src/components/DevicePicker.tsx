import type { Device } from "../fleet";

export function DevicePicker({ devices, value, onChange, disabled }: {
  devices: Device[]; value: string; onChange: (id: string) => void; disabled: boolean;
}) {
  if (!value && devices.length === 1) return null;
  return <>
    <label htmlFor="execution-device" className="mb-2 block text-sm font-medium">Execution device</label>
    <select id="execution-device" className="mb-4 block w-full rounded-lg border border-line bg-canvas p-3 text-sm text-ink"
      value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {!devices.some(d => d.id === value) && <option disabled value={value}>Device offline</option>}
      {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
    </select>
  </>;
}
