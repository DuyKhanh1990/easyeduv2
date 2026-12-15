import { describe, expect, it } from "vitest";
import { hasAnyPermissionEnabled } from "../client/src/lib/permission-visibility";

describe("tab permission visibility", () => {
  it("shows a tab when any permission is enabled", () => {
    for (const flag of ["canView", "canViewAll", "canCreate", "canEdit", "canDelete"] as const) {
      expect(hasAnyPermissionEnabled({ [flag]: true })).toBe(true);
    }
  });

  it("hides a tab when no permission is enabled", () => {
    expect(hasAnyPermissionEnabled({
      canView: false,
      canViewAll: false,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    })).toBe(false);
    expect(hasAnyPermissionEnabled(undefined)).toBe(false);
    expect(hasAnyPermissionEnabled(null)).toBe(false);
  });
});
