// SPDX-License-Identifier: CC0-1.0
// ---- Sigma renderer ----
const COLORS = {
    edgeBase: "rgba(20,25,35,0.15)",         // near-invisible base (canvas gradient dominates)
    edgeBaseBright: "rgba(30,40,55,0.2)",    // base when highlighted
    edgeDimmed: "rgba(13,17,23,0.1)",
};

function esc(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }

const SigmaClass = (typeof Sigma !== "undefined" && (Sigma.default || Sigma.Sigma || Sigma)) || window.Sigma;
const sigmaContainer = document.getElementById("sigma-container");

let hoveredNode = null;
let selectedNode = null;
let searchQuery = "";
let summaryMode = false;

// Sidebar filter state
let filterKind = "";      // "" = all
let filterConn = "";      // "" = all

let _hlCache = null;
let _hlCacheKey = "";

function getHighlightedNodes() {
    const key = searchQuery + "|" + selectedNode + "|" + summaryMode + "|" + filterKind + "|" + filterConn;
    if (_hlCacheKey === key) return _hlCache;
    _hlCacheKey = key;

    const hasSearch = searchQuery.length > 0;
    const hasSelected = selectedNode !== null;
    const hasFilter = filterKind !== "" || filterConn !== "";
    if (!hasSearch && !hasSelected && !hasFilter) { _hlCache = null; return null; }

    const hl = new Set();
    if (hasSelected) {
        hl.add(selectedNode);
        graph.forEachNeighbor(selectedNode, nb => hl.add(nb));
    }
    if (hasSearch || hasFilter) {
        graph.forEachNode((id, attr) => {
            if (attr.isMeta) return;
            let match = true;
            if (hasSearch) {
                match = attr.fullLabel.toLowerCase().includes(searchQuery) ||
                        attr.mangled.toLowerCase().includes(searchQuery);
            }
            if (match && filterKind) {
                match = attr.symKind === filterKind;
            }
            if (match && filterConn) {
                match = attr.connClass === filterConn;
            }
            if (match) hl.add(id);
        });
    }
    _hlCache = hl.size > 0 ? hl : null;
    return _hlCache;
}

const renderer = new SigmaClass(graph, sigmaContainer, {
    renderEdgeLabels: false,
    enableEdgeEvents: false,
    labelSize: 12,
    labelColor: { color: "#94a3b8" },
    labelFont: "'SF Mono', 'Fira Code', monospace",
    labelWeight: "400",
    stagePadding: 40,
    labelRenderedSizeThreshold: 8,
    labelDensity: 0.5,
    labelGridCellSize: 120,
    nodeReducer: (node, data) => {
        const res = { ...data };
        const attr = graph.getNodeAttributes(node);

        if (summaryMode && !attr.isMeta) { res.hidden = true; return res; }
        if (!summaryMode && attr.isMeta) { res.hidden = true; return res; }
        res.hidden = false;

        if (hoveredNode === node) {
            res.label = attr.fullLabel;
            res.zIndex = 10;
            res.highlighted = true;
        }

        const highlighted = getHighlightedNodes();
        if (highlighted) {
            if (highlighted.has(node)) {
                res.color = attr.origColor;
                res.size = attr.origSize * 1.3;
                res.zIndex = 5;
            } else {
                res.color = dimColor(attr.origColor);
                res.size = attr.origSize * 0.6;
                res.label = "";
            }
        }
        return res;
    },
    edgeReducer: (edge, data) => {
        // All edges are rendered by the canvas overlay (overlay.js),
        // so hide them from Sigma's WebGL edge renderer.
        return { ...data, hidden: true };
    },
});

// ---- Graph search ----
const searchInput = document.getElementById("search");
searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.toLowerCase();
    _hlCacheKey = "";
    renderer.refresh();
});

// ---- Node interaction ----
renderer.on("clickNode", ({ node }) => { selectNode(node); });
renderer.on("clickStage", () => {
    if (_suppressClickStage) { _suppressClickStage = false; return; }
    selectedNode = null;
    hideDetailPanel();
    clearSidebarActive();
    renderer.refresh();
});
renderer.on("enterNode", ({ node }) => {
    hoveredNode = node;
    sigmaContainer.style.cursor = "pointer";
    renderer.refresh();
});
renderer.on("leaveNode", () => {
    hoveredNode = null;
    sigmaContainer.style.cursor = "default";
    renderer.refresh();
});

