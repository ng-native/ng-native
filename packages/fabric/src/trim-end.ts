/**
 * `text` without the `space` at its end: by default the whitespace that CSS collapses, which a
 * no-break space is not. Not a regular expression: `/[ \t\n\r\f]+$/` tries every space of a run
 * inside the text as the start of one at its end, which is quadratic in text an app may be sent
 * by someone else.
 */
export function trimEnd(text: string, space = ' \t\n\r\f'): string {
  let end = text.length;
  while (end > 0 && space.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}
