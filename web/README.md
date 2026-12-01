# Walklin web dashboard

Run the dashboard with the locked Node dependencies.

```powershell
Set-Location web
npm.cmd ci
npm.cmd run dev
```

Vite proxies `/api/v1` to `http://127.0.0.1:8000` by default. For a different development backend set `WALKLIN_BACKEND_PROXY_TARGET` in the shell before starting Vite. A deployment can proxy `/api/v1` on the dashboard’s HTTPS origin or use an explicit HTTPS `VITE_API_BASE_URL` ending in `/api/v1`. For a separate origin, configure the Application Backend to authorize the dashboard origin. Keep tokens and provider keys out of Vite environment configuration.

Pair the browser with the six-digit backend code. Open Device Linking and generate the temporary eight-digit approval code. The phone owner previews and approves it, then starts a session on the phone. Open Live Session to view an authorized publisher. Choose a session when multiple streams are available, use the viewer controls to disconnect or reconnect, and open diagnostics for video statistics. Ending the session or revoking the browser on the phone closes access.

The camera-first dashboard provides authorized live viewing and does not expose
the phone's assistant conversation. Camera viewing authorization does not
authorize conversation access. Historical Memory search and its Image
Retrieval setting are mobile features; they are not presented as dashboard
controls. The dashboard keeps its unavailable conversation explanation
collapsed until requested.

Browser authentication is held in memory. Reloading or signing out requires pairing again. Language and reduced motion settings are stored locally. WebRTC behavior across separate networks depends on the backend’s deployed ICE transport.

```powershell
npm.cmd run lint
npm.cmd run build
```
