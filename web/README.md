# Walklin dashboard

The web directory contains Mario's React/Vite dashboard. It communicates with
the FastAPI Application Backend through the Vite development proxy; it does
not call OCR, YOLO, STT, PostgreSQL, or Gemini directly.

## Development

The recommended startup is from the repository root:

```powershell
.\scripts\start-hybrid.ps1
```

Then open `http://localhost:5173`. The Docker web service proxies API traffic
to `http://host.docker.internal:8000`. For an all-Windows run, use the
repository's `start-walklin.ps1` manager and open the backend development page
when appropriate.

Manual web commands:

```powershell
cd web
npm.cmd ci
npm.cmd run dev
npm.cmd run lint
npm.cmd run build
```

Dashboard authentication and active-session discovery use the existing paired
dashboard token and phone-approved link. Tokens remain in runtime memory. A
dashboard may view only sessions authorized by an active link; do not put
tokens or approval codes in URLs, source files, or logs.

For pairing, automatic discovery, proxy troubleshooting, and physical Samsung
validation, use the central [documentation index](../docs/README.md),
[installation guide](../docs/getting-started/installation.md), and
[testing guide](../docs/development/testing.md).
