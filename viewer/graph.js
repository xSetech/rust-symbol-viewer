// SPDX-License-Identifier: CC0-1.0
"use strict";

// DATA is injected as a global before this script runs.
// Shape: { nodes: [...], edges: [...], crates: {...}, stats: {...} }

// ---- Connectedness classification ----
const CONN_CLASSES = [
    "disconnected", "entry", "terminal", "data", "intermediate",
    "fanout", "strict-recursive", "weak-recursive", "opaque",
];

const CONN_COLORS = {
    "disconnected":     "#6b7280",  // gray
    "entry":            "#42d68c",  // green
    "terminal":         "#f87171",  // red — control flow ends here
    "data":             "#fb923c",  // orange — data symbol
    "intermediate":     "#94a3b8",  // silver/muted
    "fanout":           "#facc15",  // gold
    "strict-recursive": "#e879f9",  // magenta
    "weak-recursive":   "#a78bfa",  // purple
    "opaque":           "#c47035",  // dim orange — imported, internals unknown
};

const CONN_LABELS = {
    "disconnected":     "Disconnected",
    "entry":            "Entry",
    "terminal":         "Terminal",
    "data":             "Data",
    "intermediate":     "Intermediate",
    "fanout":           "Fanout",
    "strict-recursive": "Strict Recursive",
    "weak-recursive":   "Weak Recursive",
    "opaque":           "Opaque (imported)",
};

// Edge kind constants
const EDGE_CONTROL_FLOW = "control";
const EDGE_DATA_REF = "data";
const EDGE_RECURSIVE = "recursive";

// Determine whether an edge is control flow or a data reference
function edgeKind(srcId, tgtId) {
    const tgtType = graph.getNodeAttribute(tgtId, "symType");
    return tgtType === "data" ? EDGE_DATA_REF : EDGE_CONTROL_FLOW;
}

function classifyConnectedness(nodeId) {
    const st = graph.getNodeAttribute(nodeId, "symType");
    if (st === "external") return "opaque";
    if (st === "data") return "data";

    // For functions: only consider control flow edges (to other functions),
    // not data references. Control flow callers = functions that call us.
    // Control flow callees = functions we call.
    const callerSet = new Set();
    const calleeSet = new Set();
    graph.forEachInEdge(nodeId, (eid, eattr, src) => {
        if (graph.getNodeAttribute(src, "isMeta")) return;
        // We are the target; this is a control flow edge to us if we're a function
        callerSet.add(src);
    });
    graph.forEachOutEdge(nodeId, (eid, eattr, src, tgt) => {
        if (graph.getNodeAttribute(tgt, "isMeta")) return;
        // Only count control flow edges (function targets), not data refs
        if (graph.getNodeAttribute(tgt, "symType") !== "data") {
            calleeSet.add(tgt);
        }
    });

    if (callerSet.size === 0 && calleeSet.size === 0) return "disconnected";
    if (callerSet.size === 0) return "entry";
    if (calleeSet.size === 0) return "terminal";

    // Has both callers and callees — check overlap
    let overlapCount = 0;
    for (const c of callerSet) {
        if (calleeSet.has(c)) overlapCount++;
    }

    if (callerSet.size === 1 && calleeSet.size === 1) {
        return overlapCount > 0 ? "strict-recursive" : "intermediate";
    }
    return overlapCount > 0 ? "weak-recursive" : "fanout";
}

// ---- Kind classification (for galaxy grouping) ----
const STDLIB_CRATES = new Set(["std", "core", "alloc"]);
const KIND_ORDER = ["user", "stdlib", "dependency", "runtime", "imported", "data", "disconnected"];

function nodeKind(n) {
    if (n.degree === 0) return "disconnected";
    const st = n.symType || n.type;  // graph attrs use symType, DATA nodes use type
    if (st === "external") return "imported";
    if (st === "data") return "data";
    const crate = n.crate;
    if (crate === "external") return "runtime";
    if (STDLIB_CRATES.has(crate)) return "stdlib";
    const crateCount = DATA.crates[crate] ? DATA.crates[crate].nodeCount : 0;
    if (crateCount <= 2 && !crate.startsWith("$")) return "user";
    return "dependency";
}

