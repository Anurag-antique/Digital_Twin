# Healthcare Supply Chain Digital Twin

A full-stack, privacy-preserving healthcare supply chain control tower enabling independent hospitals and blood banks to manage batch-level inventory, detect confirmed and predicted shortages, evaluate redistribution vs. fresh procurement, and coordinate dual-approved cold-chain transfers through an event-driven Digital Twin.

## Modular Workspace Architecture

```text
├── frontend/               # Standalone React + TypeScript + Vite SPA (Port 5173)
│   ├── src/
│   │   ├── assets/         # Static imagery assets
│   │   ├── components/     # PortalLayout, ConfirmDialog, DataProvenanceTag
│   │   ├── context/        # AuthContext + WebSocket state synchronization
│   │   ├── lib/            # API client (supports Vite proxy & VITE_API_BASE_URL)
│   │   └── pages/          # All 11 unified hospital portal pages
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts      # Proxies /api -> :3000 and /ws -> ws://localhost:3000
│   └── .env.example
├── backend/                # Standalone Express + SQLite + WebSocket API (Port 3000)
│   ├── src/
│   │   ├── auth/           # Scrypt password hashing, HMAC tokens, RBAC/ownership middleware
│   │   ├── db/             # SQLite WAL schema (22 tables) + synthetic database seeder
│   │   ├── engines/        # Digital Twin, Forecasting, Matching, Procurement, Logistics, Notifications
│   │   ├── routes/         # Modular REST API router
│   │   └── server.ts       # Pure API + WebSocket server (no Vite middleware)
│   ├── tests/              # Vitest integration tests
│   ├── package.json
│   ├── tsconfig.json
│   └── .env.example
├── shared/                 # Shared TypeScript interfaces and domain union types
│   └── types.ts
├── scripts/                # Cross-platform (Windows & POSIX) workspace dev & clean runners
│   ├── dev.mjs
│   └── clean.mjs
├── API_DOCS.md
└── package.json            # Root npm workspace orchestrator
```

## Prerequisites

- **Node.js** `v20+` (tested on `v22.24.0`) and **npm** `v10+`
- Works on **Windows** (PowerShell / Command Prompt), **macOS**, and **Linux**

## Local Installation & Environment Setup

1. Install all workspace dependencies from the repository root:
   ```bash
   npm run install:all
   ```
2. Optional: Copy environment templates for custom ports, CORS origins, or backend maintenance activation keys:
   - **Windows (PowerShell)**:
     ```powershell
     Copy-Item backend\.env.example backend\.env
     Copy-Item frontend\.env.example frontend\.env
     ```
   - **macOS / Linux**:
     ```bash
     cp backend/.env.example backend/.env
     cp frontend/.env.example frontend/.env
     ```

## Running the Application

### Option 1: Simultaneous Development (Recommended)
Starts the **Backend API & WebSocket server** on `http://localhost:3000` and the **Frontend Vite dev server** on `http://localhost:5173` in parallel (cross-platform Node runner):
```bash
npm run dev
```
Open **`http://localhost:5173`** in your browser. Vite proxies `/api/*` and `/ws/*` to `http://localhost:3000`.

### Option 2: Independent Server Execution (Two Terminals)
- **Terminal 1 (Backend on port 3000)**:
  ```bash
  npm run dev:backend
  ```
  *(or inside `backend/`: `npm run dev`)*
- **Terminal 2 (Frontend on port 5173)**:
  ```bash
  npm run dev:frontend
  ```
  *(or inside `frontend/`: `npm run dev`)*

## Verification, Type-Checking, Testing & Production Build

Run across all workspaces from the root directory:
- **Type-check frontend & backend**:
  ```bash
  npm run lint
  ```
- **Run backend security, consent, inventory & transfer integration tests**:
  ```bash
  npm test
  ```
- **Build production bundles**:
  ```bash
  npm run build
  ```
- **Clean build artifacts**:
  ```bash
  npm run clean
  ```

You can also run checks independently inside `frontend/` (`npm run lint`, `npm run build`) or `backend/` (`npm run lint`, `npm test`, `npm start`).

## Notes on Runtime & AI Studio Preview

- **Runtime Substitution**: Implemented in TypeScript on Node.js (`Express` + `better-sqlite3` + `ws`) instead of Python/FastAPI/PostgreSQL for portable execution without external database services.
- **Google AI Studio Preview Note**: Because the backend no longer embeds Vite middleware or renders frontend HTML (strictly serving REST APIs and WebSockets on port `3000` while Vite serves the frontend on port `5173`), AI Studio's single-port (`3000`) preview iframe connects to the backend API server rather than port `5173`. Run `npm run dev` locally and open `http://localhost:5173` for the full interactive UI.

## Geocoding Configuration (Local Development)

- By default `GEOCODING_PROVIDER=disabled`, keeping manual map pin placement and browser geolocation fully operational without external API calls.
- To enable address lookup, set `GEOCODING_PROVIDER=nominatim` (or `photon`), `GEOCODING_BASE_URL`, and a compliant `GEOCODING_USER_AGENT` in `backend/.env`. All requests are globally rate-limited, cached, and restricted to India.

