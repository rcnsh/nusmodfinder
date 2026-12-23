// Optional runtime vars, declared by hand. worker-configuration.d.ts is
// generated from .dev.vars.example, which deliberately does not set them, so
// the generated Env never depends on a local secret.
//
// INGEST_SECRET: only bound for a local ingest run; the deployed Worker has
//   none, which is what makes the /admin routes 404 in production.
// EMBEDDING_MODEL: overrides the default Workers AI embedding model.
interface Env {
  VECTORIZE: Vectorize;
  INGEST_SECRET?: string;
  EMBEDDING_MODEL?: string;
}

declare namespace Cloudflare {
  interface Env {
    VECTORIZE: Vectorize;
    INGEST_SECRET?: string;
    EMBEDDING_MODEL?: string;
  }
}

// The bundled corpus vectors (src/dense.js): a wrangler `alias` to a module
// re-exporting a `.bin` Data module, so an ArrayBuffer.
declare module 'vectors-bundle' {
  const value: ArrayBuffer;
  export default value;
}

// The bundled keyword index (src/keywords.js), aliased the same way.
declare module 'keyword-index-data' {
  const value: ArrayBuffer;
  export default value;
}
