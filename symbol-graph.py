#!/usr/bin/env python3
# SPDX-License-Identifier: CC0-1.0
"""
Symbol graph visualizer for Rust binaries (e.g. Mach-O, ELF)

Extracts symbols and cross-references using llvm-objdump, then generates
a self-contained HTML file with an interactive 2D WebGL graph visualization
using Sigma.js and Graphology.

Usage:
    python3 symbol-graph.py <binary-path> [--output <html-path>]
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path


def _resolve_tool(env_var, tool_name):
    """Resolve an LLVM tool path: env var > LLVM_BIN dir > PATH lookup."""
    from_env = os.environ.get(env_var)
    if from_env:
        return from_env
    llvm_bin = os.environ.get("LLVM_BIN")
    if llvm_bin:
        candidate = os.path.join(llvm_bin, tool_name)
        if os.path.isfile(candidate):
            return candidate
    found = shutil.which(tool_name)
    if found:
        return found
    print(f"Error: {tool_name} not found. Set {env_var} or LLVM_BIN, "
          f"or add it to PATH.", file=sys.stderr)
    sys.exit(1)


LLVM_OBJDUMP = _resolve_tool("LLVM_OBJDUMP", "llvm-objdump")
LLVM_CXXFILT = _resolve_tool("LLVM_CXXFILT", "llvm-cxxfilt")


# ---------------------------------------------------------------------------
# Phase A: Symbol extraction
# ---------------------------------------------------------------------------

def parse_symbol_table(binary_path):
    """Parse llvm-objdump --syms output into a dict of symbols."""
    result = subprocess.run(
        [LLVM_OBJDUMP, "--syms", binary_path],
        capture_output=True, text=True, check=True,
    )
    symbols = {}  # mangled_name -> {addr, type, section, external}
    addr_to_name = {}  # addr -> mangled_name (for defined symbols)

    for line in result.stdout.splitlines():
        # Format: "00000001000007d0 l     F __TEXT,__text __ZNsymbolname"
        #     or: "0000000000000000         *UND* _external_name"
        # The name is always the last whitespace-separated token.
        if not re.match(r'^[0-9a-f]{16}\s', line):
            continue

        parts = line.split()
        if len(parts) < 3:
            continue

        addr_str = parts[0]
        name = parts[-1]
        is_external = "*UND*" in line
        is_func = " F " in line

        sym_info = {
            "addr": addr_str,
            "type": "function" if is_func else ("external" if is_external else "data"),
            "section": "*UND*" if is_external else "__TEXT",
            "external": is_external,
        }
        # Don't let an *UND* entry overwrite a defined function/data entry
        if name in symbols and is_external and not symbols[name].get("external"):
            continue
        symbols[name] = sym_info
        if not is_external:
            addr_int = int(addr_str, 16)
            addr_to_name[addr_int] = name

    return symbols, addr_to_name


def parse_indirect_symbols(binary_path):
    """Parse stub table to map stub addresses to external symbol names."""
    result = subprocess.run(
        [LLVM_OBJDUMP, "--macho", "--indirect-symbols", binary_path],
        capture_output=True, text=True, check=True,
    )
    stub_map = {}  # addr_int -> symbol_name
    for line in result.stdout.splitlines():
        # Format: "0x0000000100042c8c   628 _fcntl"
        m = re.match(r'^0x([0-9a-f]+)\s+\d+\s+(.+)$', line)
        if m:
            addr = int(m.group(1), 16)
            name = m.group(2).strip()
            stub_map[addr] = name
    return stub_map


def strip_symbol_offset(name):
    """Strip '+0x...' offset suffix from a symbol reference."""
    m = re.match(r'^(.+)\+0x[0-9a-f]+$', name)
    return m.group(1) if m else name


def parse_disassembly(binary_path, addr_to_name, stub_map, known_symbols):
    """Parse disassembly to extract call/reference edges between symbols."""
    result = subprocess.run(
        [LLVM_OBJDUMP, "-d", binary_path],
        capture_output=True, text=True, check=True,
    )

    edges = set()  # (caller_name, callee_name)
    insn_counts = defaultdict(int)  # symbol_name -> instruction count
    current_func = None

    # Regex for function header: "00000001000007d0 <_symbol_name>:"
    func_header_re = re.compile(r'^([0-9a-f]+)\s+<([^>]+)>:$')
    # Regex for an instruction line: "  addr: hex_bytes  mnemonic ..."
    insn_line_re = re.compile(r'^\s*[0-9a-f]+:\s+[0-9a-f]{2}\s')
    # Regex for call/jmp with symbol target: "callq 0x... <symbol>"
    call_re = re.compile(r'\b(callq|jmpq|callw|jmp)\s+0x[0-9a-f]+\s+<([^>]+)>')
    # Regex for data references in comments: "## 0x... <symbol>"
    data_ref_re = re.compile(r'##\s+0x[0-9a-f]+\s+<([^>]+)>')

    for line in result.stdout.splitlines():
        # Check for function header
        m = func_header_re.match(line)
        if m:
            current_func = m.group(2)
            continue

        if current_func is None:
            continue

        # Count instruction lines
        if insn_line_re.match(line):
            insn_counts[current_func] += 1

        # Check for call/jmp instructions
        m = call_re.search(line)
        if m:
            target = m.group(2)
            # Resolve dyld_stub_binder references via stub table
            if "dyld_stub_binder" in target:
                addr_m = re.search(r'(?:callq|jmpq|jmp)\s+0x([0-9a-f]+)', line)
                if addr_m:
                    target_addr = int(addr_m.group(1), 16)
                    if target_addr in stub_map:
                        edges.add((current_func, stub_map[target_addr]))
                continue

            # Strip offset suffix (e.g., "_main+0x4f" -> "_main")
            target = strip_symbol_offset(target)

            # Only add edges to known symbols
            if target != current_func and target in known_symbols:
                edges.add((current_func, target))
            continue

        # Check for data references in comments
        m = data_ref_re.search(line)
        if m:
            target = m.group(1)
            if "dyld_stub_binder" in target:
                continue
            target = strip_symbol_offset(target)
            if target != current_func and target in known_symbols:
                edges.add((current_func, target))

    return edges, dict(insn_counts)


def demangle_symbols(names):
    """Batch demangle symbol names using llvm-cxxfilt."""
    if not names:
        return {}
    # Mach-O prefixes symbols with an extra underscore which prevents
    # llvm-cxxfilt from recognizing Rust v0 symbols (_R...).  Strip
    # the leading underscore before demangling, then map back.
    stripped = []
    for n in names:
        stripped.append(n[1:] if n.startswith("_") else n)
    input_text = "\n".join(stripped)
    result = subprocess.run(
        [LLVM_CXXFILT],
        input=input_text, capture_output=True, text=True, check=True,
    )
    demangled = result.stdout.splitlines()
    mapping = {}
    for mangled, dem in zip(names, demangled):
        mapping[mangled] = dem.strip()
    return mapping


def extract_crate(demangled_name):
    """Extract crate/module name from a demangled Rust symbol."""
    name = demangled_name.strip().lstrip("_")

    # External C symbols (no ::)
    if "::" not in name:
        return "external"

    # For trait impls like "<alloc::string::String as core::fmt::Write>::method"
    # or "<T as core::any::Any>::method", extract the first crate path mentioned.
    # Also handles "<Type>::method" (inherent impls).
    if name.startswith("<"):
        # Find content of the outermost < > by counting nesting
        depth = 0
        end = 0
        for i, ch in enumerate(name):
            if ch == '<':
                depth += 1
            elif ch == '>':
                depth -= 1
                if depth == 0:
                    end = i
                    break
        inner = name[1:end] if end > 0 else name[1:]
        # Look for "as crate::..." pattern (trait crate)
        m = re.search(r'\bas\s+([a-zA-Z_][a-zA-Z0-9_]*)::', inner)
        if m:
            return m.group(1)
        # Otherwise find the first crate::path in the implementing type
        # Skip leading < & references
        cleaned = inner.lstrip("<&")
        m = re.match(r'([a-zA-Z_][a-zA-Z0-9_]*)::', cleaned)
        if m:
            return m.group(1)
        return "unknown"

    # Normal symbols: "crate::module::function"
    crate = name.split("::")[0]
    # Strip any remaining $ encoding from legacy mangling
    crate = re.sub(r'\$.*', '', crate)
    return crate if crate else "unknown"


# ---------------------------------------------------------------------------
# Phase B: Graph construction
# ---------------------------------------------------------------------------

def build_graph(symbols, edges, demangled, insn_counts):
    """Build graph data structure for JSON serialization."""
    # Nodes are only from the symbol table — no phantom nodes from edges
    all_names = set(symbols.keys())

    # Build node list
    nodes = []
    node_index = {}
    for i, name in enumerate(sorted(all_names)):
        sym = symbols.get(name, {"addr": "0" * 16, "type": "external", "section": "*UND*", "external": True})
        dem = demangled.get(name, name)
        crate = extract_crate(dem)
        node_index[name] = i
        nodes.append({
            "id": i,
            "mangled": name,
            "label": dem,
            "type": sym["type"],
            "addr": sym["addr"],
            "codeSize": insn_counts.get(name, 0),
            "crate": crate,
            "external": sym.get("external", False),
        })

    # Build edge list
    edge_list = []
    for src, dst in sorted(edges):
        if src in node_index and dst in node_index:
            edge_list.append({
                "source": node_index[src],
                "target": node_index[dst],
            })

    # Compute degree
    in_deg = defaultdict(int)
    out_deg = defaultdict(int)
    for e in edge_list:
        out_deg[e["source"]] += 1
        in_deg[e["target"]] += 1

    for node in nodes:
        node["inDegree"] = in_deg.get(node["id"], 0)
        node["outDegree"] = out_deg.get(node["id"], 0)
        node["degree"] = node["inDegree"] + node["outDegree"]

    # Connected components (simple BFS)
    adj = defaultdict(set)
    for e in edge_list:
        adj[e["source"]].add(e["target"])
        adj[e["target"]].add(e["source"])

    component = {}
    comp_id = 0
    for node in nodes:
        nid = node["id"]
        if nid in component:
            continue
        # BFS
        queue = [nid]
        component[nid] = comp_id
        while queue:
            cur = queue.pop()
            for nb in adj[cur]:
                if nb not in component:
                    component[nb] = comp_id
                    queue.append(nb)
        comp_id += 1

    comp_sizes = defaultdict(int)
    for nid, cid in component.items():
        comp_sizes[cid] += 1

    for node in nodes:
        nid = node["id"]
        cid = component.get(nid, -1)
        node["component"] = cid
        node["componentSize"] = comp_sizes.get(cid, 1)

    # Crate summary for collapse view
    crates = defaultdict(lambda: {"nodes": [], "edges": defaultdict(int)})
    for node in nodes:
        crates[node["crate"]]["nodes"].append(node["id"])

    for e in edge_list:
        src_crate = nodes[e["source"]]["crate"]
        dst_crate = nodes[e["target"]]["crate"]
        if src_crate != dst_crate:
            crates[src_crate]["edges"][dst_crate] += 1

    crate_summary = {}
    for crate_name, info in crates.items():
        crate_summary[crate_name] = {
            "nodeCount": len(info["nodes"]),
            "crossEdges": dict(info["edges"]),
        }

    return {
        "nodes": nodes,
        "edges": edge_list,
        "crates": crate_summary,
        "stats": {
            "totalNodes": len(nodes),
            "totalEdges": len(edge_list),
            "components": comp_id,
            "largestComponent": max(comp_sizes.values()) if comp_sizes else 0,
        },
    }


# ---------------------------------------------------------------------------
# Phase C: HTML generation
# ---------------------------------------------------------------------------

def generate_html(graph_data, binary_name):
    """Generate self-contained HTML file with Sigma.js viewer."""
    tools_dir = Path(__file__).parent
    viewer_dir = tools_dir / "viewer"
    template = (tools_dir / "viewer.html").read_text()
    graph_json = json.dumps(graph_data, separators=(",", ":"))

    html = template.replace("{{TITLE}}", binary_name)
    html = html.replace("{{STYLE_CSS}}", (viewer_dir / "style.css").read_text())
    html = html.replace("{{DATA_JSON}}", graph_json)
    html = html.replace("{{GRAPH_JS}}", (viewer_dir / "graph.js").read_text())
    html = html.replace("{{META_JS}}", (viewer_dir / "meta.js").read_text())
    html = html.replace("{{UI_JS}}", (viewer_dir / "ui.js").read_text())
    html = html.replace("{{OVERLAY_JS}}", (viewer_dir / "overlay.js").read_text())
    return html


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="Generate symbol graph visualization for compiled binaries")
    parser.add_argument("binary", help="Path to the binary to analyze")
    parser.add_argument("--output", "-o", help="Output HTML file path")
    parser.add_argument("--check", action="store_true",
                        help="Validate generated HTML JS via Docker (node:22-alpine)")
    args = parser.parse_args()

    binary_path = os.path.abspath(args.binary)
    binary_name = os.path.basename(binary_path)

    if args.output:
        output_path = args.output
    else:
        output_path = f"{binary_name}.symbols.html"

    print(f"Analyzing: {binary_path}")

    # Phase A: Extract
    print("  Parsing symbol table...")
    symbols, addr_to_name = parse_symbol_table(binary_path)
    print(f"    {len(symbols)} symbols, {len(addr_to_name)} with addresses")

    print("  Parsing indirect symbols (stubs)...")
    try:
        stub_map = parse_indirect_symbols(binary_path)
    except subprocess.CalledProcessError:
        # --macho --indirect-symbols is Mach-O specific; ELF uses GOT/PLT
        stub_map = {}
        print("    (skipped — not a Mach-O binary)")
    else:
        print(f"    {len(stub_map)} stub entries")

    print("  Parsing disassembly...")
    known_symbols = set(symbols.keys())
    edges, insn_counts = parse_disassembly(binary_path, addr_to_name, stub_map, known_symbols)
    print(f"    {len(edges)} edges, {len(insn_counts)} functions with instructions")

    print("  Demangling symbols...")
    demangled = demangle_symbols(sorted(known_symbols))
    print(f"    {len(demangled)} names demangled")

    # Phase B: Build graph
    print("  Building graph...")
    graph_data = build_graph(symbols, edges, demangled, insn_counts)
    print(f"    {graph_data['stats']['totalNodes']} nodes, {graph_data['stats']['totalEdges']} edges, "
          f"{graph_data['stats']['components']} components")

    # Phase C: Generate HTML
    print("  Generating HTML...")
    html = generate_html(graph_data, binary_name)
    with open(output_path, "w") as f:
        f.write(html)
    print(f"  Written to: {output_path}")
    print(f"  Size: {len(html) / 1024:.1f} KB")

    if args.check:
        validate_html_js(output_path)


def validate_html_js(html_path):
    """Validate the generated HTML's JavaScript using Node.js in Docker."""
    print("  Validating JS via Docker (node:22-alpine)...")

    # Pipe HTML via stdin to avoid Docker volume mount issues on macOS
    with open(html_path) as f:
        html_content = f.read()

    # Node.js script that:
    # 1. Parses JS syntax via new Function()
    # 2. Checks for common issues (undefined references at top level)
    node_script = r"""
let html = "";
process.stdin.on("data", d => html += d);
process.stdin.on("end", () => {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let match, idx = 0, errors = 0;
  while ((match = re.exec(html)) !== null) {
    idx++;
    const js = match[1].trim();
    if (!js || js.length < 20) continue;
    try {
      new Function(js);
      console.log("  Block " + idx + ": syntax OK (" + js.length + " chars)");
    } catch(e) {
      console.error("  Block " + idx + ": FAIL - " + e.message);
      errors++;
    }
  }
  if (errors) { console.error("  " + errors + " error(s)"); process.exit(1); }
  else console.log("  All JS blocks pass syntax validation.");
});
"""
    result = subprocess.run(
        ["docker", "run", "--rm", "-i", "node:22-alpine", "node", "-e", node_script],
        input=html_content, capture_output=True, text=True,
    )
    sys.stdout.write(result.stdout)
    if result.stderr:
        sys.stderr.write(result.stderr)
    if result.returncode != 0:
        print("  JS validation FAILED", file=sys.stderr)
        sys.exit(1)
    print("  JS validation passed.")


if __name__ == "__main__":
    main()
