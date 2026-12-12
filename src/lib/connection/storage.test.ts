import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearConnection, loadConnection, saveConnection, type Connection } from "./storage";

const KEY = "sasshots.connection";
const base: Connection = {
  siteUrl: "https://example.com",
  restRoot: "https://example.com/wp-json/",
  username: "dean",
  appPassword: "abcd efgh",
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("connection storage", () => {
  it("round-trips under sasshots.connection", () => {
    const full = { ...base, aiKey: "sk-ant-123" };
    expect(saveConnection(full)).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(full);
    expect(loadConnection()).toEqual(full);
  });

  it("stores an empty or whitespace aiKey as absent", () => {
    saveConnection({ ...base, aiKey: "   " });
    expect(JSON.parse(localStorage.getItem(KEY)!)).not.toHaveProperty("aiKey");
    expect(loadConnection()).toEqual(base);
  });

  it("returns null when nothing is stored", () => {
    expect(loadConnection()).toBeNull();
  });

  it("returns null on corrupt JSON", () => {
    localStorage.setItem(KEY, "{nope");
    expect(loadConnection()).toBeNull();
  });

  it("returns null on the wrong shape", () => {
    localStorage.setItem(KEY, JSON.stringify({ ...base, username: 5 }));
    expect(loadConnection()).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ ...base, aiKey: 7 }));
    expect(loadConnection()).toBeNull();
    localStorage.setItem(KEY, JSON.stringify([base]));
    expect(loadConnection()).toBeNull();
    localStorage.setItem(KEY, "null");
    expect(loadConnection()).toBeNull();
    const { restRoot: _omit, ...partial } = base;
    localStorage.setItem(KEY, JSON.stringify(partial));
    expect(loadConnection()).toBeNull();
  });

  it("returns null when localStorage throws on read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(loadConnection()).toBeNull();
  });

  it("reports false when localStorage throws on write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(saveConnection(base)).toBe(false);
  });

  it("clearConnection removes the key and tolerates a throwing storage", () => {
    saveConnection(base);
    clearConnection();
    expect(localStorage.getItem(KEY)).toBeNull();
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(() => clearConnection()).not.toThrow();
  });
});
