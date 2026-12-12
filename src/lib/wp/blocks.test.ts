import { describe, expect, test } from "vitest";
import escapingAngle from "../../../tests/fixtures/blocks/escaping-angle.html?raw";
import altEntitiesGallery from "../../../tests/fixtures/blocks/alt-entities-gallery.html?raw";
import altEntities from "../../../tests/fixtures/blocks/alt-entities.html?raw";
import escaping from "../../../tests/fixtures/blocks/escaping.html?raw";
import galleryNoCaption from "../../../tests/fixtures/blocks/gallery-no-caption.html?raw";
import gallery from "../../../tests/fixtures/blocks/gallery.html?raw";
import singleNoCaption from "../../../tests/fixtures/blocks/single-no-caption.html?raw";
import single from "../../../tests/fixtures/blocks/single.html?raw";
import type { WpMedia } from "./types";
import { buildPostContent, imageUrlFor, type BlockImage } from "./blocks";

// The fixtures are written by scripts/make-block-fixtures.mjs with the block
// editor's own serializer.
const dog: BlockImage = {
  id: 11,
  url: "https://e.com/a-1024x768.jpg",
  alt: "A dog",
  caption: "On the beach",
};
const cat: BlockImage = {
  id: 12,
  url: "https://e.com/b-1024x768.jpg",
  alt: "A cat",
  caption: "In the sun",
};
const odd: BlockImage = {
  id: 13,
  url: "https://e.com/c-1024x768.jpg",
  alt: 'Fish & "chips" <3',
  caption: "Tom's <b>café</b> & 🌊",
};
const angle: BlockImage = {
  id: 15,
  url: "https://e.com/e-1024x768.jpg?a=1&b=2",
  alt: `1 > 0, it's "ok"`,
  caption: "1 > 0 &amp; <i>x</i>",
};
const entities: BlockImage = {
  id: 16,
  url: "https://e.com/f-1024x768.jpg",
  alt: "Tom &amp; Jerry © &copy; &#38; &#x26; AT&T",
  caption: "",
};
const bare: BlockImage = {
  id: 14,
  url: "https://e.com/d-1024x768.jpg",
  alt: "No caption",
  caption: "",
};

describe("buildPostContent", () => {
  test("one image is an image block", () => {
    expect(buildPostContent([dog])).toBe(single.trim());
  });

  test("several images are a gallery of image blocks", () => {
    expect(buildPostContent([dog, cat])).toBe(gallery.trim());
  });

  test("escapes alt and caption the way the editor does", () => {
    expect(buildPostContent([odd])).toBe(escaping.trim());
  });

  test("escapes > in alt, & in the url, and an existing entity in the caption", () => {
    expect(buildPostContent([angle])).toBe(escapingAngle.trim());
  });

  test("keeps entity-like sequences in alt and escapes only a bare &", () => {
    const out = buildPostContent([entities]);
    expect(out).toContain('alt="Tom &amp; Jerry © &copy; &#38; &#x26; AT&amp;T"');
    expect(out).toBe(altEntities.trim());
  });

  test("keeps entity-like sequences in alt inside a gallery", () => {
    expect(buildPostContent([entities, cat])).toBe(altEntitiesGallery.trim());
  });

  test("an empty caption omits the figcaption", () => {
    expect(buildPostContent([bare])).toBe(singleNoCaption.trim());
    expect(buildPostContent([bare, cat])).toBe(galleryNoCaption.trim());
  });

  test("no images is empty", () => {
    expect(buildPostContent([])).toBe("");
  });
});

describe("imageUrlFor", () => {
  const full = "https://e.com/a.jpg";
  const large = "https://e.com/a-1024x768.jpg";

  test("prefers the large size", () => {
    const media: WpMedia = {
      id: 1,
      source_url: full,
      media_details: { sizes: { large: { source_url: large } } },
    };
    expect(imageUrlFor(media)).toBe(large);
  });

  test.each<[string, WpMedia]>([
    ["no media_details", { id: 1, source_url: full }],
    ["no sizes", { id: 1, source_url: full, media_details: {} }],
    ["no large size", { id: 1, source_url: full, media_details: { sizes: { thumbnail: { source_url: "t" } } } }],
    ["empty large url", { id: 1, source_url: full, media_details: { sizes: { large: { source_url: "" } } } }],
    [
      "non-string large url",
      { id: 1, source_url: full, media_details: { sizes: { large: { source_url: 5 as unknown as string } } } },
    ],
    ["null large entry", { id: 1, source_url: full, media_details: { sizes: { large: null as never } } }],
  ])("falls back to source_url with %s", (_name, media) => {
    expect(imageUrlFor(media)).toBe(full);
  });
});
