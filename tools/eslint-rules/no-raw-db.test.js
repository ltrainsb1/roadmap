import { after, describe, it } from 'node:test';
import path from 'node:path';
import { RuleTester } from '@typescript-eslint/rule-tester';
import rule from './no-raw-db.js';

RuleTester.afterAll = after;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      project: './tsconfig.json',
      tsconfigRootDir: path.join(import.meta.dirname, 'fixtures'),
    },
  },
});

ruleTester.run('no-raw-db', rule, {
  valid: [
    {
      filename: 'file.ts',
      code: `declare const s: { collection(n: string): unknown }; s.collection('users');`,
    },
    {
      filename: 'file.ts',
      code: `import type { Db } from 'mongodb'; declare const db: Db; db.command({ ping: 1 });`,
    },
  ],
  invalid: [
    {
      filename: 'file.ts',
      code: `import type { Db } from 'mongodb'; declare const db: Db; db.collection('users');`,
      errors: [{ messageId: 'rawDb' }],
    },
    {
      filename: 'file.ts',
      code: `import type { Db } from 'mongodb'; declare const deps: { db: Db }; deps.db.collection('x');`,
      errors: [{ messageId: 'rawDb' }],
    },
  ],
});
