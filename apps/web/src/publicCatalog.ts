import { requestJson, type Series } from "./comparison";

// Follow every cursor: the expanded catalog no longer fits on the pilot's first page.
export async function publicCatalog(signal?: AbortSignal): Promise<Series[]> {
  const items: Series[] = [],
    seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ limit: "200" });
    if (cursor) q.set("cursor", cursor);
    const result = await requestJson<{
      items: Series[];
      nextCursor: string | null;
    }>(`/series?${q}`, signal);
    items.push(...result.items);
    if (!result.nextCursor) return items;
    if (seen.has(result.nextCursor))
      throw new Error(
        "Katalog konnte nicht vollständig geladen werden. Bitte erneut versuchen.",
      );
    seen.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error("Katalog zu groß. Bitte den gefilterten Explorer verwenden.");
}
export const categoryLabel = (category: string) =>
  (
    ({
      prices: "Preise",
      labour: "Arbeitsmarkt",
      demography: "Bevölkerung",
      demographics: "Bevölkerung",
      population: "Bevölkerung",
    }) as Record<string, string>
  )[category] ?? category;