// ---- Navigation history ----
const navHistory = [];
let navIndex = -1;
let navigatingHistory = false;

function selectNode(nodeId) {
    if (!navigatingHistory) {
        // Truncate forward history and push new entry
        navHistory.length = navIndex + 1;
        navHistory.push(nodeId);
        navIndex = navHistory.length - 1;
    }
    navigatingHistory = false;

    // Switch to full view if selecting a non-meta node while in summary mode
    if (summaryMode && !graph.getNodeAttribute(nodeId, "isMeta")) {
        setSummaryMode(false);
    }

    selectedNode = nodeId;
    showDetailPanel(nodeId);
    highlightSidebarNode(nodeId);
    updateBacktrace();
    renderer.refresh();
}

function historyBack() {
    if (navIndex > 0) {
        navIndex--;
        navigatingHistory = true;
        selectNode(navHistory[navIndex]);
    }
}

function historyForward() {
    if (navIndex < navHistory.length - 1) {
        navIndex++;
        navigatingHistory = true;
        selectNode(navHistory[navIndex]);
    }
}

function historyClear() {
    navHistory.length = 0;
    navIndex = -1;
    updateBacktrace();
    renderer.refresh();
}

// ---- Detail panel ----
function showDetailPanel(nodeId) {
    const panel = document.getElementById("detail-panel");
    const title = document.getElementById("detail-title");
    const content = document.getElementById("detail-content");
    const attr = graph.getNodeAttributes(nodeId);

    panel.classList.remove("hidden");
    title.textContent = attr.fullLabel;

    if (attr.isMeta) {
        const ids = crateNodes[attr.crate] || [];
        content.innerHTML = `
            <div class="detail-section">
                <h3>Crate Summary</h3>
                <div class="detail-row"><span class="detail-key">Crate</span><span class="detail-val">${esc(attr.crate)}</span></div>
                <div class="detail-row"><span class="detail-key">Symbols</span><span class="detail-val">${ids.length}</span></div>
            </div>
            <div class="detail-section">
                <h3>Symbols</h3>
                <div class="node-list">
                    ${ids.slice(0, 50).map(id => {
                        const a = graph.getNodeAttributes(id);
                        return `<div class="node-list-item" data-node="${esc(id)}">${esc(a.fullLabel)}</div>`;
                    }).join("")}
                    ${ids.length > 50 ? `<div style="font-size:11px;color:#475569;padding:4px 8px">...and ${ids.length - 50} more</div>` : ""}
                </div>
            </div>`;
        bindNodeListClicks(content);
        return;
    }

    const callers = [];
    const callees = [];
    graph.forEachInEdge(nodeId, (eid, eattr, src) => {
        if (!graph.getNodeAttribute(src, "isMeta"))
            callers.push({ id: src, label: graph.getNodeAttribute(src, "fullLabel") });
    });
    graph.forEachOutEdge(nodeId, (eid, eattr, src, tgt) => {
        if (!graph.getNodeAttribute(tgt, "isMeta"))
            callees.push({ id: tgt, label: graph.getNodeAttribute(tgt, "fullLabel") });
    });

    const ccLabel = CONN_LABELS[attr.connClass] || attr.connClass;
    const ccColor = CONN_COLORS[attr.connClass] || "#888";

    content.innerHTML = `
        <div class="detail-section">
            <h3>Metadata</h3>
            <div class="detail-row"><span class="detail-key">Kind</span><span class="detail-val">${esc(attr.symKind)}</span></div>
            <div class="detail-row"><span class="detail-key">Connectedness</span><span class="detail-val" style="color:${ccColor}">${esc(ccLabel)}</span></div>
            <div class="detail-row"><span class="detail-key">Address</span><span class="detail-val">0x${esc(attr.addr)}</span></div>
            <div class="detail-row"><span class="detail-key">Crate</span><span class="detail-val">${esc(attr.crate)}</span></div>
            <div class="detail-row"><span class="detail-key">Code size</span><span class="detail-val">${attr.codeSize} insns</span></div>
            <div class="detail-row"><span class="detail-key">Component</span><span class="detail-val">#${attr.component} (${attr.componentSize} nodes)</span></div>
        </div>
        <div class="detail-section">
            <h3>Connections</h3>
            <div class="detail-row"><span class="detail-key">In-degree</span><span class="detail-val">${attr.inDegree}</span></div>
            <div class="detail-row"><span class="detail-key">Out-degree</span><span class="detail-val">${attr.outDegree}</span></div>
            <div class="detail-row"><span class="detail-key">Total degree</span><span class="detail-val">${attr.degree}</span></div>
        </div>
        <div class="detail-section">
            <h3>Callers (${callers.length})</h3>
            <div class="node-list">
                ${callers.length ? callers.map(c =>
                    `<div class="node-list-item" data-node="${esc(c.id)}">${esc(c.label)}</div>`
                ).join("") : '<div style="font-size:12px;color:#475569">None</div>'}
            </div>
        </div>
        <div class="detail-section">
            <h3>Callees (${callees.length})</h3>
            <div class="node-list">
                ${callees.length ? callees.map(c =>
                    `<div class="node-list-item" data-node="${esc(c.id)}">${esc(c.label)}</div>`
                ).join("") : '<div style="font-size:12px;color:#475569">None</div>'}
            </div>
        </div>
    `;
    bindNodeListClicks(content);
}

