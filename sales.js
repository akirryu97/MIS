"use strict";

const columns = [
  ["id", "Order ID"], ["year", "Year"], ["quarter", "Quarter"], ["category", "Product Category"],
  ["subcategory", "Product Sub-Category"], ["product", "Product Name"], ["division", "Division"],
  ["district", "District"], ["segment", "Customer Segment"], ["ship", "Ship Mode"],
  ["units", "Order Quantity"], ["sales", "Sales"], ["profit", "Profit"]
];
const filterKeys = ["year", "category", "division", "segment", "ship"];
const namedFields = ["year", "quarter", "category", "subcategory", "division", "district", "segment", "ship"];
const salesMeasures = [
  ["margin", /\b(?:profit )?margin\b/, "Profit margin"],
  ["profit", /\bprofits?\b|\bloss(?:es)?\b/, "Profit"],
  ["units", /\bunits?(?: ordered)?\b|\b(?:order )?quantit(?:y|ies)\b/, "Units ordered"],
  ["sales", /\bsales\b|\brevenue\b/, "Sales"]
];
const salesDimensions = [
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
const rankingPattern = /\b(?:top|bottom|highest|lowest|most|least|best|worst)(?: \d+)?\b/;
const normalizeQuestion = value => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function rankingGrouping(query) {
  const dimension = salesDimensions.find(([, pattern]) => pattern.test(query));
  return dimension ? "by " + dimension[2] : "";
}
function questionScopes(query, dataset) {
  const contains = value => {
    const phrase = normalizeQuestion(value);
    return phrase && (" " + query + " ").includes(" " + phrase + " ");
  };
  return new Map(namedFields.map(field => [
    field, field === "year"
      ? [...new Set(query.match(/\b(?:19|20)\d{2}\b/g) ?? [])]
      : [...new Set(dataset.map(row => row[field]))].filter(contains)
  ]).filter(([, values]) => values.length));
}

function resolveSalesQuestion(question, previous, dataset) {
  const query = normalizeQuestion(question);
  const grouping = query.match(/\b(?:by|per|for each) (?:the )?(sub categor(?:y|ies)|categor(?:y|ies)|divisions?|districts?|(?:customer )?segments?|ship(?:ping)? modes?|products?|quarters?|years?)\b/)?.[1];
  const rank = query.match(rankingPattern)?.[0] ?? "";
  const simpleExtreme = /^(?:(?:and |now )?(?:(?:what|which)(?: one)? (?:is|was|has|had) (?:the )?|the )?)?(lowest|least|worst|highest|most|best)(?: one)?$/;
  const extreme = query.match(simpleExtreme)?.[1];
  const geographyByYear = /\bdivisions?\b/.test(query) && /\bdistricts?\b/.test(query)
    && /\b(years?|annual|annually|yearly)\b/.test(query);
  const fresh = {
    measures: salesMeasures.filter(([, pattern]) => pattern.test(query)).map(([key]) => key),
    scopes: Object.fromEntries(questionScopes(query, dataset)),
    grouping: geographyByYear ? "by division district and year" : grouping ? "by " + grouping : rank ? rankingGrouping(query) : "",
    rank: extreme ? (/^(lowest|least|worst)$/.test(extreme) ? "bottom 1" : "top 1") : rank
  };
  const continuation = /^(?:what about|how about|and|now|instead|also|compare|same)\b/.test(query)
    || /\b(?:it|that|those|these|same|instead|this result)\b/.test(query)
    || (!fresh.measures.length && (Object.keys(fresh.scopes).length > 0 || !!fresh.grouping || !!fresh.rank))
    || salesMeasures.some(([, pattern]) => query.replace(pattern, "").trim() === "");
  const totalOnly = !!previous && !fresh.grouping && /\b(?:grand |overall |combined )?totals?\b/.test(query)
    && (!fresh.measures.length || continuation) && !fresh.rank;
  if (!fresh.measures.length && !Object.keys(fresh.scopes).length && !fresh.grouping && !fresh.rank && !totalOnly) {
    return {query: question, context: previous};
  }
  if (!previous || (!continuation && !totalOnly)) return {query: question, context: fresh};

  const newGroup = fresh.grouping;
  const context = {
    measures: fresh.measures.length ? fresh.measures : previous.measures,
    scopes: {...previous.scopes, ...fresh.scopes},
    grouping: totalOnly ? "" : newGroup || previous.grouping,
    rank: totalOnly || newGroup ? fresh.rank : fresh.rank || previous.rank
  };
  if (fresh.scopes.division && !fresh.scopes.district) delete context.scopes.district;
  if (fresh.scopes.district && !fresh.scopes.division) delete context.scopes.division;
  const comparingYears = /\b(?:compare|versus|vs)\b/.test(query) && fresh.scopes.year?.length;
  if (comparingYears) {
    context.scopes.year = [...new Set([...(previous.scopes.year ?? []), ...fresh.scopes.year])];
    context.grouping = "by year";
    context.rank = "";
  }
  const metricNames = context.measures.map(key => salesMeasures.find(([id]) => id === key)?.[2]).filter(Boolean);
  const resolved = [context.rank, ...metricNames, context.grouping, ...Object.values(context.scopes).flat()]
    .filter(Boolean).join(" ");
  return {query: resolved, context};
}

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

function explainSalesComparison(question, context, selected, dataset, format) {
  const prompt = normalizeQuestion(question);
  const dimension = salesDimensions.find(([, pattern]) => pattern.test(context?.grouping ?? ""));
  if (!dimension) return "Which result should I explain? Try asking for a comparison first, such as sales by product category in Kuching.";
  const [field, , dimensionLabel] = dimension;
  const metric = context.measures[0] ?? "sales";
  const metricLabel = salesMeasures.find(([key]) => key === metric)[2].toLowerCase();
  const constraints = Object.entries(context.scopes);
  const rows = selected.filter(row => constraints.every(([key, values]) => values.includes(row[key])));
  const entries = grouped(rows, field).map(([name, total]) => ({name, total, value: score(total, metric)}))
    .filter(entry => entry.value !== null);
  if (entries.length < 2) return "The current filters leave fewer than two " + dimensionLabel + " values to compare.";

  const named = questionScopes(prompt, dataset).get(field);
  const low = /\b(low|lower|lowest|least|bottom|worst)\b/.test(prompt + " " + context.rank);
  const ranked = entries.sort((a, b) => (low ? a.value - b.value : b.value - a.value) || a.name.localeCompare(b.name));
  const target = named?.length ? ranked.find(entry => named.includes(entry.name)) : ranked[0];
  if (!target) return "That " + dimensionLabel + " is outside the previous comparison or the current dashboard filters.";
  const peer = ranked.filter(entry => entry !== target)
    .sort((a, b) => Math.abs(a.value - target.value) - Math.abs(b.value - target.value))[0];
  const scope = Object.values(context.scopes).flat().join(", ");
  const area = scope ? " in " + scope : " under the current filters";
  const difference = Math.abs(target.value - peer.value);
  const relation = target.value === peer.value ? "tied with" :
    (metric === "margin" ? format(difference * 100) + " percentage points" : format(difference, metric)) +
    (target.value < peer.value ? " below" : " above");
  const summary = target.name + " had " + format(target.value, metric) + " in " + metricLabel + area +
    ", " + relation + " " + peer.name + " (" + format(peer.value, metric) + ").";
  const left = target.total, right = peer.total;
  let detail;
  if (metric === "sales" && left.units > 0 && right.units > 0) {
    detail = target.name + " sold " + format(left.units) + " units at an average of " + format(left.sales / left.units) +
      " in recorded sales per unit. " + peer.name + " sold " + format(right.units) + " units at " +
      format(right.sales / right.units) + " per unit.";
    if (target.value < peer.value && left.units >= right.units) {
      detail += " Lower sales per unit outweighed " + (left.units > right.units ? "the higher unit volume." : "the equal unit volume.");
    }
  } else if (metric === "profit" || metric === "margin") {
    detail = target.name + " recorded " + format(left.sales) + " in sales and " + format(left.profit) +
      " in profit. " + peer.name + " recorded " + format(right.sales) + " in sales and " + format(right.profit) + " in profit.";
  } else {
    detail = target.name + " had " + format(left.lines) + " order lines, compared with " +
      format(right.lines) + " for " + peer.name + ".";
  }
  return summary + "\n\n" + detail + "\n\nThe order records show the difference, but they don’t establish its business cause.";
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

function salesByDivisionDistrictYear(orders, heading, metric, metricLabel, format) {
  const years = [...new Set(orders.map(order => order.year))].sort();
  const divisions = new Map();
  const grandTotal = new Map();
  function accumulate(buckets, order) {
    for (const key of [order.year, "Total"]) {
      if (!buckets.has(key)) buckets.set(key, empty());
      add(buckets.get(key), order);
    }
  }
  for (const order of orders) {
    if (!divisions.has(order.division)) divisions.set(order.division, {totals: new Map(), districts: new Map()});
    const division = divisions.get(order.division);
    if (!division.districts.has(order.district)) division.districts.set(order.district, new Map());
    accumulate(division.districts.get(order.district), order);
    accumulate(division.totals, order);
    accumulate(grandTotal, order);
  }
  const tableRow = (label, buckets, subtotal = false) => ({
    label,
    subtotal,
    values: [...years, "Total"].map(period => format(score(buckets.get(period) ?? empty(), metric), metric))
  });
  const rows = [];
  const alphabetical = ([a], [b]) => a.localeCompare(b);
  for (const [name, division] of [...divisions].sort(alphabetical)) {
    rows.push(tableRow(name + " subtotal", division.totals, true));
    for (const [district, totals] of [...division.districts].sort(alphabetical)) {
      rows.push(tableRow(district, totals));
    }
  }
  rows.push(tableRow("Grand total", grandTotal, true));
  return {heading: heading.trim(), caption: metricLabel + " by division, district and year", years, rows};
}

function salesAnswer(question, selected, dataset, format) {
  const query = normalizeQuestion(question);
  const measures = salesMeasures;
  const requested = measures.filter(([, pattern]) => pattern.test(query));
  const dimension = salesDimensions.find(([, pattern]) => pattern.test(query));
  const summary = /\b(summary|overview|performance)\b/.test(query);
  if (!dimension && !requested.length && !summary && !/\borders?\b/.test(query)) {
    return "Ask about sales, profit, margin, units, or orders. Try “Top 3 categories by profit” or “2023 Technology sales.”";
  }
  // Match requested values against the full current dataset so an excluded
  // category or year can return an empty result under the dashboard filters.
  const constraints = [...questionScopes(query, dataset)];
  const scoped = selected.filter(row => constraints.every(([field, values]) => values.includes(row[field])));
  if (!scoped.length) return "No matching order lines under the current dashboard filters.";
  const scope = constraints.flatMap(([, values]) => values).join(", ");
  const heading = format(scoped.length) + " matching order lines" + (scope ? " · " + scope : "") + "\n";
  if (/\bdivisions?\b/.test(query) && /\bdistricts?\b/.test(query) && /\b(years?|annual|annually|yearly)\b/.test(query)) {
    const [metric, , metricLabel] = requested[0] ?? measures[3];
    return salesByDivisionDistrictYear(scoped, heading, metric, metricLabel, format);
  }
  const ranking = /\b(top|most|highest|leading|best|lowest|least|bottom|worst|breakdown)\b/.test(query);
  if (dimension && (ranking || /\bby\b/.test(query))) {
    const [field, , label] = dimension;
    const [metric, , metricLabel] = requested[0] ?? measures[3];
    const ascending = /\b(lowest|least|bottom|worst)\b/.test(query);
    const calendarOrder = !ranking && (field === "year" || field === "quarter");
    const entries = grouped(scoped, field).map(([name, total]) => [name, score(total, metric)])
      .filter(([, value]) => value !== null)
      .sort((a, b) => calendarOrder ? a[0].localeCompare(b[0]) :
        (ascending ? a[1] - b[1] : b[1] - a[1]) || a[0].localeCompare(b[0]));
    const limit = calendarOrder ? entries.length : Math.min(10, Math.max(1, Number(query.match(/\b(?:top|bottom) (\d+)\b/)?.[1] ?? 5)));
    return heading + metricLabel + " by " + label + "\n" + (entries.slice(0, limit)
      .map(([name, value]) => name + " · " + format(value, metric)).join("\n") || "No values available.");
  }
  const total = scoped.reduce(add, empty());
  const metrics = summary ? measures : requested;
  const lines = metrics.map(([metric, , label]) => label + " · " + format(score(total, metric), metric));
  if (summary || !lines.length) lines.push("Distinct order IDs · " + format(new Set(scoped.map(row => row.id)).size));
  return heading + lines.join("\n");
}

function nameRequest(question) {
  const text = question.trim();
  const introduction = text.match(/^(?:please\s+)?(?:remember that\s+)?(?:my (?:preferred |full )?name\s+is|call me|remember (?:my name|me) as)\s*[:=]?\s*(.*)$/iu)
    ?? text.match(/^(?:I am|I['’]m)\s+([\p{Lu}][\p{L}\p{M}.'’\-]*(?:\s+[\p{Lu}][\p{L}\p{M}.'’\-]*){0,5})[.!]?$/u);
  if (introduction) {
    const name = introduction[1].replace(/[.!?]+$/, "").trim();
    const validName = /^[\p{L}\p{M}][\p{L}\p{M} .'’\-]{0,79}$/u.test(name)
      && name.split(/\s+/).length <= 8 && !/\b(?:and (?:tell|show|give)|please|what|why)\b/i.test(name);
    return validName ? {action: "save", name} : {action: "help"};
  }
  const normalized = normalizeQuestion(text);
  if (/\b(?:forget|remove|delete|erase|clear)\b.*\bmy (?:preferred |full )?name\b/.test(normalized)) {
    return {action: "forget"};
  }
  if (/\bmy (?:preferred |full )?name\b|\bwhat (?:do|should) you call me\b/.test(normalized)) {
    return {action: "read"};
  }
  return null;
}

function mountSalesChat(answer, salesPeriod) {
  const historyUrl = "https://mis-chat-question-submissions.linedcart512.chatgpt.site/public-questions";
  const widget = document.createElement("aside");
  widget.className = "mis-chat";
  widget.setAttribute("aria-label", "Data assistant");
  widget.innerHTML = `
    <style>
      .mis-chat{position:fixed;right:16px;bottom:16px;z-index:20;max-width:calc(100vw - 32px);padding-bottom:env(safe-area-inset-bottom,0px)}
      .mis-chat-launch{display:flex;align-items:center;gap:8px;margin-left:auto;background:#126353;color:white;border-color:#126353;border-radius:999px;padding:11px 17px;box-shadow:0 4px 18px #13233b35}
      .mis-chat-launch::before{content:"";width:13px;height:10px;border:2px solid currentColor;border-radius:5px 5px 5px 1px}
      .mis-chat-panel{display:flex;flex-direction:column;width:min(390px,calc(100vw - 32px));max-height:calc(100dvh - 92px - env(safe-area-inset-bottom,0px));margin-bottom:10px;background:white;border:1px solid #b7c4d3;border-radius:16px;box-shadow:0 10px 32px #13233b35;overflow:hidden}
      .mis-chat-head,.mis-chat-form{display:flex;align-items:center;gap:8px;padding:10px 12px}
      .mis-chat-head{justify-content:space-between;flex:none;padding:15px 16px;background:#13233b;color:white}
      .mis-chat-head strong{display:block;font-size:1.08rem}
      .mis-chat-period{display:block;margin-top:3px;color:#c7d8e5;font-size:.84rem}
      .mis-chat-head button{min-width:42px;min-height:42px;padding:0;background:transparent;color:white;border-color:#63788d;font-size:1.45rem}
      .mis-chat-tabs{display:flex;flex:none;gap:7px;padding:10px 12px;border-bottom:1px solid #d9e2ec}
      .mis-chat-tabs [aria-selected=true]{background:#126353;color:white;border-color:#126353}
      .mis-chat-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 12px 0}
      .mis-chat-toolbar button{font-size:.83rem;padding:4px 8px}
      .mis-chat-toolbar a{font-size:.83rem;font-weight:600;color:#126353}
      .mis-chat-view{min-height:0;overflow:auto}
      .mis-chat-history{background:#f0f4f8;padding:12px}
      .mis-chat-history-top{display:flex;justify-content:flex-end;margin-bottom:10px}
      .mis-chat-history a{color:#125b4d;font-size:.85rem;font-weight:600}
      .mis-chat-history p{margin:0;color:#405269;font-size:.875rem}
      .mis-chat-history ol{display:grid;gap:8px;list-style:none;margin:0;padding:0}
      .mis-chat-history li{display:grid;gap:4px;padding:10px 12px;background:white;border:1px solid #d9e2ec;border-radius:10px;overflow-wrap:anywhere;white-space:pre-wrap}
      .mis-chat-history time{font-size:.76rem;color:#526479}
      .mis-chat-log{max-height:min(310px,40vh);overflow:auto;padding:12px;display:grid;gap:8px}
      .mis-chat-message{background:#edf3f8;border-radius:8px;padding:8px 10px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:#172039}
      .mis-chat-message[data-user]{background:#ddf0eb;margin-left:14%;font-weight:600}
      .mis-chat-table{overflow:auto;max-width:100%;margin-top:6px;border:1px solid #d9e2ec;border-radius:6px}
      .mis-chat-table table{width:max-content;font-size:.85rem;background:white}
      .mis-chat-table caption{text-align:left;padding:8px;font-weight:600}
      .mis-chat-table th,.mis-chat-table td{padding:6px 8px;white-space:nowrap}
      .mis-chat-table th:first-child{position:sticky;left:0;background:white;text-align:left}
      .mis-chat-table td{text-align:right;font-variant-numeric:tabular-nums}
      .mis-chat-table tr[data-subtotal]>*{background:#e7f3ef;font-weight:700}
      .mis-chat-table tbody tr:not([data-subtotal]) th{padding-left:16px;font-weight:400}
      .mis-chat-log{grid-template-columns:minmax(0,1fr)}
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
      <div class="mis-chat-head">
        <div><strong id="mis-chat-title">Data assistant</strong><span class="mis-chat-period">Retail sales</span></div>
        <button type="button" data-close aria-label="Close data assistant">×</button>
      </div>
      <div class="mis-chat-tabs" role="tablist" aria-label="Data assistant views">
        <button type="button" role="tab" id="mis-chat-tab" aria-controls="mis-chat-view" aria-selected="true">Chat</button>
        <button type="button" role="tab" id="mis-history-tab" aria-controls="mis-history-view" aria-selected="false" tabindex="-1">Chat History</button>
      </div>
      <section id="mis-chat-view" class="mis-chat-view" role="tabpanel" aria-labelledby="mis-chat-tab">
        <div class="mis-chat-toolbar"><a data-api-settings target="_blank" rel="noopener">API settings</a><button type="button" data-new-chat>Clear chat</button></div>
        <p class="mis-chat-notice">Sales questions are public. The configured AI provider may explain results from the original dataset. Imported data stays in this browser.</p>
        <details class="mis-chat-questions">
          <summary>Suggested questions</summary>
          <div class="mis-chat-prompts"></div>
        </details>
        <div class="mis-chat-log" role="log" aria-label="Conversation"></div>
        <form class="mis-chat-form"><input aria-label="Ask about sales" placeholder="Ask about sales…" maxlength="250" required><button class="primary" type="submit">Send</button></form>
        <p class="mis-chat-status" role="status" hidden></p>
      </section>
      <section id="mis-history-view" class="mis-chat-view mis-chat-history" role="tabpanel" aria-labelledby="mis-history-tab" tabindex="0" hidden>
        <div class="mis-chat-history-top"><a data-history-download>Download CSV</a></div>
        <p role="status"></p>
        <ol aria-label="Recent public questions"></ol>
      </section>
    </section>
    <button type="button" class="mis-chat-launch" aria-controls="mis-chat-panel" aria-expanded="false">Ask your data</button>`;
  const panel = widget.querySelector(".mis-chat-panel");
  const launcher = widget.querySelector(".mis-chat-launch");
  const input = widget.querySelector("input");
  const log = widget.querySelector("[role=log]");
  const questions = widget.querySelector(".mis-chat-questions");
  const prompts = widget.querySelector(".mis-chat-prompts");
  const questionsButton = document.createElement("button");
  const chatPanel = widget.querySelector("#mis-chat-view");
  const historyPanel = widget.querySelector("#mis-history-view");
  const chatTab = widget.querySelector("#mis-chat-tab");
  const historyTab = widget.querySelector("#mis-history-tab");
  const periodLabel = widget.querySelector(".mis-chat-period");
  widget.querySelector("[data-api-settings]").href = new URL("/api-settings", historyUrl).href;
  const dateFormat = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "medium"});
  const conversationKey = "mis-sales-conversation-v1";
  const nameKey = "mis-sales-remembered-name-v1";
  const greeting = "Ask about sales, then follow up with something like “What about 2023?”";
  let rememberedName = "";
  let transcript = [];
  let context = null;
  let pendingAnswer;
  try {
    const saved = JSON.parse(localStorage.getItem(conversationKey));
    if (Array.isArray(saved?.transcript)) {
      transcript = saved.transcript.slice(-12);
      context = saved.context;
      if (context?.rank && !context.grouping) {
        const comparison = [...transcript].reverse().map(turn => normalizeQuestion(turn.question))
          .find(query => query.match(rankingPattern)?.[0] === context.rank && rankingGrouping(query));
        if (comparison) context.grouping = rankingGrouping(comparison);
      }
    }
  } catch {}
  try { rememberedName = localStorage.getItem(nameKey) ?? ""; } catch {}
  function saveConversation() {
    try { localStorage.setItem(conversationKey, JSON.stringify({transcript, context})); } catch {}
  }
  widget.querySelector("[data-history-download]").href = historyUrl + ".csv";
  const historyStatus = historyPanel.querySelector('[role="status"]');
  const historyList = historyPanel.querySelector("ol");
  questionsButton.type = "button";
  questionsButton.textContent = "Chat questions";
  questionsButton.setAttribute("aria-controls", panel.id);
  let returnFocus = launcher;
  let historyRequest;
  const publishStatus = widget.querySelector(".mis-chat-status");
  function message(content, fromUser = false) {
    const item = document.createElement(typeof content === "string" ? "p" : "div");
    item.className = "mis-chat-message";
    if (fromUser) item.dataset.user = "";
    if (typeof content === "string") item.textContent = content;
    else appendSalesTable(item, content);
    log.append(item);
    if (typeof content === "string") log.scrollTop = log.scrollHeight;
    else log.scrollTop += item.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }
  function appendSalesTable(item, report) {
    item.textContent = report.explanation ? report.explanation + "\n\n" + report.heading : report.heading;
    const scroll = document.createElement("div");
    scroll.className = "mis-chat-table";
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", report.caption + ", scroll for all years");
    const table = document.createElement("table");
    table.createCaption().textContent = report.caption;
    const header = table.createTHead().insertRow();
    for (const label of ["Division or district", ...report.years, "Total"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      header.append(cell);
    }
    const body = table.createTBody();
    for (const {label, subtotal, values} of report.rows) {
      const row = body.insertRow();
      if (subtotal) row.dataset.subtotal = "";
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = label;
      row.append(name);
      for (const value of values) row.insertCell().textContent = value;
    }
    scroll.append(table);
    item.append(scroll);
  }
  function setOpen(open, view = "chat", opener = launcher) {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    if (open) {
      returnFocus = opener;
      const period = salesPeriod();
      periodLabel.textContent = period ? "Retail sales · " + period : "Retail sales";
      setView(view);
      (view === "history" ? historyTab : input).focus();
      log.scrollTop = log.scrollHeight;
    } else {
      historyRequest?.abort();
      returnFocus.focus();
    }
  }
  launcher.onclick = () => setOpen(panel.hidden);
  questionsButton.onclick = () => setOpen(true, "history", questionsButton);
  function setView(view) {
    const showHistory = view === "history";
    chatPanel.hidden = showHistory;
    historyPanel.hidden = !showHistory;
    chatTab.setAttribute("aria-selected", String(!showHistory));
    historyTab.setAttribute("aria-selected", String(showHistory));
    chatTab.tabIndex = showHistory ? -1 : 0;
    historyTab.tabIndex = showHistory ? 0 : -1;
    if (showHistory) refreshHistory();
    else historyRequest?.abort();
  }
  chatTab.onclick = () => setView("chat");
  historyTab.onclick = () => setView("history");
  widget.querySelector('[role="tablist"]').addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? chatTab : event.key === "End" ? historyTab :
      event.target === chatTab ? historyTab : chatTab;
    next.click();
    next.focus();
  });
  async function refreshHistory() {
    historyRequest?.abort();
    const request = new AbortController();
    historyRequest = request;
    historyStatus.textContent = "Loading public questions…";
    historyList.replaceChildren();
    try {
      const response = await fetch(historyUrl, {signal: request.signal});
      if (!response.ok) throw new Error();
      const { questions: entries } = await response.json();
      if (request.signal.aborted) return;
      historyStatus.textContent = entries.length ? "" : "No public questions yet.";
      for (const entry of entries) {
        const item = document.createElement("li");
        const askedAt = new Date(entry.created_at.replace(" ", "T") + "Z");
        if (Number.isFinite(askedAt.getTime())) {
          const time = document.createElement("time");
          time.dateTime = askedAt.toISOString();
          time.textContent = dateFormat.format(askedAt);
          item.append(time);
        }
        const question = document.createElement("span");
        question.textContent = entry.question;
        item.append(question);
        historyList.append(item);
      }
    } catch {
      if (!request.signal.aborted) historyStatus.textContent = "Public history is unavailable. Select Chat History to retry.";
    }
  }
  widget.querySelector("[data-close]").onclick = () => setOpen(false);
  widget.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) setOpen(false);
  });
  async function ask(question) {
    if (!question || pendingAnswer) return;
    const profile = nameRequest(question);
    message(question, true);
    const request = new AbortController();
    pendingAnswer = request;
    let result = profile ? {reply: answerNameRequest(profile), context} : answer(question, context);
    if (!profile && result.useDeepSeek) {
      const thinking = document.createElement("p");
      thinking.className = "mis-chat-message";
      thinking.textContent = "The AI provider is reviewing your question…";
      log.append(thinking);
      log.scrollTop = log.scrollHeight;
      try {
        const evidence = result.hasEvidence ? salesEvidence(result.reply) : "";
        const response = await fetch(new URL("/interpret-sales", historyUrl), {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(9500)]),
          body: JSON.stringify({question, context: result.deepSeekContext, evidence})
        });
        if (response.ok) {
          const {query, explanation, provider} = await response.json();
          if (evidence && typeof explanation === "string" && explanation.trim()) {
            const analysis = (typeof provider === "string" ? provider : "AI") + " analysis\n" + explanation.trim();
            result.reply = typeof result.reply === "string"
              ? analysis + "\n\nDashboard figures\n" + result.reply
              : {...result.reply, explanation: analysis};
          } else if (!evidence && typeof query === "string" && query.trim()) {
            result = answer(query, context);
          }
        }
      } catch {
        // The local answer remains available if the model cannot respond.
      } finally {
        thinking.remove();
      }
    }
    if (request.signal.aborted) return;
    pendingAnswer = null;
    context = result.context;
    message(result.reply);
    transcript = [...transcript, {question, reply: result.reply}].slice(-12);
    saveConversation();
    if (!profile) recordQuestion(question);
  }
  function answerNameRequest(request) {
    if (request.action === "save") {
      rememberedName = request.name;
      try {
        localStorage.setItem(nameKey, rememberedName);
        return "I’ll remember your name, " + rememberedName + ", in this browser even after you clear the chat.";
      } catch {
        return "I’ll call you " + rememberedName + ". Browser storage is unavailable, so I can remember it only while this page is open.";
      }
    }
    if (request.action === "forget") {
      rememberedName = "";
      try { localStorage.removeItem(nameKey); }
      catch { return "Your name is cleared for this page. Browser storage could not be updated."; }
      return "I’ve removed your saved name from this browser.";
    }
    if (request.action === "read" && rememberedName) return "Your name is " + rememberedName + ".";
    return "Tell me what to call you by typing “My name is …”.";
  }
  widget.querySelector("[data-new-chat]").onclick = () => {
    pendingAnswer?.abort();
    pendingAnswer = null;
    transcript = [];
    context = null;
    log.replaceChildren();
    publishStatus.hidden = true;
    publishStatus.textContent = "";
    input.value = "";
    message(greeting);
    saveConversation();
    input.focus();
  };
  widget.querySelector("form").onsubmit = event => {
    event.preventDefault();
    if (pendingAnswer) return;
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
      if (!panel.hidden && !historyPanel.hidden) refreshHistory();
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
  message(greeting);
  for (const turn of transcript) {
    message(turn.question, true);
    message(turn.reply);
  }
  document.body.append(widget);
  document.querySelector('nav[aria-label="System views"]').append(questionsButton);
}

