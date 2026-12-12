import { describe, expect, test } from "vitest";
import { decodeEntities } from "./entities";

describe("decodeEntities", () => {
  test("named and numeric entities", () => {
    expect(decodeEntities("R&amp;D &lt;b&gt; &quot;x&quot; it&#39;s&nbsp;ok")).toBe('R&D <b> "x" it\'s ok');
    expect(decodeEntities("&#8217; &#x2019; &#X41;")).toBe("’ ’ A");
  });
  test("leaves unknown entities and bare ampersands alone, and does not double-decode", () => {
    expect(decodeEntities("a & b &unknown; &amp;lt;")).toBe("a & b &unknown; &lt;");
    expect(decodeEntities("&#99999999999;")).toBe("&#99999999999;");
  });
});
