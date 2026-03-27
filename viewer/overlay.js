// SPDX-License-Identifier: CC0-1.0
// ---- Minimap ----
const minimapCanvas = document.getElementById("minimap-canvas");
const minimapCtx = minimapCanvas.getContext("2d");
const MW = 160, MH = 120;

// Cached minimap background (nodes + edges, expensive to redraw)
let minimapBg = null;
// Graph bounds for coordinate mapping (reused by viewport overlay)
let mmBounds = { minX: 0, maxX: 1, minY: 0, maxY: 1, s: 1, pad: 10 };

function mmTx(x) { return mmBounds.pad + (x - mmBounds.minX) * mmBounds.s; }
// Y is flipped: Sigma renders with Y-down but graph coords may be Y-up
function mmTy(y) { return mmBounds.pad + (mmBounds.maxY - y) * mmBounds.s; }

function renderMinimapBg() {
    // Render the graph to an offscreen canvas (cached)
    const offscreen = document.createElement("canvas");
    offscreen.width = MW * 2;
    offscreen.height = MH * 2;
    const ctx = offscreen.getContext("2d");
    ctx.scale(2, 2);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    graph.forEachNode((id, attr) => {
        if (attr.isMeta || attr.hidden) return;
        if (attr.x < minX) minX = attr.x;
        if (attr.x > maxX) maxX = attr.x;
        if (attr.y < minY) minY = attr.y;
        if (attr.y > maxY) maxY = attr.y;
    });
    const pad = 10;
    const rX = (maxX - minX) || 1, rY = (maxY - minY) || 1;
    const s = Math.min((MW - pad * 2) / rX, (MH - pad * 2) / rY);
    mmBounds = { minX, maxX, minY, maxY, s, pad };

    ctx.strokeStyle = "rgba(30,58,95,0.2)";
    ctx.lineWidth = 0.3;
    graph.forEachEdge((_, attr, src, tgt) => {
        if (attr.metaEdge) return;
        const sa = graph.getNodeAttributes(src);
        const ta = graph.getNodeAttributes(tgt);
        if (sa.isMeta || ta.isMeta) return;
        ctx.beginPath();
        ctx.moveTo(mmTx(sa.x), mmTy(sa.y));
        ctx.lineTo(mmTx(ta.x), mmTy(ta.y));
        ctx.stroke();
    });

    graph.forEachNode((id, attr) => {
        if (attr.isMeta || attr.hidden) return;
        ctx.fillStyle = attr.origColor || "#888";
        ctx.beginPath();
        ctx.arc(mmTx(attr.x), mmTy(attr.y), Math.max(1, attr.origSize * 0.12), 0, 2 * Math.PI);
        ctx.fill();
    });

    minimapBg = offscreen;
}

function drawMinimapViewport() {
    const dpr = 2;
    minimapCanvas.width = MW * dpr;
    minimapCanvas.height = MH * dpr;
    minimapCanvas.style.width = MW + "px";
    minimapCanvas.style.height = MH + "px";
    minimapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    minimapCtx.clearRect(0, 0, MW, MH);

    // Draw cached background
    if (minimapBg) {
        minimapCtx.drawImage(minimapBg, 0, 0, MW, MH);
    }

    // Draw viewport rectangle
    // Convert the four corners of the viewport from screen to graph coords
    const vw = sigmaContainer.offsetWidth;
    const vh = sigmaContainer.offsetHeight;
    // Sigma's viewportToGraph maps pixel coords to graph coords
    const topLeft = renderer.viewportToGraph({ x: 0, y: 0 });
    const bottomRight = renderer.viewportToGraph({ x: vw, y: vh });

    if (topLeft && bottomRight) {
        const x1 = mmTx(topLeft.x);
        const y1 = mmTy(topLeft.y);
        const x2 = mmTx(bottomRight.x);
        const y2 = mmTy(bottomRight.y);

        minimapCtx.strokeStyle = "#4a9eff";
        minimapCtx.lineWidth = 1.5;
        minimapCtx.fillStyle = "rgba(74, 158, 255, 0.08)";
        minimapCtx.beginPath();
        minimapCtx.rect(x1, y1, x2 - x1, y2 - y1);
        minimapCtx.fill();
        minimapCtx.stroke();
    }

    minimapCtx.setTransform(1, 0, 0, 1, 0, 0);
}

