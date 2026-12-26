import { Component, type ReactNode, useEffect, useRef } from "react";

type Props = { children: ReactNode; label: string; onClose?: () => void };

function PanelFailure({ label, onClose }: { label: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  // A rejected lazy import can stay cached until the next page load.
  return <dialog ref={dialog} className="project-dialog" aria-label={label} onCancel={onClose}>
    <p role="alert" className="notice">{label} could not be displayed.</p>
    <p className="my-4 text-sm text-muted">Check your connection and reopen this panel. If it still fails, copy any unsent drafts before reloading the page.</p>
    <button type="button" className="button-secondary" onClick={onClose}>Close</button>
  </dialog>;
}

export class LocalErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    const { children, label, onClose } = this.props;
    if (!this.state.failed) return children;
    if (onClose) return <PanelFailure label={label} onClose={onClose} />;
    return <div role="alert" className="notice">
      {label} could not be displayed.
      <button type="button" className="ml-3 underline" onClick={() => this.setState({ failed: false })}>Try again</button>
    </div>;
  }
}