## Official Portal vs. Isolated Demonstration Environment

- **Official Portal (`/login`, `/register`, `/dashboard`, ...)**: Backed by the persistent SQLite database (`DB_PATH`). Newly registered facilities remain unverified until activated via the restricted backend maintenance endpoint. Synthetic demonstration organizations are excluded from official login, network maps, search, matching, and transfers.
- **Demonstration Environment (`/demo`, `/demo/dashboard`, ...)**: Each demo session runs in its own isolated in-memory SQLite database (`:memory:`) seeded with a fresh synthetic dataset. All changes are temporary, persist across internal SPA navigation and synthetic organization switching, and reset automatically on a full browser page reload or via **Reset Demo**.
- **Legacy Persistent Database Migration**: If an existing persistent `hsc_digital_twin.db` was previously seeded with synthetic organizations, startup automatically flags those legacy synthetic rows (`is_synthetic = 1`) without deleting any records so they are excluded from official queries and login while preserving all real organization data. To archive or remove flagged synthetic rows manually after backing up the database, inspect `SELECT id, name, registration_identifier FROM organizations WHERE is_synthetic = 1;`.

## Approved Synthetic Demonstration Facilities

Accessible via one-click launch on `/demo` (no manual password entry required):

| Organization | Type | City |
| :--- | :--- | :--- |
| Metro General Hospital | Hospital | Boston |
| St. Jude Regional Blood Bank | Blood Bank | Cambridge |
| Mercy Trauma & Surgical Center | Hospital | Worcester *(Forecasting consent off)* |
| Harborview Oncology Institute | Hospital | Quincy |
| Northside Children's Hospital | Hospital | Lowell *(8-day history)* |
| New England Central Blood Depository | Blood Bank | Providence |

## Docker & AWS EC2 Deployment

### Prerequisites
- **Docker** `24+` and **Docker Compose** `v2+` (`docker compose version`)
- On AWS EC2 (e.g., Ubuntu 24.04 LTS), ensure your Security Group allows inbound **TCP 80** (HTTP) and **TCP 443** (HTTPS, once TLS is configured) and **TCP 22** (SSH, restricted to your IP). Do **not** expose port `3000` publicly.

### Environment Configuration
Create `backend/.env` from the template before starting containers (never commit `backend/.env` to Git):
```bash
cp backend/.env.example backend/.env
```
Set strong production values in `backend/.env`:
- `SESSION_SECRET`: 32+ byte random hex string (`openssl rand -hex 32`)
- `MAINTENANCE_ACTIVATION_KEY`: strong secret key (required in `NODE_ENV=production` to enable registration and administrative activation; automatic dev verification is disabled in production)
- `CORS_ORIGIN`: your public origin(s), e.g., `http://<EC2_PUBLIC_IP>` or `https://your-domain.com`

### Local Docker Build & Startup
```bash
docker compose config --quiet
docker compose up -d --build
```
Open **`http://localhost`** (port 80). Nginx serves the React SPA and proxies `/api/*` and `/ws/*` to the internal `backend:3000` service.

### Status, Logs, Restart & Safe Shutdown
```bash
docker compose ps
docker compose logs -f --tail=100
docker compose restart
docker compose down          # Preserves named volume hsc_sqlite_data (do NOT pass -v)
```

### SQLite Persistence, Backup & Transfer
- The `hsc_sqlite_data` Docker named volume mounts `/app/backend/data` (containing `hsc_digital_twin.db`, `-wal`, `-shm`, and `backups/`), surviving container restarts, rebuilds, and EC2 reboots.
- **WAL-Safe Backup**:
  ```bash
  docker compose exec backend node -e "const Database=require('better-sqlite3'); const db=new Database('/app/backend/data/hsc_digital_twin.db'); db.backup('/app/backend/data/backups/manual_backup.db').then(()=>{db.close(); console.log('Backup complete');});"
  docker compose cp backend:/app/backend/data/backups/manual_backup.db ./manual_backup.db
  ```
- **Transferring an Existing SQLite Database into the Volume**:
  Stop the backend (`docker compose stop backend`), copy a consistent `.db` backup into `/app/backend/data/hsc_digital_twin.db` (removing any stale `-wal`/`-shm` from a different snapshot), verify `chown 1000:1000`, and start (`docker compose up -d`).

### AWS EC2 Deployment & Updates
Initial deployment on EC2:
```bash
git clone <repository-url>
cd <project-directory>
cp backend/.env.example backend/.env
# Edit backend/.env with production SESSION_SECRET, MAINTENANCE_ACTIVATION_KEY, and CORS_ORIGIN
docker compose up -d --build
```
Future updates (always back up SQLite before updates involving schema changes):
```bash
git pull origin main
docker compose up -d --build
```
For **HTTPS**, terminate TLS at Nginx using the commented `443 ssl` block in `frontend/nginx.conf` (e.g., Let's Encrypt / Certbot) or place an AWS Application Load Balancer with ACM in front of port 80.
