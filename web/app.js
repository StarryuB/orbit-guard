// Orbit Guard console: reads the guard's limits, its allowlist and its Spend
// events from Soroban testnet. No build step, no server, no private keys.
const CONFIG = {
  contractId: "CBRCOKRS6IJTACNE4TAOKQP5FDP4VMQ2J5W7FTBRDN45I3ZWPWM5CBEP",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  // Read-only source account for simulations. It never signs anything.
  source: "GAHGIQT7FMKRJD4M4KA5PM5ZSZ7QAXV6C7UKKF4PVEJS2P7YRRO6Y4N3",
  explorer: "https://stellar.expert/explorer/testnet/",
};

const STROOPS = 10_000_000n;
// The testnet RPC only scans a bounded ledger range per call, so read the last
// 8,000 ledgers (about 11 hours) and say so instead of implying "all time".
const LEDGER_WINDOW = 8000;
const MAX_PAYMENTS = 200;

const el = {
  contractId: document.getElementById("contract-id"),
  contractLink: document.getElementById("contract-link"),
  stats: document.getElementById("stats"),
  limit: document.getElementById("stat-limit"),
  spent: document.getElementById("stat-spent"),
  left: document.getElementById("stat-left"),
  limitNote: document.getElementById("stat-limit-note"),
  spentNote: document.getElementById("stat-spent-note"),
  leftNote: document.getElementById("stat-left-note"),
  allowlist: document.getElementById("allowlist"),
  allowHint: document.getElementById("allow-hint"),
  payments: document.getElementById("payments"),
  hint: document.getElementById("payments-hint"),
  status: document.getElementById("status"),
  retry: document.getElementById("retry"),
};

