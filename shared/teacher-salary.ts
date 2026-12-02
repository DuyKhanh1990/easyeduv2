export function resolveTeacherSalaryLocationIds(
  locationIds: readonly string[] | null | undefined,
  primaryLocationId: string | null | undefined,
): string[] {
  const resolved = locationIds?.filter(Boolean) ?? [];
  if (resolved.length > 0) return [...new Set(resolved)];
  return primaryLocationId ? [primaryLocationId] : [];
}

export function groupTeacherSalaryRowsByLocation<T extends { locationId?: string | null }>(
  rows: T[],
  fallbackLocationId?: string | null,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const locationId = row.locationId || fallbackLocationId || "";
    groups.set(locationId, [...(groups.get(locationId) ?? []), row]);
  }
  return Array.from(groups.values());
}
