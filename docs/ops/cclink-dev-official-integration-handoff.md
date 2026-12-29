# Legacy desktop integration handoff

[ADR 0009](../decisions/0009-single-studio-remote-service-boundary.md) superseded the previous assembly plan. Studio is the only desktop app and release target. Local workspaces start without a CCLink account. Account recovery and remote device connection are separate operations.

The legacy overlay is a read-only historical reference. Studio owns the workspace, tabs, terminal adapters, IPC and diagnostics. See the [architecture](../architecture.md), [integration contract](../official-integration-contract.md) and [release runbook](oss-release-runbook.md).

The business cloud and [remote Agent](https://github.com/AwsomeName/agent) have independent source and release processes. Historical copies do not establish which version is running.
