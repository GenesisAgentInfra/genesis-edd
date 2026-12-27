// Use the pinned installation even when the host launches a hook from a
// completely different working directory. Never resolve from the judged app.
import installation from './installation.cjs';

export const { isAlias, isMap, isPair, isScalar, parse, parseDocument, stringify, visit } = installation.load('yaml');
export const dockerignore = installation.load('@balena/dockerignore');
export const semver = installation.load('semver');
