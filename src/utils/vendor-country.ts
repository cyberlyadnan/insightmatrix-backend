// Normalize provider country names/codes once, including the Global bucket.
const names = new Map<string, string>();
const displayNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
for (let first = 65; first <= 90; first++) {
  for (let second = 65; second <= 90; second++) {
    const code = String.fromCharCode(first, second);
    const name = displayNames.of(code);
    if (name) names.set(name.toLowerCase(), code);
  }
}
names.set("united states of america", "US");
names.set("great britain", "GB");
names.set("united kingdom", "GB");

export function normalizeVendorCountry(value: string): string {
  const text = value.trim();
  const upper = text.toUpperCase();
  if (upper === "UK") return "GB";
  if (upper === "USA") return "US";
  if (["GLOBAL", "ALL", "WORLDWIDE"].includes(upper)) return "GLOBAL";
  return names.get(text.toLowerCase()) ?? upper;
}

export function vendorSurveyCountries(value: unknown): string[] {
  const countries = Array.isArray(value)
    ? value.map(country => normalizeVendorCountry(String(country))).filter(Boolean)
    : [];
  return countries.length ? [...new Set(countries)] : ["GLOBAL"];
}
