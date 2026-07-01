# Clinic Queue & Appointment System

Delivery-app-style live ETAs for a doctor's clinic. The system tracks the real flow of the
clinic (who arrived, who's being seen, who's done) and turns it into live wait-time
estimates that patients can see before they leave home.

See the full architecture in the approved plan.

## Workspaces

```
packages/
  core        ETA engine (pure, time-injectable, framework-agnostic) + tests
  db          Prisma schema (SQLite) + client + seed
apps/
  api         Fastify server: REST + SSE + scheduler (later phase: Telegram bot)
  portal      Secretary SPA (React + Vite)        (later phase)
  status      Public live-queue SPA (React + Vite) (later phase)
```

## Getting started

```bash
npm install
npm test                 # run all workspace tests (core engine first)
npm run db:generate      # generate Prisma client
npm run db:push          # create the SQLite database from the schema
npm run db:seed          # seed demo clinic + a session of appointments
npm run dev:api          # start the API
```

## Build order (Phase 1)

1. `packages/core` — the ETA engine, fully unit-tested in isolation.
2. `packages/db` — Prisma schema + seed.
3. `apps/api` — REST + SSE wiring the engine to the database.
4. `apps/portal` + `apps/status` — the two web UIs.
