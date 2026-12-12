// Generates tests/fixtures/blocks/*.html with the block editor's own serializer
// (the code the editor's save path runs), so src/lib/wp/blocks.ts can be checked
// against exactly what Gutenberg writes.
//
//   node scripts/make-block-fixtures.mjs
//
// @wordpress/block-library is written for bundlers (ESM-only transitive
// dependencies, CSS and JSON imports, DOM globals), so the script bundles the
// generator with esbuild into a temp file and runs that under jsdom globals.
import { build } from "esbuild";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "tests", "fixtures", "blocks");

// The editor packages expect a browser environment. jsdom cannot parse the
// modern CSS some packages inject at load time; that is irrelevant here, so its
// console is left unconnected.
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  virtualConsole: new VirtualConsole(),
});
const w = dom.window;
const define = (key, value) =>
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
define("window", w);
define("document", w.document);
define("navigator", w.navigator);
for (const key of Object.getOwnPropertyNames(w)) {
  if (!(key in globalThis) && /^[A-Z]/.test(key)) define(key, w[key]);
}
for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia"]) {
  if (typeof w[key] === "function" && !(key in globalThis)) define(key, w[key].bind(w));
}

const generator = `
import { createBlock, serialize } from "@wordpress/blocks";
import { registerCoreBlocks } from "@wordpress/block-library";
registerCoreBlocks();
export { createBlock, serialize };
`;

const tmp = mkdtempSync(join(tmpdir(), "sasshots-blocks-"));
const bundlePath = join(tmp, "generator.mjs");
try {
  await build({
    stdin: { contents: generator, resolveDir: ROOT, loader: "js" },
    outfile: bundlePath,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "error",
    loader: { ".css": "empty" },
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  });
  const { createBlock, serialize } = await import(pathToFileURL(bundlePath).href);

  mkdirSync(OUT, { recursive: true });

  // RichText holds HTML in the editor, so a plain-text caption is entered escaped.
  const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const image = ({ id, url, alt, caption }) =>
    createBlock("core/image", {
      id,
      url,
      alt,
      caption: escapeHtml(caption),
      sizeSlug: "large",
      linkDestination: "none",
      lightbox: { enabled: true },
    });

  const write = (name, blocks) => {
    writeFileSync(join(OUT, name), serialize(blocks) + "\n");
  };

  const dog = { id: 11, url: "https://e.com/a-1024x768.jpg", alt: "A dog", caption: "On the beach" };
  const cat = { id: 12, url: "https://e.com/b-1024x768.jpg", alt: "A cat", caption: "In the sun" };
  const odd = {
    id: 13,
    url: "https://e.com/c-1024x768.jpg",
    alt: 'Fish & "chips" <3',
    caption: "Tom's <b>café</b> & 🌊",
  };
  // Characters the escaping case leaves out: `>` and `'` in the alt text, `>` in the caption.
  const angle = {
    id: 15,
    url: "https://e.com/e-1024x768.jpg?a=1&b=2",
    alt: `1 > 0, it's "ok"`,
    caption: "1 > 0 &amp; <i>x</i>",
  };
  // Entity-like sequences in the alt text stay as they are; only a bare `&` is escaped.
  const entities = {
    id: 16,
    url: "https://e.com/f-1024x768.jpg",
    alt: "Tom &amp; Jerry © &copy; &#38; &#x26; AT&T",
    caption: "",
  };
  const bare = { id: 14, url: "https://e.com/d-1024x768.jpg", alt: "No caption", caption: "" };

  write("single.html", [image(dog)]);
  write("gallery.html", [createBlock("core/gallery", { linkTo: "none" }, [image(dog), image(cat)])]);
  write("escaping.html", [image(odd)]);
  write("escaping-angle.html", [image(angle)]);
  write("alt-entities.html", [image(entities)]);
  write("alt-entities-gallery.html", [
    createBlock("core/gallery", { linkTo: "none" }, [image(entities), image(cat)]),
  ]);
  write("single-no-caption.html", [image(bare)]);
  write("gallery-no-caption.html", [
    createBlock("core/gallery", { linkTo: "none" }, [image(bare), image(cat)]),
  ]);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
