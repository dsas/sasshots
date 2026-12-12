import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ConnectForm from "./ConnectForm";
import { WpError } from "../lib/wp/client";
import type { WpApi } from "../lib/wp/client";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(
  opts: {
    discover?: (url: string) => Promise<string>;
    me?: () => Promise<{ id: number; name: string }>;
    initial?: Parameters<typeof ConnectForm>[0]["initial"];
    onCancel?: () => void;
    pageProtocol?: string;
  } = {},
) {
  const discover = vi.fn(opts.discover ?? (async () => "https://example.com/wp-json/"));
  const me = vi.fn(opts.me ?? (async () => ({ id: 1, name: "Dean" })));
  const createClient = vi.fn(() => ({ me }) as unknown as WpApi);
  const onConnected = vi.fn();
  render(
    <ConnectForm
      initial={opts.initial}
      onCancel={opts.onCancel}
      onConnected={onConnected}
      discover={discover}
      createClient={createClient}
      pageProtocol={opts.pageProtocol}
    />,
  );
  return { discover, me, createClient, onConnected };
}

async function fill(user: ReturnType<typeof userEvent.setup>, aiKey?: string) {
  await user.type(screen.getByLabelText("Site address"), "Example.com/");
  await user.type(screen.getByLabelText("Username"), "dean");
  await user.type(screen.getByLabelText("Application password"), "abcd efgh");
  if (aiKey) await user.type(screen.getByLabelText("Claude API key (optional)"), aiKey);
}

