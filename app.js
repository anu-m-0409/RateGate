// RateGate — In-browser simulation of Spring Boot OncePerRequestFilter + Redis Lua scripts

const state = {
  policy: {
    algorithm: "SLIDING_WINDOW",
    route: "/proxy/v1/payments",
    limit: 5,
    windowSeconds: 10,
    apiKey: "client_demo_01",
  },
  slidingWindowLogs: {}, // key -> array of timestamps (ms)
  tokenBuckets: {},      // key -> { tokens, lastRefillMs }
  logs: [],
  filter: "ALL",
  autoTimer: null,
  seq: 1,
};

// DOM Elements
const els = {
  metricTotal: document.getElementById("metricTotal"),
  metricAllowed: document.getElementById("metricAllowed"),
  metricBlocked: document.getElementById("metricBlocked"),
  metricDropRate: document.getElementById("metricDropRate"),
  activeAlgoTag: document.getElementById("activeAlgoTag"),
  policyForm: document.getElementById("policyForm"),
  algorithmSelect: document.getElementById("algorithmSelect"),
  routeInput: document.getElementById("routeInput"),
  limitInput: document.getElementById("limitInput"),
  windowInput: document.getElementById("windowInput"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  bucketStatusText: document.getElementById("bucketStatusText"),
  bucketBar: document.getElementById("bucketBar"),
  redisKeyPreview: document.getElementById("redisKeyPreview"),
  methodSelect: document.getElementById("methodSelect"),
  payloadInput: document.getElementById("payloadInput"),
  sendOneBtn: document.getElementById("sendOneBtn"),
  sendBurstBtn: document.getElementById("sendBurstBtn"),
  toggleAutoBtn: document.getElementById("toggleAutoBtn"),
  clearLogsBtn: document.getElementById("clearLogsBtn"),
  trafficTableBody: document.getElementById("trafficTableBody"),
  replayTargetId: document.getElementById("replayTargetId"),
  originalJson: document.getElementById("originalJson"),
  replayedJson: document.getElementById("replayedJson"),
};

function getRedisKey() {
  const prefix = state.policy.algorithm === "SLIDING_WINDOW" ? "rl:sw" : "rl:tb";
  return `${prefix}:${state.policy.apiKey}:${state.policy.route}`;
}

function evaluateRateLimit() {
  const now = Date.now();
  const key = getRedisKey();
  const { algorithm, limit, windowSeconds } = state.policy;
  const windowMs = windowSeconds * 1000;

  if (algorithm === "SLIDING_WINDOW") {
    if (!state.slidingWindowLogs[key]) state.slidingWindowLogs[key] = [];
    // Prune timestamps outside the active sliding window
    state.slidingWindowLogs[key] = state.slidingWindowLogs[key].filter((ts) => now - ts < windowMs);

    if (state.slidingWindowLogs[key].length < limit) {
      state.slidingWindowLogs[key].push(now);
      return { allowed: true, remaining: limit - state.slidingWindowLogs[key].length };
    }
    return { allowed: false, remaining: 0, retryAfter: windowSeconds };
  }

  // TOKEN_BUCKET algorithm
  const refillRatePerMs = limit / windowMs;
  if (!state.tokenBuckets[key]) {
    state.tokenBuckets[key] = { tokens: limit, lastRefillMs: now };
  }
  const bucket = state.tokenBuckets[key];
  const elapsed = now - bucket.lastRefillMs;
  bucket.tokens = Math.min(limit, bucket.tokens + elapsed * refillRatePerMs);
  bucket.lastRefillMs = now;

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, remaining: Math.floor(bucket.tokens) };
  }
  const retryAfter = Math.ceil((1 - bucket.tokens) / (limit / windowSeconds));
  return { allowed: false, remaining: 0, retryAfter };
}

function buildUpstreamResponse(allowed, remaining, retryAfter, method, route, payload, isReplay = false) {
  if (!allowed) {
    return {
      status: 429,
      headers: {
        "X-RateLimit-Limit": state.policy.limit,
        "X-RateLimit-Remaining": 0,
        "Retry-After": retryAfter,
      },
      body: {
        error: "RATE_LIMIT_EXCEEDED",
        algorithm: state.policy.algorithm,
        retryAfterSeconds: retryAfter,
        replayed: isReplay,
      },
    };
  }

  return {
    status: 200,
    headers: {
      "X-RateLimit-Limit": state.policy.limit,
      "X-RateLimit-Remaining": remaining,
    },
    body: {
      status: "PROCESSED",
      method,
      route,
      replayed: isReplay,
      echo: payload,
      serverTimestamp: new Date().toISOString(),
    },
  };
}

function sendSimulatedRequest() {
  const method = els.methodSelect.value;
  let parsedPayload = {};
  try {
    parsedPayload = JSON.parse(els.payloadInput.value);
  } catch {
    parsedPayload = { raw: els.payloadInput.value };
  }

  const check = evaluateRateLimit();
  const latencyMs = Math.floor(Math.random() * 14) + (check.allowed ? 8 : 2);
  const response = buildUpstreamResponse(
    check.allowed,
    check.remaining,
    check.retryAfter || 0,
    method,
    state.policy.route,
    parsedPayload,
    false
  );

  const entry = {
    id: `REQ-${String(state.seq++).padStart(4, "0")}`,
    timestamp: new Date().toLocaleTimeString(),
    method,
    route: state.policy.route,
    apiKey: state.policy.apiKey,
    status: response.status,
    remaining: check.remaining,
    latencyMs,
    payload: parsedPayload,
    originalResponse: response,
  };

  state.logs.unshift(entry);
  if (state.logs.length > 60) state.logs.pop();

  renderMetrics();
  renderBucketBar();
  renderTable();
}

