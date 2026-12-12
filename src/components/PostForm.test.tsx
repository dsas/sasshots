import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PostScreen from "./PostScreen";
import type { Connection } from "../lib/connection/storage";
import type { DropItem } from "../lib/drop/parse-drop";
import { PhotoLoadError, type LoadedPhoto } from "../lib/photos/load-photo";
import type { WpApi, WpPost, WpTag } from "../lib/wp/client";
import { AiError } from "../lib/ai/claude";
import type { RunAiArgs, RunAiResult } from "../state/ai-runner";
import type { PostState } from "../state/post";
import { SubmitError, type SubmitProgress } from "../state/submit";

const conn: Connection = {
  siteUrl: "https://blog.example.com",
  restRoot: "https://blog.example.com/wp-json/",
  username: "dean",
  appPassword: "secret-pw",
  aiKey: "sk-ant-1",
};

const NOW = new Date(2026, 9, 24, 10, 42, 0);

type Loadable = Extract<DropItem, { kind: "file" | "url" }>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Smallest JPEG the stripper accepts: SOI, an empty SOS, one scan byte, EOI.
const MIN_JPEG = [0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x01, 0xff, 0xd9];
// Ends before any scan: loads (magic bytes match) but can't be stripped.
const DAMAGED_JPEG = [0xff, 0xd8, 0xff, 0xd9];

function photo(name: string, bytes: number[] = MIN_JPEG): LoadedPhoto {
  return { bytes: new Uint8Array(bytes), mime: "image/jpeg", filename: name };
}

function file(name: string): File {
  return new File([new Uint8Array([1])], name, { type: "image/jpeg" });
}

function nameOf(item: Loadable): string {
  return item.kind === "file" ? item.file.name : item.url;
}

function dt(opts: { files?: File[]; uriList?: string; html?: string } = {}) {
  const data: Record<string, string> = {};
  if (opts.uriList) data["text/uri-list"] = opts.uriList;
  if (opts.html) data["text/html"] = opts.html;
  return {
    types: [...Object.keys(data), ...(opts.files?.length ? ["Files"] : [])],
    getData: (t: string) => data[t] ?? "",
    files: opts.files ?? [],
  };
}

function drop(transfer: ReturnType<typeof dt>): boolean {
  let result = true;
  act(() => {
    fireEvent.dragOver(window, { dataTransfer: transfer });
    result = fireEvent.drop(window, { dataTransfer: transfer });
  });
  return result;
}

interface SetupOpts {
  loadPhoto?: (item: Loadable) => Promise<LoadedPhoto>;
  submitPost?: (
    state: PostState,
    api: WpApi,
    tags: WpTag[],
    progress?: SubmitProgress,
  ) => Promise<{ post: WpPost; progress: SubmitProgress }>;
  runAiForBatch?: (args: RunAiArgs) => Promise<RunAiResult>;
  listTags?: () => Promise<WpTag[]>;
  connection?: Connection;
  onStatusChange?: (s: { hasPost: boolean; busy: boolean }) => void;
}

const emptyProgress: SubmitProgress = { media: {}, stripped: {}, attached: [] };

function setup(opts: SetupOpts = {}) {
  const loadPhoto = vi.fn(opts.loadPhoto ?? (async (item: Loadable) => photo(nameOf(item))));
  const submitPost = vi.fn(
    opts.submitPost ??
      (async () => ({
        post: { id: 7, link: "https://blog.example.com/?p=7", status: "publish" },
        progress: emptyProgress,
      })),
  );
  const runAiForBatch = vi.fn(opts.runAiForBatch ?? (async (): Promise<RunAiResult> => ({ ok: true })));
  const listTags = vi.fn(opts.listTags ?? (async () => [] as WpTag[]));
  const api = { listTags } as unknown as WpApi;
  const createClient = vi.fn(() => api);
  const now = vi.fn(() => NOW);
  const utils = render(
    <PostScreen
      connection={opts.connection ?? conn}
      loadPhoto={loadPhoto}
      createClient={createClient}
      submitPost={submitPost}
      runAiForBatch={runAiForBatch}
      now={now}
      onStatusChange={opts.onStatusChange}
    />,
  );
  return { loadPhoto, submitPost, runAiForBatch, listTags, api, createClient, utils };
}

