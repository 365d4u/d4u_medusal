import tseslint from 'typescript-eslint'
import js from '@eslint/js'

export default [
  { ignores: ['dist/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended.map(config => ({...config,files:['**/*.ts']})),
  { files:['**/*.cjs'],languageOptions:{globals:{require:'readonly',process:'readonly',Buffer:'readonly',
    fetch:'readonly',URL:'readonly',AbortController:'readonly',TextDecoder:'readonly',setTimeout:'readonly',clearTimeout:'readonly'}} },
]
