import { CATALOG_CLI_VERSION_HEADER } from '../../contracts/src/cli-version'
import { version } from '../package.json'

export { version }
export const cliHeaders = { [CATALOG_CLI_VERSION_HEADER]: version, 'User-Agent': 'd4u-cli/' + version }