function replayRequest(id) {
  const entry = state.logs.find((r) => r.id === id);
  if (!entry) return;

  // Replay bypasses rate limit in sandbox mode to inspect upstream diff
  const replayed = buildUpstreamResponse(
    true,
    state.policy.limit,
    0,
    entry.method,
    entry.route,
    entry.payload,
    true
  );

  els.replayTargetId.textContent = `DIFF: ${entry.id} (${entry.status} → ${replayed.status})`;
  els.originalJson.textContent = JSON.stringify(entry.originalResponse, null, 2);
  els.replayedJson.textContent = JSON.stringify(replayed, null, 2);
}

function renderMetrics() {
  const total = state.logs.length;
  const allowed = state.logs.filter((l) => l.status === 200).length;
  const blocked = state.logs.filter((l) => l.status === 429).length;
  const dropRate = total === 0 ? "0.0%" : `${((blocked / total) * 100).toFixed(1)}%`;

  els.metricTotal.textContent = total;
  els.metricAllowed.textContent = allowed;
  els.metricBlocked.textContent = blocked;
  els.metricDropRate.textContent = dropRate;
}

function renderBucketBar() {
  const key = getRedisKey();
  const now = Date.now();
  const { algorithm, limit, windowSeconds } = state.policy;
  let remaining = limit;

  if (algorithm === "SLIDING_WINDOW") {
    const active = (state.slidingWindowLogs[key] || []).filter((ts) => now - ts < windowSeconds * 1000);
    remaining = Math.max(0, limit - active.length);
  } else if (state.tokenBuckets[key]) {
    const bucket = state.tokenBuckets[key];
    const refillRatePerMs = limit / (windowSeconds * 1000);
    const current = Math.min(limit, bucket.tokens + (now - bucket.lastRefillMs) * refillRatePerMs);
    remaining = Math.floor(current);
  }

  const pct = Math.max(0, Math.min(100, (remaining / limit) * 100));
  els.bucketBar.style.width = `${pct}%`;
  els.bucketStatusText.textContent = `Available quota: ${remaining} / ${limit} (${algorithm})`;
  els.redisKeyPreview.textContent = key;
  els.activeAlgoTag.textContent = algorithm;
}

function renderTable() {
  const filtered = state.logs.filter((l) =>
    state.filter === "ALL" ? true : String(l.status) === state.filter
  );

  if (filtered.length === 0) {
    els.trafficTableBody.innerHTML = `<tr class="empty-row"><td colspan="9">No matching requests found.</td></tr>`;
    return;
  }

  els.trafficTableBody.innerHTML = filtered
    .map(
      (r) => `
      <tr>
        <td>${r.id}</td>
        <td>${r.timestamp}</td>
        <td>${r.method}</td>
        <td>${r.route}</td>
        <td>${r.apiKey}</td>
        <td><span class="${r.status === 200 ? "badge-200" : "badge-429"}">${r.status}</span></td>
        <td>${r.remaining}</td>
        <td>${r.latencyMs} ms</td>
        <td><button class="btn btn-outline btn-sm" onclick="replayRequest('${r.id}')">Replay</button></td>
      </tr>`
    )
    .join("");
}

// Event Listeners
els.policyForm.addEventListener("submit", (e) => {
  e.preventDefault();
  state.policy.algorithm = els.algorithmSelect.value;
  state.policy.route = els.routeInput.value.trim() || "/proxy/v1/payments";
  state.policy.limit = Math.max(1, Number(els.limitInput.value) || 5);
  state.policy.windowSeconds = Math.max(1, Number(els.windowInput.value) || 10);
  state.policy.apiKey = els.apiKeyInput.value.trim() || "client_demo_01";
  state.slidingWindowLogs = {};
  state.tokenBuckets = {};
  renderBucketBar();
});

els.sendOneBtn.addEventListener("click", sendSimulatedRequest);

els.sendBurstBtn.addEventListener("click", () => {
  for (let i = 0; i < 8; i++) {
    sendSimulatedRequest();
  }
});

els.toggleAutoBtn.addEventListener("click", () => {
  if (state.autoTimer) {
    clearInterval(state.autoTimer);
    state.autoTimer = null;
    els.toggleAutoBtn.textContent = "Start Auto-Traffic";
  } else {
    state.autoTimer = setInterval(sendSimulatedRequest, 900);
    els.toggleAutoBtn.textContent = "Stop Auto-Traffic";
  }
});

els.clearLogsBtn.addEventListener("click", () => {
  state.logs = [];
  state.seq = 1;
  renderMetrics();
  renderTable();
});

document.querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.filter = btn.dataset.filter;
    renderTable();
  });
});

// Keep quota bar live as sliding windows expire / tokens refill
setInterval(renderBucketBar, 500);
renderBucketBar();
