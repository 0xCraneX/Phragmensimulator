'use strict';

const ALLOWED_KEYS = new Set([
  'candidates_include',
  'candidates_exclude',
  'voters_include',
  'voters_exclude'
]);

function validateOverrides(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Overrides must be a JSON object');
  }

  for (const key of Object.keys(data)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Unknown key: ${key}`);
    }
  }

  for (const key of ['candidates_include', 'candidates_exclude', 'voters_exclude']) {
    if (data[key] !== undefined) {
      if (!Array.isArray(data[key])) {
        throw new Error(`${key} must be an array`);
      }
      for (let i = 0; i < data[key].length; i++) {
        if (typeof data[key][i] !== 'string') {
          throw new Error(`${key}[${i}] must be a string`);
        }
      }
    }
  }

  if (data.voters_include !== undefined) {
    if (!Array.isArray(data.voters_include)) {
      throw new Error('voters_include must be an array');
    }
    for (let i = 0; i < data.voters_include.length; i++) {
      const entry = data.voters_include[i];
      if (!Array.isArray(entry) || entry.length !== 3) {
        throw new Error(`voters_include[${i}] must be a [address, stake, targets] tuple`);
      }
      if (typeof entry[0] !== 'string') {
        throw new Error(`voters_include[${i}][0] (address) must be a string`);
      }
      if (typeof entry[1] !== 'string') {
        throw new Error(`voters_include[${i}][1] (stake) must be a string`);
      }
      if (!Array.isArray(entry[2])) {
        throw new Error(`voters_include[${i}][2] (targets) must be an array`);
      }
      for (let j = 0; j < entry[2].length; j++) {
        if (typeof entry[2][j] !== 'string') {
          throw new Error(`voters_include[${i}][2][${j}] must be a string`);
        }
      }
    }
  }
}

module.exports = { validateOverrides };