function salesEvidence(reply) {
  if (typeof reply === "string") return reply.slice(0, 1200);
  const lines = [reply.heading, reply.caption, ["Division or district", ...reply.years, "Total"].join(" | ")];
  const total = reply.rows.at(-1);
  if (total) lines.push([total.label, ...total.values].join(" | "));
  for (const row of reply.rows.slice(0, -1)) {
    const line = [row.label, ...row.values].join(" | ");
    if ([...lines, line].join("\n").length > 1200) break;
    lines.push(line);
  }
  return lines.join("\n").slice(0, 1200);
}

if (typeof module !== "undefined") module.exports = { parseCsv, csvText, grouped, add, empty, score, salesAnswer, resolveSalesQuestion, nameRequest, explainSalesComparison };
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
  mountSalesChat((question, previous) => {
    const explain = /^(?:and )?why\b|^(?:explain|what explains)\b/i.test(question.trim());
    const resolved = explain ? {context: previous} : resolveSalesQuestion(question, previous, orders);
    const rows = filtered();
    const reply = explain ? explainSalesComparison(question, previous, rows, orders, display)
      : salesAnswer(resolved.query, rows, orders, display);
    const hasEvidence = typeof reply !== "string" || /^(?:[\d,]+ matching order lines|.+ had .+ in )/.test(reply);
    const scopes = previous ? Object.entries(previous.scopes).flatMap(([key, values]) => {
      const available = new Set(original.map(order => order[key]));
      return values.filter(value => available.has(value));
    }) : [];
    return {
      reply,
      context: resolved.context,
      hasEvidence,
      useDeepSeek: orders === original,
      deepSeekContext: previous
        ? [...previous.measures, previous.grouping, previous.rank, ...scopes].filter(Boolean).join(" ").slice(0, 400)
        : ""
    };
  }, () => {
    const years = filters.get("year").options;
    if (years.length < 2) return "";
    const first = years[1].value;
    const last = years[years.length - 1].value;
    return first === last ? first : first + "–" + last;
  });
}