// ---- Dim colors ----
const _dimCache = {};
function dimColor(hex) {
    if (_dimCache[hex]) return _dimCache[hex];
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    const f = 0.2;
    const result = "#" + ((1 << 24) | (Math.round(r * f) << 16) | (Math.round(g * f) << 8) | Math.round(b * f)).toString(16).slice(1);
    _dimCache[hex] = result;
    return result;
}

// ---- Crate palette for summary meta-nodes ----
const CRATE_PALETTE = [
    "#4a9eff", "#ff8c42", "#42d68c", "#a78bfa", "#f472b6",
    "#facc15", "#38bdf8", "#fb923c", "#34d399", "#c084fc",
];
const crateColorMap = {};
let crateColorIdx = 0;
function getCrateColor(crate) {
    if (!(crate in crateColorMap)) {
        crateColorMap[crate] = CRATE_PALETTE[crateColorIdx % CRATE_PALETTE.length];
        crateColorIdx++;
    }
    return crateColorMap[crate];
}

// ---- Node sizing by code size ----
const NODE_SIZE_MIN = 2;
const NODE_SIZE_MAX = 10;
const NODE_SIZE_DEFAULT = 2;

const codeSizes = DATA.nodes.map(n => n.codeSize).filter(s => s > 0);
const maxCodeSize = codeSizes.length ? Math.max(...codeSizes) : 1;
const minCodeSize = codeSizes.length ? Math.min(...codeSizes) : 1;

function nodeSize(n) {
    if (n.degree === 0 || n.codeSize === 0) return NODE_SIZE_DEFAULT;
    const logMin = Math.log(minCodeSize);
    const logMax = Math.log(maxCodeSize);
    const logRange = logMax - logMin || 1;
    const t = (Math.log(n.codeSize) - logMin) / logRange;
    return NODE_SIZE_MIN + t * (NODE_SIZE_MAX - NODE_SIZE_MIN);
}

function truncLabel(label) {
    if (label.length <= 55) return label;
    const parts = label.split("::");
    if (parts.length > 2) return "..." + parts.slice(-2).join("::");
    return label.slice(0, 52) + "...";
}

// ---- Galaxy layout: group by kind, sub-cluster by crate ----

// Pre-compute: group DATA.nodes by kind, then by crate
const kindCrateGroups = {};
DATA.nodes.forEach(n => {
    const kind = nodeKind(n);
    if (!kindCrateGroups[kind]) kindCrateGroups[kind] = {};
    const crate = n.crate;
    if (!kindCrateGroups[kind][crate]) kindCrateGroups[kind][crate] = [];
    kindCrateGroups[kind][crate].push(n);
});

// Estimate radius each galaxy needs based on total node area
function galaxyEstRadius(kind) {
    const groups = kindCrateGroups[kind];
    if (!groups) return 50;
    // Sum of node areas (pi*r^2) gives total space needed
    let totalArea = 0;
    let count = 0;
    for (const nodes of Object.values(groups)) {
        for (const n of nodes) {
            const sz = nodeSize(n);
            totalArea += sz * sz;
            count++;
        }
    }
    // Radius of a circle with that total area, scaled up for spacing
    return Math.max(80, Math.sqrt(totalArea) * 3 + Math.sqrt(count) * 10);
}

// Compute galaxy centers with enough spacing so they don't overlap
const galaxyCenters = {};
(function layoutGalaxyCenters() {
    // Place galaxies in a circle; radius is the sum of the two largest
    // galaxy radii plus padding, ensuring no overlap
    const radii = {};
    let maxR = 0;
    for (const kind of KIND_ORDER) {
        radii[kind] = galaxyEstRadius(kind);
        if (radii[kind] > maxR) maxR = radii[kind];
    }
    // Ring radius: largest galaxy radius * 2 + generous padding
    const ringRadius = maxR * 2.5 + 200;
    const activeKinds = KIND_ORDER.filter(k => kindCrateGroups[k]);
    activeKinds.forEach((kind, i) => {
        const angle = (2 * Math.PI * i) / activeKinds.length - Math.PI / 2;
        galaxyCenters[kind] = {
            x: Math.cos(angle) * ringRadius,
            y: Math.sin(angle) * ringRadius,
        };
    });
})();

