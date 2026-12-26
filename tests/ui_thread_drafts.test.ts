import { expect, test } from "bun:test";
import { threadKey } from "../ui/src/device";
import { createDraftStore } from "../ui/src/drafts";
import type { DraftImage } from "../ui/src/image-input";

const image = (id: string): DraftImage => ({ id, name: id, url: "data:image/png;base64,AAAA", bytes: 3 });

test("only subscribers of the edited device/thread are notified", () => {
  const draftFor = createDraftStore();
  const local = draftFor(threadKey("", "same"));
  const other = draftFor(threadKey("", "other"));
  const remote = draftFor(threadKey("laptop", "same"));
  const original = remote.snapshot();
  const notifications: string[] = [];
  const unsubscribe = local.subscribe(() => notifications.push("local"));
  remote.subscribe(() => notifications.push("remote"));
  other.subscribe(() => notifications.push("other"));
  local.edit("first");
  unsubscribe();
  local.edit("second");
  expect(notifications).toEqual(["local"]);
  expect(remote.snapshot()).toBe(original);
  expect(other.snapshot().text).toBe("");
  expect(draftFor(threadKey("", "same")).snapshot().text).toBe("second");
  expect(createDraftStore()(threadKey("", "same")).snapshot().text).toBe("");
});

test("late receipts preserve retyped text and newer images", async () => {
  const draftFor = createDraftStore(async files => files.map(file => image(file.name)));
  const draft = draftFor("a");
  draft.edit("same");
  await draft.addFiles([new File([], "sent")]);
  const sent = draft.snapshot();
  draft.edit("");
  draft.edit("same");
  await draft.addFiles([new File([], "new")]);
  draft.accepted(sent.revision, sent.images);
  expect(draft.snapshot()).toMatchObject({ text: "same", revision: 3, images: [image("new")] });
  draft.accepted(3, draft.snapshot().images);
  expect(draft.snapshot()).toMatchObject({ text: "", revision: 4, images: [] });
});

test("pending reads stay locked across switches and merge with the latest attachment list", async () => {
  let finish!: (value: DraftImage[]) => void;
  let reads = 0;
  const draftFor = createDraftStore(async () => {
    if (++reads === 1) return [image("old")];
    if (reads === 2) return new Promise<DraftImage[]>(resolve => { finish = resolve; });
    throw new Error("invalid image");
  });
  const a = draftFor("a");
  const files = [new File([], "image")];
  await a.addFiles(files);
  const pending = a.addFiles(files);
  expect(draftFor("b").snapshot().reading).toBe(false);
  await draftFor("a").addFiles(files);
  expect(reads).toBe(2);
  a.accepted(0, [image("old")]);
  finish([image("new")]);
  await pending;
  expect(a.snapshot()).toMatchObject({ reading: false, images: [image("new")] });
  await a.addFiles(files);
  expect(a.snapshot()).toMatchObject({ reading: false, imageError: "invalid image", images: [image("new")] });
  expect(draftFor("b").snapshot().imageError).toBeNull();
  a.removeImage("new");
  expect(a.snapshot().images).toEqual([]);
});
