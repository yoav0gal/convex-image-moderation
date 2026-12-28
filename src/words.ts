/** Accents, Hebrew points and Arabic short vowels, which people leave out or add at will. */
const MARKS = /[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670]/g;
const INVISIBLE = /[\p{Cf}\u034f]/gu;
/** Scripts written without spaces, and symbols such as emoji. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{S}]/u;

/** " like this ": lower case, without accents, and one space between words. */
function plain(text: string) {
  const letters = text
    .normalize("NFKD")
    .replace(INVISIBLE, "")
    .replace(MARKS, "")
    .normalize("NFC")
    .toLowerCase();
  return ` ${letters.replace(/[^\p{L}\p{M}\p{N}\p{S}]+/gu, " ").trim()} `;
}

/** How to look for a word: whole, unless its script does not separate words. */
export function needle(word: string) {
  const whole = plain(word);
  return UNSPACED.test(whole) ? whole.trim() : whole;
}

/**
 * What `words()` does, as a plain function. Use it to refuse a name right inside a
 * mutation.
 */
export function hasWord(text: string, words: readonly string[]) {
  const said = plain(text);
  return words.some((word) => said.includes(needle(word)));
}
