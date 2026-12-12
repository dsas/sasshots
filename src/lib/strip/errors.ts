/**
 * Thrown by the strippers when the input cannot be parsed as the image format
 * it claims to be. The input is never returned unchanged in that case, since it
 * would still carry its metadata.
 */
export class InvalidImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidImageError";
  }
}
