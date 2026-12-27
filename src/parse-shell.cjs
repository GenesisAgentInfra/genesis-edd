// Syntax only. Isolate parsing of untrusted input in a time-limited child;
// neither execute the file nor ask the user's shell to read it.
const { syntax } = require('./installation.cjs').load('mvdan-sh');
const input = require('node:fs').readFileSync(0, 'utf8');
const parser = syntax.NewParser(syntax.Variant(syntax.LangPOSIX));
try { parser.Parse(input, 'test.sh'); } catch { process.exitCode = 2; }
