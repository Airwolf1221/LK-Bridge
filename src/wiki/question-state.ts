// Migration 0029 records withdrawal separately. All predicates use the questions alias q.
export const NOT_WITHDRAWN = 'NOT EXISTS (SELECT 1 FROM question_withdrawals qw WHERE qw.question_id = q.id)';
export const OPEN_QUESTION = `q.state = 'open' AND q.became_point IS NULL AND ${NOT_WITHDRAWN}`;

// Review reads the recorded side effect even after Revert has removed the current withdrawal.
export const SET_WITHDRAWAL_REASON =
  "UPDATE questions SET details = json_set(details, '$.withdrawalReason', ?) WHERE id = ?";
