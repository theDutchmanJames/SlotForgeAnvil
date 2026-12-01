// Types for vendor modules that ship none.

// sql.js's browser build (src/library.ts): the same as the Node build, which @types/sql.js describes.
declare module 'sql.js/dist/sql-wasm-browser.js' {
  export { default } from 'sql.js';
}