function bindNodeListClicks(parentEl) {
    parentEl.querySelectorAll(".node-list-item").forEach(el => {
        el.addEventListener("click", () => { selectNode(el.dataset.node); });
    });
}

function hideDetailPanel() {
    document.getElementById("detail-panel").classList.add("hidden");
}

document.getElementById("close-detail").addEventListener("click", () => {
    selectedNode = null;
    hideDetailPanel();
    clearSidebarActive();
    renderer.refresh();
});

// ---- Menu bar ----
document.addEventListener("click", (e) => {
    document.querySelectorAll(".menu-item.open").forEach(mi => {
        if (!mi.contains(e.target)) mi.classList.remove("open");
    });
});

document.querySelectorAll(".menu-item > button").forEach(btn => {
    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = btn.parentElement;
        const wasOpen = item.classList.contains("open");
        document.querySelectorAll(".menu-item.open").forEach(mi => mi.classList.remove("open"));
        if (!wasOpen) item.classList.add("open");
    });
});

document.querySelectorAll(".menu-dropdown button[data-action]").forEach(btn => {
    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        handleMenuAction(btn.dataset.action);
        document.querySelectorAll(".menu-item.open").forEach(mi => mi.classList.remove("open"));
    });
});

let _suppressClickStage = false;

function handleMenuAction(action) {
    switch (action) {
        case "view-full": setSummaryMode(false); break;
        case "view-summary": setSummaryMode(true); break;
        case "view-reset":
            renderer.getCamera().animate({ ratio: 1, x: 0.5, y: 0.5 }, { duration: 300 });
            break;
        case "toggle-sidebar": toggleSidebar(); break;
        case "history-back": _suppressClickStage = true; historyBack(); break;
        case "history-forward": _suppressClickStage = true; historyForward(); break;
        case "history-clear": _suppressClickStage = true; historyClear(); break;
        case "help-keys": _suppressClickStage = true; showHelpKeys(); break;
        case "help-binary": _suppressClickStage = true; showHelpBinary(); break;
    }
}

// ---- Help modal ----
function showHelpModal(title, html) {
    document.getElementById("help-modal-title").textContent = title;
    document.getElementById("help-modal-content").innerHTML = html;
    document.getElementById("help-modal").classList.remove("hidden");
}

function hideHelpModal() {
    document.getElementById("help-modal").classList.add("hidden");
}

document.getElementById("close-help-modal").addEventListener("click", hideHelpModal);
document.getElementById("help-modal").addEventListener("click", function(e) {
    if (e.target === this) hideHelpModal();
});

