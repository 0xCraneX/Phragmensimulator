# Phragmen Election Simulator

Visualize and simulate Polkadot NPoS validator elections. Shows 600 validators ranked by stake, lets you simulate nomination overrides and run capacity tests to see how many validators a nomination pool can sustain.

## Quick Start

```bash
npm install
npm start
# Open http://localhost:3000
```

## Prediction Binary

The simulate/predict feature requires the [polkadot-staking-miner](https://github.com/paritytech/polkadot-staking-miner) Rust binary.

### Build from source

```bash
git clone https://github.com/nickvdyck/polkadot-staking-miner.git
cd polkadot-staking-miner
cargo build --release
```

The binary will be at `target/release/polkadot-staking-miner`.

### Configure binary path

In `server.js`, update `PREDICT_BINARY` to point to your compiled binary:

```js
const PREDICT_BINARY = '/path/to/polkadot-staking-miner';
```

### RPC endpoint

The default RPC endpoint is `wss://polkadot-asset-hub-rpc.polkadot.io`. To use a faster/closer node, update `RPC_URI` in `server.js`:

```js
const RPC_URI = 'wss://your-node-endpoint';
```

## Architecture

- `server.js` — Express server with API endpoints
- `public/index.html` — Single-page app (inline CSS/JS)
- `lib/validate.js` — Override validation

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/results` | Validator election results |
| GET | `/api/nominators` | Nominator allocations |
| GET | `/api/identities` | Validator display names (from People chain) |
| GET | `/api/status` | Prediction run status |
| POST | `/api/predict` | Run prediction with overrides |

## Systemd Service

```ini
[Unit]
Description=Phragmen Election Simulator
After=network.target

[Service]
Type=simple
User=youruser
WorkingDirectory=/path/to/Phragmensimulator
ExecStart=/usr/bin/node server.js
Restart=on-failure
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```
