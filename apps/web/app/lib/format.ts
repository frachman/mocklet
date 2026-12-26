/** "Expires" text value in the visitor's local time zone, for example "Dec 26, 2026, 4:15 PM". */
export function formatExpiry(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
