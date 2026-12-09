/**
 * Minimal type declarations for the `multiformats` root entry point,
 * used only by lib/ipfs-cid.ts (CID parsing + digest creation for CID
 * verification, audit M10/G1). multiformats 9.9.0 ships types under
 * types/ but its package.json "exports" map carries no "types"
 * condition, so TypeScript (moduleResolution bundler) cannot resolve
 * declarations for it — the surface we use is declared locally instead,
 * mirroring lib/web-push.d.ts.
 */
declare module "multiformats" {
  export interface MultihashDigest {
    readonly code: number;
    readonly size: number;
    readonly digest: Uint8Array;
    readonly bytes: Uint8Array;
  }

  export namespace digest {
    function create(code: number, digest: Uint8Array): MultihashDigest;
  }

  export class CID {
    readonly version: 0 | 1;
    readonly code: number;
    readonly multihash: MultihashDigest;
    static parse(cid: string): CID;
    static create(version: 0 | 1, code: number, digest: MultihashDigest): CID;
    toString(): string;
  }
}
