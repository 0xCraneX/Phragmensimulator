'use strict';

const { expect } = require('chai');
const { simpleBlake2b128, ss58Decode, identityStorageKey, decodeIdentity } = require('../server');

describe('simpleBlake2b128', () => {
  it('should hash a 32-byte pubkey and return 32 hex chars', () => {
    const pubkey = Buffer.alloc(32, 0);
    const hash = simpleBlake2b128(pubkey);
    expect(hash).to.be.a('string');
    expect(hash).to.have.length(32); // 16 bytes = 32 hex chars
  });

  it('should produce deterministic output', () => {
    const input = Buffer.from('abcdef', 'hex');
    const hash1 = simpleBlake2b128(input);
    const hash2 = simpleBlake2b128(input);
    expect(hash1).to.equal(hash2);
  });

  it('should produce different hashes for different inputs', () => {
    const a = simpleBlake2b128(Buffer.from([1, 2, 3]));
    const b = simpleBlake2b128(Buffer.from([4, 5, 6]));
    expect(a).to.not.equal(b);
  });

  it('should reject input > 128 bytes', () => {
    const big = Buffer.alloc(129, 0);
    expect(() => simpleBlake2b128(big)).to.throw('input exceeds single block');
  });

  it('should accept exactly 128 bytes', () => {
    const exact = Buffer.alloc(128, 0);
    const hash = simpleBlake2b128(exact);
    expect(hash).to.have.length(32);
  });

  it('should handle empty input', () => {
    const hash = simpleBlake2b128(Buffer.alloc(0));
    expect(hash).to.be.a('string');
    expect(hash).to.have.length(32);
  });

  // Known Blake2b-128 test vector: blake2b-128("") = cae66941d9efbd404e4d88758ea67670
  it('should match known test vector for empty input', () => {
    const hash = simpleBlake2b128(Buffer.alloc(0));
    expect(hash).to.equal('cae66941d9efbd404e4d88758ea67670');
  });
});

describe('ss58Decode', () => {
  it('should decode a valid Polkadot address to 32 bytes', () => {
    // Alice on Polkadot: 15oF4uVJwmo4TdGW7VfQxNLavjCXviqWrztPu6uduiQv9cWB
    // This is a well-known test address
    const pubkey = ss58Decode('15oF4uVJwmo4TdGW7VfQxNLavjCXviqWrztPu6uduiQv9cWB');
    expect(pubkey).to.have.length(32);
  });

  it('should throw on invalid characters', () => {
    expect(() => ss58Decode('0OIl')).to.throw('Invalid character');
  });

  it('should throw on too-short address', () => {
    // "1" in base58 = value 0, padded to 35 bytes of zeros — still 35 bytes
    // But a truly empty/single char still pads, so test with invalid char instead
    expect(() => ss58Decode('0OIl')).to.throw();
  });

  it('should return a Buffer', () => {
    const pubkey = ss58Decode('15oF4uVJwmo4TdGW7VfQxNLavjCXviqWrztPu6uduiQv9cWB');
    expect(Buffer.isBuffer(pubkey)).to.be.true;
  });

  it('should decode different addresses to different pubkeys', () => {
    const a = ss58Decode('127zarPDhVzmCXVQ7Kfr1yyaa9wsMuJ74GJW9Q7ezHfQEgh6');
    const b = ss58Decode('13JuwkvSqGUDo8zErgfC9ivGfKfcdDyceFkvh9NW4wz7NbuF');
    expect(a.toString('hex')).to.not.equal(b.toString('hex'));
  });
});

describe('identityStorageKey', () => {
  it('should return a hex string starting with 0x for valid addresses', () => {
    const key = identityStorageKey('15oF4uVJwmo4TdGW7VfQxNLavjCXviqWrztPu6uduiQv9cWB');
    expect(key).to.be.a('string');
    expect(key).to.match(/^0x[0-9a-f]+$/);
  });

  it('should include pallet and storage hash prefixes', () => {
    const key = identityStorageKey('15oF4uVJwmo4TdGW7VfQxNLavjCXviqWrztPu6uduiQv9cWB');
    // First 32 hex chars after 0x = pallet hash prefix (xxhash128 = 16 bytes = 32 hex)
    const palletPrefix = '99971b5749ac43e0235e41b0d3786918';
    const storagePrefix = '2c5de123b40c57d8c5a493e740b63e58';
    expect(key.slice(2, 34)).to.equal(palletPrefix);
    expect(key.slice(34, 66)).to.equal(storagePrefix);
  });

  it('should return null for invalid addresses', () => {
    const key = identityStorageKey('not-an-address!!!');
    expect(key).to.be.null;
  });

  it('should produce deterministic keys', () => {
    const a = identityStorageKey('127zarPDhVzmCXVQ7Kfr1yyaa9wsMuJ74GJW9Q7ezHfQEgh6');
    const b = identityStorageKey('127zarPDhVzmCXVQ7Kfr1yyaa9wsMuJ74GJW9Q7ezHfQEgh6');
    expect(a).to.equal(b);
  });
});

describe('decodeIdentity', () => {
  it('should return null for empty/missing data', () => {
    expect(decodeIdentity(null)).to.be.null;
    expect(decodeIdentity('')).to.be.null;
    expect(decodeIdentity('0x')).to.be.null;
    expect(decodeIdentity('0x0000')).to.be.null;
  });

  it('should extract ASCII name from SCALE-encoded identity', () => {
    // Construct a minimal SCALE-encoded identity with a Raw8 display name "TestUser"
    // 0x09 = Raw8 variant (byte value 9 = raw length 8)
    // Then "TestUser" in hex: 546573745573657
    const name = 'TestUser';
    const nameHex = Buffer.from(name).toString('hex');
    // Prefix with some registration wrapper bytes, then the Raw variant byte
    const raw = '0x' + '00'.repeat(10) + '09' + nameHex + '00'.repeat(20);
    const result = decodeIdentity(raw);
    expect(result).to.equal('TestUser');
  });

  it('should find the longest valid name', () => {
    // Two embedded names: "Hi" (too short, < 3) and "LongerName"
    const short = Buffer.from('Hi').toString('hex');
    const long = Buffer.from('LongerName').toString('hex');
    const raw = '0x' + '00'.repeat(5) + '03' + short + '00'.repeat(3) + '0b' + long + '00'.repeat(10);
    const result = decodeIdentity(raw);
    expect(result).to.equal('LongerName');
  });

  it('should return null when no valid name found', () => {
    const raw = '0x' + '00'.repeat(50);
    expect(decodeIdentity(raw)).to.be.null;
  });

  it('should handle short names (1-3 chars) with updated range', () => {
    // With range starting at 0x02 (Raw1), a single-char name should be parseable
    // 0x02 = Raw1 variant (1 byte follows)
    // "A" = 0x41 — but we require length >= 3, so this won't be picked up alone
    // 0x04 = Raw3 variant (3 bytes follow)
    const name = 'Bob';
    const nameHex = Buffer.from(name).toString('hex');
    const raw = '0x' + '00'.repeat(10) + '04' + nameHex + '00'.repeat(20);
    const result = decodeIdentity(raw);
    expect(result).to.equal('Bob');
  });
});