function showHelpKeys() {
    showHelpModal("Keys", [
        '<h3>Nodes (by connectedness)</h3>',
        '<div class="help-row"><span class="help-dot" style="background:#6b7280"></span> Disconnected — no connections</div>',
        '<div class="help-row"><span class="help-dot" style="background:#42d68c"></span> Entry — called but calls nothing</div>',
        '<div class="help-row"><span class="help-dot" style="background:#f87171"></span> Terminal — calls others but not called</div>',
        '<div class="help-row"><span class="help-dot" style="background:#fb923c"></span> Data — data symbol (variable, constant)</div>',
        '<div class="help-row"><span class="help-dot" style="background:#94a3b8"></span> Intermediate — both calls and is called</div>',
        '<div class="help-row"><span class="help-dot" style="background:#facc15"></span> Fanout — multiple callers and callees, no overlap</div>',
        '<div class="help-row"><span class="help-dot" style="background:#e879f9"></span> Strict Recursive — single mutual caller/callee</div>',
        '<div class="help-row"><span class="help-dot" style="background:#a78bfa"></span> Weak Recursive — some callers are also callees</div>',
        '<div class="help-row"><span class="help-dot" style="background:#c47035"></span> Opaque — imported, internals unknown</div>',
        '<h3>Edges</h3>',
        '<div class="help-row"><span class="help-line-gradient"></span> Control Flow — function calls (cyan = caller, magenta = callee)</div>',
        '<div class="help-row"><span class="help-line" style="background:#fb923c"></span> Data Reference — reads or writes a data symbol</div>',
        '<div class="help-row"><span class="help-line" style="background:#42d68c"></span> Recursive — mutual call between two functions</div>',
        '<h3>Node Size</h3>',
        '<div style="color:#94a3b8">Proportional to code size (instruction count), log-scaled.</div>',
    ].join("\n"));
}

function showHelpBinary() {
    var maxDegNode = DATA.nodes.reduce(function(a, b) { return a.degree > b.degree ? a : b; });
    var totalInsns = DATA.nodes.reduce(function(sum, n) { return sum + n.codeSize; }, 0);
    var crateList = Object.keys(DATA.crates).sort();
    var kindCounts = {};
    DATA.nodes.forEach(function(n) {
        var k = nodeKind(n);
        kindCounts[k] = (kindCounts[k] || 0) + 1;
    });

    showHelpModal("Binary Statistics", [
        '<h3>Overview</h3>',
        '<div class="help-stat"><span class="help-stat-label">Total Symbols</span><span class="help-stat-val">' + DATA.stats.totalNodes + '</span></div>',
        '<div class="help-stat"><span class="help-stat-label">Total Edges</span><span class="help-stat-val">' + DATA.stats.totalEdges + '</span></div>',
        '<div class="help-stat"><span class="help-stat-label">Components</span><span class="help-stat-val">' + DATA.stats.components + '</span></div>',
        '<div class="help-stat"><span class="help-stat-label">Largest Component</span><span class="help-stat-val">' + DATA.stats.largestComponent + ' nodes</span></div>',
        '<div class="help-stat"><span class="help-stat-label">Total Instructions</span><span class="help-stat-val">' + totalInsns.toLocaleString() + '</span></div>',
        '<div class="help-stat"><span class="help-stat-label">Most Connected</span><span class="help-stat-val">' + truncLabel(maxDegNode.label) + ' (' + maxDegNode.degree + ')</span></div>',
        '<h3>By Kind</h3>',
        KIND_ORDER.filter(function(k) { return kindCounts[k]; }).map(function(k) {
            return '<div class="help-stat"><span class="help-stat-label">' + k.charAt(0).toUpperCase() + k.slice(1) + '</span><span class="help-stat-val">' + kindCounts[k] + '</span></div>';
        }).join("\n"),
        '<h3>Crates (' + crateList.length + ')</h3>',
        crateList.map(function(c) {
            return '<div class="help-stat"><span class="help-stat-label">' + c + '</span><span class="help-stat-val">' + DATA.crates[c].nodeCount + '</span></div>';
        }).join("\n"),
    ].join("\n"));
}

function setSummaryMode(enabled) {
    summaryMode = enabled;
    document.getElementById("dot-full").classList.toggle("active", !summaryMode);
    document.getElementById("dot-summary").classList.toggle("active", summaryMode);
    selectedNode = null;
    hideDetailPanel();
    clearSidebarActive();
    renderer.refresh();
}

// ---- Sidebar ----
const sidebar = document.getElementById("sidebar");
const sidebarContent = document.getElementById("sidebar-content");
const sidebarSearch = document.getElementById("sidebar-search");
const sidebarExpandBtn = document.getElementById("sidebar-expand-btn");

