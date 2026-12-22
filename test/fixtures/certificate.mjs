// A stand in for the signing certificate in npm's provenance bundle: DER shaped as an X.509 certificate, with Fulcio's
// fields for the issuer, the source repository and the source commit, and no real key or signature. The check reads the
// fields (scripts/node-provenance.mjs); only npm audit signatures verifies a certificate, and the tests do not run it.
const length = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
export const tlv = (tag, ...content) => {
  const body = Buffer.concat(content.map((part) => (Buffer.isBuffer(part) ? part : Buffer.from(part))));
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
export function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const part of rest) {
    const groups = [];
    let value = part;
    do {
      groups.unshift(value & 0x7f);
      value = Math.floor(value / 128);
    } while (value > 0);
    bytes.push(...groups.map((group, i) => (i < groups.length - 1 ? group | 0x80 : group)));
  }
  return tlv(0x06, Buffer.from(bytes));
}
export const extension = (id, value) => tlv(0x30, oid(id), tlv(0x04, tlv(0x0c, Buffer.from(value))));

export function certificate({ repository, commit, issuer = 'https://token.actions.githubusercontent.com', extra = [] }) {
  const fields = [
    ...(issuer === null ? [] : [extension('1.3.6.1.4.1.57264.1.8', issuer)]),
    ...(repository === null ? [] : [extension('1.3.6.1.4.1.57264.1.12', repository)]),
    ...(commit === null ? [] : [extension('1.3.6.1.4.1.57264.1.13', commit)]),
    ...extra,
  ];
  const body = tlv(0x30, tlv(0xa0, tlv(0x02, [2])), tlv(0x02, [1]), tlv(0x30, oid('1.2.840.10045.4.3.3')), tlv(0xa3, tlv(0x30, ...fields)));
  return tlv(0x30, body, tlv(0x30, oid('1.2.840.10045.4.3.3')), tlv(0x03, [0]));
}