// ---- Hierarchical polygon layout ----
// Recursively subdivide large clusters (>32 nodes) by :: path segments,
// up to 4 levels deep. Each level forms a regular polygon of sub-groups.

const SUBDIV_THRESHOLD = 32;
const SUBDIV_MAX_DEPTH = 4;

// Extract the path segment at a given depth from a node's label.
// depth=0 → crate (already grouped), depth=1 → second segment, etc.
function getPathSegment(label, depth) {
    // Handle trait impl labels: <Type as Crate::Path>::method
    // Strip leading <...> wrapper for path extraction
    let path = label;
    if (path.startsWith("<")) {
        // Find matching '>' then skip ">::"
        let d = 0, end = 0;
        for (let i = 0; i < path.length; i++) {
            if (path[i] === "<") d++;
            else if (path[i] === ">") { d--; if (d === 0) { end = i; break; } }
        }
        path = path.slice(end + 1);
        if (path.startsWith("::")) path = path.slice(2);
    }
    const parts = path.split("::");
    // depth+1 because depth=0 is already the crate level (parts[0])
    return parts[depth + 1] || null;
}

// Per-node vertex: maps node id → {x, y} gravity target
const nodeVertices = {};
// Cluster info for overlay borders/labels: array of {cx, cy, radius, label, depth}
const clusterInfo = [];

// Recursively layout a group of nodes as a polygon at (centerX, centerY)
// with given radius, subdividing if the group is large.
function layoutCluster(nodes, centerX, centerY, radius, depth, parentLabel) {
    if (nodes.length === 0) return;

    // If small enough or max depth reached, all nodes share this vertex
    if (nodes.length <= SUBDIV_THRESHOLD || depth >= SUBDIV_MAX_DEPTH) {
        for (const n of nodes) {
            nodeVertices[n.id] = { x: centerX, y: centerY };
        }
        return;
    }

    // Group nodes by next path segment
    const subGroups = {};
    const ungrouped = [];
    for (const n of nodes) {
        const seg = getPathSegment(n.label, depth);
        if (seg) {
            if (!subGroups[seg]) subGroups[seg] = [];
            subGroups[seg].push(n);
        } else {
            ungrouped.push(n);
        }
    }

    // If only 1 sub-group (or no segmentation), don't subdivide further
    const groupNames = Object.keys(subGroups).sort();
    if (groupNames.length <= 1) {
        for (const n of nodes) {
            nodeVertices[n.id] = { x: centerX, y: centerY };
        }
        return;
    }

    // Place ungrouped nodes at center
    for (const n of ungrouped) {
        nodeVertices[n.id] = { x: centerX, y: centerY };
    }

    // Layout sub-groups as polygon vertices
    const numGroups = groupNames.length;
    const polyRadius = numGroups === 1 ? 0 : radius * 0.6;
    // Sub-cluster radius estimate for recursion
    const subRadius = polyRadius * 0.4;

    groupNames.forEach((seg, i) => {
        const angle = (2 * Math.PI * i) / numGroups - Math.PI / 2;
        const vx = centerX + Math.cos(angle) * polyRadius;
        const vy = centerY + Math.sin(angle) * polyRadius;
        const group = subGroups[seg];
        const label = parentLabel ? parentLabel + "::" + seg : seg;

        // Record cluster for overlay rendering
        clusterInfo.push({ label: label, depth: depth + 1, nodeIds: group.map(function(n) { return n.id; }) });

        // Recurse
        layoutCluster(group, vx, vy, subRadius, depth + 1, label);
    });
}

