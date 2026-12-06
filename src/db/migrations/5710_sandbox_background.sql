-- P1 (ADR 0095): the test world as a background sandbox.
--
-- A sandbox project (`is_sandbox`) is kept in the background: agents do not see it, and no scheduled or event-driven
-- work runs for it. Two facts about it are recorded here, both on the project's own row:
--
-- 1. `agent_visible_since`: when the owner switched "Visible to agents" on for it (the per-project setting
--    `visibleToAgents`), for a rehearsal an agent is asked to do. NULL while it is off. Set and cleared with the
--    setting, in one transaction, so the dashboard can say plainly how long it has been on.
-- 2. `sandbox_last_used_at`: when the sandbox tooling (the sandbox, soak, spike and rehearsal scripts, and a snapshot
--    rehearsal started on the dashboard) last used the project. NULL until it has been. Shown on the Projects page.
ALTER TABLE projects ADD COLUMN agent_visible_since INTEGER;
ALTER TABLE projects ADD COLUMN sandbox_last_used_at INTEGER;
