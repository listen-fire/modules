// What the job "node version checked" reads from npm's provenance for one version, and from `npm audit signatures
// --json --include-attestations` (scripts/check-node-version.mjs). No network and no npm here: these read bytes the
// caller fetched.
//
// Which parts of the provenance a publisher sets. npm writes the SLSA statement itself, inside the publisher's own
// job, from that job's environment (libnpmpublish's provenance.js: externalParameters.workflow.repository is
// GITHUB_SERVER_URL/GITHUB_REPOSITORY, resolvedDependencies[0].digest.gitCommit is GITHUB_SHA). A publisher whose job
// runs another npm, or builds the statement by hand, writes any text there. What its job cannot write is the signing
// certificate in the statement's bundle: Sigstore's Fulcio issues it from the OIDC token GitHub gives the job, and
// writes the repository and the commit the token names into the certificate's own fields. So the check takes the
// repository and the commit from the certificate, and requires the statement's text to say the same.

export const SLSA = 'https://slsa.dev/provenance/v1';
export const IN_TOTO_STATEMENT = 'https://in-toto.io/Statement/v1';
// Fulcio's certificate fields, by object identifier. The issuer's identifier is in npm's own copy of
// @sigstore/verify (OID_FULCIO_ISSUER_V2); the other two are Fulcio's documented ones, to confirm on the first real run.
export const FULCIO = {
  issuer: '1.3.6.1.4.1.57264.1.8',
  sourceRepository: '1.3.6.1.4.1.57264.1.12',
  sourceCommit: '1.3.6.1.4.1.57264.1.13',
};
export const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';

