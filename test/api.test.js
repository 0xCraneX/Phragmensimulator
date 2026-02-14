'use strict';

const { expect } = require('chai');
const { validateOverrides } = require('../lib/validate');

describe('validateOverrides', () => {
  it('should accept a valid overrides object', () => {
    const valid = {
      candidates_include: ['addr1', 'addr2'],
      candidates_exclude: [],
      voters_include: [['voterAddr', '32593040000000000', ['target1', 'target2']]],
      voters_exclude: ['excludeAddr']
    };
    expect(() => validateOverrides(valid)).to.not.throw();
  });

  it('should accept an empty object', () => {
    expect(() => validateOverrides({})).to.not.throw();
  });

  it('should accept partial overrides', () => {
    expect(() => validateOverrides({ candidates_include: ['a'] })).to.not.throw();
  });

  it('should reject null', () => {
    expect(() => validateOverrides(null)).to.throw('must be a JSON object');
  });

  it('should reject arrays', () => {
    expect(() => validateOverrides([])).to.throw('must be a JSON object');
  });

  it('should reject strings', () => {
    expect(() => validateOverrides('test')).to.throw('must be a JSON object');
  });

  it('should reject unknown keys', () => {
    expect(() => validateOverrides({ evil_key: 'value' })).to.throw('Unknown key');
  });

  it('should reject non-array candidates_include', () => {
    expect(() => validateOverrides({ candidates_include: 'not-array' })).to.throw('must be an array');
  });

  it('should reject non-string items in candidates_include', () => {
    expect(() => validateOverrides({ candidates_include: [123] })).to.throw('must be a string');
  });

  it('should reject voters_include with wrong tuple shape', () => {
    expect(() => validateOverrides({ voters_include: [['addr', 'stake']] })).to.throw('tuple');
  });

  it('should reject voters_include with non-string address', () => {
    expect(() => validateOverrides({ voters_include: [[123, 'stake', []]] })).to.throw('address');
  });

  it('should reject voters_include with non-string stake', () => {
    expect(() => validateOverrides({ voters_include: [['addr', 123, []]] })).to.throw('stake');
  });

  it('should reject voters_include with non-array targets', () => {
    expect(() => validateOverrides({ voters_include: [['addr', 'stake', 'not-array']] })).to.throw('targets');
  });

  it('should reject voters_include with non-string target entries', () => {
    expect(() => validateOverrides({ voters_include: [['addr', 'stake', [123]]] })).to.throw('must be a string');
  });
});
