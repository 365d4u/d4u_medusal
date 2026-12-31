import { staffAudit } from './src/lib/staff-audit'
import { ApiLoader } from '@medusajs/framework/http'
import { authenticateStaffIam } from './src/modules/staff-iam/http'
import { crmIntegrationAccess } from './src/lib/crm-integration-auth'
import { installGracefulShutdown, trackInFlightRequest } from './src/lib/graceful-shutdown'
import { startProductionRuntimePreflight } from './src/lib/runtime-preflight'
import { installFastifyCoprocess } from './src/server/core/coprocess'

// Medusa mounts root parsers, native Admin auth and Store publishable-key
// checks before file middleware. Install the same CRM guard at the root
// during startup, including when middleware files are lazy-loaded.
export function register() {
  installGracefulShutdown()
  startProductionRuntimePreflight()
  installFastifyCoprocess({ once: true })
  const previous = ApiLoader.traceMiddleware
  ApiLoader.traceMiddleware = (handler, route) => {
    const wrapped = previous?.(handler, route) ?? handler
    if (route.route === '/admin' && !route.method)
      return (req, res, next) => /^\/admin\/catalog-cli(?:[/?]|$)/i.test(req.originalUrl)
        ? wrapped(req,res,next) : authenticateStaffIam(req, res, () => wrapped(req, res, next))
    if (route.route !== '/' || route.method) return wrapped
    return (req, res, next) => {
      trackInFlightRequest(res)
      return staffAudit(req, res, () => crmIntegrationAccess(req, res, () => wrapped(req, res, next)))
    }
  }
}
