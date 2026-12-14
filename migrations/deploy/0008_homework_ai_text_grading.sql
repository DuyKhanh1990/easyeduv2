-- Additive schema for teacher-reviewed AI grading of text homework.
-- Existing homework and submissions are not backfilled or modified.

CREATE TABLE IF NOT EXISTS homework_rubrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(200) NOT NULL,
  description text,
  criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  max_score numeric(8, 2) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status varchar(20) NOT NULL DEFAULT 'active',
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  archived_at timestamp
);

CREATE INDEX IF NOT EXISTS homework_rubrics_status_title_idx
  ON homework_rubrics (status, title);
CREATE INDEX IF NOT EXISTS homework_rubrics_created_at_idx
  ON homework_rubrics (created_at);

ALTER TABLE session_contents
  ADD COLUMN IF NOT EXISTS grading_rubric_id uuid,
  ADD COLUMN IF NOT EXISTS grading_rubric_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS grading_max_score numeric(8, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'session_contents_grading_rubric_id_fkey'
  ) THEN
    ALTER TABLE session_contents
      ADD CONSTRAINT session_contents_grading_rubric_id_fkey
      FOREIGN KEY (grading_rubric_id) REFERENCES homework_rubrics(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS homework_rubric_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_content_id uuid NOT NULL REFERENCES session_contents(id) ON DELETE CASCADE,
  proposed_rubric jsonb NOT NULL,
  teacher_revision jsonb,
  approved_rubric_snapshot jsonb,
  status varchar(20) NOT NULL DEFAULT 'generating',
  provider varchar(20) NOT NULL,
  model varchar(120),
  prompt_version varchar(50) NOT NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  saved_rubric_id uuid REFERENCES homework_rubrics(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  approved_at timestamp,
  updated_at timestamp NOT NULL DEFAULT now(),
  error_code varchar(50),
  error_message text
);

CREATE INDEX IF NOT EXISTS homework_rubric_proposals_session_content_created_idx
  ON homework_rubric_proposals (session_content_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS homework_rubric_proposals_one_open_per_assignment_uidx
  ON homework_rubric_proposals (session_content_id)
  WHERE status IN ('generating', 'proposed');

CREATE TABLE IF NOT EXISTS homework_ai_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_session_content_id uuid NOT NULL REFERENCES student_session_contents(id) ON DELETE CASCADE,
  session_content_id uuid NOT NULL REFERENCES session_contents(id) ON DELETE CASCADE,
  input_fingerprint varchar(64) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'processing',
  decision_status varchar(20) NOT NULL DEFAULT 'draft',
  provider varchar(20) NOT NULL,
  model varchar(120),
  prompt_version varchar(50) NOT NULL,
  assignment_snapshot jsonb NOT NULL,
  rubric_snapshot jsonb NOT NULL,
  ai_result jsonb,
  teacher_revision jsonb,
  applied_snapshot jsonb,
  previous_official_snapshot jsonb,
  error_code varchar(50),
  error_message text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  applied_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  started_at timestamp NOT NULL DEFAULT now(),
  completed_at timestamp,
  applied_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS homework_ai_reviews_submission_created_idx
  ON homework_ai_reviews (student_session_content_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS homework_ai_reviews_one_active_per_submission_uidx
  ON homework_ai_reviews (student_session_content_id)
  WHERE status IN ('queued', 'processing');
