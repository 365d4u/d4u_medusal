import path from 'node:path'
// The pinned dashboard currently renders all menu entries. Wrap its existing
// components at build time; authorization itself always remains on the server.
export function staffAdminPlugin(){
  let found=false,ordersFound=false
  return {name:'d4u-staff-page-access',enforce:'pre' as const,
    transform(source:string,id:string){
      if(/\/@medusajs\/dashboard\/dist\/order-list-[^/]+\.mjs$/.test(id.replace(/\\/g,'/'))&&source.includes('OrderList as Component')){
        ordersFound=true
        const orders=path.resolve(process.cwd(),'src/admin/lib/unified-orders.tsx').replace(/\\/g,'/')
        return `export {default as Component} from ${JSON.stringify(orders)};`
      }
      if(!id.replace(/\\/g,'/').includes('/@medusajs/dashboard/dist/')||!source.includes('var ProtectedRoute =')||!source.includes('var NavItem ='))return
      found=true
      const component=path.resolve(process.cwd(),'src/admin/lib/staff-boundary.tsx').replace(/\\/g,'/')
      return `import {StaffBoundary as D4uBoundary,StaffNav as D4uNav} from ${JSON.stringify(component)};\nimport {createElement as d4uElement} from 'react';\n`+source
        .replace('var ProtectedRoute =','var ProtectedRoute = () => d4uElement(D4uBoundary, {}, d4uElement(D4uProtectedRoute));\nvar D4uProtectedRoute =')
        .replace('var NavItem =','var NavItem = (props) => d4uElement(D4uNav, {...props, component:D4uNavItem});\nvar D4uNavItem =')
    },
    buildEnd(error?:Error){if(!error&&(!found||!ordersFound))throw new Error('Dashboard staff guard or Orders route target changed. Review the pinned Medusa dashboard before publishing.')},
  }
}
