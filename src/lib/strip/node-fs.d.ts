// @types/node is not a dependency (see server/dev-middleware.ts), so the one
// Node API the test helpers need is declared here.
declare module "node:fs" {
  export function readFileSync(path: URL | string): Uint8Array;
}
