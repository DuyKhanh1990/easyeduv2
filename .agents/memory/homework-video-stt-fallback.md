---
name: Homework video STT fallback
description: Provider key source, fallback order, and cost behavior for homework video transcription.
---

Homework video Speech-to-Text must use the center's configured and decrypted keys from `ai_settings`, never a Replit AI Integration key. Try OpenAI, then Gemini, then Groq; stop at the first non-empty transcript. Keep provider and model provenance on each audio segment so mixed-provider results remain inspectable.

**Why:** the user requested the configured OpenAI, Gemini, and Groq providers as fallbacks, while avoiding unnecessary repeated AI charges.

**How to apply:** preserve this sequence and stop-on-success behavior when changing the video transcription pipeline. Only retry with another provider after an API failure or empty transcript; do not send successful audio to every provider for comparison.
