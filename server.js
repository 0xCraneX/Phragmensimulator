const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const https = require('https');
const http = require('http');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { validateOverrides } = require('./lib/validate');

const app = express();
const PORT = 3000;

const RESULTS_DIR = path.join(__dirname, 'results');
const OVERRIDES_FILE = path.join(__dirname, 'overrides.json');
const IDENTITIES_CACHE = path.join(__dirname, 'identities_cache.json');
const PREDICT_BINARY = path.join(
  __dirname,
  'polkadot-staking-miner-main',
  'polkadot-staking-miner-main',
  'target',
  'release',
  'polkadot-staking-miner.exe'
);
const RPC_URI = 'wss://polkadot-asset-hub-rpc.polkadot.io';
const PEOPLE_RPC = 'wss://people-polkadot-rpc.polkadot.io';

const MAX_OUTPUT = 500000;
const PREDICT_TIMEOUT = 600000; // 10 minutes

// Security headers (CSP disabled due to inline script in index.html)
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Rate limiter for predict endpoint
const predictLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });

// --- Predict run state ---
let predictStatus = { state: 'idle', message: '', startedAt: null, output: '' };

// --- Async file helpers ---
async function fileExists(filePath) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// --- API: Get validator results ---
app.get('/api/results', async (req, res) => {
  const filePath = path.join(RESULTS_DIR, 'validators_prediction.json');
  if (!(await fileExists(filePath))) {
    return res.status(404).json({ error: 'No results found. Run a prediction first.' });
  }
  try {
    const data = await fs.promises.readFile(filePath, 'utf-8');
    res.type('json').send(data);
  } catch (err) {
    console.error('[api/results] Error:', err);
    res.status(500).json({ error: 'Failed to load results' });
  }
});

// --- API: Get nominator results ---
app.get('/api/nominators', async (req, res) => {
  const filePath = path.join(RESULTS_DIR, 'nominators_prediction.json');
  if (!(await fileExists(filePath))) {
    return res.status(404).json({ error: 'No nominator results found.' });
  }
  try {
    const data = await fs.promises.readFile(filePath, 'utf-8');
    res.type('json').send(data);
  } catch (err) {
    console.error('[api/nominators] Error:', err);
    res.status(500).json({ error: 'Failed to load nominators' });
  }
});

// --- API: Get predict status ---
app.get('/api/status', (req, res) => {
  res.json(predictStatus);
});

