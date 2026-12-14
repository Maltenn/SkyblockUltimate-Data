// Creates the Ed25519 key pair that signs published data. Run once, by Marc, on his own PC:
//   node tools/keygen.mjs
// It writes sbu-data-signing.key (git-ignored). Put its whole content into the GitHub secret
// SBU_DATA_SIGNING_KEY of this repository, then delete the file or keep it in a password manager.
// The printed public key goes into the mod: core/src/main/resources/skyblockultimate/data-keys.txt
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const file = 'sbu-data-signing.key';
if (existsSync(file)) {
  console.error(`${file} already exists; refusing to overwrite a signing key.`);
  process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
console.log(`Private key written to ${file}. Public key (one line, for the mod):`);
console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