// Build hierarchical layout within each galaxy
(function layoutHierarchical() {
    for (const kind of KIND_ORDER) {
        const groups = kindCrateGroups[kind];
        if (!groups) continue;
        const gc = galaxyCenters[kind] || { x: 0, y: 0 };
        const crateNames = Object.keys(groups).sort();
        const numCrates = crateNames.length;
        if (numCrates === 0) continue;

        const galaxyR = galaxyEstRadius(kind);
        const polyRadius = numCrates === 1 ? 0 : galaxyR * 0.7;

        crateNames.forEach((crate, i) => {
            const angle = (2 * Math.PI * i) / numCrates - Math.PI / 2;
            const vx = gc.x + Math.cos(angle) * polyRadius;
            const vy = gc.y + Math.sin(angle) * polyRadius;
            const crateNodes = groups[crate];

            // Record top-level crate cluster
            clusterInfo.push({ label: crate, depth: 0, nodeIds: crateNodes.map(function(n) { return n.id; }) });

            // Recursively subdivide if large
            layoutCluster(crateNodes, vx, vy, galaxyR * 0.3, 0, crate);
        });
    }
})();

// Assign initial positions from hierarchical vertex + jitter
function galaxyInitialPos(n) {
    const vertex = nodeVertices[n.id];
    if (!vertex) {
        const kind = nodeKind(n);
        const gc = galaxyCenters[kind] || { x: 0, y: 0 };
        return { x: gc.x + (Math.random() - 0.5) * 30, y: gc.y + (Math.random() - 0.5) * 30 };
    }
    const jitter = 12;
    return {
        x: vertex.x + (Math.random() - 0.5) * jitter,
        y: vertex.y + (Math.random() - 0.5) * jitter,
    };
}

// ---- Build graph ----
const Graph = graphology.Graph || graphology;
const graph = new Graph({ multi: false, type: "directed" });

const nodeById = {};
DATA.nodes.forEach(n => {
    nodeById[n.id] = n;
    const size = nodeSize(n);
    const pos = galaxyInitialPos(n);
    const kind = nodeKind(n);
    graph.addNode(String(n.id), {
        label: truncLabel(n.label),
        fullLabel: n.label,
        x: pos.x,
        y: pos.y,
        size: size,
        color: "#888",  // placeholder, set after connectedness classification
        origColor: "#888",
        origSize: size,
        symType: n.type,
        symKind: kind,
        connClass: "disconnected",  // set after edges are added
        crate: n.crate,
        addr: n.addr,
        mangled: n.mangled,
        codeSize: n.codeSize,
        inDegree: n.inDegree,
        outDegree: n.outDegree,
        degree: n.degree,
        component: n.component,
        componentSize: n.componentSize,
        external: n.external,
        isMeta: false,
        galaxyKind: kind,
    });
});

DATA.edges.forEach(e => {
    const src = String(e.source), tgt = String(e.target);
    if (!graph.hasEdge(src, tgt)) {
        const ek = edgeKind(src, tgt);
        graph.addEdge(src, tgt, { size: 0.5, edgeKind: ek });
    }
});

// Now classify connectedness and set colors (requires edges to exist)
graph.forEachNode((id, attr) => {
    if (attr.isMeta) return;
    const cc = classifyConnectedness(id);
    const color = CONN_COLORS[cc];
    graph.setNodeAttribute(id, "connClass", cc);
    graph.setNodeAttribute(id, "color", color);
    graph.setNodeAttribute(id, "origColor", color);
});

// Tag recursive edges: if A→B and B→A both exist, both become EDGE_RECURSIVE
graph.forEachEdge((edge, attr, src, tgt) => {
    if (attr.edgeKind !== EDGE_CONTROL_FLOW) return;
    if (graph.hasEdge(tgt, src)) {
        graph.setEdgeAttribute(edge, "edgeKind", EDGE_RECURSIVE);
    }
});

