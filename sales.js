"use strict";

const columns = [
  ["id", "Order ID"], ["year", "Year"], ["quarter", "Quarter"], ["category", "Product Category"],
  ["subcategory", "Product Sub-Category"], ["product", "Product Name"], ["division", "Division"],
  ["district", "District"], ["segment", "Customer Segment"], ["ship", "Ship Mode"],
  ["units", "Order Quantity"], ["sales", "Sales"], ["profit", "Profit"]
];
const filterKeys = ["year", "category", "division", "segment", "ship"];
const empty = () => ({ units: 0, sales: 0, profit: 0, lines: 0 });
const score = (total, measure) => measure === "margin" ? (total.sales ? total.profit / total.sales : null) : total[measure];
function add(total, order) {
  total.units += order.units;
  total.sales += order.sales;
  total.profit += order.profit;
  total.lines++;
  return total;
}
function grouped(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[field])) groups.set(row[field], empty());
    add(groups.get(row[field]), row);
  }
  return [...groups];
}
function parseCsv(text) {
  text = text.replace(/^\uFEFF/, "");
  const records = [];
  const tokens = text.matchAll(/"((?:""|[^"])*)"(?=[,\r\n]|$)|([^",\r\n]+)|([,\r\n])/gy);
  let record = [], cell = "", occupied = false, lastEnd = 0;
  for (const token of tokens) {
    lastEnd = token.index + token[0].length;
    const separator = token[3];
    if (separator) {
      if (separator === "\n" && text[token.index - 1] === "\r") continue;
      record.push(cell);
      if (separator !== ",") {
        if (record.some(value => value.trim())) records.push(record);
        record = [];
      }
      cell = "";
      occupied = false;
    } else {
      if (occupied) throw new Error("A CSV field has invalid quoting.");
      occupied = true;
      cell = token[1] === undefined ? token[2] : token[1].replaceAll('""', '"');
    }
  }
  if (lastEnd !== text.length) throw new Error("A CSV field has invalid quoting.");
  record.push(cell);
  if (record.some(value => value.trim())) records.push(record);
  const header = (records.shift() ?? []).map(value => value.trim().toLowerCase());
  const indices = columns.map(([, label]) => header.indexOf(label.toLowerCase()));
  const missing = columns.filter((_, index) => indices[index] < 0).map(([, label]) => label);
  if (missing.length) throw new Error("Missing columns: " + missing.join(", "));
  if (!records.length) throw new Error("The CSV contains no order lines.");
  return records.map((row, index) => {
    const order = Object.fromEntries(columns.map(([key], column) => [key, row[indices[column]]?.trim() ?? ""]));
    for (const key of ["units", "sales", "profit"]) {
      const amount = order[key];
      order[key] = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount) ? Number(amount) : NaN;
    }
    if (!order.id || !/^\d{4}$/.test(order.year) || !/^Q[1-4]$/.test(order.quarter) ||
        !Number.isSafeInteger(order.units) || !Number.isFinite(order.sales) || !Number.isFinite(order.profit) ||
        columns.slice(3,10).some(([key]) => !order[key])) {
      throw new Error("Check the required fields on order line " + (index + 1) + ".");
    }
    return order;
  });
}
function csvText(rows) {
  return rows.map(row => row.map(value => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^[\s\u0000-\u001f]*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
}
function salesAnswer(question, selected, dataset, format) {
  const query = question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const dimensions = [
    ["subcategory", /\bsub categor(?:y|ies)\b/, "sub-category"],
    ["category", /\bcategor(?:y|ies)\b/, "category"],
    ["division", /\bdivisions?\b/, "division"],
    ["district", /\bdistricts?\b/, "district"],
    ["segment", /\bsegments?\b/, "customer segment"],
    ["ship", /\bship(?:ping)? modes?\b/, "shipping mode"],
    ["product", /\bproducts?\b/, "product"],
    ["quarter", /\bquarters?\b/, "quarter"],
    ["year", /\byears?\b/, "year"]
  ];
  const measures = [
    ["margin", /\bmargin\b/, "Profit margin"],
    ["profit", /\bprofits?\b|\bloss(?:es)?\b/, "Profit"],
    ["units", /\bunits?\b|\bquantit(?:y|ies)\b/, "Units ordered"],
    ["sales", /\bsales\b|\brevenue\b/, "Sales"]
  ];
  const requested = measures.filter(([, pattern]) => pattern.test(query));
  const dimension = dimensions.find(([, pattern]) => pattern.test(query));
  const summary = /\b(summary|overview|performance)\b/.test(query);
  if (!dimension && !requested.length && !summary && !/\borders?\b/.test(query)) {
    return "Ask about sales, profit, margin, units, or orders. Try “Top 3 categories by profit” or “2023 Technology sales.”";
  }
  const matchesValue = value => {
    const phrase = value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return phrase && (" " + query + " ").includes(" " + phrase + " ");
  };
  // Match requested values against the full current dataset so an excluded
  // category or year can return an empty result under the dashboard filters.
  const namedFields = ["year", "quarter", "category", "subcategory", "division", "district", "segment", "ship"];
  const constraints = namedFields.map(field => [
    field, [...new Set(dataset.map(row => row[field]))].filter(matchesValue)
  ]).filter(([, values]) => values.length);
  const scoped = selected.filter(row => constraints.every(([field, values]) => values.includes(row[field])));
  if (!scoped.length) return "No matching order lines under the current dashboard filters.";
  const scope = constraints.flatMap(([, values]) => values).join(", ");
  const heading = format(scoped.length) + " matching order lines" + (scope ? " · " + scope : "") + "\n";
  const ranking = /\b(top|most|highest|leading|best|lowest|least|bottom|worst|breakdown)\b/.test(query);
  if (dimension && (ranking || /\bby\b/.test(query))) {
    const [field, , label] = dimension;
    const [metric, , metricLabel] = requested[0] ?? measures[3];
    const ascending = /\b(lowest|least|bottom|worst)\b/.test(query);
    const entries = grouped(scoped, field).map(([name, total]) => [name, score(total, metric)])
      .filter(([, value]) => value !== null)
      .sort((a, b) => (ascending ? a[1] - b[1] : b[1] - a[1]) || a[0].localeCompare(b[0]));
    const limit = Math.min(10, Math.max(1, Number(query.match(/\b(?:top|bottom) (\d+)\b/)?.[1] ?? 5)));
    return heading + metricLabel + " by " + label + "\n" + (entries.slice(0, limit)
      .map(([name, value]) => name + " · " + format(value, metric)).join("\n") || "No values available.");
  }
  const total = scoped.reduce(add, empty());
  const metrics = summary ? measures : requested;
  const lines = metrics.map(([metric, , label]) => label + " · " + format(score(total, metric), metric));
  if (summary || !lines.length) lines.push("Distinct order IDs · " + format(new Set(scoped.map(row => row.id)).size));
  return heading + lines.join("\n");
}

function mountSalesChat(answer) {
  const historyUrl = "https://mis-chat-question-submissions.linedcart512.chatgpt.site/public-questions";
  const widget = document.createElement("aside");
  widget.className = "mis-chat";
  widget.setAttribute("aria-label", "Sales assistant");
  widget.innerHTML = `
    <style>
      .mis-chat{position:fixed;right:16px;bottom:16px;z-index:20;max-width:calc(100vw - 32px);padding-bottom:env(safe-area-inset-bottom)}
      .mis-chat-launch{display:block;margin-left:auto;background:#126353;color:white;border-color:#126353;box-shadow:0 4px 18px #13233b35}
      .mis-chat-panel{width:min(370px,calc(100vw - 32px));margin-bottom:10px;background:white;border:1px solid #b7c4d3;border-radius:14px;box-shadow:0 10px 32px #13233b35;overflow:hidden}
      .mis-chat-head,.mis-chat-form{display:flex;align-items:center;gap:8px;padding:10px 12px}
      .mis-chat-head{justify-content:space-between;background:#13233b;color:white}
      .mis-chat-log{max-height:min(310px,40vh);overflow:auto;padding:12px;display:grid;gap:8px}
      .mis-chat-message{background:#edf3f8;border-radius:8px;padding:8px 10px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:#172039}
      .mis-chat-message[data-user]{background:#ddf0eb;margin-left:14%;font-weight:600}
      .mis-chat-form{border-top:1px solid #d9e2ec}
      .mis-chat-form input{flex:1;min-width:0}
      .mis-chat-questions{padding:8px 12px;border-bottom:1px solid #d9e2ec}
      .mis-chat-questions summary{cursor:pointer;font-weight:600}
      .mis-chat-prompts{display:grid;gap:6px;max-height:min(180px,25vh);overflow:auto;padding:8px 2px 2px}
      .mis-chat-prompts button{text-align:left;font-size:.875rem}
      .mis-chat-notice{margin:0;padding:8px 12px;font-size:.875rem}
      .mis-chat-status{margin:0;padding:0 12px 8px;font-size:.875rem}
      body{padding-bottom:52px}
    </style>
    <section class="mis-chat-panel" id="mis-chat-panel" hidden aria-labelledby="mis-chat-title">
      <div class="mis-chat-head"><strong id="mis-chat-title">Sales assistant</strong><button type="button" data-close aria-label="Close sales assistant">Close</button></div>
      <p class="mis-chat-notice">Every question you send appears in public chat history. Avoid sharing personal information.</p>
      <details class="mis-chat-questions">
        <summary>Suggested questions</summary>
        <div class="mis-chat-prompts"></div>
      </details>
      <div class="mis-chat-log" role="log" aria-label="Conversation"></div>
      <form class="mis-chat-form"><input aria-label="Ask about sales" placeholder="Ask about sales…" maxlength="250" required><button class="primary" type="submit">Send</button></form>
      <p class="mis-chat-status" role="status" hidden></p>
    </section>
    <button type="button" class="mis-chat-launch" aria-controls="mis-chat-panel" aria-expanded="false">Chat with sales assistant</button>`;
  const panel = widget.querySelector(".mis-chat-panel");
  const launcher = widget.querySelector(".mis-chat-launch");
  const input = widget.querySelector("input");
  const log = widget.querySelector("[role=log]");
  const questions = widget.querySelector(".mis-chat-questions");
  const prompts = widget.querySelector(".mis-chat-prompts");
  const questionsButton = document.createElement("button");
  const historyPanel = document.createElement("section");
  historyPanel.id = "mis-public-chat-history";
  historyPanel.className = "panel";
  historyPanel.hidden = true;
  historyPanel.setAttribute("aria-labelledby", "mis-history-title");
  historyPanel.innerHTML = '<h2 id="mis-history-title">Public chat history</h2><p>Latest questions from visitors.</p><p role="status"></p><ol></ol>';
  const download = document.createElement("a");
  download.href = historyUrl + ".csv";
  download.textContent = "Download all questions as CSV";
  historyPanel.append(download);
  const historyStatus = historyPanel.querySelector('[role="status"]');
  const historyList = historyPanel.querySelector("ol");
  questionsButton.type = "button";
  questionsButton.textContent = "Chat questions";
  questionsButton.setAttribute("aria-controls", historyPanel.id);
  questionsButton.setAttribute("aria-expanded", "false");
  const publishStatus = widget.querySelector(".mis-chat-status");
  function message(text, fromUser = false) {
    const item = document.createElement("p");
    item.className = "mis-chat-message";
    if (fromUser) item.dataset.user = "";
    item.textContent = text;
    log.append(item);
    log.scrollTop = log.scrollHeight;
  }
  function setOpen(open) {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    if (open) {
      input.focus();
      log.scrollTop = log.scrollHeight;
    } else launcher.focus();
  }
  launcher.onclick = () => setOpen(panel.hidden);
  questionsButton.onclick = () => {
    historyPanel.hidden = !historyPanel.hidden;
    questionsButton.setAttribute("aria-expanded", String(!historyPanel.hidden));
    if (!historyPanel.hidden) refreshHistory();
  };
  async function refreshHistory() {
    historyStatus.textContent = "Loading public questions…";
    historyList.replaceChildren();
    try {
      const response = await fetch(historyUrl);
      if (!response.ok) throw new Error();
      const { questions: entries } = await response.json();
      historyStatus.textContent = entries.length ? "" : "No public questions yet.";
      for (const entry of entries) {
        const item = document.createElement("li");
        item.textContent = entry.question;
        historyList.append(item);
      }
    } catch {
      historyStatus.textContent = "Public history is unavailable. Close the menu and reopen it to retry.";
    }
  }
  widget.querySelector("[data-close]").onclick = () => setOpen(false);
  widget.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) setOpen(false);
  });
  function ask(question) {
    if (!question) return;
    message(question, true);
    message(answer(question));
    recordQuestion(question);
  }
  widget.querySelector("form").onsubmit = event => {
    event.preventDefault();
    ask(input.value.trim());
    input.value = "";
  };
  async function recordQuestion(question) {
    publishStatus.hidden = false;
    publishStatus.textContent = "Posting to public chat history…";
    try {
      const response = await fetch(historyUrl, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ id: crypto.randomUUID(), question, public: true })
      });
      if (!response.ok) throw new Error();
      publishStatus.textContent = "Question added to public chat history.";
      if (!historyPanel.hidden) refreshHistory();
    } catch {
      publishStatus.textContent = "The chatbot answered, but the question could not be posted publicly.";
    }
  }
  for (const question of [
    "Sales summary",
    "Sales by year",
    "Top 3 categories by profit",
    "Units ordered by division",
    "Profit margin by shipping mode",
    "How many orders?"
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = question;
    button.onclick = () => {
      questions.open = false;
      ask(question);
      input.focus();
    };
    prompts.append(button);
  }
  message("I use the active dataset and dashboard filters. Try “Sales summary” or “Top 3 categories by profit.”");
  document.body.append(widget);
  const nav = document.querySelector('nav[aria-label="System views"]');
  nav.append(questionsButton);
  nav.after(historyPanel);
}

