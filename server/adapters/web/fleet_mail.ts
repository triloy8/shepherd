import type { MailFrame } from "../../ports/agent_mail.js";

// Never route these frames through the browser request dispatcher.
export const mailPrefix = "shepherd-mail-v1:";
export function readMail(data: string): MailFrame | undefined {
  if (data.length > 65536) return;
  try {
    const frame = JSON.parse(data.slice(mailPrefix.length));
    if (typeof frame?.source === "string" && typeof frame.destination === "string" &&
        frame.source !== frame.destination && typeof frame.event?.kind === "string") return frame;
  } catch { /* Invalid frames get no confirmation. */ }
}
