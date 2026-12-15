---
name: IELTS Writing import
description: Keep IELTS Writing import rules separate from Listening while sharing common PDF and image infrastructure.
---

Keep IELTS Writing as an independent business workflow with its own Task recognition, prompts, normalization, and validation. It may reuse common PDF upload, text extraction, image extraction, preview, and attachment storage, but must not inherit Listening's numbered answer inventory, answer-key mapping, audio, or slot-integrity rules.

Each Writing Task must become its own exam Part/section. Do not group Task 1 and Task 2 as two questions inside one Part, even when they share the same date.

**Why:** The user expects Task 1 and Task 2 to appear and be answered as distinct tasks, not two questions under one section.

**How to apply:** Create one Writing Part per recognized Task, keep the shared date as context, and attach each task's visual only to its own Part. Test this separately from Listening.
