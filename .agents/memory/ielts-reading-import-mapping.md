---
name: IELTS Reading import mapping
description: Map common IELTS Reading formats to answer controls and validate numbered answer-slot ranges.
---

For IELTS Reading, the system must first derive the authoritative question-number inventory from explicit PDF ranges. Give that inventory to AI and let AI group the source content and map answer slots to those numbers; AI must not invent, omit, or renumber slots. Deterministically block saving when source numbers are missing, duplicated, outside the inventory, or the total slot count differs. If no reliable text inventory exists, fall back to explicit ranges and preserve manual review.

Prefer `single_choice`, `multiple_choice`, `fill_blank`, and `matching`; do not use essay for reading questions. A numbered item that selects a letter from a shared answer bank is an independent single-choice dropdown, not a one-to-one matching record. Reserve `matching` for actual fixed pairs between two columns. Keep continuous summary text in one grouped fill-blank question, keep separate statements as separate questions, and do not repeat shared stems. When one card contains multiple answer slots, show every printed question number beside its own input and show the full range on the card.

For every IELTS type, transcribe prompts and instructions exactly as printed and keep them attached to their own Task. Never add standard IELTS wording or reuse directions from a nearby task; leave missing instructions blank. For Reading, treat printed question ranges and text-layer numbered blanks as authoritative instead of trusting AI-generated slot counts. Repair only when the source text or clearly numbered individual items uniquely identify the slots; otherwise preserve the warning and block saving rather than guess.

Use one IELTS import entry labeled “Import bài thi IELTS hoàn chỉnh”. Require the user to select Reading, Listening, Writing, or Speaking before showing the file upload. Send the selected skill to the server, use skill-specific instructions, and assign every imported part that selected type rather than asking the AI to classify it. For Reading diagram groups, validate both slot count and numeric slot IDs against the printed question range; if either is inconsistent, show a review warning and block saving.

**Why:** The user wants the skill selected before upload so the AI does not have to guess Reading, Listening, Writing, or Speaking. Gemini can duplicate or invent numbered blanks even when the PDF has a clear range, so system-derived numbering is the source of truth; ambiguous diagram content must not be silently rewritten.

**How to apply:** Keep upload hidden until a skill is selected. Ensure prompts, response normalization, and persistence all use the selected skill. For Reading, extract and merge the printed ranges before the AI call, then compare question group ranges, numbered slots, and total coverage against that inventory before display and saving. Preserve source wording/task boundaries; derive clear blanks from PDF text, normalize only unambiguous numbered diagram items, and block uncertain mappings for review.
