// Orbit Guard console: reads the guard's limits and its Spend events from
// Soroban testnet. No build step, no server, no private keys.
const CONFIG = {
  contractId: "CDJ6VJEHWUWDVB7UAKZTPHXG3RLAD4RMKBZWXTZWWRSU2RR3BXKLEO2O",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  // Read-only source account for simulations. It never signs anything.
  source: "GAHGIQT7FMKRJD4M4KA5PM5ZSZ7QAXV6C7UKKF4PVEJS2P7YRRO6Y4N3",
  explorer: "https://stellar.expert/explorer/testnet/contract/",
};

const STROOPS = 10_000_000;

const el = {
  contractId: document.getElementById("contract-id"),
  contractLink: document.getElementById("contract-link"),
  stats: document.getElementById("stats"),
  limit: document.getElementById("stat-limit"),
  spent: document.getElementById("stat-spent"),
  left: document.getElementById("stat-left"),
  payments: document.getElementById("payments"),
  hint: document.getElementById("payments-hint"),
  status: document.getElementById("status"),
  retry: document.getElementById("retry"),
};

function xlm(stroops) {
  const value = Number(stroops) / STROOPS;
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function shortAddress(address) {
  return address.slice(0, 4) + "…" + address.slice(-4);
}

function setStatus(text, isError) {
  el.status.textContent = text;
  el.status.className = isError ? "error" : "";
}

function showSkeletons() {
  el.stats.setAttribute("aria-busy", "true");
  el.payments.innerHTML =
    '<div class="row skeleton" aria-hidden="true"></div>' +
    '<div class="row skeleton" aria-hidden="true"></div>' +
    '<div class="row skeleton" aria-hidden="true"></div>';
  el.hint.textContent = "Reading testnet";
}

function showError(message) {
  el.stats.setAttribute("aria-busy", "false");
  el.limit.textContent = "--";
  el.spent.textContent = "--";
  el.left.textContent = "--";
  el.payments.innerHTML =
    '<div class="empty"><strong>Could not read the contract</strong>' +
    "The testnet RPC did not answer. Nothing is cached, so retry once the connection is back.</div>";
  el.hint.textContent = "Unavailable";
  setStatus(message, true);
  el.retry.hidden = false;
}

function renderStats(limit, spent, left) {
  el.stats.setAttribute("aria-busy", "false");
  el.limit.textContent = xlm(limit);
  el.spent.textContent = xlm(spent);
  el.left.textContent = xlm(left);
}

function renderPayments(events) {
  if (events.length === 0) {
    el.payments.innerHTML =
      '<div class="empty"><strong>No payments yet</strong>' +
      "The guard has not moved any funds in the last 8,000 ledgers.</div>";
    el.hint.textContent = "0 payments";
    return;
  }
  const head =
    '<div class="row head"><span>Time</span><span>To</span><span>Amount</span><span>Spent after</span></div>';
  const rows = events
    .map((event) => {
      const when = new Date(event.ledgerClosedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      return (
        '<div class="row">' +
        `<span>${when}</span>` +
        `<span class="to" title="${event.to}">${shortAddress(event.to)}</span>` +
        `<span class="amount">${xlm(event.amount)} XLM</span>` +
        `<span class="amount">${xlm(event.total)} XLM</span>` +
        "</div>"
      );
    })
    .join("");
  el.payments.innerHTML = head + rows;
  el.hint.textContent = `${events.length} payment${events.length === 1 ? "" : "s"} in the last 8,000 ledgers`;
}

async function readView(server, contract, method) {
  const account = await server.getAccount(CONFIG.source);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(contract.call(method))
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (!simulation.result) throw new Error(`no result for ${method}`);
  return StellarSdk.scValToNative(simulation.result.retval);
}

async function rpc(method, params) {
  const response = await fetch(CONFIG.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || method);
  return payload.result;
}

async function readEvents() {
  const latest = await rpc("getLatestLedger", {});
  // The testnet RPC only scans a bounded range per call, so ask for the last
  // 8,000 ledgers (about 11 hours) instead of a full day.
  const startLedger = Math.max(latest.sequence - 8000, 1);
  const result = await rpc("getEvents", {
    startLedger,
    filters: [{ type: "contract", contractIds: [CONFIG.contractId] }],
    limit: 50,
  });
  return result.events
    .map((event) => {
      const topics = event.topic.map((topic) =>
        StellarSdk.scValToNative(StellarSdk.xdr.ScVal.fromXDR(topic, "base64")),
      );
      if (topics[0] !== "spend") return null;
      const body = StellarSdk.scValToNative(
        StellarSdk.xdr.ScVal.fromXDR(event.value, "base64"),
      );
      return {
        to: String(topics[1]),
        amount: body.amount ?? body[0],
        total: body.total ?? body[1],
        ledgerClosedAt: event.ledgerClosedAt,
      };
    })
    .filter(Boolean)
    .reverse();
}

async function load() {
  showSkeletons();
  el.retry.hidden = true;
  setStatus("Connecting to Soroban testnet", false);

  el.contractId.textContent = shortAddress(CONFIG.contractId);
  el.contractLink.href = CONFIG.explorer + CONFIG.contractId;

  try {
    const server = new StellarSdk.rpc.Server(CONFIG.rpcUrl);
    const contract = new StellarSdk.Contract(CONFIG.contractId);
    const [limit, spent, left] = await Promise.all([
      readView(server, contract, "daily_limit"),
      readView(server, contract, "spent_today"),
      readView(server, contract, "remaining"),
    ]);
    renderStats(limit, spent, left);
    const events = await readEvents();
    renderPayments(events);
    setStatus(`Live from testnet, ledger ${await server.getLatestLedger().then((l) => l.sequence)}`, false);
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  }
}

el.retry.addEventListener("click", load);
load();
