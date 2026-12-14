-- Reserve nullable fields for future modalities; current routes only write source_type='text'.
ALTER TABLE homework_ai_reviews
  ADD COLUMN IF NOT EXISTS source_type varchar(20) NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS transcript text,
  ADD COLUMN IF NOT EXISTS speech_analysis jsonb;
