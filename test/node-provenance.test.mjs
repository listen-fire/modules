// Proof of what the Node job reads from npm's provenance and from `npm audit signatures --json --include-attestations`
// (scripts/node-provenance.mjs): the repository and the commit come from the signing certificate's own fields, and the
// audit must name the version as verified with a provenance attestation. Offline: no npm, no network.
//
//   node --test test/node-provenance.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLSA, auditCovers, certificateFields, provenanceFacts } from '../scripts/node-provenance.mjs';
import { certificate } from './fixtures/certificate.mjs';

const REPOSITORY = 'https://github.com/acme/scan';
const COMMIT = 'c0ffee'.padEnd(40, '0');
const PURL = 'pkg:npm/%40acme/scan@1.0.0';
const SHA = 'ab'.repeat(64);
const statement = ({ repository = REPOSITORY, commit = COMMIT, subject = [{ name: PURL, digest: { sha512: SHA } }], ...own } = {}) => ({
  _type: 'https://in-toto.io/Statement/v1',
  predicateType: 'https://slsa.dev/provenance/v1',
  subject,
  predicate: { buildDefinition: { externalParameters: { workflow: { repository } }, resolvedDependencies: [{ digest: { gitCommit: commit } }] } },
  ...own,
});
const bundle = (fields) => ({ verificationMaterial: { certificate: { rawBytes: certificate({ repository: REPOSITORY, commit: COMMIT, ...fields }).toString('base64') } } });

test('the certificate\'s fields are read by their object identifiers', () => {
  const fields = certificateFields(certificate({ repository: REPOSITORY, commit: COMMIT }));
  assert.equal(fields.get('1.3.6.1.4.1.57264.1.12'), REPOSITORY);
  assert.equal(fields.get('1.3.6.1.4.1.57264.1.13'), COMMIT);
  assert.equal(fields.get('1.3.6.1.4.1.57264.1.8'), 'https://token.actions.githubusercontent.com');
  assert.throws(() => certificateFields(Buffer.from('a fixture: no certificate')));
});

test('provenance agrees only when the statement is about this file and its text says what its certificate says', () => {
  assert.deepEqual(provenanceFacts({ statement: statement(), bundle: bundle(), purl: PURL, sha512: SHA }), { repository: REPOSITORY, commit: COMMIT, issuer: 'https://token.actions.githubusercontent.com', problems: [] });
  const problems = (s, b, sha = SHA) => provenanceFacts({ statement: s, bundle: b, purl: PURL, sha512: sha }).problems.join('\n');
  assert.match(problems(statement(), bundle(), 'cd'.repeat(64)), /the check expected exactly one: pkg:npm\/%40acme\/scan@1\.0\.0 with the SHA-512 it computed/);
  assert.match(problems(statement({ subject: [{ name: PURL, digest: { sha512: SHA } }, { name: 'pkg:npm/x@1.0.0', digest: { sha512: SHA } }] }), bundle()), /expected exactly one/);
  assert.match(problems(statement({ repository: 'https://github.com/mallory/scan' }), bundle()), /its statement says the repository "https:\/\/github\.com\/mallory\/scan", and its signing certificate says "https:\/\/github\.com\/acme\/scan"/);
  assert.match(problems(statement({ _type: 'https://in-toto.io/Statement/v0.1' }), bundle()), /its statement's own _type is "https:\/\/in-toto\.io\/Statement\/v0\.1"/);
  assert.match(problems(statement({ _type: undefined }), bundle()), /its statement's own _type is null/);
  assert.match(problems(statement({ predicateType: 'https://example.test/other' }), bundle()), /its statement's own predicateType is "https:\/\/example\.test\/other"/);
  assert.match(problems(statement({ predicateType: undefined }), bundle()), /its statement's own predicateType is null/);
  assert.match(problems(statement(), bundle({ commit: null })), /names no source commit/);
  assert.match(problems(statement(), bundle({ issuer: null })), /names the issuer null/);
  assert.match(problems(statement(), {}), /holds no signing certificate the check can read/);
});

test('the audit counts only when its JSON names this version as verified with a provenance attestation', () => {
  const verified = { name: '@acme/scan', version: '1.0.0', attestations: { url: 'x', provenance: { predicateType: SLSA } }, attestationBundles: [{ predicateType: SLSA }] };
  const covers = (answer, status = 0) => auditCovers({ status, stdout: JSON.stringify(answer) }, { name: '@acme/scan', version: '1.0.0' });
  assert.deepEqual(covers({ invalid: [], missing: [], verified: [verified] }), []);
  assert.match(covers({ invalid: [], missing: [], verified: [] }).join('\n'), /does not name @acme\/scan@1\.0\.0 among the packages it verified/);
  assert.match(covers({ invalid: [], missing: [], verified: [{ ...verified, version: '1.0.1' }] }).join('\n'), /does not name/);
  assert.match(covers({ invalid: [], missing: [], verified: [{ ...verified, attestations: { url: 'x' }, attestationBundles: [{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1' }] }] }).join('\n'), /does not name/);
  assert.match(covers({ invalid: [{ name: 'leaf', version: '1.0.0', code: 'EINTEGRITYSIGNATURE' }], missing: [], verified: [verified] }).join('\n'), /found leaf@1\.0\.0 invalid/);
  assert.match(covers({ invalid: [], missing: [{ name: 'leaf', version: '1.0.0' }], verified: [verified] }).join('\n'), /found leaf@1\.0\.0 with no registry signature/);
  assert.match(covers({ invalid: [], missing: [], verified: [verified] }, 1).join('\n'), /stopped with exit 1/);
  assert.deepEqual(auditCovers({ status: 0, stdout: 'not json' }, { name: '@acme/scan', version: '1.0.0' }), ['it printed no JSON (exit 0)']);
});