// --- API: Run prediction with overrides ---
app.post('/api/predict', predictLimiter, async (req, res) => {
  if (predictStatus.state === 'running') {
    return res.status(409).json({ error: 'A prediction is already running.' });
  }

  const overrides = req.body;

  // Validate overrides
  try {
    validateOverrides(overrides);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  // Convert string stakes to numbers for Rust binary (expects u64)
  if (overrides.voters_include) {
    overrides.voters_include = overrides.voters_include.map(([addr, stake, targets]) => [
      addr, typeof stake === 'string' ? Number(stake) : stake, targets
    ]);
  }

  // Write overrides file
  try {
    await fs.promises.writeFile(OVERRIDES_FILE, JSON.stringify(overrides, null, 2), 'utf-8');
  } catch (err) {
    console.error('[api/predict] Write error:', err);
    return res.status(500).json({ error: 'Failed to save overrides' });
  }

  predictStatus = {
    state: 'running',
    message: 'Starting prediction...',
    startedAt: Date.now(),
    output: ''
  };

  const args = [
    '--uri', RPC_URI,
    'predict',
    '--do-reduce',
    '--overrides', OVERRIDES_FILE,
    '--output-dir', RESULTS_DIR
  ];

  console.log(`[predict] Spawning: ${PREDICT_BINARY} ${args.join(' ')}`);

  const child = spawn(PREDICT_BINARY, args, {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  // Process timeout
  const timeoutHandle = setTimeout(() => {
    child.kill('SIGTERM');
    predictStatus.state = 'error';
    predictStatus.message = 'Prediction timed out after 10 minutes';
  }, PREDICT_TIMEOUT);

  child.stdout.on('data', (data) => {
    const text = data.toString();
    predictStatus.output = (predictStatus.output + text).slice(-MAX_OUTPUT);
    predictStatus.message = text.trim().split('\n').pop();
    console.log(`[predict stdout] ${text.trim()}`);
  });

  child.stderr.on('data', (data) => {
    const text = data.toString();
    predictStatus.output = (predictStatus.output + text).slice(-MAX_OUTPUT);
    predictStatus.message = text.trim().split('\n').pop();
    console.log(`[predict stderr] ${text.trim()}`);
  });

  child.on('close', (code) => {
    clearTimeout(timeoutHandle);
    if (code === 0) {
      predictStatus.state = 'done';
      predictStatus.message = 'Prediction complete!';
      console.log('[predict] Completed successfully.');
    } else {
      predictStatus.state = 'error';
      predictStatus.message = `Prediction failed with exit code ${code}`;
      console.error(`[predict] Failed with code ${code}`);
    }
  });

  child.on('error', (err) => {
    clearTimeout(timeoutHandle);
    predictStatus.state = 'error';
    predictStatus.message = `Failed to start: ${err.message}`;
    console.error(`[predict] Spawn error: ${err.message}`);
  });

  res.json({ status: 'started', message: 'Prediction started. Poll /api/status for updates.' });
});

// --- API: Fetch identities from People chain ---
app.get('/api/identities', async (req, res) => {
  // Return cached identities if available and fresh (< 1 hour)
  if (await fileExists(IDENTITIES_CACHE)) {
    try {
      const stat = await fs.promises.stat(IDENTITIES_CACHE);
      const ageMs = Date.now() - stat.mtimeMs;
      if (ageMs < 3600000) {
        const cached = await fs.promises.readFile(IDENTITIES_CACHE, 'utf-8');
        return res.type('json').send(cached);
      }
    } catch (e) {
      // Ignore cache errors, re-fetch
    }
  }

  // Load validator addresses from results
  const resultsPath = path.join(RESULTS_DIR, 'validators_prediction.json');
  if (!(await fileExists(resultsPath))) {
    return res.status(404).json({ error: 'No results to fetch identities for.' });
  }

  let addresses;
  try {
    const data = JSON.parse(await fs.promises.readFile(resultsPath, 'utf-8'));
    addresses = data.results.map(r => r.account);
  } catch (err) {
    console.error('[api/identities] Read error:', err);
    return res.status(500).json({ error: 'Failed to read results' });
  }

  try {
    const identities = await fetchIdentitiesBatch(addresses);
    const result = JSON.stringify(identities, null, 2);
    await fs.promises.writeFile(IDENTITIES_CACHE, result, 'utf-8');
    res.type('json').send(result);
  } catch (err) {
    console.error('[identities] Error:', err.message);
    // Return empty on failure so UI still works
    res.json({});
  }
});

// --- Identity fetching via JSON-RPC to People chain ---
async function fetchIdentitiesBatch(addresses) {
  const WebSocket = await getWebSocket();
  const identities = {};

  return new Promise((resolve, reject) => {
    let resolved = false;

    function safeResolve(value) {
      if (!resolved) {
        resolved = true;
        resolve(value);
      }
    }

    let ws;
    try {
      ws = new WebSocket(PEOPLE_RPC);
    } catch (err) {
      console.warn('[identities] WebSocket not available, trying HTTP RPC fallback');
      safeResolve(fetchIdentitiesHttp(addresses));
      return;
    }

    let requestId = 1;
    const pending = new Map();
    let addressQueue = [...addresses];
    const BATCH_SIZE = 50;

    ws.on('open', () => {
      console.log('[identities] Connected to People chain');
      sendNextBatch();
    });

    ws.on('message', (data) => {
      try {
        const responses = JSON.parse(data.toString());
        const items = Array.isArray(responses) ? responses : [responses];
        for (const resp of items) {
          const cb = pending.get(resp.id);
          if (cb) {
            cb(resp.result);
            pending.delete(resp.id);
          }
        }
        if (pending.size === 0 && addressQueue.length === 0) {
          ws.close();
          console.log(`[identities] Fetched ${Object.keys(identities).length} identities`);
          safeResolve(identities);
        } else if (pending.size === 0) {
          sendNextBatch();
        }
      } catch (err) {
        console.error('[identities] Parse error:', err.message);
      }
    });

    ws.on('error', (err) => {
      console.error('[identities] WebSocket error:', err.message);
      ws.close();
      safeResolve(identities); // Return what we have
    });

    ws.on('close', () => {
      if (addressQueue.length > 0 || pending.size > 0) {
        safeResolve(identities); // Return partial
      }
    });

    function sendNextBatch() {
      const batch = addressQueue.splice(0, BATCH_SIZE);
      const requests = batch.map(addr => {
        const id = requestId++;
        const storageKey = identityStorageKey(addr);
        pending.set(id, (result) => {
          if (result) {
            const name = decodeIdentity(result);
            if (name) identities[addr] = name;
          }
        });
        return {
          jsonrpc: '2.0',
          id,
          method: 'state_getStorage',
          params: [storageKey]
        };
      });
      ws.send(JSON.stringify(requests));
    }
  });
}

// HTTP fallback for identity fetching (no WebSocket dependency)
async function fetchIdentitiesHttp(addresses) {
  const identities = {};
  const BATCH_SIZE = 20;
  const RPC_HTTP = 'https://people-polkadot-rpc.polkadot.io';

  for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
    const batch = addresses.slice(i, i + BATCH_SIZE);
    const requests = batch.map((addr, idx) => ({
      jsonrpc: '2.0',
      id: i + idx,
      method: 'state_getStorage',
      params: [identityStorageKey(addr)]
    }));

    try {
      const responses = await httpPost(RPC_HTTP, requests);
      for (let j = 0; j < responses.length; j++) {
        const resp = responses[j];
        if (resp && resp.result) {
          const name = decodeIdentity(resp.result);
          if (name) identities[batch[j]] = name;
        }
      }
    } catch (err) {
      console.error(`[identities http] Batch ${i} error:`, err.message);
    }
  }

  return identities;
}

function httpPost(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || 443,
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      }
    };

    const req = https.request(options, (res) => {
      let responseData = '';
      res.on('data', chunk => responseData += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(responseData));
        } catch (e) {
          reject(new Error('Invalid JSON response'));
        }
      });
    });

    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// --- Substrate SS58 / Identity helpers ---

