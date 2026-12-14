-- OPS3 (ADR 0115): each off-site run records its process's start time beside its pid ("<boot id>:<start ticks>", from
-- /proc/<pid>/stat), so a pid the kernel has since given to another process is never mistaken for the run's. Older rows
-- have none and are judged by the pid and the run's start time alone.
ALTER TABLE offsite_runs ADD COLUMN pid_start TEXT;
