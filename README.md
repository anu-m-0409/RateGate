# RateGate
# RateGate — API Rate-Limiter & Traffic Replay Sandbox

An interactive API rate-limiting and traffic replay sandbox built to visualize, enforce, and debug HTTP traffic throttling in real time. RateGate intercepts incoming traffic at the reverse-proxy layer, enforces atomic limits using **Redis + Lua scripts**, and captures dropped (`429`) payloads for deterministic side-by-side replay.

**Live Demo:** [https://harmonious-taffy-3984cf.netlify.app](https://harmonious-taffy-3984cf.netlify.app)

> **Note:** The deployed Netlify link hosts the standalone frontend sandbox prototype (`HTML`, `CSS`, `JavaScript`) running client-side simulation. The full backend architecture is built with **Spring Boot**, **Redis**, and **PostgreSQL**.

---

## Features

- **Reverse-Proxy Interception (`/proxy/**`):** Uses Spring Boot's `OncePerRequestFilter` and `ContentCachingRequestWrapper` to inspect traffic before it reaches controllers while preserving JSON request bodies.
- **Dual Rate-Limiting Strategies (Strategy Pattern):**
  - **Sliding Window Log (`ZSET`):** Tracks exact request timestamps in Redis Sorted Sets (`rl:sw:{apiKey}:{route}`) for strict per-window enforcement.
  - **Token Bucket (`HASH`):** Tracks refilling tokens in Redis Hashes (`rl:tb:{apiKey}:{route}`) to allow short, controlled bursts.
- **Atomic Execution & Resilience:** Executes Redis checks atomically via **Lua scripts (`EVALSHA`)** to prevent concurrency race conditions, with a **fail-open** fallback if Redis is temporarily unavailable.
- **Traffic Generator:** Test rules live with single requests, **8× burst** triggers, or continuous auto-traffic.
- **Deterministic Replay Engine:** Capture allowed (`200 OK`) and blocked (`429 Too Many Requests`) payloads asynchronously and replay any dropped request with a **side-by-side JSON diff** viewer.
- **Live Telemetry:** Real-time counters for Total Requests, Allowed (`200`), Blocked (`429`), Drop Rate `%`, and available quota progress bar (backed by `SseEmitter` Server-Sent Events in the full stack).
- **Monochrome Developer UI:** Clean, distraction-free black-and-white interface with live Redis key previews and filterable traffic logs.

---

## Architecture Overview

```text
Client / Traffic Generator
        │
        ▼
[ RateLimitAndCaptureFilter ]  (OncePerRequestFilter + ContentCachingRequestWrapper)
        │
        ├──► [ Redis + Lua Script ]  (Atomic check: ZSET / HASH)
        │          │
        │     200 OK / 429 Too Many Requests
        │
        └──► [ @Async TrafficCaptureService ] ──► [ PostgreSQL ]  (Logs & Replay Payloads)
                                                       │
                                                       ▼
                                            [ Replay Engine & SseEmitter ]
                                                       │
                                                       ▼
                                            [ Monochrome Web Dashboard ]
