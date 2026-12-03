<div align="center">

<img src="Frontend/public/logo.jpg" alt="GatePass AU Logo" width="84" height="84" />

# GatePass AU — Smart QR Late Attendance System

**An offline-first, microservice-driven PWA for university gate attendance, real-time department analytics, and zero-blocker student verification.**

[![Next.js 15](https://img.shields.io/badge/Next.js-15-09090B?style=flat-square&logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-09090B?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/Prisma-ORM-09090B?style=flat-square&logo=prisma)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/Neon-PostgreSQL-09090B?style=flat-square&logo=postgresql)](https://neon.tech/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-CSS-09090B?style=flat-square&logo=tailwindcss)](https://tailwindcss.com/)

</div>

---

## Overview

**GatePass AU** eliminates manual paper registers at campus gates. Security personnel scan Anna University student ID QR codes (or enter a 12-digit register number manually if a card is damaged or lost) using a mobile-first PWA. Scans decode **100% client-side** in milliseconds—even without internet—and automatically sync to Neon PostgreSQL when connectivity returns.

Designed with a **3-tier, 3-folder architecture** (`Frontend/`, `Backend/`, `Database/`), it pairs **4 independent HTTP microservices** with **native PostgreSQL LIST-partitioned student tables** and a minimalist monochrome UI.

---

## Architecture

```mermaid
flowchart LR
    U["Mobile / Desktop Browser (PWA)"] -->|"HTTPS + HttpOnly JWT"| GW["Frontend/ Next.js 15 App Router + Edge Middleware"]
    GW -->|"IndexedDB Offline Queue"| IDB[("idb-keyval Cache")]
    GW -->|"HTTP + Bearer JWT (Circuit Breaker)"| AUTH["auth-service (:4001)"]
    GW -->|"HTTP + Bearer JWT"| SCAN["scanner-service (:4002)"]
    GW -->|"HTTP + Bearer JWT"| ANALYTICS["analytics-service (:4003)"]
    GW -->|"HTTP + Bearer JWT"| ADMIN["admin-service (:4004)"]
    AUTH & SCAN & ANALYTICS & ADMIN --> DB[("Database/ Neon PostgreSQL (LIST Partitioned)")]
```

### Engineering Highlights
- **Offline-First QR Decoding & Sync Engine**: Decodes Anna University Base64 QR URLs (`auegov.ac.in/QRStudentIdCard?QR=...`) locally in the browser with zero external network calls. Caches student records in IndexedDB (`idb-keyval`) and flushes queued offline scans automatically on reconnect.
- **Native PostgreSQL Table Partitioning**: The `Student` table is natively `LIST`-partitioned by `department` (`Student_CSE`, `Student_ECE`, `Student_GEO`, `Student_AI`, `Student_MECH`, `Student_OTHER`), with a `GraduatedStudent` archive table for alumni batches.
- **DRY Microservice & Micro-Frontend Architecture**:
  - Shared JWT (`jose`) & route-level RBAC middleware in [`Backend/shared/authMiddleware.ts`](Backend/shared/authMiddleware.ts) and [`Backend/shared/httpServer.ts`](Backend/shared/httpServer.ts).
  - Independent domain servers (`auth`, `scanner`, `analytics`, `admin`) with `/health` endpoints and automatic in-process fallback via [`Frontend/src/lib/gateway.ts`](Frontend/src/lib/gateway.ts) for seamless single-click Vercel deployment.
- **Zero-Blocker Gate Flow**: Unrecognized register numbers still parse Department and Year of Study from the 12-digit format (`CCCC YY DDD RRR`), log immediately as `UNREGISTERED` so gate queues never stall, and can be resolved into the `Student` database directly from the Dean/Admin portal.
- **High-Throughput Admin Tooling**: Supports 2-column Excel/Sheets copy-paste (`Name`, `Reg No`) and CSV drag-and-drop with chunked `createMany` ingestion, interactive department code mapping, graduated batch archiving, and full `AuditLog` tracking.
- **Strict IST Timezone Accuracy**: All daily resets (`dateKey`), cutoff comparisons, and repeat-offender metrics are computed in `Asia/Kolkata` (IST).

---

## Project Structure

```text
├── Frontend/                  # Next.js 15 App Router + Turbopack + Micro-Frontends
│   ├── public/                # PWA manifest, service worker (sw.js), logo
│   └── src/
│       ├── app/               # Pages (/login, /scan, /dashboard, /dean, /admin) & API Gateway
│       ├── features/          # Isolated UI modules (scanner, staff-dashboard, dean-overview, admin-panel)
│       └── lib/               # Gateway client, circuit breaker, CSV export
├── Backend/                   # Independent HTTP Microservices
│   ├── shared/                # Shared JWT/RBAC middleware, HTTP server, AU register parser
│   ├── services/              # auth-server (:4001), scanner-server (:4002), analytics-server (:4003), admin-server (:4004)
│   └── dev-runner.mjs         # Multi-service orchestrator
└── Database/                  # Single Neon PostgreSQL Database Layer
    ├── client.ts              # Shared Prisma singleton + cached SystemConfig
    └── prisma/                # schema.prisma, partitionStudents.ts, seed.ts
```

---

## Role-Based Access Control (RBAC)

| Role | Route | Permissions |
| :--- | :--- | :--- |
| **`SECURITY`** | `/scan` | QR camera scan, manual 12-digit register number entry, offline sync, Today's CSV |
| **`STAFF`** | `/dashboard` | Department-locked view of late comers, repeat-offender KPIs, filtered CSV export |
| **`DEAN`** | `/dean` | College-wide analytics, department breakdown pills, edit/delete attendance records |
| **`SUPER_ADMIN`** | `/admin`, `/dean`, `/dashboard`, `/scan` | Full access, bulk Excel/CSV import, user management, settings, resolve `UNREGISTERED` students |

---

## Local Development

### 1. Environment Setup
Copy `.env.example` to `.env` and configure your Neon PostgreSQL credentials:
```env
DATABASE_URL="postgresql://..."
DATABASE_URL_UNPOOLED="postgresql://..."
JWT_SECRET="your-32-char-secret"
```

### 2. Install, Push Schema & Seed
```bash
npm install
npm run db:push
npm run db:seed
```

### 3. Run All Microservices + Frontend (Turbopack)
```bash
npm run dev:all
```
- **Frontend**: `http://localhost:3000`
- **Microservices**: `auth` (`:4001`), `scanner` (`:4002`), `analytics` (`:4003`), `admin` (`:4004`)

---

## Deploying to Vercel

1. Import this repository in **Vercel**.
2. Add Environment Variables: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `JWT_SECRET`.
3. Deploy — `vercel.json` is preconfigured (`npm run build` → `Frontend/.next`), and the API Gateway automatically routes requests in-process in serverless environments.
