-- Replace global UNIQUE indexes on submissions with partial UNIQUE indexes for active rows
-- so rejected or closed submissions cannot permanently squat ability_id or (repo, path).
DROP INDEX IF EXISTS idx_submissions_ability_id;
DROP INDEX IF EXISTS idx_submissions_repo_lower_path;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_ability_id
  ON submissions (ability_id)
  WHERE status IN ('queued', 'issue_opened');

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_repo_lower_path
  ON submissions (LOWER(repo), path)
  WHERE status IN ('queued', 'issue_opened');
