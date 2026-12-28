import { expect, test } from "vitest";
import { hasWord } from "./words.js";

test.each([
  ["capitals", "What a JERK!", "jerk"],
  ["accents", "Espèce de crétin", "cretin"],
  ["accents in the list", "espece de cretin", "crétin"],
  ["punctuation around it", "you_jerk.", "jerk"],
  ["wide letters", "ｊｅｒｋ", "jerk"],
  ["a hidden character inside", "je\u200brk", "jerk"],
  ["a phrase over two lines", "go\n  away", "Go away"],
  ["Hebrew with points", "אתה טִפֵּשׁ", "טיפש".replace("י", "")],
  ["Japanese, which has no spaces", "お前はばかだ", "ばか"],
  ["Thai, which has no spaces", "คุณโง่มาก", "โง่"],
  ["an emoji next to a word", "you🖕🏽", "🖕"],
  ["a word next to an emoji", "you jerk😂", "jerk"],
  ["symbols around it", "~jerk~", "jerk"],
  ["an emoji in another style", "\u2764", "\u2764\ufe0f"],
  ["a word with symbols", "what an a$$", "a$$"],
  ["Hebrew after a hyphen", "בית־ספר", "ספר"],
])("finds %s", (_, text, word) => {
  expect(hasWord(text, ["other", word])).toBe(true);
});

test.each([
  ["part of a longer word", "first class", "ass"],
  ["half a phrase", "go on", "go away"],
  ["another vowel in Hindi", "कुल", "कल"],
  ["symbols after another word", "banana$$", "a$$"],
  ["nothing", "", "jerk"],
  ["an empty line in the list", "...", ""],
])("does not find %s", (_, text, word) => {
  expect(hasWord(text, [word])).toBe(false);
});
