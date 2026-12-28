import { readDraftImages, type DraftImage } from "./image-input";

type Draft = {
  text: string;
  revision: number;
  images: DraftImage[];
  reading: boolean;
  imageError: string | null;
};

function createDraft(readImages: typeof readDraftImages) {
  let draft: Draft = { text: "", revision: 0, images: [], reading: false, imageError: null };
  const listeners = new Set<() => void>();
  function update(change: Partial<Draft>) {
    draft = { ...draft, ...change };
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => draft,
    restore(text: string, images: DraftImage[]) {
      update({ text, images, revision: draft.revision + 1 });
    },
    edit(text: string) {
      update({ text, revision: draft.revision + 1 });
    },
    removeImage(id: string) {
      update({ images: draft.images.filter(image => image.id !== id) });
    },
    accepted(revision: number, sent: DraftImage[]) {
      // A receipt can arrive after switching away, returning and editing the same draft.
      update({
        ...(draft.revision === revision && { text: "", revision: revision + 1 }),
        images: draft.images.filter(image => !sent.some(item => item.id === image.id)),
        imageError: null,
      });
    },
    async addFiles(files: File[]) {
      if (!files.length || draft.reading) return;
      update({ reading: true, imageError: null });
      try {
        const added = await readImages(files, draft.images);
        update({ images: [...draft.images, ...added], reading: false });
      } catch (error) {
        update({ imageError: error instanceof Error ? error.message : "Could not read image.", reading: false });
      }
    },
  };
}

export type ThreadDraft = ReturnType<typeof createDraft>;

// One store per App. Pending reads and receipts stay bound to the originating device/thread
// even while its workspace is unmounted.
export function createDraftStore(readImages = readDraftImages) {
  const drafts = new Map<string, ThreadDraft>();
  return (key: string) => {
    let draft = drafts.get(key);
    if (!draft) {
      draft = createDraft(readImages);
      drafts.set(key, draft);
    }
    return draft;
  };
}
