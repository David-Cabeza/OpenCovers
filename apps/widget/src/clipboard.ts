/**
 * Copies the field's text and says whether it did. Chromium refuses a frame without the `clipboard-write` grant,
 * such as a pasted `<iframe>` on a venue's page. The text is then left selected, for the guest to copy by hand.
 */
export async function copyField(field: HTMLInputElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    field.focus();
    field.select();
    return false;
  }
}
