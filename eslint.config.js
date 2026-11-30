import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';
import globals from 'globals';

export default [
  eslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        project: './tsconfig.json',
      },
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      // The base rule double-fires with the TypeScript-aware version and
      // doesn't understand interface members, enum members, or constructor
      // parameter properties. Turn it off in favor of the TS version.
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      'no-console': 'off',
    },
  },
  {
    // Generated, synced code: control characters and emoji sequences in regexes are intentional.
    files: ['src/modules/pro/mindsets/core/**'],
    rules: {
      'no-control-regex': 'off',
      'no-misleading-character-class': 'off',
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
];