function tiles() {
  return within(screen.getByRole("list", { name: "Photos" })).getAllByRole("listitem");
}

/** Disabled directly or through a disabled fieldset (jsdom's `.disabled` ignores the fieldset). */
function isDisabled(el: Element): boolean {
  return el.matches(":disabled");
}

function submitButton() {
  return screen.getByRole("button", { name: /^(Publish|Save draft)$/ }) as HTMLButtonElement;
}

async function dropReady(files: File[]) {
  drop(dt({ files }));
  await waitFor(() => expect(submitButton().disabled).toBe(false));
}

let created: string[];
let revoked: string[];

beforeEach(() => {
  created = [];
  revoked = [];
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${++n}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PostScreen", () => {
  it("dropping two files shows two tiles, the gallery badge, and the first tile featured", async () => {
    setup();
    drop(dt({ files: [file("a.jpg"), file("b.jpg")] }));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    expect(screen.getByText("Gallery · 2 images")).toBeTruthy();
    const [first, second] = tiles();
    expect(within(first!).getByRole("button", { name: "Featured" })).toBeTruthy();
    expect(within(second!).getByRole("button", { name: "Make featured" })).toBeTruthy();
    expect(screen.getByLabelText("Caption for photo 2")).toBeTruthy();
    expect(screen.getByLabelText("Alt text for photo 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reorder photo 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove photo 2" })).toBeTruthy();
  });

  it("starring the second photo makes it featured", async () => {
    const user = userEvent.setup();
    setup();
    await dropReady([file("a.jpg"), file("b.jpg")]);
    await user.click(screen.getByRole("button", { name: "Make featured" }));
    expect(within(tiles()[1]!).getByRole("button", { name: "Featured" })).toBeTruthy();
    expect(within(tiles()[0]!).getByRole("button", { name: "Make featured" })).toBeTruthy();
  });

  it("a single photo shows the Image badge", async () => {
    setup();
    await dropReady([file("a.jpg")]);
    expect(screen.getByText("Image")).toBeTruthy();
  });

  it("the strip checkbox is labelled and starts checked", async () => {
    setup();
    await dropReady([file("a.jpg")]);
    const box = screen.getByLabelText("Strip location & metadata from these photos") as HTMLInputElement;
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(true);
  });

  it("every field is labelled and the date defaults to now in local time", async () => {
    setup();
    await dropReady([file("a.jpg")]);
    expect(screen.getByLabelText("Title")).toBeTruthy();
    expect(screen.getByLabelText("Tags")).toBeTruthy();
    const date = screen.getByLabelText("Date") as HTMLInputElement;
    expect(date.type).toBe("datetime-local");
    expect(date.value).toBe("2026-10-24T10:42");
  });

  it("a changed date reaches submitPost as that local time", async () => {
    const user = userEvent.setup();
    const { submitPost } = setup();
    await dropReady([file("a.jpg")]);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-31T23:05" } });
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-12-31T23:05");
    await user.click(submitButton());
    await waitFor(() => expect(submitPost).toHaveBeenCalled());
    expect(submitPost.mock.calls[0]![0].date.getTime()).toBe(new Date(2026, 11, 31, 23, 5).getTime());
  });

  it("reads Publish, and Save draft from the menu changes the label and submits a draft", async () => {
    const user = userEvent.setup();
    const { submitPost } = setup();
    await dropReady([file("a.jpg")]);
    expect(submitButton().textContent).toBe("Publish");
    const toggle = screen.getByRole("button", { name: "Choose publish or draft" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("menuitemradio", { name: "Save draft" }));
    expect(submitButton().textContent).toBe("Save draft");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(submitButton());
    await waitFor(() => expect(submitPost).toHaveBeenCalledTimes(1));
    expect(submitPost.mock.calls[0]![0].mode).toBe("draft");
  });

  it("the publish menu closes when focus leaves it", async () => {
    const user = userEvent.setup();
    setup();
    await dropReady([file("a.jpg")]);
    await user.click(screen.getByRole("button", { name: "Choose publish or draft" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    await user.click(screen.getByLabelText("Title"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("an errored photo disables submit with a hint until it is removed", async () => {
    const user = userEvent.setup();
    setup({
      loadPhoto: async (item) => {
        if (nameOf(item) === "bad.jpg") throw new PhotoLoadError("fetch-failed");
        return photo(nameOf(item));
      },
    });
    drop(dt({ files: [file("good.jpg"), file("bad.jpg")] }));
    await screen.findByRole("button", { name: "Retry" });
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText("Remove or retry the photos that didn't load.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove photo 2" }));
    expect(submitButton().disabled).toBe(false);
    expect(screen.queryByText("Remove or retry the photos that didn't load.")).toBeNull();
  });

  it("a damaged JPEG fails its tile with Remove only, and submit waits until it is removed", async () => {
    const user = userEvent.setup();
    const { runAiForBatch } = setup({
      loadPhoto: async (item) => photo(nameOf(item), nameOf(item) === "bad.jpg" ? DAMAGED_JPEG : MIN_JPEG),
    });
    drop(dt({ files: [file("good.jpg"), file("bad.jpg")] }));
    expect(await screen.findByText("This photo's file looks damaged and can't be uploaded.")).toBeTruthy();
    const bad = tiles()[1]!;
    expect(within(bad).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(bad).getByRole("button", { name: "Remove photo 2" })).toBeTruthy();
    expect(bad.querySelector("img")).toBeNull();
    expect(submitButton().disabled).toBe(true);
    await waitFor(() => expect(runAiForBatch).toHaveBeenCalled());
    expect(runAiForBatch.mock.calls[0]![0].photoIds).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Remove photo 2" }));
    expect(submitButton().disabled).toBe(false);
  });

  it("checks a photo can be stripped even when stripping is turned off", async () => {
    const user = userEvent.setup();
    setup({
      loadPhoto: async (item) => photo(nameOf(item), nameOf(item) === "bad.jpg" ? DAMAGED_JPEG : MIN_JPEG),
    });
    await dropReady([file("good.jpg")]);
    await user.click(screen.getByLabelText("Strip location & metadata from these photos"));
    drop(dt({ files: [file("bad.jpg")] }));
    expect(await screen.findByText("This photo's file looks damaged and can't be uploaded.")).toBeTruthy();
    expect(submitButton().disabled).toBe(true);
  });

  describe("onStatusChange", () => {
    function last(fn: ReturnType<typeof vi.fn>) {
      return fn.mock.calls.at(-1)![0];
    }

    it("reports hasPost once photos exist, and busy while submitting", async () => {
      const user = userEvent.setup();
      const onStatusChange = vi.fn();
      const d = deferred<{ post: WpPost; progress: SubmitProgress }>();
      setup({ onStatusChange, submitPost: () => d.promise });
      expect(last(onStatusChange)).toEqual({ hasPost: false, busy: false });
      await dropReady([file("a.jpg")]);
      expect(last(onStatusChange)).toEqual({ hasPost: true, busy: false });
      await user.click(submitButton());
      expect(last(onStatusChange)).toEqual({ hasPost: true, busy: true });
      await act(async () =>
        d.resolve({ post: { id: 7, link: "https://blog.example.com/?p=7", status: "publish" }, progress: emptyProgress }),
      );
      expect(last(onStatusChange)).toEqual({ hasPost: false, busy: false });
    });

    it("stays busy while a failed submit's progress is held, until Start over", async () => {
      const user = userEvent.setup();
      const onStatusChange = vi.fn();
      setup({
        onStatusChange,
        submitPost: async () => Promise.reject(new SubmitError("upload", emptyProgress, new Error("down"))),
      });
      await dropReady([file("a.jpg")]);
      await user.click(submitButton());
      await screen.findByRole("alert");
      expect(last(onStatusChange)).toEqual({ hasPost: true, busy: true });
      await user.click(screen.getByRole("button", { name: "Start over" }));
      expect(last(onStatusChange)).toEqual({ hasPost: false, busy: false });
    });

    it("reports idle on unmount", async () => {
      const onStatusChange = vi.fn();
      const { utils } = setup({ onStatusChange });
      await dropReady([file("a.jpg")]);
      utils.unmount();
      expect(last(onStatusChange)).toEqual({ hasPost: false, busy: false });
    });
  });

  it("a HEIC tile shows its message and Remove, with no Retry", async () => {
    setup({ loadPhoto: async () => Promise.reject(new PhotoLoadError("heic")) });
    drop(dt({ files: [file("a.heic")] }));
    expect(await screen.findByText("HEIC isn't supported yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove photo 1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("a fetch-failed tile offers Retry and Remove, and Retry loads it again", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const { loadPhoto } = setup({
      loadPhoto: async (item) => {
        calls++;
        if (calls === 1) throw new PhotoLoadError("fetch-failed");
        return photo(nameOf(item));
      },
    });
    drop(dt({ uriList: "https://example.com/a.jpg" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Remove photo 1" })).toBeTruthy();
    expect(submitButton().disabled).toBe(true);
    await user.click(retry);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(loadPhoto).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(tiles()[0]!.querySelector("img")).toBeTruthy();
  });

  it("an unexpected load error maps to unknown and still offers Retry", async () => {
    setup({ loadPhoto: async () => Promise.reject(new TypeError("arrayBuffer failed")) });
    drop(dt({ files: [file("a.jpg")] }));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByText("Couldn't read this photo")).toBeTruthy();
  });

  it("shows the Google Photos message for google-needs-file and adds no tile", async () => {
    const { loadPhoto } = setup();
    drop(dt({ html: '<img src="https://photos.fife.usercontent.google.com/pw/abc=w100">' }));
    const notice = await screen.findByText(
      "Drag from Google Photos in Chrome, or download the photo and drop the file here.",
    );
    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Photos" })).toBeNull();
    expect(loadPhoto).not.toHaveBeenCalled();
  });

  it("blob-url and not-image rejections each show their own message, once per reason", async () => {
    setup();
    drop(dt({ html: '<img src="blob:https://x/1"><img src="blob:https://x/2">' }));
    const blob = await screen.findAllByRole("status");
    expect(blob).toHaveLength(1);
    const blobText = blob[0]!.textContent;
    drop(dt({ uriList: "https://example.com/album" }));
    const notImage = await screen.findAllByRole("status");
    expect(notImage).toHaveLength(1);
    expect(notImage[0]!.textContent).not.toBe(blobText);
    expect(notImage[0]!.textContent).not.toMatch(/Google Photos/);
    expect(blobText).not.toMatch(/Google Photos in Chrome/);
    expect(screen.queryByRole("list", { name: "Photos" })).toBeNull();
  });

  it("always prevents the browser's default on dragover and drop", async () => {
    setup();
    let over = true;
    act(() => {
      over = fireEvent.dragOver(window, { dataTransfer: dt() });
    });
    expect(over).toBe(false);
    expect(drop(dt({ files: [file("a.jpg")] }))).toBe(false);
  });

  it("highlights the drop zone while dragging", () => {
    const { utils } = setup();
    act(() => {
      fireEvent.dragOver(window, { dataTransfer: dt() });
    });
    expect(utils.container.querySelector(".drop-zone.is-dragging")).toBeTruthy();
    act(() => {
      fireEvent.drop(window, { dataTransfer: dt() });
    });
    expect(utils.container.querySelector(".drop-zone.is-dragging")).toBeNull();
  });

  it("Choose files opens a hidden multi-file input that adds photos", async () => {
    const { utils } = setup();
    const input = utils.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe("image/jpeg,image/png,image/webp,image/heic,.heic");
    expect(input.hidden).toBe(true);
    const click = vi.spyOn(input, "click");
    await userEvent.setup().click(screen.getByRole("button", { name: "Choose files" }));
    expect(click).toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [file("a.jpg")] } });
    await waitFor(() => expect(tiles()).toHaveLength(1));
  });

  it("disables submit while a photo is loading", async () => {
    const d = deferred<LoadedPhoto>();
    setup({ loadPhoto: () => d.promise });
    drop(dt({ files: [file("a.jpg")] }));
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(submitButton().disabled).toBe(true);
    await act(async () => d.resolve(photo("a.jpg")));
    expect(submitButton().disabled).toBe(false);
  });

  it("disables submit while submitting and ignores drops meanwhile", async () => {
    const user = userEvent.setup();
    const d = deferred<{ post: WpPost; progress: SubmitProgress }>();
    const { loadPhoto } = setup({ submitPost: () => d.promise });
    await dropReady([file("a.jpg")]);
    await user.click(submitButton());
    expect(submitButton().disabled).toBe(true);
    expect(isDisabled(screen.getByLabelText("Title"))).toBe(true);
    expect(drop(dt({ files: [file("b.jpg")] }))).toBe(false);
    expect(tiles()).toHaveLength(1);
    expect(loadPhoto).toHaveBeenCalledTimes(1);
    await act(async () =>
      d.resolve({ post: { id: 7, link: "https://blog.example.com/?p=7", status: "publish" }, progress: emptyProgress }),
    );
  });

  it("on publish success links to the post and resets to the drop zone, revoking previews", async () => {
    const user = userEvent.setup();
    setup();
    await dropReady([file("a.jpg"), file("b.jpg")]);
    await user.click(submitButton());
    const link = (await screen.findByRole("link", { name: "View post" })) as HTMLAnchorElement;
    expect(link.href).toBe("https://blog.example.com/?p=7");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose files" })).toBeTruthy();
    expect(created).toHaveLength(2);
    expect([...revoked].sort()).toEqual([...created].sort());
  });

  it("on draft success links to the edit screen", async () => {
    const user = userEvent.setup();
    setup({
      submitPost: async () => ({
        post: { id: 9, link: "https://blog.example.com/?p=9", status: "draft" },
        progress: emptyProgress,
      }),
    });
    await dropReady([file("a.jpg")]);
    await user.click(submitButton());
    const link = (await screen.findByRole("link", { name: "Edit draft" })) as HTMLAnchorElement;
    expect(link.href).toBe("https://blog.example.com/wp-admin/post.php?post=9&action=edit");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
  });

  it("a future post says Scheduled and links to the post", async () => {
    const user = userEvent.setup();
    setup({
      submitPost: async () => ({
        post: { id: 9, link: "https://blog.example.com/?p=9", status: "future" },
        progress: emptyProgress,
      }),
    });
    await dropReady([file("a.jpg")]);
    await user.click(submitButton());
    expect(await screen.findByRole("link", { name: "View post" })).toBeTruthy();
    expect(screen.getByText(/Scheduled/)).toBeTruthy();
  });

  describe("after a SubmitError", () => {
    const held: SubmitProgress = { media: { x: { id: 1, source_url: "u" } }, stripped: { x: true }, attached: [] };

    async function failOnce() {
      const user = userEvent.setup();
      let calls = 0;
      const ctx = setup({
        submitPost: async () => {
          calls++;
          if (calls === 1) throw new SubmitError("tags", held, new Error("Tag service down"));
          return {
            post: { id: 7, link: "https://blog.example.com/?p=7", status: "publish" },
            progress: emptyProgress,
          };
        },
      });
      await dropReady([file("a.jpg"), file("b.jpg")]);
      await user.click(submitButton());
      const alert = await screen.findByRole("alert");
      return { ...ctx, user, alert };
    }

    it("shows the failed step in plain words", async () => {
      const { alert } = await failOnce();
      expect(alert.textContent).toMatch(/tags/i);
      expect(alert.textContent).toMatch(/Tag service down/);
    });

    it("locks the form: no edits, drops, strip, mode, reorder or remove", async () => {
      const { loadPhoto } = await failOnce();
      expect(isDisabled(screen.getByLabelText("Title"))).toBe(true);
      expect(isDisabled(screen.getByLabelText("Caption for photo 1"))).toBe(true);
      expect(isDisabled(screen.getByLabelText("Tags"))).toBe(true);
      expect(isDisabled(screen.getByLabelText("Date"))).toBe(true);
      expect(isDisabled(screen.getByLabelText("Strip location & metadata from these photos"))).toBe(true);
      expect(isDisabled(screen.getByRole("button", { name: "Choose publish or draft" }))).toBe(true);
      expect(isDisabled(screen.getByRole("button", { name: "Remove photo 1" }))).toBe(true);
      expect(isDisabled(screen.getByRole("button", { name: "Reorder photo 1" }))).toBe(true);
      expect(isDisabled(screen.getByRole("button", { name: "Make featured" }))).toBe(true);
      expect(submitButton().disabled).toBe(true);
      expect(isDisabled(screen.getByRole("button", { name: "Choose files" }))).toBe(true);
      expect(drop(dt({ files: [file("c.jpg")] }))).toBe(false);
      expect(tiles()).toHaveLength(2);
      expect(loadPhoto).toHaveBeenCalledTimes(2);
    });

    it("Retry calls submitPost with the held progress", async () => {
      const { user, submitPost } = await failOnce();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(submitPost).toHaveBeenCalledTimes(2));
      expect(submitPost.mock.calls[1]![3]).toBe(held);
      expect(await screen.findByRole("link", { name: "View post" })).toBeTruthy();
    });

    it("Start over discards the progress, resets the post and revokes every preview", async () => {
      const { user, submitPost } = await failOnce();
      await user.click(screen.getByRole("button", { name: "Start over" }));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByLabelText("Title")).toBeNull();
      expect([...revoked].sort()).toEqual([...created].sort());
      await dropReady([file("c.jpg")]);
      await user.click(submitButton());
      await waitFor(() => expect(submitPost).toHaveBeenCalledTimes(2));
      expect(submitPost.mock.calls[1]![3]).toBeUndefined();
    });
  });

  it("shows a plain Error's message from submitPost", async () => {
    const user = userEvent.setup();
    setup({ submitPost: async () => Promise.reject(new Error("Every photo must be ready before posting")) });
    await dropReady([file("a.jpg")]);
    await user.click(submitButton());
    expect((await screen.findByRole("alert")).textContent).toMatch("Every photo must be ready before posting");
    expect(isDisabled(screen.getByLabelText("Title"))).toBe(false);
  });

  it("a load that finishes after its photo was removed revokes its preview URL", async () => {
    const user = userEvent.setup();
    const d = deferred<LoadedPhoto>();
    setup({ loadPhoto: () => d.promise });
    drop(dt({ files: [file("a.jpg")] }));
    await waitFor(() => expect(tiles()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Remove photo 1" }));
    await act(async () => d.resolve(photo("a.jpg")));
    expect(created.filter((u) => !revoked.includes(u))).toEqual([]);
  });

  it("removing a photo revokes its preview URL", async () => {
    const user = userEvent.setup();
    setup();
    await dropReady([file("a.jpg"), file("b.jpg")]);
    await user.click(screen.getByRole("button", { name: "Remove photo 1" }));
    expect(revoked).toEqual([created[0]]);
    expect(tiles()).toHaveLength(1);
  });

  it("unmounting revokes every preview URL", async () => {
    const { utils } = setup();
    await dropReady([file("a.jpg"), file("b.jpg")]);
    utils.unmount();
    expect([...revoked].sort()).toEqual([...created].sort());
  });

  describe("AI", () => {
    it("runs once per drop after every item settles, with that drop's ready ids", async () => {
      const a = deferred<LoadedPhoto>();
      const b = deferred<LoadedPhoto>();
      const loads = [a, b];
      let i = 0;
      const { runAiForBatch } = setup({
        loadPhoto: () => loads[i++]!.promise,
        listTags: async () => [{ id: 1, name: "Beach &amp; Sea" }],
      });
      drop(dt({ files: [file("a.jpg"), file("b.jpg")] }));
      await act(async () => a.resolve(photo("a.jpg")));
      expect(runAiForBatch).not.toHaveBeenCalled();
      await act(async () => b.reject(new PhotoLoadError("not-image")));
      await waitFor(() => expect(runAiForBatch).toHaveBeenCalledTimes(1));
      const args = runAiForBatch.mock.calls[0]![0];
      expect(args.photoIds).toHaveLength(1);
      expect(args.state.photos.find((p) => p.id === args.photoIds[0])?.status).toBe("ready");
      expect(args.apiKey).toBe("sk-ant-1");
      expect(args.existingTags).toEqual(["Beach & Sea"]);
    });

    it("marks AI-filled fields with an AI suggestion marker until edited", async () => {
      const user = userEvent.setup();
      setup({
        runAiForBatch: async ({ dispatch, photoIds }) => {
          dispatch({
            type: "applyAi",
            title: "Saturday at the coast",
            tags: ["beach"],
            photos: [{ id: photoIds[0]!, caption: "Waves", alt: "Waves on sand" }],
          });
          return { ok: true };
        },
      });
      drop(dt({ files: [file("a.jpg")] }));
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Saturday at the coast"));
      expect(screen.getAllByRole("img", { name: "AI suggestion" })).toHaveLength(4);
      await user.type(screen.getByLabelText("Title"), "!");
      expect(screen.getAllByRole("img", { name: "AI suggestion" })).toHaveLength(3);
    });

    it("submitting aborts a running AI request", async () => {
      const user = userEvent.setup();
      let signal: AbortSignal | undefined;
      setup({
        runAiForBatch: ({ signal: s }) => {
          signal = s;
          return new Promise(() => {});
        },
      });
      await dropReady([file("a.jpg")]);
      await waitFor(() => expect(signal).toBeDefined());
      expect(signal!.aborted).toBe(false);
      await user.click(submitButton());
      expect(signal!.aborted).toBe(true);
    });

    it("unmounting aborts a running AI request", async () => {
      let signal: AbortSignal | undefined;
      const { utils } = setup({
        runAiForBatch: ({ signal: s }) => {
          signal = s;
          return new Promise(() => {});
        },
      });
      await dropReady([file("a.jpg")]);
      await waitFor(() => expect(signal).toBeDefined());
      utils.unmount();
      expect(signal!.aborted).toBe(true);
    });

    it("shows a quiet notice when AI fails", async () => {
      setup({ runAiForBatch: async () => ({ ok: false, error: new AiError("network", "x") }) });
      drop(dt({ files: [file("a.jpg")] }));
      const notice = await screen.findByText("AI suggestions didn't work this time.");
      expect(notice.closest('[role="status"]')).toBeTruthy();
    });

    it("says the key was rejected when AI fails with auth", async () => {
      setup({ runAiForBatch: async () => ({ ok: false, error: new AiError("auth", "x") }) });
      drop(dt({ files: [file("a.jpg")] }));
      const notice = await screen.findByText("AI key was rejected — check it in the site menu.");
      expect(notice.closest('[role="status"]')).toBeTruthy();
    });
  });

  describe("tags", () => {
    it("loads tags once and autocompletes decoded names by case-insensitive prefix", async () => {
      const user = userEvent.setup();
      const raw: WpTag[] = [
        { id: 1, name: "Beach &amp; Sea" },
        { id: 2, name: "beachcombing" },
        { id: 3, name: "Family" },
      ];
      const { listTags, submitPost } = setup({ listTags: async () => raw });
      await dropReady([file("a.jpg")]);
      await user.type(screen.getByLabelText("Tags"), "BEA");
      const options = screen.getAllByRole("option").map((o) => o.textContent);
      expect(options).toEqual(["Beach & Sea", "beachcombing"]);
      await user.click(screen.getByRole("option", { name: "Beach & Sea" }));
      await user.type(screen.getByLabelText("Tags"), "sunset{Enter}");
      const tagList = screen.getByRole("list", { name: "Selected tags" });
      expect(within(tagList).getByText("Beach & Sea")).toBeTruthy();
      expect(within(tagList).getByText("sunset")).toBeTruthy();
      await user.click(submitButton());
      await waitFor(() => expect(submitPost).toHaveBeenCalled());
      expect(submitPost.mock.calls[0]![0].tags.values).toEqual(["Beach & Sea", "sunset"]);
      expect(submitPost.mock.calls[0]![2]).toBe(raw);
      expect(listTags).toHaveBeenCalledTimes(1);
    });

    it("a tag-load failure shows a quiet notice and posting still works", async () => {
      const user = userEvent.setup();
      const { submitPost } = setup({ listTags: async () => Promise.reject(new Error("down")) });
      expect((await screen.findByRole("status")).textContent).toMatch(/tags/i);
      await dropReady([file("a.jpg")]);
      await user.type(screen.getByLabelText("Tags"), "be");
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      await user.click(submitButton());
      await waitFor(() => expect(submitPost).toHaveBeenCalled());
      expect(submitPost.mock.calls[0]![2]).toEqual([]);
    });
  });
});