function toggleSidebar() {
    sidebar.classList.toggle("collapsed");
    sidebarExpandBtn.style.display = sidebar.classList.contains("collapsed") ? "block" : "none";
    setTimeout(() => renderer.refresh(), 260);
}

document.getElementById("sidebar-toggle").addEventListener("click", toggleSidebar);
sidebarExpandBtn.addEventListener("click", toggleSidebar);

// Sort toggle
let sidebarSortMode = "kind";
const sidebarSortBtn = document.getElementById("sidebar-sort");
sidebarSortBtn.addEventListener("click", () => {
    sidebarSortMode = sidebarSortMode === "kind" ? "connections" : "kind";
    sidebarSortBtn.classList.toggle("active", sidebarSortMode === "connections");
    sidebarSortBtn.title = sidebarSortMode === "kind" ? "Sort by connections" : "Sort by kind";
    buildSidebar();
});

// Filter controls
const filterKindSelect = document.getElementById("filter-kind");
const filterConnSelect = document.getElementById("filter-conn");

if (filterKindSelect) {
    filterKindSelect.addEventListener("change", () => {
        filterKind = filterKindSelect.value;
        _hlCacheKey = "";
        renderer.refresh();
        buildSidebar();
    });
}
if (filterConnSelect) {
    filterConnSelect.addEventListener("change", () => {
        filterConn = filterConnSelect.value;
        _hlCacheKey = "";
        renderer.refresh();
        buildSidebar();
    });
}

function nodePassesFilter(id) {
    const attr = graph.getNodeAttributes(id);
    if (filterKind && attr.symKind !== filterKind) return false;
    if (filterConn && attr.connClass !== filterConn) return false;
    return true;
}

function buildSidebar() {
    let html = "";

    if (sidebarSortMode === "kind") {
        const sortedCrates = Object.keys(crateNodes).sort();
        for (const crate of sortedCrates) {
            const ids = crateNodes[crate].filter(nodePassesFilter);
            if (ids.length === 0) continue;
            const sorted = ids
                .map(id => ({ id, label: graph.getNodeAttribute(id, "fullLabel") }))
                .sort((a, b) => a.label.localeCompare(b.label));

            html += `<div class="sidebar-crate" data-crate="${crate}">`;
            html += `<div class="sidebar-crate-header">`;
            html += `<span class="caret">&#x25B6;</span>`;
            html += `<span>${crate}</span>`;
            html += `<span class="crate-count">${ids.length}</span>`;
            html += `</div>`;
            html += `<div class="sidebar-crate-list">`;
            for (const sym of sorted) {
                const shortLabel = truncLabel(sym.label);
                html += `<div class="sidebar-sym" data-node="${sym.id}" title="${sym.label}">${shortLabel}</div>`;
            }
            html += `</div></div>`;
        }
    } else {
        const allNodes = [];
        for (const ids of Object.values(crateNodes)) {
            for (const id of ids) {
                if (!nodePassesFilter(id)) continue;
                const attr = graph.getNodeAttributes(id);
                allNodes.push({ id, label: attr.fullLabel, degree: attr.degree });
            }
        }
        allNodes.sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));

        html += `<div class="sidebar-crate"><div class="sidebar-crate-list open">`;
        for (const sym of allNodes) {
            const shortLabel = truncLabel(sym.label);
            const badge = sym.degree > 0 ? ` <span style="color:#475569;font-size:10px">(${sym.degree})</span>` : "";
            html += `<div class="sidebar-sym" data-node="${sym.id}" title="${sym.label}">${shortLabel}${badge}</div>`;
        }
        html += `</div></div>`;
    }

    sidebarContent.innerHTML = html;

    sidebarContent.querySelectorAll(".sidebar-crate-header").forEach(header => {
        header.addEventListener("click", () => {
            header.querySelector(".caret").classList.toggle("open");
            header.nextElementSibling.classList.toggle("open");
        });
    });

    sidebarContent.querySelectorAll(".sidebar-sym").forEach(el => {
        el.addEventListener("click", (e) => {
            e.stopPropagation();
            selectNode(el.dataset.node);
        });
    });
}

buildSidebar();

