---
name: Learning Overview tab visibility
description: Show Education tabs according to each tab's own permission row.
---

In Education Learning Overview, show a child tab when at least one permission on that tab's own role row is enabled: View, View All, Create, Edit, or Delete. Hide it when none are enabled. Show the parent navigation item when any child tab has at least one enabled permission. Use `?tab=<tab-key>` for deep links; if the requested tab is not permitted, move to the first permitted tab, and show no tab content when none are permitted.

**Why:** The user clarified that each child tab has a separate permission row and that an unselected tab must not be visible.

**How to apply:** Filter the Learning Overview parent and child navigation by effective role permissions, and validate any URL-selected tab against the same visible set. Keep API authorization and tab workflows unchanged unless the user separately requests those changes.
