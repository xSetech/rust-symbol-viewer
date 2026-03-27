# Rust Symbol Viewer

This is an interactive visualization of the call-graph of Rust binaries
implemented as a self-contained HTML file with a WebGL graph powered by
[Sigma.js](https://www.sigmajs.org/) and
[Graphology](https://graphology.github.io/).

## Context

I had noticed a fairly basic program compiled to > ~300KB in size, which seemed
wrong. The motivation behind this tool was to explore the symbols that remained
in the binary after enabling LTO and other related optimizations.

### Notes and Project Configuration

This tool was built around a particular Rust project. The utility of this tool
may be affected by the context around that project, which I'll try to document
below.

- Symbols are extracted with `llvm-objdump` and demangled with `llvm-cxxfilt`. LLVM 21 was used.
- The project was built with the Rust nightly compiler, `rustc 1.96.0-nightly (362211dc2 2026-03-24)`,
  which enables Rust's [v0 mangling scheme by default](https://blog.rust-lang.org/2025/11/20/switching-to-v0-mangling-on-nightly/).
- The following Cargo configuration was used (`.cargo/config.toml`).
```toml
[unstable]
build-std = ["std", "panic_abort"]

[build]
rustflags = [
    "-C", "target-cpu=native",
    "-C", "link-arg=-fuse-ld=lld",
    "-C", "link-arg=-Wl,--icf=all",
    "-C", "link-arg=-Wl,-dead_strip",
]
```
- The following snippet of the project configuration was used (`Cargo.toml`):
```toml
cargo-features = ["panic-immediate-abort"]

[profile.release]
lto = true
panic = "immediate-abort"
strip = false
```
- Symbol graph generation was built for and tested with a Mach-O on Intel macOS Sequoia.
- The interface was built for and tested on Safari.

## Setup

### Direct

Install LLVM via your package manager:

```bash
# macOS (Homebrew)
brew install llvm

# Debian/Ubuntu
apt-get install llvm-17
```

Then run the script directly:

```bash
python3 symbol-graph.py ./my-binary
```

## Usage

```
python3 symbol-graph.py <binary-path> [--output <html-path>] [--check]
```

| Flag | Description |
|------|-------------|
| `<binary-path>` | Path to the binary to analyze |
| `--output`, `-o` | Output HTML file path (default: `<name>.symbols.html`) |
| `--check` | Validate generated JS via Docker (`node:22-alpine`) |

## Environment Variables

The script locates LLVM tools in this order: specific env var, `LLVM_BIN`
directory, then `PATH`.

| Variable | Description |
|----------|-------------|
| `LLVM_OBJDUMP` | Full path to `llvm-objdump` |
| `LLVM_CXXFILT` | Full path to `llvm-cxxfilt` |
| `LLVM_BIN` | Directory containing both tools |

```bash
# Example: point to a Homebrew LLVM installation
LLVM_BIN=/opt/homebrew/opt/llvm/bin python3 symbol-graph.py ./my-binary
```

# License

This project is dedicated to the public domain under CC0 1.0 Universal.
You can copy, modify, distribute, and use the work, even for commercial
purposes, without asking permission.

Full license text: ./LICENSE

## Contributions

By submitting a contribution to this project, you agree to license your work
under CC0 1.0 Universal and dedicate it to the public domain.
