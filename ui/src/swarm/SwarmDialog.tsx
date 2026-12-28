import { useLayoutEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "../icons";

export function SwarmDialog({ title, children, close, inspector = false }: {
  title: string; children: ReactNode; close: () => void; inspector?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(<dialog ref={dialog} className={inspector ? "swarmDialog swarmInspector" : "swarmDialog"}
    aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}
    onClose={event => { if (!event.currentTarget.open) close(); }}>
    <header>
      <h2 id={titleId}>{title}</h2>
      <button type="button" aria-label={`Close ${title}`} onClick={close}><X size={18} /></button>
    </header>
    {children}
  </dialog>, document.body);
}
