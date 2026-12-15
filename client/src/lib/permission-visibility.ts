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
