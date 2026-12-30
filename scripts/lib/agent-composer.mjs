// Keep Playwright assertions independent of text control vs. editable DOM.
export const composerValue = (locator, options) =>
  locator.evaluate((node) => node.value ?? node.textContent, undefined, options)
// Chromium fill() emits block elements for embedded newlines. Exercise the
// editor's real soft breaks so the layout checks measure the requested rows.
export async function fillComposer(locator, text) {
  const [first, ...lines] = text.split('\n')
  await locator.fill(first)
  for (const line of lines) {
    await locator.press('Shift+Enter')
    if (line) await locator.pressSequentially(line)
  }
  if ((await composerValue(locator)) !== text)
    throw Error('Composer did not preserve the input rows')
}
export const composerPlaceholder = (locator) => locator.getAttribute('data-placeholder')
