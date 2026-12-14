import { WEB_API_PREFIX } from "../../shared/protocol/web";

export function prefixFor(id: string) {
  if (!id) return WEB_API_PREFIX;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid device ID");
  return WEB_API_PREFIX + "/fleet/" + id;
}
const param = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("device");
export const initialDevice = param === null ? "" : /^[a-zA-Z0-9_-]{1,128}$/.test(param) ? param : "invalid";
export const selectionKeyFor = (id: string) => "shepherd.selection" + (id ? "." + id : "");
export const threadKey = (device: string, thread: string) => JSON.stringify([device, thread]);
