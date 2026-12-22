/** Select the whole airport label so the next keystroke replaces it. */
export function selectWholeAirportField(event: {
  currentTarget: HTMLInputElement
}): void {
  event.currentTarget.select()
}