/** One DER value at `at`: { tag, start, end, next }, where start..end is its content. */
function der(bytes, at) {
  if (at + 2 > bytes.length) throw new Error('a DER value runs past the end');
  const tag = bytes[at];
  let length = bytes[at + 1];
  let start = at + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || start + count > bytes.length) throw new Error('a DER length this reader does not take');
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + bytes[start + i];
    start += count;
  }
  const end = start + length;
  if (end > bytes.length) throw new Error('a DER value runs past the end');
  return { tag, start, end, next: end };
}
const children = (bytes, { start, end }) => {
  const found = [];
  for (let at = start; at < end; ) {
    const value = der(bytes, at);
    found.push(value);
    at = value.next;
  }
  return found;
};
function oidText(bytes) {
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let value = 0;
  for (const byte of bytes.subarray(1)) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

/**
 * The extensions of an X.509 certificate in DER, by object identifier: each value as text, when it is a DER UTF8String
 * (Fulcio's fields from 1.3.6.1.4.1.57264.1.8 on are), or else its raw bytes as UTF-8 (the older fields). Throws when the bytes are
 * not a certificate this reader can walk. It reads the fields; it does not verify the certificate (npm audit signatures does).
 */
export function certificateFields(certificate) {
  const top = der(certificate, 0);
  if (top.tag !== 0x30 || top.end !== certificate.length) throw new Error('not one DER sequence');
  const [tbs] = children(certificate, top);
  if (tbs?.tag !== 0x30) throw new Error('no certificate body');
  const extensions = children(certificate, tbs).find((value) => value.tag === 0xa3);
  const fields = new Map();
  if (extensions === undefined) return fields;
  const [list] = children(certificate, extensions);
  for (const extension of children(certificate, list)) {
    const parts = children(certificate, extension);
    const oid = parts[0];
    const value = parts.at(-1);
    if (oid?.tag !== 0x06 || value?.tag !== 0x04) throw new Error('an extension this reader does not take');
    const id = oidText(certificate.subarray(oid.start, oid.end));
    if (fields.has(id)) throw new Error(`the extension ${id} twice`);
    const inner = certificate.subarray(value.start, value.end);
    let text = inner.toString('utf8');
    if (inner[0] === 0x0c) {
      const utf8 = der(inner, 0);
      if (utf8.end === inner.length) text = inner.subarray(utf8.start, utf8.end).toString('utf8');
    }
    fields.set(id, text);
  }
  return fields;
}

/** The signing certificate's DER bytes in a Sigstore bundle (v0.3's certificate, or the first of an older bundle's chain), or undefined. */
export function bundleCertificate(bundle) {
  const material = bundle?.verificationMaterial;
  const raw = material?.certificate?.rawBytes ?? material?.x509CertificateChain?.certificates?.[0]?.rawBytes;
  if (typeof raw !== 'string') return undefined;
  const bytes = Buffer.from(raw, 'base64');
  return bytes.length > 0 && bytes.toString('base64') === raw ? bytes : undefined;
}

/**
 * What the provenance's certificate says, and every way the statement disagrees with it or with the file: { repository, commit, issuer,
 * problems }. `sha512` is the file's SHA-512 the check computed itself; `purl` the package and version as the statement names them.
 */
export function provenanceFacts({ statement, bundle, purl, sha512 }) {
  const problems = [];
  if (statement?._type !== IN_TOTO_STATEMENT) problems.push(`its statement's own _type is ${JSON.stringify(statement?._type ?? null)}, and the check takes only the in-toto statement ${IN_TOTO_STATEMENT}`);
  if (statement?.predicateType !== SLSA) problems.push(`its statement's own predicateType is ${JSON.stringify(statement?.predicateType ?? null)}, and the check takes only the SLSA provenance ${SLSA}`);
  const subjects = Array.isArray(statement?.subject) ? statement.subject : [];
  if (subjects.length !== 1 || subjects[0]?.name !== purl || subjects[0]?.digest?.sha512 !== sha512) problems.push(`its subject is ${JSON.stringify(subjects)}, and the check expected exactly one: ${purl} with the SHA-512 it computed of the file, ${sha512}`);
  const said = {
    repository: statement?.predicate?.buildDefinition?.externalParameters?.workflow?.repository,
    commit: (statement?.predicate?.buildDefinition?.resolvedDependencies ?? []).find((dependency) => typeof dependency?.digest?.gitCommit === 'string')?.digest.gitCommit,
  };
  const found = { repository: undefined, commit: undefined, issuer: undefined };
  const certificate = bundleCertificate(bundle);
  if (certificate === undefined) {
    problems.push('its bundle holds no signing certificate the check can read, so nothing the publisher cannot write names the repository and the commit');
    return { ...found, problems };
  }
  let fields;
  try {
    fields = certificateFields(certificate);
  } catch (error) {
    problems.push(`its signing certificate is not one the check can read (${error.message})`);
    return { ...found, problems };
  }
  found.issuer = fields.get(FULCIO.issuer);
  found.repository = fields.get(FULCIO.sourceRepository);
  found.commit = fields.get(FULCIO.sourceCommit);
  if (found.issuer !== GITHUB_ISSUER) problems.push(`its signing certificate names the issuer ${JSON.stringify(found.issuer ?? null)}, and the check takes only GitHub Actions' (${GITHUB_ISSUER})`);
  if (found.repository === undefined) problems.push(`its signing certificate names no source repository (field ${FULCIO.sourceRepository})`);
  if (found.commit === undefined) problems.push(`its signing certificate names no source commit (field ${FULCIO.sourceCommit})`);
  if (found.repository !== undefined && said.repository !== found.repository) problems.push(`its statement says the repository ${JSON.stringify(said.repository ?? null)}, and its signing certificate says ${JSON.stringify(found.repository)}`);
  if (found.commit !== undefined && said.commit !== found.commit) problems.push(`its statement says the commit ${JSON.stringify(said.commit ?? null)}, and its signing certificate says ${JSON.stringify(found.commit)}`);
  return { ...found, problems };
}

/**
 * Whether `npm audit signatures --json --include-attestations` (its exit status and its printed JSON) verified `name`@`version` with an
 * attestation of the SLSA provenance type, and found no package invalid or missing a signature. Returns the problems; none means it did.
 */
export function auditCovers({ status, stdout }, { name, version }) {
  let answer;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return [`it printed no JSON (exit ${status})`];
  }
  const problems = [];
  if (status !== 0) problems.push(`it stopped with exit ${status}`);
  const invalid = Array.isArray(answer?.invalid) ? answer.invalid : undefined;
  const missing = Array.isArray(answer?.missing) ? answer.missing : undefined;
  if (invalid === undefined || missing === undefined) problems.push('its answer holds no "invalid" and "missing" lists');
  for (const item of invalid ?? []) problems.push(`it found ${item?.name}@${item?.version} invalid (${item?.code})`);
  for (const item of missing ?? []) problems.push(`it found ${item?.name}@${item?.version} with no registry signature`);
  const verified = (Array.isArray(answer?.verified) ? answer.verified : []).filter((item) => item?.name === name && item?.version === version);
  const provenance = verified.some((item) => item?.attestations?.provenance?.predicateType === SLSA && (item?.attestationBundles ?? []).some((bundle) => bundle?.predicateType === SLSA));
  if (!provenance) problems.push(`its answer does not name ${name}@${version} among the packages it verified with an attestation of the type ${SLSA}`);
  return problems;
}
