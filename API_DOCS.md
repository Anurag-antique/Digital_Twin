# Healthcare Supply Chain Digital Twin — API Documentation

- **Backend Server Base**: `http://localhost:3000` (standalone Express + WebSocket API server)
- **Frontend Vite Proxy**: Requests from `http://localhost:5173/api/*` and `ws://localhost:5173/ws/*` are proxied automatically to `http://localhost:3000`.
- **CORS**: Strict allowlist configured via `CORS_ORIGIN` (defaults to `http://localhost:5173,http://127.0.0.1:5173`) with `Access-Control-Allow-Credentials: true`.

All protected endpoints derive the caller's `organizationId` and `userId` strictly from the verified server-side session token (`Authorization: Bearer` or `HttpOnly` session cookie with `X-Requested-With: HSC-DigitalTwin`). Never send or trust organization IDs from client parameters for ownership checks.

## Authentication, Registration & Demonstration Sessions
- `GET /api/health` — Backend API health status.
- `GET /api/public/auth-config` — Returns active verification mode (`automatic` | `administrative` | `unavailable`) without exposing secrets.
- `POST /api/auth/register` — Registers a new official Indian hospital or blood bank (`is_synthetic = 0`). Automatically verifies in non-production when `MAINTENANCE_ACTIVATION_KEY` is unconfigured (`AUTO_VERIFIED_DEMO`), remains `unverified` when `MAINTENANCE_ACTIVATION_KEY` is set, and fails securely (`503`) in production if the key is missing.
- `POST /api/auth/login` — Authenticates verified password accounts (`scrypt` + HMAC-SHA256 token with `env: 'official'`; blocks synthetic accounts).
- `POST /api/public/geocode` — Rate-limited, cached India address geocoding endpoint using the configured `GEOCODING_PROVIDER`.
- `POST /api/auth/logout` — Clears official session cookie (`hsc_dt_session`).
- `GET /api/auth/me` — Returns authenticated official user and organization metadata (rejects demo tokens).
- `POST /api/maintenance/activate-organization` — Restricted backend maintenance endpoint guarded by `MAINTENANCE_ACTIVATION_KEY` header (`x-maintenance-key`). Blocked for demo sessions.
- `GET /api/demo/organizations` (alias: `GET /api/public/demo-accounts`) — Lists approved synthetic demonstration hospitals and blood banks (no passwords exposed).
- `POST /api/demo/session` — Initializes an isolated in-memory SQLite demo session (`env: 'demo'`) seeded with a fresh synthetic dataset and sets `hsc_dt_demo_session`.
- `POST /api/demo/switch` — Switches to another approved synthetic organization within the same temporary demo session database.
- `POST /api/demo/reset` — Destroys the current demo session (closing WebSockets and invalidating old tokens) and initializes a fresh demo session.
- `POST /api/demo/exit` — Destroys the active demo session and clears `hsc_dt_demo_session`.
- `GET /api/demo/me` — Returns authenticated demo user, organization, and `sessionId` (rejects official tokens).

## Dashboard, Catalog & Authorized Search
- `GET /api/catalog` — Returns standardized blood products and critical medicines.
- `GET /api/dashboard` — Calculates hospital KPIs, confirmed shortages, consented 72h predicted shortages, alerts, and usage trends from stored data.
- `GET /api/search?q=` — Searches only authorized records (own batches, own requests, shared network surplus).

## Inventory Management
- `GET /api/inventory` — Lists batches owned by the authenticated organization.
- `POST /api/inventory` — Creates a batch (`transferable_quantity` defaults to `0`).
- `PUT /api/inventory/:id` — Updates batch quantities/safety stock/expiry (ownership enforced).
- `DELETE /api/inventory/:id` — Deletes unreserved batch (ownership enforced).
- `POST /api/inventory/:id/surplus` — Explicitly declares transferable surplus (`<= available - safety_stock`).
- `POST /api/inventory/bulk-upload` — Transactional validation and import of parsed CSV/Excel rows.
- `GET /api/inventory/:id/history` — Batch modification history.

## Resource Requests & Matching
- `GET /api/requests` | `POST /api/requests` | `PUT /api/requests/:id` | `POST /api/requests/:id/cancel`
- `GET /api/exchange/surplus` — Returns only explicitly declared surplus from non-private verified organizations.
- `POST /api/exchange/match` — Runs constraint-based `MatchingEngine` with multi-supplier split allocation and explainable rejections.

## Smart Procurement & Forecasting
- `POST /api/procurement/compare` — Evaluates fresh-stock procurement vs. redistribution with Consumption-Before-Expiry validation and blood-product clinical workflow enforcement.
- `GET /api/forecasting` — Returns consent state, 24/48/72h statistical forecasts (if consented and >= 14 days history), and independent batch expiry alerts.
- `POST /api/forecasting/consent` — Grants or withdraws forecasting consent.
- `POST /api/forecasting/upload-history` — Uploads hospital-specific historical usage rows.

## Digital Twin, Transfers & Logistics
- `GET /api/digital-twin` — Returns privacy-preserving network snapshot and recent Twin events.
- `WS /ws/digital-twin` — Authenticated WebSocket stream broadcasting Digital Twin state transitions.
- `GET /api/transfers` | `GET /api/vehicles`
- `POST /api/transfers` — Initiates transfer request (`Awaiting Approvals`).
- `POST /api/transfers/:id/approve` — Records independent supplier or receiver approval/rejection.
- `POST /api/transfers/:id/reserve` — Atomically reserves supplier stock inside a SQLite transaction.
- `POST /api/transfers/:id/dispatch` — Assigns compatible vehicle, computes OSRM/fallback route, and dispatches.
- `POST /api/shipments/:id/simulate-step` — Advances simulated GPS and temperature readings (detecting cold-chain violations).
- `POST /api/transfers/:id/accept` — Confirms delivery (requiring clinical review note if cold-chain violated) and synchronizes receiving inventory.
- `POST /api/transfers/:id/cancel` — Cancels pre-dispatch transfer and releases active reservations.

## Notifications, Settings & Audit Logs
- `GET /api/notifications` | `POST /api/notifications/:id/read` | `POST /api/notifications/read-all`
- `GET /api/settings` | `PUT /api/settings/profile` | `PUT /api/settings/privacy` | `POST /api/settings/password` | `DELETE /api/settings/historical-data`
- `GET /api/audit-logs` — Read-only immutable hospital activity logs.
