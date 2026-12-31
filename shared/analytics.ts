export const periods = {
  "1h": "1 hour",
  "1d": "24 hours",
  "1w": "7 days",
  "1m": "30 days",
  "90d": "90 days",
  all: "All time",
} as const;

export type Period = keyof typeof periods;
export function isPeriod(value: string | null): value is Period {
  return value !== null && Object.hasOwn(periods, value);
}
export function pagePeriod(search: URLSearchParams): Period {
  const range = search.get("range");
  return isPeriod(range) ? range : "1d";
}