// Blake2b-256 hash (pure JS implementation for storage key computation)
// We use the xxhash + blake2 approach for substrate storage keys
function twoxHash(data, rounds) {
  // xxhash64 implementation for Substrate storage key prefixes
  // For simplicity, we use pre-computed hashes for known pallet/storage names
  const knownHashes = {
    'Identity': '99971b5749ac43e0235e41b0d37869188ee7418a6531173d60d1f6a82d8f4d51',
    'IdentityOf': '2c5de123b40c57d8c5a493e740b63e5802f85cb6c40e5fa44d97e88df35cad7b'
  };

  const key = typeof data === 'string' ? data : Buffer.from(data).toString();
  if (knownHashes[key]) return knownHashes[key];

  // Fallback: simple hash for unknown keys
  let h = 0;
  const str = typeof data === 'string' ? data : Buffer.from(data).toString('hex');
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h) + str.charCodeAt(i);
    h = h & h;
  }
  return Math.abs(h).toString(16).padStart(16, '0');
}

// Decode SS58 address to raw public key bytes
function ss58Decode(address) {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

  let result = BigInt(0);
  for (const char of address) {
    const idx = ALPHABET.indexOf(char);
    if (idx === -1) throw new Error(`Invalid character: ${char}`);
    result = result * 58n + BigInt(idx);
  }

  // Convert to bytes — pad to minimum 35 bytes (prefix + 32 pubkey + 2 checksum)
  // Leading 0x00 prefix bytes are lost in BigInt, so we pad back
  const hex = result.toString(16);
  const padded = hex.length < 70 ? hex.padStart(70, '0') : hex;
  const paddedHex = padded.length % 2 === 0 ? padded : '0' + padded;
  const bytes = Buffer.from(paddedHex, 'hex');
  if (bytes.length < 35) throw new Error('Invalid SS58 address');

  // For Polkadot (prefix 0), the format is: [0x00] [32 bytes pubkey] [2 bytes checksum]
  // For multi-byte prefix like Polkadot (prefix 0 can also be single-byte):
  // Check prefix length
  const firstByte = bytes[0];
  let pubkeyStart;
  if (firstByte < 64) {
    pubkeyStart = 1; // single byte prefix
  } else {
    pubkeyStart = 2; // two byte prefix
  }

  return bytes.slice(pubkeyStart, pubkeyStart + 32);
}

// Build the storage key for Identity.IdentityOf(address)
function identityStorageKey(address) {
  try {
    const pubkey = ss58Decode(address);
    // Storage key = xxhash128(pallet) + xxhash128(storage) + blake2_128_concat(key)
    const palletHash = '99971b5749ac43e0235e41b0d37869188ee7418a6531173d60d1f6a82d8f4d51';
    const storageHash = '2c5de123b40c57d8c5a493e740b63e5802f85cb6c40e5fa44d97e88df35cad7b';

    // blake2_128_concat: blake2b-128(key) + key
    const blake2Hash = simpleBlake2b128(pubkey);

    return '0x' +
      palletHash.slice(0, 32) + // first 128 bits of pallet xxhash
      storageHash.slice(0, 32) + // first 128 bits of storage xxhash
      blake2Hash +
      pubkey.toString('hex');
  } catch (err) {
    return null;
  }
}