if (typeof module !== "undefined") module.exports = { parseCsv, csvText, grouped, add, empty, score, salesAnswer };
if (typeof document !== "undefined") start();

function start() {
  const el = id => document.getElementById(id);
  const make = (tag, text) => Object.assign(document.createElement(tag), {textContent: text ?? ""});
  const original = window.misSource.map(row => Object.fromEntries(columns.map(([key], index) => [key, row[index]])));
  const storageKey = "mis-sales-dataset-v1";
  let stored;
  try { stored = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  let orders = Array.isArray(stored?.orders) && stored.orders.length ? stored.orders : original;
  let source = orders === original ? "Original sales workbook" : stored.name;
  let page = 0;
  const pageSize = 25;
  const filters = new Map();
  const number = new Intl.NumberFormat("en", {maximumFractionDigits: 2});
  const percent = new Intl.NumberFormat("en", {style:"percent", minimumFractionDigits: 1, maximumFractionDigits: 1});
  const display = (value, metric) => value === null ? "—" : (metric === "margin" ? percent : number).format(value);
  function notice(message, error = false) {
    el("notice").textContent = message;
    el("notice").classList.toggle("error", error);
  }
  for (const key of filterKeys) {
    const label = make("label", columns.find(([field]) => field === key)[1]);
    const select = make("select");
    select.onchange = () => { page = 0; render(); };
    filters.set(key, select);
    label.append(select);
    el("filters").append(label);
  }
  function loadFilters() {
    for (const [key, select] of filters) {
      const options = [...new Set(orders.map(row => row[key]))].sort((a,b) => a.localeCompare(b));
      select.replaceChildren(new Option("All", ""), ...options.map(value => new Option(value, value)));
    }
    const years = [...filters.get("year").options].slice(1).map(option => option.value);
    const period = years.length === 1 ? years[0] : years[0] + "–" + years.at(-1);
    el("source").textContent = source + " · " + period + " · " + number.format(orders.length) + " order lines";
  }
  const filtered = () => orders.filter(row => [...filters].every(([key, select]) => !select.value || row[key] === select.value));
  function search(rows) {
    const query = el("search").value.trim().toLowerCase();
    return rows.filter(row => !query || row.id.toLowerCase().includes(query) || row.product.toLowerCase().includes(query));
  }
  function bars(target, entries, metric) {
    const values = entries.map(([, sum]) => score(sum, metric) ?? 0);
    const min = Math.min(0, ...values), max = Math.max(0, ...values), span = max - min || 1;
    target.replaceChildren(...entries.map(([label, sum], index) => {
      const item = make("div"), caption = make("div"), track = make("div"), mark = make("div");
      caption.className = "bar-label";
      caption.append(make("span", label), make("strong", display(score(sum,metric), metric)));
      track.className = "track";
      track.setAttribute("aria-hidden","true");
      mark.className = values[index] < 0 ? "mark loss" : "mark";
      mark.style.left = ((Math.min(0,values[index]) - min) / span * 100) + "%";
      mark.style.width = (Math.abs(values[index]) / span * 100) + "%";
      track.append(mark);
      if (min < 0 && max > 0) {
        const axis = make("div");
        axis.className = "axis";
        axis.style.left = (-min / span * 100) + "%";
        track.append(axis);
      }
      item.append(caption,track);
      return item;
    }));
    if (!entries.length) target.textContent = "No matching order lines.";
  }
  function render() {
    const rows = filtered(), total = rows.reduce(add,empty());
    const metrics = [["sales","Sales"],["profit","Profit"],["margin","Profit margin"],["units","Units ordered"]];
    el("metrics").replaceChildren(...metrics.map(([key,label]) => {
      const card = make("div",label);
      card.className = "metric";
      card.append(make("strong",display(score(total,key),key)));
      return card;
    }));
    const metric = el("measure").value;
    const period = filters.get("year").value ? "quarter" : "year";
    el("trend-title").textContent = period === "year" ? "Annual trend" : "Quarterly trend";
    bars(el("trend"),grouped(rows,period).sort(([a],[b])=>a.localeCompare(b)),metric);
    const breakdown = grouped(rows,el("group").value)
      .sort((a,b)=>(score(b[1],metric) ?? -Infinity) - (score(a[1],metric) ?? -Infinity) || a[0].localeCompare(b[0]));
    bars(el("breakdown"),breakdown,metric);
    const matches = search(rows), first = page * pageSize;
    el("order-rows").replaceChildren(...matches.slice(first,first+pageSize).map(order => {
      const row = make("tr");
      row.append(...["id","year","product","division","units","sales","profit"]
        .map(key=>make("td",typeof order[key] === "number" ? number.format(order[key]) : order[key])));
      return row;
    }));
    el("page-label").textContent = matches.length ? (first + 1) + "–" + Math.min(first + pageSize,matches.length) + " of " + number.format(matches.length) : "No matching order lines";
    el("prev").disabled = page === 0;
    el("next").disabled = first + pageSize >= matches.length;
    el("export").disabled = !rows.length;
    el("export-orders").disabled = !matches.length;
  }
  function download(name, records) {
    const url = URL.createObjectURL(new Blob(["\uFEFF",csvText(records)],{type:"text/csv;charset=utf-8"}));
    const link = Object.assign(make("a"),{href:url,download:name});
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  el("export").onclick = () => {
    const group = el("group").value;
    const report = grouped(filtered(),group).map(([name,total])=>[name,total.lines,total.units,
      Number(total.sales.toFixed(2)),Number(total.profit.toFixed(2)),score(total,"margin")]);
    download("sales-summary.csv",[[columns.find(([key])=>key===group)[1],"Order lines","Units","Sales","Profit","Profit margin (decimal)"],...report]);
  };
  el("export-orders").onclick = () => download("sales-order-lines.csv",[columns.map(([,label])=>label),
    ...search(filtered()).map(row=>columns.map(([key])=>row[key]))]);
  const viewButtons = [...document.querySelectorAll("[data-view]")];
  for (const button of viewButtons) button.onclick = () => {
    for (const item of viewButtons) {
      const active = button === item;
      item.setAttribute("aria-pressed",active);
      el(item.dataset.view).hidden = !active;
    }
    el("filters").hidden = button.dataset.view === "data";
  };
  el("search").oninput = () => { page = 0; render(); };
  el("measure").onchange = el("group").onchange = render;
  el("prev").onclick = () => { page--; render(); };
  el("next").onclick = () => { page++; render(); };
  el("import").onclick = () => el("file").click();
  el("file").onchange = async () => {
    const file = el("file").files[0];
    if (!file) return;
    try {
      const replacement = parseCsv(await file.text());
      localStorage.setItem(storageKey,JSON.stringify({name:file.name,orders:replacement}));
      orders = replacement;
      source = file.name;
      resetView();
      notice("Imported " + number.format(orders.length) + " order lines.");
    } catch (error) { notice("Import failed. " + error.message,true); }
    finally { el("file").value = ""; }
  };
  el("restore").onclick = () => {
    if (orders === original || !window.confirm("Replace the imported data in this browser with the original sales data?")) return;
    try {
      localStorage.removeItem(storageKey);
      orders = original;
      source = "Original sales workbook";
      resetView();
      notice("Original sales data restored.");
    } catch (error) { notice("Restore failed. " + error.message,true); }
  };
  function resetView() {
    page = 0;
    el("search").value = "";
    loadFilters();
    render();
  }
  resetView();
  mountSalesChat(question => salesAnswer(question, filtered(), orders, display));
}
