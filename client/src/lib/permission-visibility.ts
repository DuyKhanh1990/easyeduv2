type PermissionFlags = {
  canView?: boolean;
  canViewAll?: boolean;
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
};

export function hasAnyPermissionEnabled(
  permission: PermissionFlags | null | undefined,
): boolean {
  return Boolean(
    permission &&
      (permission.canView ||
        permission.canViewAll ||
        permission.canCreate ||
        permission.canEdit ||
        permission.canDelete),
  );
}

export function resolveVisibleTab<T extends string>(
  requestedTab: string | null,
  activeTab: T | null,
  visibleTabs: readonly T[],
): T | null {
  if (visibleTabs.length === 0) return null;
  if (requestedTab && visibleTabs.includes(requestedTab as T)) {
    return requestedTab as T;
  }
  if (activeTab && visibleTabs.includes(activeTab)) return activeTab;
  return visibleTabs[0];
}
