export interface WpTag {
  id: number;
  name: string;
}

export interface WpMedia {
  id: number;
  source_url: string;
  media_details?: { sizes?: Record<string, { source_url: string }> };
}

export interface NewPost {
  title: string;
  content: string;
  format: "image" | "gallery";
  featured_media: number;
  tags: number[];
  date_gmt: string;
  status: "publish" | "draft";
}

export interface WpPost {
  id: number;
  link: string;
  status: string;
}

export class WpError extends Error {
  readonly status: number;
  readonly code: string;
  /** The `data` member of the WordPress error body, when there was one. */
  readonly data?: unknown;
  constructor(status: number, code: string, message: string, data?: unknown) {
    super(message);
    this.name = "WpError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export interface WpApi {
  me(): Promise<{ id: number; name: string }>;
  listTags(): Promise<WpTag[]>;
  createTag(name: string): Promise<WpTag>;
  uploadMedia(
    bytes: Uint8Array,
    filename: string,
    mime: string,
  ): Promise<WpMedia>;
  updateMedia(
    id: number,
    patch: { caption?: string; alt_text?: string; post?: number },
  ): Promise<WpMedia>;
  createPost(p: NewPost): Promise<WpPost>;
}