// Sidebar text search
sidebarSearch.addEventListener("input", () => {
    const q = sidebarSearch.value.toLowerCase();
    sidebarContent.querySelectorAll(".sidebar-crate").forEach(crateEl => {
        const syms = crateEl.querySelectorAll(".sidebar-sym");
        let anyVisible = false;
        syms.forEach(sym => {
            const match = !q || sym.title.toLowerCase().includes(q);
            sym.style.display = match ? "" : "none";
            if (match) anyVisible = true;
        });
        crateEl.style.display = anyVisible ? "" : "none";
        if (q && anyVisible) {
            const caret = crateEl.querySelector(".caret");
            const list = crateEl.querySelector(".sidebar-crate-list");
            if (caret) caret.classList.add("open");
            if (list) list.classList.add("open");
        }
    });
});

function highlightSidebarNode(nodeId) {
    clearSidebarActive();
    const el = sidebarContent.querySelector(`.sidebar-sym[data-node="${nodeId}"]`);
    if (el) {
        el.classList.add("active");
        const crateEl = el.closest(".sidebar-crate");
        if (crateEl) {
            const caret = crateEl.querySelector(".caret");
            const list = crateEl.querySelector(".sidebar-crate-list");
            if (caret) caret.classList.add("open");
            if (list) list.classList.add("open");
        }
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
}

function clearSidebarActive() {
    sidebarContent.querySelectorAll(".sidebar-sym.active").forEach(el => el.classList.remove("active"));
}

// ---- Zoom controls ----
function zoomIn() {
    const factor = parseFloat(document.getElementById("zoom-granularity").value) || 0.7;
    const cam = renderer.getCamera();
    cam.animate({ ratio: cam.getState().ratio * factor }, { duration: 200 });
}

function zoomOut() {
    const factor = parseFloat(document.getElementById("zoom-granularity").value) || 0.7;
    const cam = renderer.getCamera();
    cam.animate({ ratio: cam.getState().ratio / factor }, { duration: 200 });
}

document.getElementById("zoom-in").addEventListener("click", zoomIn);
document.getElementById("zoom-out").addEventListener("click", zoomOut);

// Show full labels (with "(default)") only while dropdown is open
const zoomSelect = document.getElementById("zoom-granularity");
zoomSelect.addEventListener("focus", () => {
    for (const opt of zoomSelect.options) {
        if (opt.dataset.full) opt.textContent = opt.dataset.full;
    }
});
zoomSelect.addEventListener("blur", () => {
    for (const opt of zoomSelect.options) {
        if (opt.dataset.full) opt.textContent = opt.value;
    }
});
zoomSelect.addEventListener("change", () => { zoomSelect.blur(); });

// Override mouse wheel with smooth zoom — accumulate ticks, apply per frame
let wheelTicks = 0;
let wheelRaf = null;
sigmaContainer.addEventListener("wheel", (e) => {
    e.preventDefault();
    e.stopPropagation();
    wheelTicks += e.deltaY > 0 ? -1 : 1;
    if (!wheelRaf) {
        wheelRaf = requestAnimationFrame(() => {
            const cam = renderer.getCamera();
            const ratio = cam.getState().ratio;
            cam.setState({ ratio: ratio * Math.pow(0.96, wheelTicks) });
            wheelTicks = 0;
            wheelRaf = null;
        });
    }
}, { capture: true, passive: false });

// ---- Statistics bar ----
(function updateStats() {
    const statsbar = document.getElementById("statsbar");
    const maxDegNode = DATA.nodes.reduce((a, b) => a.degree > b.degree ? a : b);
    const maxLabel = truncLabel(maxDegNode.label);
    const totalInsns = DATA.nodes.reduce((sum, n) => sum + n.codeSize, 0);
    statsbar.innerHTML = `
        <div class="stat-item">Nodes: <span class="stat-val">${DATA.stats.totalNodes}</span></div>
        <div class="stat-item">Edges: <span class="stat-val">${DATA.stats.totalEdges}</span></div>
        <div class="stat-item">Components: <span class="stat-val">${DATA.stats.components}</span></div>
        <div class="stat-item">Largest: <span class="stat-val">${DATA.stats.largestComponent}</span></div>
        <div class="stat-item">Instructions: <span class="stat-val">${totalInsns.toLocaleString()}</span></div>
        <div class="stat-item">Top: <span class="stat-val">${maxLabel} (${maxDegNode.degree})</span></div>
    `;
})();