// ---- Force layout with galaxy gravity ----
function forceLayout(g, iterations) {
    const nodeArr = [];
    const idxMap = {};
    g.forEachNode((id, a) => {
        idxMap[id] = nodeArr.length;
        // Gravity target: hierarchical vertex position
        const vtx = nodeVertices[id];
        const gc = galaxyCenters[a.galaxyKind];
        nodeArr.push({
            id, x: a.x, y: a.y, dx: 0, dy: 0, sz: a.size,
            fixed: !!a.fixed,
            gx: vtx ? vtx.x : (gc ? gc.x : 0),
            gy: vtx ? vtx.y : (gc ? gc.y : 0),
            gk: a.galaxyKind,
            isMeta: !!a.isMeta,
        });
    });
    const edgeArr = [];
    g.forEachEdge((_, __, src, tgt) => {
        if (idxMap[src] !== undefined && idxMap[tgt] !== undefined)
            edgeArr.push([idxMap[src], idxMap[tgt]]);
    });
    const N = nodeArr.length;
    const kr = 200, ka = 0.005, kg = 0.1, kgal = 0.35;
    // Overlap prevention: minimum separation = sum of radii * factor
    const overlapFactor = 2.5;

    for (let it = 0; it < iterations; it++) {
        for (let i = 0; i < N; i++) { nodeArr[i].dx = 0; nodeArr[i].dy = 0; }

        // Repulsion + overlap prevention
        for (let i = 0; i < N; i++) {
            for (let j = i + 1; j < N; j++) {
                let dx = nodeArr[i].x - nodeArr[j].x;
                let dy = nodeArr[i].y - nodeArr[j].y;
                let d2 = dx * dx + dy * dy || 1;
                let d = Math.sqrt(d2);
                // Standard repulsion (1/d^2)
                let f = kr * (nodeArr[i].sz + nodeArr[j].sz) / d2;
                // Overlap prevention: strong extra repulsion when nodes overlap
                const minSep = (nodeArr[i].sz + nodeArr[j].sz) * overlapFactor;
                if (d < minSep) {
                    // Linear ramp: strongest when d=0, fades at d=minSep
                    f += kr * 2 * (1 - d / minSep);
                }
                let fx = dx / d * f, fy = dy / d * f;
                nodeArr[i].dx += fx; nodeArr[i].dy += fy;
                nodeArr[j].dx -= fx; nodeArr[j].dy -= fy;
            }
        }

        // Attraction along edges — only within the same galaxy
        for (const [si, ti] of edgeArr) {
            // Skip cross-galaxy edges: they pull nodes out of their galaxies
            if (nodeArr[si].gk !== nodeArr[ti].gk) continue;
            let dx = nodeArr[ti].x - nodeArr[si].x;
            let dy = nodeArr[ti].y - nodeArr[si].y;
            let d = Math.sqrt(dx * dx + dy * dy) || 1;
            let f = ka * d;
            let fx = dx / d * f, fy = dy / d * f;
            nodeArr[si].dx += fx; nodeArr[si].dy += fy;
            nodeArr[ti].dx -= fx; nodeArr[ti].dy -= fy;
        }

        // Center gravity (weak)
        for (const n of nodeArr) {
            let d = Math.sqrt(n.x * n.x + n.y * n.y) || 1;
            n.dx -= kg * n.x / d;
            n.dy -= kg * n.y / d;
        }

        // Crate vertex gravity: pull each node toward its crate's polygon vertex
        // Stronger for nodes farther from vertex (quadratic ramp)
        for (const n of nodeArr) {
            if (n.isMeta) continue;
            let dx = n.gx - n.x;
            let dy = n.gy - n.y;
            let dist = Math.sqrt(dx * dx + dy * dy) || 1;
            // Base spring + quadratic term for outlier correction
            let strength = kgal + 0.0005 * dist;
            n.dx += dx * strength;
            n.dy += dy * strength;
        }

        const speed = Math.max(0.1, 1 - it / iterations);
        for (const n of nodeArr) {
            if (n.fixed) continue;
            let len = Math.sqrt(n.dx * n.dx + n.dy * n.dy) || 1;
            let disp = Math.min(len, 10 * speed);
            n.x += n.dx / len * disp;
            n.y += n.dy / len * disp;
        }
    }

    for (const n of nodeArr) {
        g.setNodeAttribute(n.id, "x", n.x);
        g.setNodeAttribute(n.id, "y", n.y);
    }
}

forceLayout(graph, 500);

