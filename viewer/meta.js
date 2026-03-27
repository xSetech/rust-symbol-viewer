// SPDX-License-Identifier: CC0-1.0
// ---- Summary mode: crate meta-nodes ----
const crateMetaIds = {};
const crateNodes = {};
graph.forEachNode((id, attr) => {
    if (attr.isMeta) return;
    const c = attr.crate;
    if (!crateNodes[c]) crateNodes[c] = [];
    crateNodes[c].push(id);
});

const crateCrossEdges = {};
graph.forEachEdge((_, __, src, tgt) => {
    const sc = graph.getNodeAttribute(src, "crate");
    const tc = graph.getNodeAttribute(tgt, "crate");
    if (sc !== tc) {
        const key = sc + "|" + tc;
        crateCrossEdges[key] = (crateCrossEdges[key] || 0) + 1;
    }
});

// Compute total code size per crate for sizing meta-nodes
const crateCodeSize = {};
for (const [crate, ids] of Object.entries(crateNodes)) {
    let total = 0;
    for (const id of ids) total += graph.getNodeAttribute(id, "codeSize") || 0;
    crateCodeSize[crate] = total;
}
const allCrateSizes = Object.values(crateCodeSize).filter(s => s > 0);
const maxCrateSize = allCrateSizes.length ? Math.max(...allCrateSizes) : 1;
const minCrateSize = allCrateSizes.length ? Math.min(...allCrateSizes) : 1;

function metaNodeSize(totalCodeSize) {
    if (totalCodeSize <= 0) return NODE_SIZE_DEFAULT;
    const logMin = Math.log(minCrateSize);
    const logMax = Math.log(maxCrateSize);
    const logRange = logMax - logMin || 1;
    const t = (Math.log(totalCodeSize) - logMin) / logRange;
    return NODE_SIZE_MIN + t * (NODE_SIZE_MAX - NODE_SIZE_MIN);
}

for (const [crate, ids] of Object.entries(crateNodes)) {
    let cx = 0, cy = 0;
    for (const id of ids) {
        cx += graph.getNodeAttribute(id, "x");
        cy += graph.getNodeAttribute(id, "y");
    }
    cx /= ids.length; cy /= ids.length;
    const metaId = "meta_" + crate;
    crateMetaIds[crate] = metaId;
    const totalCode = crateCodeSize[crate];
    const sz = metaNodeSize(totalCode);
    graph.addNode(metaId, {
        label: crate + " (" + ids.length + ")",
        fullLabel: crate,
        x: cx, y: cy,
        size: sz,
        color: getCrateColor(crate),
        origColor: getCrateColor(crate),
        origSize: sz,
        symType: "crate", symKind: "crate", connClass: "na",
        crate: crate, addr: "", mangled: "", codeSize: totalCode,
        inDegree: 0, outDegree: 0, degree: 0,
        component: -1, componentSize: ids.length,
        external: false, isMeta: true, hidden: true,
        galaxyKind: "stdlib",
    });
}

const metaEdgeKeys = new Set();
for (const [key, count] of Object.entries(crateCrossEdges)) {
    const [sc, tc] = key.split("|");
    const srcMeta = crateMetaIds[sc], tgtMeta = crateMetaIds[tc];
    if (srcMeta && tgtMeta && !metaEdgeKeys.has(key)) {
        metaEdgeKeys.add(key);
        graph.addEdge(srcMeta, tgtMeta, {
            size: Math.max(0.5, Math.log2(count + 1)),
            metaEdge: true, hidden: true, crossCount: count,
        });
    }
}
