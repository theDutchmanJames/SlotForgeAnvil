// Names Vite and the desktop shell give the page.

// The version from package.json (vite.config.ts `define`).
declare const __ANVIL_VERSION__: string;

// A file Vite puts into the page as a data: URL (the geometry library's wasm, for Frame's builder).
declare module '*?url&inline' {
  const url: string;
  export default url;
}
