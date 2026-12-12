import type { WpMedia } from "./types";

export interface BlockImage {
  id: number;
  url: string;
  /**
   * Text for the alt attribute. An `&` that already starts an entity (`&amp;`,
   * `&copy;`, `&#38;`) is kept as is, the way the editor's validator treats
   * attribute values; any other `&` is escaped.
   */
  alt: string;
  /** Plain text; an empty caption leaves out the figcaption. */
  caption: string;
}

/**
 * The URL to put in the block: the "large" size when the media has one,
 * otherwise the original. `media_details` comes straight from the REST
 * response and is not validated, so every step is checked.
 */
export function imageUrlFor(media: WpMedia): string {
  const large = media.media_details?.sizes?.large?.source_url;
  return typeof large === "string" && large !== "" ? large : media.source_url;
}

// The block serializer's escaping (@wordpress/escape-html). Attribute values
// escape " < > and every `&` that does not already start an entity
// (escapeAmpersand); RichText content (the caption) escapes every `&` and `<`.
const escapeAttr = (s: string): string =>
  s
    .replace(/&(?!([a-z0-9]+|#[0-9]+|#x[a-f0-9]+);)/gi, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const escapeCaption = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function imageBlock(img: BlockImage): string {
  const caption =
    img.caption === ""
      ? ""
      : `<figcaption class="wp-element-caption">${escapeCaption(img.caption)}</figcaption>`;
  return (
    `<!-- wp:image {"lightbox":{"enabled":true},"id":${img.id},"sizeSlug":"large","linkDestination":"none"} -->\n` +
    `<figure class="wp-block-image size-large"><img src="${escapeAttr(img.url)}" alt="${escapeAttr(img.alt)}" class="wp-image-${img.id}"/>${caption}</figure>\n` +
    `<!-- /wp:image -->`
  );
}

/**
 * Post content as the block editor would save it: a core Image block for one
 * image, a core Gallery of nested Image blocks for several. Every image has
 * "Expand on click" on.
 */
export function buildPostContent(images: BlockImage[]): string {
  if (images.length === 0) return "";
  if (images.length === 1) return imageBlock(images[0]);
  return (
    `<!-- wp:gallery {"linkTo":"none"} -->\n` +
    `<figure class="wp-block-gallery has-nested-images columns-default is-cropped">${images.map(imageBlock).join("\n\n")}</figure>\n` +
    `<!-- /wp:gallery -->`
  );
}
