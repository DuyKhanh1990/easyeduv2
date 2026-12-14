---
name: Homework video STT fallback
description: Provider key source, fallback order, and cost behavior for homework video transcription.
---

Homework video Speech-to-Text must use the center's configured and decrypted keys from `ai_settings`, never a Replit AI Integration key. Try OpenAI, then Gemini, then Groq; stop at the first non-empty transcript. Keep provider and model provenance on each audio segment so mixed-provider results remain inspectable.

When a transcript is intelligible but does not answer the assignment, still return a draft score and feedback. Score unmet requirements low or zero, cite the transcript, and warn the teacher; reserve no-score failures for absent or unintelligible speech.

**Why:** the user requested the configured OpenAI, Gemini, and Groq providers as fallbacks, while avoiding unnecessary repeated AI charges.

**How to apply:** preserve the fallback order and stop-on-success behavior when changing transcription. In video grading, separate speech intelligibility from task relevance and keep the draft unconfirmed until the teacher approves it.
