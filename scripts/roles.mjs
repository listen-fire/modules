// The ten roles a module may fill on the host, as docs/contracts/module-lock.md
// ("Names") in the listen-fire repository lists them. A module that fills one is
// written `role=@scope/name`, and its entry sits at list/<role>=@<scope>/<name>.json.
export const ROLES = ['models', 'judge', 'store', 'files', 'limiter', 'browser', 'wake', 'ocr', 'secrets', 'movements'];
