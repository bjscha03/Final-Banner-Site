export function activateFilePicker(
  input: (Pick<HTMLInputElement, 'click'> & Partial<Pick<HTMLInputElement, 'showPicker'>>) | null,
  blocked = false,
): boolean {
  if (!input || blocked) return false;
  // Activate the file input synchronously in the original user gesture. WebKit
  // can expose showPicker without opening a chooser from an external button.
  // The native click path also matches direct interaction with the upload card.
  try {
    input.click();
    return true;
  } catch { /* Fall back only if activation throws; never open two pickers. */ }
  try {
    if (typeof input.showPicker !== 'function') return false;
    input.showPicker();
    return true;
  } catch {
    return false;
  }
}
