// Fails unless LEGAL_TAX_ID is a NIF: eight digits and their control letter. It prints nothing, because the logs of a
// run are public. release.sh leaves the value to this file: a `set -x` prints whatever bash handles.
const nif = process.env.LEGAL_TAX_ID ?? "";
const valid = /^\d{8}[A-Z]$/.test(nif) && nif[8] === "TRWAGMYFPDXBNJZSQVHLCKE"[nif.slice(0, 8) % 23];
process.exit(valid ? 0 : 1);