// Render background once, then update viewport on every camera move
setTimeout(() => {
    renderMinimapBg();
    drawMinimapViewport();
}, 600);

renderer.on("afterRender", drawMinimapViewport);

// ---- Edge + galaxy overlay ----
const edgeOverlay = document.getElementById("edge-overlay");
const edgeCtx = edgeOverlay.getContext("2d");
const labelOverlay = document.getElementById("label-overlay");
const labelCtx = labelOverlay.getContext("2d");

const KIND_LABELS = {
    user: "USER",
    stdlib: "STANDARD LIBRARY",
    dependency: "DEPENDENCIES",
    runtime: "RUNTIME",
    imported: "IMPORTED",
    data: "DATA",
    disconnected: "DISCONNECTED",
};

function drawOverlay() {
    const w = sigmaContainer.offsetWidth;
    const h = sigmaContainer.offsetHeight;
    const dpr = window.devicePixelRatio || 1;
    edgeOverlay.width = w * dpr;
    edgeOverlay.height = h * dpr;
    edgeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    edgeCtx.clearRect(0, 0, w, h);

    // Camera state for LOD and size scaling
    // Sigma v2 renders nodes at pixelRadius = size / sqrt(ratio)
    const camRatio = renderer.getCamera().getState().ratio;
    const sizeScale = 1 / Math.sqrt(camRatio);

    // ---- Galaxy borders + labels ----
    // Set up label overlay canvas (rendered above edges, below nodes)
    labelOverlay.width = w * dpr;
    labelOverlay.height = h * dpr;
    labelCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    labelCtx.clearRect(0, 0, w, h);

    if (!summaryMode) {
        // Compute bounding circle per galaxy in viewport coords,
        // accounting for each node's pixel radius
        const galaxyBounds = {};
        graph.forEachNode((id, attr) => {
            if (attr.isMeta) return;
            const kind = attr.galaxyKind;
            if (!kind) return;
            const vp = renderer.graphToViewport({ x: attr.x, y: attr.y });
            if (!vp) return;
            const display = renderer.getNodeDisplayData(id);
            const nodeR = ((display ? display.size : attr.origSize) || 3) * sizeScale;

            if (!galaxyBounds[kind]) {
                galaxyBounds[kind] = { xs: [], ys: [], rs: [] };
            }
            galaxyBounds[kind].xs.push(vp.x);
            galaxyBounds[kind].ys.push(vp.y);
            galaxyBounds[kind].rs.push(nodeR);
        });

        for (const [kind, bounds] of Object.entries(galaxyBounds)) {
            if (bounds.xs.length < 2) continue;

            // Compute centroid
            const cx = bounds.xs.reduce((a, b) => a + b, 0) / bounds.xs.length;
            const cy = bounds.ys.reduce((a, b) => a + b, 0) / bounds.ys.length;

            // Compute radius as max (distance from centroid + node pixel radius) + padding
            let maxR = 0;
            for (let i = 0; i < bounds.xs.length; i++) {
                const dx = bounds.xs[i] - cx;
                const dy = bounds.ys[i] - cy;
                const r = Math.sqrt(dx * dx + dy * dy) + bounds.rs[i];
                if (r > maxR) maxR = r;
            }
            const padding = 30;
            const radius = maxR + padding;

            // Draw circle border on edge canvas (under everything)
            edgeCtx.save();
            edgeCtx.globalAlpha = 1;
            edgeCtx.beginPath();
            edgeCtx.arc(cx, cy, radius, 0, 2 * Math.PI);
            edgeCtx.strokeStyle = "rgba(60, 80, 120, 0.35)";
            edgeCtx.lineWidth = 1.5;
            edgeCtx.setLineDash([6, 8]);
            edgeCtx.stroke();
            edgeCtx.setLineDash([]);
            edgeCtx.restore();

            // Draw galaxy label on label canvas (above edges, below nodes)
            const label = KIND_LABELS[kind] || kind.toUpperCase();
            labelCtx.save();
            labelCtx.font = "bold 20px 'SF Mono', 'Fira Code', monospace";
            labelCtx.fillStyle = "rgba(140, 160, 200, 0.85)";
            labelCtx.textAlign = "center";
            labelCtx.textBaseline = "middle";
            labelCtx.fillText(label, cx, cy - radius - 14);
            labelCtx.restore();
        }

        // Draw cluster borders and labels (hierarchical: crate → sub-module)
        for (const cl of clusterInfo) {
            if (cl.nodeIds.length < 2) continue;
            // Compute bounding circle in viewport coords
            let xs = [], ys = [], rs = [];
            for (const nid of cl.nodeIds) {
                if (!graph.hasNode(String(nid))) continue;
                const attr = graph.getNodeAttributes(String(nid));
                const vp = renderer.graphToViewport({ x: attr.x, y: attr.y });
                if (!vp) continue;
                const display = renderer.getNodeDisplayData(String(nid));
                const nodeR = ((display ? display.size : attr.origSize) || 3) * sizeScale;
                xs.push(vp.x); ys.push(vp.y); rs.push(nodeR);
            }
            if (xs.length < 2) continue;
            const cx = xs.reduce((a, b) => a + b, 0) / xs.length;
            const cy = ys.reduce((a, b) => a + b, 0) / ys.length;
            let maxR = 0;
            for (let i = 0; i < xs.length; i++) {
                const dx = xs[i] - cx, dy = ys[i] - cy;
                const r = Math.sqrt(dx * dx + dy * dy) + rs[i];
                if (r > maxR) maxR = r;
            }
            const padding = cl.depth === 0 ? 15 : 10;
            const radius = maxR + padding;

            // Dotted border — fully opaque
            edgeCtx.save();
            edgeCtx.beginPath();
            edgeCtx.arc(cx, cy, radius, 0, 2 * Math.PI);
            edgeCtx.strokeStyle = "rgba(60, 80, 120, 1)";
            edgeCtx.lineWidth = 1;
            edgeCtx.setLineDash([4, 6]);
            edgeCtx.stroke();
            edgeCtx.setLineDash([]);
            edgeCtx.restore();

            // Label above border — fully opaque, larger font
            const fontSize = cl.depth === 0 ? 14 : 12;
            labelCtx.save();
            labelCtx.font = "600 " + fontSize + "px 'SF Mono', 'Fira Code', monospace";
            labelCtx.fillStyle = "rgba(140, 160, 200, 1)";
            labelCtx.textAlign = "center";
            labelCtx.textBaseline = "middle";
            labelCtx.fillText(cl.label, cx, cy - radius - 8);
            labelCtx.restore();
        }
    }

    // ---- History trail: golden edge borders (draw before chevrons so chevrons sit on top) ----
    if (navHistory.length > 1) {
        const drawnEdges = new Set();
        edgeCtx.save();
        edgeCtx.globalAlpha = 0.5;
        edgeCtx.strokeStyle = "#facc15";
        edgeCtx.lineWidth = 3;
        edgeCtx.lineCap = "round";
        for (let i = 0; i < navIndex; i++) {
            const a = navHistory[i], b = navHistory[i + 1];
            const edgeKey = a + "|" + b;
            if (drawnEdges.has(edgeKey)) continue;
            drawnEdges.add(edgeKey);
            // Check both directions for an edge
            if (!graph.hasNode(a) || !graph.hasNode(b)) continue;
            if (!graph.hasEdge(a, b) && !graph.hasEdge(b, a)) continue;
            const vpA = renderer.graphToViewport({ x: graph.getNodeAttribute(a, "x"), y: graph.getNodeAttribute(a, "y") });
            const vpB = renderer.graphToViewport({ x: graph.getNodeAttribute(b, "x"), y: graph.getNodeAttribute(b, "y") });
            if (!vpA || !vpB) continue;
            edgeCtx.beginPath();
            edgeCtx.moveTo(vpA.x, vpA.y);
            edgeCtx.lineTo(vpB.x, vpB.y);
            edgeCtx.stroke();
        }
        edgeCtx.restore();
    }

    // ---- History trail: golden halos on visited nodes ----
    if (navHistory.length > 0) {
        const historySet = new Set(navHistory);
        edgeCtx.save();
        edgeCtx.globalAlpha = 0.7;
        edgeCtx.strokeStyle = "#facc15";
        edgeCtx.lineWidth = 2;
        for (const nid of historySet) {
            if (!graph.hasNode(nid)) continue;
            const attr = graph.getNodeAttributes(nid);
            if (attr.isMeta) continue;
            const vp = renderer.graphToViewport({ x: attr.x, y: attr.y });
            if (!vp) continue;
            const display = renderer.getNodeDisplayData(nid);
            const r = ((display ? display.size : attr.origSize) || 3) * sizeScale + 4;
            edgeCtx.beginPath();
            edgeCtx.arc(vp.x, vp.y, r, 0, 2 * Math.PI);
            edgeCtx.stroke();
        }
        edgeCtx.restore();
    }

    // ---- Edge overlays: batched, culled, two-tone ----
    const highlighted = getHighlightedNodes();

    // Viewport culling bounds (with margin for partially visible edges)
    const vpMargin = 100;
    const vpLeft = -vpMargin, vpTop = -vpMargin;
    const vpRight = w + vpMargin, vpBottom = h + vpMargin;

    // LOD: skip gradients when zoomed out (many edges visible, gradients imperceptible)
    const useGradients = camRatio < 1.5;

    // Batches for bulk rendering (minimize stroke() calls)
    // Normal alpha batches
    const dataBatch = [];          // orange solid lines
    const cfCyanBatch = [];        // first half of CF edges (cyan)
    const cfMagentaBatch = [];     // second half of CF edges (magenta)
    const recBatch = [];           // recursive edges (solid, drawn once per pair)
    // Highlighted alpha batches (drawn separately with different alpha)
    const dataBatchHi = [];
    const cfCyanBatchHi = [];
    const cfMagentaBatchHi = [];
    const recBatchHi = [];
    // Dimmed alpha batches
    const dataBatchDim = [];
    const cfCyanBatchDim = [];
    const cfMagentaBatchDim = [];
    const recBatchDim = [];
    // Meta edge batches (summary mode, neutral style)
    const metaBatch = [];
    const metaBatchHi = [];
    const metaBatchDim = [];
    // Track drawn recursive pairs so we only draw each once
    const drawnRecPairs = new Set();

    graph.forEachEdge((edge, attr, src, tgt) => {
        const isMeta = !!attr.metaEdge;
        if (summaryMode && !isMeta) return;
        if (!summaryMode && isMeta) return;

        const srcAttr = graph.getNodeAttributes(src);
        const tgtAttr = graph.getNodeAttributes(tgt);
        const srcVp = renderer.graphToViewport({ x: srcAttr.x, y: srcAttr.y });
        const tgtVp = renderer.graphToViewport({ x: tgtAttr.x, y: tgtAttr.y });
        if (!srcVp || !tgtVp) return;

        const x1 = srcVp.x, y1 = srcVp.y;
        const x2 = tgtVp.x, y2 = tgtVp.y;

        // Viewport culling: skip if both endpoints are outside on the same side
        if ((x1 < vpLeft && x2 < vpLeft) || (x1 > vpRight && x2 > vpRight) ||
            (y1 < vpTop && y2 < vpTop) || (y1 > vpBottom && y2 > vpBottom)) return;

        const dx = x2 - x1, dy = y2 - y1;
        const edgeLen = Math.sqrt(dx * dx + dy * dy);
        if (edgeLen < 20) return;

        const isDataEdge = attr.edgeKind === EDGE_DATA_REF;
        const isRecursive = attr.edgeKind === EDGE_RECURSIVE;
        const isHi = highlighted && highlighted.has(src) && highlighted.has(tgt);
        const isDim = highlighted && !isHi;

        // Recursive edges: draw only once per pair (skip the reverse direction)
        if (isRecursive) {
            const pairKey = src < tgt ? src + "|" + tgt : tgt + "|" + src;
            if (drawnRecPairs.has(pairKey)) return;
            drawnRecPairs.add(pairKey);
        }

        const ux = dx / edgeLen, uy = dy / edgeLen;
        const srcDisplay = renderer.getNodeDisplayData(src);
        const tgtDisplay = renderer.getNodeDisplayData(tgt);
        const srcR = ((srcDisplay ? srcDisplay.size : 3) || 3) * sizeScale;
        const tgtR = ((tgtDisplay ? tgtDisplay.size : 3) || 3) * sizeScale;
        const startT = srcR + 1;
        const endT = edgeLen - tgtR - 1;
        if (endT <= startT) return;

        const sx = x1 + ux * startT, sy = y1 + uy * startT;
        const ex = x1 + ux * endT, ey = y1 + uy * endT;

        if (isMeta) {
            // Summary mode: plain neutral edges
            const batch = isDim ? metaBatchDim : isHi ? metaBatchHi : metaBatch;
            batch.push(sx, sy, ex, ey);
        } else if (isDataEdge) {
            const batch = isDim ? dataBatchDim : isHi ? dataBatchHi : dataBatch;
            batch.push(sx, sy, ex, ey);
        } else if (isRecursive) {
            // Recursive: solid line, no chevron (bidirectional)
            const batch = isDim ? recBatchDim : isHi ? recBatchHi : recBatch;
            batch.push(sx, sy, ex, ey);
        } else {
            // Two-tone: first half cyan, second half magenta
            const mx = (sx + ex) / 2, my = (sy + ey) / 2;
            const cyanB = isDim ? cfCyanBatchDim : isHi ? cfCyanBatchHi : cfCyanBatch;
            const magB = isDim ? cfMagentaBatchDim : isHi ? cfMagentaBatchHi : cfMagentaBatch;
            cyanB.push(sx, sy, mx, my);
            magB.push(mx, my, ex, ey);
        }
    });

    // Helper: stroke a batch of line segments (each 4 floats: x1,y1,x2,y2)
    function strokeLineBatch(batch, color, alpha, lineWidth) {
        if (batch.length === 0) return;
        edgeCtx.save();
        edgeCtx.strokeStyle = color;
        edgeCtx.globalAlpha = alpha;
        edgeCtx.lineWidth = lineWidth;
        edgeCtx.beginPath();
        for (let i = 0; i < batch.length; i += 4) {
            edgeCtx.moveTo(batch[i], batch[i + 1]);
            edgeCtx.lineTo(batch[i + 2], batch[i + 3]);
        }
        edgeCtx.stroke();
        edgeCtx.restore();
    }

    // Draw meta edges: neutral gray (summary mode)
    strokeLineBatch(metaBatch,    "#64748b", 0.3, 1);
    strokeLineBatch(metaBatchHi,  "#64748b", 0.5, 1);
    strokeLineBatch(metaBatchDim, "#64748b", 0.05, 1);

    // Draw data edges: orange solid
    strokeLineBatch(dataBatch,    "#fb923c", 0.3, 1);
    strokeLineBatch(dataBatchHi,  "#fb923c", 0.45, 1);
    strokeLineBatch(dataBatchDim, "#fb923c", 0.03, 1);

    // Draw recursive edges: solid green (drawn once per pair, no direction)
    strokeLineBatch(recBatch,    "#42d68c", 0.5, 1.5);
    strokeLineBatch(recBatchHi,  "#42d68c", 0.85, 1.5);
    strokeLineBatch(recBatchDim, "#42d68c", 0.04, 1.5);

    // Draw control flow edges: two-tone cyan→magenta
    strokeLineBatch(cfCyanBatch,      "#22d3ee", 0.6, 1.5);
    strokeLineBatch(cfMagentaBatch,   "#d946ef", 0.6, 1.5);
    strokeLineBatch(cfCyanBatchHi,    "#22d3ee", 0.9, 1.5);
    strokeLineBatch(cfMagentaBatchHi, "#d946ef", 0.9, 1.5);
    strokeLineBatch(cfCyanBatchDim,   "rgba(0,80,80,0.4)", 0.06, 1.5);
    strokeLineBatch(cfMagentaBatchDim,"rgba(80,0,80,0.4)", 0.06, 1.5);

    // ---- Debug overlay ----
    if (debugMode) {
        const nid = selectedNode || graph.nodes()[0];
        if (nid && graph.hasNode(nid)) {
            const attr = graph.getNodeAttributes(nid);
            const display = renderer.getNodeDisplayData(nid);
            const vp = renderer.graphToViewport({ x: attr.x, y: attr.y });
            const cam = renderer.getCamera().getState();

            // Check what canvases Sigma has
            const canvases = sigmaContainer.querySelectorAll("canvas");
            let lines = [
                "=== DEBUG (press D to toggle) ===",
                "camera: ratio=" + cam.ratio.toFixed(4) + " x=" + cam.x.toFixed(4) + " y=" + cam.y.toFixed(4),
                "sigma canvases: " + canvases.length + " [" + Array.from(canvases).map(function(c) { return (c.className || c.id || "?") + ":" + c.width + "x" + c.height; }).join(", ") + "]",
                "node: " + attr.fullLabel,
                "  origSize=" + attr.origSize.toFixed(2),
                "  displaySize=" + (display ? display.size.toFixed(2) : "null"),
                "  viewport=(" + (vp ? vp.x.toFixed(1) : "?") + ", " + (vp ? vp.y.toFixed(1) : "?") + ")",
            ];

            const neighbors = graph.neighbors(nid);
            if (neighbors.length > 0 && vp && display) {
                const nb = neighbors[0];
                const nbAttr = graph.getNodeAttributes(nb);
                const nbDisplay = renderer.getNodeDisplayData(nb);
                const nbVp = renderer.graphToViewport({ x: nbAttr.x, y: nbAttr.y });
                if (nbVp && nbDisplay) {
                    const dx = nbVp.x - vp.x, dy = nbVp.y - vp.y;
                    const edgeLen = Math.sqrt(dx * dx + dy * dy);
                    lines.push("edge to: " + truncLabel(nbAttr.fullLabel));
                    lines.push("  edgeLen=" + edgeLen.toFixed(1) + "px");
                    lines.push("  srcDisplaySize=" + display.size.toFixed(2) + " tgtDisplaySize=" + nbDisplay.size.toFixed(2));
                    lines.push("  size/ratio=" + (display.size / cam.ratio).toFixed(2));
                    lines.push("  size/sqrt(ratio)=" + (display.size / Math.sqrt(cam.ratio)).toFixed(2));
                    // Check if Sigma thinks this edge is hidden
                    const edges = graph.edges(nid, nb);
                    if (edges.length > 0) {
                        const eDisp = renderer.getEdgeDisplayData(edges[0]);
                        lines.push("  sigmaEdge: " + (eDisp ? "hidden=" + eDisp.hidden + " color=" + eDisp.color : "null"));
                    }
                }
            }

            lines.push("");
            // Zoom control debug
            var zoomSel = document.getElementById("zoom-granularity");
            lines.push("zoom: factor=" + zoomSel.value + " zoomingRatio=" + renderer.getSetting("zoomingRatio"));
            try {
                var allSettings = renderer.getSettings();
                var settingKeys = Object.keys(allSettings).filter(function(k) { return k.toLowerCase().indexOf("zoom") >= 0; });
                lines.push("zoom settings: " + (settingKeys.length ? settingKeys.map(function(k) { return k + "=" + allSettings[k]; }).join(", ") : "(none with 'zoom')"));
                lines.push("all setting keys: " + Object.keys(allSettings).sort().join(", "));
            } catch(ex) { lines.push("settings error: " + ex.message); }
            lines.push("");
            lines.push("Dots: R=raw  S=size/sqrt(ratio)  B=size/ratio");
            debugEl.textContent = lines.join("\n");

            // Draw three candidate radius markers on the selected node
            if (vp && display) {
                const r1 = display.size;
                const r2 = display.size / Math.sqrt(cam.ratio);
                const r3 = display.size / cam.ratio;
                edgeCtx.save();
                edgeCtx.globalAlpha = 1;
                // Red dot at raw size radius
                edgeCtx.fillStyle = "#ff0000";
                edgeCtx.beginPath();
                edgeCtx.arc(vp.x + r1, vp.y, 3, 0, 2 * Math.PI);
                edgeCtx.fill();
                // Green dot at sqrt-scaled radius
                edgeCtx.fillStyle = "#00ff00";
                edgeCtx.beginPath();
                edgeCtx.arc(vp.x + r2, vp.y, 3, 0, 2 * Math.PI);
                edgeCtx.fill();
                // Blue dot at ratio-scaled radius
                edgeCtx.fillStyle = "#0088ff";
                edgeCtx.beginPath();
                edgeCtx.arc(vp.x + r3, vp.y, 3, 0, 2 * Math.PI);
                edgeCtx.fill();
                // Labels
                edgeCtx.font = "10px monospace";
                edgeCtx.fillStyle = "#ff0000";
                edgeCtx.fillText("R", vp.x + r1 - 3, vp.y - 6);
                edgeCtx.fillStyle = "#00ff00";
                edgeCtx.fillText("S", vp.x + r2 - 3, vp.y - 6);
                edgeCtx.fillStyle = "#0088ff";
                edgeCtx.fillText("B", vp.x + r3 - 3, vp.y - 6);
                edgeCtx.restore();
            }
        }
    }
}

