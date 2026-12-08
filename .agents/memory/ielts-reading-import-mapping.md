---
name: IELTS Reading import mapping
description: Map common IELTS Reading formats to answer controls and validate numbered answer-slot ranges.
---

For IELTS Reading, prefer `single_choice`, `multiple_choice`, `fill_blank`, and `matching`; do not use essay for reading questions. A numbered item that selects a letter from a shared answer bank is an independent single-choice dropdown, not a one-to-one matching record. Reserve `matching` for actual fixed pairs between two columns. Keep continuous summary text in one grouped fill-blank question, keep separate statements as separate questions, and do not repeat shared stems. Validate the number of generated answer slots against each `Questions N–M` range. When one card contains multiple answer slots, show every printed question number beside its own input and show the full range on the card.

For every IELTS type, transcribe prompts and instructions exactly as printed and keep them attached to their own Task. Never add standard IELTS wording or reuse directions from a nearby task; leave missing instructions blank.

Keep one shared file-upload entry for users, but route clearly identified Reading-only PDFs through a Reading-specific extraction prompt. Mixed or ambiguous documents should remain on the general prompt. For diagram groups, validate both the slot count and numeric slot IDs against the printed question range; if either is inconsistent, show a review warning and block saving.

**Why:** The user wants the convenience of one upload area but confirmed Reading needs specialized processing after AI mixed up diagram answer numbers. A prompt split alone cannot make unreadable visual labels reliable, so invalid ranges must never save as if correct.

**How to apply:** When adjusting IELTS PDF import prompts or rendering, preserve one answer slot per printed number and keep source wording/task boundaries intact. Count each fill-blank placeholder and each true matching pair as an answer slot; validate numbered diagram slots as well as counts, and do not ask users to choose a file type when the document is clear.
