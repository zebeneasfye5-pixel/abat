const GEEZ_NUMERAL_REGEX =
  /([\u1369-\u137C]+)(?:\s*([:፡፥])\s*([\u1369-\u137C]+)(?:\s*([-–—])\s*([\u1369-\u137C]+))?)?(ኛ)?/g;

export function geezToArabic(geez: string): number | null {
  if (!geez || !/^[\u1369-\u137C]+$/.test(geez)) return null;

  let total = 0;
  let current = 0;

  for (const ch of geez) {
    const code = ch.charCodeAt(0);
    if (code >= 0x1369 && code <= 0x1371) {
      current += code - 0x1368; // ፩..፱ => 1..9
    } else if (code >= 0x1372 && code <= 0x137A) {
      current += (code - 0x1371) * 10; // ፲..፺ => 10..90
    } else if (code === 0x137B) {
      // ፻ => 100
      current = (current === 0 ? 1 : current) * 100;
    } else if (code === 0x137C) {
      // ፼ => 10000
      total += (current === 0 ? 1 : current) * 10000;
      current = 0;
    }
  }

  const value = total + current;
  return value > 0 ? value : null;
}

/**
 * Appends standard Arabic numerals in parentheses after Ge'ez numerals
 * (chapters, verses, ranges, ordinals, and list numbers) unless already annotated.
 * Examples:
 *   "ምዕራፍ ፭" -> "ምዕራፍ ፭ (5)"
 *   "መዝሙረ ዳዊት ፶፩:፲" -> "መዝሙረ ዳዊት ፶፩:፲ (51:10)"
 *   "ማቴዎስ ፭:፫-፲፪" -> "ማቴዎስ ፭:፫-፲፪ (5:3-12)"
 */
export function annotateGeezNumerals(text: string): string {
  if (!text || !/[\u1369-\u137C]/.test(text)) return text;

  return text.replace(
    GEEZ_NUMERAL_REGEX,
    (
      fullMatch,
      g1: string,
      sep: string | undefined,
      g2: string | undefined,
      dash: string | undefined,
      g3: string | undefined,
      ordinal: string | undefined,
      offset: number,
      source: string
    ) => {
      const after = source.slice(offset + fullMatch.length);
      if (/^\s*(?:[./]?\s*\([^\n)]{0,16}\d|\/\s*\d+)/.test(after)) {
        return fullMatch;
      }

      const n1 = geezToArabic(g1);
      if (n1 === null) return fullMatch;

      if (sep && g2) {
        const n2 = geezToArabic(g2);
        if (n2 === null) return fullMatch;

        const cleanSep = sep === '፡' ? ':' : sep;
        if (dash && g3) {
          const n3 = geezToArabic(g3);
          if (n3 !== null) {
            return `${fullMatch} (${n1}${cleanSep}${n2}-${n3})`;
          }
        }
        return `${fullMatch} (${n1}${cleanSep}${n2})`;
      }

      if (ordinal) {
        return `${fullMatch} (${n1}ኛ)`;
      }

      return `${fullMatch} (${n1})`;
    }
  );
}

/**
 * Removes Markdown hash (#) and asterisk/star (*) symbols that appear next to
 * headings, numbers, and text, while keeping bulleted & numbered structure clean.
 */
export function stripMarkdownSymbols(text: string): string {
  if (!text) return text;
  return text
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
    .replace(/[ \t]+#{1,6}[ \t]*$/gm, '')
    .replace(/^[ \t]*\*+[ \t]+(?=\**(?:[\d\u1369-\u137C]))/gm, '')
    .replace(/^[ \t]*\*[ \t]+/gm, '• ')
    .replace(/[*#]+/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '');
}

export function formatSpiritualText(text: string): string {
  return annotateGeezNumerals(stripMarkdownSymbols(text));
}

