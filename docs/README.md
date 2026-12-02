# Walklin documentation index

The root [README](../README.md) is the project entry point. This index is the
navigation source for detailed current guidance.

## Getting started

- [Installation](getting-started/installation.md) — clean Windows checkout,
  configuration, database initialization, native Expo client, and first run.
- [Environment configuration](getting-started/environment-configuration.md) —
  secrets, precedence, worker tokens, database, mobile, and Gemini variables.
- [Hybrid Docker](getting-started/docker-compose.md) — recommended topology,
  ports, health checks, caches, and safe maintenance.

## Architecture

- [System overview](architecture/system-overview.md)
- [Backend and AI contracts](architecture/backend-and-ai.md)
- [Mobile and dashboard integration](architecture/mobile-and-dashboard.md)
- [Multimedia database and frame integration](architecture/multimedia-database.md)
- [Secure dashboard linking](../backend/docs/dashboard-linking.md)

## Development

- [Testing and validation](development/testing.md)
- [Phase 7.5 Samsung runbook](phase75-samsung-test.md)
- [Phase 7 frontend AI contracts](phase7-frontend-ai.md)
- [Troubleshooting](development/troubleshooting.md)
- [Local setup helper](../scripts/setup-local.ps1)
- [Hybrid service manager](../scripts/start-hybrid.ps1)

## Final deliverables

- [Test results: speed, search, accuracy, feedback](test-results.md)
- [User feedback protocol](user-feedback.md)
- [Team responsibilities](team-responsibilities.md)
- [Benchmark suite](../benchmarks/README.md)

## Module-specific references

- [Multimedia package guide](../multimedia/README.md)
- [Web dashboard guide](../web/README.md)
- [Mobile development rules](../mobile/AGENTS.md)

Historical phase reports and the Stage 8 handoff were reviewed and their
still-relevant safety and validation facts were consolidated into the current
architecture, multimedia, and testing guides. Superseded branch-specific
reports are intentionally not part of the maintained documentation tree.
