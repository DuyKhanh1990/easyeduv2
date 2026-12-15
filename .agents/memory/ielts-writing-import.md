---
name: IELTS Writing import
description: Keep IELTS Writing import rules separate from Listening while sharing common PDF and image infrastructure.
---

Keep IELTS Writing as an independent business workflow with its own Task recognition, prompts, normalization, and validation. It may reuse common PDF upload, text extraction, image extraction, preview, and attachment storage, but must not inherit Listening's numbered answer inventory, answer-key mapping, audio, or slot-integrity rules.

**Why:** The user explicitly requested a separate Writing workflow before implementation.

**How to apply:** Add Writing-specific classification and normalization, and test Writing behavior independently from Listening; reuse only infrastructure that does not impose another skill's business rules.