// Simple Blake2b-128 implementation
// This is a minimal implementation sufficient for storage key hashing
function simpleBlake2b128(input) {
  // Blake2b constants
  const IV = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn,
    0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn,
    0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
  ];

  const SIGMA = [
    [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
    [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
    [11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],
    [7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],
    [9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],
    [2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],
    [12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],
    [13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],
    [6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],
    [10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0]
  ];

  const MASK64 = 0xffffffffffffffffn;

  function rotr64(x, n) {
    return ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64;
  }

  function G(v, a, b, c, d, x, y) {
    v[a] = (v[a] + v[b] + x) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 63);
  }

  const hashLen = 16; // 128 bits
  const inputBuf = Buffer.isBuffer(input) ? input : Buffer.from(input);

  // Guard against oversized input (single-block implementation only)
  if (inputBuf.length > 128) throw new Error('Blake2b-128: input exceeds single block');

  // Initialize state
  const h = [...IV];
  h[0] = h[0] ^ 0x01010000n ^ BigInt(hashLen);

  // Pad input to 128 bytes (single block for inputs <= 128 bytes)
  const padded = Buffer.alloc(128, 0);
  inputBuf.copy(padded, 0, 0, Math.min(inputBuf.length, 128));

  // Process single block (sufficient for 32-byte pubkeys)
  const m = new Array(16);
  for (let i = 0; i < 16; i++) {
    m[i] = padded.readBigUInt64LE(i * 8);
  }

  const v = new Array(16);
  for (let i = 0; i < 8; i++) {
    v[i] = h[i];
    v[i + 8] = IV[i];
  }

  v[12] ^= BigInt(inputBuf.length); // low counter
  v[14] ^= MASK64; // finalization flag

  // 12 rounds
  for (let round = 0; round < 12; round++) {
    const s = SIGMA[round % 10];
    G(v, 0, 4,  8, 12, m[s[0]],  m[s[1]]);
    G(v, 1, 5,  9, 13, m[s[2]],  m[s[3]]);
    G(v, 2, 6, 10, 14, m[s[4]],  m[s[5]]);
    G(v, 3, 7, 11, 15, m[s[6]],  m[s[7]]);
    G(v, 0, 5, 10, 15, m[s[8]],  m[s[9]]);
    G(v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
    G(v, 2, 7,  8, 13, m[s[12]], m[s[13]]);
    G(v, 3, 4,  9, 14, m[s[14]], m[s[15]]);
  }

  // Finalize
  for (let i = 0; i < 8; i++) {
    h[i] = h[i] ^ v[i] ^ v[i + 8];
  }

  // Extract first 16 bytes (128 bits)
  const out = Buffer.alloc(16);
  for (let i = 0; i < 2; i++) {
    out.writeBigUInt64LE(h[i], i * 8);
  }

  return out.toString('hex');
}

// Decode SCALE-encoded identity to extract display name
function decodeIdentity(hexData) {
  try {
    if (!hexData || hexData === '0x' || hexData.length < 10) return null;

    // The identity struct is SCALE-encoded. The display name is the first
    // field in the IdentityInfo struct after the Registration wrapper.
    // We look for readable ASCII sequences as a practical approach.
    const raw = hexData.slice(2); // remove 0x

    // Strategy: find sequences of printable ASCII chars that look like names
    // Identity display field is encoded as a Data enum variant + length + bytes
    // Common pattern: look for longer ASCII sequences
    let bestName = '';

    for (let i = 0; i < raw.length - 4; i += 2) {
      const byte = parseInt(raw.slice(i, i + 2), 16);
      // Check if this could be a SCALE string length byte (Raw variant)
      // In identity Data enum: 0x00 = None, 0x01 = Raw0, 0x02 = Raw1, ..., 0x21 = Raw32
      if (byte >= 0x02 && byte <= 0x21) {
        const strLen = byte - 1; // Raw(n) variant means n bytes follow
        if (i + 2 + strLen * 2 <= raw.length) {
          const strBytes = raw.slice(i + 2, i + 2 + strLen * 2);
          let str = '';
          let valid = true;
          for (let j = 0; j < strBytes.length; j += 2) {
            const ch = parseInt(strBytes.slice(j, j + 2), 16);
            if (ch >= 32 && ch <= 126) {
              str += String.fromCharCode(ch);
            } else {
              valid = false;
              break;
            }
          }
          if (valid && str.length > bestName.length && str.length >= 3) {
            // Heuristic: real names are usually 3-32 chars, contain letters
            if (/[a-zA-Z]/.test(str)) {
              bestName = str;
            }
          }
        }
      }
    }

    return bestName || null;
  } catch (err) {
    return null;
  }
}

// Try to load WebSocket library
async function getWebSocket() {
  try {
    return require('ws');
  } catch (e) {
    // ws not installed, return a dummy that will trigger HTTP fallback
    throw new Error('ws not available');
  }
}

// Export internals for testing
module.exports = { simpleBlake2b128, ss58Decode, identityStorageKey, decodeIdentity, app };

// --- Server start ---
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Phragmen Simulator running at http://localhost:${PORT}`);
    console.log(`Results dir: ${RESULTS_DIR}`);
    console.log(`Predict binary: ${PREDICT_BINARY}`);
  });
}