describe("ConnectForm", () => {
  it("has the heading, labelled fields and a guide link", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Connect your site" })).toBeTruthy();
    const pw = screen.getByLabelText("Application password");
    expect(pw.getAttribute("type")).toBe("password");
    expect(pw.getAttribute("autocomplete")).toBe("off");
    const key = screen.getByLabelText("Claude API key (optional)");
    expect(key.getAttribute("type")).toBe("password");
    expect(key.getAttribute("autocomplete")).toBe("off");
    expect(key.hasAttribute("required")).toBe(false);
    expect(screen.getByLabelText("Site address").getAttribute("inputmode")).toBe("url");
    const link = screen.getByRole("link", { name: /application password/i });
    expect(link.getAttribute("href")).toBe(
      "https://make.wordpress.org/core/2020/11/05/application-passwords-integration-guide/",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("verifies with me(), saves, and calls onConnected with the normalized URL and root", async () => {
    const user = userEvent.setup();
    const { discover, me, createClient, onConnected } = setup();
    await fill(user, "sk-ant-abc");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(discover).toHaveBeenCalledWith("https://example.com");
    expect(createClient).toHaveBeenCalledWith({
      restRoot: "https://example.com/wp-json/",
      username: "dean",
      appPassword: "abcd efgh",
    });
    expect(me).toHaveBeenCalledTimes(1);
    const expected = {
      siteUrl: "https://example.com",
      restRoot: "https://example.com/wp-json/",
      username: "dean",
      appPassword: "abcd efgh",
      aiKey: "sk-ant-abc",
    };
    expect(onConnected).toHaveBeenCalledWith(expected);
    expect(JSON.parse(localStorage.getItem("sasshots.connection")!)).toEqual(expected);
  });

  it("omits an empty AI key", async () => {
    const user = userEvent.setup();
    const { onConnected } = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(onConnected.mock.calls[0][0]).not.toHaveProperty("aiKey");
  });

  it("rejects a non-address without any network call", async () => {
    const user = userEvent.setup();
    const { discover, onConnected } = setup();
    await user.type(screen.getByLabelText("Site address"), "not a url");
    await user.type(screen.getByLabelText("Username"), "dean");
    await user.type(screen.getByLabelText("Application password"), "pw");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "That doesn't look like a web address",
    );
    expect(discover).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("shows a discovery failure", async () => {
    const user = userEvent.setup();
    const { onConnected, createClient } = setup({
      discover: async () => {
        throw new Error("Could not find the WordPress REST API at https://example.com.");
      },
    });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't find the WordPress REST API at that address",
    );
    expect(createClient).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  describe("http:// addresses", () => {
    const failing = async () => {
      throw new Error("not found");
    };
    async function connectTo(user: ReturnType<typeof userEvent.setup>, address: string) {
      await user.type(screen.getByLabelText("Site address"), address);
      await user.type(screen.getByLabelText("Username"), "dean");
      await user.type(screen.getByLabelText("Application password"), "pw");
      await user.click(screen.getByRole("button", { name: "Connect" }));
    }

    it("are upgraded to https when the app is served over https", async () => {
      const user = userEvent.setup();
      const { discover, onConnected } = setup({ pageProtocol: "https:" });
      await connectTo(user, "http://Example.com/blog");
      await waitFor(() => expect(onConnected).toHaveBeenCalled());
      expect(discover).toHaveBeenCalledWith("https://example.com/blog");
      expect(onConnected.mock.calls[0][0].siteUrl).toBe("https://example.com/blog");
    });

    it("say the site must be reachable over https when the upgraded address fails", async () => {
      const user = userEvent.setup();
      setup({ pageProtocol: "https:", discover: failing });
      await connectTo(user, "http://example.com");
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't find the WordPress REST API at that address. Your site needs to be reachable over https.",
      );
    });

    it("are left alone on an http origin, with the plain failure message", async () => {
      const user = userEvent.setup();
      const { discover } = setup({ pageProtocol: "http:", discover: failing });
      await connectTo(user, "http://example.com");
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't find the WordPress REST API at that address",
      );
      expect(discover).toHaveBeenCalledWith("http://example.com");
    });

    it("an https address that fails on an https origin gets no https hint", async () => {
      const user = userEvent.setup();
      setup({ pageProtocol: "https:", discover: failing });
      await connectTo(user, "https://example.com");
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't find the WordPress REST API at that address",
      );
    });
  });

  it.each([401, 403])("shows a bad login for %i", async (status) => {
    const user = userEvent.setup();
    const { onConnected } = setup({
      me: async () => {
        throw new WpError(status, "incorrect_password", "nope");
      },
    });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Username or application password is incorrect",
    );
    expect(onConnected).not.toHaveBeenCalled();
    expect(localStorage.getItem("sasshots.connection")).toBeNull();
  });

  it("says the site ignored the login on rest_not_logged_in", async () => {
    const user = userEvent.setup();
    const { onConnected } = setup({
      me: async () => {
        throw new WpError(401, "rest_not_logged_in", "You are not currently logged in.");
      },
    });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    const text = (await screen.findByRole("alert")).textContent ?? "";
    expect(text).toContain("didn't accept the login");
    expect(text).toContain("www.");
    expect(text).not.toContain("incorrect");
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("shows a network failure", async () => {
    const user = userEvent.setup();
    setup({
      me: async () => {
        throw new WpError(0, "network_error", "boom");
      },
    });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't reach your site. Check the address and try again.",
    );
  });

  it("disables the button while the request is in flight", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const { onConnected } = setup({
      me: () =>
        new Promise((resolve) => {
          release = () => resolve({ id: 1, name: "Dean" });
        }),
    });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    const busy = await screen.findByRole("button", { name: /connecting/i });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
  });

  it("shows a save failure and does not call onConnected", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const user = userEvent.setup();
    const { onConnected } = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't save in this browser",
    );
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("prefills from initial, including secrets as password inputs", () => {
    setup({
      initial: {
        siteUrl: "https://example.com",
        username: "dean",
        appPassword: "abcd",
        aiKey: "sk-ant-1",
      },
    });
    expect((screen.getByLabelText("Site address") as HTMLInputElement).value).toBe(
      "https://example.com",
    );
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("dean");
    const pw = screen.getByLabelText("Application password") as HTMLInputElement;
    expect(pw.value).toBe("abcd");
    expect(pw.type).toBe("password");
    const key = screen.getByLabelText("Claude API key (optional)") as HTMLInputElement;
    expect(key.value).toBe("sk-ant-1");
    expect(key.type).toBe("password");
  });

  it("renders no Cancel button without onCancel", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("calls onCancel from a non-submitting Cancel button", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const { discover } = setup({ onCancel });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("type")).toBe("button");
    await user.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(discover).not.toHaveBeenCalled();
  });
});