/** Stroops to XLM exactly. Never floats: 1 stroop must not round to 0. */
function xlm(stroops) {
  const value = BigInt(stroops ?? 0);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / STROOPS).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (abs % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

function shortAddress(address) {
  return address.length <= 10 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Ledger close time in UTC, so a screenshot from anywhere reads the same. */
function utcTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function setStatus(text, isError) {
  el.status.textContent = text;
  el.status.className = isError ? "error" : "";
}

function showSkeletons() {
  el.stats.setAttribute("aria-busy", "true");
  for (const value of [el.limit, el.spent, el.left]) value.textContent = "--";
  for (const note of [el.limitNote, el.spentNote, el.leftNote]) note.textContent = "XLM";
  el.payments.innerHTML =
    '<div class="row skeleton" aria-hidden="true"></div>' +
    '<div class="row skeleton" aria-hidden="true"></div>' +
    '<div class="row skeleton" aria-hidden="true"></div>';
  el.allowlist.innerHTML = '<div class="chip skeleton" aria-hidden="true"></div>';
  el.hint.textContent = "Reading testnet";
  el.allowHint.textContent = "Reading testnet";
}

function showError(message) {
  el.stats.setAttribute("aria-busy", "false");
  // A failed read shows dashes, never a number that could pass for a balance.
  for (const value of [el.limit, el.spent, el.left]) value.textContent = "--";
  el.payments.innerHTML =
    '<div class="empty"><strong>Could not read the contract</strong>' +
    "The testnet RPC did not answer. Nothing is cached, so retry once the connection is back.</div>";
  el.allowlist.innerHTML =
    '<p class="empty small">Could not read the allowlist either.</p>';
  el.hint.textContent = "Unavailable";
  el.allowHint.textContent = "Unavailable";
  // The RPC's own wording is kept in the tooltip; the line stays a sentence.
  setStatus("Could not reach the Soroban testnet RPC. Retry when the connection is back.", true);
  el.status.title = message;
  el.retry.hidden = false;
}

function renderStats(limit, spent, left) {
  el.stats.setAttribute("aria-busy", "false");
  el.limit.textContent = xlm(limit);
  el.spent.textContent = xlm(spent);
  el.left.textContent = xlm(left);
  el.leftNote.textContent = BigInt(left) === 0n && BigInt(limit) > 0n ? "XLM · capped until 00:00 UTC" : "XLM";
}

function renderAllowlist(recipients) {
  if (recipients.length === 0) {
    el.allowlist.innerHTML = '<p class="empty small">No recipient is allowed yet. Every payment would be rejected.</p>';
    el.allowHint.textContent = "0 allowed";
    return;
  }
  el.allowlist.replaceChildren(
    ...recipients.map((address) => {
      const chip = document.createElement("a");
      chip.className = "chip";
      chip.href = `${CONFIG.explorer}account/${address}`;
      chip.target = "_blank";
      chip.rel = "noreferrer";
      chip.title = address;
      const code = document.createElement("code");
      code.textContent = shortAddress(address);
      chip.append(code);
      return chip;
    }),
  );
  el.allowHint.textContent = `${recipients.length} allowed`;
}

function renderPayments(events) {
  if (events.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const title = document.createElement("strong");
    title.textContent = "No payments yet";
    empty.append(
      title,
      document.createTextNode(
        `The guard has not moved any funds in the last ${LEDGER_WINDOW.toLocaleString("en-GB")} ledgers. ` +
          "Anything older is still counted in the totals above, but the RPC no longer serves those events.",
      ),
    );
    el.payments.replaceChildren(empty);
    el.hint.textContent = "0 payments";
    return;
  }

  const head = document.createElement("div");
  head.className = "row head";
  for (const label of ["Time (UTC)", "To", "Amount", "Spent after"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    head.append(cell);
  }

  const rows = events.map((event) => {
    const row = document.createElement("div");
    row.className = "row";

    const time = document.createElement("span");
    time.dataset.label = "Time";
    time.textContent = utcTime(event.at);

    const to = document.createElement("span");
    to.className = "to";
    to.dataset.label = "To";
    to.setAttribute("title", event.to);
    const link = document.createElement("a");
    link.setAttribute("href", `${CONFIG.explorer}account/${event.to}`);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noreferrer");
    link.textContent = shortAddress(event.to);
    to.append(link);

    const amount = document.createElement("span");
    amount.className = "amount";
    amount.dataset.label = "Amount";
    amount.textContent = `${xlm(event.amount)} XLM`;

    const total = document.createElement("span");
    total.className = "amount";
    total.dataset.label = "Spent after";
    total.textContent = `${xlm(event.total)} XLM`;

    row.append(time, to, amount, total);
    return row;
  });

  el.payments.replaceChildren(head, ...rows);
  const count = `${events.length} payment${events.length === 1 ? "" : "s"}`;
  el.hint.textContent = `${count} in the last ${LEDGER_WINDOW.toLocaleString("en-GB")} ledgers`;
}

async function readView(server, contract, account, method) {
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(contract.call(method))
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (simulation.error) throw new Error(`${method}: ${simulation.error}`);
  if (!simulation.result) throw new Error(`${method} returned nothing`);
  return StellarSdk.scValToNative(simulation.result.retval);
}

async function rpc(method, params) {
  const response = await fetch(CONFIG.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`RPC ${method} failed with HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || method);
  return payload.result;
}

async function readEvents() {
  const latest = await rpc("getLatestLedger", {});
  const startLedger = Math.max(latest.sequence - LEDGER_WINDOW, 1);
  const filter = [{ type: "contract", contractIds: [CONFIG.contractId] }];
  const collected = [];
  let cursor;

  for (let page = 0; page < 3 && collected.length < MAX_PAYMENTS; page++) {
    const result = await rpc("getEvents", {
      ...(cursor ? { cursor } : { startLedger }),
      filters: filter,
      limit: 100,
    });
    collected.push(...result.events);
    if (!result.events.length || result.events.length < 100) break;
    cursor = result.cursor;
    if (!cursor) break;
  }

  return collected
    .map((event) => {
      const topics = event.topic.map((topic) =>
        StellarSdk.scValToNative(StellarSdk.xdr.ScVal.fromXDR(topic, "base64")),
      );
      if (String(topics[0]).toLowerCase() !== "spend") return null;
      const body = StellarSdk.scValToNative(StellarSdk.xdr.ScVal.fromXDR(event.value, "base64"));
      return {
        to: String(topics[1]),
        amount: body.amount ?? body[0],
        total: body.total ?? body[1],
        at: event.ledgerClosedAt,
      };
    })
    .filter(Boolean)
    .slice(0, MAX_PAYMENTS)
    .reverse();
}

async function load() {
  showSkeletons();
  el.retry.hidden = true;
  setStatus("Connecting to Soroban testnet", false);

  el.contractId.textContent = shortAddress(CONFIG.contractId);
  el.contractLink.href = `${CONFIG.explorer}contract/${CONFIG.contractId}`;

  try {
    const server = new StellarSdk.rpc.Server(CONFIG.rpcUrl);
    const contract = new StellarSdk.Contract(CONFIG.contractId);
    const account = await server.getAccount(CONFIG.source);
    const [limit, spent, left, recipients] = await Promise.all([
      readView(server, contract, account, "daily_limit"),
      readView(server, contract, account, "spent_today"),
      readView(server, contract, account, "remaining"),
      readView(server, contract, account, "recipients"),
    ]);
    renderStats(limit, spent, left);
    renderAllowlist((recipients ?? []).map(String));

    const events = await readEvents();
    renderPayments(events);

    const head = await rpc("getLatestLedger", {});
    setStatus(`Live from testnet, ledger ${head.sequence}`, false);
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  }
}

window.addEventListener("offline", () => setStatus("This device is offline. The numbers on screen are the last read.", true));
el.retry.addEventListener("click", load);
load();
