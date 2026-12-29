import { useEffect } from "react";

// Use the native cancel path, so pending confirmations retain their close guards.
export function useSheetGestures() {
  useEffect(() => {
    let drag: { dialog: HTMLDialogElement; id: number; x: number; y: number } | undefined;
    function start(event: TouchEvent) {
      drag = undefined;
      if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
      const dialog = event.target.closest<HTMLDialogElement>("dialog[open]");
      if (!dialog || dialog.querySelector(".centre-grip") || !matchMedia("(max-width: 760px)").matches) return;
      const point = event.touches[0]!;
      if (point.clientY - dialog.getBoundingClientRect().top > 32 || event.target.closest("button, input, textarea, select")) return;
      drag = { dialog, id: point.identifier, x: point.clientX, y: point.clientY };
    }
    function end(event: TouchEvent) {
      const current = drag;
      drag = undefined;
      const point = event.changedTouches[0];
      if (!current?.dialog.open || !point || point.identifier !== current.id || event.touches.length) return;
      if (point.clientY - current.y > Math.max(55, 2 * Math.abs(point.clientX - current.x))) {
        const dialog = current.dialog;
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      }
    }
    const cancel = () => { drag = undefined; };
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", cancel);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
    };
  }, []);
}
