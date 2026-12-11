---
name: Score-sheet template configuration
description: Durable rules for conversion-linked and manually authored score-sheet templates.
---

Manual score-sheet templates use named skills with stable IDs and no conversion-section link. Removing a conversion link preserves the current skills, parts, and formulas for manual editing. Switching to another conversion source regenerates the skill list and carries part configuration only for sections that match by section ID or normalized name.

The score-sheet template requires a linked international conversion template. Its overall method and formula are derived from the currently linked conversion configuration and are not independently editable. New or edited attempts use the latest linked rule; previously entered or published attempts keep their saved snapshot. Legacy templates without a conversion link remain readable, but must be linked before they can be saved.

Actual score-entry calculation from these configuration rules is a later phase; do not silently add it to the configuration editor.

Reusable assessment definitions retain the selected score-sheet template ID. For score entry, use the latest saved score-sheet and linked conversion settings when a student's attempt is newly entered or explicitly edited, and save the applied configuration snapshot with that attempt. Refresh and recalculate only that student's edited attempt; untouched students' attempts, including completed or published results, remain unchanged. Assigned sessions may still read the current linked template's relative deadline and evaluation criteria. They have no exam date: when assigned to a class session, the actual exam date is that session's `sessionDate`, and the assignment stores the reusable definition ID on the session. Do not change the timetable date or lesson order to assign an exam. Resolve current relative deadlines from the assigned session's local date and shift start time; use a legacy absolute deadline only when the linked template is unavailable.

The staff view should treat each assigned conversion assessment as another score-sheet item in the existing timeline, grouped and sorted by the assigned session's exam date and rendered with the same row/card layout as legacy entries. Distinguish it with a “Bảng điểm Quy đổi” label, not a separate section. Legacy grade books are keyed by the old `scoreSheetId`; their score counts or publication state cannot safely represent whether a conversion assessment was entered. Until assessment-specific result persistence exists, show it as not entered rather than inferring from an old grade book.

Deletion eligibility is based on current class-session assignments resolved through their reusable assessment definitions. The schema cannot prove that a template was assigned in the past if that assignment was later cleared; if policy changes to block any historically used template, add durable assignment history rather than inferring it from snapshots or score attempts.

**Why:** The user requires every score-sheet template to use an international conversion table and wants its total formula to come from that table rather than be selected separately. The same reusable definition can be assigned on different dates or shifts, so its deadline must be resolved per session instead of storing one absolute date on the reusable definition.

**How to apply:** Resolve the linked conversion configuration for template display and save, and snapshot the rule only into newly entered or explicitly edited attempts. For deletion or assignment-protection changes, resolve the assigned session's assessment ID to its snapshot/template IDs; do not treat a stale unassigned assessment definition as an active class-session assignment.

**Why:** Editing the linked template's deadline or criteria must affect its assigned assessment; using the old snapshot for those fields left the wrong due date and hid configured evaluation inputs. The user also wants new or explicitly edited student scores to use the latest saved score configuration, without changing any other student's completed or published result.

**How to apply:** Keep API validation, edit-form state, and conversion switching consistent with these rules. Preserve old linked templates that lack an explicit overall rule. Resolve the latest template when a student starts or edits an attempt, use the same snapshot for client limits, server validation, and calculation, and persist it per attempt; do not refresh other students' attempts as a side effect. Include assigned assessments in the staff score-sheet timeline by `sessionDate`, with the existing row style and a conversion label. Persist per-student criterion responses with that attempt, separately from calculated score fields. Assignment pickers may display current template code/name alongside the assessment's own label.

## Manual assessment deadlines

**Rule:** A manual assessment's exam date is its creation date. Calculate its deadline from that date using the selected template's current relative deadline, even though it has no class session; use midnight in Asia/Bangkok as the date-only exam anchor.

**Why:** The user clarified that manual score sheets already have an exam date and should use the deadline configured in their score-sheet template.

**How to apply:** Keep manual deadline calculation consistent across staff lists, student rows, and score-entry details. Do not leave the deadline empty merely because there is no class-session start time.

Manual class-session assignment keeps ordinary legacy score sheets in their own list. Its conversion-side picker uses every score-sheet template in the `/score-conversion` “Bảng điểm mẫu” tab, whether or not it links a conversion configuration.

**Why:** The user explicitly wants the whole sample-template list as the source; filtering to templates with a conversion link omits valid choices.

**How to apply:** Continue using `/api/score-sheets` for ordinary sheets and all score-sheet templates for the conversion-side picker. Apply a selected template through the existing template-to-assessment path; do not change the scoring logic.

When reopening a class-session score-sheet assignment from its pencil control, preselect the assigned assessment's source `scoreSheetTemplateId` in the picker rather than the generated assessment ID.

**Why:** The picker is populated from score-sheet templates, while a class session stores the generated assessment ID; using the latter displays a value that does not correspond to a selectable template.

**How to apply:** Resolve the current assessment to its template for the picker selection, while retaining the existing assessment as the session assignment. Saving the same template should use the existing reuse path and must not create a duplicate assessment or alter scoring.