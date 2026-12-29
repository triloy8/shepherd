import { lazy, Suspense, useLayoutEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ImagePlus from "lucide-react/dist/esm/icons/image-plus.js";
import { Eye, Wand2, X } from "../icons";
import type { DraftImage } from "../image-input";
import { LocalErrorBoundary } from "./LocalErrorBoundary";
import { MessageMarkdown } from "./Message";

const Skills = lazy(() => import("./ConversationSkills").then(module => ({ default: module.ConversationSkills })));

export function ComposerSheet({ title, children, close }: {
  title: string; children: ReactNode; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog className="conversation-sheet project-dialog settings-dialog composer-sheet"
    ref={ref} aria-labelledby={titleId} onCancel={close}>
    <div className="flex items-center justify-between">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-button" aria-label={`Close ${title.toLowerCase()}`} onClick={close}><X size={18}/></button>
    </div>
    {children}
  </dialog>, document.body);
}

export function SkillsSheet({ id, disabled, configSupported, close }: {
  id: string; disabled: boolean; configSupported: boolean; close: () => void;
}) {
  return <LocalErrorBoundary label="Skills" onClose={close}>
    <ComposerSheet title="Skills" close={close}>
      <Suspense fallback={<p role="status">Loading skills…</p>}>
        <Skills id={id} disabled={disabled} configSupported={configSupported} />
      </Suspense>
    </ComposerSheet>
  </LocalErrorBoundary>;
}

export function DraftGallery({ images, disabled, remove }: {
  images: readonly DraftImage[]; disabled: boolean; remove: (id: string) => void;
}) {
  const [selected, select] = useState<string>();
  const current = images.find(image => image.id === selected);
  if (!images.length) return null;
  return <div className="composer-images" aria-label="Attached images">
    {images.map(image => <figure key={image.id}>
      <button type="button" aria-label={`View ${image.name}`} aria-haspopup="dialog" onClick={() => select(image.id)}>
        <img src={image.url} alt={image.name} />
      </button>
      <figcaption className="truncate text-xs text-muted">{image.name}</figcaption>
      <button className="remove-image" type="button" aria-label={`Remove ${image.name}`} disabled={disabled}
        onClick={() => remove(image.id)}><X size={16} /></button>
    </figure>)}
    {current && <ComposerSheet title="Image preview" close={() => select(undefined)}>
      <img className="mx-auto max-h-[65dvh] object-contain" src={current.url} alt={current.name} />
      <p className="mt-2 break-all text-xs text-muted">{current.name}</p>
    </ComposerSheet>}
  </div>;
}

export function DraftContent({ text, images }: { text: string; images: readonly DraftImage[] }) {
  const prefix = useId();
  return <>
    {images.map(image => <figure key={image.id} className="mb-3">
      <img src={image.url} alt={image.name} className="max-h-80 max-w-full rounded-xl object-contain" />
      <figcaption className="break-all text-xs text-muted">{image.name}</figcaption>
    </figure>)}
    {text.trim() && <MessageMarkdown text={text} images={[]} prefix={`preview-${prefix}-`} complete={false} />}
  </>;
}

export function DraftTools({ attach, skills, preview }: {
  attach?: () => void; skills?: () => void; preview?: () => void;
}) {
  return <div className="draft-tools" role="group" aria-label="Draft tools">
    <button type="button" aria-label="Attach images" title={attach ? "Choose PNG, JPEG, GIF or WebP images" : "Cannot add images to this draft"} disabled={!attach} onClick={attach}><ImagePlus size={17} />Images</button>
    <button type="button" disabled={!skills} onClick={skills}><Wand2 size={17} />Skills</button>
    <button type="button" disabled={!preview} onClick={preview}><Eye size={17} />Preview</button>
  </div>;
}
