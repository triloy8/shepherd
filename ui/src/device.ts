import { WEB_API_PREFIX } from "../../shared/protocol/web";

const param = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("device");
// Invalid or expired selections must never fall back to local execution.
export const deviceId = param === null ? "" : /^[a-zA-Z0-9_-]{1,128}$/.test(param) ? param : "invalid";
export const devicePrefix = deviceId ? WEB_API_PREFIX + "/fleet/" + deviceId : WEB_API_PREFIX;
export const selectionKey = "shepherd.selection" + (deviceId ? "." + deviceId : "");
