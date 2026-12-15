/**
 * Text in the form windows-1258 can carry: a letter like "ế" has no byte of its own there, so it goes out as "ê" plus a
 * combining tone mark. The launcher and sampbridge patchers inline this function's source into the browser client, so it
 * must remain self-contained without external references.
 */
export function cp1258(text: string): string {
  return text.normalize("NFD").replace(/\P{M}\p{M}*/gu, (letter) => {
    const tone = /[̣̀́̃̉]/u.exec(letter)?.[0] ?? "";
    return letter.replace(tone, "").normalize("NFC") + tone;
  });
}
