---
name: IELTS PDF visual clone
description: Preserve IELTS source-page visuals while retaining native interactive question controls.
---

For IELTS PDF imports, preserve current structured answer types and exact answer-slot mapping. When the task is to add an illustration, attach the embedded figure alone, not a screenshot of its whole page. A faithful full-page clone with positioned answer controls is a separate presentation mode.

PDF.js operator lists can include embedded images placed outside the visible CropBox. Track the PDF transform stack and include an image candidate only when its transformed bounds overlap the rendered page viewport.

**Why:** The user clarified that attaching an entire PDF page does not meet the requirement to bring in the image from that page; one PDF also exposed an off-page logo and unrelated hidden chart as image candidates.

**How to apply:** Prefer extracting a visible embedded figure alone, not a full-page screenshot. If a PDF uses vector artwork or an unsupported image encoding, ask the teacher to upload or select a cropped figure rather than silently attaching the page. Keep answer keys and teacher-only pages out of the learner view.
