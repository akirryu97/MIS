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
if (typeof module !== "undefined") module.exports = { parseCsv, csvText, grouped, add, empty, score };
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
}
