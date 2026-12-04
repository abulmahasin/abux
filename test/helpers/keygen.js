'use strict';
const { utils } = require('ssh2');

/** ssh2 sesekali menghasilkan kunci yang tidak bisa dibaca lagi; ulangi sampai valid (hindari tes flaky). */
module.exports = function genKey(type = 'ed25519') {
  for (let i = 0; i < 6; i++) {
    const pair = utils.generateKeyPairSync(type);
    const a = utils.parseKey(pair.private); const b = utils.parseKey(pair.public);
    if (!(a instanceof Error) && !(b instanceof Error)) return pair;
  }
  throw new Error('gagal membuat kunci uji');
};
