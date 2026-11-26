import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** The exported functions of the package that take a `log` option, read from the types: any parameter that has a `log` property. */
function partsThatTakeLog(): string[] {
  const entry = path('../src/index.ts');
  const config = ts.readConfigFile(path('../tsconfig.json'), (file) => ts.sys.readFile(file));
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, path('..'));
  const program = ts.createProgram([entry], options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const module = source && checker.getSymbolAtLocation(source);
  if (module === undefined) throw new Error('the package entry could not be read');
  return (
    checker
      .getExportsOfModule(module)
      .filter((exported) => {
        const symbol =
          exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
        const declaration = symbol.valueDeclaration;
        if (declaration === undefined) return false;
        return checker
          .getTypeOfSymbolAtLocation(symbol, declaration)
          .getCallSignatures()
          .some((signature) =>
            signature
              .getParameters()
              .some(
                (parameter) =>
                  checker
                    .getNonNullableType(checker.getTypeOfSymbolAtLocation(parameter, declaration))
                    .getProperty('log') !== undefined,
              ),
          );
      })
      .map((exported) => exported.name)
      // A `define...Config` function checks the config of one of the parts and accepts what that part accepts; the guide says so in one sentence.
      .filter((name) => !/^define\w+Config$/.test(name))
      .sort()
  );
}

/** The names the installation guide gives in its sentence about the `log` option. */
function partsTheGuideNames(): string[] {
  const guide = readFileSync(path('../docs/installation-guide.md'), 'utf8');
  const sentence = /These take a `log` option: (.+?)\. No other part takes one/.exec(guide)?.[1];
  return [...(sentence ?? '').matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1] ?? '').sort();
}

describe('the installation guide and the types agree on which parts take log', () => {
  const real = partsThatTakeLog();

  it('reads the parts from the types: some take log and the event handler factories do not', () => {
    expect(real).toContain('createWebhookHandler');
    expect(real).toContain('createCheckoutSession');
    for (const name of ['createPaymentHandlers', 'createInvoiceHandlers']) {
      expect(real).not.toContain(name);
    }
  });

  it('names exactly the parts that take it', () => {
    expect(partsTheGuideNames()).toEqual(real);
  });

  it('no longer says that every part takes it', () => {
    const guide = readFileSync(path('../docs/installation-guide.md'), 'utf8');
    expect(guide).not.toContain('In every part, `log`');
  });
}, 60_000);
