# Workset roadmap

These are development goals, not release commitments. See the [user guide](user-guide.md) for current workflows.

## In development: workload intelligence

Help users distinguish an active build from a waiting terminal by showing recent activity alongside project and MCP ownership hints. Test detached helpers, repeated labels and missing samples. Low activity alone must never mean a session is safe to close.

## In development: read-only background review

Help users answer “What else is using memory?” without adding background processes to the close plan.

- Show resource use separately from recognized workloads and avoid counting the same process twice.
- Make uncertain ownership explicit. Do not expose raw command lines or full paths.
- Keep background entries out of profile actions and close requests, even when a PID is reused.

## What to test before release

Use synthetic cases for ambiguous ownership and missing telemetry. On Windows, compare readings with Task Manager, check recording while minimized and measure Workset's own CPU and memory use under the same workload. Document limitations alongside results.

See [Privacy and safety](privacy-and-safety.md) and [Contributing](../CONTRIBUTING.md).
