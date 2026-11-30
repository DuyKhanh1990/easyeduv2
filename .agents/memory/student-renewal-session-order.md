---
name: Renewal session ordering
description: Keep renewal-created student sessions in deterministic customer-detail order and pagination.
---

Renewal-created `student_sessions` must receive a meaningful `session_order`, or customer-detail reads must use a deterministic fallback to the linked class session index. Otherwise many NULL orders sort unpredictably and pagination can hide earlier lessons.

**Why:** Production inspection found the original enrollment rows had orders while renewal rows had NULL; the customer endpoint orders by `session_order` and paginates the result, so later lessons appeared before earlier renewal dates.

**How to apply:** Assign the next student-local order when inserting renewal rows, or sort NULL orders by linked `class_sessions.session_index` with a stable tie-breaker. Do not label rows solely by their position on the current page.
