/** Where an alert notification opens: the event's own page (works with the app closed). */
export function alertUrl(incidentId: string): string {
  return `/pulse/${encodeURIComponent(incidentId)}`;
}
