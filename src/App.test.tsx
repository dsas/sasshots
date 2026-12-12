import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { createWpClient } from "./lib/wp/client";
import { discoverRestRoot } from "./lib/wp/site";
import type { Connection } from "./lib/connection/storage";
import { loadPhoto } from "./lib/photos/load-photo";
import { submitPost, SubmitError } from "./state/submit";

vi.mock("./lib/wp/site", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/wp/site")>()),
  discoverRestRoot: vi.fn(),
}));
vi.mock("./lib/wp/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/wp/client")>()),
  createWpClient: vi.fn(),
}));

vi.mock("./lib/photos/load-photo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/photos/load-photo")>()),
  loadPhoto: vi.fn(),
}));
vi.mock("./state/submit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./state/submit")>()),
  submitPost: vi.fn(),
}));

const conn: Connection = {
  siteUrl: "https://blog.example.com",
  restRoot: "https://blog.example.com/wp-json/",
  username: "dean",
  appPassword: "secret-pw",
  aiKey: "sk-ant-1",
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App", () => {
  it("shows the connect form with no saved connection", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "Connect your site" })).toBeTruthy();
  });

  it("shows the site menu when connected, and Edit reopens the form prefilled", async () => {
    localStorage.setItem("sasshots.connection", JSON.stringify(conn));
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByRole("heading", { name: "Connect your site" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Change AI key" }));
    expect(screen.getByRole("heading", { name: "Connect your site" })).toBeTruthy();
    expect((screen.getByLabelText("Application password") as HTMLInputElement).value).toBe(
      "secret-pw",
    );
    expect((screen.getByLabelText("Claude API key (optional)") as HTMLInputElement).value).toBe(
      "sk-ant-1",
    );
  });

  it("Disconnect returns to the connect form", async () => {
    localStorage.setItem("sasshots.connection", JSON.stringify(conn));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("heading", { name: "Connect your site" })).toBeTruthy();
    expect(localStorage.getItem("sasshots.connection")).toBeNull();
  });

  it("Cancel in edit mode returns to the menu with the stored connection unchanged", async () => {
    localStorage.setItem("sasshots.connection", JSON.stringify(conn));
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Edit connection" }));
    await user.type(screen.getByLabelText("Username"), "-changed");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: "Connect your site" })).toBeNull();
    expect(screen.getByRole("button", { name: "blog.example.com" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("sasshots.connection")!)).toEqual(conn);
  });

  it("first-run form has no Cancel", () => {
    render(<App />);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("Edit, change username, submit returns to the menu with the new connection saved", async () => {
    localStorage.setItem("sasshots.connection", JSON.stringify(conn));
    vi.mocked(discoverRestRoot).mockResolvedValue("https://blog.example.com/wp-json/");
    vi.mocked(createWpClient).mockReturnValue({
      me: async () => ({ id: 1, name: "Dean" }),
    } as unknown as ReturnType<typeof createWpClient>);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Edit connection" }));
    const username = screen.getByLabelText("Username");
    await user.clear(username);
    await user.type(username, "newuser");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("button", { name: "blog.example.com" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Connect your site" })).toBeNull();
    expect(JSON.parse(localStorage.getItem("sasshots.connection")!)).toEqual({
      ...conn,
      username: "newuser",
    });
    expect(vi.mocked(createWpClient)).toHaveBeenCalledWith(
      expect.objectContaining({ username: "newuser", appPassword: "secret-pw" }),
    );
  });

  describe("with the post screen", () => {
    beforeEach(() => {
      localStorage.setItem("sasshots.connection", JSON.stringify({ ...conn, aiKey: undefined }));
      URL.createObjectURL = vi.fn(() => "blob:test/1");
      URL.revokeObjectURL = vi.fn();
      vi.mocked(createWpClient).mockReturnValue({
        listTags: async () => [],
      } as unknown as ReturnType<typeof createWpClient>);
      vi.mocked(loadPhoto).mockImplementation(async () => ({
        // Smallest JPEG the stripper accepts, so the post screen's load check passes.
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x01, 0xff, 0xd9]),
        mime: "image/jpeg",
        filename: "a.jpg",
      }));
    });

    async function openPost() {
      const file = new File([new Uint8Array([1])], "a.jpg", { type: "image/jpeg" });
      act(() => {
        fireEvent.drop(window, { dataTransfer: { types: ["Files"], getData: () => "", files: [file] } });
      });
      await waitFor(() =>
        expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(false),
      );
    }

    async function openMenu(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    }

    function actionsDisabled(): boolean[] {
      return ["Edit connection", "Add AI key", "Disconnect"].map(
        (name) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
      );
    }

    it("disables the menu actions while submitting", async () => {
      const user = userEvent.setup();
      vi.mocked(submitPost).mockImplementation(() => new Promise(() => {}));
      render(<App />);
      await openPost();
      await user.click(screen.getByRole("button", { name: "Publish" }));
      await openMenu(user);
      expect(actionsDisabled()).toEqual([true, true, true]);
    });

    it("disables the menu actions while a failed submit is held", async () => {
      const user = userEvent.setup();
      vi.mocked(submitPost).mockRejectedValue(
        new SubmitError("upload", { media: {}, stripped: {}, attached: [] }, new Error("down")),
      );
      render(<App />);
      await openPost();
      await user.click(screen.getByRole("button", { name: "Publish" }));
      await screen.findByRole("alert");
      await openMenu(user);
      expect(actionsDisabled()).toEqual([true, true, true]);
      await user.click(screen.getByRole("button", { name: "Start over" }));
      expect(actionsDisabled()).toEqual([false, false, false]);
    });

    it("with a post open, Edit asks to discard it and declining keeps the post", async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(<App />);
      await openPost();
      await openMenu(user);
      await user.click(screen.getByRole("button", { name: "Edit connection" }));
      expect(confirm).toHaveBeenCalledWith("Discard the current post?");
      expect(screen.queryByRole("heading", { name: "Connect your site" })).toBeNull();
      expect(screen.getByLabelText("Title")).toBeTruthy();
    });

    it("with no post, Edit asks nothing", async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, "confirm");
      render(<App />);
      await openMenu(user);
      await user.click(screen.getByRole("button", { name: "Edit connection" }));
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "Connect your site" })).toBeTruthy();
    });
  });
});