renderer.on("afterRender", drawOverlay);
// Initial draw after Sigma has rendered its first frame
setTimeout(drawOverlay, 100);

// ---- Backtrace box ----
document.getElementById("bt-back").addEventListener("click", () => { historyBack(); });
document.getElementById("bt-forward").addEventListener("click", () => { historyForward(); });
document.getElementById("bt-clear").addEventListener("click", () => { historyClear(); });
document.getElementById("bt-collapse").addEventListener("click", () => {
    document.getElementById("backtrace").classList.toggle("collapsed");
});

function updateBacktrace() {
    const content = document.getElementById("backtrace-content");
    if (!content) return;
    if (navHistory.length === 0) {
        content.innerHTML = '<div style="color:#475569;font-size:11px;padding:6px 8px">No history</div>';
        return;
    }
    let html = "";
    for (let i = 0; i < navHistory.length; i++) {
        const nid = navHistory[i];
        const attr = graph.hasNode(nid) ? graph.getNodeAttributes(nid) : null;
        const label = attr ? truncLabel(attr.fullLabel) : nid;
        const isCurrent = i === navIndex;
        const cls = isCurrent ? "bt-item bt-current" : "bt-item";
        html += `<div class="${cls}" data-histidx="${i}" title="${attr ? attr.fullLabel : nid}">${label}</div>`;
    }
    content.innerHTML = html;
    // Click to navigate
    content.querySelectorAll(".bt-item").forEach(el => {
        el.addEventListener("click", () => {
            const idx = parseInt(el.dataset.histidx, 10);
            if (idx >= 0 && idx < navHistory.length) {
                navIndex = idx;
                navigatingHistory = true;
                selectNode(navHistory[navIndex]);
            }
        });
    });
    // Scroll current into view
    const cur = content.querySelector(".bt-current");
    if (cur) cur.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
updateBacktrace();

// ---- Debug diagnostics ----
let debugMode = false;
const debugEl = document.createElement("pre");
debugEl.id = "debug-panel";
debugEl.style.cssText = "position:fixed;top:40px;right:12px;background:rgba(0,0,0,0.9);color:#0f0;font:11px monospace;padding:10px;border:1px solid #333;border-radius:6px;z-index:999;max-width:460px;white-space:pre-wrap;display:none;user-select:text;cursor:text;";
document.body.appendChild(debugEl);

// ---- Keyboard shortcuts ----
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        hideHelpModal();
        searchInput.value = "";
        searchQuery = "";
        selectedNode = null;
        hideDetailPanel();
        clearSidebarActive();
        renderer.refresh();
    }
    if (e.key === "/" && document.activeElement !== searchInput && document.activeElement !== sidebarSearch) {
        e.preventDefault();
        searchInput.focus();
    }
    const noInputFocused = document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "SELECT";
    if (e.key === "ArrowLeft" && e.altKey) { e.preventDefault(); historyBack(); }
    if (e.key === "ArrowRight" && e.altKey) { e.preventDefault(); historyForward(); }
    if (e.key === "Backspace" && noInputFocused) { e.preventDefault(); historyBack(); }
    if ((e.key === "d" || e.key === "D") && noInputFocused) {
        debugMode = !debugMode;
        debugEl.style.display = debugMode ? "block" : "none";
        if (debugMode) renderer.refresh();
    }
    if ((e.key === "+" || e.key === "=") && noInputFocused) { e.preventDefault(); zoomIn(); }
    if (e.key === "-" && noInputFocused) { e.preventDefault(); zoomOut(); }
});
