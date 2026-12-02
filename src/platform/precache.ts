// Which built files the service worker precaches (used by vite.config.ts at build time).
// Fonts are split into subsets that the browser downloads only when a page uses their characters;
// precaching every subset would download fonts the course never shows.

/** Nunito subsets for scripts the course never displays. */
const UNUSED_FONT_SUBSET = /(^|\/)nunito-(cyrillic|cyrillic-ext|vietnamese|greek|greek-ext)-/;

/** "assets/name-HASH8.woff2" -> "assets/name" (Vite appends an 8-character hash). */
function fontBase(file: string): string | null {
  const m = /^(.*)-[\w-]{8}\.woff2?$/.exec(file);
  return m ? m[1] : null;
}

/**
 * Drops from a list of built asset paths: every .woff that has a .woff2 twin (every browser that
 * runs this app reads woff2), and the Nunito subsets the app does not need. Everything else is kept.
 */
export function precacheAssets(files: string[]): string[] {
  const woff2 = new Set(files.filter((f) => f.endsWith('.woff2')).map(fontBase).filter((b): b is string => !!b));
  return files.filter((f) => {
    if (UNUSED_FONT_SUBSET.test(f)) return false;
    if (f.endsWith('.woff')) {
      const base = fontBase(f);
      if (base && woff2.has(base)) return false;
    }
    return true;
  });
}
