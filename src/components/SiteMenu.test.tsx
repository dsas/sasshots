import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SiteMenu from "./SiteMenu";
import type { Connection } from "../lib/connection/storage";

const conn: Connection = {
  siteUrl: "https://blog.example.com/sub",
  restRoot: "https://blog.example.com/sub/wp-json/",
  username: "dean",
  appPassword: "pw",
};

beforeEach(() => localStorage.setItem("sasshots.connection", JSON.stringify(conn)));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function setup(connection: Connection = conn, extra: { disabled?: boolean; hasPost?: boolean } = {}) {
  const onEdit = vi.fn();
  const onDisconnect = vi.fn();
  render(<SiteMenu connection={connection} onEdit={onEdit} onDisconnect={onDisconnect} {...extra} />);
  return { onEdit, onDisconnect };
}

describe("SiteMenu", () => {
  it("shows the host and opens a menu", async () => {
    const user = userEvent.setup();
    setup();
    const toggle = screen.getByRole("button", { name: "blog.example.com" });
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Edit connection" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add AI key" })).toBeTruthy();
  });

  it("offers Change AI key when a key exists and calls onEdit", async () => {
    const user = userEvent.setup();
    const { onEdit } = setup({ ...conn, aiKey: "sk-ant-1" });
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Change AI key" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("Edit connection calls onEdit", async () => {
    const user = userEvent.setup();
    const { onEdit } = setup();
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Edit connection" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("Disconnect confirms, clears storage, then calls onDisconnect", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { onDisconnect } = setup();
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("sasshots.connection")).toBeNull();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("keeps the connection when the confirm is declined", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onDisconnect } = setup();
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(localStorage.getItem("sasshots.connection")).not.toBeNull();
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it("disables every action but keeps the toggle while disabled", async () => {
    const user = userEvent.setup();
    setup(conn, { disabled: true });
    const toggle = screen.getByRole("button", { name: "blog.example.com" }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    await user.click(toggle);
    for (const name of ["Edit connection", "Add AI key", "Disconnect"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("with a post open, Edit asks to discard it and declining does nothing", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onEdit } = setup(conn, { hasPost: true });
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Edit connection" }));
    expect(confirm).toHaveBeenCalledWith("Discard the current post?");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("with a post open, accepting the discard proceeds to Edit", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { onEdit } = setup(conn, { hasPost: true });
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Add AI key" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("with a post open, Disconnect asks to discard first, then its own confirm", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { onDisconnect } = setup(conn, { hasPost: true });
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0]![0]).toBe("Discard the current post?");
    expect(confirm.mock.calls[1]![0]).toMatch(/^Disconnect from/);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("with a post open, declining the discard skips the disconnect confirm", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onDisconnect } = setup(conn, { hasPost: true });
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(localStorage.getItem("sasshots.connection")).not.toBeNull();
  });

  it("with no post, Edit asks nothing", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm");
    const { onEdit } = setup();
    await user.click(screen.getByRole("button", { name: "blog.example.com" }));
    await user.click(screen.getByRole("button", { name: "Edit connection" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
